/**
 * scripts/semantic-diff.mjs 的契约单测 + 黑盒单测（whitespace 纵深切片，逐列期望版）。
 *
 * 覆盖：
 *   1) 语料取用：cases 由 scripts/semantic-corpus.mjs 的导出生成，9 条逐条对应（不复制常量）；
 *   2) cases.generated.json：落盘字节 == serializeCases(buildCases(语料))，JSON 解析器 + 行式读取器双读者都成立；
 *   3) CLI 主链：默认 fail-on-unexpected，报告逐列三态（expected/actual/ok）+ 条目级结论自洽，落盘与 stdout 同字节；
 *   4) JVM 结果可复现：kotlin 跑两次逐字节相同，且与报告里的 golden.kotlin.json 一致；
 *   5) TS 结果可复现：node 跑两次逐字节相同，且与报告里的 golden.ts.json 一致；
 *   6) 判据正确：人为把一条的 trimmedLength 改成 999 → 只判该条该列不符（其余条目判据不变）；
 *   7) 逐列期望生效（纯函数 buildReport）：只差一列且该列期望 diff → 条目 ok、默认模式 exit 0；
 *      同数据期望 same → 不符、默认模式 exit 1；无 expectByField 时继承顶层 expect；期望 diff 而未 diff → 也不符；
 *   8) 两种失败模式：同一份「两侧全同」数据下 --fail-on-unexpected 因「该 diff 未 diff」exit 1、--fail-on-diff exit 0；
 *      互斥参数 exit 2；
 *   9) 类别未接入 / 未知类 / 空类 / 未知参数 → exit 2；--help → exit 0 且写清两种模式；
 *  10) 两次完整运行：diff-table.json / diff-table.md / 两侧 golden 逐字节相同；
 *  11) 语料 expect / expectByField / why 不被篡改：报告逐条引用。
 *
 * 跑法：node --test tests/semantic-diff.test.ts
 * 依赖：kotlinc + kotlin（JVM 侧真值必须真编译；缺失时相关用例 skip —— 脚本自身对缺失是 exit 2）。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCorpus, resolveExpectation } from '../scripts/semantic-corpus.mjs';
import {
  CASES_REL,
  DEFAULT_FAILURE_MODE,
  HARNESS_DIR_REL,
  TS_HARNESS_REL,
  WHITESPACE_FIELDS,
  buildCases,
  buildReport,
  computeExitCode,
  explainEntry,
  serializeCases,
  verifyCasesText,
} from '../scripts/semantic-diff.mjs';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface Column {
  field: string;
  rule: string;
  note: string;
  expected: string;
  actual: string;
  equal: boolean;
  ok: boolean;
  jvm: string;
  ts: string;
}

interface ReportEntry {
  id: string;
  inputEscaped: string;
  inputCodepoints: string[];
  expect: string;
  expectByField: Record<string, string>;
  expected: string;
  actual: string;
  ok: boolean;
  expectMatch: boolean;
  jvm: Record<string, unknown>;
  ts: Record<string, unknown>;
  columns: Column[];
  diffFields: string[];
  expectedFields: string[];
  unexpectedFields: string[];
  why: string;
}

interface Summary {
  inputs: number;
  okEntries: number;
  failedEntries: number;
  columns: number;
  okColumns: number;
  unexpectedColumns: number;
  diffColumns: number;
  expectedDiffColumns: number;
  comparedNodes: number;
  failureMode: string;
  exitCode: number;
}

interface Report {
  class: string;
  failureMode: string;
  corpus: { version: number; inputs: number };
  compare: { ok: boolean; comparedNodes: number; diffs: number };
  summary: Summary;
  entries: ReportEntry[];
}

interface Baseline extends RunResult {
  outDir: string;
  report: Report;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCRIPT = join(ROOT, 'scripts', 'semantic-diff.mjs');
const CASES = join(ROOT, CASES_REL);
const JVM_HARNESS_DIR = join(ROOT, HARNESS_DIR_REL);
const TS_HARNESS = join(ROOT, TS_HARNESS_REL);

const workRoot = mkdtempSync(join(tmpdir(), 'semantic-diff-test-'));
const classes = join(workRoot, 'classes');
after(() => rmSync(workRoot, { recursive: true, force: true }));

const kotlincProbe = spawnSync('kotlinc', ['-version'], { encoding: 'utf8' });
const kotlinProbe = spawnSync('kotlin', ['-version'], { encoding: 'utf8' });
const missing = kotlincProbe.error !== undefined ? 'kotlinc' : kotlinProbe.error !== undefined ? 'kotlin' : null;
const skipReason = missing === null ? false : '本机没有 ' + missing + '：JVM 侧无法产出真值（脚本自身 fail-closed 走 exit 2）';

function runCli(args: string[]): RunResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 600000 });
  return { code: result.status, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
}

let baselineCache: Baseline | null = null;

/** 首次调用做一次完整运行（--classes 复用，后续用例不再编译）。 */
function baseline(): Baseline {
  if (baselineCache !== null) return baselineCache;
  const outDir = join(workRoot, 'out-baseline');
  const run = runCli(['--classes', classes, '--out', outDir, '--json']);
  assert.ok(run.stdout.length > 0, '基线运行没有输出：' + run.stderr);
  baselineCache = { ...run, outDir, report: JSON.parse(run.stdout) as Report };
  return baselineCache;
}

function runKotlin(): RunResult {
  const result = spawnSync('kotlin', ['-cp', classes, 'HarnessKt', CASES], {
    cwd: JVM_HARNESS_DIR,
    encoding: 'utf8',
    timeout: 600000,
  });
  return { code: result.status, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
}

function runTs(): RunResult {
  const result = spawnSync(process.execPath, [TS_HARNESS, CASES], { cwd: JVM_HARNESS_DIR, encoding: 'utf8', timeout: 600000 });
  return { code: result.status, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
}

function scratch(): string {
  const dir = join(workRoot, 'scratch-' + String(Math.random()).slice(2, 8));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 合成一条语料 + 指定的两侧差异，用来直接验 buildReport 的逐列判定（不走编译）。 */
function syntheticInput(options: { expect: string; expectByField?: Record<string, string>; tsOverrides?: Record<string, unknown> }) {
  const item: Record<string, unknown> = {
    id: 'syn-1',
    value: '\\u2007a\\u2007',
    valueKind: 'stringEscaped',
    expect: options.expect,
    why: '合成语料：只用于验证逐列判定',
  };
  if (options.expectByField !== undefined) item.expectByField = options.expectByField;
  const classDoc = { id: 'whitespace', title: 'synthetic', rationale: '', inputs: [item] };
  const cases = buildCases(classDoc as { id: string; inputs: Array<Record<string, unknown>> });
  const jvm: Record<string, unknown> = { trimmed: 'a', trimmedLength: 1, isEmpty: false, isBlank: false, splitSegments: 1 };
  const ts: Record<string, unknown> = { ...jvm, ...(options.tsOverrides ?? {}) };
  const diffs = WHITESPACE_FIELDS
    .filter((field) => jvm[field] !== ts[field])
    .map((field) => ({ path: 'entries.syn-1.' + field, kind: 'value', kotlin: String(jvm[field]), ts: String(ts[field]) }));
  const compareReport = { ok: diffs.length === 0, comparedNodes: 5, diffs };
  return {
    classId: 'whitespace',
    classDoc,
    cases,
    compareReport,
    jvmRaw: { class: 'whitespace', entries: { 'syn-1': jvm } },
    tsRaw: { class: 'whitespace', entries: { 'syn-1': ts } },
    toolchain: { ok: true, kotlinc: '9.9.9', kotlin: '9.9.9' },
  };
}

test('语料取用：cases 由 semantic-corpus 导出生成，9 条且 id / 输入逐条对应', () => {
  const corpus = buildCorpus({ classes: 'whitespace' });
  assert.equal(corpus.classes.length, 1);
  const classDoc = corpus.classes[0];
  assert.equal(classDoc.id, 'whitespace');
  assert.equal(classDoc.inputs.length, 9, 'whitespace 应有 9 条语料');

  const cases = buildCases(classDoc);
  assert.equal(cases.class, 'whitespace');
  assert.equal(cases.schemaVersion, 1);
  assert.equal(cases.corpus, 'scripts/semantic-corpus.mjs');
  assert.deepEqual(
    cases.entries.map((entry) => entry.id),
    classDoc.inputs.map((item) => item.id),
    'cases 的 id 顺序必须与语料一致（语料已按 id 排序）',
  );
  for (const [index, entry] of cases.entries.entries()) {
    const item = classDoc.inputs[index];
    assert.equal(item.valueKind, 'stringEscaped', 'whitespace 类只应有 stringEscaped 值');
    assert.match(entry.inputEscaped, /^[\x20-\x7e]*$/, entry.id + ' 的转义形式必须是纯 ASCII');
    assert.equal(JSON.parse('"' + entry.inputEscaped + '"'), JSON.parse('"' + String(item.value) + '"'), entry.id + ' 生成输入与语料不一致');
  }
});

test('cases.generated.json：落盘字节 == serializeCases(buildCases(语料))，行式契约成立', { skip: skipReason }, () => {
  baseline();
  const classDoc = buildCorpus({ classes: 'whitespace' }).classes[0];
  const expected = serializeCases(buildCases(classDoc));
  assert.equal(readFileSync(CASES, 'utf8'), expected, 'cases 文件必须由语料确定性重建（不许手工漂移）');

  const parsed = verifyCasesText(expected, buildCases(classDoc));
  assert.equal(parsed.entries.length, 9);
  const rows = expected.split('\n').filter((line) => line.includes('"id":"'));
  assert.equal(rows.length, 9, '行式读取契约：一条语料一行');
  for (const entry of buildCases(classDoc).entries) {
    assert.ok(expected.includes('"inputEscaped":"' + entry.inputEscaped + '"'), entry.id + ' 的转义文本必须原样写入');
  }
});

test('CLI 主链：默认 fail-on-unexpected，逐列三态与条目级结论自洽，落盘与 stdout 同字节', { skip: skipReason }, () => {
  const run = baseline();
  const report = run.report;
  assert.equal(report.class, 'whitespace');
  assert.equal(report.failureMode, DEFAULT_FAILURE_MODE);
  assert.equal(report.summary.failureMode, DEFAULT_FAILURE_MODE);
  assert.equal(report.summary.inputs, 9);
  assert.equal(report.summary.okEntries + report.summary.failedEntries, 9);
  assert.equal(report.summary.columns, 45, '9 条 × 5 列');
  assert.equal(report.summary.okColumns + report.summary.unexpectedColumns, report.summary.columns);
  assert.equal(report.summary.exitCode, computeExitCode(report.summary, DEFAULT_FAILURE_MODE));
  assert.equal(run.code, report.summary.exitCode, '退出码只能来自所选失败模式');

  for (const entry of report.entries) {
    assert.equal(entry.columns.length, 5, entry.id + ' 应有 5 列对象');
    assert.deepEqual(entry.columns.map((column) => column.field), [...WHITESPACE_FIELDS], entry.id + ' 列序固定');
    assert.deepEqual(Object.keys(entry.jvm).sort(), [...WHITESPACE_FIELDS].sort(), entry.id + ' JVM 原始值应覆盖全部列');
    assert.deepEqual(Object.keys(entry.ts).sort(), [...WHITESPACE_FIELDS].sort(), entry.id + ' TS 原始值应覆盖全部列');
    for (const column of entry.columns) {
      assert.equal(column.actual, column.equal ? 'same' : 'diff', entry.id + '.' + column.field + ' actual 必须来自 JVM/TS 比较');
      assert.equal(column.ok, column.expected === column.actual, entry.id + '.' + column.field + ' ok = expected === actual');
      assert.ok(['same', 'diff'].includes(column.expected));
    }
    assert.deepEqual(entry.diffFields, entry.columns.filter((column) => column.actual === 'diff').map((column) => column.field));
    assert.deepEqual(entry.expectedFields, entry.columns.filter((column) => column.expected === 'diff').map((column) => column.field));
    assert.deepEqual(entry.unexpectedFields, entry.columns.filter((column) => !column.ok).map((column) => column.field));
    assert.equal(entry.ok, entry.unexpectedFields.length === 0, entry.id + ' 条目 ok = 所有列 ok');
    assert.equal(entry.expectMatch, entry.expected === entry.actual, entry.id + ' 条目级 expected/actual 聚合');
    assert.ok(explainEntry(entry).length > 20, entry.id + ' 必须给出「为什么算/不算不符」');
    assert.ok(Array.isArray(entry.inputCodepoints) && entry.inputCodepoints.length > 0);
    assert.equal(typeof entry.expectByField, 'object');
  }
  assert.equal(report.compare.diffs, report.summary.diffColumns, '比较器 diff 数应等于实测有差异的列数');

  assert.equal(readFileSync(join(run.outDir, 'diff-table.json'), 'utf8'), run.stdout, '--json 的 stdout 与落盘 json 必须同字节');
  const markdown = readFileSync(join(run.outDir, 'diff-table.md'), 'utf8');
  assert.match(markdown, /## 不符明细（实测 ≠ 期望：哪条、哪列、期望什么、实测什么）/);
  assert.match(markdown, /\| 条目 id \| 列 \| 期望 \| 实测 \| JVM 值 \| TS 值 \| 说明 \|/);
  assert.match(markdown, /## 逐列判定（每列 expected \/ actual \/ ok）/);
  assert.match(markdown, /## 语料 expect \/ expectByField vs 实测/);
  const detailSection = markdown.split('## 不符明细')[1].split('\n## ')[0];
  const detailRows = detailSection.split('\n').filter((line) => line.startsWith('| ws-'));
  assert.equal(detailRows.length, report.summary.unexpectedColumns, '不符明细行数应等于不符列数');
  const columnSection = markdown.split('## 逐列判定')[1].split('\n## ')[0];
  const columnRows = columnSection.split('\n').filter((line) => line.startsWith('| ws-'));
  assert.equal(columnRows.length, 45, '逐列判定表应有 45 行，实际 ' + String(columnRows.length));
});

test('JVM 结果可复现：kotlin 两次逐字节相同，且与报告中的 golden.kotlin.json 一致', { skip: skipReason }, () => {
  const run = baseline();
  const first = runKotlin();
  assert.equal(first.code, 0, 'kotlin 运行失败：' + first.stderr);
  const second = runKotlin();
  assert.equal(second.code, 0, 'kotlin 第二次运行失败：' + second.stderr);
  assert.equal(first.stdout, second.stdout, 'JVM 侧必须确定性：两次 stdout 逐字节相同');

  const parsed = JSON.parse(first.stdout) as { class: string; entries: Record<string, Record<string, unknown>> };
  assert.equal(parsed.class, 'whitespace');
  assert.equal(Object.keys(parsed.entries).length, 9);
  for (const entry of Object.values(parsed.entries)) {
    assert.deepEqual(Object.keys(entry).sort(), [...WHITESPACE_FIELDS].sort());
  }
  assert.equal(readFileSync(join(run.outDir, 'golden.kotlin.json'), 'utf8'), first.stdout, '报告里的 JVM golden 必须就是 harness 的原始输出');
});

test('TS 结果可复现：node 两次逐字节相同，且与报告中的 golden.ts.json 一致', { skip: skipReason }, () => {
  const run = baseline();
  const first = runTs();
  assert.equal(first.code, 0, 'node 运行 harness.ts 失败：' + first.stderr);
  const second = runTs();
  assert.equal(second.code, 0, 'node 第二次运行失败：' + second.stderr);
  assert.equal(first.stdout, second.stdout, 'TS 侧必须确定性：两次 stdout 逐字节相同');

  const parsed = JSON.parse(first.stdout) as { class: string; entries: Record<string, Record<string, unknown>> };
  assert.equal(Object.keys(parsed.entries).length, 9);
  for (const entry of Object.values(parsed.entries)) {
    assert.deepEqual(Object.keys(entry).sort(), [...WHITESPACE_FIELDS].sort());
  }
  assert.equal(readFileSync(join(run.outDir, 'golden.ts.json'), 'utf8'), first.stdout, '报告里的 TS golden 必须就是 harness 的原始输出');
});

test('判据正确：把 ws-200b-trim 的 trimmedLength 改成 999 → 只判该条该列不符', { skip: skipReason }, () => {
  const base = baseline();
  const variantDir = scratch();
  copyFileSync(CASES, join(variantDir, 'cases.generated.json'));

  const source = readFileSync(TS_HARNESS, 'utf8');
  const anchor = "parts.push(quoted(testCase.id) + ':' + encodeFields(measure(unescapeAscii(testCase.inputEscaped))));";
  assert.ok(source.includes(anchor), 'harness.ts 变异锚点缺失（改了实现就要同步改本测试的锚点）');
  const forced = [
    'const measured = measure(unescapeAscii(testCase.inputEscaped));',
    "    const verdict = testCase.id === 'ws-200b-trim' ? { ...measured, trimmedLength: 999 } : measured;",
    "    parts.push(quoted(testCase.id) + ':' + encodeFields(verdict));",
  ].join('\n    ');
  const variant = join(variantDir, 'harness.variant.ts');
  writeFileSync(variant, source.split(anchor).join(forced), 'utf8');

  const run = runCli(['--classes', classes, '--ts', variant, '--json']);
  const report = JSON.parse(run.stdout) as Report;
  assert.equal(run.code, report.summary.exitCode);
  assert.equal(run.code, 1, '人造的「实测 ≠ 期望」必须判失败（exit 1）：' + run.stderr);
  const target = report.entries.find((entry) => entry.id === 'ws-200b-trim');
  assert.ok(target !== undefined, '报告应包含 ws-200b-trim');
  assert.deepEqual(target.unexpectedFields, ['trimmedLength'], '只应判该条该列不符');
  assert.deepEqual(target.diffFields, ['trimmedLength'], '该条实测差异也只在这一列');
  assert.equal(target.ok, false);
  assert.equal(report.summary.unexpectedColumns, base.report.summary.unexpectedColumns + 1, '不符列数应恰好 +1');
  for (const entry of report.entries) {
    if (entry.id === 'ws-200b-trim') continue;
    const before = base.report.entries.find((item) => item.id === entry.id);
    assert.ok(before !== undefined);
    assert.deepEqual(entry.unexpectedFields, before.unexpectedFields, '未改动的条目判据不应变化：' + entry.id);
  }
});

test('逐列期望生效：非主列期望 diff → 该列差异算通过，条目 ok 且默认模式 exit 0', () => {
  const report = buildReport(syntheticInput({
    expect: 'same',
    expectByField: { splitSegments: 'diff' },
    tsOverrides: { splitSegments: 3 },
  }) as never);
  const entry = report.entries[0];
  const column = entry.columns.find((item: Column) => item.field === 'splitSegments');
  assert.equal(column.expected, 'diff', '非主列由 expectByField 覆盖');
  assert.equal(column.actual, 'diff');
  assert.equal(column.ok, true);
  assert.equal(entry.ok, true, '唯一差异列在期望内，条目应 ok');
  assert.deepEqual(entry.unexpectedFields, []);
  assert.deepEqual(entry.diffFields, ['splitSegments']);
  assert.equal(report.summary.unexpectedColumns, 0);
  assert.equal(report.summary.diffColumns, 1);
  assert.equal(report.summary.exitCode, 0, '默认模式：期望内差异算通过');
  assert.equal(computeExitCode(report.summary, 'fail-on-diff'), 1, '探索模式：有任何差异即失败');
  assert.equal(entry.expected, 'diff', '条目级期望 = 各列聚合');
  assert.equal(entry.actual, 'diff');
});

test('逐列期望生效：非主列期望 same 时同一差异判不符；主列由顶层 expect 表达', () => {
  const pass = buildReport(syntheticInput({
    expect: 'diff',
    expectByField: { splitSegments: 'same' },
    tsOverrides: { trimmed: 'a\u0301', trimmedLength: 2, isEmpty: true, isBlank: true },
  }) as never);
  const entry = pass.entries[0];
  assert.equal(entry.ok, true, 'trimmed 期望 diff 且实测 diff；splitSegments 期望 same 且实测 same');
  assert.equal(entry.columns.find((item: Column) => item.field === 'trimmed').expected, 'diff', '主列继承顶层 expect');
  assert.equal(entry.columns.find((item: Column) => item.field === 'splitSegments').expected, 'same', '非主列覆盖为 same');
  assert.deepEqual(entry.diffFields, ['trimmed', 'trimmedLength', 'isEmpty', 'isBlank'], '主列四列都实测差异');
  assert.deepEqual(entry.unexpectedFields, []);

  const fail = buildReport(syntheticInput({
    expect: 'diff',
    expectByField: { splitSegments: 'diff' },
    tsOverrides: { trimmed: 'a\u0301', trimmedLength: 2, isEmpty: true, isBlank: true },
  }) as never);
  assert.equal(fail.entries[0].ok, false, 'splitSegments 期望 diff 但实测 same → 不符');
  assert.deepEqual(fail.entries[0].unexpectedFields, ['splitSegments']);
  assert.equal(fail.summary.exitCode, 1);
});

test('逐列期望继承：无 expectByField 时所有列继承顶层 expect；期望 diff 却没 diff 也是不符', () => {
  const inherited = buildReport(syntheticInput({ expect: 'same', tsOverrides: { splitSegments: 3 } }) as never);
  assert.deepEqual(inherited.entries[0].columns.map((column: Column) => column.expected), ['same', 'same', 'same', 'same', 'same']);
  assert.deepEqual(inherited.entries[0].unexpectedFields, ['splitSegments']);
  assert.equal(inherited.summary.exitCode, 1);

  const missing = buildReport(syntheticInput({ expect: 'diff' }) as never);
  assert.equal(missing.summary.diffColumns, 0, '两侧全同 → 无实测差异');
  assert.equal(missing.summary.unexpectedColumns, 5, '顶层 expect=diff 覆盖全部 5 列，实测全同 → 5 列不符');
  assert.equal(missing.entries[0].ok, false);
  assert.equal(missing.summary.exitCode, 1, '默认模式：该 diff 却没 diff → 失败');
  assert.equal(computeExitCode(missing.summary, 'fail-on-diff'), 0, '探索模式：无实测差异 → 通过');
});

test('两种失败模式：同一份「两侧全同」数据下 --fail-on-unexpected exit 1、--fail-on-diff exit 0', { skip: skipReason }, () => {
  const base = baseline();
  const dir = scratch();
  const golden = readFileSync(join(base.outDir, 'golden.kotlin.json'), 'utf8');
  const allSame = join(dir, 'all-same.ts');
  writeFileSync(allSame, 'process.stdout.write(' + JSON.stringify(golden) + ');\n', 'utf8');

  const strict = runCli(['--classes', classes, '--ts', allSame, '--json']);
  const strictReport = JSON.parse(strict.stdout) as Report;
  assert.equal(strictReport.summary.diffColumns, 0, 'TS 侧直接复述 JVM 输出 → 无实测差异');
  assert.equal(strictReport.summary.unexpectedColumns, strictReport.summary.expectedDiffColumns, '无实测差异时，不符列 = 期望 diff 的列');
  assert.equal(strict.code, strictReport.summary.exitCode);
  assert.equal(strict.code, strictReport.summary.unexpectedColumns > 0 ? 1 : 0, '默认模式：该 diff 却没 diff → exit 1');
  assert.equal(strict.code, 1, '当前语料存在期望 diff 的列（ws-bom-trim / ws-3000-split），故默认模式必须 exit 1');
  assert.equal(strictReport.failureMode, 'fail-on-unexpected');

  const explore = runCli(['--classes', classes, '--ts', allSame, '--fail-on-diff', '--json']);
  const exploreReport = JSON.parse(explore.stdout) as Report;
  assert.equal(exploreReport.failureMode, 'fail-on-diff');
  assert.equal(explore.code, 0, '探索模式：没有任何差异 → exit 0');
  assert.equal(explore.code, exploreReport.summary.exitCode);

  const real = baseline();
  const both = runCli(['--classes', classes, '--fail-on-unexpected', '--fail-on-diff', '--json']);
  assert.equal(both.code, 2, '两种模式互斥 → 用法错误');
  assert.match(both.stderr, /互斥/);
  assert.equal(real.code, real.report.summary.exitCode);
});

test('类别未接入 / 未知类 / 空类 / 未知参数：exit 2 且文案可区分', () => {
  const unwired = runCli(['--class', 'codepoint']);
  assert.equal(unwired.code, 2, '未接入的类必须 exit 2');
  assert.match(unwired.stderr, /未接入/);
  assert.equal(unwired.stdout, '', 'exit 2 不应往 stdout 写半份报告');

  const unknown = runCli(['--class', 'bogus']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /未知类/);

  const empty = runCli(['--class', '']);
  assert.equal(empty.code, 2);

  const badFlag = runCli(['--nope']);
  assert.equal(badFlag.code, 2);
  assert.match(badFlag.stderr, /未知参数/);
});

test('--help：exit 0 且写清两种失败模式与 --out/--json', () => {
  const run = runCli(['--help']);
  assert.equal(run.code, 0);
  assert.match(run.stdout, /--class/);
  assert.match(run.stdout, /--out/);
  assert.match(run.stdout, /--json/);
  assert.match(run.stdout, /--fail-on-unexpected/);
  assert.match(run.stdout, /--fail-on-diff/);
  assert.match(run.stdout, /互斥/);
  assert.match(run.stdout, /逐列期望：expected = 语料条目的 expectByField\[列\] \?\? 顶层 expect/);
});

test('两次完整运行：diff-table.json / diff-table.md / 两侧 golden 逐字节相同', { skip: skipReason }, () => {
  const outA = join(workRoot, 'det-a');
  const outB = join(workRoot, 'det-b');
  const a = runCli(['--classes', classes, '--out', outA, '--json']);
  const b = runCli(['--classes', classes, '--out', outB, '--json']);
  assert.equal(a.code, b.code);
  assert.equal(a.stdout, b.stdout, '两次运行的 JSON 报告必须逐字节相同');
  for (const name of ['diff-table.json', 'diff-table.md', 'golden.kotlin.json', 'golden.ts.json']) {
    assert.equal(readFileSync(join(outA, name), 'utf8'), readFileSync(join(outB, name), 'utf8'), name + ' 两次运行应逐字节相同');
  }
});

test('语料不被篡改：报告逐条引用 expect / expectByField / why，条目结论与逐列判定一致', { skip: skipReason }, () => {
  const report = baseline().report;
  const classDoc = buildCorpus({ classes: 'whitespace' }).classes[0];
  assert.equal(report.entries.length, classDoc.inputs.length);
  classDoc.inputs.forEach((item, index) => {
    const entry = report.entries[index];
    assert.equal(entry.id, item.id);
    assert.equal(entry.expect, item.expect, '报告必须原样引用语料顶层 expect：' + item.id);
    assert.equal(entry.why, item.why, '报告必须原样引用语料 why：' + item.id);
    const byField = (item as { expectByField?: Record<string, string> }).expectByField ?? {};
    assert.deepEqual(entry.expectByField, byField, '报告必须原样引用语料 expectByField：' + item.id);
    for (const column of entry.columns) {
      assert.equal(column.expected, resolveExpectation(item, column.field), '该列期望必须与语料 resolveExpectation 同源：' + item.id + '.' + column.field);
    }
  });
  assert.equal(report.summary.unexpectedColumns, report.entries.reduce((sum, entry) => sum + entry.unexpectedFields.length, 0));
  assert.equal(report.summary.failedEntries, report.entries.filter((entry) => !entry.ok).length);
});
