/**
 * stage「未就绪」语义契约（#37 / #38）。
 *
 * 背景：stage 用 exit 3 结束表示「该阶段未就绪」（外部前置缺失）；可执行文件不在 PATH
 * （spawnSync ENOENT）同属外部前置缺失。两者都不该把整个 case 判成工程失败。
 * 真失败（退出码 1、超时、EACCES 之类非 ENOENT 的启动失败）仍必须 FAIL。
 *
 * 判据：
 *   - exit 3 → 该 stage SKIP；counts.skip=1、fail=0；保留 exitCode=3 与日志路径；整体 rc=3（未就绪，不是 1）；
 *   - ENOENT → 该 stage SKIP；summary 点名缺哪个可执行文件 + 怎么装/加 PATH；整体 rc=3；
 *   - exit 1 / EACCES → FAIL；整体 rc=1；
 *   - 清单显式 expect.exit=3 时仍是 PASS（不许把「所有 3」都当未就绪）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const CASE_CLI = join(repoRoot, 'cli', 'case.ts');

interface StageResult {
  name: string;
  status: string;
  exitCode: number | null;
  summary?: string;
  logPath?: string;
  optional?: boolean;
}

interface Report {
  pass: boolean;
  counts: { pass: number; warn: number; fail: number; skip: number };
  stages: StageResult[];
  skippedNonOptional?: number;
  skipReason?: string | null;
}

interface TestHooks {
  after(fn: () => void): void;
}

/** 用例环境：清掉会改变 codeRoot / 语料根的 env，避免并行套件互相影响。 */
const baseEnv: NodeJS.ProcessEnv = Object.assign({}, process.env);
delete baseEnv.APK2HAP_CODE_ROOT;
delete baseEnv.APK2HAP_PROJECT_ROOT;
delete baseEnv.APK2HAP_CASES_DIR;

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-notready-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 造一个只有 stages 的最小 case；cwd 与 cases/ 分开，产物落 cwd。 */
function makeCaseCorpus(t: TestHooks): string {
  const root = makeTmp(t);
  // 输出/日志目录：真正的执行 cwd 由调用方给
  mkdirSync(join(root, 'cases'), { recursive: true });
  mkdirSync(join(root, 'work'), { recursive: true });
  return root;
}

function putCase(casesDir: string, id: string, stages: Array<Record<string, unknown>>): void {
  const dir = join(casesDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'case.json'), JSON.stringify({
    schemaVersion: 1, id, title: id + ' probe', lang: 'jvm', mode: 'stages', stages,
  }, null, 2) + String.fromCharCode(10), 'utf8');
}

function runCase(root: string, id: string, extra: string[] = []): { code: number | null; stdout: string; stderr: string; report: Report | null } {
  const res = spawnSync(process.execPath, [CASE_CLI, '--case', id, '--cases-dir', join(root, 'cases'), ...extra], {
    cwd: join(root, 'work'), encoding: 'utf8', env: baseEnv,
  });
  const stdout = res.stdout ?? '';
  let report: Report | null = null;
  try {
    report = JSON.parse(stdout) as Report;
  } catch {
    report = null;
  }
  return { code: res.status, stdout, stderr: res.stderr ?? '', report };
}

function stageOf(report: Report | null, name: string): StageResult {
  assert.ok(report, '报告应为 JSON');
  const stage = report.stages.find((entry) => entry.name === name);
  assert.ok(stage, name + ' 应在报告里');
  return stage;
}

test('#37：stage 自己 exit 3 → 该 stage SKIP（保留 exitCode=3 与日志），整体 rc=3 而非 1', (t) => {
  const root = makeCaseCorpus(t);
  putCase(join(root, 'cases'), 'zz-exit3', [
    { name: 'probe', title: 'exit3 probe', argv: [process.execPath, '-e', 'process.exit(3)'], expect: { exit: 0 } },
  ]);

  const res = runCase(root, 'zz-exit3', ['--json']);
  assert.equal(res.code, 3, '未就绪的 rc 必须是 3（不是 1）：' + res.stdout + res.stderr);
  const report = res.report;
  assert.deepEqual(report?.counts, { pass: 0, warn: 0, fail: 0, skip: 1 }, 'counts 必须记 SKIP 而不是 FAIL');
  assert.equal(report?.pass, false, '未就绪仍不是全绿（但 rc=3，区别于失败）');
  assert.equal(report?.skippedNonOptional, 1);
  const stage = stageOf(report, 'probe');
  assert.equal(stage.status, 'SKIP', 'exit 3 不能记为 FAIL');
  assert.equal(stage.exitCode, 3, '必须保留 stage 真实的 exitCode=3');
  assert.match(String(stage.summary), /未就绪/, '摘要要说明是未就绪：' + String(stage.summary));
  assert.ok(stage.logPath, '日志路径必须保留');
  const log = readFileSync(join(root, 'work', String(stage.logPath)), 'utf8');
  assert.match(log, /退出码: 3/, '日志要留下真实退出码：' + log);
  assert.match(log, /状态: SKIP（未就绪）/, '日志要标明 SKIP 而不是 FAIL：' + log);

  // 纯文本判定口径：SKIPPED（外部前置缺失），不是 FAIL
  const human = runCase(root, 'zz-exit3');
  assert.equal(human.code, 3);
  assert.match(human.stdout, /SKIPPED（外部前置缺失）/, '人类可读结论不能是 FAIL：' + human.stdout);
});

test('#37：exit 3 的 SKIP 对 optional stage 仍然 rc=0（沿用既有 optional 语义）', (t) => {
  const root = makeCaseCorpus(t);
  putCase(join(root, 'cases'), 'zz-exit3-opt', [
    { name: 'probe', title: 'exit3 optional', argv: [process.execPath, '-e', 'process.exit(3)'], optional: true, expect: { exit: 0 } },
  ]);

  const res = runCase(root, 'zz-exit3-opt', ['--json']);
  assert.equal(res.code, 0, 'optional 的未就绪不阻断：' + res.stdout + res.stderr);
  assert.deepEqual(res.report?.counts, { pass: 0, warn: 0, fail: 0, skip: 1 });
  assert.equal(res.report?.pass, true);
  assert.equal(stageOf(res.report, 'probe').status, 'SKIP');
});

test('#38：可执行文件不在 PATH（spawn ENOENT）→ SKIP 且点名可执行文件与 PATH 装法，整体 rc=3', (t) => {
  const root = makeCaseCorpus(t);
  putCase(join(root, 'cases'), 'zz-enoent', [
    { name: 'golden', title: 'ENOENT probe', argv: ['apk2hap-not-on-path-test', '--version'], expect: { exit: 0 } },
  ]);

  const res = runCase(root, 'zz-enoent', ['--json']);
  assert.equal(res.code, 3, '缓存器缺失属外部前置缺失，rc 应为 3：' + res.stdout + res.stderr);
  assert.deepEqual(res.report?.counts, { pass: 0, warn: 0, fail: 0, skip: 1 }, 'ENOENT 不能进 FAIL 桶');
  const stage = stageOf(res.report, 'golden');
  assert.equal(stage.status, 'SKIP', 'ENOENT 不能记为 FAIL');
  assert.equal(stage.exitCode, null);
  assert.match(String(stage.summary), /apk2hap-not-on-path-test/, '摘要要点名缺哪个可执行文件：' + String(stage.summary));
  assert.match(String(stage.summary), /ENOENT/);
  assert.match(String(stage.summary), /PATH/, '摘要要说怎么修（加进 PATH / 安装）：' + String(stage.summary));
  assert.ok(stage.logPath && existsSync(join(root, 'work', String(stage.logPath))), '日志路径必须保留');
});

test('#37/#38：真失败仍然 FAIL —— 退出码 1 与 EACCES 都不能被误当未就绪', (t) => {
  const root = makeCaseCorpus(t);
  const notABin = join(root, 'not-a-bin');
  mkdirSync(notABin, { recursive: true });
  putCase(join(root, 'cases'), 'zz-fail', [
    { name: 'probe', title: 'exit1 probe', argv: [process.execPath, '-e', 'process.exit(1)'], expect: { exit: 0 } },
  ]);
  putCase(join(root, 'cases'), 'zz-eacces', [
    { name: 'probe', title: 'EACCES probe', argv: [notABin], expect: { exit: 0 } },
  ]);

  const fail = runCase(root, 'zz-fail', ['--json']);
  assert.equal(fail.code, 1, 'exit 1 必须仍是失败：' + fail.stdout + fail.stderr);
  assert.deepEqual(fail.report?.counts, { pass: 0, warn: 0, fail: 1, skip: 0 });
  assert.equal(stageOf(fail.report, 'probe').status, 'FAIL');
  assert.equal(stageOf(fail.report, 'probe').exitCode, 1);

  const eacces = runCase(root, 'zz-eacces', ['--json']);
  assert.equal(eacces.code, 1, '非 ENOENT 的启动失败必须仍是失败：' + eacces.stdout + eacces.stderr);
  assert.deepEqual(eacces.report?.counts, { pass: 0, warn: 0, fail: 1, skip: 0 });
  const stage = stageOf(eacces.report, 'probe');
  assert.equal(stage.status, 'FAIL');
  assert.match(String(stage.summary), /无法启动/, '摘要要保留启动失败原因：' + String(stage.summary));
});

test('#37：清单显式 expect.exit=3 时该 stage 仍是 PASS（不许把「所有 3」都转 SKIP）', (t) => {
  const root = makeCaseCorpus(t);
  putCase(join(root, 'cases'), 'zz-expect3', [
    { name: 'probe', title: 'expect3 probe', argv: [process.execPath, '-e', 'process.exit(3)'], expect: { exit: 3 } },
  ]);

  const res = runCase(root, 'zz-expect3', ['--json']);
  assert.equal(res.code, 0, '期望值吻合就是成功：' + res.stdout + res.stderr);
  assert.equal(res.report?.pass, true);
  assert.deepEqual(res.report?.counts, { pass: 1, warn: 0, fail: 0, skip: 0 });
  assert.equal(stageOf(res.report, 'probe').status, 'PASS');
});
