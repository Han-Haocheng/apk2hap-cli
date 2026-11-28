/**
 * scripts/semantic-diff.mjs 的契约单测 + 黑盒单测（whitespace 纵深切片）。
 *
 * 覆盖：
 *   1) 语料取用：cases 由 scripts/semantic-corpus.mjs 的导出生成，9 条逐条对应（不复制常量）；
 *   2) cases.generated.json：落盘字节 == serializeCases(buildCases(语料))，且「JSON 解析器 + 行式读取器」双读者都成立；
 *   3) CLI 主链：whitespace 跑通，报告结构完整，逐条 actual 与 diffFields 自洽，落盘与 stdout 同字节；
 *   4) JVM 结果可复现：kotlin 直接跑两次逐字节相同，且与报告里的 golden.kotlin.json 一致；
 *   5) TS 结果可复现：node 直接跑两次逐字节相同，且与报告里的 golden.ts.json 一致；
 *   6) 判据正确：人为把一条的 trimmedLength 改成 999 → exit 1，且只判该条该列（其余条目判据不变）；
 *   7) 类别未接入 / 未知类 / 空类 / 未知参数 → exit 2，文案可区分；
 *   8) --help → exit 0；
 *   9) 两次完整运行：diff-table.json / diff-table.md / 两侧 golden 逐字节相同；
 *  10) 语料 expect 与 why 不被篡改：报告逐条引用语料，expectMatch 与 (actual vs expect) 一致。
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
import { buildCorpus } from '../scripts/semantic-corpus.mjs';
import {
  CASES_REL,
  HARNESS_DIR_REL,
  TS_HARNESS_REL,
  WHITESPACE_FIELDS,
  buildCases,
  explainEntry,
  serializeCases,
  verifyCasesText,
} from '../scripts/semantic-diff.mjs';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface ReportEntry {
  id: string;
  inputEscaped: string;
  inputCodepoints: string[];
  expect: string;
  actual: string;
  expectMatch: boolean;
  jvm: Record<string, unknown>;
  ts: Record<string, unknown>;
  fields: Array<{ field: string; rule: string; note: string; jvm: string; ts: string; equal: boolean }>;
  diffFields: string[];
  why: string;
}

interface Report {
  class: string;
  corpus: { version: number; inputs: number };
  compare: { ok: boolean; comparedNodes: number; diffs: number };
  summary: {
    inputs: number;
    consistent: number;
    differs: number;
    expectMatch: number;
    expectMismatch: number;
    comparedNodes: number;
    exitCode: number;
  };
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

function tokenScratch(): string {
  const dir = join(workRoot, 'scratch-' + String(Math.random()).slice(2, 8));
  mkdirSync(dir, { recursive: true });
  return dir;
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
    // 转义形式对 JSON 解析器而言就是真实输入；语料里的转义文本同样如此 —— 两者必须同值。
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

test('CLI 主链：exit 1（存在真实差异），报告结构完整，落盘与 stdout 同字节', { skip: skipReason }, () => {
  const run = baseline();
  const report = run.report;
  assert.equal(report.class, 'whitespace');
  assert.equal(report.summary.inputs, 9);
  assert.equal(report.summary.consistent + report.summary.differs, 9);
  assert.equal(run.code, report.summary.differs === 0 ? 0 : 1, '退出码只由「是否存在真实差异」决定');
  assert.equal(report.summary.exitCode, run.code);
  assert.equal(report.compare.ok, report.summary.differs === 0);
  assert.equal(report.compare.diffs, report.entries.reduce((sum, entry) => sum + entry.diffFields.length, 0), '比较器 diff 数应等于各条差异列之和');
  assert.equal(report.summary.comparedNodes, report.compare.comparedNodes);

  for (const entry of report.entries) {
    assert.equal(entry.fields.length, 5, entry.id + ' 应有 5 列');
    assert.deepEqual(entry.fields.map((field) => field.field), [...WHITESPACE_FIELDS], entry.id + ' 列序固定');
    assert.deepEqual(Object.keys(entry.jvm).sort(), [...WHITESPACE_FIELDS].sort(), entry.id + ' JVM 原始值应覆盖全部列');
    assert.deepEqual(Object.keys(entry.ts).sort(), [...WHITESPACE_FIELDS].sort(), entry.id + ' TS 原始值应覆盖全部列');
    assert.deepEqual(entry.diffFields, entry.fields.filter((field) => !field.equal).map((field) => field.field), entry.id + ' diffFields 必须等于 unequal 的列');
    assert.equal(entry.actual, entry.diffFields.length === 0 ? 'same' : 'diff');
    assert.equal(entry.expectMatch, entry.actual === entry.expect);
    assert.ok(explainEntry(entry).length > 20, entry.id + ' 必须给出「为什么算/不算差异」');
    assert.ok(Array.isArray(entry.inputCodepoints) && entry.inputCodepoints.length > 0);
  }

  assert.equal(readFileSync(join(run.outDir, 'diff-table.json'), 'utf8'), run.stdout, '--json 的 stdout 与落盘 json 必须同字节');
  const markdown = readFileSync(join(run.outDir, 'diff-table.md'), 'utf8');
  assert.match(markdown, /\| 条目 id \| 输入（转义形式） \| JVM 结果 \| TS 结果 \| 是否一致 \| why/);
  assert.match(markdown, /## 每列判据/);
  assert.match(markdown, /## 语料 expect vs 实测/);
  for (const entry of report.entries) assert.ok(markdown.includes('| ' + entry.id + ' |'), 'markdown 表应逐条落行：' + entry.id);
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
  assert.equal(parsed.class, 'whitespace');
  assert.equal(Object.keys(parsed.entries).length, 9);
  for (const entry of Object.values(parsed.entries)) {
    assert.deepEqual(Object.keys(entry).sort(), [...WHITESPACE_FIELDS].sort());
  }
  assert.equal(readFileSync(join(run.outDir, 'golden.ts.json'), 'utf8'), first.stdout, '报告里的 TS golden 必须就是 harness 的原始输出');
});

test('判据正确：把 ws-200b-trim 的 trimmedLength 改成 999 → exit 1 且只判该条该列', { skip: skipReason }, () => {
  const base = baseline();
  const variantDir = tokenScratch();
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
  assert.equal(run.code, 1, '人造差异必须判 diff（exit 1）：' + run.stderr);
  const report = JSON.parse(run.stdout) as Report;
  const target = report.entries.find((entry) => entry.id === 'ws-200b-trim');
  assert.ok(target !== undefined, '报告应包含 ws-200b-trim');
  assert.deepEqual(target.diffFields, ['trimmedLength'], '只应判该条该列');
  assert.equal(target.actual, 'diff');
  assert.equal(target.expectMatch, false, '语料 expect=same，实测 diff → 必须标不符');
  assert.equal(report.summary.differs, base.report.summary.differs + 1, '差异条数应恰好 +1');
  for (const entry of report.entries) {
    if (entry.id === 'ws-200b-trim') continue;
    const before = base.report.entries.find((item) => item.id === entry.id);
    assert.ok(before !== undefined);
    assert.deepEqual(entry.diffFields, before.diffFields, '未改动的条目判据不应变化：' + entry.id);
  }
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

test('--help：exit 0 且列出 --class / --out / --json', () => {
  const run = runCli(['--help']);
  assert.equal(run.code, 0);
  assert.match(run.stdout, /--class/);
  assert.match(run.stdout, /--out/);
  assert.match(run.stdout, /--json/);
  assert.match(run.stdout, /退出码：0 = 全部一致；1 = 存在真实差异；2 = /);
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

test('语料不被篡改：报告逐条引用语料的 expect / why，expectMatch 与实测一致', { skip: skipReason }, () => {
  const report = baseline().report;
  const classDoc = buildCorpus({ classes: 'whitespace' }).classes[0];
  assert.equal(report.entries.length, classDoc.inputs.length);
  classDoc.inputs.forEach((item, index) => {
    const entry = report.entries[index];
    assert.equal(entry.id, item.id);
    assert.equal(entry.expect, item.expect, '报告必须原样引用语料 expect：' + item.id);
    assert.equal(entry.why, item.why, '报告必须原样引用语料 why：' + item.id);
    assert.equal(entry.expectMatch, entry.actual === item.expect, 'expectMatch 只能是「实测 vs 语料」：' + item.id);
  });
  assert.equal(report.summary.expectMismatch, report.entries.filter((entry) => !entry.expectMatch).length);
  assert.equal(report.summary.expectMatch, report.entries.filter((entry) => entry.expectMatch).length);
});
