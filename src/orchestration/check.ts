#!/usr/bin/env node
/**
 * apk2hap check：一条命令做「正常 build + 整个 src 可达性探针」，输出未编译清单。
 *
 * 背景：hvigor 可能 BUILD SUCCESSFUL / UP-TO-DATE，但新增 .ets 未被入口 import，编译被静默跳过。
 * 本工具不复制 build/probe 逻辑：
 *   1) spawn cli/build-hap.ts 正常构建（记录 PASS/FAIL/duration，读取日志判断 UP-TO-DATE）；
 *   2) spawn cli/reachability-probe.ts 强制全图编译（--json/--report），以 probe 为「是否真编译」的真相；
 *   3) 自己解析 --entry 的静态 import 图，列出 sourceFiles / entryReachable / unreachable。
 *
 * 用法：
 *   apk2hap check --project <harmony-project> --sdk <path> --hvigor <path>
 *        [--src entry/src/main/ets] [--entry pages/Index.ets]
 *        [--json] [--report <path.json>] [--timeout <ms>]
 *
 * 退出码：0 = PASS；1 = FAIL（build/probe 失败或超时）；2 = 用法/前置缺失。
 * 不改工程源码：正常 build 会由 hvigor 写自己的 build 产物（既有行为）；check 自身日志/探针报告写到系统临时目录，
 * --report 禁止位于 --project 内。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRoot } from '../repo-root.ts';

const repoRoot = codeRoot();
const cliDir = join(repoRoot, 'cli');
const BUILD_SCRIPT = join(cliDir, 'build-hap.ts');
const PROBE_SCRIPT = join(cliDir, 'reachability-probe.ts');
const DEFAULT_SRC = 'entry/src/main/ets';
const DEFAULT_ENTRY = 'pages/Index.ets';

const USAGE = [
  '用法：',
  '  apk2hap check --project <harmony-project> --sdk <path> --hvigor <path>',
  '       [--src entry/src/main/ets] [--entry pages/Index.ets]',
  '       [--json] [--report <path.json>] [--timeout <ms>]',
  '  源码树：node cli/check.ts …（参数同上）',
  '',
  '一条命令：正常 build-hap + reachability-probe（强制全图），输出 sourceFiles / entryReachable / unreachable。',
  '',
  '参数：',
  '  --project <dir>   鸿蒙工程目录（必填，必须存在）',
  '  --sdk <path>      OpenHarmony SDK（必须 <sdk>/26.0.0/ets；也可用 OHOS_BASE_SDK_HOME）',
  '  --hvigor <path>   hvigor node_modules 目录（必须 @ohos/hvigor/bin/hvigor.js；也可用 HVIGOR_HOME）',
  '  --src <rel>       .ets 根（默认 entry/src/main/ets，相对 --project）',
  '  --entry <rel>     入口页（默认 pages/Index.ets，相对 --src）',
  '  --timeout <ms>    单次子进程超时，0 = 不超时（默认 0）',
  '  --json            stdout 输出结构化 JSON',
  '  --report <path>   把同一份 JSON 写到文件（不得位于 --project 内）',
  '  --help, -h        显示本帮助',
  '',
  '判定：',
  '  normal build PASS + probe PASS → PASS（若 normal build 为 UP-TO-DATE，加警告「normal build 未实际编译，以 probe 为准」）',
  '  normal build PASS + probe FAIL → FAIL（假绿：以 probe 为准）',
  '  normal build FAIL + probe PASS → FAIL（正常构建门禁失败）',
  '  probe FAIL 时输出 arktsErrors / warnArktsErrors / errors 清单。',
  '',
  '退出码：0 = PASS；1 = FAIL（构建/探针失败或超时）；2 = 用法/前置缺失',
].join('\n');

const VALUE_OPTS = new Set(['project', 'sdk', 'hvigor', 'src', 'entry', 'report', 'timeout']);
const BOOL_OPTS = new Set(['json', 'help']);
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

interface RawCli {
  [key: string]: string | boolean;
}

interface ChildRun {
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  spawnError: string | null;
  stdout: string;
  stderr: string;
  signal: string | null;
}

interface ProbeError {
  level: string;
  rule: string;
  message: string;
  file: string;
  line: number;
  col: number;
}

interface ProbeData {
  pass: boolean | null;
  probeModules: number | null;
  arktsErrors: number | null;
  warnArktsErrors: number | null;
  errors: ProbeError[];
  hvigorExitCode: number | null;
}

interface UpToDateInfo {
  upToDate: boolean;
  evidence: string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failUsage(message: string): never {
  console.error('check: ' + message);
  console.error('用法见：apk2hap check --help');
  process.exit(2);
}

function parseArgs(argv: string[]): RawCli {
  const raw: RawCli = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') { raw.help = true; continue; }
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
    if (BOOL_OPTS.has(key)) { raw[key] = true; continue; }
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

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function isWithin(child: string, parent: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(prefix);
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

function relProject(project: string, abs: string): string {
  const rel = toPosix(relative(project, abs));
  return rel === '' ? '.' : rel;
}

function walkEts(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkEts(full, out);
    else if (entry.name.endsWith('.ets')) out.push(full);
  }
  return out;
}

function extractSpecifiers(text: string): string[] {
  const specs: string[] = [];
  const patterns = [
    /\bimport\s+(?:[^'";]*?\bfrom\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:[^'";]*?\bfrom\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) specs.push(match[1]);
  }
  return specs;
}

function resolveSpecifier(spec: string, fromRel: string, sourceSet: Set<string>): string | null {
  const clean = spec.split('#')[0].split('?')[0];
  if (!clean.startsWith('.')) return null;
  const base = normalize(join(dirname(fromRel), clean));
  if (base.startsWith('..')) return null;
  const basePosix = toPosix(base);
  const hasExt = extname(basePosix) !== '';
  const candidates = hasExt
    ? [basePosix]
    : [basePosix + '.ets', basePosix + '.ts', basePosix + '/index.ets', basePosix + '/index.ts', basePosix];
  for (const candidate of candidates) {
    if (sourceSet.has(candidate)) return candidate;
  }
  return null;
}

function buildReachability(sourceAbsList: string[], project: string, srcAbs: string, entryRel: string): {
  sourceFiles: string[];
  entryReachable: string[];
  unreachable: string[];
} {
  const sourceFiles = sourceAbsList.map((abs) => relProject(project, abs)).sort();
  const sourceSet = new Set(sourceFiles);
  const srcPrefix = toPosix(relative(project, srcAbs));
  const srcSet = new Set(sourceFiles.filter((rel) => rel === srcPrefix || rel.startsWith(srcPrefix + '/')));
  const entryProjectRel = toPosix(join(srcPrefix, entryRel));
  if (!sourceSet.has(entryProjectRel)) {
    failUsage('--entry 不在 --src 的 .ets 文件中：' + entryProjectRel);
  }
  const visited = new Set<string>();
  const queue = [entryProjectRel];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    if (visited.has(current)) continue;
    visited.add(current);
    const currentAbs = join(project, current);
    let text = '';
    try { text = readFileSync(currentAbs, 'utf8'); } catch { continue; }
    for (const spec of extractSpecifiers(text)) {
      const target = resolveSpecifier(spec, current, srcSet);
      if (target !== null && !visited.has(target)) queue.push(target);
    }
  }
  const entryReachable = [...visited].sort();
  const unreachable = sourceFiles.filter((file) => !visited.has(file));
  return { sourceFiles, entryReachable, unreachable };
}

function runCli(script: string, args: string[], cwd: string, timeoutMs: number): ChildRun {
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs > 0 ? timeoutMs : undefined,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const durationMs = Date.now() - startedAt;
  const error = res.error as { code?: string; message?: string } | undefined;
  const timedOut = error !== undefined && error.code === 'ETIMEDOUT';
  return {
    exitCode: res.status,
    durationMs,
    timedOut,
    spawnError: error !== undefined && !timedOut ? (error.message ?? String(res.error)) : null,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    signal: res.signal ?? null,
  };
}

function readText(path: string): string {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function detectUpToDate(buildStdout: string, buildStderr: string, buildLog: string): UpToDateInfo {
  const combined = (buildStdout + '\n' + buildStderr + '\n' + buildLog).replace(ANSI, '');
  const evidence: string[] = [];
  const compileUpToDate = /CompileArkTS=UP-TO-DATE|UP-TO-DATE\s+:[^\n]*@CompileArkTS|@CompileArkTS[^\n]*UP-TO-DATE/.test(combined);
  if (compileUpToDate) evidence.push('CompileArkTS=UP-TO-DATE');
  const totals = /(\d+) tasks in total: (\d+) executed, (\d+) up-to-date/.exec(combined);
  let executedZero = false;
  if (totals !== null) {
    const executed = Number(totals[2]);
    const upToDate = Number(totals[3]);
    if (executed === 0 && upToDate > 0) {
      executedZero = true;
      evidence.push('0 executed / ' + upToDate + ' up-to-date');
    }
  }
  const anyUpToDate = /\bUP-TO-DATE\b/.test(combined);
  return {
    upToDate: compileUpToDate || executedZero || (anyUpToDate && totals !== null && Number(totals[2]) === 0),
    evidence,
  };
}

function normalizeProbeFile(file: string): string {
  if (file === '?' || file === '<project>') return file;
  const marker = '/entry/';
  const idx = file.lastIndexOf(marker);
  if (idx >= 0) return file.slice(idx + 1);
  return file;
}

function normalizeProbe(raw: Record<string, unknown> | null): ProbeData {
  if (raw === null) {
    return { pass: null, probeModules: null, arktsErrors: null, warnArktsErrors: null, errors: [], hvigorExitCode: null };
  }
  const errors = (Array.isArray(raw.errors) ? raw.errors as ProbeError[] : []).map((error) => ({
    ...error,
    file: normalizeProbeFile(error.file),
  }));
  return {
    pass: typeof raw.pass === 'boolean' ? raw.pass : null,
    probeModules: typeof raw.probeModules === 'number' ? raw.probeModules : null,
    arktsErrors: typeof raw.arktsErrors === 'number' ? raw.arktsErrors : null,
    warnArktsErrors: typeof raw.warnArktsErrors === 'number' ? raw.warnArktsErrors : null,
    errors,
    hvigorExitCode: typeof raw.hvigorExitCode === 'number' ? raw.hvigorExitCode : null,
  };
}

const raw = parseArgs(process.argv.slice(2));
if (raw.help === true) {
  console.log(USAGE);
  process.exit(0);
}
const cwd = process.cwd();
const projectArg = optional(raw, 'project');
if (projectArg === null) failUsage('缺少 --project（鸿蒙工程目录）');
const project = resolve(cwd, projectArg);
if (!isDirectory(project)) failUsage('--project 目录不存在：' + projectArg);

const sdkArg = optional(raw, 'sdk') ?? (process.env.OHOS_BASE_SDK_HOME ?? '');
if (sdkArg === '') failUsage('缺少 --sdk（或 OHOS_BASE_SDK_HOME）');
const sdk = resolve(cwd, sdkArg);
if (!isDirectory(join(sdk, '26.0.0', 'ets'))) failUsage('缺少 OpenHarmony SDK（期望 <sdk>/26.0.0/ets）：' + sdkArg);

const hvigorArg = optional(raw, 'hvigor') ?? (process.env.HVIGOR_HOME ?? '');
if (hvigorArg === '') failUsage('缺少 --hvigor（或 HVIGOR_HOME）');
const hvigor = resolve(cwd, hvigorArg);
if (!isFile(join(hvigor, '@ohos/hvigor/bin/hvigor.js'))) failUsage('缺少 hvigor 入口：' + join(hvigor, '@ohos/hvigor/bin/hvigor.js'));

const srcRel = optional(raw, 'src') ?? DEFAULT_SRC;
const srcAbs = resolve(project, srcRel);
if (!isWithin(srcAbs, project)) failUsage('--src 必须位于 --project 内：' + srcRel);
if (!isDirectory(srcAbs)) failUsage('--src 目录不存在：' + srcRel);

const entryRel = optional(raw, 'entry') ?? DEFAULT_ENTRY;
const entryAbs = resolve(srcAbs, entryRel);
if (!isWithin(entryAbs, srcAbs)) failUsage('--entry 必须位于 --src 内：' + entryRel);
if (!isFile(entryAbs)) failUsage('找不到入口页：' + toPosix(join(srcRel, entryRel)) + '（可用 --src/--entry 覆盖）');

const timeoutRaw = optional(raw, 'timeout');
let timeoutMs = 0;
if (timeoutRaw !== null) {
  const parsed = Number(timeoutRaw);
  if (!Number.isInteger(parsed) || parsed < 0) failUsage('--timeout 必须是非负整数（毫秒）：' + timeoutRaw);
  timeoutMs = parsed;
}

const reportArg = optional(raw, 'report');
const reportPath = reportArg === null ? null : resolve(cwd, reportArg);
if (reportPath !== null && isWithin(reportPath, project)) {
  failUsage('--report 不能位于 --project 内（check 不改工程）：--report=' + reportArg + '，--project=' + projectArg);
}
if (!isFile(BUILD_SCRIPT) || !isFile(PROBE_SCRIPT)) {
  failUsage('缺少子工具脚本（build-hap.ts / reachability-probe.ts）：' + cliDir);
}

const workDir = join(tmpdir(), 'arkts-check-' + process.pid);
rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
const buildLogPath = join(workDir, 'build-hap.log');
const probeReportPath = join(workDir, 'probe.json');

const sourceAbsList = walkEts(srcAbs).sort();
const reach = buildReachability(sourceAbsList, project, srcAbs, entryRel);

// 1) 正常 build
const buildRun = runCli(BUILD_SCRIPT, [
  '--project', project,
  '--sdk', sdk,
  '--hvigor', hvigor,
  '--log', buildLogPath,
], cwd, timeoutMs);
const buildLog = readText(buildLogPath);
const upToDateInfo = detectUpToDate(buildRun.stdout, buildRun.stderr, buildLog);
const buildPass = buildRun.exitCode === 0 && !buildRun.timedOut && buildRun.spawnError === null;

// 2) 探针（强制全图）：即使 build 失败也跑，以 probe 作为「是否真编译」的真相
const probeRun = runCli(PROBE_SCRIPT, [
  '--project', project,
  '--src', toPosix(srcRel),
  '--entry', toPosix(entryRel),
  '--sdk', sdk,
  '--hvigor', hvigor,
  '--json',
  '--report', probeReportPath,
], cwd, timeoutMs);
const probeRaw = parseJsonObject(readText(probeReportPath)) ?? parseJsonObject(probeRun.stdout);
const probe = normalizeProbe(probeRaw);
const probePass = probe.pass === true && probeRun.exitCode === 0 && !probeRun.timedOut && probeRun.spawnError === null;

const warnings: string[] = [];
if (buildPass && upToDateInfo.upToDate) {
  warnings.push('normal build 未实际编译（UP-TO-DATE），以 probe 为准');
}
if (reach.unreachable.length > 0) {
  warnings.push('有 ' + reach.unreachable.length + ' 个 .ets 未被入口 import，可能被 normal build 静默跳过');
}

const ok = buildPass && probePass;
let exitCode = ok ? 0 : 1;
if (buildRun.exitCode === 2 || probeRun.exitCode === 2) exitCode = 2;

const buildStatus = buildPass ? 'PASS' : 'FAIL';
const probeStatus = probePass ? 'PASS' : 'FAIL';
const messageParts: string[] = [];
if (!buildPass) messageParts.push('normal build ' + buildStatus + (buildRun.timedOut ? '（超时）' : ''));
messageParts.push('probe ' + probeStatus + (probeRun.timedOut ? '（超时）' : ''));
if (!ok) messageParts.push('整体 FAIL');
else messageParts.push('整体 PASS');

const payload = {
  tool: 'check',
  ok,
  exitCode,
  message: messageParts.join('；'),
  project: projectArg,
  src: toPosix(srcRel),
  entry: toPosix(join(srcRel, entryRel)),
  normalBuild: {
    status: buildStatus,
    exitCode: buildRun.exitCode,
    durationMs: buildRun.durationMs,
    timedOut: buildRun.timedOut,
    spawnError: buildRun.spawnError,
    upToDate: upToDateInfo.upToDate,
    upToDateEvidence: upToDateInfo.evidence,
    logPath: buildLogPath,
    output: (buildRun.stdout + '\n' + buildRun.stderr).trim().slice(0, 4000),
  },
  probe: {
    status: probeStatus,
    exitCode: probeRun.exitCode,
    durationMs: probeRun.durationMs,
    timedOut: probeRun.timedOut,
    spawnError: probeRun.spawnError,
    probeModules: probe.probeModules,
    arktsErrors: probe.arktsErrors,
    warnArktsErrors: probe.warnArktsErrors,
    errors: probe.errors,
    reportPath: probeReportPath,
  },
  sourceFiles: reach.sourceFiles,
  entryReachable: reach.entryReachable,
  unreachable: reach.unreachable,
  warnings,
};

const jsonText = JSON.stringify(payload, null, 2) + '\n';
if (reportPath !== null) {
  try {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, jsonText, 'utf8');
  } catch (error) {
    failUsage('无法写 --report ' + reportArg + '：' + errorMessage(error));
  }
}

if (raw.json === true) {
  process.stdout.write(jsonText);
} else {
  const lines: string[] = [];
  lines.push('check  project=' + projectArg + '  src=' + toPosix(srcRel) + '  entry=' + toPosix(join(srcRel, entryRel)));
  lines.push('normal build  ' + buildStatus + '  ' + (buildRun.durationMs / 1000).toFixed(2) + 's' +
    (upToDateInfo.upToDate ? '  UP-TO-DATE（假绿风险）' : '') +
    (buildRun.timedOut ? '  超时' : ''));
  lines.push('probe         ' + probeStatus + '  ' + (probeRun.durationMs / 1000).toFixed(2) + 's' +
    '  modules=' + String(probe.probeModules === null ? '?' : probe.probeModules) +
    '  arktsErrors=' + String(probe.arktsErrors === null ? '?' : probe.arktsErrors) +
    '  warn=' + String(probe.warnArktsErrors === null ? '?' : probe.warnArktsErrors));
  lines.push('source        files=' + reach.sourceFiles.length +
    '  entryReachable=' + reach.entryReachable.length + '  unreachable=' + reach.unreachable.length);
  if (reach.unreachable.length > 0) {
    lines.push('未编译/未 import 清单:');
    for (const file of reach.unreachable.slice(0, 30)) lines.push('  ' + file);
    if (reach.unreachable.length > 30) lines.push('  … 另有 ' + (reach.unreachable.length - 30) + ' 个（见 --json/--report）');
  }
  if (probe.errors.length > 0) {
    lines.push('probe 错误清单:');
    for (const error of probe.errors.slice(0, 10)) {
      lines.push('  [' + error.level + '] ' + error.message +
        (error.file === '?' ? '' : '  @ ' + error.file + ':' + error.line + ':' + error.col));
    }
    if (probe.errors.length > 10) lines.push('  … 另有 ' + (probe.errors.length - 10) + ' 条（见 --json/--report）');
  }
  for (const warning of warnings) lines.push('WARN          ' + warning);
  lines.push('结果: ' + (ok ? 'PASS' : 'FAIL') + (upToDateInfo.upToDate && buildPass ? '（normal build 未实际编译，以 probe 为准）' : ''));
  lines.push('报告: ' + (reportPath === null ? '（未指定 --report；--json 可输出完整 JSON）' : reportPath));
  console.log(lines.join('\n'));
}

process.exitCode = exitCode;
