#!/usr/bin/env node
/**
 * HAP 签名 + 可选安装/启动/截图（Linux，无 DevEco）。
 *
 * 用法：
 *   apk2hap sign-hap --hap <unsigned.hap> --profile <signed.p7b>
 *        --keystore <key.p12> --keystore-password <env:VAR|value>
 *        --key-alias <alias> --key-password <env:VAR|value>
 *        --cert <app.cer> --out <signed.hap>
 *        [--tool <hap-sign-tool.jar>] [--java <java>]
 *        [--sign-alg <alg>] [--compatible-version <api>]
 *        [--install --hdc <hdc> [--bundle <id>]]
 *        [--launch --ability <EntryAbility>]
 *        [--screenshot <path>] [--json] [--report <json>]
 *
 * 分工：cli/device-test.ts 负责真机检查/安装/启动/hilog/截图；本工具负责
 * 「本地签名 → 校验产物 → 可选 install -r / aa start / 截图」一条链，用于修补
 * unsigned HAP（安装报 9568320）。签名材料（AGC 调试 profile/keystore/cert）由调用方
 * 提供：不自动化 AGC 登录、profile 创建与 UDID 注册，也不绕过签名。
 *
 * 安全：密码只经 --keystore-password/--key-password 或 env:VAR 读取；报告/摘要不打印密码，
 * 工具输出里的密码会被替换为 ***。注意 hap-sign-tool 只接受命令行密码参数，进程列表里
 * 仍可能看到（工具本身不支持 stdin），不要在不可信的多用户机器上用明文密码。
 *
 * 退出码：0 = 签名与所有请求的步骤成功；1 = 签名/安装/启动/截图失败；
 *         2 = 用法/前置缺失（含找不到 hap-sign-tool.jar 或 java）。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { EXIT_FAIL, EXIT_OK, EXIT_USAGE } from '../exit-codes.ts';

const USAGE = [
  '用法：',
  '  apk2hap sign-hap --hap <unsigned.hap> --profile <signed.p7b>',
  '       --keystore <key.p12> --keystore-password <env:VAR|value>',
  '       --key-alias <alias> --key-password <env:VAR|value>',
  '       --cert <app.cer> --out <signed.hap>',
  '       [--tool <hap-sign-tool.jar>] [--java <java>]',
  '       [--sign-alg <SHA256withECDSA>] [--compatible-version <api>]',
  '       [--install --hdc <hdc> [--bundle <id>]]',
  '       [--launch --ability <EntryAbility>]',
  '       [--screenshot <path>] [--json] [--report <path>]',
  '  源码树：node cli/sign-hap.ts …（参数同上）',
  '',
  '用 SDK 26 的 hap-sign-tool.jar 本地签名 HAP，校验产物后可选安装/启动/截图。',
  '签名材料由调用方提供；不自动化 AGC 登录、profile 创建与 UDID 注册，不绕过签名。',
  '',
  '参数：',
  '  --hap <path>             未签名 HAP（必填，必须存在且非空）',
  '  --profile <path>         签名后的 profile.p7b（必填）',
  '  --keystore <path>        密钥库 .p12/.jks（必填）',
  '  --keystore-password <v>  keystore 密码；env:VAR 表示从环境变量读（必填）',
  '  --key-alias <alias>      密钥别名（必填）',
  '  --key-password <v>       密钥密码；env:VAR 表示从环境变量读（必填）',
  '  --cert <path>            应用证书 .cer（必填）',
  '  --out <path>             签名产物（必填；先删旧产物，失败会清理半成品）',
  '  --tool <path>            hap-sign-tool.jar（默认 $HAP_SIGN_TOOL > $OHOS_BASE_SDK_HOME/<ver>/toolchains/lib）',
  '  --java <path>            java 可执行文件（默认 $JAVA_HOME/bin/java > PATH 的 java）',
  '  --sign-alg <alg>         签名算法（默认 SHA256withECDSA；RSA 证书用 SHA256withRSA）',
  '  --compatible-version <n> 签名块 compatibleVersion（默认 9，与工具内置默认一致）',
  '  --install                签名成功后 hdc install -r <signed.hap>',
  '  --hdc <path>             设备步骤（--install/--launch/--screenshot）必需',
  '  --bundle <id>            bundleName（--launch 必需；--install 时用于 9568276 修法提示）',
  '  --launch                 签名成功后 hdc shell aa start -a <ability> -b <bundle>',
  '  --ability <name>         ability 名称（--launch 必需，如 EntryAbility）',
  '  --screenshot <path>      签名后 snapshot_display 截图并 file recv 到本地',
  '  --json                   stdout 只输出 JSON 报告',
  '  --report <path>          把同一份 JSON 报告写到文件',
  '  --help, -h               显示本帮助',
  '',
  '密码：优先用 env:VAR（避免进 shell 历史/进程参数）；本工具不打印密码，工具输出里的密码替换为 ***。',
  '限制：hap-sign-tool 只能通过 -keyPwd/-keystorePwd 接收密码（不支持 stdin），进程列表仍可能看到。',
  '',
  '安装错误码（如实报告，不绕过签名）：',
  '  9568320 = HAP 未签名/缺签名文件：先签名成功再装',
  '  9568257 = profile/签名链不被真机信任：OpenHarmony 自签 ≠ AGC 调试签名，换 AGC profile 后重签',
  '  9568276 = 安装记录已存在：先 hdc uninstall <bundle> 清残留，再 hdc install -r（本工具默认 -r）',
  '',
  '退出码：0 = 签名与所有请求步骤成功；1 = 签名/安装/启动/截图失败；2 = 用法/前置缺失（含找不到 jar/java）',
].join('\n');

const VALUE_OPTS = new Set([
  'hap', 'profile', 'keystore', 'keystore-password', 'key-alias', 'key-password',
  'cert', 'out', 'tool', 'java', 'sign-alg', 'compatible-version',
  'hdc', 'bundle', 'ability', 'screenshot', 'report',
]);
const BOOL_OPTS = new Set(['install', 'launch', 'json', 'help']);
const SIGN_ALGS = new Set(['SHA256withRSA', 'SHA384withRSA', 'SHA256withECDSA', 'SHA384withECDSA']);
const DEFAULT_SIGN_ALG = 'SHA256withECDSA';
const DEFAULT_COMPATIBLE_VERSION = '9';
const SIGN_TIMEOUT_MS = 300000;
const HDC_TIMEOUT_MS = 120000;
const HDC_CLEANUP_TIMEOUT_MS = 5000;
const REMOTE_SCREENSHOT_PATH = '/data/local/tmp/apk2hap-sign-hap.jpeg';

interface RawCli {
  [key: string]: string | boolean;
}

interface CommandResult {
  argv: string[];
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError: string | null;
}

interface InstallReport {
  ok: boolean | null;
  errorCode: string | null;
  message: string;
  hint: string | null;
}

interface LaunchReport {
  ok: boolean | null;
  bundle: string | null;
  ability: string | null;
  errorCode: string | null;
  message: string;
  hint: string | null;
}

interface ScreenshotReport {
  ok: boolean | null;
  path: string | null;
  bytes: number | null;
  message: string;
  hint: string | null;
}

interface SignError {
  stage: string;
  message: string;
  hint: string | null;
}

interface SignHapReport {
  ok: boolean;
  hap: string;
  signedHap: string | null;
  signedBytes: number | null;
  sha256: string | null;
  tool: string;
  profilePresent: boolean;
  keystorePresent: boolean;
  install: InstallReport;
  launch: LaunchReport;
  screenshot: ScreenshotReport;
  error: SignError | null;
  warnings: string[];
}

interface SignArgvOptions {
  keyAlias: string;
  keyPassword: string;
  certAbs: string;
  profileAbs: string;
  hapAbs: string;
  outAbs: string;
  keystoreAbs: string;
  keystorePassword: string;
  signAlg: string;
  compatibleVersion: string;
}

interface SignTool {
  abs: string;
  label: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failUsage(message: string, hint: string | null = null): never {
  console.error('sign-hap: ' + message);
  if (hint !== null) console.error('修法: ' + hint);
  console.error('用法见：apk2hap sign-hap --help');
  process.exit(EXIT_USAGE);
}

function parseCliArgs(argv: string[]): RawCli {
  const raw: RawCli = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      raw.help = true;
      continue;
    }
    if (!token.startsWith('--')) failUsage('无法识别的参数：' + token);
    const eq = token.indexOf('=');
    if (eq > 2) {
      const key = token.slice(2, eq);
      const value = token.slice(eq + 1);
      if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
      if (value === '') failUsage('参数 --' + key + ' 不能为空');
      raw[key] = value;
      continue;
    }
    const key = token.slice(2);
    if (BOOL_OPTS.has(key)) {
      raw[key] = true;
      continue;
    }
    if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
    const next = argv[i + 1];
    if (next === undefined || next === '' || next.startsWith('--')) failUsage('参数 --' + key + ' 缺少取值');
    raw[key] = next;
    i++;
  }
  return raw;
}

function optional(raw: RawCli, key: string): string | null {
  const value = raw[key];
  return typeof value === 'string' ? value : null;
}

function requireOpt(raw: RawCli, key: string, message: string): string {
  const value = optional(raw, key);
  if (value === null) failUsage(message);
  return value;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function looksLikePath(value: string): boolean {
  return value.includes('/') || value.includes('\\');
}

function oneLine(text: string, max = 240): string {
  const clean = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + '…';
}

/** 把密码从任何将要展示的文本里抹掉（hap-sign-tool 可能回显参数） */
function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret === '') continue;
    out = out.split(secret).join('***');
  }
  return out;
}

/** 密码支持 env:VAR，避免明文进 shell 历史；未设置则 fail-closed */
function resolvePassword(flag: string, rawValue: string): string {
  if (!rawValue.startsWith('env:')) return rawValue;
  const name = rawValue.slice(4);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) failUsage('--' + flag + ' 的 env: 变量名不合法：' + name);
  const value = process.env[name];
  if (value === undefined || value === '') failUsage('--' + flag + ' 引用的环境变量未设置或为空：' + name);
  return value;
}

function requireInputFile(flag: string, abs: string, given: string): void {
  let file = false;
  let size: number | null = null;
  try {
    const stat = statSync(abs);
    file = stat.isFile();
    size = stat.size;
  } catch {
    file = false;
  }
  if (!file) failUsage('--' + flag + ' 文件不存在或不是普通文件：' + given);
  if (size === 0) failUsage('--' + flag + ' 文件为空：' + given);
}

function candidateJarPaths(root: string): string[] {
  const paths = [
    join(root, 'toolchains', 'lib', 'hap-sign-tool.jar'),
    join(root, 'openharmony', 'toolchains', 'lib', 'hap-sign-tool.jar'),
    join(root, 'default', 'openharmony', 'toolchains', 'lib', 'hap-sign-tool.jar'),
  ];
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      paths.push(join(root, entry.name, 'toolchains', 'lib', 'hap-sign-tool.jar'));
      paths.push(join(root, entry.name, 'openharmony', 'toolchains', 'lib', 'hap-sign-tool.jar'));
    }
  } catch {
    // SDK 目录不可读：交给调用方用 --tool 指定
  }
  return paths;
}

function discoverSignTool(cwd: string): string | null {
  const found: string[] = [];
  for (const envName of ['OHOS_BASE_SDK_HOME', 'DEVECO_SDK_HOME']) {
    const home = process.env[envName] ?? '';
    if (home === '') continue;
    const root = resolve(cwd, home);
    for (const candidate of candidateJarPaths(root)) {
      if (isFile(candidate)) found.push(candidate);
    }
  }
  if (found.length === 0) return null;
  const preferred = found.find((path) => /[\\/]26\.0\.0[\\/]/.test(path));
  if (preferred !== undefined) return preferred;
  found.sort();
  return found[found.length - 1];
}

function resolveSignTool(rawTool: string | null, cwd: string): SignTool {
  if (rawTool !== null) {
    const abs = resolve(cwd, rawTool);
    if (!isFile(abs)) {
      failUsage('--tool 指向的 hap-sign-tool.jar 不存在：' + rawTool,
        '用 --tool 指定 SDK 的 hap-sign-tool.jar（如 <sdk>/26.0.0/toolchains/lib/hap-sign-tool.jar）');
    }
    return { abs, label: rawTool };
  }
  const envTool = process.env.HAP_SIGN_TOOL ?? '';
  if (envTool !== '') {
    const abs = resolve(cwd, envTool);
    if (!isFile(abs)) {
      failUsage('$HAP_SIGN_TOOL 指向的文件不存在：' + envTool, '修正 HAP_SIGN_TOOL 或用 --tool 指定');
    }
    return { abs, label: envTool };
  }
  const found = discoverSignTool(cwd);
  if (found === null) {
    failUsage('找不到 hap-sign-tool.jar',
      '用 --tool 指定，或设置 HAP_SIGN_TOOL / OHOS_BASE_SDK_HOME（SDK 26 的 toolchains/lib/hap-sign-tool.jar）');
  }
  return { abs: found, label: found };
}

function resolveJava(rawJava: string | null, cwd: string): string {
  if (rawJava !== null) {
    if (!looksLikePath(rawJava)) return rawJava;
    const abs = resolve(cwd, rawJava);
    if (!isFile(abs)) failUsage('--java 指向的文件不存在：' + rawJava, '用 --java 指定 JDK 的 java（hap-sign-tool 需要 Java 17+）');
    return abs;
  }
  const javaHome = process.env.JAVA_HOME ?? '';
  if (javaHome !== '') {
    const candidate = join(javaHome, 'bin', 'java');
    if (isFile(candidate)) return candidate;
  }
  return 'java';
}

function resolveHdc(rawHdc: string | null, cwd: string): string {
  if (rawHdc === null) failUsage('缺少 --hdc（--install/--launch/--screenshot 需要 hdc）');
  if (!looksLikePath(rawHdc)) return rawHdc;
  const abs = resolve(cwd, rawHdc);
  if (!isFile(abs)) failUsage('--hdc 指向的文件不存在：' + rawHdc, '用 --hdc 指定 SDK 的 hdc（<sdk>/<ver>/toolchains/hdc）');
  return abs;
}

function runProcess(display: string, cmd: string, argv: string[], timeoutMs: number): CommandResult {
  const res = spawnSync(cmd, argv, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  let spawnError: string | null = null;
  let timedOut = false;
  if (res.error) {
    const error = res.error as { code?: string; message?: string };
    timedOut = error.code === 'ETIMEDOUT';
    if (timedOut) {
      spawnError = '超时（' + timeoutMs + 'ms）';
    } else if (error.code === 'ENOENT') {
      spawnError = '找不到可执行文件：' + display;
    } else {
      spawnError = error.message ?? String(res.error);
    }
  }
  return {
    argv,
    exitCode: res.status,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : '',
    timedOut,
    spawnError,
  };
}

function buildSignArgv(jarAbs: string, options: SignArgvOptions): string[] {
  return [
    '-jar', jarAbs,
    'sign-app',
    '-mode', 'localSign',
    '-keyAlias', options.keyAlias,
    '-keyPwd', options.keyPassword,
    '-appCertFile', options.certAbs,
    '-profileFile', options.profileAbs,
    '-inFile', options.hapAbs,
    '-outFile', options.outAbs,
    '-signAlg', options.signAlg,
    '-keystoreFile', options.keystoreAbs,
    '-keystorePwd', options.keystorePassword,
    '-compatibleVersion', options.compatibleVersion,
  ];
}

function signFailureHint(text: string): string {
  if (/11015005|Verify profile pkcs7 failed|profile is invalid/i.test(text)) {
    return '--profile 必须是签名后的 .p7b（AGC 下载或 sign-profile 产物）；未签名/损坏的 profile 会报 11015005；本工具不绕过签名';
  }
  if (/11012005|Not support file/i.test(text)) {
    return '文件缺失或格式不支持：检查 --hap 是否 .hap、--cert 是否 .cer、--profile 是否 .p7b';
  }
  if (/keystore password|password was incorrect|Keystore was tampered|password verification failed/i.test(text)) {
    return 'keystore 密码错误：检查 --keystore-password（可用 env:VAR 避免明文）';
  }
  if (/No such alias|alias.*not exist|Key alias.*(not|does not)/i.test(text)) {
    return 'keystore 中找不到该别名：--key-alias 必须与 .p12 里的 alias 一致';
  }
  if (/not certificates|certificate data/i.test(text)) {
    return '--cert 不是合法证书：传 AGC 的应用证书 .cer（PEM/DER）';
  }
  return '检查 --profile/--cert/--keystore/--key-alias/密码是否来自同一套 AGC 调试签名材料；本工具不绕过签名';
}

function summarizeSignFailure(res: CommandResult, text: string): { message: string; hint: string | null } {
  const codeLine = /^\s*ERROR:\s*(\d{5,})\s+(.+)$/m.exec(text);
  const messageLine = /Error Message:\s*(.+)$/m.exec(text);
  let detail: string | null = null;
  if (codeLine !== null) {
    detail = 'ERROR ' + codeLine[1] + ' ' + codeLine[2].trim();
  } else if (messageLine !== null) {
    detail = messageLine[1].trim();
  } else {
    const lines = text.split('\n').map((line) => line.trim())
      .filter((line) => line !== '' && !/^[0-9]{2}-[0-9]{2} .* INFO - /.test(line));
    detail = lines.length > 0 ? lines[lines.length - 1] : null;
  }
  const exitText = res.exitCode === null ? '?' : String(res.exitCode);
  return {
    message: 'hap-sign-tool 失败（exit ' + exitText + '）' + (detail === null ? '' : '：' + oneLine(detail, 160)),
    hint: signFailureHint(text),
  };
}

function parseInstallErrorCode(text: string): string | null {
  const known = /\b(9568\d{3})\b/.exec(text);
  if (known !== null) return known[1];
  const labeled = /(?:error\s*code|errorCode|\bcode)\s*[:：=]\s*(\d{5,})/i.exec(text);
  return labeled !== null ? labeled[1] : null;
}

/** 三个已知错误码的可操作修法；不提供任何绕过签名的选项 */
function installHint(code: string, bundle: string | null): { title: string; hint: string } | null {
  if (code === '9568320') {
    return {
      title: 'HAP 未签名（no signature file）',
      hint: '未签名/缺签名文件：先用本工具签名并确认 signedHap 非空，再安装；不要尝试绕过签名',
    };
  }
  if (code === '9568257') {
    return {
      title: 'profile/签名链不被真机信任（pkcs7 verify fail）',
      hint: 'OpenHarmony 自签即使本地 verify-app 通过也会被真机拒绝：改用 Huawei AGC 调试 profile（绑定设备 UDID）后重签；本工具不自动化 AGC',
    };
  }
  if (code === '9568276') {
    return {
      title: '安装记录已存在（install already exist）',
      hint: bundle === null
        ? '先 hdc uninstall <bundle> 清残留，再重装（本工具已用 hdc install -r）；不要靠改 bundleName 绕过'
        : '先 hdc uninstall ' + bundle + ' 清残留，再重装（本工具已用 hdc install -r）；不要靠改 bundleName 绕过',
    };
  }
  return null;
}

function installHap(hdc: string, hdcLabel: string, signedAbs: string, bundle: string | null): InstallReport {
  const res = runProcess(hdcLabel, hdc, ['install', '-r', signedAbs], HDC_TIMEOUT_MS);
  const text = res.stdout + res.stderr;
  if (res.spawnError !== null) {
    return {
      ok: false, errorCode: null, message: '无法执行 hdc：' + res.spawnError,
      hint: '确认 --hdc 指向可执行的 hdc（SDK toolchains/hdc）',
    };
  }
  if (res.timedOut) {
    return {
      ok: false, errorCode: null, message: 'hdc install 超时（' + HDC_TIMEOUT_MS + 'ms）',
      hint: '设备无响应：检查 hdc list targets 与 USB/网络调试状态',
    };
  }
  const errorCode = parseInstallErrorCode(text);
  const success = /install bundle successfully|successfully installed|install success/i.test(text);
  if (success && errorCode === null) {
    return { ok: true, errorCode: null, message: 'install bundle successfully', hint: null };
  }
  const known = errorCode === null ? null : installHint(errorCode, bundle);
  const exitText = res.exitCode === null ? '?' : String(res.exitCode);
  const message = errorCode !== null
    ? 'hdc install 失败（code ' + errorCode + '）' + (known === null ? '' : '：' + known.title)
    : 'hdc install 未返回成功标记（exit ' + exitText + '）';
  return {
    ok: false,
    errorCode,
    message,
    hint: known === null
      ? '安装失败：看 hdc install 输出；签名/权限问题按官方流程处理，本工具不绕过签名'
      : known.hint,
  };
}

function launchAbility(hdc: string, hdcLabel: string, bundle: string, ability: string): LaunchReport {
  const res = runProcess(hdcLabel, hdc, ['shell', 'aa', 'start', '-a', ability, '-b', bundle], HDC_TIMEOUT_MS);
  const text = res.stdout + res.stderr;
  if (res.spawnError !== null) {
    return {
      ok: false, bundle, ability, errorCode: null,
      message: '无法执行 hdc：' + res.spawnError,
      hint: '确认 --hdc 指向可执行的 hdc（SDK toolchains/hdc）',
    };
  }
  if (res.timedOut) {
    return {
      ok: false, bundle, ability, errorCode: null,
      message: 'aa start 超时（' + HDC_TIMEOUT_MS + 'ms）',
      hint: '设备无响应：检查 hdc list targets；必要时用 cli/device-test.ts 抓现场',
    };
  }
  const codeMatch = /Error Code:\s*(\d+)/i.exec(text);
  const errorCode = codeMatch !== null ? codeMatch[1] : null;
  const errorLine = /^\s*error:/im.test(text);
  const started = /start ability successfully|startAbility successfully/i.test(text);
  if (errorCode === null && started && !errorLine) {
    return { ok: true, bundle, ability, errorCode: null, message: 'aa start 成功', hint: null };
  }
  const exitText = res.exitCode === null ? '?' : String(res.exitCode);
  return {
    ok: false,
    bundle,
    ability,
    errorCode,
    message: errorCode !== null
      ? 'aa start 失败（Error Code ' + errorCode + '）'
      : 'aa start 未返回成功标记（exit ' + exitText + '）',
    hint: errorCode === '10104001'
      ? 'bundle/ability 不存在或未安装：确认 --bundle/--ability 与 module.json5 一致，并先 --install'
      : '确认 HAP 已安装、bundleName/abilityName 与 module.json5 一致；需要更多现场信息时用 cli/device-test.ts 抓 hilog',
  };
}

function takeScreenshot(hdc: string, hdcLabel: string, localAbs: string, localGiven: string): ScreenshotReport {
  try {
    mkdirSync(dirname(localAbs), { recursive: true });
  } catch {
    return {
      ok: false, path: localGiven, bytes: null,
      message: '无法创建截图目录（检查 --screenshot 路径与权限）',
      hint: '换一个可写目录，如 out/screenshots/shot.jpeg',
    };
  }
  // 删除旧文件，避免 file recv 失败时拿上次截图冒充成功
  if (isFile(localAbs)) {
    try {
      unlinkSync(localAbs);
    } catch {
      return {
        ok: false, path: localGiven, bytes: null,
        message: '无法覆盖已存在的截图文件（检查权限）',
        hint: '换一个可写路径或先手动删除',
      };
    }
  }
  const shot = runProcess(hdcLabel, hdc, ['shell', 'snapshot_display', '-f', REMOTE_SCREENSHOT_PATH], HDC_TIMEOUT_MS);
  const shotText = shot.stdout + shot.stderr;
  if (shot.spawnError !== null) {
    return { ok: false, path: localGiven, bytes: null, message: '无法执行 hdc：' + shot.spawnError, hint: '确认 --hdc 可执行' };
  }
  if (shot.timedOut) {
    return { ok: false, path: localGiven, bytes: null, message: 'snapshot_display 超时', hint: '设备无响应：检查 hdc list targets' };
  }
  if (shot.exitCode !== 0 || /^\s*error:/im.test(shotText)) {
    return {
      ok: false, path: localGiven, bytes: null,
      message: 'snapshot_display 失败（exit ' + (shot.exitCode === null ? '?' : String(shot.exitCode)) + '）',
      hint: '确认设备已连接、当前系统支持 snapshot_display；截图只代表设备当前画面',
    };
  }
  const recv = runProcess(hdcLabel, hdc, ['file', 'recv', REMOTE_SCREENSHOT_PATH, localAbs], HDC_TIMEOUT_MS);
  let bytes: number | null = null;
  try {
    const stat = statSync(localAbs);
    if (stat.isFile()) bytes = stat.size;
  } catch {
    bytes = null;
  }
  // 尽力清理设备临时文件（失败不影响结论）
  runProcess(hdcLabel, hdc, ['shell', 'rm', '-f', REMOTE_SCREENSHOT_PATH], HDC_CLEANUP_TIMEOUT_MS);
  if (recv.timedOut || recv.spawnError !== null || bytes === null || bytes === 0) {
    return {
      ok: false,
      path: localGiven,
      bytes,
      message: recv.spawnError !== null
        ? 'file recv 无法执行：' + recv.spawnError
        : recv.timedOut ? 'file recv 超时' : 'file recv 失败（本地文件缺失或为空）',
      hint: '确认设备已连接、/data/local/tmp 可写；截图不是 UI 验证，只是留档',
    };
  }
  return { ok: true, path: localGiven, bytes, message: '截图 ' + bytes + ' 字节', hint: null };
}

function humanLines(report: SignHapReport): string[] {
  const lines: string[] = [];
  lines.push('sign-hap  ' + report.hap + ' -> ' + (report.signedHap === null ? '(未生成)' : report.signedHap));
  if (report.error !== null && report.error.stage === 'sign') {
    lines.push('sign         FAILED  ' + oneLine(report.error.message, 160));
    if (report.error.hint !== null) lines.push('             修法: ' + oneLine(report.error.hint, 180));
  } else if (report.signedBytes !== null && report.sha256 !== null) {
    lines.push('sign         OK  ' + report.signedBytes + ' 字节  sha256 ' + report.sha256);
  }
  const install = report.install;
  if (install.ok === null) {
    lines.push('install      skipped  ' + oneLine(install.message, 120));
  } else if (install.ok) {
    lines.push('install      OK  ' + oneLine(install.message, 120));
  } else {
    lines.push('install      FAILED  ' + oneLine(install.message, 150));
    if (install.hint !== null) lines.push('             修法: ' + oneLine(install.hint, 180));
  }
  const launch = report.launch;
  if (launch.ok === null) {
    lines.push('launch       skipped  ' + oneLine(launch.message, 120));
  } else if (launch.ok) {
    lines.push('launch       OK  ' + String(launch.ability) + ' @ ' + String(launch.bundle));
  } else {
    lines.push('launch       FAILED  ' + oneLine(launch.message, 150));
    if (launch.hint !== null) lines.push('             修法: ' + oneLine(launch.hint, 180));
  }
  const screenshot = report.screenshot;
  if (screenshot.ok === null) {
    lines.push('screenshot   skipped  ' + oneLine(screenshot.message, 120));
  } else if (screenshot.ok) {
    lines.push('screenshot   OK  ' + String(screenshot.path) + '  ' + screenshot.bytes + ' 字节');
  } else {
    lines.push('screenshot   FAILED  ' + oneLine(screenshot.message, 150));
    if (screenshot.hint !== null) lines.push('             修法: ' + oneLine(screenshot.hint, 180));
  }
  for (const warning of report.warnings) lines.push('警告         ' + oneLine(warning, 180));
  lines.push('结果: ' + (report.ok ? 'PASS' : 'FAIL'));
  return lines;
}

function main(): void {
  const raw = parseCliArgs(process.argv.slice(2));
  if (raw.help === true) {
    console.log(USAGE);
    process.exit(EXIT_OK);
  }
  const cwd = process.cwd();

  // ---- 必填签名输入（fail-closed：缺一个就 exit 2，不尝试半套签名） ----
  const hapArg = requireOpt(raw, 'hap', '缺少 --hap（未签名 HAP）');
  const profileArg = requireOpt(raw, 'profile', '缺少 --profile（签名后的 profile.p7b）');
  const keystoreArg = requireOpt(raw, 'keystore', '缺少 --keystore（.p12/.jks）');
  const keystorePasswordRaw = requireOpt(raw, 'keystore-password', '缺少 --keystore-password（密码或 env:VAR）');
  const keyAlias = requireOpt(raw, 'key-alias', '缺少 --key-alias（密钥别名）');
  const keyPasswordRaw = requireOpt(raw, 'key-password', '缺少 --key-password（密码或 env:VAR）');
  const certArg = requireOpt(raw, 'cert', '缺少 --cert（应用证书 .cer）');
  const outArg = requireOpt(raw, 'out', '缺少 --out（签名产物路径）');

  const signAlg = optional(raw, 'sign-alg') ?? DEFAULT_SIGN_ALG;
  if (!SIGN_ALGS.has(signAlg)) {
    failUsage('--sign-alg 只能是 ' + Array.from(SIGN_ALGS).join('/') + '：' + signAlg);
  }
  const compatibleVersion = optional(raw, 'compatible-version') ?? DEFAULT_COMPATIBLE_VERSION;
  if (!/^[1-9][0-9]*$/.test(compatibleVersion)) {
    failUsage('--compatible-version 必须是正整数（API 版本）：' + compatibleVersion);
  }

  // ---- 设备步骤开关与依赖（先校验，避免签完才发现参数不全） ----
  const installRequested = raw.install === true;
  const launchRequested = raw.launch === true;
  const screenshotArg = optional(raw, 'screenshot');
  const bundle = optional(raw, 'bundle');
  const ability = optional(raw, 'ability');
  const deviceRequested = installRequested || launchRequested || screenshotArg !== null;
  if (launchRequested) {
    if (bundle === null) failUsage('--launch 需要 --bundle <id>');
    if (ability === null) failUsage('--launch 需要 --ability <AbilityName>（如 EntryAbility）');
  }
  if (ability !== null && !launchRequested) failUsage('--ability 需要同时给 --launch');
  if (bundle !== null && !installRequested && !launchRequested) failUsage('--bundle 需要同时给 --install 或 --launch');
  if (deviceRequested && optional(raw, 'hdc') === null) failUsage('缺少 --hdc（--install/--launch/--screenshot 需要 hdc）');

  // ---- 输入文件与路径检查 ----
  const hapAbs = resolve(cwd, hapArg);
  const profileAbs = resolve(cwd, profileArg);
  const keystoreAbs = resolve(cwd, keystoreArg);
  const certAbs = resolve(cwd, certArg);
  const outAbs = resolve(cwd, outArg);
  requireInputFile('hap', hapAbs, hapArg);
  requireInputFile('profile', profileAbs, profileArg);
  requireInputFile('keystore', keystoreAbs, keystoreArg);
  requireInputFile('cert', certAbs, certArg);
  if (isDirectory(outAbs)) failUsage('--out 不能是目录：' + outArg);
  const protectedInputs: Array<[string, string]> = [
    ['hap', hapAbs], ['profile', profileAbs], ['keystore', keystoreAbs], ['cert', certAbs],
  ];
  for (const [flag, abs] of protectedInputs) {
    if (abs === outAbs) failUsage('--out 不能与 --' + flag + ' 相同（会覆盖输入）：' + outArg);
  }

  const keystorePassword = resolvePassword('keystore-password', keystorePasswordRaw);
  const keyPassword = resolvePassword('key-password', keyPasswordRaw);
  const secrets = [keystorePassword, keyPassword];

  const tool = resolveSignTool(optional(raw, 'tool'), cwd);
  const javaArg = optional(raw, 'java');
  const java = resolveJava(javaArg, cwd);
  const javaLabel = javaArg ?? 'java';
  const hdc = deviceRequested ? resolveHdc(optional(raw, 'hdc'), cwd) : null;
  const hdcLabel = optional(raw, 'hdc') ?? 'hdc';
  const screenshotAbs = screenshotArg === null ? null : resolve(cwd, screenshotArg);
  if (screenshotAbs !== null && isDirectory(screenshotAbs)) failUsage('--screenshot 不能是目录：' + screenshotArg);

  const reportArg = optional(raw, 'report');
  const reportAbs = reportArg === null ? null : resolve(cwd, reportArg);
  if (reportAbs !== null && isDirectory(reportAbs)) failUsage('--report 不能是目录：' + reportArg);

  // 截图/报告等输出也不能覆盖输入或签名产物（否则会毁掉 HAP/证书/旧产物）
  const outputPaths: Array<{ flag: string; abs: string; given: string }> = [];
  if (screenshotAbs !== null && screenshotArg !== null) outputPaths.push({ flag: 'screenshot', abs: screenshotAbs, given: screenshotArg });
  if (reportAbs !== null && reportArg !== null) outputPaths.push({ flag: 'report', abs: reportAbs, given: reportArg });
  for (const output of outputPaths) {
    for (const [inputFlag, inputAbs] of protectedInputs) {
      if (output.abs === inputAbs) {
        failUsage('--' + output.flag + ' 不能与 --' + inputFlag + ' 相同（会覆盖输入）：' + output.given);
      }
    }
    if (output.abs === outAbs) failUsage('--' + output.flag + ' 不能与 --out 相同：' + output.given);
  }
  if (screenshotAbs !== null && reportAbs !== null && screenshotAbs === reportAbs) {
    failUsage('--screenshot 与 --report 不能是同一个文件：' + screenshotArg);
  }

  const warnings: string[] = [];

  // ---- 签名：先删旧产物，保证「产物存在且非空」是本次签名的新鲜证据 ----
  if (isFile(outAbs)) {
    try {
      unlinkSync(outAbs);
      warnings.push('已覆盖已存在的签名产物：' + outArg);
    } catch {
      failUsage('无法删除已存在的 --out（检查权限）：' + outArg);
    }
  }
  try {
    mkdirSync(dirname(outAbs), { recursive: true });
  } catch {
    failUsage('无法创建 --out 所在目录（检查路径与权限）：' + outArg);
  }

  const signArgv = buildSignArgv(tool.abs, {
    keyAlias,
    keyPassword,
    certAbs,
    profileAbs,
    hapAbs,
    outAbs,
    keystoreAbs,
    keystorePassword,
    signAlg,
    compatibleVersion,
  });
  const signRes = runProcess(javaLabel, java, signArgv, SIGN_TIMEOUT_MS);
  const signText = redact(signRes.stdout + signRes.stderr, secrets);

  let signedOk = signRes.spawnError === null && !signRes.timedOut && signRes.exitCode === 0;
  let signMessage = '';
  let signHint: string | null = null;
  if (signRes.spawnError !== null) {
    if (signRes.spawnError.startsWith('找不到可执行文件')) {
      failUsage('找不到 java 可执行文件：' + javaLabel, '用 --java 指定 JDK 的 java（hap-sign-tool 需要 Java 17+）');
    }
    signedOk = false;
    signMessage = '无法运行 hap-sign-tool：' + signRes.spawnError;
    signHint = '检查 --java 是否可执行、--tool 指向的 jar 是否完整';
  } else if (signRes.timedOut) {
    signedOk = false;
    signMessage = 'hap-sign-tool 超时（' + SIGN_TIMEOUT_MS + 'ms）';
    signHint = '签名长时间无输出：检查 JDK 与 jar 是否可用、HAP 是否被占用';
  } else if (signRes.exitCode !== 0) {
    signedOk = false;
    const detail = summarizeSignFailure(signRes, signText);
    signMessage = detail.message;
    signHint = detail.hint;
  }

  let signedBytes: number | null = null;
  let sha256: string | null = null;
  if (signedOk) {
    try {
      const bytes = readFileSync(outAbs);
      signedBytes = bytes.byteLength;
      sha256 = createHash('sha256').update(bytes).digest('hex');
    } catch {
      signedBytes = null;
      sha256 = null;
    }
    if (signedBytes === null || signedBytes === 0) {
      signedOk = false;
      signedBytes = null;
      sha256 = null;
      signMessage = 'hap-sign-tool 返回成功（exit 0）但没有生成有效的 --out：' + outArg;
      signHint = '确认 --out 所在目录可写；签名失败时不会写产物（本工具已删除旧产物）';
    }
  }
  if (!signedOk && isFile(outAbs)) {
    try {
      unlinkSync(outAbs);
      warnings.push('已删除失败的签名产物：' + outArg);
    } catch {
      warnings.push('无法删除失败的签名产物（检查权限）：' + outArg);
    }
  }

  let firstError: SignError | null = signedOk ? null : { stage: 'sign', message: signMessage, hint: signHint };

  // ---- 设备步骤：签名失败则全部跳过；安装失败则不启动（但截图仍可用于留证） ----
  let install: InstallReport = {
    ok: null, errorCode: null, message: '未请求安装（--install）', hint: null,
  };
  let launch: LaunchReport = {
    ok: null, bundle: null, ability: null, errorCode: null, message: '未请求启动（--launch）', hint: null,
  };
  let screenshot: ScreenshotReport = {
    ok: null, path: null, bytes: null, message: '未请求截图（--screenshot）', hint: null,
  };

  if (!signedOk) {
    install.message = '签名失败，跳过安装';
    launch.message = '签名失败，跳过启动';
    screenshot.message = '签名失败，跳过截图';
  } else {
    if (installRequested && hdc !== null) {
      install = installHap(hdc, hdcLabel, outAbs, bundle);
      if (install.ok !== true) {
        if (firstError === null) firstError = { stage: 'install', message: install.message, hint: install.hint };
        if (launchRequested) {
          warnings.push('安装失败（' + (install.errorCode === null ? '无错误码' : 'code ' + install.errorCode) + '），跳过启动');
        }
      }
    }
    if (launchRequested && hdc !== null) {
      if (installRequested && install.ok !== true) {
        launch = { ok: null, bundle, ability, errorCode: null, message: '安装失败，跳过启动', hint: null };
      } else {
        launch = launchAbility(hdc, hdcLabel, String(bundle), String(ability));
        if (launch.ok !== true && firstError === null) {
          firstError = { stage: 'launch', message: launch.message, hint: launch.hint };
        }
      }
    }
    if (screenshotArg !== null && screenshotAbs !== null && hdc !== null) {
      screenshot = takeScreenshot(hdc, hdcLabel, screenshotAbs, screenshotArg);
      if (screenshot.ok !== true && firstError === null) {
        firstError = { stage: 'screenshot', message: screenshot.message, hint: screenshot.hint };
      }
    }
  }

  const ok = signedOk
    && (!installRequested || install.ok === true)
    && (!launchRequested || launch.ok === true)
    && (screenshotArg === null || screenshot.ok === true);

  const report: SignHapReport = {
    ok,
    hap: hapArg,
    signedHap: signedOk ? outArg : null,
    signedBytes: signedOk ? signedBytes : null,
    sha256: signedOk ? sha256 : null,
    tool: tool.label,
    profilePresent: isFile(profileAbs),
    keystorePresent: isFile(keystoreAbs),
    install,
    launch,
    screenshot,
    error: firstError,
    warnings,
  };

  if (reportArg !== null && reportAbs !== null) {
    try {
      mkdirSync(dirname(reportAbs), { recursive: true });
      writeFileSync(reportAbs, JSON.stringify(report, null, 2) + '\n', 'utf8');
    } catch (error) {
      failUsage('无法写入 --report ' + reportArg + '：' + errorMessage(error));
    }
  }
  if (raw.json === true) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(humanLines(report).join('\n'));
  }
  process.exitCode = ok ? EXIT_OK : EXIT_FAIL;
}

main();
