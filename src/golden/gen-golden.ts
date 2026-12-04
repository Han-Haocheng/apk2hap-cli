#!/usr/bin/env node
/**
 * Golden 生成 + 稳定性门禁：把「编译/环境检查 → 跑 harness 两次 → 逐字节比对」
 * 机械化成一条命令；场景设计仍归 agent（本工具不设计、不补场景）。
 *
 * 支持两种语言：
 *   --lang jvm    kotlinc 编译闭包 → kotlin 跑两次 → 逐字节比较 → 写 golden.json
 *   --lang js-ts  node --version 环境检查 → node 跑 harness 两次 → 逐字节比较 → 写 golden.json
 *
 * 用法：
 *   apk2hap gen-golden --lang jvm --src <dir> --main <Main.kt> [--package <pkg>]
 *        [--out <dir>] [--json] [--report <path.json>]
 *   apk2hap gen-golden --lang js-ts --main <harness.mjs|.js>
 *        [--out <dir>] [--json] [--report <path.json>] [--logs <dir>]
 *
 * 退出码：0 = 成功且两次一致；1 = 编译/运行失败；2 = 用法错误；
 *         3 = 输出不稳定（两次 stdout 不等）；4 = 缺 harness（已复制骨架，未生成 golden）。
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRoot } from '../repo-root.ts';
import { EXIT_FAIL, EXIT_HARNESS, EXIT_OK, EXIT_UNSTABLE, EXIT_USAGE } from '../exit-codes.ts';

type Stage = 'validate' | 'harness' | 'compile' | 'run' | 'stability' | 'golden';

const SUPPORTED_LANGS = ['jvm', 'js-ts'];
const DEFAULT_OUT = join('out', 'gen-golden');
/** node-harness 模板缺失时的内嵌骨架（写 scope 不含 templates/，因此内置兜底） */
const NODE_HARNESS_SKELETON = [
  '// apk2hap node golden harness 骨架（src/golden/gen-golden.ts --lang js-ts 复制）',
  '// 补场景：固定输入 → console.log 稳定 JSON（禁止时间戳/随机数/绝对路径）；stdout 即 golden.json。',
  '// import { target } from "../path/to/module.ts";',
  '',
  'const scenarios = [',
  "  { name: 's1', input: {} },",
  '];',
  '',
  'const out = scenarios.map((scenario) => ({',
  '  scenario: scenario.name,',
  '  // result: target(scenario.input),',
  '  result: null,',
  '}));',
  '',
  'console.log(JSON.stringify(out));',
  '',
].join('\n');

const USAGE = [
  '用法：',
  '  JVM：   apk2hap gen-golden --lang jvm --src <dir> --main <Main.kt|Main.java> [--package <pkg>]',
  '          [--manual-extractions <json>] [--java <javac>] [--java-args <args>]',
  '          [--out <dir>] [--json] [--report <path.json>]',
  '          （--main 必须位于 --src 目录内；否则主类会落在编译目录之外，运行时报“找不到主类”）',
  '  JS/TS： apk2hap gen-golden --lang js-ts --main <harness.mjs|.js>',
  '          [--out <dir>] [--json] [--report <path.json>] [--logs <dir>]',
  '          （.mjs 是 ESM；.js 按最近 package.json 的 type 判定，CommonJS/ESM 均可）',
  '  源码树：node cli/gen-golden.ts …（参数同上）',
  '',
  '两种语言做同样的四件事：',
  '  jvm   ：校验参数/读 package；纯 Kotlin → kotlinc；纯 Java → javac；混合 → 两遍尝试',
  '          （javac→kotlinc / kotlinc→javac，按编译错误重试）→ 跑两次逐字节比较 → 一致才写 golden.json',
  '  js-ts ：校验参数 → node --version 环境检查 → node 跑 harness 两次逐字节比较',
  '          → 一致才写 golden.json（js-ts 不需要 --src；harness 自包含）',
  '',
  '缺 harness（没传 --main 或文件不存在）：',
  '  jvm   ：从 templates/kotlin-harness/Main.example.kt 复制骨架到 <out>/Main.kt',
  '  js-ts ：从 templates/node-harness 复制骨架（缺失时写入内嵌骨架）到 <out>/harness.mjs',
  '  两者都提示 TODO 并 exit 4（不生成 golden；场景设计仍归 agent）',
  '',
  '输出：人类摘要 ≤10 行；--json 输出结构化报告；--report 把同一份 JSON 写到文件。',
  '     WARN（时间戳/随机数/绝对路径特征）只提示，不影响退出码。',
  'golden 契约：顶层 JSON 数组。jvm 规范 [{scenario, pages:[{text}]}]；js-ts 规范 [{scenario, results:[{case,value}]}]',
  '     （消费侧对应 verify-fidelity --items pages/results）。js-ts 兼容 pages[] 但会打一行 stderr 警告，建议迁移。',
  '     与 transcribe-pack --golden / verify-fidelity 一致；stdout 不是该形状时 exit 1、不写 golden.json；',
  '     jvm 确属纯文本必须显式 --allow-text（产出 golden.txt，报告 goldenFormat=text）；js-ts 不支持 --allow-text。',
  '边界：--out / --logs 必须位于源根之外；越界（含 --out == 源根）→ 用法错误 exit 2，不写任何文件。',
  '      jvm 的源根是 --src；js-ts 的源根是 --main 所在目录。',
  '',
  '退出码：0 = 成功且两次一致；1 = 编译/运行失败 或 golden 契约不符；2 = 用法错误；3 = 输出不稳定；4 = 缺 harness',
  '',
  '可选扩展：',
  '  --manual-extractions <json>  jvm：把闭包 boundary 符号映射到 stub 文件/替换片段；',
  '                    gen-golden 先复制 <src> 到 <out>/.src-manual，应用后编译；',
  '                    未解析引用 fail-closed（不写 golden，列出 file:line:col + symbol）',
  '  --java <cmd>      javac 命令（默认 javac；纯 Java / 混合时使用）',
  '  --java-args <s>   额外 javac 参数（空格分隔，例如 "-encoding UTF-8"）',
  '  --logs <dir>      日志目录（默认 <cwd>/out/logs）',
  '  --timeout <ms>    单次子进程超时，0 = 显式关闭（不推荐：工具链挂死会一直等）；',
  '                    不给时按阶段默认：探活 15s / 运行 60s / 编译 120s',
  '  --allow-text      jvm：harness 只输出纯文本时显式放行，产出 <out>/golden.txt（默认要求 JSON 契约）',
  '  --help, -h        显示本帮助',
  '',
  '示例：',
  '  apk2hap gen-golden --lang jvm --src /path/to/closure/src --main /path/to/closure/src/Main.kt \\',
  '       --out out/gen-golden --json --report out/gen-golden/report.json',
  '  apk2hap gen-golden --lang js-ts --main out/harness/web.mjs --out out/gen-golden/web --json',
].join('\n');

interface RawCli {
  [key: string]: string | boolean;
}

interface ChildResult {
  exitCode: number | null;
  stdout: Buffer;
  stderr: Buffer;
  durationMs: number;
  command: string;
  spawnError: string | null;
  /** 是否因到达 timeoutMs 被 SIGKILL 终止（issue #72：挂死要有诊断，不许静默）。 */
  timedOut: boolean;
}

/**
 * 阶段默认超时（issue #72）。spawnSync 是同步阻塞：同步阻塞期间事件循环被钉死，
 * node --test 的 --test-timeout 根本不会触发，不给上限时工具链一挂死就是无限空转，
 * 只能等 CI job 级超时。三个档次按实测/保守估计给：
 * - 探活（node --version）：实测 <100ms，15s 是冷启动/负载余量；
 * - 运行（harness 跑两遍）：正常 <2s，60s 足以识别死循环、等 stdin 的常驻进程；
 * - 编译（javac/kotlinc）：小 fixture 秒级，大工程分钟级，120s 保守（issue #72 建议值）。
 * 都可用环境变量压低（测试注入）；--timeout 显式给值（含 0 = 关闭）时以用户为准。
 */
const DEFAULT_PROBE_TIMEOUT_MS = msFromEnv('APK2HAP_GEN_GOLDEN_PROBE_TIMEOUT_MS', 15_000);
const DEFAULT_RUN_TIMEOUT_MS = msFromEnv('APK2HAP_GEN_GOLDEN_RUN_TIMEOUT_MS', 60_000);
const DEFAULT_COMPILE_TIMEOUT_MS = msFromEnv('APK2HAP_GEN_GOLDEN_COMPILE_TIMEOUT_MS', 120_000);

function msFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** --timeout 显式给出（含 0 = 关闭）时用用户值；未给（-1）时用该阶段默认。 */
function stageTimeout(userTimeoutMs: number, fallbackMs: number): number {
  return userTimeoutMs >= 0 ? userTimeoutMs : fallbackMs;
}

interface WarningRecord {
  code: string;
  message: string;
  count: number;
}

const VALUE_OPTS = new Set(['lang', 'src', 'main', 'package', 'manual-extractions', 'java', 'java-args', 'out', 'report', 'logs', 'timeout']);
const BOOL_OPTS = new Set(['json', 'help', 'allow-text']);

// ---------------------------------------------------------------------------
// 参数解析：任何用法错误 → exit 2
// ---------------------------------------------------------------------------

function failUsage(message: string): never {
  console.error('gen-golden: ' + message);
  console.error('用法见：apk2hap gen-golden --help');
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
    if (next === undefined || next === '' || next.startsWith('--')) {
      failUsage('参数 --' + key + ' 缺少取值');
    }
    raw[key] = next;
    i++;
  }
  return raw;
}

function optional(raw: RawCli, key: string): string | null {
  const value = raw[key];
  return typeof value === 'string' ? value : null;
}

function parseTimeout(raw: RawCli): number {
  // -1 = 用户没给 --timeout（走各阶段默认上限）；>= 0 是用户显式值，0 表示显式关闭。
  let timeoutMs = -1;
  const timeoutRaw = optional(raw, 'timeout');
  if (timeoutRaw !== null) {
    const parsed = Number(timeoutRaw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      failUsage('--timeout 必须是非负整数（毫秒）：' + timeoutRaw);
    }
    timeoutMs = parsed;
  }
  return timeoutMs;
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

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

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function oneLine(text: string, max = 200): string {
  const clean = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function relPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  if (rel === '' || rel.startsWith('..') || rel.startsWith('/')) return path;
  return rel;
}

function formatSeconds(durationMs: number): string {
  return (durationMs / 1000).toFixed(2) + 's';
}

/** child 是否等于 parent 或位于 parent 之内（两边都应是 resolve 后的绝对路径） */
function isWithin(child: string, parent: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(prefix);
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** 字符类里不要出现「$ 紧跟 {」的写法，避免被模板字符串当插值 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?()[\]{}|^$-]/g, '\\$&');
}

function walkFilesByExt(dir: string, extension: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFilesByExt(full, extension, out);
    else if (entry.name.endsWith(extension)) out.push(full);
  }
  return out;
}

function countKtFiles(dir: string): number {
  try {
    return walkFilesByExt(dir, '.kt').length;
  } catch {
    return 0;
  }
}

function countJavaFiles(dir: string): number {
  try {
    return walkFilesByExt(dir, '.java').length;
  } catch {
    return 0;
  }
}

/** --java-args 简单拆分：支持双引号/单引号，其余按空白；不做 shell 展开 */
function splitJavaArgs(value: string): string[] {
  const parts: string[] = [];
  const matcher = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of value.matchAll(matcher)) {
    const part = match[1] ?? match[2] ?? match[3];
    if (part !== undefined && part !== '') parts.push(part);
  }
  return parts;
}

/** 查找 kotlin-stdlib.jar：javac 混合编译 Java 引用 Kotlin 类型时可能需要 */
function resolveKotlinStdlib(): string | null {
  const candidates: string[] = [];
  const home = process.env.KOTLIN_HOME;
  if (home !== undefined && home !== '') candidates.push(join(home, 'lib', 'kotlin-stdlib.jar'));
  try {
    const real = realpathSync('/usr/bin/kotlinc');
    candidates.push(join(dirname(dirname(real)), 'lib', 'kotlin-stdlib.jar'));
  } catch {
    // 忽略
  }
  candidates.push('/usr/share/kotlin/lib/kotlin-stdlib.jar');
  candidates.push('/usr/lib/kotlin/lib/kotlin-stdlib.jar');
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}


// ---------------------------------------------------------------------------
// manualExtractions：boundary 符号 → stub / 替换片段（只做机械应用，不猜语义）
// ---------------------------------------------------------------------------

interface LoadedManualExtractions {
  pathAbs: string;
  dirAbs: string;
  input: ManualExtractionsInput;
}

function loadManualExtractions(raw: RawCli, cwd: string): LoadedManualExtractions | null {
  const arg = optional(raw, 'manual-extractions');
  if (arg === null) return null;
  const pathAbs = resolve(cwd, arg);
  if (!isFile(pathAbs)) failUsage('--manual-extractions 文件不存在：' + arg);
  let text = '';
  try {
    text = readFileSync(pathAbs, 'utf8');
  } catch (error) {
    failUsage('无法读取 --manual-extractions：' + arg + '（' + errorMessage(error) + '）');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    failUsage('--manual-extractions 不是合法 JSON：' + arg + '（' + errorMessage(error) + '）');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    failUsage('--manual-extractions 顶层必须是对象');
  }
  const input = parsed as Record<string, unknown>;
  const allowed = new Set(['version', 'boundarySymbols', 'stubs', 'replacements']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) failUsage('--manual-extractions 未知字段：' + key + '（支持 version/boundarySymbols/stubs/replacements）');
  }
  if (input.version !== undefined && input.version !== 1) {
    failUsage('--manual-extractions.version 只支持 1（收到 ' + String(input.version) + '）');
  }
  if (input.boundarySymbols !== undefined) {
    if (!Array.isArray(input.boundarySymbols) || input.boundarySymbols.some((item) => typeof item !== 'string' || item === '')) {
      failUsage('--manual-extractions.boundarySymbols 必须是非空字符串数组');
    }
  }
  if (input.stubs !== undefined && !Array.isArray(input.stubs)) failUsage('--manual-extractions.stubs 必须是数组');
  if (input.replacements !== undefined && !Array.isArray(input.replacements)) failUsage('--manual-extractions.replacements 必须是数组');
  return {
    pathAbs,
    dirAbs: dirname(pathAbs),
    input: input as ManualExtractionsInput,
  };
}

function resolveStubRelPath(srcAbs: string, rel: string, label: string): string {
  if (typeof rel !== 'string' || rel.trim() === '') failUsage(label + ' 的 path/file 不能为空');
  if (rel.startsWith('/') || /^[A-Za-z]:[\\/]/.test(rel) || rel.includes('\\')) {
    failUsage(label + ' 必须是相对 --src 的路径（不能绝对/反斜杠）：' + rel);
  }
  const abs = resolve(srcAbs, rel);
  if (abs === srcAbs || !isWithin(abs, srcAbs)) {
    failUsage(label + ' 越界（必须位于 --src 内）：' + rel);
  }
  return abs;
}

function copyTree(fromAbs: string, toAbs: string): void {
  rmSync(toAbs, { recursive: true, force: true });
  mkdirSync(toAbs, { recursive: true });
  for (const entry of readdirSync(fromAbs, { withFileTypes: true })) {
    const from = join(fromAbs, entry.name);
    const to = join(toAbs, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

function prepareManualExtractions(
  loaded: LoadedManualExtractions,
  raw: RawCli,
  cwd: string,
  srcAbs: string,
  outAbs: string,
  log: LogWriter,
): { workSrc: string; report: ManualExtractionsReport } {
  const workSrc = join(outAbs, '.src-manual');
  copyTree(srcAbs, workSrc);

  const stubs = loaded.input.stubs ?? [];
  const replacements = loaded.input.replacements ?? [];
  const stubDestinations = new Set<string>();
  const stubsApplied: ManualExtractionsReport['stubsApplied'] = [];
  for (let index = 0; index < stubs.length; index++) {
    const item = stubs[index] as unknown as Record<string, unknown>;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      failUsage('--manual-extractions.stubs[' + index + '] 必须是对象');
    }
    const symbol = item.symbol === undefined ? null : String(item.symbol);
    const rel = String(item.path ?? '');
    const hasContent = typeof item.content === 'string';
    const hasStub = typeof item.stub === 'string' && item.stub !== '';
    if (hasContent === hasStub) {
      failUsage('--manual-extractions.stubs[' + index + '] 必须二选一：content（内联）或 stub（外部文件）');
    }
    const dest = resolveStubRelPath(srcAbs, rel, 'stubs[' + index + ']');
    if (stubDestinations.has(dest)) failUsage('--manual-extractions 存在重复 stub 路径：' + rel);
    stubDestinations.add(dest);
    if (isFile(dest)) {
      failUsage('stub 路径与 --src 已有文件冲突（拒绝覆盖真实源码）：' + rel +
        '；stub 只能放 --manual-extractions 的 content/stub，不要预置进 --src；闭包必须干净');
    }
    let content: string;
    if (hasContent) {
      content = String(item.content);
    } else {
      const stubSource = resolve(loaded.dirAbs, String(item.stub));
      try {
        content = readFileSync(stubSource, 'utf8');
      } catch (error) {
        failUsage('stubs[' + index + '] 外部 stub 无法读取：' + stubSource + '（' + errorMessage(error) + '）');
      }
    }
    mkdirSync(dirname(join(workSrc, rel)), { recursive: true });
    writeFileSync(join(workSrc, rel), content, 'utf8');
    stubsApplied.push({ symbol, path: rel, source: hasContent ? 'inline' : 'file' });
  }

  const replacementsApplied: ManualExtractionsReport['replacementsApplied'] = [];
  for (let index = 0; index < replacements.length; index++) {
    const item = replacements[index] as unknown as Record<string, unknown>;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      failUsage('--manual-extractions.replacements[' + index + '] 必须是对象');
    }
    const symbol = item.symbol === undefined ? null : String(item.symbol);
    const rel = String(item.file ?? '');
    const find = item.find;
    const replace = item.replace;
    if (typeof find !== 'string' || find === '') {
      failUsage('--manual-extractions.replacements[' + index + '].find 必须是非空字符串');
    }
    if (typeof replace !== 'string') {
      failUsage('--manual-extractions.replacements[' + index + '].replace 必须是字符串');
    }
    resolveStubRelPath(srcAbs, rel, 'replacements[' + index + ']');
    const workFile = join(workSrc, rel);
    if (!isFile(workFile)) failUsage('replacements[' + index + '] 目标文件不存在（含应用 stub 后）：' + rel);
    const before = readFileSync(workFile, 'utf8');
    const parts = before.split(find);
    const occurrences = parts.length - 1;
    if (occurrences === 0) failUsage('replacements[' + index + '].find 在 ' + rel + ' 中未命中（拒绝静默跳过）：' + find);
    if (item.count !== undefined) {
      if (!Number.isInteger(item.count) || Number(item.count) <= 0) {
        failUsage('replacements[' + index + '].count 必须是正整数');
      }
      if (Number(item.count) !== occurrences) {
        failUsage('replacements[' + index + '] 命中次数与 count 不一致：期望 ' + String(item.count) + '，实际 ' + occurrences);
      }
    }
    writeFileSync(workFile, parts.join(replace), 'utf8');
    replacementsApplied.push({ symbol, file: rel, occurrences });
  }

  const boundarySymbols = [...new Set(loaded.input.boundarySymbols ?? [])];
  const report: ManualExtractionsReport = {
    path: relPath(cwd, loaded.pathAbs),
    boundarySymbols,
    stubsApplied,
    replacementsApplied,
    workSrc: relPath(cwd, workSrc),
    failClosed: false,
    unresolved: [],
    unresolvedBySymbol: [],
    note: 'manualExtractions 已应用到临时副本后编译；未解析引用会 fail-closed（不写 golden）。',
  };
  log.append('\n# manualExtractions\n# 文件: ' + report.path + '\n# 临时副本: ' + workSrc +
    '\n# stubs: ' + stubsApplied.length + '；replacements: ' + replacementsApplied.length +
    '；boundarySymbols: ' + boundarySymbols.length + '\n');
  for (const action of stubsApplied) log.append('# stub  ' + action.path + (action.symbol === null ? '' : '  ← ' + action.symbol) + '\n');
  for (const action of replacementsApplied) {
    log.append('# replace  ' + action.file + '（' + action.occurrences + ' 处）' +
      (action.symbol === null ? '' : '  ← ' + action.symbol) + '\n');
  }
  return { workSrc, report };
}

function parseUnresolvedReferences(
  output: string,
  compileRootAbs: string,
  srcAbs: string,
): UnresolvedReference[] {
  const result: UnresolvedReference[] = [];
  const seen = new Set<string>();
  const matcher = /^(.*?):(\d+):(\d+): error: (.*unresolved reference.*)$/i;
  for (const line of output.split('\n')) {
    const match = matcher.exec(line.trim());
    if (match === null) continue;
    const rawFile = match[1];
    const abs = rawFile.startsWith('/') ? rawFile : resolve(compileRootAbs, rawFile);
    let file = rawFile;
    if (isWithin(abs, srcAbs)) file = relative(srcAbs, abs);
    else if (isWithin(abs, compileRootAbs)) file = relative(compileRootAbs, abs);
    const message = match[4].trim();
    const symbolMatch = /unresolved reference:?\s*['"]([^'"]+)['"]|unresolved reference:?\s*([^\s.]+)/i.exec(message);
    const symbol = symbolMatch === null ? '(unknown)' : (symbolMatch[1] ?? symbolMatch[2] ?? '(unknown)');
    const key = file + '\0' + match[2] + '\0' + match[3] + '\0' + symbol;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      file,
      line: Number(match[2]),
      column: Number(match[3]),
      symbol,
      message,
    });
  }
  return result;
}

function groupUnresolved(references: UnresolvedReference[]): Array<{ symbol: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of references) counts.set(entry.symbol, (counts.get(entry.symbol) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([symbol, count]) => ({ symbol, count }));
}

// ---------------------------------------------------------------------------
// 源码解析：package 与主类名
// ---------------------------------------------------------------------------

function readPackageFromSource(source: string): string {
  const match = /^\s*package\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)/m.exec(source);
  return match ? match[1] : '';
}

function isValidPackage(pkg: string): boolean {
  if (pkg === '') return true; // Kotlin 默认包
  return /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(pkg);
}

/**
 * 主类名：Kotlin 入口类名由源码结构决定
 * - 顶层 fun main() → <File>Kt（JVM 约定）
 * - object <File> / class <File>（@JvmStatic fun main）→ <File>
 * 编译后用 classes 目录里的 .class 复核；源码启发式只作兜底（便于无真实编译器的测试）。
 */
function detectMainClass(mainFileBase: string, source: string, classesDir: string, pkg: string): string {
  const packageDir = pkg === '' ? classesDir : join(classesDir, ...pkg.split('.'));
  if (isFile(join(packageDir, mainFileBase + '.class'))) return mainFileBase;
  if (isFile(join(packageDir, mainFileBase + 'Kt.class'))) return mainFileBase + 'Kt';
  const objectOrClass = new RegExp('^\\s*(?:object|class)\\s+' + escapeRegExp(mainFileBase) + '\\b', 'm');
  if (objectOrClass.test(source)) return mainFileBase;
  return mainFileBase + 'Kt';
}

// ---------------------------------------------------------------------------
// 子进程与日志
// ---------------------------------------------------------------------------

interface LogWriter {
  path: string;
  append(text: string): void;
}

function createLog(path: string): LogWriter {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '# apk2hap gen-golden 日志\n', 'utf8');
  return {
    path,
    append(text: string): void {
      try {
        writeFileSync(path, readFileSync(path, 'utf8') + text, 'utf8');
      } catch {
        // 日志失败不影响门禁结论
      }
    },
  };
}

function runChild(command: string, args: string[], cwd: string, timeoutMs: number, label = '子进程'): ChildResult {
  const startedAt = Date.now();
  const res = spawnSync(command, args, {
    cwd,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs > 0 ? timeoutMs : undefined,
    killSignal: 'SIGKILL',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const durationMs = Date.now() - startedAt;
  const spawnFailure = (res.error ?? null) as { code?: string; message?: string } | null;
  const timedOut = timeoutMs > 0 && spawnFailure !== null && spawnFailure.code === 'ETIMEDOUT';
  let spawnError: string | null = null;
  if (timedOut) {
    // 挂死必须是「有诊断的失败」：点名阶段 + 上限 + 终止信号；不静默、不当成「工具没装」。
    spawnError = '超时：' + label + ' 超过 ' + timeoutMs + 'ms 未返回，已用 SIGKILL 终止';
  } else if (spawnFailure !== null) {
    spawnError = spawnFailure.code === 'ENOENT'
      ? '找不到命令：' + command + '（PATH 里没有？）'
      : (spawnFailure.message ?? String(res.error));
  }
  return {
    exitCode: res.status,
    stdout: Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(''),
    stderr: Buffer.isBuffer(res.stderr) ? res.stderr : Buffer.from(''),
    durationMs,
    command: [command, ...args.map((arg) => (/[\s"']/.test(arg) ? JSON.stringify(arg) : arg))].join(' '),
    spawnError,
    timedOut,
  };
}

function logChild(log: LogWriter, title: string, child: ChildResult): void {
  const lines: string[] = [
    '',
    '# ' + title,
    '# 命令: ' + child.command,
    '# 退出码: ' + (child.exitCode === null ? '-' : String(child.exitCode)),
    '# 耗时: ' + child.durationMs + 'ms',
  ];
  if (child.spawnError !== null) lines.push('# 启动错误: ' + child.spawnError);
  lines.push('---');
  log.append(lines.join('\n') + '\n');
  log.append(child.stdout.toString('utf8'));
  if (child.stderr.length > 0) log.append('\n[stderr]\n' + child.stderr.toString('utf8'));
  log.append('\n');
}


// ---------------------------------------------------------------------------
// JVM 编译：纯 Kotlin / 纯 Java / 混合两遍
// ---------------------------------------------------------------------------

interface JvmCompilePass {
  compiler: 'kotlinc' | 'javac';
  command: string;
  exitCode: number | null;
  durationMs: number;
}

interface JvmCompileOutcome {
  compile: ChildResult;
  passes: JvmCompilePass[];
  commands: string[];
  javaFiles: number;
  kotlinFiles: number;
  classpath: string[];
  kotlinStdlib: string | null;
}

function aggregateChild(passes: ChildResult[]): ChildResult {
  const last = passes[passes.length - 1];
  const stdout = Buffer.concat(passes.map((pass) => pass.stdout));
  const stderr = Buffer.concat(passes.map((pass) => pass.stderr));
  const durationMs = passes.reduce((sum, pass) => sum + pass.durationMs, 0);
  return {
    exitCode: last === undefined ? null : last.exitCode,
    stdout,
    stderr,
    durationMs,
    command: passes.map((pass) => pass.command).join(' && '),
    spawnError: passes.find((pass) => pass.spawnError !== null)?.spawnError ?? null,
  };
}

function compileJvmSources(
  compileSrcAbs: string,
  srcAbs: string,
  classesAbs: string,
  javaCommand: string,
  javaArgs: string[],
  timeoutMs: number,
  cwd: string,
  log: LogWriter,
): JvmCompileOutcome {
  const javaFilesAbs = walkFilesByExt(compileSrcAbs, '.java').sort();
  const kotlinFilesAbs = walkFilesByExt(compileSrcAbs, '.kt').sort();
  const javaFiles = javaFilesAbs.length;
  const kotlinFiles = kotlinFilesAbs.length;
  const passes: JvmCompilePass[] = [];
  const children: ChildResult[] = [];
  const classpath: string[] = [];
  const kotlinStdlib = javaFiles > 0 ? resolveKotlinStdlib() : null;

  const cleanClasses = (): void => {
    rmSync(classesAbs, { recursive: true, force: true });
    mkdirSync(classesAbs, { recursive: true });
  };
  const runPass = (compiler: 'kotlinc' | 'javac', command: string, args: string[]): ChildResult => {
    const child = runChild(command, args, cwd, stageTimeout(timeoutMs, DEFAULT_COMPILE_TIMEOUT_MS), '编译（' + compiler + '）');
    children.push(child);
    passes.push({ compiler, command: child.command, exitCode: child.exitCode, durationMs: child.durationMs });
    logChild(log, '编译（' + compiler + '）', child);
    return child;
  };

  cleanClasses();

  if (javaFiles === 0) {
    const compile = runPass('kotlinc', 'kotlinc', [compileSrcAbs, '-d', classesAbs]);
    return {
      compile,
      passes,
      commands: passes.map((pass) => pass.command),
      javaFiles,
      kotlinFiles,
      classpath,
      kotlinStdlib,
    };
  }

  if (kotlinFiles === 0) {
    const compile = runPass('javac', javaCommand, [...javaArgs, '-d', classesAbs, ...javaFilesAbs]);
    classpath.push(classesAbs);
    return {
      compile,
      passes,
      commands: passes.map((pass) => pass.command),
      javaFiles,
      kotlinFiles,
      classpath,
      kotlinStdlib,
    };
  }

  // 混合：先试 javac→kotlinc（Kotlin 依赖 Java 的常见方向）
  const javacFirst = runPass('javac', javaCommand, [...javaArgs, '-d', classesAbs, ...javaFilesAbs]);
  if (javacFirst.exitCode === 0 && javacFirst.spawnError === null) {
    const kotlincSecond = runPass('kotlinc', 'kotlinc', [compileSrcAbs, '-d', classesAbs, '-classpath', classesAbs]);
    if (kotlincSecond.exitCode === 0 && kotlincSecond.spawnError === null) {
      classpath.push(classesAbs);
      if (kotlinStdlib !== null) classpath.push(kotlinStdlib);
      return {
        compile: aggregateChild(children),
        passes,
        commands: passes.map((pass) => pass.command),
        javaFiles,
        kotlinFiles,
        classpath,
        kotlinStdlib,
      };
    }
  }

  // 回退：kotlinc→javac（Java 依赖 Kotlin 的方向）
  cleanClasses();
  const kotlincFirst = runPass('kotlinc', 'kotlinc', [compileSrcAbs, '-d', classesAbs]);
  if (kotlincFirst.exitCode === 0 && kotlincFirst.spawnError === null) {
    const javacClasspath = [classesAbs, ...(kotlinStdlib === null ? [] : [kotlinStdlib])];
    classpath.push(...javacClasspath);
    const javacSecond = runPass('javac', javaCommand, [...javaArgs, '-d', classesAbs, '-classpath', javacClasspath.join(':'), ...javaFilesAbs]);
    if (javacSecond.exitCode === 0 && javacSecond.spawnError === null) {
      return {
        compile: aggregateChild(children),
        passes,
        commands: passes.map((pass) => pass.command),
        javaFiles,
        kotlinFiles,
        classpath,
        kotlinStdlib,
      };
    }
  }

  return {
    compile: aggregateChild(children),
    passes,
    commands: passes.map((pass) => pass.command),
    javaFiles,
    kotlinFiles,
    classpath,
    kotlinStdlib,
  };
}

// ---------------------------------------------------------------------------
// WARN：输出里出现时间戳/随机数/绝对路径特征（只提示，不失败）
// ---------------------------------------------------------------------------

function detectWarnings(text: string): WarningRecord[] {
  const warnings: WarningRecord[] = [];
  const add = (code: string, label: string, regex: RegExp): void => {
    const matches = text.match(regex);
    if (matches && matches.length > 0) {
      warnings.push({ code, message: label + '出现 ' + matches.length + ' 处', count: matches.length });
    }
  };
  add('timestamp-iso', '时间戳（ISO 格式）', /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/g);
  add('timestamp-epoch-ms', '时间戳（毫秒级 epoch）', /\b1\d{12}\b/g);
  add('uuid', 'UUID/随机标识', /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g);
  add('absolute-path', '绝对路径',
    /(?:^|[\s"':=])\/(?:home|mnt|tmp|usr|opt|Users|private|var)\/|[A-Za-z]:\\\\/g);
  add('default-tostring', '对象默认 toString（可能不稳定）', /@[0-9a-f]{6,8}\b/g);
  return warnings;
}

// ---------------------------------------------------------------------------
// golden 契约（jvm 产物与 transcribe-pack --golden / verify-fidelity 一致）
// ---------------------------------------------------------------------------

/** 契约形状（写进人类输出与错误信息，避免用户猜）。 */
const GOLDEN_SHAPE = '[{ "scenario": "s1", "pages": [ { "text": "…" } ] }]';
/** 一处最小可解析示例。 */
const GOLDEN_EXAMPLE = '[{"scenario":"s1","pages":[{"text":"a"}]}]';
/**
 * js-ts 的 items 字段约定是 results[]（cases/js-ts、cases/js-ts-yoga 都按
 * verify-fidelity --items results --field value 消费）；jvm 共享形状 pages[] 也接受。
 */
const GOLDEN_SHAPE_JS_TS = '[{ "scenario": "s1", "results": [ { "case": "…", "value": … } ] }]';
const GOLDEN_EXAMPLE_JS_TS = '[{"scenario":"s1","results":[{"case":"c","value":1}]}]';

/**
 * 校验 stdout 是否符合 golden JSON 契约；返回错误说明（null = 通过）。
 * 契约：顶层数组；元素至少含 scenario:string 与 pages:[]；pages 元素含 text:string。
 * 只在 jvm 分支强制；确属纯文本必须显式 --allow-text（产出 golden.txt，不伪装成 json）。
 */
function validateGoldenJson(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return 'stdout 不是合法 JSON：' + errorMessage(error);
  }
  if (!Array.isArray(parsed)) {
    return '顶层必须是 JSON 数组（当前是 ' + (parsed === null ? 'null' : typeof parsed) + '）';
  }
  if (parsed.length === 0) return '顶层数组不能为空（至少 1 个场景）';
  for (let index = 0; index < parsed.length; index++) {
    const row = parsed[index];
    const label = '第 ' + (index + 1) + ' 个元素';
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return label + '必须是对象';
    const record = row as Record<string, unknown>;
    if (typeof record.scenario !== 'string' || record.scenario === '') return label + '缺 scenario:string';
    if (!Array.isArray(record.pages)) return label + '缺 pages[]';
    if (record.pages.length === 0) return label + '.pages[] 不能为空（没有可比较 item 的 golden 无法证明保真）';
    for (let page = 0; page < record.pages.length; page++) {
      const item = record.pages[page] as unknown;
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return label + '.pages[' + page + '] 必须是对象';
      if (typeof (item as Record<string, unknown>).text !== 'string') return label + '.pages[' + page + '] 缺 text:string';
    }
  }
  return null;
}

/** 兼容形状（pages[]）在 js-ts 使用时的 stderr 警告文案（不静默通过）。 */
const JS_TS_PAGES_COMPAT_WARNING = '警告：js-ts golden 使用 pages[]，规范形状为 results[{case,value}]；兼容保留，建议迁移';

/**
 * js-ts 契约：顶层 JSON 数组；元素含 scenario:string，且带 items 数组。
 * 规范形状 results[]（{case,value}，cases 与 verify-fidelity --items results 都按它）；
 * 兼容形状 pages[]（jvm 形状）仍接受，但会打一行 stderr 警告，不允许静默通过。
 * items 为空数组视为错误：没有可比较 item 的 golden 无法证明保真（verify-fidelity 会判 NO_ITEMS）。
 */
function validateJsTsGolden(text: string): { error: string | null; pagesCompat: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: 'stdout 不是合法 JSON：' + errorMessage(error), pagesCompat: false };
  }
  if (!Array.isArray(parsed)) {
    return { error: '顶层必须是 JSON 数组（当前是 ' + (parsed === null ? 'null' : typeof parsed) + '）', pagesCompat: false };
  }
  if (parsed.length === 0) return { error: '顶层数组不能为空（至少 1 个场景）', pagesCompat: false };
  let pagesCompat = false;
  for (let index = 0; index < parsed.length; index++) {
    const row = parsed[index];
    const label = '第 ' + (index + 1) + ' 个元素';
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return { error: label + '必须是对象', pagesCompat };
    const record = row as Record<string, unknown>;
    if (typeof record.scenario !== 'string' || record.scenario === '') return { error: label + '缺 scenario:string', pagesCompat };
    if (Array.isArray(record.pages)) pagesCompat = true;
    const items = Array.isArray(record.results) ? record.results : Array.isArray(record.pages) ? record.pages : null;
    if (items === null) {
      return { error: label + '缺 items 数组：规范 results[]（{case,value}）或兼容 pages[]（jvm 形状）', pagesCompat };
    }
    if (items.length === 0) {
      return { error: label + ' 的 items 数组不能为空（没有可比较 item 的 golden 无法证明保真）', pagesCompat };
    }
    for (let item = 0; item < items.length; item++) {
      const value = items[item] as unknown;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { error: label + '.items[' + item + '] 必须是对象', pagesCompat };
      }
    }
  }
  return { error: null, pagesCompat };
}

// ---------------------------------------------------------------------------
// 报告与输出
// ---------------------------------------------------------------------------

interface RunPayload {
  ok: boolean;
  stage: Stage;
  message: string;
  lang: string;
  /** jvm = --src 目录；js-ts 无 --src，固定为 null */
  src: string | null;
  main: string | null;
  package: string | null;
  mainClass: string | null;
  classesDir: string | null;
  goldenPath: string | null;
  /** golden 落盘格式：json=契约数组；text=--allow-text 放行的纯文本（golden.txt） */
  goldenFormat?: 'json' | 'text';
  /** 契约不符时的可诊断细节（形状/最小示例/具体原因）；成功时为 undefined */
  goldenContract?: { expected: string; example: string; error: string };
  runs: number;
  stable: boolean;
  compile: { exitCode: number | null; durationMs: number };
  run: { exitCode: number | null; durationMs: number };
  warnings: string[];
  warningDetails?: WarningRecord[];
  logPath: string | null;
  goldenSha256?: string | null;
  goldenBytes?: number | null;
  skeletonPath?: string;
  skeletonSource?: string;
  runDurations?: number[];
  nodeVersion?: string | null;
  /** jvm 编译失败时的未解析引用（精确到 file:line:col + symbol）；成功时为空数组 */
  unresolvedReferences?: UnresolvedReference[];
  /** 使用 --manual-extractions 时：应用清单 + fail-closed 结果 */
  manualExtractions?: ManualExtractionsReport | null;
  /** jvm：源文件构成与编译细节（纯 Java / 混合时用于报告命令与 classpath） */
  javaFiles?: number;
  kotlinFiles?: number;
  javaCommand?: string;
  compileCommands?: string[];
  classpath?: string[];
  kotlinStdlib?: string | null;
  compilePasses?: Array<{ compiler: string; command: string; exitCode: number | null; durationMs: number }>;
  runCommand?: string;
}

interface UnresolvedReference {
  file: string;
  line: number;
  column: number;
  symbol: string;
  message: string;
}

interface ManualExtractionStub {
  symbol?: string;
  path: string;
  content?: string;
  stub?: string;
}

interface ManualExtractionReplacement {
  symbol?: string;
  file: string;
  find: string;
  replace: string;
  count?: number;
}

interface ManualExtractionsInput {
  version?: number;
  boundarySymbols?: string[];
  stubs?: ManualExtractionStub[];
  replacements?: ManualExtractionReplacement[];
}

interface ManualExtractionsReport {
  path: string | null;
  boundarySymbols: string[];
  stubsApplied: Array<{ symbol: string | null; path: string; source: 'inline' | 'file' }>;
  replacementsApplied: Array<{ symbol: string | null; file: string; occurrences: number }>;
  workSrc: string | null;
  failClosed: boolean;
  unresolved: UnresolvedReference[];
  unresolvedBySymbol: Array<{ symbol: string; count: number }>;
  note: string;
}

function emit(payload: RunPayload, raw: RawCli, cwd: string, humanLines: string[]): never {
  const reportArg = optional(raw, 'report');
  if (reportArg !== null) {
    const reportPath = resolve(cwd, reportArg);
    try {
      mkdirSync(dirname(reportPath), { recursive: true });
      writeFileSync(reportPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    } catch (error) {
      console.error('gen-golden: 无法写入报告 ' + reportPath + '：' + errorMessage(error));
      process.exit(EXIT_USAGE);
    }
  }
  if (raw.json === true) console.log(JSON.stringify(payload, null, 2));
  else console.log(humanLines.join('\n'));
  const code = payload.stage === 'harness'
    ? EXIT_HARNESS
    : payload.ok
      ? EXIT_OK
      : payload.stage === 'stability'
        ? EXIT_UNSTABLE
        : EXIT_FAIL;
  process.exit(code);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

function main(): void {
  const raw = parseCliArgs(process.argv.slice(2));
  if (raw.help === true) {
    console.log(USAGE);
    process.exit(EXIT_OK);
  }

  const cwd = process.cwd();
  const langRaw = optional(raw, 'lang');
  if (langRaw === null) failUsage('缺少 --lang（支持 --lang ' + SUPPORTED_LANGS.join(' / ') + '）');
  if (!SUPPORTED_LANGS.includes(langRaw)) {
    failUsage('目前支持 --lang ' + SUPPORTED_LANGS.join(',') + '（收到 "' + langRaw + '"）');
  }
  const timeoutMs = parseTimeout(raw);
  if (langRaw === 'jvm') runJvm(raw, cwd, timeoutMs);
  else runJsTs(raw, cwd, timeoutMs);
}

function runJvm(raw: RawCli, cwd: string, timeoutMs: number): void {
  const lang = 'jvm';

  const srcArg = optional(raw, 'src');
  if (srcArg === null) failUsage('缺少 --src（Kotlin 闭包目录）');
  const srcAbs = resolve(cwd, srcArg);
  if (!isDirectory(srcAbs)) failUsage('--src 目录不存在：' + srcArg);

  const mainArg = optional(raw, 'main');
  const outArg = optional(raw, 'out') ?? DEFAULT_OUT;
  const outAbs = resolve(cwd, outArg);
  const classesAbs = join(outAbs, 'classes');
  const goldenAbs = join(outAbs, 'golden.json');
  const goldenTextAbs = join(outAbs, 'golden.txt');
  /** --allow-text：显式允许纯文本 golden（写 golden.txt，不伪装成 json） */
  const allowText = raw['allow-text'] === true;
  const logsArg = optional(raw, 'logs');
  const logsAbs = logsArg === null ? resolve(cwd, join('out', 'logs')) : resolve(cwd, logsArg);
  const logAbs = join(logsAbs, 'gen-golden.log');
  const logRef = relPath(cwd, logAbs);

  // fail-closed：绝不把 classes/golden/日志写进 --src（含 --out 等于 --src）
  if (isWithin(outAbs, srcAbs)) {
    failUsage('--out 不能等于或位于 --src 内（gen-golden 只写 <out>，绝不污染 --src）：--out=' + outArg +
      '，--src=' + srcArg + '；请把 --out 指到源码目录之外（如 --out out/gen-golden）');
  }
  if (isWithin(logsAbs, srcAbs)) {
    failUsage('--logs 不能位于 --src 内（日志不得写进源码目录）：--logs=' +
      (logsArg === null ? join('out', 'logs') : logsArg) + '，--src=' + srcArg +
      '；请把 --logs 指到源码目录之外（如 --logs out/logs）');
  }

  mkdirSync(outAbs, { recursive: true });

  // ---- 缺 harness：复制骨架，exit 4（不设计场景） ----
  const mainAbs = mainArg === null ? null : resolve(cwd, mainArg);
  if (mainAbs === null || !isFile(mainAbs)) {
    const skeletonAbs = join(outAbs, 'Main.kt');
    const templateAbs = join(codeRoot(), 'templates', 'kotlin-harness', 'Main.example.kt');
    const reason = mainArg === null ? '未提供 --main' : '找不到 ' + mainArg;
    if (!isFile(templateAbs)) {
      emit({
        ok: false, stage: 'harness', message: reason + '；模板缺失：' + templateAbs,
        lang, src: relPath(cwd, srcAbs), main: mainArg, package: null, mainClass: null,
        classesDir: null, goldenPath: null, runs: 0, stable: false,
        compile: { exitCode: null, durationMs: 0 }, run: { exitCode: null, durationMs: 0 },
        warnings: [], logPath: null, skeletonPath: relPath(cwd, skeletonAbs),
      }, raw, cwd, [
        'gen-golden  lang=' + lang,
        'harness    ' + reason + '，且模板缺失：' + templateAbs,
        '结果: FAIL（仓库模板缺失，检查仓库完整性）',
      ]);
    }
    copyFileSync(templateAbs, skeletonAbs);
    emit({
      ok: false, stage: 'harness',
      message: reason + '，已复制骨架到 ' + relPath(cwd, skeletonAbs) + '，补完场景后重跑',
      lang, src: relPath(cwd, srcAbs), main: mainArg, package: null, mainClass: null,
      classesDir: null, goldenPath: null, runs: 0, stable: false,
      compile: { exitCode: null, durationMs: 0 }, run: { exitCode: null, durationMs: 0 },
      warnings: [], logPath: null, skeletonPath: relPath(cwd, skeletonAbs),
    }, raw, cwd, [
      'gen-golden  lang=' + lang,
      'src        ' + relPath(cwd, srcAbs),
      'harness    ' + reason + ' → 已复制骨架：' + relPath(cwd, skeletonAbs),
      'TODO       按目标模块补场景（构造固定输入 → main 里 println JSON），然后重跑本命令',
      '结果: HARNESS（未生成 golden；场景设计归 agent）',
    ]);
  }

  // ---- --main 必须在 --src 内：否则 kotlinc 只编 --src，主类在编译目录外 → 运行期“找不到主类”，提示误导 ----
  if (!isWithin(mainAbs, srcAbs)) {
    failUsage('--main 必须位于 --src 目录内：--main=' + relPath(cwd, mainAbs) +
      '，--src=' + srcArg + '；--main 在 --src 外时不会被打包/编译，运行时会报“找不到主类”');
  }

  const log = createLog(logAbs);

  // ---- manualExtractions：先复制到 <out>/.src-manual，应用 stub/替换后再编译 ----
  const manualLoaded = loadManualExtractions(raw, cwd);
  let compileSrcAbs = srcAbs;
  let manualReport: ManualExtractionsReport | null = null;
  if (manualLoaded !== null) {
    let prepared: { workSrc: string; report: ManualExtractionsReport };
    try {
      prepared = prepareManualExtractions(manualLoaded, raw, cwd, srcAbs, outAbs, log);
    } catch (error) {
      failUsage('应用 --manual-extractions 失败：' + errorMessage(error));
    }
    compileSrcAbs = prepared.workSrc;
    manualReport = prepared.report;
  }
  const mainAbsForCompile = manualLoaded === null ? mainAbs : join(compileSrcAbs, relative(srcAbs, mainAbs));

  // ---- package 与主类名（Java 主类 = 文件名；Kotlin 按原有规则推断） ----
  const mainSource = readFileSync(mainAbsForCompile, 'utf8');
  const mainFileBase = basename(mainAbs, extname(mainAbs));
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(mainFileBase)) {
    failUsage('--main 文件名必须是合法标识符（决定主类名）：' + basename(mainAbs));
  }
  const mainIsJava = extname(mainAbs) === '.java';
  const packageArg = optional(raw, 'package');
  const pkg = packageArg ?? readPackageFromSource(mainSource);
  if (!isValidPackage(pkg)) failUsage('无法解析 package：' + pkg);
  let mainClass = mainIsJava ? mainFileBase : detectMainClass(mainFileBase, mainSource, classesAbs, pkg);

  const javaCommandRaw = optional(raw, 'java') ?? 'javac';
  if (javaCommandRaw.trim() === '') failUsage('--java 不能为空（默认 javac）');
  const javaCommand = javaCommandRaw;
  const javaArgsRaw = optional(raw, 'java-args');
  const javaArgs = javaArgsRaw === null ? [] : splitJavaArgs(javaArgsRaw);
  if (javaArgsRaw !== null && javaArgs.length === 0) failUsage('--java-args 不能为空');

  // ---- 清理上次 golden（json/txt），避免旧结果冒充新结果 ----
  rmSync(goldenAbs, { force: true });
  rmSync(goldenTextAbs, { force: true });

  // ---- 编译：纯 Kotlin / 纯 Java / 混合两遍 ----
  const compileInfo = compileJvmSources(compileSrcAbs, srcAbs, classesAbs, javaCommand, javaArgs, timeoutMs, cwd, log);
  const compile = compileInfo.compile;
  log.append('# 源码: ' + compileSrcAbs + (manualLoaded === null ? '' : '（manualExtractions 临时副本）') +
    '\n# 编译命令: ' + compileInfo.commands.join(' && ') + '\n');
  mainClass = mainIsJava ? mainFileBase : detectMainClass(mainFileBase, mainSource, classesAbs, pkg);
  const runTarget = pkg === '' ? mainClass : pkg + '.' + mainClass;
  const compileMeta = {
    javaFiles: compileInfo.javaFiles,
    kotlinFiles: compileInfo.kotlinFiles,
    javaCommand,
    compileCommands: compileInfo.commands,
    classpath: compileInfo.classpath,
    kotlinStdlib: compileInfo.kotlinStdlib,
    compilePasses: compileInfo.passes,
  };

  if (compile.spawnError !== null || compile.exitCode !== 0) {
    const compileOutput = compile.stderr.toString('utf8') + '\n' + compile.stdout.toString('utf8');
    const unresolved = parseUnresolvedReferences(compileOutput, compileSrcAbs, srcAbs);
    const unresolvedBySymbol = groupUnresolved(unresolved);
    if (manualReport !== null) {
      manualReport.failClosed = true;
      manualReport.unresolved = unresolved;
      manualReport.unresolvedBySymbol = unresolvedBySymbol;
      manualReport.note = '编译失败：fail-closed，不写 golden；未解析引用见 unresolved（file:line:col + symbol）。';
    }
    if (unresolved.length > 0) {
      log.append('\n# 未解析引用（fail-closed）: ' + unresolved.length + ' 处 / ' + unresolvedBySymbol.length + ' 符号\n');
      for (const entry of unresolved) {
        log.append('# ' + entry.file + ':' + entry.line + ':' + entry.column + '  ' + entry.symbol + '\n');
      }
    }
    const symSummary = unresolvedBySymbol.slice(0, 12)
      .map((entry) => entry.symbol + '×' + entry.count).join(', ');
    const tried = compileInfo.passes.map((pass) => pass.compiler).join('→');
    const human = [
      'gen-golden  lang=' + lang + '  ' + runTarget,
      'src        ' + relPath(cwd, srcAbs),
      '编译失败   ' + (compile.spawnError ?? ('编译退出码 ' + String(compile.exitCode))) +
        '（' + formatSeconds(compile.durationMs) + '）',
      '命令       ' + oneLine(compile.command, 200),
      ...(compileInfo.passes.length > 1 ? ['尝试       ' + tried] : []),
    ];
    if (unresolved.length > 0) {
      human.push('边界       fail-closed：' + unresolved.length + ' 处未解析引用 / ' + unresolvedBySymbol.length +
        ' 个符号（' + oneLine(symSummary, 100) + '）');
      human.push('清单       --json / --report 的 unresolvedReferences；日志 ' + logRef);
    }
    human.push('日志       ' + logRef);
    human.push('结果: FAIL（编译失败，未生成 golden' + (unresolved.length > 0 ? '；边界依赖未解析' : '') + '）');
    emit({
      ok: false, stage: 'compile',
      message: (compile.spawnError ?? ('编译退出码 ' + String(compile.exitCode))) +
        (compileInfo.passes.length > 1 ? '（' + tried + ' 均失败）' : '') +
        (unresolved.length > 0 ? '；fail-closed：' + unresolved.length + ' 处未解析引用 / ' +
          unresolvedBySymbol.length + ' 个符号' : ''),
      lang, src: relPath(cwd, srcAbs), main: relPath(cwd, mainAbs), package: pkg, mainClass,
      classesDir: relPath(cwd, classesAbs), goldenPath: relPath(cwd, goldenAbs),
      runs: 0, stable: false,
      compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
      run: { exitCode: null, durationMs: 0 }, warnings: [], logPath: logRef,
      unresolvedReferences: unresolved,
      manualExtractions: manualReport,
      ...compileMeta,
    }, raw, cwd, human);
  }

  // ---- 运行命令：有 Java → java；纯 Kotlin → kotlin（保持旧行为） ----
  const hasJava = compileInfo.javaFiles > 0;
  const hasKotlin = compileInfo.kotlinFiles > 0;
  const useJava = mainIsJava || (hasJava && !hasKotlin);
  const runClasspath = compileInfo.classpath.length > 0 ? compileInfo.classpath.join(':') : classesAbs;
  const runCommand = useJava
    ? { command: 'java', args: ['-cp', runClasspath, runTarget] }
    : { command: 'kotlin', args: ['-cp', classesAbs, runTarget] };
  const runCommandText = runCommand.command + ' ' + runCommand.args.join(' ');
  const runMeta = { ...compileMeta, runCommand: runCommandText };

  // ---- 跑两次，逐字节比较 stdout ----
  const runDurations: number[] = [];
  const outputs: Buffer[] = [];
  let runExitCode: number | null = 0;
  let runs = 0;
  const compilerLabel = [...new Set(compileInfo.passes.map((pass) => pass.compiler))].join(' + ') || 'kotlinc';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const run = runChild(runCommand.command, runCommand.args, cwd, stageTimeout(timeoutMs, DEFAULT_RUN_TIMEOUT_MS), '运行 main（' + runCommand.command + '）');
    runs = attempt;
    runDurations.push(run.durationMs);
    logChild(log, '运行 #' + attempt + '（' + runCommand.command + '）', run);
    outputs.push(run.stdout);
    if (run.spawnError !== null || run.exitCode !== 0) {
      runExitCode = run.exitCode;
      emit({
        ok: false, stage: 'run',
        message: run.spawnError ?? (runCommand.command + ' 退出码 ' + String(run.exitCode)),
        lang, src: relPath(cwd, srcAbs), main: relPath(cwd, mainAbs), package: pkg, mainClass,
        classesDir: relPath(cwd, classesAbs), goldenPath: relPath(cwd, goldenAbs),
        runs, stable: false,
        compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
        run: { exitCode: runExitCode, durationMs: runDurations.reduce((sum, value) => sum + value, 0) },
        warnings: [], logPath: logRef, runDurations,
        unresolvedReferences: [],
        manualExtractions: manualReport,
        ...runMeta,
      }, raw, cwd, [
        'gen-golden  lang=' + lang + '  ' + runTarget,
        '编译       ' + compilerLabel + ' ' + formatSeconds(compile.durationMs) + '（exit 0）',
        '运行失败   #' + attempt + '：' + (run.spawnError ?? (runCommand.command + ' 退出码 ' + String(run.exitCode))) +
          '（' + formatSeconds(run.durationMs) + '）',
        '命令       ' + oneLine(runCommandText, 200),
        '日志       ' + logRef,
        '结果: FAIL（运行失败，看日志里的 stderr）',
      ]);
    }
  }

  const firstOutput = outputs[0];
  const secondOutput = outputs[1];
  const stable = firstOutput.equals(secondOutput);
  const runDurationMs = runDurations.reduce((sum, value) => sum + value, 0);
  const warnings = detectWarnings(firstOutput.toString('utf8'));
  const warningMessages = warnings.map((warning) => warning.message);

  if (!stable) {
    emit({
      ok: false, stage: 'stability',
      message: '两次 stdout 不一致：' + firstOutput.length + ' vs ' + secondOutput.length + ' 字节',
      lang, src: relPath(cwd, srcAbs), main: relPath(cwd, mainAbs), package: pkg, mainClass,
      classesDir: relPath(cwd, classesAbs), goldenPath: relPath(cwd, goldenAbs),
      runs: 2, stable: false,
      compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
      run: { exitCode: runExitCode, durationMs: runDurationMs },
      warnings: warningMessages, warningDetails: warnings, logPath: logRef, runDurations,
      unresolvedReferences: [],
      manualExtractions: manualReport,
      ...runMeta,
    }, raw, cwd, [
      'gen-golden  lang=' + lang + '  ' + runTarget,
      '编译       ' + compilerLabel + ' ' + formatSeconds(compile.durationMs) + '（exit 0）',
      '运行       ' + runCommand.command + ' 两次 ' + runDurations.map(formatSeconds).join(' + ') + '（exit 0/0）',
      '稳定性     两次 stdout 不一致（' + firstOutput.length + ' vs ' + secondOutput.length +
        ' 字节），本次不写 golden',
      '日志       ' + logRef,
      '结果: UNSTABLE（先去掉时间戳/随机数/绝对路径再重跑）',
    ]);
  }

  // ---- golden 契约校验：jvm stdout 必须是 [{scenario,pages:[{text}]}] ----
  const stdoutText = firstOutput.toString('utf8');
  const contractError = validateGoldenJson(stdoutText);
  if (contractError !== null && !allowText) {
    log.append('\n# golden 契约不符：' + contractError +
      '\n# 期望形状：' + GOLDEN_SHAPE + '\n# 最小示例：' + GOLDEN_EXAMPLE + '\n');
    emit({
      ok: false, stage: 'golden',
      message: 'jvm harness stdout 不符合 golden 契约：' + contractError +
        '；期望形状 ' + GOLDEN_SHAPE + '；最小示例 ' + GOLDEN_EXAMPLE +
        '；确属纯文本请显式加 --allow-text（产出 golden.txt，不伪装成 json）',
      lang, src: relPath(cwd, srcAbs), main: relPath(cwd, mainAbs), package: pkg, mainClass,
      classesDir: relPath(cwd, classesAbs), goldenPath: null,
      goldenFormat: 'json',
      goldenContract: { expected: GOLDEN_SHAPE, example: GOLDEN_EXAMPLE, error: contractError },
      runs: 2, stable: true,
      compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
      run: { exitCode: runExitCode, durationMs: runDurationMs },
      warnings: warningMessages, warningDetails: warnings, logPath: logRef, runDurations,
      unresolvedReferences: [],
      manualExtractions: manualReport,
      ...runMeta,
    }, raw, cwd, [
      'gen-golden  lang=' + lang + '  ' + runTarget,
      '编译       ' + compilerLabel + ' ' + formatSeconds(compile.durationMs) + '（exit 0）',
      '运行       ' + runCommand.command + ' 两次 ' + runDurations.map(formatSeconds).join(' + ') + '（exit 0/0）',
      '稳定性     两次 stdout 逐字节一致（但格式不符合 golden 契约）',
      '契约不符   ' + contractError,
      '期望形状   ' + GOLDEN_SHAPE,
      '最小示例   ' + GOLDEN_EXAMPLE,
      '实际输出   ' + oneLine(stdoutText, 120),
      '日志       ' + logRef,
      '结果: FAIL（未写 golden.json；确属纯文本请显式 --allow-text，产出 golden.txt）',
    ]);
  }

  // ---- 写 golden（json=契约数组；text=--allow-text 显式放行的纯文本） ----
  const goldenFormat: 'json' | 'text' = contractError === null ? 'json' : 'text';
  const goldenWriteAbs = goldenFormat === 'json' ? goldenAbs : goldenTextAbs;
  writeFileSync(goldenWriteAbs, firstOutput);
  const goldenHash = sha256(firstOutput);
  const goldenWarnings = goldenFormat === 'text'
    ? [...warningMessages, 'golden-text：--allow-text 放行纯文本 golden（' + relPath(cwd, goldenTextAbs) +
      '）；transcribe-pack --golden / verify-fidelity 只认 JSON 数组，使用前先转契约形状']
    : warningMessages;
  if (goldenFormat === 'text') {
    log.append('\n# golden 契约不符（--allow-text 放行）：' + String(contractError) +
      '\n# 已写 text golden：' + relPath(cwd, goldenTextAbs) + '\n');
  }

  emit({
    ok: true,
    stage: 'stability',
    message: goldenFormat === 'text'
      ? '两次 stdout 逐字节一致（text golden：不符合 JSON 契约，已按 --allow-text 写 golden.txt）'
      : '两次 stdout 逐字节一致',
    lang,
    src: relPath(cwd, srcAbs),
    main: relPath(cwd, mainAbs),
    package: pkg,
    mainClass,
    classesDir: relPath(cwd, classesAbs),
    goldenPath: relPath(cwd, goldenWriteAbs),
    goldenFormat,
    runs: 2,
    stable: true,
    compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
    run: { exitCode: runExitCode, durationMs: runDurationMs },
    warnings: goldenWarnings,
    warningDetails: warnings,
    logPath: logRef,
    goldenSha256: goldenHash,
    goldenBytes: firstOutput.length,
    runDurations,
    unresolvedReferences: [],
    manualExtractions: manualReport,
    ...runMeta,
  }, raw, cwd, [
    'gen-golden  lang=' + lang + '  ' + runTarget,
    'src        ' + srcArg + '（' + compileInfo.kotlinFiles + ' 个 .kt / ' + compileInfo.javaFiles + ' 个 .java）',
    ...(manualReport === null ? [] : [
      '边界       manualExtractions 已应用 ' + manualReport.stubsApplied.length + ' stub / ' +
        String(manualReport.replacementsApplied.length) + ' replacement（临时副本 ' + manualReport.workSrc + '）',
    ]),
    '编译       ' + compilerLabel + ' ' + formatSeconds(compile.durationMs) + '（exit 0）',
    '运行       ' + runCommand.command + ' 两次 ' + runDurations.map(formatSeconds).join(' + ') + '（exit 0/0）',
    '稳定性     两次 stdout 逐字节一致  sha256 ' + goldenHash.slice(0, 12) + '…  ' + firstOutput.length + ' 字节',
    'golden     ' + relPath(cwd, goldenWriteAbs) + (goldenFormat === 'text'
      ? '（text：--allow-text 放行；使用前先转 JSON 契约）' : ''),
    '日志       ' + logRef,
    '结果: OK' + (warningMessages.length > 0
      ? '（WARN ' + warningMessages.length + ' 条，不阻塞：' + oneLine(warningMessages.join('；'), 80) + '）'
      : ''),
  ]);
}


// ---------------------------------------------------------------------------
// js-ts：node harness（无需编译；--main 所在目录作为源根做越界守卫）
// ---------------------------------------------------------------------------

function copyNodeHarnessSkeleton(outAbs: string): { skeletonAbs: string; source: string } {
  const skeletonAbs = join(outAbs, 'harness.mjs');
  const templateAbs = join(codeRoot(), 'templates', 'node-harness', 'harness.example.mjs');
  if (isFile(templateAbs)) {
    copyFileSync(templateAbs, skeletonAbs);
    return { skeletonAbs, source: relPath(process.cwd(), templateAbs) };
  }
  writeFileSync(skeletonAbs, NODE_HARNESS_SKELETON, 'utf8');
  return { skeletonAbs, source: '内嵌骨架（templates/node-harness/harness.example.mjs 缺失）' };
}

function runJsTs(raw: RawCli, cwd: string, timeoutMs: number): void {
  const lang = 'js-ts';
  if (optional(raw, 'src') !== null) {
    failUsage('--lang js-ts 不需要 --src（harness 自包含；越界守卫按 --main 所在目录推断）');
  }
  if (optional(raw, 'package') !== null) {
    failUsage('--package 仅 --lang jvm 支持（js-ts 没有 Kotlin 包名）');
  }
  if (optional(raw, 'manual-extractions') !== null) {
    failUsage('--manual-extractions 仅 --lang jvm 支持（js-ts 没有编译边界）');
  }
  if (optional(raw, 'java') !== null) {
    failUsage('--java 仅 --lang jvm 支持（js-ts 没有 javac）');
  }
  if (optional(raw, 'java-args') !== null) {
    failUsage('--java-args 仅 --lang jvm 支持（js-ts 没有 javac）');
  }
  if (raw['allow-text'] === true) {
    failUsage('--allow-text 仅 --lang jvm 支持（js-ts harness 必须输出 JSON 数组）');
  }

  const mainArg = optional(raw, 'main');
  const outArg = optional(raw, 'out') ?? DEFAULT_OUT;
  const outAbs = resolve(cwd, outArg);
  const goldenAbs = join(outAbs, 'golden.json');
  const logsArg = optional(raw, 'logs');
  const logsAbs = logsArg === null ? resolve(cwd, join('out', 'logs')) : resolve(cwd, logsArg);
  const logAbs = join(logsAbs, 'gen-golden.log');
  const logRef = relPath(cwd, logAbs);

  // js-ts 的源根：--main 所在目录（与 jvm 的 --src 守卫语义一致，绝不把产物写进源码/ harness 目录）
  const mainAbs = mainArg === null ? null : resolve(cwd, mainArg);
  const guardRoot = mainAbs === null ? null : dirname(mainAbs);
  if (guardRoot !== null) {
    if (isWithin(outAbs, guardRoot)) {
      failUsage('--out 不能等于或位于 --main 所在目录内（gen-golden 只写 <out>，绝不污染 harness/源码）：--out=' +
        outArg + '，--main=' + mainArg + '；请把 --out 指到该目录之外（如 --out out/gen-golden）');
    }
    if (isWithin(logsAbs, guardRoot)) {
      failUsage('--logs 不能位于 --main 所在目录内（日志不得写进 harness/源码目录）：--logs=' +
        (logsArg === null ? join('out', 'logs') : logsArg) + '，--main=' + mainArg +
        '；请把 --logs 指到该目录之外（如 --logs out/logs）');
    }
  }

  mkdirSync(outAbs, { recursive: true });

  // ---- 缺 harness：复制骨架，exit 4（不设计场景） ----
  if (mainAbs === null || !isFile(mainAbs)) {
    const reason = mainArg === null ? '未提供 --main' : '找不到 ' + mainArg;
    const skeleton = copyNodeHarnessSkeleton(outAbs);
    emit({
      ok: false, stage: 'harness',
      message: reason + '，已复制骨架到 ' + relPath(cwd, skeleton.skeletonAbs) + '，补完场景后重跑',
      lang, src: null, main: mainArg, package: null, mainClass: null,
      classesDir: null, goldenPath: null, runs: 0, stable: false,
      compile: { exitCode: null, durationMs: 0 }, run: { exitCode: null, durationMs: 0 },
      warnings: [], logPath: null,
      skeletonPath: relPath(cwd, skeleton.skeletonAbs),
      skeletonSource: skeleton.source,
    }, raw, cwd, [
      'gen-golden  lang=' + lang,
      'harness    ' + reason + ' → 已复制骨架：' + relPath(cwd, skeleton.skeletonAbs),
      'TODO       按目标模块补场景（固定输入 → console.log 稳定 JSON），然后重跑本命令',
      '结果: HARNESS（未生成 golden；场景设计归 agent）',
    ]);
  }

  const mainRel = relPath(cwd, mainAbs);
  const log = createLog(logAbs);
  log.append('# harness: ' + mainAbs + '\n');
  rmSync(goldenAbs, { force: true });

  // ---- 环境检查（node --version 代替 compile 阶段） ----
  const compile = runChild(process.execPath, ['--version'], cwd, stageTimeout(timeoutMs, DEFAULT_PROBE_TIMEOUT_MS), 'node --version 探活');
  const nodeVersion = compile.stdout.toString('utf8').trim().split('\n')[0] ?? '';
  const nodeVersionField = nodeVersion === '' ? null : nodeVersion;
  logChild(log, '运行环境（node --version）', compile);
  if (compile.spawnError !== null || compile.exitCode !== 0) {
    emit({
      ok: false, stage: 'compile',
      message: compile.spawnError ?? ('node --version 退出码 ' + String(compile.exitCode)),
      lang, src: null, main: mainRel, package: null, mainClass: null,
      classesDir: null, goldenPath: relPath(cwd, goldenAbs),
      runs: 0, stable: false,
      compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
      run: { exitCode: null, durationMs: 0 }, warnings: [], logPath: logRef,
      nodeVersion: nodeVersionField,
    }, raw, cwd, [
      'gen-golden  lang=' + lang + '  ' + mainRel,
      '环境检查失败  ' + (compile.spawnError ?? ('node --version 退出码 ' + String(compile.exitCode))) +
        '（' + formatSeconds(compile.durationMs) + '）',
      '日志       ' + logRef,
      '结果: FAIL（环境检查失败，看日志）',
    ]);
  }

  // ---- 跑两次，逐字节比较 stdout ----
  const runDurations: number[] = [];
  const outputs: Buffer[] = [];
  let runExitCode: number | null = 0;
  let runs = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const run = runChild(process.execPath, [mainAbs], cwd, stageTimeout(timeoutMs, DEFAULT_RUN_TIMEOUT_MS), 'js-ts harness 运行');
    runs = attempt;
    runDurations.push(run.durationMs);
    logChild(log, '运行 #' + attempt + '（node）', run);
    outputs.push(run.stdout);
    if (run.spawnError !== null || run.exitCode !== 0) {
      runExitCode = run.exitCode;
      emit({
        ok: false, stage: 'run',
        message: run.spawnError ?? ('node 退出码 ' + String(run.exitCode)),
        lang, src: null, main: mainRel, package: null, mainClass: null,
        classesDir: null, goldenPath: relPath(cwd, goldenAbs),
        runs, stable: false,
        compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
        run: { exitCode: runExitCode, durationMs: runDurations.reduce((sum, value) => sum + value, 0) },
        warnings: [], logPath: logRef, runDurations,
        nodeVersion: nodeVersionField,
      }, raw, cwd, [
        'gen-golden  lang=' + lang + '  ' + mainRel,
        '环境       node ' + nodeVersion + '（' + formatSeconds(compile.durationMs) + '）',
        '运行失败   #' + attempt + '：' + (run.spawnError ?? ('node 退出码 ' + String(run.exitCode))) +
          '（' + formatSeconds(run.durationMs) + '）',
        '日志       ' + logRef,
        '结果: FAIL（运行失败，看日志里的 stderr）',
      ]);
    }
  }

  const firstOutput = outputs[0];
  const secondOutput = outputs[1];
  const stable = firstOutput.equals(secondOutput);
  const runDurationMs = runDurations.reduce((sum, value) => sum + value, 0);
  const warnings = detectWarnings(firstOutput.toString('utf8'));
  const warningMessages = warnings.map((warning) => warning.message);

  if (!stable) {
    emit({
      ok: false, stage: 'stability',
      message: '两次 stdout 不一致：' + firstOutput.length + ' vs ' + secondOutput.length + ' 字节',
      lang, src: null, main: mainRel, package: null, mainClass: null,
      classesDir: null, goldenPath: relPath(cwd, goldenAbs),
      runs: 2, stable: false,
      compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
      run: { exitCode: runExitCode, durationMs: runDurationMs },
      warnings: warningMessages, warningDetails: warnings, logPath: logRef, runDurations,
      nodeVersion: nodeVersionField,
    }, raw, cwd, [
      'gen-golden  lang=' + lang + '  ' + mainRel,
      '环境       node ' + nodeVersion + '（' + formatSeconds(compile.durationMs) + '）',
      '运行       node 两次 ' + runDurations.map(formatSeconds).join(' + ') + '（exit 0/0）',
      '稳定性     两次 stdout 不一致（' + firstOutput.length + ' vs ' + secondOutput.length +
        ' 字节），本次不写 golden',
      '日志       ' + logRef,
      '结果: UNSTABLE（先去掉时间戳/随机数/绝对路径再重跑）',
    ]);
  }

  // ---- golden 契约校验（js-ts 与 transcribe-pack / verify-fidelity 同口径） ----
  const stdoutText = firstOutput.toString('utf8');
  const jsContract = validateJsTsGolden(stdoutText);
  const contractError = jsContract.error;
  if (jsContract.pagesCompat && contractError === null) {
    // 兼容期必须可见：pages[] 不是 js-ts 规范形状，静默通过会把弃用形状扩散出去。
    console.error(JS_TS_PAGES_COMPAT_WARNING);
    log.append('\n# ' + JS_TS_PAGES_COMPAT_WARNING + '\n');
  }
  if (contractError !== null) {
    log.append('\n# golden 契约不符：' + contractError +
      '\n# 期望形状：' + GOLDEN_SHAPE + '（jvm 共享）或 ' + GOLDEN_SHAPE_JS_TS +
      '\n# 最小示例：' + GOLDEN_EXAMPLE + ' / ' + GOLDEN_EXAMPLE_JS_TS + '\n');
    emit({
      ok: false, stage: 'golden',
      message: 'js-ts harness stdout 不符合 golden 契约：' + contractError +
        '；期望顶层 JSON 数组，元素含 scenario:string 且带 items 数组：规范形状 ' + GOLDEN_SHAPE_JS_TS +
        '（results[{case,value}]）；兼容形状 ' + GOLDEN_SHAPE + '（pages[]，jvm 规范，js-ts 使用会打 stderr 警告）；最小示例 ' +
        GOLDEN_EXAMPLE_JS_TS + ' / ' + GOLDEN_EXAMPLE,
      lang, src: null, main: mainRel, package: null, mainClass: null,
      classesDir: null, goldenPath: null,
      goldenFormat: 'json',
      goldenContract: {
        expected: 'js-ts 规范 ' + GOLDEN_SHAPE_JS_TS + '；兼容 ' + GOLDEN_SHAPE,
        example: GOLDEN_EXAMPLE_JS_TS + ' / ' + GOLDEN_EXAMPLE,
        error: contractError,
      },
      runs: 2, stable: true,
      compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
      run: { exitCode: runExitCode, durationMs: runDurationMs },
      warnings: warningMessages, warningDetails: warnings, logPath: logRef, runDurations,
      nodeVersion: nodeVersionField,
    }, raw, cwd, [
      'gen-golden  lang=' + lang + '  ' + mainRel,
      '环境       node ' + nodeVersion + '（' + formatSeconds(compile.durationMs) + '）',
      '运行       node 两次 ' + runDurations.map(formatSeconds).join(' + ') + '（exit 0/0）',
      '稳定性     两次 stdout 逐字节一致（但格式不符合 golden 契约）',
      '契约不符   ' + contractError,
      '期望形状   ' + GOLDEN_SHAPE + '（jvm 共享）或 ' + GOLDEN_SHAPE_JS_TS,
      '最小示例   ' + GOLDEN_EXAMPLE + ' / ' + GOLDEN_EXAMPLE_JS_TS,
      '实际输出   ' + oneLine(stdoutText, 120),
      '日志       ' + logRef,
      '结果: FAIL（未写 golden.json；js-ts 不支持 --allow-text，请改 harness 输出 JSON 数组）',
    ]);
  }

  // ---- 写 golden（harness stdout 原始字节） ----
  writeFileSync(goldenAbs, firstOutput);
  const goldenHash = sha256(firstOutput);

  emit({
    ok: true,
    stage: 'stability',
    message: '两次 stdout 逐字节一致',
    lang,
    src: null,
    main: mainRel,
    package: null,
    mainClass: null,
    classesDir: null,
    goldenPath: relPath(cwd, goldenAbs),
    goldenFormat: 'json',
    runs: 2,
    stable: true,
    compile: { exitCode: compile.exitCode, durationMs: compile.durationMs },
    run: { exitCode: runExitCode, durationMs: runDurationMs },
    warnings: warningMessages,
    warningDetails: warnings,
    logPath: logRef,
    goldenSha256: goldenHash,
    goldenBytes: firstOutput.length,
    runDurations,
    nodeVersion: nodeVersionField,
  }, raw, cwd, [
    'gen-golden  lang=' + lang + '  ' + mainRel,
    '环境       node ' + nodeVersion + '（' + formatSeconds(compile.durationMs) + '）',
    '运行       node 两次 ' + runDurations.map(formatSeconds).join(' + ') + '（exit 0/0）',
    '稳定性     两次 stdout 逐字节一致  sha256 ' + goldenHash.slice(0, 12) + '…  ' + firstOutput.length + ' 字节',
    'golden     ' + relPath(cwd, goldenAbs),
    '日志       ' + logRef,
    '结果: OK' + (warningMessages.length > 0
      ? '（WARN ' + warningMessages.length + ' 条，不阻塞：' + oneLine(warningMessages.join('；'), 80) + '）'
      : ''),
  ]);
}

main();
