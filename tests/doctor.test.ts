import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** 直接测仓库里的 cli/doctor.ts；所有用例都在临时目录里造假工程/假 SDK，不依赖真实环境。 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const doctorPath = join(repoRoot, 'cli', 'doctor.ts');

interface TestHooks {
  after(fn: () => void): void;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface CheckRecord {
  id: string;
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  message: string;
  fix: string | null;
  anchor: string;
}

interface ReportRecord {
  ok: boolean;
  counts: { pass: number; warn: number; fail: number; skip: number };
  checks: CheckRecord[];
  infos: Array<{ id: string; title: string; level: string; message: string }>;
  inputs: Record<string, unknown>;
  env: Record<string, unknown>;
  /** 构建/版本段（issue #35）：与 build-info.json、`--version --json` 同源。 */
  build: {
    name: string;
    version: string;
    prefix: string;
    source: 'dist' | 'source';
    gitSha: string;
    dirty: boolean;
    gitBranch: string | null;
    commitDate: string | null;
    pushed: boolean | null;
  };
}

/**
 * doctor 的 item 集是固定常量：与机器上装了什么、是否传了 --project/--case 都无关；
 * 缺输入/缺工具只把该条降级为 SKIP（带 reason + 修法），不会整条消失。
 */
const EXPECTED_CHECK_IDS = [
  'sdk', 'hvigor', 'build-profile', 'sdk-version', 'runtime-os', 'device-types',
  'ets-dir', 'entry-page', 'app-scope', 'node-home', 'jvm-toolchain', 'env-align',
  'case-golden', 'case-actual',
];

function statusOf(report: ReportRecord, id: string): string {
  return checkOf(report, id).status;
}

/** 计数必须由 item 集自身推导：pass+warn+fail+skip == items.length，且 ok 只由 FAIL 决定。 */
function assertItemSet(report: ReportRecord): void {
  assert.deepEqual(
    report.checks.map((check) => check.id),
    EXPECTED_CHECK_IDS,
    'item 集必须固定、有序且与环境无关',
  );
  const derived = {
    pass: report.checks.filter((check) => check.status === 'PASS').length,
    warn: report.checks.filter((check) => check.status === 'WARN').length,
    fail: report.checks.filter((check) => check.status === 'FAIL').length,
    skip: report.checks.filter((check) => check.status === 'SKIP').length,
  };
  assert.deepEqual(report.counts, derived, '计数必须与逐项状态一致，不许写死');
  assert.equal(
    report.counts.pass + report.counts.warn + report.counts.fail + report.counts.skip,
    report.checks.length,
    'pass+warn+fail+skip 必须等于 items 数',
  );
  assert.equal(report.checks.length, EXPECTED_CHECK_IDS.length, 'items 数必须等于固定 item 集长度');
  assert.equal(report.ok, report.counts.fail === 0, 'ok 只由 FAIL 决定（WARN/SKIP 不阻塞）');
  for (const check of report.checks) {
    assert.equal(typeof check.message, 'string');
    assert.ok(check.message.length > 0, check.id + ' 必须有 message（SKIP 也要写 reason）');
    assert.equal(typeof check.anchor, 'string');
    if (check.status === 'SKIP') {
      assert.ok(typeof check.fix === 'string' && check.fix.length > 0, check.id + ' 为 SKIP 时必须给修法');
    }
  }
}

const SDK_SUBDIRS = ['ets', 'js', 'native', 'toolchains', 'previewer'];

/** 故意用 JSON5 语法（注释、无引号 key、单引号、尾逗号），顺带测解析器。 */
const PROFILE_JSON5 = [
  '// 假工程的 build-profile（JSON5 fixture）',
  '{',
  '  app: {',
  '    products: [',
  '      {',
  "        name: 'default',",
  "        compileSdkVersion: '26.0.0',",
  "        compatibleSdkVersion: '26.0.0',",
  "        targetSdkVersion: '26.0.0',",
  "        runtimeOS: 'OpenHarmony',",
  '      },',
  '    ],',
  "    buildModeSet: [{ name: 'debug' }, { name: 'release' },],",
  '  },',
  '  modules: [',
  "    { name: 'entry', srcPath: './entry', targets: [{ name: 'default', applyToProducts: ['default'] }] },",
  '  ],',
  '}',
  '',
].join('\n');

const MODULE_JSON5 = [
  '{',
  '  module: {',
  "    name: 'entry',",
  "    type: 'entry',",
  "    deviceTypes: ['default'],",
  '  },',
  '}',
  '',
].join('\n');

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-doctor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeEnv(t: TestHooks) {
  const root = makeTmp(t);
  const sdk = join(root, 'sdk');
  for (const sub of SDK_SUBDIRS) mkdirSync(join(sdk, '26.0.0', sub), { recursive: true });

  const hvigor = join(root, 'hvigor');
  mkdirSync(join(hvigor, '@ohos', 'hvigor', 'bin'), { recursive: true });
  writeFileSync(join(hvigor, '@ohos', 'hvigor', 'bin', 'hvigor.js'), '\n', 'utf8');

  const project = join(root, 'project');
  mkdirSync(join(project, 'entry', 'src', 'main', 'ets', 'pages'), { recursive: true });
  mkdirSync(join(project, 'AppScope'), { recursive: true });
  writeFileSync(join(project, 'build-profile.json5'), PROFILE_JSON5, 'utf8');
  writeFileSync(join(project, 'entry', 'src', 'main', 'module.json5'), MODULE_JSON5, 'utf8');
  writeFileSync(join(project, 'entry', 'src', 'main', 'ets', 'pages', 'Index.ets'), '\n', 'utf8');
  writeFileSync(join(project, 'AppScope', 'app.json5'), JSON.stringify({ app: { bundleName: 'x' } }), 'utf8');

  const caseDir = join(root, 'case');
  mkdirSync(caseDir, { recursive: true });
  writeFileSync(join(caseDir, 'golden.json'), '[]', 'utf8');
  writeFileSync(join(caseDir, 'actual.json'), '[]', 'utf8');

  // 假 NODE_HOME：让 node-home 检查不依赖宿主机 /usr/bin/node
  const nodeHome = join(root, 'nodebin');
  mkdirSync(nodeHome, { recursive: true });
  writeFileSync(join(nodeHome, 'node'), '\n', 'utf8');

  return { root, sdk, hvigor, project, caseDir, nodeHome };
}

let cachedNodeHome: string | null = null;

/** 默认 NODE_HOME 用共享假目录：node-home 检查不依赖宿主机 /usr/bin 下有没有 node。 */
function defaultNodeHome(): string {
  if (cachedNodeHome === null) {
    const dir = mkdtempSync(join(tmpdir(), 'doctor-nodehome-'));
    writeFileSync(join(dir, 'node'), '', 'utf8');
    const cleanup = dir;
    process.on('exit', () => rmSync(cleanup, { recursive: true, force: true }));
    cachedNodeHome = dir;
  }
  return cachedNodeHome;
}

function runDoctor(
  args: string[],
  cwd: string,
  envOverride: Record<string, string> = {},
): RunResult {
  const res = spawnSync(process.execPath, [doctorPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      OHOS_BASE_SDK_HOME: '',
      HVIGOR_HOME: '',
      NODE_HOME: defaultNodeHome(),
      PATH: defaultJvmBin(),
      ...envOverride,
    },
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function fullArgs(env: { sdk: string; hvigor: string; project: string; caseDir: string }): string[] {
  return ['--project', env.project, '--sdk', env.sdk, '--hvigor', env.hvigor, '--case', env.caseDir];
}

function readJson(path: string): ReportRecord {
  return JSON.parse(readFileSync(path, 'utf8')) as ReportRecord;
}

function checkOf(report: ReportRecord, id: string): CheckRecord {
  const found = report.checks.find((check) => check.id === id);
  assert.ok(found, '报告里应有检查项：' + id);
  return found;
}


/** 造一个假 JVM PATH：java/kotlinc 都是 shell 脚本，避免用例依赖宿主机 JVM。 */
function makeJvmBin(javaVersion = '17.0.9', kotlinVersion: string | null = '1.9.24'): string {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-jvm-'));
  const sh = '#!/bin/sh';
  writeFileSync(join(dir, 'java'), [sh, 'echo "openjdk version ' + javaVersion + ' 2024-01-01" >&2', ''].join(String.fromCharCode(10)), 'utf8');
  chmodSync(join(dir, 'java'), 0o755);
  if (kotlinVersion !== null) {
    writeFileSync(join(dir, 'kotlinc'), [sh, 'echo "info: kotlinc-jvm ' + kotlinVersion + ' (JRE ' + javaVersion + ')" >&2', ''].join(String.fromCharCode(10)), 'utf8');
    chmodSync(join(dir, 'kotlinc'), 0o755);
  }
  return dir;
}

let cachedJvmBin: string | null = null;

/** 默认 PATH 用假 JVM（java 17 + kotlinc 1.9.24），让「全 PASS」用例与宿主机工具链解耦。 */
function defaultJvmBin(): string {
  if (cachedJvmBin === null) {
    cachedJvmBin = makeJvmBin();
    const dir = cachedJvmBin;
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  }
  return cachedJvmBin;
}
function humanLines(stdout: string): string[] {
  return stdout.split('\n').filter((line) => line.trim() !== '');
}

/** 造一个只有 devecocli 的假 PATH 目录；脚本内容由用例给（版本正常/失败/超时）。 */
function makeDevecocliBin(t: TestHooks, script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-devecocli-'));
  writeFileSync(join(dir, 'devecocli'), script, 'utf8');
  chmodSync(join(dir, 'devecocli'), 0o755);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 组合 PATH：调用方目录在前，假 JVM 目录在后（保证 java/kotlinc 仍可用）。 */
function withPath(bin: string): string {
  return bin + delimiter + defaultJvmBin();
}

const SH = '#!/bin/sh';
const EOL = String.fromCharCode(10);

function scriptOf(...lines: string[]): string {
  return [SH, ...lines, ''].join(EOL);
}
// ---------------------------------------------------------------------------
// 全 PASS / JSON / 报告字段
// ---------------------------------------------------------------------------

test('报告含 build 段：版本与 package.json 一致，git 字段类型稳定（与 --version --json 同源）', (t) => {
  const env = makeEnv(t);
  const report = JSON.parse(runDoctor([...fullArgs(env), '--json'], env.root).stdout) as ReportRecord;
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { name: string; version: string };
  assert.equal(report.build.name, pkg.name, 'build.name 应来自 package.json');
  assert.equal(report.build.version, pkg.version, 'build.version 应与 package.json 一致（doctor 与 --version 同源）');
  assert.ok(report.build.source === 'source' || report.build.source === 'dist', 'source 只能是 source/dist：' + report.build.source);
  assert.equal(typeof report.build.gitSha, 'string', 'build.gitSha 必须是字符串（读不到写 unknown，不许缺字段）');
  assert.equal(typeof report.build.dirty, 'boolean');
  assert.ok(report.build.gitBranch === null || typeof report.build.gitBranch === 'string');
  assert.ok(report.build.commitDate === null || typeof report.build.commitDate === 'string');
  assert.ok(report.build.pushed === null || typeof report.build.pushed === 'boolean', 'pushed 必须是布尔或 null');
  if (report.build.source === 'source') {
    assert.equal(report.build.gitSha, 'unknown', '未构建时不能报一个像提交号的 sha');
    assert.equal(report.build.pushed, null, '未构建时不能声称已推送/未推送');
    assert.equal(report.build.prefix.replace(/\/+$/, ''), repoRoot.replace(/\/+$/, ''), '源码树的构建标识目录就是包根');
  } else {
    assert.match(report.build.gitSha, /^(?:[0-9a-f]{9,40}|unknown)$/, 'dist 形态的 sha 应是 git 短 sha：' + report.build.gitSha);
    assert.equal(report.build.prefix.replace(/\/+$/, ''), join(repoRoot, 'dist').replace(/\/+$/, ''), '源码树里的构建标识在 dist/ 下');
  }
});

test('假环境下全 PASS：exit 0，人类输出 = 构建行 + 各项 + INFO + 汇总，最终行说明环境 OK', (t) => {
  const env = makeEnv(t);
  const report = JSON.parse(runDoctor([...fullArgs(env), '--json'], env.root).stdout) as ReportRecord;
  assertItemSet(report);
  for (const check of report.checks) assert.equal(check.status, 'PASS', check.id + ' 在假环境下应 PASS');

  const res = runDoctor(fullArgs(env), env.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const lines = humanLines(res.stdout);
  // 行数由 item 集精确推导（比原来的 ≤16 更有约束力）：14 项检查 + 1 行构建 + 1 行 INFO + 1 行汇总。
  assert.equal(lines.length, report.checks.length + 3,
    '人类输出应为「构建 1 行 + ' + report.checks.length + ' 项检查 + 1 行 INFO + 汇总」，实际 ' + lines.length + ' 行');
  assert.match(lines[0], /^构建: apk2hap-cli \d+\.\d+\.\d+  build (?:[0-9a-f]{9,40}|unknown)（/,
    '首行应给版本与构建 sha：' + lines[0]);
  assert.equal(lines[0].includes(report.build.gitSha), true, '首行 sha 必须与报告 build.gitSha 一致：' + lines[0]);
  assert.equal(lines[0].includes(report.build.version), true, '首行必须带版本：' + lines[0]);
  assert.equal(
    lines[lines.length - 1],
    '环境: OK（PASS ' + report.counts.pass + ' / WARN ' + report.counts.warn + ' / SKIP ' + report.counts.skip + '）',
  );
  assert.ok(lines.some((line) => /^INFO  未检测到 devecocli（不影响本工具；默认路径为 hvigor）$/.test(line)), '应有 devecocli INFO 行：' + lines.join(' | '));
  for (const line of lines.slice(1, -1)) {
    assert.match(line, /^(PASS|WARN|FAIL|SKIP|INFO)\s{2}/, '每项一行且以状态开头（INFO 也是）：' + line);
  }
});

test('--json 与 --report 输出同一份结构化报告，字段稳定', (t) => {
  const env = makeEnv(t);
  const reportPath = join(env.root, 'report.json');
  const res = runDoctor([...fullArgs(env), '--json', '--report', reportPath], env.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);

  const fromStdout = JSON.parse(res.stdout) as ReportRecord;
  const fromFile = readJson(reportPath);
  assert.deepEqual(fromStdout, fromFile);
  assert.equal(fromFile.ok, true);
  assertItemSet(fromFile);
  assert.equal(fromFile.counts.fail, 0);
  assert.equal(fromFile.counts.skip, 0);
  for (const check of fromFile.checks) {
    assert.equal(check.status, 'PASS', check.id);
    assert.match(check.anchor, /rules\/pitfalls\.md|cases\/legado\/README\.md/);
  }
  assert.equal(fromFile.inputs.sdk, env.sdk);
});

// ---------------------------------------------------------------------------
// 人造错误：SDK / 版本号 / deviceTypes / runtimeOS / 语法
// ---------------------------------------------------------------------------

test('SDK 缺子目录：FAIL 并列出缺哪一个', (t) => {
  const env = makeEnv(t);
  rmSync(join(env.sdk, '26.0.0', 'native'), { recursive: true, force: true });
  const res = runDoctor(fullArgs(env), env.root);
  assert.equal(res.code, 1);
  assert.match(res.stdout, /FAIL\s+sdk\s+.*缺子目录：native/);
  assert.match(res.stdout, /修法：.*26\.0\.0\/\{ets,js,native,toolchains,previewer\}/);
  assert.match(res.stdout, /rules\/pitfalls\.md#构建工具链linux-无-deveco/);
});

test('compileSdkVersion 写成数字：FAIL 且给出字符串修法', (t) => {
  const env = makeEnv(t);
  writeFileSync(
    join(env.project, 'build-profile.json5'),
    JSON.stringify({
      app: {
        products: [{
          name: 'default',
          compileSdkVersion: 26,
          compatibleSdkVersion: '26.0.0',
          targetSdkVersion: '26.0.0',
          runtimeOS: 'OpenHarmony',
        }],
      },
    }),
    'utf8',
  );
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const report = JSON.parse(res.stdout) as ReportRecord;
  const check = checkOf(report, 'sdk-version');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /compileSdkVersion=26/);
  assert.match(String(check.fix), /"26\.0\.0"/);
  assert.match(String(check.fix), /00306042|字符串/);
});

test('deviceTypes 含 phone：FAIL 提示改成 default', (t) => {
  const env = makeEnv(t);
  writeFileSync(
    join(env.project, 'entry', 'src', 'main', 'module.json5'),
    "{ module: { name: 'entry', deviceTypes: ['phone'], }, }\n",
    'utf8',
  );
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const report = JSON.parse(res.stdout) as ReportRecord;
  const check = checkOf(report, 'device-types');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /phone/);
  assert.match(String(check.fix), /default\/tablet\/2in1\/tv\/wearable\/liteWearable/);
});

test('deviceTypes 非法值：FAIL 列出来源模块', (t) => {
  const env = makeEnv(t);
  writeFileSync(
    join(env.project, 'entry', 'src', 'main', 'module.json5'),
    "{ module: { name: 'entry', deviceTypes: ['tablet', 'desktop'], }, }\n",
    'utf8',
  );
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const check = checkOf(JSON.parse(res.stdout) as ReportRecord, 'device-types');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /entry=desktop/);
});

test('runtimeOS 不是 OpenHarmony：FAIL', (t) => {
  const env = makeEnv(t);
  writeFileSync(
    join(env.project, 'build-profile.json5'),
    JSON.stringify({
      app: {
        products: [{
          name: 'default',
          compileSdkVersion: '26.0.0',
          runtimeOS: 'HarmonyOS',
        }],
      },
    }),
    'utf8',
  );
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const check = checkOf(JSON.parse(res.stdout) as ReportRecord, 'runtime-os');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /HarmonyOS/);
  assert.match(String(check.fix), /OpenHarmony/);
});

test('build-profile 语法坏掉：build-profile FAIL，依赖项降为 WARN（不重复报 FAIL）', (t) => {
  const env = makeEnv(t);
  writeFileSync(join(env.project, 'build-profile.json5'), '{ app: { products: [ }\n', 'utf8');
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const report = JSON.parse(res.stdout) as ReportRecord;
  assertItemSet(report);
  assert.equal(checkOf(report, 'build-profile').status, 'FAIL');
  assert.equal(checkOf(report, 'sdk-version').status, 'WARN');
  assert.equal(checkOf(report, 'runtime-os').status, 'WARN');
  assert.equal(checkOf(report, 'device-types').status, 'PASS');
  assert.equal(report.counts.fail, 1);
});

// ---------------------------------------------------------------------------
// 环境变量 / case / 缺参 / 用法
// ---------------------------------------------------------------------------

test('NODE_HOME 指向不存在目录：FAIL 且修法可操作', (t) => {
  const env = makeEnv(t);
  const res = runDoctor(fullArgs(env), env.root, { NODE_HOME: '/nonexistent-node-home' });
  assert.equal(res.code, 1);
  const reportLines = res.stdout;
  assert.match(reportLines, /FAIL\s+node-home\s+.*NODE_HOME=\/nonexistent-node-home/);
  assert.match(reportLines, /修法：NODE_HOME 指向含 node 可执行文件的目录/);
});

test('--sdk 与 OHOS_BASE_SDK_HOME 不一致：WARN 且不阻塞（exit 0）', (t) => {
  const env = makeEnv(t);
  const secondSdk = join(env.root, 'sdk2');
  for (const sub of SDK_SUBDIRS) mkdirSync(join(secondSdk, '26.0.0', sub), { recursive: true });
  const res = runDoctor(
    ['--project', env.project, '--sdk', secondSdk, '--hvigor', env.hvigor, '--case', env.caseDir],
    env.root,
    { OHOS_BASE_SDK_HOME: env.sdk },
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(String(runDoctor(
    ['--project', env.project, '--sdk', secondSdk, '--hvigor', env.hvigor, '--json'],
    env.root,
    { OHOS_BASE_SDK_HOME: env.sdk },
  ).stdout)) as ReportRecord;
  const check = checkOf(report, 'env-align');
  assert.equal(check.status, 'WARN');
  assert.match(check.message, /≠ OHOS_BASE_SDK_HOME=/);
  assert.equal(report.ok, true);
});

test('case 缺 golden/actual：只 WARN，不 FAIL（exit 0）', (t) => {
  const env = makeEnv(t);
  rmSync(join(env.caseDir, 'golden.json'), { force: true });
  rmSync(join(env.caseDir, 'actual.json'), { force: true });
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as ReportRecord;
  assertItemSet(report);
  assert.equal(checkOf(report, 'case-golden').status, 'WARN');
  assert.equal(checkOf(report, 'case-actual').status, 'WARN');
  assert.equal(report.ok, true);
  assert.equal(report.counts.fail, 0);
});

test('无参数：SDK/hvigor 记 FAIL，工程与 case 项降级 SKIP（item 仍 14 条），exit 1', (t) => {
  const env = makeEnv(t);
  const res = runDoctor([], env.root);
  assert.equal(res.code, 1);
  assert.match(res.stdout, /FAIL\s+sdk\s+.*未提供 --sdk/);
  assert.match(res.stdout, /FAIL\s+hvigor\s+.*未提供 --hvigor/);
  assert.match(res.stdout, /环境: 有 2 项 FAIL/);

  const report = JSON.parse(runDoctor(['--json'], env.root).stdout) as ReportRecord;
  assertItemSet(report);
  assert.equal(report.counts.fail, 2);
  for (const id of ['build-profile', 'sdk-version', 'runtime-os', 'device-types', 'ets-dir', 'entry-page', 'app-scope']) {
    assert.equal(statusOf(report, id), 'SKIP', id + ' 缺 --project 时应为 SKIP（不得消失）');
    assert.match(checkOf(report, id).message, /--project/, id + ' 的 SKIP 必须说明缺什么');
  }
  for (const id of ['case-golden', 'case-actual']) {
    assert.equal(statusOf(report, id), 'SKIP', id + ' 缺 --case 时应为 SKIP');
    assert.match(checkOf(report, id).message, /--case/);
  }
});

test('--project 指向不存在目录：工程项 FAIL/WARN，不崩', (t) => {
  const env = makeEnv(t);
  const res = runDoctor(
    ['--project', join(env.root, 'nope'), '--sdk', env.sdk, '--hvigor', env.hvigor, '--json'],
    env.root,
  );
  assert.equal(res.code, 1);
  const report = JSON.parse(res.stdout) as ReportRecord;
  assertItemSet(report);
  assert.equal(checkOf(report, 'build-profile').status, 'FAIL');
  assert.match(checkOf(report, 'build-profile').message, /目录不存在/);
  assert.equal(checkOf(report, 'ets-dir').status, 'WARN');
  assert.equal(checkOf(report, 'entry-page').status, 'WARN');
  assert.equal(checkOf(report, 'app-scope').status, 'WARN');
});

test('--report 单独使用也会写文件，人类输出仍只到 stdout', (t) => {
  const env = makeEnv(t);
  const reportPath = join(env.root, 'sub', 'doctor.json');
  const res = runDoctor([...fullArgs(env), '--report', reportPath], env.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = readJson(reportPath);
  assert.equal(report.ok, true);
  assertItemSet(report);
  assert.equal(report.counts.fail, 0);
  assert.equal(report.counts.skip, 0);
  assert.equal(report.counts.pass, report.checks.length);
  assert.match(res.stdout, /^PASS/m);
});

// ---------------------------------------------------------------------------
// JVM 工具链（gen-golden 依赖 kotlinc）：显式 PASS / WARN / FAIL
// ---------------------------------------------------------------------------

test('JVM 工具链：java ≥17 且 kotlinc 可用 → PASS，且报告写明 gen-golden 依赖 kotlinc', (t) => {
  const env = makeEnv(t);
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as ReportRecord;
  const jvm = checkOf(report, 'jvm-toolchain');
  assert.equal(jvm.status, 'PASS');
  assert.match(jvm.message, /java 17/);
  assert.match(jvm.message, /kotlinc 1\.9\.24/);
  assert.match(jvm.message, /gen-golden/);
});

test('JVM 工具链：kotlinc 缺失 → 显式 WARN（不阻断）且点名 gen-golden', (t) => {
  const env = makeEnv(t);
  const bin = makeJvmBin('17.0.9', null);
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const res = runDoctor(fullArgs(env), env.root, { PATH: bin });
  assert.equal(res.code, 0, '仅 kotlinc 缺失是 WARN，不阻塞：' + res.stdout + res.stderr);
  assert.match(res.stdout, /WARN\s+jvm-toolchain\s+.*kotlinc/);
  assert.match(res.stdout, /gen-golden 需要 kotlinc/);
  const report = JSON.parse(runDoctor([...fullArgs(env), '--json'], env.root, { PATH: bin }).stdout) as ReportRecord;
  assert.equal(checkOf(report, 'jvm-toolchain').status, 'WARN');
});

test('JVM 工具链：java 缺失或低于 17 → FAIL、exit 1', (t) => {
  const env = makeEnv(t);
  const lowBin = makeJvmBin('11.0.21');
  t.after(() => rmSync(lowBin, { recursive: true, force: true }));
  const low = runDoctor([...fullArgs(env), '--json'], env.root, { PATH: lowBin });
  assert.equal(low.code, 1, low.stdout + low.stderr);
  const lowCheck = checkOf(JSON.parse(low.stdout) as ReportRecord, 'jvm-toolchain');
  assert.equal(lowCheck.status, 'FAIL');
  assert.match(lowCheck.message, /需要 ≥ 17/);

  const noJavaBin = makeJvmBin('17.0.9');
  rmSync(join(noJavaBin, 'java'), { force: true });
  t.after(() => rmSync(noJavaBin, { recursive: true, force: true }));
  const none = runDoctor([...fullArgs(env), '--json'], env.root, { PATH: noJavaBin });
  assert.equal(none.code, 1);
  const noneCheck = checkOf(JSON.parse(none.stdout) as ReportRecord, 'jvm-toolchain');
  assert.equal(noneCheck.status, 'FAIL');
  assert.match(noneCheck.message, /java 不在 PATH/);
  assert.match(noneCheck.fix ?? '', /JDK/);
});

// ---------------------------------------------------------------------------
// devecocli：只做 INFO 信息项，不进 PASS/WARN/FAIL 计数、不影响退出码
// ---------------------------------------------------------------------------

test('devecocli INFO：存在时提示版本，计数与退出码不变', (t) => {
  const env = makeEnv(t);
  const bin = makeDevecocliBin(t, scriptOf('echo "devecocli 1.3.12"'));
  const args = [...fullArgs(env), '--json'];
  const without = runDoctor(args, env.root, { PATH: defaultJvmBin() });
  const withCli = runDoctor(args, env.root, { PATH: withPath(bin) });
  assert.equal(withCli.code, 0, withCli.stdout + withCli.stderr);
  const report = JSON.parse(withCli.stdout) as ReportRecord;
  const baseline = JSON.parse(without.stdout) as ReportRecord;
  assertItemSet(report);
  assertItemSet(baseline);
  assert.deepEqual(report.counts, baseline.counts, 'INFO 不得改变 PASS/WARN/FAIL/SKIP 计数');
  assert.equal(report.ok, baseline.ok);
  assert.equal(report.checks.some((check) => check.id === 'devecocli'), false, 'INFO 不得混进 checks[]');
  assert.equal(report.infos.length, 1);
  assert.equal(report.infos[0].level, 'INFO');
  assert.equal(report.infos[0].message, 'devecocli 1.3.12（非默认构建路径；若使用请自行确认离线与账号行为）');
  const human = runDoctor(fullArgs(env), env.root, { PATH: withPath(bin) });
  assert.match(human.stdout, /^INFO  devecocli 1\.3\.12（非默认构建路径；若使用请自行确认离线与账号行为）$/m);
});

test('devecocli INFO：不存在时明示不影响（默认路径仍是 hvigor）', (t) => {
  const env = makeEnv(t);
  const args = [...fullArgs(env), '--json'];
  // PATH 只含假 JVM 目录：宿主机是否装了 devecocli 都不会被找到
  const res = runDoctor(args, env.root, { PATH: defaultJvmBin() });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as ReportRecord;
  assertItemSet(report);
  assert.equal(report.checks.some((check) => check.id === 'devecocli'), false);
  assert.equal(report.infos[0].message, '未检测到 devecocli（不影响本工具；默认路径为 hvigor）');
  const human = runDoctor(fullArgs(env), env.root, { PATH: defaultJvmBin() });
  assert.match(human.stdout, /^INFO  未检测到 devecocli（不影响本工具；默认路径为 hvigor）$/m);

  const bin = makeDevecocliBin(t, scriptOf('echo "devecocli 1.3.12"'));
  const present = JSON.parse(runDoctor(args, env.root, { PATH: withPath(bin) }).stdout) as ReportRecord;
  assert.deepEqual(present.counts, report.counts, '装没装 devecocli 不得改变计数');
});

test('devecocli INFO：版本不可读（退出码非 0 / 超时）只降级为 INFO，不产生 FAIL/WARN', (t) => {
  const env = makeEnv(t);
  const args = [...fullArgs(env), '--json'];
  const baseline = JSON.parse(runDoctor(args, env.root, { PATH: defaultJvmBin() }).stdout) as ReportRecord;

  const broken = makeDevecocliBin(t, scriptOf('exit 1'));
  const res = runDoctor(args, env.root, { PATH: withPath(broken) });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as ReportRecord;
  assertItemSet(report);
  assert.deepEqual(report.counts, baseline.counts, '版本不可读不得改变计数');
  assert.match(report.infos[0].message, /devecocli 已找到但版本不可读/);

  const slow = makeDevecocliBin(t, scriptOf('/usr/bin/sleep 6'));
  const timed = runDoctor(args, env.root, { PATH: withPath(slow) });
  assert.equal(timed.code, 0, timed.stdout + timed.stderr);
  const slowReport = JSON.parse(timed.stdout) as ReportRecord;
  assertItemSet(slowReport);
  assert.deepEqual(slowReport.counts, baseline.counts, '超时不得升级为 FAIL/WARN');
  assert.match(slowReport.infos[0].message, /devecocli 已找到但版本不可读/, '超时必须降级为 INFO：' + slowReport.infos[0].message);
});

test('devecocli INFO：不影响退出码（hvigor 缺失时两种 PATH 都是 exit 1，计数一致）', (t) => {
  const env = makeEnv(t);
  const bin = makeDevecocliBin(t, scriptOf('echo "devecocli 1.3.12"'));
  const args = ['--project', env.project, '--sdk', env.sdk, '--hvigor', join(env.root, 'nope-hvigor'), '--case', env.caseDir, '--json'];
  const without = runDoctor(args, env.root, { PATH: defaultJvmBin() });
  const withCli = runDoctor(args, env.root, { PATH: withPath(bin) });
  assert.equal(without.code, 1, without.stdout + without.stderr);
  assert.equal(withCli.code, 1, withCli.stdout + withCli.stderr);
  const a = JSON.parse(without.stdout) as ReportRecord;
  const b = JSON.parse(withCli.stdout) as ReportRecord;
  assertItemSet(a);
  assertItemSet(b);
  assert.deepEqual(a.counts, b.counts, 'devecocli 不得改变计数');
  assert.equal(a.ok, b.ok);
  assert.match(a.infos[0].message, /未检测到 devecocli/);
  assert.match(b.infos[0].message, /1\.3\.12/);
});

test('node-home：默认路径下没有 node 只降级 SKIP（item 不消失、计数自洽）', (t) => {
  const env = makeEnv(t);
  // 显式清空 NODE_HOME：doctor 会看默认 /usr/bin/node（宿主机事实），故只断言「不升格为 FAIL/WARN」
  const res = runDoctor([...fullArgs(env), '--json'], env.root, { NODE_HOME: '' });
  const report = JSON.parse(res.stdout) as ReportRecord;
  assertItemSet(report);
  const nodeHome = checkOf(report, 'node-home');
  assert.ok(nodeHome.status === 'PASS' || nodeHome.status === 'SKIP', 'node-home 只能是 PASS 或 SKIP，实际 ' + nodeHome.status);
  if (nodeHome.status === 'SKIP') {
    assert.match(nodeHome.message, /NODE_HOME|node/, 'SKIP 必须说明缺什么');
    assert.match(String(nodeHome.fix), /NODE_HOME/, 'SKIP 必须给出修法（去哪装）');
  }
  assert.equal(res.code, 0);
});

// ---------------------------------------------------------------------------
// fail-closed：空/类型错/缺文件都必须 FAIL
// ---------------------------------------------------------------------------

test('deviceTypes 空数组 → FAIL（device type empty）', (t) => {
  const env = makeEnv(t);
  writeFileSync(
    join(env.project, 'entry', 'src', 'main', 'module.json5'),
    "{ module: { name: 'entry', deviceTypes: [], }, }\n",
    'utf8',
  );
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const report = JSON.parse(res.stdout) as ReportRecord;
  const check = checkOf(report, 'device-types');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /为空/);
  assert.match(check.message, /device type empty/);
});

test('deviceTypes 是字符串 → FAIL 且不能说「未设置」', (t) => {
  const env = makeEnv(t);
  writeFileSync(
    join(env.project, 'entry', 'src', 'main', 'module.json5'),
    "{ module: { name: 'entry', deviceTypes: 'default', }, }\n",
    'utf8',
  );
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const check = checkOf(JSON.parse(res.stdout) as ReportRecord, 'device-types');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /必须是数组/);
  assert.match(check.message, /string/);
  assert.doesNotMatch(check.message, /未设置/);
});

test('compileSdkVersion / compatibleSdkVersion / targetSdkVersion 空串 → FAIL', (t) => {
  const env = makeEnv(t);
  const fields = ['compileSdkVersion', 'compatibleSdkVersion', 'targetSdkVersion'];
  for (const field of fields) {
    const products = [{
      name: 'default',
      compileSdkVersion: '26.0.0',
      compatibleSdkVersion: '26.0.0',
      targetSdkVersion: '26.0.0',
      runtimeOS: 'OpenHarmony',
    }];
    (products[0] as Record<string, unknown>)[field] = '';
    writeFileSync(
      join(env.project, 'build-profile.json5'),
      JSON.stringify({ app: { products } }),
      'utf8',
    );
    const res = runDoctor([...fullArgs(env), '--json'], env.root);
    assert.equal(res.code, 1, field + ' 空串应 FAIL');
    const check = checkOf(JSON.parse(res.stdout) as ReportRecord, 'sdk-version');
    assert.equal(check.status, 'FAIL');
    assert.match(check.message, new RegExp(field + '=\\"\\"（不能为空）'));
  }
});

test('缺 entry/src/main/module.json5 → FAIL（module.json5 file not found）', (t) => {
  const env = makeEnv(t);
  rmSync(join(env.project, 'entry', 'src', 'main', 'module.json5'), { force: true });
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const check = checkOf(JSON.parse(res.stdout) as ReportRecord, 'device-types');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /module\.json5 file not found/);
});

test('多 module：逐个检查扫描到的 module.json5，非 entry 模块违规也要 FAIL', (t) => {
  const env = makeEnv(t);
  mkdirSync(join(env.project, 'feature', 'src', 'main'), { recursive: true });
  writeFileSync(
    join(env.project, 'feature', 'src', 'main', 'module.json5'),
    "{ module: { name: 'feature', deviceTypes: ['phone'], }, }\n",
    'utf8',
  );
  const res = runDoctor([...fullArgs(env), '--json'], env.root);
  assert.equal(res.code, 1);
  const check = checkOf(JSON.parse(res.stdout) as ReportRecord, 'device-types');
  assert.equal(check.status, 'FAIL');
  assert.match(check.message, /feature=phone/);
});

// ---------------------------------------------------------------------------
// 用法错误
// ---------------------------------------------------------------------------

test('用法错误 exit 2，--help exit 0', () => {
  for (const args of [['--bogus'], ['--project'], ['--sdk'], ['--case'], ['plain-arg']]) {
    const res = runDoctor(args, repoRoot);
    assert.equal(res.code, 2, '参数应报用法错误：' + args.join(' '));
    assert.match(res.stderr, /doctor: /);
  }
  const help = runDoctor(['--help'], repoRoot);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /node cli\/doctor\.ts/);
  assert.match(help.stdout, /退出码：0 = 无 FAIL/);
});
