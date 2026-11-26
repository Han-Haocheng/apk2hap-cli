import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * cli/sign-hap.ts 契约测试：fake java（hap-sign-tool 替身）+ fake hdc（Node 脚本 + JSON 行为配置）。
 * 覆盖：签名成功/失败/空产物、sign-app argv 映射、缺输入/缺 tool/java、env 密码与脱敏、
 * 安装 9568320/9568257/9568276、launch/screenshot、--json/--report、摘要不含绝对路径。
 * 全部离线：不访问网络，不需要真机、JDK、SDK 或真实签名材料。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(repoRoot, 'cli', 'sign-hap.ts');
const NL = String.fromCharCode(10);

const SIGNED_CONTENT = 'SIGNED-HAP-CONTENT';
const UNSIGNED_CONTENT = 'UNSIGNED-HAP';
const REMOTE_SHOT = '/data/local/tmp/apk2hap-sign-hap.jpeg';

interface TestHooks {
  after(fn: () => void): void;
}

interface CliRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface FakeTools {
  dir: string;
  java: string;
  hdc: string;
  jar: string;
  javaConfig: string;
  javaLog: string;
  hdcConfig: string;
  hdcLog: string;
}

interface Inputs {
  dir: string;
  hap: string;
  profile: string;
  keystore: string;
  cert: string;
  out: string;
  shot: string;
  keystorePwd: string;
  keyPwd: string;
  alias: string;
}

interface FakeAction {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  writeLastArg?: string;
}

interface FakeHdcCall {
  argv: string[];
  joined: string;
}

const FAKE_JAVA_SCRIPT = [
  '#!/usr/bin/env node',
  'const fs = require("node:fs");',
  'const argv = process.argv.slice(2);',
  'if (process.env.FAKE_JAVA_LOG) {',
  '  fs.appendFileSync(process.env.FAKE_JAVA_LOG, JSON.stringify({ argv }) + String.fromCharCode(10));',
  '}',
  'const cfgRaw = process.env.FAKE_JAVA_CONFIG;',
  'const cfg = cfgRaw ? JSON.parse(fs.readFileSync(cfgRaw, "utf8")) : {};',
  'if (cfg.echoArgv) {',
  '  process.stdout.write("Error Message: argv=" + argv.join(" ") + String.fromCharCode(10));',
  '}',
  'if (cfg.stdout) process.stdout.write(cfg.stdout);',
  'if (cfg.stderr) process.stderr.write(cfg.stderr);',
  'if (cfg.writeOut !== undefined) {',
  '  const index = argv.indexOf("-outFile");',
  '  if (index >= 0 && argv[index + 1]) fs.writeFileSync(argv[index + 1], cfg.writeOut);',
  '}',
  'process.exit(cfg.exitCode === undefined ? 0 : cfg.exitCode);',
  '',
].join(NL);

const FAKE_HDC_SCRIPT = [
  '#!/usr/bin/env node',
  'const fs = require("node:fs");',
  'const argv = process.argv.slice(2);',
  'const joined = argv.join(" ");',
  'if (process.env.FAKE_HDC_LOG) {',
  '  fs.appendFileSync(process.env.FAKE_HDC_LOG, JSON.stringify({ argv, joined }) + String.fromCharCode(10));',
  '}',
  'const cfgRaw = process.env.FAKE_HDC_CONFIG;',
  'const cfg = cfgRaw ? JSON.parse(fs.readFileSync(cfgRaw, "utf8")) : { commands: {} };',
  'const entries = Object.entries(cfg.commands || {}).sort((a, b) => b[0].length - a[0].length);',
  'for (const [key, action] of entries) {',
  '  if (!joined.includes(key)) continue;',
  '  if (action.writeLastArg !== undefined) fs.writeFileSync(argv[argv.length - 1], action.writeLastArg);',
  '  if (action.stdout) process.stdout.write(action.stdout);',
  '  if (action.stderr) process.stderr.write(action.stderr);',
  '  process.exit(action.exitCode === undefined ? 0 : action.exitCode);',
  '}',
  'process.exit(0);',
  '',
].join(NL);

function makeTmp(t: TestHooks, prefix = 'arkts-sign-hap-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeTools(t: TestHooks): FakeTools {
  const dir = makeTmp(t, 'arkts-sign-hap-fake-');
  const java = join(dir, 'java');
  const hdc = join(dir, 'hdc');
  writeFileSync(java, FAKE_JAVA_SCRIPT, 'utf8');
  chmodSync(java, 0o755);
  writeFileSync(hdc, FAKE_HDC_SCRIPT, 'utf8');
  chmodSync(hdc, 0o755);
  const jar = join(dir, 'hap-sign-tool.jar');
  writeFileSync(jar, 'FAKE-HAP-SIGN-TOOL-JAR', 'utf8');
  const javaConfig = join(dir, 'java-config.json');
  const javaLog = join(dir, 'java-calls.ndjson');
  const hdcConfig = join(dir, 'hdc-config.json');
  const hdcLog = join(dir, 'hdc-calls.ndjson');
  writeFileSync(javaConfig, JSON.stringify({ exitCode: 0, writeOut: SIGNED_CONTENT }), 'utf8');
  writeFileSync(javaLog, '', 'utf8');
  writeFileSync(hdcConfig, JSON.stringify({ commands: {} }), 'utf8');
  writeFileSync(hdcLog, '', 'utf8');
  return { dir, java, hdc, jar, javaConfig, javaLog, hdcConfig, hdcLog };
}

function makeInputs(t: TestHooks): Inputs {
  const dir = makeTmp(t, 'arkts-sign-hap-inputs-');
  const inputs: Inputs = {
    dir,
    hap: join(dir, 'entry-unsigned.hap'),
    profile: join(dir, 'signed-profile.p7b'),
    keystore: join(dir, 'app-keypair.p12'),
    cert: join(dir, 'app-cert.cer'),
    out: join(dir, 'entry-signed.hap'),
    shot: join(dir, 'screen.jpeg'),
    keystorePwd: 'ks-secret-1',
    keyPwd: 'key-secret-2',
    alias: 'oh-app1-key-v1',
  };
  writeFileSync(inputs.hap, UNSIGNED_CONTENT, 'utf8');
  writeFileSync(inputs.profile, 'P7B-CONTENT', 'utf8');
  writeFileSync(inputs.keystore, 'P12-CONTENT', 'utf8');
  writeFileSync(inputs.cert, 'CER-CONTENT', 'utf8');
  return inputs;
}

function fakeEnv(fake: FakeTools): Record<string, string> {
  return {
    FAKE_JAVA_CONFIG: fake.javaConfig,
    FAKE_JAVA_LOG: fake.javaLog,
    FAKE_HDC_CONFIG: fake.hdcConfig,
    FAKE_HDC_LOG: fake.hdcLog,
    // 清空 SDK 发现相关环境，测试默认走显式 --tool，避免受宿主环境影响
    HAP_SIGN_TOOL: '',
    OHOS_BASE_SDK_HOME: '',
    DEVECO_SDK_HOME: '',
    JAVA_HOME: '',
  };
}

function setJavaConfig(fake: FakeTools, config: Record<string, unknown>): void {
  writeFileSync(fake.javaConfig, JSON.stringify(config), 'utf8');
}

function setHdcCommands(fake: FakeTools, commands: Record<string, FakeAction>): void {
  writeFileSync(fake.hdcConfig, JSON.stringify({ commands }), 'utf8');
}

function javaCalls(fake: FakeTools): string[][] {
  return readFileSync(fake.javaLog, 'utf8').split(NL).filter((line) => line.trim() !== '')
    .map((line) => (JSON.parse(line) as { argv: string[] }).argv);
}

function hdcCalls(fake: FakeTools): FakeHdcCall[] {
  return readFileSync(fake.hdcLog, 'utf8').split(NL).filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as FakeHdcCall);
}

function runCli(args: string[], cwd: string, env: Record<string, string> = {}): CliRun {
  const childEnv: Record<string, string | undefined> = { ...process.env, ...env };
  // 子进程不是测试文件，去掉测试上下文，避免 CLI 的测试发现守卫误判
  delete childEnv.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    env: childEnv,
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function signArgs(inputs: Inputs, fake: FakeTools, extra: string[] = []): string[] {
  return [
    '--hap', inputs.hap,
    '--profile', inputs.profile,
    '--keystore', inputs.keystore,
    '--keystore-password', inputs.keystorePwd,
    '--key-alias', inputs.alias,
    '--key-password', inputs.keyPwd,
    '--cert', inputs.cert,
    '--out', inputs.out,
    '--tool', fake.jar,
    '--java', fake.java,
    ...extra,
  ];
}

function withoutFlag(args: string[], flag: string): string[] {
  const index = args.indexOf(flag);
  assert.ok(index >= 0, '测试参数里应包含 ' + flag);
  return args.filter((_, i) => i !== index && i !== index + 1);
}

function withValue(args: string[], flag: string, value: string): string[] {
  const index = args.indexOf(flag);
  assert.ok(index >= 0, '测试参数里应包含 ' + flag);
  const next = args.slice();
  next[index + 1] = value;
  return next;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function noSecrets(text: string): void {
  assert.doesNotMatch(text, /ks-secret-1/);
  assert.doesNotMatch(text, /key-secret-2/);
}

// ---------------------------------------------------------------------------
// 签名
// ---------------------------------------------------------------------------

test('签名成功：sign-app argv 精确映射，产物校验通过，摘要无密码', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  const res = runCli(signArgs(inputs, fake), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 0, res.stdout + res.stderr);

  const calls = javaCalls(fake);
  assert.equal(calls.length, 1, 'java 只应被调用一次');
  assert.deepEqual(calls[0], [
    '-jar', fake.jar,
    'sign-app',
    '-mode', 'localSign',
    '-keyAlias', inputs.alias,
    '-keyPwd', inputs.keyPwd,
    '-appCertFile', inputs.cert,
    '-profileFile', inputs.profile,
    '-inFile', inputs.hap,
    '-outFile', inputs.out,
    '-signAlg', 'SHA256withECDSA',
    '-keystoreFile', inputs.keystore,
    '-keystorePwd', inputs.keystorePwd,
    '-compatibleVersion', '9',
  ]);
  assert.equal(readFileSync(inputs.out, 'utf8'), SIGNED_CONTENT);
  assert.equal(hdcCalls(fake).length, 0, '未请求设备步骤时不得调用 hdc');

  assert.match(res.stdout, /sign\s+OK/);
  assert.match(res.stdout, new RegExp(sha256(SIGNED_CONTENT)));
  assert.match(res.stdout, /结果: PASS/);
  noSecrets(res.stdout + res.stderr);
});

test('--sign-alg / --compatible-version 透传，非法值 exit 2', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  const res = runCli(
    signArgs(inputs, fake, ['--sign-alg', 'SHA256withRSA', '--compatible-version', '12']),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const call = javaCalls(fake)[0];
  assert.equal(call[call.indexOf('-signAlg') + 1], 'SHA256withRSA');
  assert.equal(call[call.indexOf('-compatibleVersion') + 1], '12');

  const badAlg = runCli(signArgs(inputs, fake, ['--sign-alg', 'MD5']), inputs.dir, fakeEnv(fake));
  assert.equal(badAlg.code, 2);
  assert.match(badAlg.stderr, /--sign-alg/);

  const badVersion = runCli(signArgs(inputs, fake, ['--compatible-version', '0']), inputs.dir, fakeEnv(fake));
  assert.equal(badVersion.code, 2);
  assert.match(badVersion.stderr, /--compatible-version/);
  assert.equal(javaCalls(fake).length, 1, '非法参数不应触发签名');
});

test('签名失败：exit 1，不产生产物，摘要映射 profile 修法', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setJavaConfig(fake, {
    exitCode: 1,
    stdout: [
      '11-10 00:00:00.000  INFO - Start sign-app',
      'ERROR: 11015005 Verify profile failed',
      'Error Message: Verify profile pkcs7 failed! Profile is invalid',
      '11-10 00:00:00.001  INFO - sign-app failed',
      '',
    ].join(NL),
  });
  const res = runCli(signArgs(inputs, fake), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.equal(existsSync(inputs.out), false, '失败时不应留下产物');
  assert.match(res.stdout, /sign\s+FAILED/);
  assert.match(res.stdout, /11015005/);
  assert.match(res.stdout, /修法: .*profile/);
  assert.match(res.stdout, /结果: FAIL/);
  noSecrets(res.stdout + res.stderr);
});

test('签名 exit 0 但没有产物（或产物为空）：fail-closed exit 1', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);

  setJavaConfig(fake, { exitCode: 0 });
  const missing = runCli(signArgs(inputs, fake), inputs.dir, fakeEnv(fake));
  assert.equal(missing.code, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /没有生成有效的 --out/);
  assert.equal(existsSync(inputs.out), false);

  setJavaConfig(fake, { exitCode: 0, writeOut: '' });
  const empty = runCli(signArgs(inputs, fake), inputs.dir, fakeEnv(fake));
  assert.equal(empty.code, 1, empty.stdout + empty.stderr);
  assert.match(empty.stdout, /sign\s+FAILED/);
  assert.equal(existsSync(inputs.out), false, '空产物应被清理');
});

// ---------------------------------------------------------------------------
// 前置缺失 / fail-closed
// ---------------------------------------------------------------------------

test('缺少任一必需输入：exit 2 且不调 java', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  const cases: Array<[string, RegExp]> = [
    ['--hap', /--hap/],
    ['--profile', /--profile/],
    ['--keystore', /--keystore/],
    ['--keystore-password', /--keystore-password/],
    ['--key-alias', /--key-alias/],
    ['--key-password', /--key-password/],
    ['--cert', /--cert/],
    ['--out', /--out/],
  ];
  for (const [flag, pattern] of cases) {
    const res = runCli(withoutFlag(signArgs(inputs, fake), flag), inputs.dir, fakeEnv(fake));
    assert.equal(res.code, 2, flag + ' 缺失应 exit 2：' + res.stdout + res.stderr);
    assert.match(res.stderr, pattern, flag + ' 缺失应提示参数名');
    assert.equal(existsSync(inputs.out), false, flag + ' 缺失不应产生产物');
  }
  assert.equal(javaCalls(fake).length, 0, '前置缺失不得调用 java');
});

test('文件为空 / --out 与输入相同：exit 2，不覆盖输入', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  writeFileSync(inputs.profile, '', 'utf8');
  const empty = runCli(signArgs(inputs, fake), inputs.dir, fakeEnv(fake));
  assert.equal(empty.code, 2);
  assert.match(empty.stderr, /--profile 文件为空/);

  const inputs2 = makeInputs(t);
  const same = runCli(withValue(signArgs(inputs2, fake), '--out', inputs2.hap), inputs2.dir, fakeEnv(fake));
  assert.equal(same.code, 2);
  assert.match(same.stderr, /--out 不能与 --hap 相同/);
  assert.equal(readFileSync(inputs2.hap, 'utf8'), UNSIGNED_CONTENT, '输入 HAP 不能被改写');
  assert.equal(javaCalls(fake).length, 0);
});

test('--screenshot / --report 不得覆盖输入或 --out', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);

  const shotOnHap = runCli(signArgs(inputs, fake, ['--screenshot', inputs.hap, '--hdc', fake.hdc]), inputs.dir, fakeEnv(fake));
  assert.equal(shotOnHap.code, 2);
  assert.match(shotOnHap.stderr, /--screenshot 不能与 --hap 相同/);

  const reportOnOut = runCli(signArgs(inputs, fake, ['--report', inputs.out]), inputs.dir, fakeEnv(fake));
  assert.equal(reportOnOut.code, 2);
  assert.match(reportOnOut.stderr, /--report 不能与 --out 相同/);

  const reportOnProfile = runCli(signArgs(inputs, fake, ['--report', inputs.profile]), inputs.dir, fakeEnv(fake));
  assert.equal(reportOnProfile.code, 2);
  assert.match(reportOnProfile.stderr, /--report 不能与 --profile 相同/);

  const sameOutput = runCli(
    signArgs(inputs, fake, ['--screenshot', inputs.shot, '--report', inputs.shot, '--hdc', fake.hdc]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(sameOutput.code, 2);
  assert.match(sameOutput.stderr, /--screenshot 与 --report 不能是同一个文件/);
  assert.equal(javaCalls(fake).length, 0, '路径冲突不得开始签名');
  assert.equal(readFileSync(inputs.hap, 'utf8'), UNSIGNED_CONTENT);
  assert.equal(readFileSync(inputs.profile, 'utf8'), 'P7B-CONTENT');
});

test('缺失 hap-sign-tool.jar：--tool 不存在、$HAP_SIGN_TOOL 不存在、发现不到都 exit 2', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);

  const missingJar = join(inputs.dir, 'missing-tool.jar');
  const byFlag = runCli(withValue(signArgs(inputs, fake), '--tool', missingJar), inputs.dir, fakeEnv(fake));
  assert.equal(byFlag.code, 2);
  assert.match(byFlag.stderr, /--tool/);

  const byEnv = runCli(withoutFlag(signArgs(inputs, fake), '--tool'), inputs.dir, {
    ...fakeEnv(fake),
    HAP_SIGN_TOOL: missingJar,
  });
  assert.equal(byEnv.code, 2);
  assert.match(byEnv.stderr, /HAP_SIGN_TOOL/);

  const undiscovered = runCli(withoutFlag(signArgs(inputs, fake), '--tool'), inputs.dir, fakeEnv(fake));
  assert.equal(undiscovered.code, 2);
  assert.match(undiscovered.stderr, /找不到 hap-sign-tool\.jar/);
  assert.equal(javaCalls(fake).length, 0);
});

test('缺失 java：--java 路径不存在 / PATH 上不存在都 exit 2', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);

  const missingJava = join(inputs.dir, 'missing-java');
  const byPath = runCli(withValue(signArgs(inputs, fake), '--java', missingJava), inputs.dir, fakeEnv(fake));
  assert.equal(byPath.code, 2);
  assert.match(byPath.stderr, /--java/);

  const byPathName = runCli(withValue(signArgs(inputs, fake), '--java', 'arkts-no-such-java-bin'), inputs.dir, fakeEnv(fake));
  assert.equal(byPathName.code, 2);
  assert.match(byPathName.stderr, /找不到 java/);
  assert.equal(javaCalls(fake).length, 0);
});

test('OHOS_BASE_SDK_HOME 自动发现 hap-sign-tool.jar（26.0.0 优先）', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  const sdkRoot = makeTmp(t, 'arkts-sign-hap-sdk-');
  const sdkJar = join(sdkRoot, '26.0.0', 'toolchains', 'lib', 'hap-sign-tool.jar');
  mkdirSync(join(sdkRoot, '26.0.0', 'toolchains', 'lib'), { recursive: true });
  writeFileSync(sdkJar, 'FAKE-SDK-JAR', 'utf8');

  const args = withoutFlag(signArgs(inputs, fake, ['--json']), '--tool');
  const res = runCli(args, inputs.dir, { ...fakeEnv(fake), OHOS_BASE_SDK_HOME: sdkRoot });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(javaCalls(fake)[0][1], sdkJar, '应使用发现的 jar');
  const report = JSON.parse(res.stdout) as Record<string, unknown>;
  assert.equal(report.tool, sdkJar);
});

test('env: 密码：从环境变量读取，java 收到真值，输出里没有密码', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  const envKs = 'env-ks-secret';
  const envKey = 'env-key-secret';
  const args = withValue(
    withValue(signArgs(inputs, fake), '--keystore-password', 'env:FAKE_KS_PW'),
    '--key-password',
    'env:FAKE_KEY_PW',
  );
  const res = runCli(args, inputs.dir, {
    ...fakeEnv(fake),
    FAKE_KS_PW: envKs,
    FAKE_KEY_PW: envKey,
  });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const call = javaCalls(fake)[0];
  assert.equal(call[call.indexOf('-keystorePwd') + 1], envKs);
  assert.equal(call[call.indexOf('-keyPwd') + 1], envKey);
  assert.doesNotMatch(res.stdout + res.stderr, /env-ks-secret|env-key-secret/);
  assert.doesNotMatch(res.stdout + res.stderr, /env:FAKE/);
});

test('env: 密码变量未设置：exit 2，提示变量名而不是密码', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  const args = withValue(signArgs(inputs, fake), '--keystore-password', 'env:ARKTS_TEST_UNSET_KS_PW');
  const res = runCli(args, inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 2);
  assert.match(res.stderr, /ARKTS_TEST_UNSET_KS_PW/);
  assert.match(res.stderr, /环境变量未设置/);
  assert.equal(javaCalls(fake).length, 0);
});

test('工具输出回显 argv 时密码被替换为 ***', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setJavaConfig(fake, { exitCode: 1, echoArgv: true });
  const res = runCli(signArgs(inputs, fake), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 1);
  noSecrets(res.stdout + res.stderr);
  assert.match(res.stdout, /\*\*\*/, '被回显的密码应脱敏');
  const call = javaCalls(fake)[0];
  assert.ok(call.includes(inputs.keyPwd), 'java 仍应收到真实密码（工具只接受命令行参数）');
  assert.ok(call.includes(inputs.keystorePwd));
});

// ---------------------------------------------------------------------------
// 安装 / 启动 / 截图
// ---------------------------------------------------------------------------

function installSuccessCommands(extra: Record<string, FakeAction> = {}): Record<string, FakeAction> {
  return {
    'install -r': { stdout: '[Info]App install path:' + NL + 'msg:install bundle successfully.' + NL },
    ...extra,
  };
}

test('安装成功：hdc install -r <signed>，报告与摘要一致', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, installSuccessCommands());
  const res = runCli(signArgs(inputs, fake, ['--install', '--hdc', fake.hdc]), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const calls = hdcCalls(fake);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].argv, ['install', '-r', inputs.out]);
  assert.match(res.stdout, /install\s+OK/);
  assert.match(res.stdout, /结果: PASS/);
});

test('安装 9568320（未签名）：exit 1，错误码与修法可操作', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'install -r': {
      stdout: '[Fail]error: failed to install bundle. error: install failed due to error 9568320' + NL,
      exitCode: 1,
    },
  });
  const res = runCli(signArgs(inputs, fake, ['--install', '--hdc', fake.hdc]), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /install\s+FAILED/);
  assert.match(res.stdout, /9568320/);
  assert.match(res.stdout, /未签名/);
  assert.match(res.stdout, /修法: .*签名/);
  assert.match(res.stdout, /结果: FAIL/);
  noSecrets(res.stdout + res.stderr);
});

test('安装 9568257（pkcs7 verify fail）：即使 hdc exit 0 也按输出错误码失败', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'install -r': {
      stdout: '[Fail]failed to verify pkcs7 signature, errorCode: 9568257' + NL,
      exitCode: 0,
    },
  });
  const res = runCli(signArgs(inputs, fake, ['--install', '--hdc', fake.hdc]), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /9568257/);
  assert.match(res.stdout, /AGC|profile/);
  assert.match(res.stdout, /结果: FAIL/);
});

test('安装 9568276（已存在）：修法提示用 --bundle 生成 hdc uninstall', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'install -r': { stdout: '[Fail]error: install failed due to error 9568276' + NL },
  });
  const res = runCli(
    signArgs(inputs, fake, ['--install', '--hdc', fake.hdc, '--bundle', 'com.demo.app']),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /9568276/);
  assert.match(res.stdout, /hdc uninstall com\.demo\.app/);
  assert.match(res.stdout, /install -r/);
});

test('安装失败跳过启动：不调用 aa start，报告里 launch 为 skipped', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'install -r': { stdout: '[Fail]error: install failed due to error 9568320' + NL, exitCode: 1 },
  });
  const res = runCli(
    signArgs(inputs, fake, [
      '--install', '--hdc', fake.hdc, '--bundle', 'com.demo.app',
      '--launch', '--ability', 'EntryAbility',
      '--json',
    ]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.ok, false);
  assert.deepEqual(report.install.ok, false);
  assert.equal(report.install.errorCode, '9568320');
  assert.equal(report.launch.ok, null);
  assert.match(String(report.launch.message), /跳过启动/);
  assert.ok((report.warnings as string[]).some((warning) => /跳过启动/.test(warning)));
  assert.equal(hdcCalls(fake).filter((call) => call.joined.includes('aa start')).length, 0);
});

test('启动成功：hdc shell aa start -a <ability> -b <bundle>', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, installSuccessCommands({
    'aa start': { stdout: 'start ability successfully.' + NL },
  }));
  const res = runCli(
    signArgs(inputs, fake, [
      '--install', '--hdc', fake.hdc, '--bundle', 'com.demo.app',
      '--launch', '--ability', 'EntryAbility',
    ]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const calls = hdcCalls(fake);
  const launchCall = calls.find((call) => call.joined.includes('aa start'));
  assert.ok(launchCall, '应调用 aa start');
  assert.deepEqual(launchCall.argv, ['shell', 'aa', 'start', '-a', 'EntryAbility', '-b', 'com.demo.app']);
  assert.match(res.stdout, /launch\s+OK\s+EntryAbility @ com\.demo\.app/);
});

test('未请求 --install 时 --launch 仍可单独执行', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, { 'aa start': { stdout: 'start ability successfully.' + NL } });
  const res = runCli(
    signArgs(inputs, fake, ['--launch', '--ability', 'EntryAbility', '--bundle', 'com.demo.app', '--hdc', fake.hdc]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const calls = hdcCalls(fake);
  assert.equal(calls.length, 1, '未请求安装时只应调用 aa start');
  assert.deepEqual(calls[0].argv, ['shell', 'aa', 'start', '-a', 'EntryAbility', '-b', 'com.demo.app']);
  assert.match(res.stdout, /install\s+skipped/);
  assert.match(res.stdout, /launch\s+OK/);
});

test('启动失败 10104001：exit 1，修法提示先安装或校对 bundle/ability', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, installSuccessCommands({
    'aa start': { stdout: 'error: failed to start ability. Error Code: 10104001' + NL, exitCode: 1 },
  }));
  const res = runCli(
    signArgs(inputs, fake, [
      '--install', '--hdc', fake.hdc, '--bundle', 'com.demo.app',
      '--launch', '--ability', 'EntryAbility',
    ]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /launch\s+FAILED/);
  assert.match(res.stdout, /10104001/);
  assert.match(res.stdout, /修法: .*未安装|修法: .*bundle/);
});

test('截图成功：snapshot_display + file recv，本地文件非空', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'snapshot_display': { stdout: 'fileType: jpeg' + NL + 'snapshot: success' + NL },
    'file recv': { writeLastArg: 'FAKE-JPEG-BYTES' },
    'shell rm -f': { stdout: '' },
  });
  const res = runCli(
    signArgs(inputs, fake, ['--screenshot', inputs.shot, '--hdc', fake.hdc]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(readFileSync(inputs.shot, 'utf8'), 'FAKE-JPEG-BYTES');
  const calls = hdcCalls(fake);
  const shot = calls.find((call) => call.joined.includes('snapshot_display'));
  assert.ok(shot);
  assert.deepEqual(shot.argv, ['shell', 'snapshot_display', '-f', REMOTE_SHOT]);
  const recv = calls.find((call) => call.joined.includes('file recv'));
  assert.ok(recv);
  assert.deepEqual(recv.argv, ['file', 'recv', REMOTE_SHOT, inputs.shot]);
  assert.ok(calls.some((call) => call.joined.includes('shell rm -f ' + REMOTE_SHOT)), '应清理设备临时文件');
  assert.match(res.stdout, /screenshot\s+OK/);
  assert.match(res.stdout, new RegExp(String(Buffer.byteLength('FAKE-JPEG-BYTES')) + ' 字节'));
});

test('截图失败（file recv 失败）：exit 1，不留下空文件', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'snapshot_display': { stdout: 'snapshot: success' + NL },
    'file recv': { stdout: 'error: file not exist' + NL, exitCode: 1 },
    'shell rm -f': { stdout: '' },
  });
  const res = runCli(
    signArgs(inputs, fake, ['--screenshot', inputs.shot, '--hdc', fake.hdc]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /screenshot\s+FAILED/);
  assert.match(res.stdout, /file recv/);
  assert.equal(existsSync(inputs.shot), false);
});

// ---------------------------------------------------------------------------
// JSON 报告
// ---------------------------------------------------------------------------

test('--json 全链成功：字段/顺序稳定，--report 内容一致，无时间戳', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'install -r': { stdout: 'install bundle successfully.' + NL },
    'aa start': { stdout: 'start ability successfully.' + NL },
    'snapshot_display': { stdout: 'snapshot: success' + NL },
    'file recv': { writeLastArg: 'JPEG' },
    'shell rm -f': { stdout: '' },
  });
  const reportPath = join(inputs.dir, 'sign-report.json');
  const res = runCli(
    signArgs(inputs, fake, [
      '--install', '--hdc', fake.hdc, '--bundle', 'com.demo.app',
      '--launch', '--ability', 'EntryAbility',
      '--screenshot', inputs.shot,
      '--json', '--report', reportPath,
    ]),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.ok(res.stdout.trimStart().startsWith('{'), '--json 时 stdout 只能是 JSON');
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.deepEqual(Object.keys(report), [
    'ok', 'hap', 'signedHap', 'signedBytes', 'sha256', 'tool',
    'profilePresent', 'keystorePresent', 'install', 'launch', 'screenshot', 'error', 'warnings',
  ]);
  assert.equal(report.ok, true);
  assert.equal(report.hap, inputs.hap);
  assert.equal(report.signedHap, inputs.out);
  assert.equal(report.signedBytes, Buffer.byteLength(SIGNED_CONTENT));
  assert.equal(report.sha256, sha256(SIGNED_CONTENT));
  assert.equal(report.tool, fake.jar);
  assert.equal(report.profilePresent, true);
  assert.equal(report.keystorePresent, true);
  assert.deepEqual(report.install, {
    ok: true, errorCode: null, message: 'install bundle successfully', hint: null,
  });
  assert.deepEqual(report.launch, {
    ok: true, bundle: 'com.demo.app', ability: 'EntryAbility', errorCode: null,
    message: 'aa start 成功', hint: null,
  });
  assert.deepEqual(report.screenshot, {
    ok: true, path: inputs.shot, bytes: Buffer.byteLength('JPEG'), message: '截图 4 字节', hint: null,
  });
  assert.equal(report.error, null);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(JSON.parse(readFileSync(reportPath, 'utf8')), report, '--report 应与 --json 一致');
  assert.doesNotMatch(res.stdout, /"[^"]*(time|timestamp|date)[^"]*"\s*:/i);
  noSecrets(res.stdout + readFileSync(reportPath, 'utf8'));
});

test('--json 签名失败：ok=false，error.stage=sign，产物字段为 null', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setJavaConfig(fake, { exitCode: 1, stdout: 'ERROR: 11015005 Verify profile failed' + NL });
  const res = runCli(signArgs(inputs, fake, ['--json']), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 1);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.ok, false);
  assert.equal(report.signedHap, null);
  assert.equal(report.signedBytes, null);
  assert.equal(report.sha256, null);
  assert.equal(report.error.stage, 'sign');
  assert.match(String(report.error.message), /11015005/);
  assert.match(String(report.error.hint), /profile/);
  assert.equal(report.install.ok, null);
  assert.equal(report.launch.ok, null);
  assert.equal(report.screenshot.ok, null);
});

test('--json 安装失败：stdout 仅 JSON，error.stage=install', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  setHdcCommands(fake, {
    'install -r': { stdout: '[Fail]error: install failed due to error 9568257' + NL, exitCode: 1 },
  });
  const res = runCli(
    signArgs(inputs, fake, ['--install', '--hdc', fake.hdc, '--json']),
    inputs.dir,
    fakeEnv(fake),
  );
  assert.equal(res.code, 1);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.ok, false);
  assert.equal(report.signedHap, inputs.out);
  assert.deepEqual(report.install.ok, false);
  assert.equal(report.install.errorCode, '9568257');
  assert.equal(report.error.stage, 'install');
  assert.match(String(report.install.hint), /AGC|profile/);
});

// ---------------------------------------------------------------------------
// 摘要路径 / 其他
// ---------------------------------------------------------------------------

test('相对路径：摘要保留输入原样，不出现绝对路径', (t) => {
  const work = makeTmp(t, 'arkts-sign-hap-rel-');
  const fake = makeFakeTools(t);
  writeFileSync(join(work, 'entry.hap'), UNSIGNED_CONTENT, 'utf8');
  writeFileSync(join(work, 'profile.p7b'), 'P7B', 'utf8');
  writeFileSync(join(work, 'app.p12'), 'P12', 'utf8');
  writeFileSync(join(work, 'app.cer'), 'CER', 'utf8');
  const args = [
    '--hap', 'entry.hap',
    '--profile', 'profile.p7b',
    '--keystore', 'app.p12',
    '--keystore-password', 'ks-secret-1',
    '--key-alias', 'alias-1',
    '--key-password', 'key-secret-2',
    '--cert', 'app.cer',
    '--out', 'entry-signed.hap',
    '--tool', fake.jar,
    '--java', fake.java,
  ];
  const human = runCli(args, work, fakeEnv(fake));
  assert.equal(human.code, 0, human.stdout + human.stderr);
  assert.match(human.stdout, /entry\.hap -> entry-signed\.hap/);
  assert.equal(human.stdout.includes(work), false, '摘要不得出现绝对路径：' + human.stdout);
  assert.equal(existsSync(join(work, 'entry-signed.hap')), true);

  const json = runCli([...args, '--json'], work, fakeEnv(fake));
  assert.equal(json.code, 0, json.stdout + json.stderr);
  const report = JSON.parse(json.stdout) as Record<string, any>;
  assert.equal(report.hap, 'entry.hap');
  assert.equal(report.signedHap, 'entry-signed.hap');
  assert.equal(report.screenshot.path, null);

  const javaCall = javaCalls(fake)[1];
  assert.equal(javaCall[javaCall.indexOf('-inFile') + 1], join(work, 'entry.hap'), 'java 收到的是解析后的绝对路径');
});

test('覆盖旧产物：先删除并给出 warning', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  writeFileSync(inputs.out, 'STALE-OUTPUT', 'utf8');
  const res = runCli(signArgs(inputs, fake, ['--json']), inputs.dir, fakeEnv(fake));
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.ok((report.warnings as string[]).some((warning) => /已覆盖/.test(warning)));
  assert.equal(readFileSync(inputs.out, 'utf8'), SIGNED_CONTENT);
});

test('device 参数前置校验：缺 --hdc / --bundle / --ability 都 exit 2 且不签名', (t) => {
  const inputs = makeInputs(t);
  const fake = makeFakeTools(t);
  const base = signArgs(inputs, fake);

  const noHdc = runCli([...base, '--install'], inputs.dir, fakeEnv(fake));
  assert.equal(noHdc.code, 2);
  assert.match(noHdc.stderr, /--hdc/);

  const noBundle = runCli([...base, '--launch', '--ability', 'EntryAbility', '--hdc', fake.hdc], inputs.dir, fakeEnv(fake));
  assert.equal(noBundle.code, 2);
  assert.match(noBundle.stderr, /--bundle/);

  const noAbility = runCli([...base, '--launch', '--bundle', 'com.demo.app', '--hdc', fake.hdc], inputs.dir, fakeEnv(fake));
  assert.equal(noAbility.code, 2);
  assert.match(noAbility.stderr, /--ability/);

  const abilityAlone = runCli([...base, '--ability', 'EntryAbility'], inputs.dir, fakeEnv(fake));
  assert.equal(abilityAlone.code, 2);
  assert.match(abilityAlone.stderr, /--ability/);

  assert.equal(javaCalls(fake).length, 0, '参数不全不得开始签名');
});

test('--help exit 0；未知参数/裸参数 exit 2', (t) => {
  const fake = makeFakeTools(t);
  const help = runCli(['--help'], fake.dir, fakeEnv(fake));
  assert.equal(help.code, 0);
  assert.match(help.stdout, /用法：/);
  assert.match(help.stdout, /9568320/);
  assert.match(help.stdout, /env:VAR/);

  const unknown = runCli(['--bogus', 'x'], fake.dir, fakeEnv(fake));
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /未知参数/);

  const positional = runCli(['cli/sign-hap.ts'], fake.dir, fakeEnv(fake));
  assert.equal(positional.code, 2);
  assert.match(positional.stderr, /无法识别的参数/);

  const noArgs = runCli([], fake.dir, fakeEnv(fake));
  assert.equal(noArgs.code, 2);
});
