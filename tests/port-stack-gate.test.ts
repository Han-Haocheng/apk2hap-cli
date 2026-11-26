import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * 前置栈判定闸门（L1 detect-stack）的契约测试。
 *
 * 输入解析顺序（Lead 裁决 2026-11-21）：--stack-input（覆盖） > --src（默认） > 都没有 = exit 2。
 * 闸门默认开启，2/5/6 一律在入口 fail-closed，后续阶段一个都不跑；
 * --skip-stack-gate 仅供调试，且 stderr 与 stdout 摘要都必须可见。
 * 既有 tests/port.test.ts 的阶段机制用例在 runPort helper 里统一跳过闸门（不测栈判定）。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const portPath = join(repoRoot, 'cli', 'port.ts');
const fixtures = join(repoRoot, 'tests', 'fixtures', 'stack-gate');

interface TestHooks {
  after(fn: () => void): void;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function makeTmp(t: TestHooks, prefix = 'apk2hap-stack-gate-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runPort(args: string[], cwd: string): RunResult {
  const res = spawnSync(process.execPath, [portPath, ...args], { cwd, encoding: 'utf8' });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

function gateOf(report: Record<string, unknown>): Record<string, unknown> {
  const gate = report.stackGate;
  assert.ok(gate !== null && typeof gate === 'object', '报告应包含 stackGate 字段');
  return gate as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 默认判 --src：5（存在 external 路线）→ 拒绝执行转写阶段
// ---------------------------------------------------------------------------

test('栈判定闸门（默认 --src）：flutter 输入 → exit 5，且不进入任何转写阶段', (t) => {
  const dir = makeTmp(t);
  const res = runPort([
    '--src', join(fixtures, 'flutter'),
    '--stages', 'adapt',
    '--adapted', 'out/adapted',
  ], dir);

  assert.equal(res.code, 5, '应透出判定器的 5：\n' + res.stdout + res.stderr);
  assert.match(res.stderr, /存在 external 路线（exit 5），port 拒绝执行转写阶段/);
  assert.match(res.stderr, /route: recompile-flutter/);
  assert.match(res.stderr, /handoff-pack: .*handoff\.json/);
  assert.match(res.stderr, /limits: /);
  assert.match(res.stderr, /后续阶段一律不执行/);

  // 转写阶段一个都没跑：既没有阶段日志，也没有阶段执行摘要
  assert.equal(existsSync(join(dir, 'out', 'logs', 'adapt.log')), false, '不得生成 adapt 阶段日志');
  assert.equal(existsSync(join(dir, 'out', 'adapted')), false, '不得创建 adapt 输出目录');
  assert.doesNotMatch(res.stdout, /^(PASS|WARN|FAIL|SKIP)\s+adapt/m, '不得出现 adapt 阶段执行记录');

  // 报告落盘：0 个阶段 + stackGate 结论 + 交接包产物
  const report = readJson(join(dir, 'out', 'port-report.json'));
  assert.equal(report.pass, false);
  assert.deepEqual(report.stages, []);
  assert.equal(report.stoppedEarly, true);
  assert.deepEqual(report.remaining, ['adapt']);
  const gate = gateOf(report);
  assert.equal(gate.exitCode, 5);
  assert.equal(gate.route, 'recompile-flutter');
  assert.equal(gate.inputSource, '--src');
  assert.ok(String(gate.handoffPath).endsWith('handoff.json'));
  assert.equal(existsSync(join(dir, 'out', 'logs', 'stack', 'handoff.json')), true);
  assert.equal(existsSync(join(dir, 'out', 'logs', 'stack', 'verdict.json')), true);
  assert.equal(existsSync(join(dir, 'out', 'logs', 'stack-gate.log')), true);
});

// ---------------------------------------------------------------------------
// 默认判 --src：2（判不了输入类型）→ 打印 requiresHuman/candidates 并 exit 2
// ---------------------------------------------------------------------------

test('栈判定闸门（默认 --src）：空目录 → exit 2，打印 requiresHuman 与 candidates', (t) => {
  const dir = makeTmp(t);
  const empty = join(dir, 'empty-input');
  mkdirSync(empty);
  const res = runPort(['--src', empty, '--stages', 'analyze'], dir);

  assert.equal(res.code, 2, '应透出判定器的 2：\n' + res.stdout + res.stderr);
  assert.match(res.stderr, /无法判定输入类型（exit 2）/);
  assert.match(res.stderr, /requiresHuman: true/);
  assert.match(res.stderr, /candidates: \(none\)/);
  assert.equal(existsSync(join(dir, 'out', 'logs', 'analyze.log')), false, '不得执行 analyze');

  const report = readJson(join(dir, 'out', 'port-report.json'));
  assert.deepEqual(report.stages, []);
  const gate = gateOf(report);
  assert.equal(gate.exitCode, 2);
  assert.equal(gate.kind, 'unknown');
  assert.equal(gate.requiresHuman, true);
  assert.equal(gate.inputSource, '--src');
});

// ---------------------------------------------------------------------------
// 默认判 --src：0（本工具执行）→ 放行，原有阶段照常跑
// ---------------------------------------------------------------------------

test('栈判定闸门（默认 --src）：android 最小夹具 → 放行并继续原有阶段', (t) => {
  const dir = makeTmp(t);
  const res = runPort([
    '--src', join(fixtures, 'android'),
    '--stages', 'analyze',
  ], dir);

  assert.notEqual(res.code, 2, '闸门不得拒绝：\n' + res.stdout + res.stderr);
  assert.notEqual(res.code, 5);
  assert.notEqual(res.code, 6);
  // 放行时 stdout 摘要必须保留可检索的通过行
  assert.match(res.stdout, /栈判定通过：route=source-translate（kind=source-tree，confidence=medium/);
  assert.match(res.stdout, /analyze/, '放行后应继续跑 analyze 阶段');

  const report = readJson(join(dir, 'out', 'port-report.json'));
  const gate = gateOf(report);
  assert.equal(gate.exitCode, 0);
  assert.equal(gate.pass, true);
  assert.equal(gate.route, 'source-translate');
  assert.equal(gate.inputSource, '--src');
  const stages = report.stages as Array<Record<string, unknown>>;
  assert.deepEqual(stages.map((stage) => stage.name), ['analyze']);
});

// ---------------------------------------------------------------------------
// 没有任何可判输入（既无 --src 也无 --stack-input）→ 输入不合法 exit 2
// ---------------------------------------------------------------------------

test('栈判定闸门：缺 --src/--stack-input → 输入不合法 exit 2', (t) => {
  const dir = makeTmp(t);
  const res = runPort(['--stages', 'fidelity'], dir);

  assert.equal(res.code, 2, '缺少判定输入应按输入不合法处理：\n' + res.stdout + res.stderr);
  assert.match(res.stderr, /输入不合法（exit 2）/);
  assert.match(res.stderr, /缺少 --src\/--stack-input/);
  assert.equal(existsSync(join(dir, 'out', 'logs', 'fidelity.log')), false, '不得执行 fidelity');

  const report = readJson(join(dir, 'out', 'port-report.json'));
  assert.deepEqual(report.stages, []);
  const gate = gateOf(report);
  assert.equal(gate.exitCode, 2);
  assert.equal(gate.inputSource, null);
});

// ---------------------------------------------------------------------------
// --stack-input 覆盖 --src（用于判 APK 或另一个工程树）
// ---------------------------------------------------------------------------

test('栈判定闸门：--stack-input 覆盖 --src（--src 是 TS 目录时仍能判出 flutter）', (t) => {
  const dir = makeTmp(t);
  const tsDir = join(dir, 'ts-src');
  mkdirSync(tsDir);
  writeFileSync(join(tsDir, 'a.ts'), 'export const a = 1;\n', 'utf8');
  const res = runPort([
    '--src', tsDir,
    '--stack-input', join(fixtures, 'flutter'),
    '--stages', 'adapt',
    '--adapted', 'out/adapted',
  ], dir);

  assert.equal(res.code, 5, '覆盖输入应判成 flutter（external）：\n' + res.stdout + res.stderr);
  assert.match(res.stderr, /route: recompile-flutter/);
  const report = readJson(join(dir, 'out', 'port-report.json'));
  const gate = gateOf(report);
  assert.equal(gate.exitCode, 5);
  assert.equal(gate.inputSource, '--stack-input');
});

// ---------------------------------------------------------------------------
// --skip-stack-gate：显式跳过，stderr 与 stdout 摘要都可见
// ---------------------------------------------------------------------------

test('--skip-stack-gate：闸门被跳过且日志可见（同一 flutter 输入不再 exit 5）', (t) => {
  const dir = makeTmp(t);
  const res = runPort([
    '--src', join(fixtures, 'flutter'),
    '--skip-stack-gate',
    '--stages', 'fidelity',
  ], dir);

  assert.notEqual(res.code, 5, '跳过闸门后不应再被 external 拦下：\n' + res.stdout + res.stderr);
  assert.match(res.stderr, /已跳过栈判定闸门/);
  assert.match(res.stdout, /已跳过栈判定闸门/);
  assert.equal(existsSync(join(dir, 'out', 'logs', 'stack-gate.log')), false, '跳过后不写闸门产物');
  assert.equal(existsSync(join(dir, 'out', 'logs', 'fidelity.log')), true, '跳过后应照常跑阶段');

  const report = readJson(join(dir, 'out', 'port-report.json'));
  assert.equal('stackGate' in report, false, '闸门未执行时报告不写 stackGate 字段');
});

// ---------------------------------------------------------------------------
// --gate-mode confirm（B 方案）：2/5/6 写决策请求（退出码不变）；0+blockers 写 advisory
// ---------------------------------------------------------------------------

const detectFixtures = join(repoRoot, 'tests', 'fixtures', 'detect-stack');

function decisionPath(dir: string): string {
  return join(dir, 'out', 'logs', 'stack', 'decision-request.json');
}

function readDecision(dir: string): Record<string, unknown> {
  return readJson(decisionPath(dir));
}

function blockersOf(request: Record<string, unknown>): Array<{ module: string; route: string; reason: string }> {
  const verdict = request.verdict as Record<string, unknown>;
  const blockers = verdict.blockers;
  assert.ok(Array.isArray(blockers), 'decision-request.verdict.blockers 必须是数组');
  return blockers as Array<{ module: string; route: string; reason: string }>;
}

test('confirm + 判不了（空目录）→ exit 2、decision=pending，提示只走 stderr', (t) => {
  const dir = makeTmp(t);
  const empty = join(dir, 'empty-input');
  mkdirSync(empty);
  const res = runPort(['--src', empty, '--stages', 'analyze', '--gate-mode', 'confirm'], dir);

  assert.equal(res.code, 2, res.stdout + res.stderr);
  assert.equal(existsSync(decisionPath(dir)), true, 'confirm 模式必须写决策请求');
  const request = readDecision(dir);
  assert.equal(request.schema, 1);
  assert.equal(request.decision, 'pending');
  assert.equal(request.exitCode, 2);
  assert.match(String(request.createdAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  const input = request.input as Record<string, unknown>;
  assert.equal(input.inputSource, '--src');
  assert.equal(typeof input.root, 'string');
  const verdict = request.verdict as Record<string, unknown>;
  assert.equal(verdict.kind, 'unknown');
  assert.equal(verdict.projectRoute, null);
  assert.equal(verdict.confidence, 'low');
  assert.equal(verdict.requiresHuman, true);
  assert.deepEqual(verdict.candidates, []);
  assert.deepEqual(blockersOf(request), []);
  assert.deepEqual(verdict.residual, []);
  assert.ok(Array.isArray(request.requiredInputs));
  assert.ok((request.requiredInputs as unknown[]).length > 0, 'unknown 输入必须给 requiredInputs');
  assert.equal(request.handoffPath, null);
  assert.match(String(request.recommendedAction), /补输入/);
  assert.match(res.stderr, /需要决策：.*（见 out\/logs\/stack\/decision-request\.json）/);
  assert.doesNotMatch(res.stdout, /需要决策/, '提示不能污染 stdout');
});

test('confirm + external（cordova 夹具）→ exit 5，handoffPath 非空且文件存在', (t) => {
  const dir = makeTmp(t);
  const res = runPort([
    '--src', join(detectFixtures, 'cordova-app'),
    '--stages', 'adapt',
    '--gate-mode', 'confirm',
  ], dir);

  assert.equal(res.code, 5, res.stdout + res.stderr);
  const request = readDecision(dir);
  assert.equal(request.decision, 'pending');
  assert.equal(request.exitCode, 5);
  assert.equal(request.handoffPath, 'out/logs/stack/handoff.json');
  assert.equal(existsSync(join(dir, String(request.handoffPath))), true, 'handoff 文件必须真实存在');
  assert.deepEqual(request.requiredInputs, ['handoff.json 的全部 limits 已读']);
  assert.match(String(request.recommendedAction), /不要在 port 内硬转/);
  const verdict = request.verdict as Record<string, unknown>;
  assert.equal(verdict.projectRoute, 'recompile-cordova');
  assert.match(res.stderr, /需要决策：不要在 port 内硬转/);
  assert.equal(existsSync(join(dir, 'out', 'logs', 'adapt.log')), false, '仍不进入转写阶段');
});

test('confirm + 全部不可迁移（plain.apk）→ exit 6，requiredInputs 为空数组', (t) => {
  const dir = makeTmp(t);
  const res = runPort([
    '--stack-input', join(detectFixtures, 'apk', 'plain.apk'),
    '--stages', 'analyze',
    '--gate-mode', 'confirm',
  ], dir);

  assert.equal(res.code, 6, res.stdout + res.stderr);
  const request = readDecision(dir);
  assert.equal(request.decision, 'pending');
  assert.equal(request.exitCode, 6);
  assert.deepEqual(request.requiredInputs, []);
  assert.equal(request.handoffPath, null);
  const verdict = request.verdict as Record<string, unknown>;
  assert.equal(verdict.kind, 'apk');
  const blockers = blockersOf(request);
  assert.ok(blockers.length > 0);
  assert.deepEqual(Object.keys(blockers[0]).sort(), ['module', 'reason', 'route']);
  assert.match(res.stderr, /需要决策：本次无可迁移部分，终止/);
});

test('confirm + 0 但有 blockers（android-scope）→ decision=advisory，阶段照常执行', (t) => {
  const dir = makeTmp(t);
  const res = runPort([
    '--src', join(fixtures, 'android-scope'),
    '--stages', 'analyze',
    '--gate-mode', 'confirm',
  ], dir);

  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.match(res.stderr, /提示：有 1 个阻塞模块，见 out\/logs\/stack\/decision-request\.json/);
  const request = readDecision(dir);
  assert.equal(request.decision, 'advisory');
  assert.equal(request.exitCode, 0);
  assert.match(String(request.recommendedAction), /继续执行/);
  assert.deepEqual(blockersOf(request).map((blocker) => blocker.module), ['baselineprofile']);
  // 不阻断：阶段照常执行
  assert.equal(existsSync(join(dir, 'out', 'logs', 'analyze.log')), true, 'advisory 不得阻断阶段');
  const report = readJson(join(dir, 'out', 'port-report.json'));
  assert.equal((report.stages as Array<Record<string, unknown>>)[0].name, 'analyze');
});

test('confirm + 0 且无 blockers（android 夹具）→ 不产生 decision-request.json', (t) => {
  const dir = makeTmp(t);
  const res = runPort([
    '--src', join(fixtures, 'android'),
    '--stages', 'analyze',
    '--gate-mode', 'confirm',
  ], dir);

  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(existsSync(decisionPath(dir)), false, '无 blockers 的 0 判定不写决策请求');
  assert.doesNotMatch(res.stderr, /需要决策|提示：有/);
});

test('strict（默认）+ 判不了 → exit 2 且不产生 decision-request.json', (t) => {
  const dir = makeTmp(t);
  const empty = join(dir, 'empty-input');
  mkdirSync(empty);
  // 先用 confirm 留一份旧决策请求，再切 strict：strict 不得保留/产生该文件
  const seeded = runPort(['--src', empty, '--stages', 'analyze', '--gate-mode', 'confirm'], dir);
  assert.equal(seeded.code, 2, seeded.stdout + seeded.stderr);
  assert.equal(existsSync(decisionPath(dir)), true);
  const res = runPort(['--src', empty, '--stages', 'analyze'], dir);
  assert.equal(res.code, 2, res.stdout + res.stderr);
  assert.equal(existsSync(decisionPath(dir)), false, 'strict 模式严禁产生/保留决策请求');
  assert.doesNotMatch(res.stderr, /需要决策|提示：有/);

  // 显式 --gate-mode strict 与默认等价
  const explicit = makeTmp(t);
  const empty2 = join(explicit, 'empty-input');
  mkdirSync(empty2);
  const res2 = runPort(['--src', empty2, '--stages', 'analyze', '--gate-mode', 'strict'], explicit);
  assert.equal(res2.code, 2, res2.stdout + res2.stderr);
  assert.equal(existsSync(decisionPath(explicit)), false);

  // 非法取值仍是用法错误 exit 2
  const bad = runPort(['--src', empty, '--gate-mode', 'auto'], dir);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /--gate-mode 只能是 strict 或 confirm/);
});
