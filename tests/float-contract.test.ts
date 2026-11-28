/**
 * scripts/float-contract.mjs 的黑盒单测 + 精度判据单测。
 * 覆盖：上游表生成（排序 / sha / 文件 sha256 / 不含时间戳 / 逐字节确定性）、
 *       已提交 rules/float-contract.json 与现场重生成一致（防手抄）、
 *       三类产品夹具行为不同（真违规 / 不应报 / 表外）、--strict、--json 形状、退出码 0/1/2。
 *
 * 跑法：node --test tests/float-contract.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyExpression, f32Drift } from '../scripts/float-contract.mjs';

interface TestHooks {
  after(fn: () => void): void;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface TableEntry {
  symbol: string;
  kind: string;
  type: string;
  file: string;
  line: number;
  owner: string | null;
  paramIndex: number | null;
  fileSha256: string;
}

interface Violation {
  file: string;
  line: number;
  symbol: string;
  reason: string;
  detail: string;
  upstream: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCRIPT = join(ROOT, 'scripts', 'float-contract.mjs');
const FIX = join(ROOT, 'scripts', 'fixtures', 'float-contract');
const UPSTREAM = join(FIX, 'upstream');
const BAD = join(FIX, 'product-bad');
const CLEAN = join(FIX, 'product-clean');
const UNKNOWN = join(FIX, 'product-unknown');
const COMMITTED = join(ROOT, 'rules', 'float-contract.json');

function run(args: string[], cwd = ROOT): RunResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function sha256(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

function tempDir(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-fc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function parseJson(r: RunResult): {
  table: { entries: TableEntry[]; sha: string };
  violations: Violation[];
  unknown: { count: number; samples: Violation[] };
} {
  assert.ok(r.stdout.trim() !== '', 'stdout 不应为空，stderr=' + r.stderr);
  return JSON.parse(r.stdout);
}

test('f32 判据：整数与二进分数不漂移，0.1 / 0.3 / 大整数漂移', () => {
  assert.equal(f32Drift(3).drift, false);
  assert.equal(f32Drift(0.5).drift, false);
  assert.equal(f32Drift(0.25).drift, false);
  assert.equal(f32Drift(16777216).drift, false, '2^24 在 binary32 精确可表示');
  assert.equal(f32Drift(16777217).drift, true, '2^24+1 在 binary32 不精确');
  assert.equal(f32Drift(0.1).drift, true);
  assert.equal(f32Drift(0.30000000000000004).drift, true);

  const none = new Set<string>();
  assert.equal(classifyExpression('0.1', none).kind, 'literal-drift');
  assert.equal(classifyExpression('0.5', none).kind, 'exact');
  assert.equal(classifyExpression('Math.fround(0.1)', none).kind, 'shrunk');
  assert.equal(classifyExpression('Math.sqrt(2)', none).kind, 'math-writeback');
  assert.equal(classifyExpression('pad / 3', none).kind, 'divide-writeback');
  assert.equal(classifyExpression('a + 0.1', none).kind, 'accumulate-writeback');
  assert.notEqual(classifyExpression('1 + 2', none).kind, 'accumulate-writeback', '整数相加不是浮点累加');
  assert.equal(classifyExpression('total', none).kind, 'copy');
});

test('上游表：9 条、四类 kind、按 file/line 排序、sha 可重算、文件 sha256 命中、无时间戳', () => {
  const r = run(['--upstream', UPSTREAM, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const { table } = parseJson(r);
  assert.equal(table.entries.length, 9);
  assert.deepEqual(
    [...new Set(table.entries.map((e) => e.kind))].sort(),
    ['ctor-param', 'fun-param', 'val', 'var'],
    '四类 Float 声明都要覆盖：val / var / 构造参数 / 函数参数',
  );
  for (const entry of table.entries) {
    assert.equal(typeof entry.symbol, 'string');
    assert.ok(entry.symbol.length > 0);
    assert.ok(entry.line > 0);
    assert.equal(entry.type.startsWith('Float'), true);
    const source = readFileSync(join(UPSTREAM, entry.file));
    assert.equal(entry.fileSha256, sha256(source), entry.file + ' 的文件 sha256 必须与源文件一致');
  }
  const keys = table.entries.map((e) => e.file + ':' + String(e.line).padStart(4, '0') + ':' + (e.paramIndex ?? -1) + ':' + e.symbol);
  assert.deepEqual(keys, [...keys].sort(), '条目必须按 (file, line, paramIndex, symbol) 排序');
  assert.equal(table.sha, sha256(JSON.stringify(table.entries)), 'sha 必须可由 entries 重算');
  assert.doesNotMatch(r.stdout, /generatedAt|timestamp|\d{4}-\d{2}-\d{2}T/, '表里不允许出现时间戳');
});

test('上游表：同一输入两次生成逐字节相同，换绝对目录仍相同且不泄漏绝对路径', (t) => {
  const dir = tempDir(t);
  const a = join(dir, 'a', 'up');
  const b = join(dir, 'b', 'deep', 'up');
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  cpSync(UPSTREAM, a, { recursive: true });
  cpSync(UPSTREAM, b, { recursive: true });

  const outA1 = join(dir, 'a1.json');
  const outA2 = join(dir, 'a2.json');
  const outB = join(dir, 'b1.json');
  assert.equal(run(['--upstream', a, '--write-table', '--out', outA1]).code, 0);
  assert.equal(run(['--upstream', a, '--write-table', '--out', outA2]).code, 0);
  assert.equal(run(['--upstream', b, '--write-table', '--out', outB]).code, 0);

  const textA1 = readFileSync(outA1, 'utf8');
  assert.equal(textA1, readFileSync(outA2, 'utf8'), '同一输入重复生成必须逐字节相同');
  assert.equal(textA1, readFileSync(outB, 'utf8'), '换绝对目录后仍须逐字节相同（条目只存相对路径）');
  assert.equal(textA1.includes(tmpdir()), false, '表里不允许泄漏绝对路径');
  const doc = JSON.parse(textA1) as { schema: number; generator: string; shaScope: string; sha: string; entries: TableEntry[] };
  assert.equal(doc.schema, 1);
  assert.equal(doc.generator, 'scripts/float-contract.mjs');
  assert.equal(doc.shaScope, 'sha256(JSON.stringify(entries))');
  assert.equal(doc.sha, sha256(JSON.stringify(doc.entries)));
});

test('已提交 rules/float-contract.json 由工具从 cases/ + templates/ 现场生成（手抄会红）', (t) => {
  const dir = tempDir(t);
  const regenerated = join(dir, 'table.json');
  const r = run(['--upstream', 'cases', '--upstream', 'templates', '--write-table', '--out', regenerated]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(
    readFileSync(COMMITTED, 'utf8'),
    readFileSync(regenerated, 'utf8'),
    '规则表与现场重生成不一致；请跑 node scripts/float-contract.mjs --upstream cases --upstream templates --write-table 重新生成',
  );
  const doc = JSON.parse(readFileSync(COMMITTED, 'utf8')) as { sha: string; entries: TableEntry[] };
  assert.equal(doc.sha, sha256(JSON.stringify(doc.entries)));
  assert.ok(doc.entries.length > 0, 'cases/ 与 templates/ 下应能扫到上游 Float 字段');
  assert.deepEqual(
    [...new Set(doc.entries.map((e) => e.file.split('/')[0]))].sort(),
    ['cases', 'templates'],
    '两个上游根都要进表，并用根目录名做前缀',
  );
});

test('多根合并：条目按根目录名前缀区分且逐字节确定；同名根报用法错误', (t) => {
  const dir = tempDir(t);
  const sameA = join(dir, 'x', 'up');
  const sameB = join(dir, 'y', 'up');
  mkdirSync(sameA, { recursive: true });
  mkdirSync(sameB, { recursive: true });
  cpSync(UPSTREAM, sameA, { recursive: true });
  cpSync(UPSTREAM, sameB, { recursive: true });
  const dup = run(['--upstream', sameA, '--upstream', sameB]);
  assert.equal(dup.code, 2, '同名根必须报用法错误，stderr=' + dup.stderr);
  assert.match(dup.stderr, /同名/);

  const a = join(dir, 'cases-a');
  const b = join(dir, 'cases-b');
  cpSync(UPSTREAM, a, { recursive: true });
  cpSync(UPSTREAM, b, { recursive: true });
  const out1 = join(dir, 'm1.json');
  const out2 = join(dir, 'm2.json');
  assert.equal(run(['--upstream', a, '--upstream', b, '--write-table', '--out', out1]).code, 0);
  assert.equal(run(['--upstream', a, '--upstream', b, '--write-table', '--out', out2]).code, 0);
  const text = readFileSync(out1, 'utf8');
  assert.equal(text, readFileSync(out2, 'utf8'), '多根合并也必须逐字节确定');
  const doc = JSON.parse(text) as { entries: TableEntry[] };
  assert.equal(doc.entries.length, 18, '两个根各 9 条');
  assert.deepEqual(
    [...new Set(doc.entries.map((e) => e.file.split('/')[0]))].sort(),
    ['cases-a', 'cases-b'],
  );
  assert.equal(text.includes(dir), false, '多根合并同样不许泄漏绝对路径');
});

test('产品侧脏样例：7 处违规，四类赋值 + 传参，每条带 file:line / 字段名 / upstream 出处', () => {
  const r = run(['--upstream', UPSTREAM, '--product', BAD, '--json']);
  assert.equal(r.code, 1, '有违规必须退出码 1；stderr=' + r.stderr);
  const report = parseJson(r);
  assert.deepEqual(
    report.violations.map((v) => v.line + ':' + v.symbol + ':' + v.reason),
    [
      '6:gain:literal-drift',
      '8:peak:literal-drift',
      '10:peak:divide-writeback',
      '11:lastGain:accumulate-writeback',
      '12:volume:math-writeback',
      '14:sample:param-number',
      '15:factor:param-number',
    ],
  );
  for (const v of report.violations) {
    assert.equal(v.file, 'Bad.ts');
    assert.match(v.upstream, /^[^:]+[.]kt:\d+$/, '每条违规都要指回上游 .kt:行');
    assert.ok(v.detail.length > 0, '每条违规都要说清依据');
  }
  assert.equal(report.unknown.count, 0, '脏样例里不应有表外候选');
  assert.deepEqual(Object.keys(report).sort(), ['table', 'unknown', 'violations']);
  assert.deepEqual(Object.keys(report.unknown).sort(), ['count', 'samples']);
});

test('产品侧干净样例：整数 / 二进分数 / Math.fround 收缩 —— 0 违规且 0 表外', () => {
  const r = run(['--upstream', UPSTREAM, '--product', CLEAN, '--json']);
  assert.equal(r.code, 0, '不该报错；stderr=' + r.stderr);
  const report = parseJson(r);
  assert.equal(report.violations.length, 0);
  assert.equal(report.unknown.count, 0);
});

test('表外符号：默认只计数（exit 0 并列样例），--strict 才判违规（exit 1）', () => {
  const relaxed = run(['--upstream', UPSTREAM, '--product', UNKNOWN, '--json']);
  assert.equal(relaxed.code, 0, '默认不因表外符号失败');
  const relaxedReport = parseJson(relaxed);
  assert.equal(relaxedReport.violations.length, 0);
  assert.equal(relaxedReport.unknown.count, 3);
  assert.equal(relaxedReport.unknown.samples.length, 3);
  assert.ok(relaxedReport.unknown.samples.every((s) => s.symbol.length > 0 && s.reason.length > 0));

  const strict = run(['--upstream', UPSTREAM, '--product', UNKNOWN, '--strict', '--json']);
  assert.equal(strict.code, 1, '--strict 下表外符号算违规');
  const strictReport = parseJson(strict);
  assert.equal(strictReport.violations.length, 3);
  assert.ok(strictReport.violations.every((v) => v.reason === 'unknown-float-symbol'));
  assert.equal(strictReport.unknown.count, 0);
});

test('整数不误报：只写整数与精确二进分数的临时产品目录仍 exit 0', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'OnlyExact.ts'), [
    'export function onlyExact(metrics: AudioMetrics): void {',
    '  metrics.gain = 3;',
    '  metrics.peak = 2 + 3;',
    '  metrics.volume = 0;',
    '  AudioState.lastGain += 1;',
    '  mix(4, 1, 1);',
    '}',
    '',
  ].join('\n'), 'utf8');
  const r = run(['--upstream', UPSTREAM, '--product', dir, '--json']);
  assert.equal(r.code, 0, '整数与精确值不得判违规；stderr=' + r.stderr);
  const report = parseJson(r);
  assert.equal(report.violations.length, 0, JSON.stringify(report.violations));
  assert.equal(report.unknown.count, 0, JSON.stringify(report.unknown.samples));
});

test('退出码：用法错误 2，--help 0', () => {
  const usageCases: string[][] = [
    [],
    ['--bogus'],
    ['--write-table'],
    ['--product', CLEAN, '--table', '/tmp/apk2hap-missing-table.json'],
    ['--upstream', '/tmp/apk2hap-missing-dir'],
  ];
  for (const args of usageCases) {
    const r = run(args);
    assert.equal(r.code, 2, '参数 ' + JSON.stringify(args) + ' 应为用法错误 2；stderr=' + r.stderr);
    assert.match(r.stderr, /用法/, '用法错误要打印用法');
  }
  const help = run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--upstream/);
  assert.match(help.stdout, /退出码/);
});
