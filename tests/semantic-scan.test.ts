/**
 * scripts/semantic-scan.mjs 的黑盒契约测试。
 * 覆盖：
 *   --json 形状固定（version/roots/findings 五字段/summary.byClass）、
 *   6 个 riskClass 齐活且计数与 findings 一致、负例零命中（注释与字面量里的 token 不误报）、
 *   --class 过滤、同一行同 (api,riskClass) 只记一次、
 *   退出码 0 / 1(--fail-on-risk) / 2(未知参数、未知 class、根不存在、根不是目录)、
 *   确定性（两次运行逐字节相同 + 排序单调 + 不含绝对路径）、
 *   excerpt 是源码原文且含触发 token、多根路径前缀、默认根为当前目录、跳过软链与 node_modules、--help。
 *
 * 跑法：node --test tests/semantic-scan.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RISK_CLASSES, VERSION } from '../scripts/semantic-scan.mjs';

interface TestHooks {
  after(fn: () => void): void;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface Finding {
  file: string;
  line: number;
  riskClass: string;
  api: string;
  excerpt: string;
}

interface Report {
  version: number;
  roots: string[];
  findings: Finding[];
  summary: { byClass: Record<string, number> };
}

const LF = String.fromCharCode(10);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCRIPT = join(ROOT, 'scripts', 'semantic-scan.mjs');
const FIX = join(ROOT, 'scripts', 'fixtures', 'semantic-scan');
const POSITIVE = join(FIX, 'positive');
const NEGATIVE = join(FIX, 'negative');
const MIXED = join(FIX, 'mixed');

function run(args: string[], cwd = ROOT): RunResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function jsonOf(result: RunResult): Report {
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout) as Report;
}

function tempDir(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-ss-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 写一个最小 Kotlin 夹具（内容里不放反斜杠，免得被当成转义）。 */
function writeKt(dir: string, name: string, lines: string[]): string {
  const target = join(dir, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, lines.join(LF) + LF, 'utf8');
  return target;
}

/** 读夹具源码行，用于核对 excerpt 是原文。 */
function sourceLines(dir: string, file: string): string[] {
  return readFileSync(join(dir, file), 'utf8').split(LF);
}

function findingOf(report: Report, file: string, line: number, api: string): Finding | undefined {
  return report.findings.find((item) => item.file === file && item.line === line && item.api === api);
}

test('RISK_CLASSES 与 VERSION 是对外契约', () => {
  assert.equal(VERSION, 1);
  assert.deepEqual(RISK_CLASSES, ['whitespace', 'codepoint', 'case', 'numeric', 'time', 'collection']);
});

test('--json 形状固定：version / roots / findings 五字段 / summary.byClass', () => {
  const result = run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json']);
  const report = jsonOf(result);
  assert.deepEqual(Object.keys(report).sort(), ['findings', 'roots', 'summary', 'version']);
  assert.equal(report.version, 1);
  assert.deepEqual(report.roots, ['scripts/fixtures/semantic-scan/positive']);
  assert.ok(report.findings.length > 0, '正例夹具必须报出命中');
  for (const item of report.findings) {
    assert.deepEqual(Object.keys(item).sort(), ['api', 'excerpt', 'file', 'line', 'riskClass']);
    assert.equal(typeof item.line, 'number');
    assert.ok(item.line >= 1);
    assert.ok(item.api.length > 0, 'api 是触发 token，不能为空');
    assert.ok(item.excerpt.length > 0, 'excerpt 不能为空');
  }
  assert.deepEqual(Object.keys(report.summary), ['byClass']);
  assert.deepEqual(Object.keys(report.summary.byClass), RISK_CLASSES);
});

test('6 类齐活：每类都有命中，且 byClass 计数与 findings 一致', () => {
  const report = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json']));
  for (const id of RISK_CLASSES) {
    assert.ok(report.summary.byClass[id] > 0, '夹具必须覆盖 ' + id);
    assert.ok(
      report.findings.some((item) => item.riskClass === id),
      'findings 里必须有 ' + id,
    );
  }
  const total = RISK_CLASSES.reduce((sum, id) => sum + report.summary.byClass[id], 0);
  assert.equal(total, report.findings.length, 'byClass 之和必须等于 findings 条数');
});

test('负例零命中：普通字符串操作、注释与字符串字面量里的 token 都不算', () => {
  const report = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/negative', '--json']));
  assert.deepEqual(report.findings, []);
  for (const id of RISK_CLASSES) assert.equal(report.summary.byClass[id], 0);
  const risky = run(['--root', 'scripts/fixtures/semantic-scan/negative', '--fail-on-risk']);
  assert.equal(risky.code, 0, '负例即使加了 --fail-on-risk 也必须 0');
});

test('同一行同 (api, riskClass) 只记一次，不同类同行各记一条', () => {
  const report = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/mixed', '--json']));
  const trimHits = report.findings.filter((item) => item.api === 'trim');
  assert.equal(trimHits.length, 2, '第 3 行与第 5 行各一次 trim');
  assert.equal(trimHits.filter((item) => item.line === 3).length, 1, 's.trim() + s.trim() 同一行只记一次');
  assert.equal(trimHits.filter((item) => item.line === 5).length, 1);
  const line5 = report.findings.filter((item) => item.line === 5);
  assert.equal(line5.length, 2, '同一行的 trim 与 lowercase() 属于不同 riskClass，都要报');
  assert.deepEqual(line5.map((item) => item.api).sort(), ['lowercase()', 'trim']);
  assert.deepEqual(line5.map((item) => item.riskClass).sort(), ['case', 'whitespace']);
});

test('--class 过滤只保留指定类', () => {
  const only = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json', '--class', 'time']));
  assert.ok(only.findings.length > 0);
  for (const item of only.findings) assert.equal(item.riskClass, 'time');
  assert.equal(only.summary.byClass.time, only.findings.length);
  for (const id of RISK_CLASSES) if (id !== 'time') assert.equal(only.summary.byClass[id], 0);

  const two = jsonOf(
    run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json', '--class=case,collection']),
  );
  const seen = new Set(two.findings.map((item) => item.riskClass));
  assert.deepEqual([...seen].sort(), ['case', 'collection']);
});

test('退出码：0 = 扫完 / 1 = --fail-on-risk 有命中 / 2 = 用法错误', () => {
  assert.equal(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json']).code, 0);
  assert.equal(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--fail-on-risk']).code, 1);

  const unknownArg = run(['--nope']);
  assert.equal(unknownArg.code, 2);
  assert.ok(unknownArg.stderr.includes('未知参数'));

  const unknownClass = run(['--root', 'scripts/fixtures/semantic-scan/positive', '--class', 'riskClass-bogus']);
  assert.equal(unknownClass.code, 2);
  assert.ok(unknownClass.stderr.includes('未知 riskClass'));

  const missingRoot = run(['--root', 'scripts/fixtures/semantic-scan/does-not-exist']);
  assert.equal(missingRoot.code, 2);
  assert.ok(missingRoot.stderr.includes('扫描根不存在'));

  const fileRoot = run(['--root', 'scripts/fixtures/semantic-scan/positive/WhitespaceSample.kt']);
  assert.equal(fileRoot.code, 2);
  assert.ok(fileRoot.stderr.includes('扫描根不是目录'));
});

test('空目录扫完即 0：没有源码文件不是用法错误', (t) => {
  const dir = tempDir(t);
  const empty = join(dir, 'empty');
  mkdirSync(empty, { recursive: true });
  const result = run(['--root', empty, '--json', '--fail-on-risk']);
  assert.equal(result.code, 0);
  const report = JSON.parse(result.stdout) as Report;
  assert.deepEqual(report.findings, []);
});

test('确定性：两次运行逐字节相同，findings 按 (file, line, riskClass, api) 单调', () => {
  const first = run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json']);
  const second = run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json']);
  assert.equal(first.stdout, second.stdout, '同输入必须逐字节相同');

  const report = jsonOf(first);
  const cmp = (a: Finding, b: Finding): number => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    if (a.riskClass !== b.riskClass) return a.riskClass < b.riskClass ? -1 : 1;
    return a.api < b.api ? -1 : a.api > b.api ? 1 : 0;
  };
  for (let index = 1; index < report.findings.length; index += 1) {
    assert.ok(
      cmp(report.findings[index - 1], report.findings[index]) <= 0,
      '排序必须单调：' + JSON.stringify(report.findings[index - 1]) + ' vs ' + JSON.stringify(report.findings[index]),
    );
  }
});

test('不含绝对路径：findings.file 与 roots 都是相对 POSIX 路径', () => {
  const report = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json']));
  for (const item of report.findings) {
    assert.ok(!item.file.startsWith('/'), 'file 不能是绝对路径：' + item.file);
    assert.ok(!item.file.includes(ROOT), 'file 不能含仓库绝对路径：' + item.file);
  }
  for (const root of report.roots) {
    assert.ok(!root.startsWith('/'), 'roots 不能是绝对路径：' + root);
    assert.ok(!root.includes(ROOT));
  }
});

test('excerpt 是源码原文：可对回文件，且含触发 token，JSON 里没有高亮字符', () => {
  const report = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json']));
  for (const item of report.findings) {
    assert.ok(!item.excerpt.includes('«') && !item.excerpt.includes('»'), 'JSON excerpt 保持原文，不加高亮');
    const raw = sourceLines(POSITIVE, item.file)[item.line - 1];
    assert.ok(
      raw.includes(item.excerpt),
      'excerpt 必须是源码原文片段：' + item.file + ':' + item.line + ' -> ' + item.excerpt,
    );
  }

  const tokens: Array<{ file: string; line: number; api: string; token: string }> = [
    { file: 'WhitespaceSample.kt', line: 5, api: 'trim', token: 'trim()' },
    { file: 'WhitespaceSample.kt', line: 7, api: 'replace(" ", "")', token: 'replace(" ", "")' },
    { file: 'WhitespaceSample.kt', line: 13, api: 'isEmpty', token: 'isEmpty()' },
    { file: 'CodepointSample.kt', line: 3, api: 'Regex', token: 'Regex(' },
    { file: 'CodepointSample.kt', line: 9, api: 'codePointCount', token: 'codePointCount' },
    { file: 'NumericSample.kt', line: 6, api: 'Double +=', token: 'sum += v' },
    { file: 'NumericSample.kt', line: 15, api: 'Math.round().toInt()', token: 'Math.round(x).toInt()' },
    { file: 'NumericSample.java', line: 9, api: '(int) Math.floor', token: '(int) Math.floor' },
    { file: 'CollectionSample.kt', line: 20, api: 'hashSetOf', token: 'hashSetOf' },
    { file: 'TimeSample.java', line: 8, api: 'new Date()', token: 'new Date()' },
  ];
  for (const item of tokens) {
    const hit = findingOf(report, item.file, item.line, item.api);
    assert.ok(hit, '缺少命中：' + item.file + ':' + item.line + ' ' + item.api);
    assert.ok(hit.excerpt.includes(item.token), 'excerpt 必须含触发 token：' + hit.excerpt);
  }
});

test('多根：file 前缀根目录 basename，避免同名撞车', () => {
  const report = jsonOf(
    run(['--root', 'scripts/fixtures/semantic-scan/positive', '--root', 'scripts/fixtures/semantic-scan/negative', '--json']),
  );
  assert.deepEqual(report.roots, [
    'scripts/fixtures/semantic-scan/positive',
    'scripts/fixtures/semantic-scan/negative',
  ]);
  assert.ok(report.findings.length > 0);
  for (const item of report.findings) {
    assert.ok(
      item.file.startsWith('positive/') || item.file.startsWith('negative/'),
      '多根时 file 必须带根 basename 前缀：' + item.file,
    );
  }
});

test('默认扫描根是当前目录', (t) => {
  const dir = tempDir(t);
  writeKt(dir, 'A.kt', ['package demo', '', 'fun f(s: String): Boolean = s.isBlank()']);
  const result = run(['--json'], dir);
  const report = jsonOf(result);
  assert.deepEqual(report.roots, ['.']);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].file, 'A.kt');
  assert.equal(report.findings[0].api, 'isBlank');
});

test('跳过 node_modules/.git 等目录，且不跟随软链（不成环、不进仓外）', (t) => {
  const dir = tempDir(t);
  writeKt(dir, 'src/Real.kt', ['package demo', '', 'fun f(s: String): Boolean = s.isBlank()']);
  writeKt(dir, 'node_modules/pkg/Bad.kt', ['package demo', '', 'fun g(s: String): Boolean = s.isBlank()']);
  writeKt(dir, '.git/hooks/Old.kt', ['package demo', '', 'fun h(s: String): Boolean = s.isBlank()']);
  symlinkSync(dir, join(dir, 'loop'));
  const report = jsonOf(run(['--root', dir, '--json']));
  assert.deepEqual(report.findings.map((item) => item.file), ['src/Real.kt']);
});

test('--help 退出码 0 且给出用法与退出码说明', () => {
  const result = run(['--help']);
  assert.equal(result.code, 0);
  assert.ok(result.stdout.includes('用法'));
  assert.ok(result.stdout.includes('退出码'));
  assert.ok(result.stdout.includes('--fail-on-risk'));
});

test('Kotlin 带 Locale 的 lowercase/uppercase 命中，与无参写法各自成条', () => {
  const report = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json', '--class', 'case']));
  const withLocale = report.findings.filter(
    (item) => item.api === 'lowercase(Locale)' || item.api === 'uppercase(Locale)',
  );
  const bare = report.findings.filter(
    (item) => item.api === 'lowercase()' || item.api === 'uppercase()',
  );
  assert.ok(withLocale.some((item) => item.api === 'lowercase(Locale)'), 's.lowercase(Locale.ROOT) 必须命中');
  assert.ok(withLocale.some((item) => item.api === 'uppercase(Locale)'), 's.uppercase(Locale.US) 必须命中');
  assert.ok(bare.some((item) => item.api === 'lowercase()'), '无参 lowercase() 仍要命中');
  assert.ok(bare.some((item) => item.api === 'uppercase()'), '无参 uppercase() 仍要命中');
  for (const item of withLocale) {
    assert.ok(item.excerpt.includes('Locale'), '带参写法的 excerpt 里必须看得到 Locale：' + item.excerpt);
  }

  const negative = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/negative', '--json']));
  assert.deepEqual(negative.findings, [], 'Locale.US 常量引用本身不是 case 风险');
});

test('字面量规则的 api 是源码原文 token，不是规范化写法', () => {
  const BS = String.fromCharCode(92);
  const DQ = String.fromCharCode(34);
  const literal = DQ + BS + BS + 's' + DQ;
  const report = jsonOf(run(['--root', 'scripts/fixtures/semantic-scan/positive', '--json', '--class', 'codepoint']));
  const hits = report.findings.filter((item) => item.api === literal);
  assert.ok(hits.length >= 1, '反斜杠 s 字面量的 api 必须是源码原文 ' + literal);
  for (const item of hits) {
    assert.ok(item.excerpt.includes(item.api), 'excerpt 里必须逐字含 api：' + item.excerpt);
  }
});
