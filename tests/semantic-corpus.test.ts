/**
 * scripts/semantic-corpus.mjs 的契约单测 + 黑盒单测。
 * 覆盖：文档结构（version / 类顺序 / 字段集合）、每类条数与 diff-same 分布（硬编码常量表）、
 *       每类 input id 表（硬编码，防悄悄改名/删条）、必需边界值确实在表里、
 *       why 必须写清 JS 与 JVM 两侧依据、value 全 ASCII 且 stringEscaped 真带 \uXXXX、list 值 JSON 往返稳定、
 *       两次生成与两次 CLI 运行逐字节相同（含 TZ/LANG 变化）、输出不含绝对路径与时间戳键、
 *       --class 过滤（逗号、内联 =、重复给、固定类顺序）、未知/空类 id 退出码 2、--help 退出码 0、
 *       --out 落盘字节与 --json stdout 完全一致（相对路径按 cwd 解析）、人读表格、
 *       expectByField 契约（键必须是已登记列、不许覆盖主列、不许与顶层同值、未列列继承 expect）← 以上都不改被测脚本。
 *
 * 跑法：node --test tests/semantic-corpus.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLASS_COLUMNS, CLASS_IDS, CLASSES, CORPUS_VERSION, CorpusDataError,
  EXPECTS, MAIN_COLUMNS, VALUE_KINDS, buildCorpus, resolveExpectation, serializeCorpus, validateCorpusClasses,
} from '../scripts/semantic-corpus.mjs';
// 跨模块真源：扫描器 RISK_CLASSES 与差分工具的 WHITESPACE_FIELDS（只读 import，不改那两个文件）。
import { RISK_CLASSES } from '../scripts/semantic-scan.mjs';
import { WHITESPACE_FIELDS } from '../scripts/semantic-diff.mjs';

interface TestHooks {
  after(fn: () => void): void;
}

interface CorpusInput {
  id: string;
  value: unknown;
  valueKind?: string;
  expect: string;
  expectByField?: Record<string, string>;
  why: string;
}

interface CorpusClass {
  id: string;
  title: string;
  rationale: string;
  inputs: CorpusInput[];
}

interface CorpusDoc {
  version: number;
  classes: CorpusClass[];
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCRIPT = join(ROOT, 'scripts', 'semantic-corpus.mjs');

/** 每类条数：写死。加/删语料必须先改这里，测试红了才算数。 */
const CLASS_COUNTS: Record<string, number> = { whitespace: 9, codepoint: 12, case: 9, numeric: 16, time: 9, collection: 8 };

/** diff / same 的总数：写死，防止有人把 diff 悄悄改成 same 让驱动侧好过。 */
const EXPECT_COUNTS = { diff: 27, same: 36 };

const TOTAL_INPUTS = 63;

/**
 * 每类 input id 的有序表（码元序）。改名、删条、换值都要在这里留下痕迹 ——
 * 只有「边界还在」才谈得上覆盖。
 */
const EXPECTED_IDS: Record<string, string[]> = {
  whitespace: [
    'ws-2007-trim', 'ws-200b-trim', 'ws-202f-trim',
    'ws-3000-split', 'ws-3000-trim', 'ws-bom-trim',
    'ws-control-run', 'ws-nbsp-blank', 'ws-nbsp-trim',
  ],
  codepoint: [
    'cp-combining-e-acute', 'cp-cyrillic-homoglyph', 'cp-dotless-small-i',
    'cp-dotted-capital-i', 'cp-emoji-surrogate-pair', 'cp-fullwidth-digit',
    'cp-halfwidth-fullwidth-digit', 'cp-ligature-fi', 'cp-precomposed-vs-combined',
    'cp-sharp-s', 'cp-sigma-forms', 'cp-zwj-family',
  ],
  case: [
    'case-dotless-vs-i-eq', 'case-dotted-i-lower', 'case-dotted-i-vs-i',
    'case-ligature-upper', 'case-sharp-s-upper', 'case-sharp-s-vs-ss',
    'case-sigma-final-eq', 'case-sigma-triple-eq', 'case-turkish-i-lower',
  ],
  numeric: [
    'num-1e-7-format', 'num-1e-8-accum-1e7', 'num-1e21-format',
    'num-1e7-format', 'num-2pow24-plus1-f32', 'num-2pow24-plus1-f64',
    'num-f32-max', 'num-f32-min-normal', 'num-f32-writeback-0.1',
    'num-f64-0.1-plus-0.2', 'num-fullwidth-double-parse', 'num-fullwidth-int-parse',
    'num-nan-compare', 'num-nbsp-number', 'num-neg-zero-sign',
    'num-round-neg-half',
  ],
  time: [
    'time-dst-gap-ny-2026-03-08', 'time-dst-overlap-ny-2026-11-01', 'time-eastern-summer-midnight',
    'time-epoch-zero', 'time-gregorian-start-1582-10-15', 'time-julian-cutover-1582-10-10',
    'time-pre-epoch-minus-1ms', 'time-y2038', 'time-year-0050-iso',
  ],
  collection: [
    'col-map-insertion-order', 'col-map-reversed-insert', 'col-nan-sort-order',
    'col-nested-list-equality', 'col-object-identity-key', 'col-object-key-order',
    'col-set-dedup-case', 'col-stable-sort-ties',
  ],
};

function run(args: string[], options: { cwd?: string; env?: Record<string, string> } = {}): RunResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: options.cwd ?? ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...(options.env ?? {}) },
  });
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function jsonDoc(result: RunResult): CorpusDoc {
  assert.equal(result.code, 0, 'exit ' + String(result.code) + ' stderr=' + result.stderr);
  return JSON.parse(result.stdout) as CorpusDoc;
}

function tempDir(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-corpus-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const DOC = buildCorpus();
const ALL_INPUTS = DOC.classes.flatMap((klass) => klass.inputs);

test('类 id 与扫描器 RISK_CLASSES 同名同序，且等于写死的 6 项（跨模块漂移即红）', () => {
  assert.deepEqual([...CLASS_IDS], ['whitespace', 'codepoint', 'case', 'numeric', 'time', 'collection'],
    '类 id 与顺序是对外契约，这里写死');
  assert.ok(Array.isArray(RISK_CLASSES) && RISK_CLASSES.length > 0, 'semantic-scan 没有导出 RISK_CLASSES 数组');
  assert.deepEqual([...RISK_CLASSES], [...CLASS_IDS],
    'semantic-corpus 的类 id 必须与 scripts/semantic-scan.mjs 的 RISK_CLASSES 同名同序（一边加类另一边要红）');
});

test('文档结构：version=1、6 类按固定顺序、字段集合固定', () => {
  assert.equal(DOC.version, CORPUS_VERSION);
  assert.equal(DOC.version, 1);
  assert.deepEqual(DOC.classes.map((klass) => klass.id), [...CLASS_IDS]);
  for (const klass of DOC.classes) {
    assert.deepEqual(Object.keys(klass), ['id', 'title', 'rationale', 'inputs'], klass.id + ' 的字段集合变了');
    assert.equal(typeof klass.title, 'string');
    assert.ok(klass.title.length > 0, klass.id + ' 缺 title');
    assert.ok(klass.rationale.length > 0, klass.id + ' 缺 rationale（要写清本类口径）');
    const head = ['id', 'value', 'valueKind', 'expect'];
    for (const item of klass.inputs) {
      const expectedKeys = item.expectByField === undefined ? [...head, 'why'] : [...head, 'expectByField', 'why'];
      assert.deepEqual(Object.keys(item), expectedKeys, item.id + ' 的字段顺序变了（影响 JSON 字节）');
    }
  }
});

test('条数与 diff/same 分布等于硬编码常量表', () => {
  const counts: Record<string, number> = {};
  for (const klass of DOC.classes) counts[klass.id] = klass.inputs.length;
  assert.deepEqual(counts, CLASS_COUNTS);
  assert.equal(ALL_INPUTS.length, TOTAL_INPUTS);
  assert.equal(ALL_INPUTS.filter((item) => item.expect === 'diff').length, EXPECT_COUNTS.diff);
  assert.equal(ALL_INPUTS.filter((item) => item.expect === 'same').length, EXPECT_COUNTS.same);
});
/**
 * whitespace 9 条的逐列期望矩阵（主列来自顶层 expect，splitSegments 由 expectByField 覆盖）。
 * 值来自双侧实测：JS \s 含 Zs/U+FEFF，java.util.regex 默认 \s 只有 [ \t\n\x0B\f\r]。
 */
const WS_MATRIX: Record<string, Record<string, string>> = {
  'ws-nbsp-trim': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'diff' },
  'ws-2007-trim': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'diff' },
  'ws-202f-trim': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'diff' },
  'ws-200b-trim': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'same' },
  'ws-3000-trim': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'diff' },
  'ws-bom-trim': { trimmed: 'diff', trimmedLength: 'diff', isEmpty: 'same', isBlank: 'same', splitSegments: 'diff' },
  'ws-control-run': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'same' },
  'ws-3000-split': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'diff' },
  'ws-nbsp-blank': { trimmed: 'same', trimmedLength: 'same', isEmpty: 'same', isBlank: 'same', splitSegments: 'diff' },
};

test('expectByField 契约：只在非主列上、未列列继承 expect（whitespace 逐格矩阵）', () => {
  const ws = DOC.classes.find((klass) => klass.id === 'whitespace')!;
  const overrides: Record<string, Record<string, string>> = {};
  for (const item of ALL_INPUTS) if (item.expectByField !== undefined) overrides[item.id] = item.expectByField;
  assert.deepEqual(overrides, {
    'ws-2007-trim': { splitSegments: 'diff' },
    'ws-bom-trim': { isEmpty: 'same', isBlank: 'same' },
    'ws-202f-trim': { splitSegments: 'diff' },
    'ws-3000-split': { splitSegments: 'diff' },
    'ws-3000-trim': { splitSegments: 'diff' },
    'ws-nbsp-blank': { splitSegments: 'diff' },
    'ws-nbsp-trim': { splitSegments: 'diff' },
  }, '带列级覆盖的条目集合变了（whitespace 6 条 splitSegments 反主列；ws-bom-trim 主列已 diff，不写覆盖）');
  // ws-bom-trim 的主列 trimmed 是 diff，但 isEmpty/isBlank 实测 same —— 这两列必须显式覆盖，否则继承 diff 就是假期望。
  assert.deepEqual(ws.inputs.find((item) => item.id === 'ws-bom-trim')!.expectByField,
    { isEmpty: 'same', isBlank: 'same' });
  for (const item of ws.inputs) {
    for (const field of WHITESPACE_FIELDS) {
      assert.equal(resolveExpectation(item, field), WS_MATRIX[item.id][field], item.id + ' 的 ' + field + ' 期望不对');
    }
  }
});

test('expectByField 核验：未知列 / 覆盖主列 / 与顶层同值 / 空对象 / 未登记类都被拒', () => {
  const base = (extra: Partial<CorpusInput>): CorpusInput => ({
    id: 'probe', value: 'a', valueKind: 'string', expect: 'same',
    why: 'JS 侧与 JVM 侧都给了依据，这条 why 足够长（>= 30 个字符）',
    ...extra,
  });
  const table = (item: CorpusInput, classId = 'whitespace') =>
    CLASS_IDS.map((id) => ({
      id, title: 't', rationale: 'r',
      inputs: id === classId ? [item] : [base({ id: 'filler-' + id })],
    })) as never;
  assert.throws(() => validateCorpusClasses(table(base({ expectByField: { nope: 'diff' } }))), /列名未知: nope/);
  assert.throws(() => validateCorpusClasses(table(base({ expectByField: { trimmed: 'diff' } }))), /覆盖主列 trimmed/);
  assert.throws(() => validateCorpusClasses(table(base({ expectByField: { splitSegments: 'same' } }))), /与顶层 expect 同值/);
  assert.throws(() => validateCorpusClasses(table(base({ expectByField: { value: 'diff' } }), 'numeric')), /还没登记列/);
  assert.throws(() => validateCorpusClasses(table(base({ expectByField: {} }))), /不能为空对象/);
  assert.throws(() => validateCorpusClasses(table(base({ expectByField: { nope: 'x' } }))), CorpusDataError);
  validateCorpusClasses(table(base({ expectByField: { splitSegments: 'diff' } })));
});

test('列登记表与差分工具 WHITESPACE_FIELDS 同名同序（跨模块漂移即红）', () => {
  assert.deepEqual([...CLASS_COLUMNS.whitespace], [...WHITESPACE_FIELDS]);
  assert.deepEqual([...MAIN_COLUMNS.whitespace], ['trimmed'], '主列只取 trimmed：ws-bom-trim 证明 trim 与 isEmpty/isBlank 会分头走');
  for (const field of MAIN_COLUMNS.whitespace) {
    assert.ok(CLASS_COLUMNS.whitespace.includes(field), '主列必须是已登记列: ' + field);
  }
  assert.deepEqual(Object.keys(CLASS_COLUMNS), ['whitespace'], '只登记已接入差分的类');
  assert.equal(CLASS_COLUMNS.whitespace.length, 5);
});

test('resolveExpectation：没有列级覆盖时任何列都等于顶层 expect', () => {
  const plain = DOC.classes.find((klass) => klass.id === 'numeric')!.inputs[0];
  for (const field of ['value', 'text', 'parseOk', 'whatever']) {
    assert.equal(resolveExpectation(plain, field), plain.expect);
  }
});


test('每类 input id 表与码元序升序都等于硬编码表', () => {
  for (const klass of DOC.classes) {
    const ids = klass.inputs.map((item) => item.id);
    assert.deepEqual(ids, EXPECTED_IDS[klass.id], klass.id + ' 的 id 表变了');
    assert.deepEqual(ids, [...ids].sort(), klass.id + ' 的 input 没按 id 码元序排序');
  }
  const ids = ALL_INPUTS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, 'id 必须全局唯一');
});

test('必需边界值确实在表里（不只 id 在，值也要在）', () => {
  const byClass = (id: string): CorpusInput[] => DOC.classes.find((klass) => klass.id === id)!.inputs;
  const wsValues = byClass('whitespace').map((item) => String(item.value));
  for (const escape of ['\\u00a0', '\\u2007', '\\u202f', '\\u200b', '\\u3000', '\\t', '\\n', '\\r']) {
    assert.ok(wsValues.some((value) => value.includes(escape)), 'whitespace 缺 ' + escape + ' 这一边界');
  }
  const cpValues = byClass('codepoint').map((item) => String(item.value));
  for (const escape of ['\\ud83d\\ude00', 'e\\u0301', '\\u0130', '\\u0131', '\\u03a3', '\\u03c2', '\\u00df', '\\ufb01', '\\uff11']) {
    assert.ok(cpValues.some((value) => value.includes(escape)), 'codepoint 缺 ' + escape + ' 这一边界');
  }
  const numValues = byClass('numeric').map((item) => item.value);
  for (const value of [3.4028235e38, 1.1754944e-38, 16777217, 0.1, 10000000, 1e21, 1e-7]) {
    assert.ok(numValues.includes(value), 'numeric 缺边界数值 ' + String(value));
  }
  assert.equal(
    byClass('numeric').find((item) => item.id === 'num-1e-8-accum-1e7')?.value,
    'sumLoop(1e-8, 10000000)',
    '1e-8 累加 1e7 次的表达式被改过',
  );
  const timeValues = byClass('time').map((item) => String(item.value));
  for (const needle of ['1582-10-10T00:00:00Z', '1582-10-15T00:00:00Z', '1970-01-01T00:00:00Z', '2038-01-19T03:14:08Z', '2026-03-08', '2026-11-01']) {
    assert.ok(timeValues.some((value) => value.includes(needle)), 'time 缺边界 ' + needle);
  }
  const collectionIds = byClass('collection').map((item) => item.id);
  for (const id of ['col-map-insertion-order', 'col-nan-sort-order', 'col-object-identity-key', 'col-stable-sort-ties']) {
    assert.ok(collectionIds.includes(id), 'collection 缺 ' + id);
  }
});

test('每条 why 都写清两侧依据（JS 侧 + JVM 侧；whitespace 的 JVM 侧是 Kotlin）', () => {
  for (const klass of DOC.classes) {
    // whitespace 类按上游 Kotlin 口径写（Kotlin trim/isBlank 与 Java String.trim 结论不同），其余类用 Java API 口径。
    const jvmSide = klass.id === 'whitespace' ? 'Kotlin' : 'JVM';
    for (const item of klass.inputs) {
      assert.ok(item.why.length >= 30, item.id + ' 的 why 太短，没写清两侧依据');
      assert.ok(item.why.includes('JS'), item.id + ' 的 why 没提 JS 侧');
      assert.ok(item.why.includes(jvmSide), item.id + ' 的 why 没提 ' + jvmSide + ' 侧');
    }
  }
});

test('value 全 ASCII；stringEscaped 必须真带 \\uXXXX；纯 string 不含反斜杠', () => {
  for (const item of ALL_INPUTS) {
    assert.match(String(JSON.stringify(item.value)), /^[\x20-\x7e]+$/, item.id + ' 的 value 含非 ASCII/控制字符（不可见字符请用 stringEscaped）');
    assert.doesNotMatch(String(item.value), /[\x00-\x1f\x7f]/, item.id + ' 的 value 含原始控制字符（必须写成转义）');
    if (item.valueKind === 'stringEscaped') {
      assert.match(String(item.value), /\\u[0-9a-fA-F]{4}|\\[tnr]/, item.id + ' 声称 stringEscaped 却没有可读转义');
    }
    if (item.valueKind === 'string') {
      assert.doesNotMatch(String(item.value), /\\/, item.id + ' 是纯 string，不该含反斜杠');
    }
  }
});

test('每个 valueKind 与每种 expect 都被用到，且每类 diff/same 都有', () => {
  assert.deepEqual([...new Set(ALL_INPUTS.map((item) => item.valueKind))].sort(), [...VALUE_KINDS].sort());
  assert.deepEqual([...new Set(ALL_INPUTS.map((item) => item.expect))].sort(), [...EXPECTS].sort());
  for (const klass of DOC.classes) {
    assert.ok(klass.inputs.some((item) => item.expect === 'diff'), klass.id + ' 缺 diff 用例（只留 same 等于放弃覆盖面）');
    assert.ok(klass.inputs.some((item) => item.expect === 'same'), klass.id + ' 缺 same 用例（全 diff 会把正常行为当缺陷）');
  }
});

test('list 值可 JSON 往返（元素顺序与对象键序稳定）', () => {
  const lists = ALL_INPUTS.filter((item) => item.valueKind === 'list');
  assert.ok(lists.length > 0);
  for (const item of lists) {
    assert.deepEqual(JSON.parse(JSON.stringify(item.value)), item.value, item.id + ' 的 list 值往返不稳定');
  }
});

test('两次生成逐字节相同，且 buildCorpus 不改动 CLASSES', () => {
  const before = JSON.stringify(CLASSES);
  const first = serializeCorpus(buildCorpus());
  const second = serializeCorpus(buildCorpus());
  assert.equal(first, second);
  assert.equal(JSON.stringify(CLASSES), before, 'buildCorpus 不得改动 CLASSES（它是对外导出的表）');
  assert.ok(first.endsWith('\n'), '序列化必须以换行结尾（--json 与 --out 共用同一份字节）');
});

test('确实排过序：至少一类的声明顺序与输出顺序不同', () => {
  const declared = CLASSES.map((klass) => klass.inputs.map((item) => item.id).join(','));
  const emitted = DOC.classes.map((klass) => klass.inputs.map((item) => item.id).join(','));
  assert.notDeepEqual(declared, emitted, '输入本来就按 id 排好序了，排序逻辑没被测到');
  for (const emittedIds of emitted) {
    const parts = emittedIds.split(',');
    assert.deepEqual(parts, [...parts].sort());
  }
});

test('CLI 两次运行逐字节相同，且 TZ/LANG 不影响输出', () => {
  const plain = run(['--json']);
  const utcC = run(['--json'], { env: { TZ: 'UTC', LANG: 'C', LC_ALL: 'C' } });
  const shanghai = run(['--json'], { env: { TZ: 'Asia/Shanghai', LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' } });
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(plain.stdout, serializeCorpus(buildCorpus()), 'CLI 与库必须产出同一份字节');
  assert.equal(plain.stdout, utcC.stdout);
  assert.equal(plain.stdout, shanghai.stdout);
});

test('输出不含时间戳键与绝对路径', () => {
  const json = serializeCorpus(buildCorpus());
  assert.doesNotMatch(json, /"(?:timestamp|generatedAt|createdAt|updatedAt)"/);
  assert.doesNotMatch(json, /\/(?:mnt|home|tmp|Users|root|var|opt)\//, '语料里不许出现绝对路径');
});

test('--class 过滤：逗号多类、内联 = 形式、重复给，类顺序仍按固定表', () => {
  const multi = jsonDoc(run(['--json', '--class', 'numeric,whitespace']));
  assert.deepEqual(multi.classes.map((klass) => klass.id), ['whitespace', 'numeric'], '类顺序必须按固定表而不是参数顺序');
  assert.equal(multi.classes[0].inputs.length, CLASS_COUNTS.whitespace);
  assert.deepEqual(multi.classes[1], DOC.classes.find((klass) => klass.id === 'numeric'), '子集内容必须与全集逐字节一致');

  const inline = jsonDoc(run(['--json', '--class=case']));
  assert.deepEqual(inline.classes.map((klass) => klass.id), ['case']);

  const repeated = jsonDoc(run(['--json', '--class', 'numeric', '--class', 'time']));
  assert.deepEqual(repeated.classes.map((klass) => klass.id), ['numeric', 'time']);

  const dedup = jsonDoc(run(['--json', '--class', 'time,time,numeric']));
  assert.deepEqual(dedup.classes.map((klass) => klass.id), ['numeric', 'time']);
});

test('未知类 id / 空类 id / 纯逗号 → 退出码 2', () => {
  const unknown = run(['--class', 'nope']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /未知类 id: nope/);
  assert.match(unknown.stderr, /whitespace, codepoint/);

  const empty = run(['--class', '']);
  assert.equal(empty.code, 2);
  assert.match(empty.stderr, /空的类 id/);

  const commas = run(['--class', ',']);
  assert.equal(commas.code, 2);

  assert.throws(() => buildCorpus({ classes: ['nope'] }), /未知类 id/);
  assert.throws(() => buildCorpus({ classes: ['numeric,,time'] }), /空的类 id/);
});

test('未知参数与 --out 缺值 → 2；--help → 0 且列出三个开关', () => {
  assert.equal(run(['--wat']).code, 2);
  assert.equal(run(['--out']).code, 2);
  const help = run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--class <id>\[,<id>\]/);
  assert.match(help.stdout, /--json/);
  assert.match(help.stdout, /--out <file>/);
  assert.match(help.stdout, /退出码/);
});

test('--out 落盘字节与 --json stdout 完全一致（相对路径按 cwd 解析）', (t: TestHooks) => {
  const dir = tempDir(t);
  const piped = run(['--json', '--out', join('nested', 'corpus.json')], { cwd: dir });
  assert.equal(piped.code, 0, piped.stderr);
  const written = readFileSync(join(dir, 'nested', 'corpus.json'), 'utf8');
  assert.equal(written, piped.stdout);
  assert.equal(written, serializeCorpus(buildCorpus()));
  assert.deepEqual(JSON.parse(written).classes.map((klass) => klass.id), [...CLASS_IDS]);
});

test('人读模式：--out 打回执行；默认输出含全部类名与 diff/same 汇总', (t: TestHooks) => {
  const dir = tempDir(t);
  const withOut = run(['--out', 'human.json'], { cwd: dir });
  assert.equal(withOut.code, 0, withOut.stderr);
  assert.match(withOut.stdout, /已写入 human\.json/);
  assert.equal(readFileSync(join(dir, 'human.json'), 'utf8'), serializeCorpus(buildCorpus()));

  const plain = run([]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /^semantic-corpus v1 —— 63 条 \/ 6 类/);
  for (const id of CLASS_IDS) assert.ok(plain.stdout.includes('[' + id + ']'), '人读表格缺类 ' + id);
  assert.doesNotMatch(plain.stdout, /口径: 口径：/, '人读表格的「口径」前缀重复了');
  assert.match(plain.stdout, /^  口径: 对 value 记录/m);
  assert.match(plain.stdout, /合计 63 条：diff 27 \/ same 36/);
});
