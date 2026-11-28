// 维护提示：EXPECTED_IDS / EXPECTED_ACTUALS 是手写字面量契约——改 scripts/fixtures/self-check/** 的夹具必须同步改这两个常量，
// 否则本文件会红；反过来，一旦常量改成从 --json 输出反读，这层防漂移就失效了。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * scripts/self-check.mjs 的黑盒单测：只通过子进程 + 退出码/JSON 判定，不读脚本源码。
 *
 * 覆盖：
 *   - --json 契约：{ tool, ok, failCount, total, items[{id,title,impl,builtin,fixture,expected,actual,ok,
 *     mutation{naiveVerdict,naiveExitCode},note}] }，5 类 × 假绿/真红 = 10 项全 PASS、exit 0
 *   - 期望值硬编码：10 个 item 的 id 与 actual 逐字节等于本文件的常量表，不从 --json 输出反读
 *     （否则「自检的期望」与「自检的输出」互相指认，pass 不说明任何东西）
 *   - 变异验证：每个假绿 fixture 的朴素变异体必须判绿（naiveExitCode=0），否则 fixture 不成立
 *   - impl 如实：unknown-bucket 是内建（builtin=true + impl 写明「内建」）；其余四类必须是真实存在的
 *     <repo 相对路径>.ts:<行号>，且行号不超过该文件行数（只验字符串形态会让 src/ghost.ts:1 混过去）
 *   - 确定性：两次运行 JSON 逐字节一致（无时间戳/绝对临时路径）
 *   - 人读模式、--help / 未知参数退出码
 *   - 内建 bucket-guard 的直接契约：未知 rule 进 unknown 桶、各桶之和 == 总数，未知/不守恒都 exit 1
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'self-check.mjs');
const BUCKET_GUARD = join(ROOT, 'scripts', 'fixtures', 'self-check', 'bucket-guard.mjs');
const FIXTURES = join(ROOT, 'scripts', 'fixtures', 'self-check');

/** 硬编码的 id 表：5 类 × { fake-green, true-red }。改动 item 集合必须同步改这里。 */
const EXPECTED_IDS: string[] = [
  'closure-stub/fake-green',
  'closure-stub/true-red',
  'lint-fail-open/fake-green',
  'lint-fail-open/true-red',
  'no-items/fake-green',
  'no-items/true-red',
  'symlink-copy/fake-green',
  'symlink-copy/true-red',
  'unknown-bucket/fake-green',
  'unknown-bucket/true-red',
];

/**
 * 硬编码的关键判据期望（每类至少一条：退出码 / missingScenarios / arktsErrors / unknown / sum /
 * stubs 数量）。这些是「检查器必须给出的红」，不是从 self-check 自身输出反读出来的值。
 */
const EXPECTED_ACTUALS: Record<string, string> = {
  'no-items/fake-green': 'exit 1 / verdict=FAIL / missingScenarios=1',
  'no-items/true-red': 'exit 1 / verdict=FAIL / missingScenarios=0 / totalItems=1',
  'lint-fail-open/fake-green': 'exit 1 / pass=false / arktsErrors=1 / rules={}',
  'lint-fail-open/true-red': 'exit 1 / arktsErrors=1 / rules={"arkts-no-any-unknown":1}',
  'unknown-bucket/fake-green': 'exit 1 / unknown=2 / sum=2 / total=2 / conserved=true / buckets={"unknown":2}',
  'unknown-bucket/true-red': 'exit 1 / conserved=false / sum=1 / total=3 / unknown=0',
  'symlink-copy/fake-green': 'exit 2 / excluded 命中 app/src/main/java/x/Link.kt（reason=symlink-skipped）',
  'symlink-copy/true-red': 'exit 2 / excluded 命中 app/src/main/java/x/Escaped.kt（reason=symlink-skipped）',
  'closure-stub/fake-green': 'stubs=1 / mode=type-stub / file=src/main/java/y/Big.kt / stubSavedLines=10 / exit 0',
  'closure-stub/true-red': 'stubs=1 / mode=manual / stubLoc=null / exit 0',
};

interface Item {
  id: string;
  title: string;
  impl: string;
  builtin: boolean;
  fixture: string;
  expected: string;
  actual: string;
  ok: boolean;
  mutation: { naiveVerdict: 'green' | 'red'; naiveExitCode: number | null };
  note: string;
}

interface Payload {
  tool: string;
  version: number;
  ok: boolean;
  failCount: number;
  total: number;
  items: Item[];
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runSelf(args: string[]): RunResult {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** 只读断言共用一次运行结果（self-check 内部要起多个子进程，避免重复跑）。 */
let cachedPayload: Payload | null = null;

function jsonPayload(): Payload {
  if (cachedPayload !== null) return cachedPayload;
  const res = runSelf(['--json']);
  assert.equal(res.code, 0, 'self-check --json 必须 exit 0：' + res.stdout + res.stderr);
  cachedPayload = JSON.parse(res.stdout) as Payload;
  return cachedPayload;
}

function itemById(items: Item[], id: string): Item {
  const found = items.find((item) => item.id === id);
  assert.ok(found !== undefined, '缺少 item：' + id);
  return found as Item;
}

test('self-check --json：10 项全 ok、failCount=0、exit 0', () => {
  const payload = jsonPayload();
  assert.equal(payload.tool, 'self-check');
  assert.equal(payload.ok, true);
  assert.equal(payload.failCount, 0);
  assert.equal(payload.total, 10);
  assert.equal(payload.items.length, 10);
  for (const item of payload.items) {
    assert.equal(item.ok, true, item.id + ' 必须 ok=true（期望=' + item.expected + ' 实际=' + item.actual + '）');
    assert.ok(item.title.trim().length > 0, item.id + ' 缺 title');
  }
});

test('id 集合等于硬编码常量表（5 类 × fake-green/true-red），无重复', () => {
  const ids = jsonPayload().items.map((item) => item.id);
  assert.deepEqual([...ids].sort(), [...EXPECTED_IDS].sort());
  assert.equal(new Set(ids).size, ids.length, 'id 不得重复');
});

test('期望值硬编码：10 项 actual 逐字节等于常量表，不从被测输出反读期望', () => {
  const items = jsonPayload().items;
  const missing = EXPECTED_IDS.filter((id) => !items.some((item) => item.id === id));
  assert.deepEqual(missing, [], '常量表里的 id 必须都出现在 --json 里');
  for (const id of EXPECTED_IDS) {
    assert.equal(itemById(items, id).actual, EXPECTED_ACTUALS[id],
      id + ' 的判据与硬编码期望不一致（检查器口径变了，或自检开始自我指认）');
  }
});

test('变异证据：每类假绿 fixture 都真的骗过朴素实现（naiveVerdict=green、exit 0）', () => {
  const items = jsonPayload().items;
  const fakeGreens = EXPECTED_IDS.filter((id) => id.endsWith('/fake-green'));
  assert.equal(fakeGreens.length, 5, '5 类各要一个假绿 fixture');
  for (const id of fakeGreens) {
    const item = itemById(items, id);
    assert.equal(item.mutation.naiveVerdict, 'green',
      id + '：假绿 fixture 必须骗过朴素实现，否则不能证明「变异真红」（naive exit=' +
      String(item.mutation.naiveExitCode) + '）');
    assert.equal(item.mutation.naiveExitCode, 0, id + '：朴素实现必须 exit 0（判绿）');
  }
});

test('impl 如实：只有 unknown-bucket 内建；其余指向存在的真实文件，行号不超出文件行数', () => {
  const items = jsonPayload().items;
  const builtinItems = items.filter((item) => item.builtin);
  assert.deepEqual(builtinItems.map((item) => item.id).sort(),
    ['unknown-bucket/fake-green', 'unknown-bucket/true-red'], '只有 unknown-bucket 允许标 builtin');
  for (const item of builtinItems) {
    assert.ok(item.impl.includes('内建'), item.id + ' 的 impl 必须写明「内建」：' + item.impl);
  }
  for (const item of items.filter((row) => !row.builtin)) {
    const match = /^([^\s（(]+\.ts):(\d+)/.exec(item.impl);
    assert.ok(match !== null, item.id + ' 的 impl 必须以 <repo 相对路径>.ts:<行号> 开头：' + item.impl);
    const file = match[1];
    const line = Number(match[2]);
    assert.ok(!file.startsWith('..') && !file.startsWith('/'),
      item.id + ' 的 impl 必须是仓库内相对路径：' + file);
    const abs = join(ROOT, file);
    assert.ok(existsSync(abs), item.id + ' 的 impl 指向的文件不存在：' + file);
    const lineCount = readFileSync(abs, 'utf8').split(/\r?\n/).length;
    assert.ok(line >= 1 && line <= lineCount,
      item.id + ' 的 impl 行号 ' + line + ' 超出 ' + file + ' 的行数 ' + lineCount + '（' + item.impl + '）');
  }
});

test('确定性：两次运行 --json 逐字节一致（无时间戳/绝对临时路径泄漏）', () => {
  const first = runSelf(['--json']);
  const second = runSelf(['--json']);
  assert.equal(first.code, 0);
  assert.equal(second.code, 0);
  assert.equal(first.stdout, second.stdout, '同一输入两次运行的 JSON 必须完全一致');
  assert.ok(!first.stdout.includes(tmpdir()), 'JSON 不得泄漏临时目录绝对路径');
});

test('人读模式：10 行 PASS、无 FAIL、末行给通过数与 failCount', () => {
  const res = runSelf([]);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const lines = res.stdout.split('\n');
  const passLines = lines.filter((line) => line.startsWith('PASS  '));
  assert.equal(passLines.length, 10, '人读模式必须一行一项 PASS，实际：' + res.stdout);
  assert.equal(lines.filter((line) => line.startsWith('FAIL')).length, 0);
  assert.match(res.stdout, /self-check：10\/10 PASS，failCount=0/);
});

test('用法：未知参数 exit 2 并给用法提示；--help exit 0', () => {
  const bad = runSelf(['--bogus']);
  assert.equal(bad.code, 2, '未知参数必须 exit 2');
  assert.match(bad.stderr, /self-check: 未知参数/);
  assert.match(bad.stderr, /用法见/);
  const help = runSelf(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /退出码：0 = 全部通过/);
});

function runBucketGuard(input: string, extra: string[] = []): { code: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [BUCKET_GUARD, '--input', input, '--json', ...extra],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

test('内建 bucket-guard：未知 rule（"?"）进 unknown 桶且守恒，但 unknown 非空必须 FAIL', () => {
  const res = runBucketGuard(join(FIXTURES, 'bucket', 'violations-fallback.json'));
  assert.equal(res.code, 1, 'unknown 桶非空必须 exit 1：' + res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(parsed.unknown, 2);
  assert.equal(parsed.buckets.unknown, 2, '未知 rule 必须真的进 unknown 桶，不能丢弃');
  assert.equal(parsed.sum, 2, '各桶之和必须等于总数（守恒）');
  assert.equal(parsed.total, 2);
  assert.equal(parsed.conserved, true);
});

test('内建 bucket-guard：各桶之和 != 总数必须 FAIL（守恒破坏）', () => {
  const res = runBucketGuard(join(FIXTURES, 'bucket', 'violations-total-mismatch.json'));
  assert.equal(res.code, 1, '守恒破坏必须 exit 1：' + res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(parsed.conserved, false);
  assert.equal(parsed.sum, 1);
  assert.equal(parsed.total, 3);
  assert.equal(parsed.unknown, 0);
});

test('内建 bucket-guard：全部已知 rule 且守恒 → exit 0（不是永远红）', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'self-check-bucket-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'ok.json');
  writeFileSync(input, JSON.stringify({
    total: 2,
    violations: [{ rule: 'arkts-no-as-const' }, { rule: 'arkts-no-any-unknown' }],
  }), 'utf8');
  const res = runBucketGuard(input);
  assert.equal(res.code, 0, '已知规则且守恒必须 exit 0：' + res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(parsed.ok, true);
  assert.equal(parsed.unknown, 0);
  assert.equal(parsed.sum, 2);
});
