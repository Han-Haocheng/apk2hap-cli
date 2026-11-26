#!/usr/bin/env node
/**
 * apk2hap 门禁编排器：一条命令跑完整流水线门禁。
 *
 * 设计原则（改之前先想清楚）：
 * - 只编排，不复制逻辑：每个阶段都 spawn 现有 cli/*.ts，子工具的退出码就是门禁结论。
 * - 少 token：子工具输出全部落盘到 out/logs/<stage>.log，人只看「每阶段一行」摘要；
 *   agent 读 --report 的 JSON 即可，不需要回读长日志。
 * - 可复跑：同样的参数得到同样的阶段顺序 / 状态 / 摘要；日志与报告路径稳定。
 *
 * 退出码：0 = 没有 FAIL 且没有 SKIP（PASS / WARN 都算通过；WARN 只告警）；
 *         1 = 任一 FAIL 或 SKIP（SKIP 不算通过）；2 = 用法错误或栈判定无法判定输入类型；
 *         5 = 栈判定存在 external 路线（拒绝转写，交外部链路）；6 = 栈判定无任何可执行部分。
 */
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRoot } from '../repo-root.ts';

type StageName = 'analyze' | 'adapt' | 'autofix' | 'diff' | 'fidelity' | 'lint' | 'reach' | 'build' | 'device';
type StageStatus = 'PASS' | 'WARN' | 'FAIL' | 'SKIP';

const STAGE_ORDER: StageName[] = ['analyze', 'adapt', 'autofix', 'diff', 'fidelity', 'lint', 'reach', 'build', 'device'];

const STAGE_TITLE: Record<StageName, string> = {
  analyze: '耦合分诊',
  adapt: 'ArkTS 机械适配',
  autofix: 'ArkTS 机械修复（可选）',
  diff: '适配只动类型层告警',
  fidelity: '保真度门禁',
  lint: 'ArkTS 编译门禁',
  reach: '全量可达门禁',
  build: 'HAP 构建',
  device: '真机 device-test',
};

const STAGE_TOOL: Record<StageName, string> = {
  analyze: 'analyze-coupling',
  adapt: 'adapt-arkts',
  autofix: 'arkts-fix',
  diff: 'diff-gate',
  fidelity: 'verify-fidelity',
  lint: 'lint-arkts',
  reach: 'reachability-probe',
  build: 'build-hap',
  device: 'device-test',
};

/** 与 cli/build-hap.ts 保持一致：SDK 必须在 <home>/<version>/ets 下 */
const SDK_VERSION = '26.0.0';
/** 与 cli/build-hap.ts / lint-arkts.ts / reachability-probe.ts 保持一致 */
const HVIGOR_BIN = '@ohos/hvigor/bin/hvigor.js';

const EXIT_PASS = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;
/** L1 栈判定闸门的退出码（与 src/inventory/detect-stack.ts / gate-exit-codes.md 对齐） */
const EXIT_STACK_EXTERNAL = 5;
const EXIT_STACK_TERMINAL = 6;

const USAGE = [
  '用法：',
  '  node cli/port.ts [--project <harmony>] [--case <dir>] [--src <dir>] [--adapted <dir>]',
  '       [--actual <a.json>] [--sdk <p>] [--hvigor <p>]',
  '       [--stages analyze,adapt,autofix,diff,fidelity,lint,reach,build,device|all] [--report <path.json>]',
  '       [--autofix] [--no-autofix] [--arkts-fix-out <dir>]',
  '       [--device <ip:port>] [--signed-hap <hap>] [--bundle <id>] [--ability <EntryAbility>]',
  '       [--hdc <p>] [--device-timeout <ms>]',
  '       [--json] [--continue] [--strict-diff]',
  '',
  '阶段（固定按此顺序执行；--stages 只选子集，执行顺序不变；默认 all）：',
  '  analyze   对 --src 跑 analyze-coupling（无 --src → SKIP）；扫描范围 = detect scope',
  '            （--include=scope.modules、--exclude=scope.excluded，不重新解析 settings.gradle）',
  '  adapt     adapt-arkts：--src → --adapted（默认输出 .ets；工具未就绪 → SKIP；扫描 0 文件/残留视为失败）',
  '  autofix   可选（--autofix 才启用）：arkts-fix 对 adapt 产物做机械修复 → <logs>/autofix；',
  '            transforms>0 时下游 diff 用 fixed 目录；0 transforms 时直接用 adapt 产物（不复制）',
  '  diff      diff-gate：--before（默认 --adapt-src/--src）→ --after（默认 --adapted，autofix 有修复时用 fixed）；',
  '            exit 0 → PASS；exit 3 → WARN（只告警、不阻断后续）；其它 → FAIL；输入缺失 → SKIP',
  '  fidelity  verify-fidelity：--case/golden.json 对比 actual',
  '            actual 选择顺序：--actual > replay.ts 重放 > <case>/actual.json',
  '            可选透传 --fidelity-key/--fidelity-items/--fidelity-field → --key/--items/--field',
  '  lint      lint-arkts --project（需要 SDK + hvigor）',
  '  reach     reachability-probe --project（需要 SDK + hvigor）',
  '  build     build-hap --project（需要 SDK + hvigor）',
  '  device    真机 device-test（仅 --device <ip:port> 时启用）：无 --signed-hap → check-only；',
  '            有 --signed-hap → install+launch+screenshot（install 需要 --bundle）',
  '',
  '前置闸门（L1 栈判定，fail-closed；默认开启）：',
  '  跑任何阶段前先 import src/inventory/detect-stack.ts 的判定逻辑（进程内，不 spawn 子进程）；',
  '  判定输入解析顺序：--stack-input（覆盖，可判 APK 或另一工程树） > --src（默认）；两者都',
  '  没有 → 输入不合法 exit 2；只有 exit 0（本工具执行）才继续原有阶段：',
  '    exit 2  无法判定输入类型 → port exit 2，打印 requiresHuman 与 candidates',
  '    exit 5  存在 external 路线 → 拒绝执行转写阶段，打印 route/limits/handoff 路径，port exit 5',
  '    exit 6  本次无任何可执行部分 → 拒绝执行，port exit 6',
  '',
  '输出：',
  '  每个阶段一行：PASS/WARN/FAIL/SKIP + 关键数字 + 日志路径；日志默认写 out/logs/<stage>.log',
  '  报告 JSON 默认写 out/port-report.json；加 --json 时把同一份 JSON 打到 stdout',
  '  状态口径：PASS/WARN 都算通过（WARN 只告警）；SKIP 不算通过；WARN 不会阻断后续阶段',
  '  默认遇到 FAIL 立即停止；--continue 继续跑后续阶段',
  '',
  '退出码：0 = 没有 FAIL 且没有 SKIP（PASS/WARN 通过）；1 = 任一 FAIL 或 SKIP；',
  '        2 = 用法错误，或栈判定无法判定输入类型；5 = 栈判定有 external 路线（拒绝转写）；',
  '        6 = 栈判定本次无任何可执行部分（拒绝执行）',
  '',
  '可选扩展（原契约之外，均为可选）：',
  '  --logs <dir>          日志目录（默认 out/logs）',
  '  --mode debug|release  build 阶段模式（默认 debug）',
  '  --ets-src <rel>       reach 阶段工程内 .ets 根（默认 entry/src/main/ets）',
  '  --entry <rel>         reach 阶段入口页（默认 pages/Index.ets）',
  '  --lang <id>           analyze 阶段的 --lang（按 adapters/languages.json 校验）',
  '  --timeout <ms>        单阶段超时，0 = 不超时（默认 0）',
  '  --adapt-src <dir>     adapt 阶段的输入目录（默认同 --src；上游源码目录 != TS 转写产物目录时用）',
  '  --allow-residuals     adapt 允许 residual>0 仍 PASS（默认传 --fail-on-residual：残留即 FAIL）',
  '  --no-ets              adapt 输出保持 .ts（默认给 adapt-arkts 传 --ets）',
  '  --strict-diff         diff 阶段把 WARN（needs-review>0）视为 FAIL',
  '  --stack-input <dir|apk> 覆盖栈判定的输入（默认判 --src；用于判 APK 或另一工程树）',
  '  --skip-stack-gate     显式跳过栈判定闸门（仅用于调试；默认必须开启）',
  '  --gate-mode strict|confirm 栈判定模式（默认 strict）；confirm = 2/5/6 或 0+blockers 时',
  '                        写 <logs>/stack/decision-request.json（退出码不变，提示只走 stderr）',
  '  --no-replay           fidelity 不尝试 replay.ts 重放',
  '  --fidelity-key <name> 透传 verify-fidelity 的 --key（场景键字段；默认 scenario）',
  '  --fidelity-items <name> 透传 verify-fidelity 的 --items（逐项比较数组字段；默认 pages）',
  '  --fidelity-field <name> 透传 verify-fidelity 的 --field（逐项比较字段；默认 text）',
  '  --no-explain          lint/reach FAIL 时不自动跑 explain-errors（默认自动；不改变门禁结论）',
  '  --explain-max <n>     自动 explain 取前 n 条（默认 5；人类摘要每阶段最多 3 行）',
  '  --transcribe-pack     启用可选 transcribe-pack（默认关闭）：在 analyze 之后、adapt 之前生成',
  '                        <out>/transcription-task.json + prompt.md，并在报告写 transcription counts',
  '  --transcribe-out <dir> transcribe-pack 输出目录（默认 out/transcription；仅 --transcribe-pack 时有效）',
  '  --autofix             启用可选 autofix 阶段（默认关闭；需要 cli/arkts-fix.ts）；fixed 目录只影响 diff，',
  '                        lint/reach/build 仍按 --project',
  '  --no-autofix          显式关闭 autofix（默认就是关闭；与 --autofix 同时给时以 --no-autofix 为准）',
  '  --arkts-fix-out <dir> autofix 输出目录（默认 <logs>/autofix；仅 --autofix 时有效）',
  '  --device <ip:port>    启用可选 device 阶段（不提供则阶段序列保持 7 阶段）',
  '  --signed-hap <hap>    AGC 签名 HAP：提供则 install+launch+screenshot（需要 --bundle）；不提供则 check-only',
  '  --bundle <id>         install 的 bundleName（提供 --signed-hap 时必填）',
  '  --ability <name>      launch 的 abilityName（默认 EntryAbility）',
  '  --hdc <path>          device 阶段的 hdc 可执行文件（默认 $HDC > SDK toolchains > PATH）',
  '  --device-timeout <ms> device-test 单条 hdc 命令超时（0=不超时；不传用 CLI 默认 60000）',
  '  --help, -h            显示本帮助',
  '',
  '示例：',
  '  node cli/port.ts --case cases/legado --stages fidelity',
  '  node cli/port.ts --project out/harmony --src out/src --adapted out/adapted \\',
  '       --case cases/legado --sdk $OHOS_BASE_SDK_HOME --hvigor $HVIGOR_HOME \\',
  '       --report out/report.json',
].join('\n');

interface RawCli {
  [key: string]: string | boolean;
}

interface Ctx {
  cliDir: string;
  cwd: string;
  raw: RawCli;
  stages: StageName[];
  doContinue: boolean;
  logsDir: string;
  reportPath: string;
  sdk: string;
  sdkAbs: string;
  hvigor: string;
  hvigorJs: string;
  mode: string;
  timeoutMs: number;
  ets: boolean;
  replay: boolean;
  etsSrc: string;
  entry: string;
  lang: string;
  adaptSrc: string | null;
  allowResiduals: boolean;
  strictDiff: boolean;
  /** 前置栈判定闸门的覆盖输入（--stack-input；null = 用 --src 作为判定输入） */
  stackInput: string | null;
  /** --skip-stack-gate：显式跳过栈判定闸门（仅调试；默认必须开启） */
  skipStackGate: boolean;
  /** --gate-mode：strict（默认，行为不变）| confirm（额外写 decision-request.json，退出码不变） */
  gateMode: 'strict' | 'confirm';
  /** 栈判定得到的扫描范围（detect scope；analyze 据此收窄扫描目录，唯一真相） */
  stackScope: {
    root: string;
    modules: Array<{ name: string; path: string }>;
    /** verdict.residual.modules（本次真正会转写的模块名），用于第二口径 */
    residual: string[];
    excluded: string[];
  } | null;
  replayOut: string;
  adaptReport: string;
  /** lint/reach FAIL 时自动跑 explain-errors（默认 true；--no-explain 关闭） */
  explain: boolean;
  /** 自动 explain 取前 N 条（默认 5） */
  explainMax: number;
  /** 可选 device 阶段：--device <ip:port> 才启用 */
  device: string;
  /** 可选 autofix 阶段：--autofix 启用（默认关闭；--no-autofix 显式关闭） */
  autofix: boolean;
  /** arkts-fix --out 目录（默认 <logs>/autofix） */
  autofixOut: string;
  /** arkts-fix --report 路径（默认 <logs>/autofix-report.json） */
  autofixReport: string;
  /** autofix transforms>0 时下游（diff 等）使用的 fixed 目录；0 transforms 时保持 null（直接用 adapt 产物） */
  fixedDir: string | null;
  /** 可选 transcribe-pack：默认关闭；开启后在 analyze 之后、adapt 之前生成转录任务包 */
  transcribe: boolean;
  /** transcribe-pack 输出目录（默认 <cwd>/out/transcription） */
  transcribeOut: string;
  /** AGC 签名 HAP；提供则 install+launch，不提供则 check-only */
  signedHap: string;
  bundle: string;
  ability: string;
  hdc: string;
  deviceTimeoutMs: number | null;
}

interface StageOutcome {
  status: StageStatus;
  exitCode: number | null;
  summary: string;
  metrics?: Record<string, unknown>;
  commands: string[];
  notes: string[];
  output: string;
  /** 人类摘要附加行（如 lint/reach FAIL 时的 explain 摘要；每阶段最多 3 行） */
  extraLines?: string[];
}

interface StageResult {
  name: StageName;
  status: StageStatus;
  exitCode: number | null;
  durationMs: number;
  summary: string;
  logPath: string;
  metrics?: Record<string, unknown>;
  extraLines?: string[];
}

interface ChildRun {
  exitCode: number | null;
  signal: string | null;
  /** 仅 stdout：JSON 解析、重放产物写入都必须用它，避免把 stderr 警告混进数据 */
  stdout: string;
  /** 仅 stderr：只进日志/错误摘要，不参与解析 */
  stderr: string;
  /** stdout + stderr：给日志和失败摘要看 */
  output: string;
  timedOut: boolean;
  spawnError: string | null;
  durationMs: number;
  command: string;
}

const VALUE_OPTS = new Set([
  'project', 'case', 'src', 'adapted', 'actual', 'sdk', 'hvigor',
  'stages', 'report', 'logs', 'mode', 'timeout', 'ets-src', 'entry', 'lang', 'adapt-src',
  'explain-max', 'device', 'signed-hap', 'bundle', 'ability', 'hdc', 'device-timeout', 'arkts-fix-out',
  'fidelity-key', 'fidelity-items', 'fidelity-field', 'transcribe-out', 'stack-input', 'gate-mode',
]);
const BOOL_OPTS = new Set([
  'json', 'continue', 'ets', 'no-ets', 'no-replay', 'allow-residuals', 'strict-diff', 'no-explain',
  'autofix', 'no-autofix', 'transcribe-pack', 'skip-stack-gate', 'help',
]);

// ---------------------------------------------------------------------------
// 参数解析与校验：任何用法错误都必须 exit 2，且给出可操作的提示
// ---------------------------------------------------------------------------

function failUsage(message: string): never {
  console.error('port: ' + message);
  console.error('用法见：node cli/port.ts --help');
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

function resolveStages(raw: RawCli, deviceEnabled: boolean, autofixEnabled: boolean): StageName[] {
  // device / autofix 默认不启用：只有显式开启才进入阶段序列（默认 all 仍保持原有语义）
  const available = STAGE_ORDER.filter((stage) => {
    if (stage === 'device') return deviceEnabled;
    if (stage === 'autofix') return autofixEnabled;
    return true;
  });
  const text = optional(raw, 'stages');
  if (text === null) return available;
  const pieces = text.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  if (pieces.length === 0) failUsage('--stages 不能为空');
  const picked = new Set<StageName>();
  for (const piece of pieces) {
    if (piece === 'all') {
      for (const stage of available) picked.add(stage);
      continue;
    }
    if (piece === 'device' && !deviceEnabled) {
      failUsage('--stages 包含 device，但缺少 --device <ip:port>（device 阶段默认不启用）');
    }
    if (piece === 'autofix' && !autofixEnabled) {
      failUsage('--stages 包含 autofix，但缺少 --autofix（autofix 阶段默认不启用）');
    }
    if (!available.includes(piece as StageName)) {
      failUsage('未知阶段："' + piece + '"（可用：all 或 ' + available.join(',') + '；device 需 --device，autofix 需 --autofix）');
    }
    picked.add(piece as StageName);
  }
  // 固定顺序执行，保证同样的参数得到同样的阶段序列
  return available.filter((stage) => picked.has(stage));
}

function optional(raw: RawCli, key: string): string | null {
  const value = raw[key];
  return typeof value === 'string' ? value : null;
}

function opt(ctx: Ctx, key: string): string | null {
  return optional(ctx.raw, key);
}

// ---------------------------------------------------------------------------
// 小工具（解析子工具输出；不复制子工具的门禁逻辑，只提取关键数字）
// ---------------------------------------------------------------------------

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

function oneLine(text: string, max = 160): string {
  const clean = text.replace(ANSI, '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function firstMeaningfulLine(text: string): string {
  const clean = text.replace(ANSI, '');
  for (const line of clean.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^[-=#*_]{3,}$/.test(trimmed)) continue;
    return oneLine(trimmed, 160);
  }
  return '(无输出)';
}

function parseJsonValue(text: string): unknown {
  if (!text) return null;
  const candidates: string[] = [];
  const trimmed = text.trim();
  if (trimmed) candidates.push(trimmed);
  const firstBrace = text.indexOf('{');
  const firstBracket = text.indexOf('[');
  let start = -1;
  if (firstBrace >= 0 && firstBracket >= 0) start = Math.min(firstBrace, firstBracket);
  else start = Math.max(firstBrace, firstBracket);
  if (start >= 0) {
    const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (end > start) candidates.push(text.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // 试下一个候选
    }
  }
  return null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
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

function matchInt(text: string, pattern: RegExp): number | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/** 报告里的路径：cwd 内用相对路径（可复跑），cwd 外用绝对路径（受 --logs/--report 指向 /tmp 时避免 ../../..） */
function relPath(ctx: Ctx, path: string): string {
  const rel = relative(ctx.cwd, path);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return path;
  return rel;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ---------------------------------------------------------------------------
// 子进程：环境变量映射与 cli/build-hap.ts 完全一致
// ---------------------------------------------------------------------------

function childEnv(ctx: Ctx): Record<string, string | undefined> {
  return {
    ...process.env,
    OHOS_BASE_SDK_HOME: ctx.sdk,
    NODE_PATH: ctx.hvigor,
    NODE_HOME: process.env.NODE_HOME ?? '/usr/bin',
  };
}

function quoteArg(arg: string): string {
  return /[\s"']/.test(arg) ? JSON.stringify(arg) : arg;
}

function runChild(ctx: Ctx, scriptPath: string, args: string[]): ChildRun {
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: ctx.cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: ctx.timeoutMs > 0 ? ctx.timeoutMs : undefined,
    env: childEnv(ctx),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const durationMs = Date.now() - startedAt;
  const stdout = typeof res.stdout === 'string' ? res.stdout : '';
  const stderr = typeof res.stderr === 'string' ? res.stderr : '';
  let spawnError: string | null = null;
  let timedOut = false;
  if (res.error) {
    const error = res.error as { code?: string; message?: string };
    spawnError = error.message ?? String(res.error);
    timedOut = error.code === 'ETIMEDOUT';
  }
  const command = ['node', quoteArg(scriptPath), ...args.map(quoteArg)].join(' ');
  return {
    exitCode: res.status,
    signal: res.signal ?? null,
    stdout,
    stderr,
    output: stdout + stderr,
    timedOut,
    spawnError,
    durationMs,
    command,
  };
}

function statusOf(run: ChildRun): StageStatus {
  if (run.timedOut) return 'FAIL';
  if (run.spawnError) return 'FAIL';
  if (run.signal) return 'FAIL';
  return run.exitCode === 0 ? 'PASS' : 'FAIL';
}

/** 子工具支持 --json 时以它的 pass 为准；两边不一致（pass=true 但 exit≠0）按 FAIL 兜底 */
function statusWithChildPass(run: ChildRun, childPass: boolean | null): StageStatus {
  const fromExit = statusOf(run);
  if (childPass === null) return fromExit;
  if (childPass === false) return 'FAIL';
  return fromExit === 'PASS' ? 'PASS' : 'FAIL';
}

/** 失败摘要优先取「像错误的那一行」，避免把进度条/栈顶当成结论 */
function errorLine(text: string): string {
  const lines = text.replace(ANSI, '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const patterns: RegExp[] = [
    /^(?:SyntaxError|TypeError|RangeError|ReferenceError|AssertionError|Error)\b/,
    /\bERROR\b/,
    /\bFAILED\b/,
    /错误/,
    /失败/,
  ];
  for (const pattern of patterns) {
    for (const line of lines) {
      if (pattern.test(line)) return oneLine(line, 160);
    }
  }
  return firstMeaningfulLine(text);
}

function failureDetail(run: ChildRun): string {
  if (run.timedOut) return '阶段超时（--timeout ' + run.durationMs + 'ms 级别）';
  if (run.spawnError) return '无法启动子进程：' + run.spawnError;
  if (run.signal) return '子进程被信号终止：' + run.signal;
  return errorLine(run.output);
}

function outcomeFromRun(run: ChildRun, summary: string, metrics?: Record<string, unknown>): StageOutcome {
  return {
    status: statusOf(run),
    exitCode: run.exitCode,
    summary,
    metrics,
    commands: [run.command],
    notes: [],
    output: run.output,
  };
}

// ---------------------------------------------------------------------------
// 前置检查：缺失前置 → SKIP（不算 PASS），并给出可操作的缺失原因
// ---------------------------------------------------------------------------

function prereqAnalyze(ctx: Ctx): string | null {
  const src = opt(ctx, 'src');
  if (src === null) return '缺少 --src（analyze 需要源码目录）';
  if (!isDirectory(resolve(ctx.cwd, src))) return '--src 目录不存在：' + src;
  return null;
}

function prereqAdapt(ctx: Ctx): string | null {
  const toolPath = join(ctx.cliDir, STAGE_TOOL.adapt + '.ts');
  if (!isFile(toolPath)) return 'cli/adapt-arkts.ts 未就绪（并行开发中），adapt 阶段跳过';
  const src = ctx.adaptSrc;
  if (src === null) return '缺少 --src（或 --adapt-src）：adapt 的输入目录';
  if (!isDirectory(resolve(ctx.cwd, src))) return '--adapt-src 目录不存在：' + src;
  const adapted = opt(ctx, 'adapted');
  if (adapted === null) return '缺少 --adapted（adapt-arkts 的 --out 目标目录）';
  return null;
}

function prereqDiff(ctx: Ctx): string | null {
  const toolPath = join(ctx.cliDir, STAGE_TOOL.diff + '.ts');
  if (!isFile(toolPath)) return 'cli/diff-gate.ts 未就绪（并行开发中），diff 阶段跳过';
  const before = ctx.adaptSrc;
  if (before === null) return '缺少 --src（或 --adapt-src）：diff 的 --before 输入目录';
  if (!isDirectory(resolve(ctx.cwd, before))) return '--before 目录不存在：' + before;
  const after = ctx.fixedDir ?? opt(ctx, 'adapted');
  if (after === null) return '缺少 --adapted：diff 的 --after 输入目录';
  if (!isDirectory(resolve(ctx.cwd, after))) return '--after 目录不存在：' + after;
  return null;
}

function prereqFidelity(ctx: Ctx): string | null {
  const caseArg = opt(ctx, 'case');
  if (caseArg === null) return '缺少 --case（fidelity 需要 <case>/golden.json）';
  const caseAbs = resolve(ctx.cwd, caseArg);
  if (!isDirectory(caseAbs)) return '--case 目录不存在：' + caseArg;
  if (!isFile(join(caseAbs, 'golden.json'))) {
    return '缺少 ' + join(caseArg, 'golden.json') + '（保真度门禁的前提是 golden）';
  }
  const actualArg = opt(ctx, 'actual');
  if (actualArg !== null) {
    if (!isFile(resolve(ctx.cwd, actualArg))) return '--actual 不存在：' + actualArg;
    return null;
  }
  if (isFile(join(caseAbs, 'actual.json'))) return null;
  if (ctx.replay && isFile(join(caseAbs, 'replay.ts'))) return null; // 运行期先重放
  return '缺少 actual：没有 ' + join(caseArg, 'actual.json') +
    '，也没有 replay.ts' + (ctx.replay ? '' : '（--no-replay 已关闭重放）');
}

function prereqProjectStage(ctx: Ctx, stageName: StageName): string | null {
  const project = opt(ctx, 'project');
  if (project === null) return '缺少 --project（' + stageName + ' 需要鸿蒙工程目录）';
  if (!isDirectory(resolve(ctx.cwd, project))) return '--project 目录不存在：' + project;
  if (ctx.sdk === '') return '缺少 SDK（--sdk 或 OHOS_BASE_SDK_HOME）';
  if (!isDirectory(join(ctx.sdkAbs, SDK_VERSION, 'ets'))) {
    return 'SDK 目录不完整（期望 <sdk>/' + SDK_VERSION + '/ets）：' + ctx.sdk;
  }
  if (ctx.hvigor === '') return '缺少 hvigor（--hvigor 或 HVIGOR_HOME）';
  if (!isFile(ctx.hvigorJs)) return '缺少 hvigor 入口：' + ctx.hvigorJs;
  return null;
}

function prereqLint(ctx: Ctx): string | null {
  return prereqProjectStage(ctx, 'lint');
}

function prereqReach(ctx: Ctx): string | null {
  const base = prereqProjectStage(ctx, 'reach');
  if (base !== null) return base;
  const projectAbs = resolve(ctx.cwd, opt(ctx, 'project') as string);
  const entryPath = join(projectAbs, ctx.etsSrc, ctx.entry);
  if (!isFile(entryPath)) {
    return '找不到入口页：' + join(ctx.etsSrc, ctx.entry) + '（可用 --ets-src/--entry 覆盖）';
  }
  return null;
}

function prereqBuild(ctx: Ctx): string | null {
  return prereqProjectStage(ctx, 'build');
}

function prereqDevice(ctx: Ctx): string | null {
  if (ctx.device === '') return '未提供 --device <ip:port>（device 阶段默认不启用）';
  return null;
}

function prereqAutofix(ctx: Ctx): string | null {
  const adapted = opt(ctx, 'adapted');
  if (adapted === null) return '缺少 --adapted（autofix 的输入目录）';
  if (!isDirectory(resolve(ctx.cwd, adapted))) return '--adapted 目录不存在：' + adapted;
  return null;
}

const STAGE_PREREQ: Record<StageName, (ctx: Ctx) => string | null> = {
  analyze: prereqAnalyze,
  adapt: prereqAdapt,
  autofix: prereqAutofix,
  diff: prereqDiff,
  fidelity: prereqFidelity,
  lint: prereqLint,
  reach: prereqReach,
  build: prereqBuild,
  device: prereqDevice,
};

// ---------------------------------------------------------------------------
// 各阶段执行：全部通过 spawn 现有 cli/*.ts，不复制子工具逻辑
// ---------------------------------------------------------------------------

function toolPath(ctx: Ctx, stageName: StageName): string {
  return join(ctx.cliDir, STAGE_TOOL[stageName] + '.ts');
}

/** 第二口径（residual.modules）：同一遍扫描的 includeStats 里按模块求和，不重扫文件系统。 */
function residualMetrics(parsed: Record<string, unknown>, residualPaths: string[]): Record<string, unknown> | null {
  const raw = parsed.includeStats;
  if (!Array.isArray(raw)) return null;
  const byPath = new Map<string, Record<string, unknown>>();
  for (const entry of raw) {
    const record = asObject(entry);
    if (record === null) continue;
    byPath.set(String(record.path ?? ''), record);
  }
  let files = 0;
  let totalLoc = 0;
  let autoConvertibleLoc = 0;
  let matched = 0;
  for (const modulePath of residualPaths) {
    const record = byPath.get(modulePath);
    if (record === undefined) continue;
    matched += 1;
    files += num(record.files) ?? 0;
    totalLoc += num(record.totalLoc) ?? 0;
    autoConvertibleLoc += num(record.autoConvertibleLoc) ?? 0;
  }
  if (matched === 0) return null;
  return {
    modules: residualPaths.join(','),
    files,
    totalLoc,
    autoConvertiblePct: totalLoc === 0 ? 0 : Math.round(autoConvertibleLoc * 1000 / totalLoc) / 10,
  };
}

function runAnalyze(ctx: Ctx): StageOutcome {
  const srcRaw = opt(ctx, 'src') as string;
  const srcAbs = resolve(ctx.cwd, srcRaw);
  // 扫描范围与 detect-stack 的 scope 一致：--include=scope.modules，--exclude=scope.excluded。
  // 仅当判定输入与 --src 是同一个根时套用；--stack-input 指别的树时只警告，按 --src 整根扫。
  const scope = ctx.stackScope;
  const sameRoot = scope !== null && scope.root === srcAbs;
  const scopeModulePaths = scope === null
    ? []
    : scope.modules.map((module) => module.path).filter((modulePath) => modulePath !== '' && modulePath !== '.');
  const scopeApplied = sameRoot && scopeModulePaths.length > 0;
  const residualPaths = scope === null
    ? []
    : scope.residual
      .map((name) => scope.modules.find((module) => module.name === name)?.path ?? name)
      .filter((modulePath) => modulePath !== '' && modulePath !== '.');
  if (scope !== null && !sameRoot) {
    console.error('warning: --stack-input 指向的树与 --src 不同，analyze 按 --src 整根扫描（未套用栈判定作用域）');
  }
  const args = ['--root', srcRaw, '--json'];
  if (scopeApplied) {
    for (const modulePath of scopeModulePaths) args.push('--include', modulePath);
    for (const excludedPath of (scope as { excluded: string[] }).excluded) args.push('--exclude', excludedPath);
  }
  if (ctx.lang !== '') args.push('--lang', ctx.lang);
  const run = runChild(ctx, toolPath(ctx, 'analyze'), args);
  const parsed = asObject(parseJsonValue(run.stdout));
  const pct = parsed ? num(parsed.autoConvertiblePct) : null;
  if (parsed && pct !== null) {
    const files = num(parsed.files);
    const totalLoc = num(parsed.totalLoc);
    const verdict = typeof parsed.verdict === 'string' ? parsed.verdict : '?';
    const summary = '可自动转写 ' + pct + '%（' + (files ?? '?') + ' 文件 / ' + (totalLoc ?? '?') +
      ' 行）[' + verdict + ']';
    const metrics: Record<string, unknown> = {
      files: files ?? 0,
      totalLoc: totalLoc ?? 0,
      autoConvertiblePct: pct,
      verdict,
    };
    if (scopeApplied) {
      metrics.analyzeScope = {
        scopeApplied: true,
        modules: scopeModulePaths,
        residualModules: residualPaths,
      };
      const residual = residualMetrics(parsed, residualPaths);
      if (residual !== null) metrics.analyzeScopeResidual = residual;
    } else if (scope !== null) {
      metrics.analyzeScope = {
        scopeApplied: false,
        reason: sameRoot
          ? 'scope.modules 只有根模块（.），无可套用的子目录'
          : '--stack-input 指向的树（' + scope.root + '）与 --src（' + srcAbs + '）不同，按 --src 整根扫描',
      };
    }
    return outcomeFromRun(run, summary, metrics);
  }
  const summary = statusOf(run) === 'PASS'
    ? '分诊完成（未解析到摘要，见日志）'
    : '分诊失败：' + failureDetail(run);
  return outcomeFromRun(run, summary);
}

function runAdapt(ctx: Ctx): StageOutcome {
  const args = [
    '--src', ctx.adaptSrc as string,
    '--out', opt(ctx, 'adapted') as string,
    '--report', ctx.adaptReport,
  ];
  if (ctx.ets) args.push('--ets');
  // fail-closed：默认让 adapt-arkts 在 residual>0 时以 exit 3 失败；--allow-residuals 显式放宽
  if (!ctx.allowResiduals) args.push('--fail-on-residual');
  const run = runChild(ctx, toolPath(ctx, 'adapt'), args);
  const report = asObject(readJsonFile(ctx.adaptReport));
  const summary = report ? asObject(report.summary) : null;
  const filesScanned = summary ? num(summary.filesScanned) : null;
  const filesChanged = summary ? num(summary.filesChanged) : null;
  const rawResiduals = summary ? summary.residuals : null;
  const residuals = Array.isArray(rawResiduals) ? rawResiduals.length : num(rawResiduals);
  const metrics: Record<string, number | string> = {};
  if (filesScanned !== null) metrics.filesScanned = filesScanned;
  if (filesChanged !== null) metrics.filesChanged = filesChanged;
  if (residuals !== null) metrics.residuals = residuals;
  let text: string;
  let status = statusOf(run);
  if (status === 'FAIL') {
    text = (residuals !== null && residuals > 0)
      ? '适配有残留 ' + residuals + ' 处（exit ' + run.exitCode + '，默认严格模式；修掉或加 --allow-residuals）'
      : '适配失败：' + failureDetail(run);
  } else if (filesScanned === 0) {
    // 扫描 0 个文件几乎一定是路径指错了（比如给了上游 Kotlin 目录），不能算 PASS
    status = 'FAIL';
    text = '扫描 0 个 .ts/.ets 文件（--src/--adapt-src 可能不是 TS 转写产物目录）';
  } else if (residuals !== null && residuals > 0 && ctx.allowResiduals) {
    // 显式放宽：PASS 时必须写「已放行」，不能出现「残留」与 PASS 自相矛盾
    text = '残留 ' + residuals + ' 处已放行（--allow-residuals）' +
      (filesScanned !== null ? '；扫描 ' + filesScanned + ' 文件' : '');
  } else if (residuals !== null && residuals > 0) {
    // 防御：child 没按 --fail-on-residual 返回 3 时也不能放行
    status = 'FAIL';
    text = '适配有残留 ' + residuals + ' 处（默认严格模式；修掉或加 --allow-residuals）';
  } else if (summary !== null && filesScanned !== null && filesChanged !== null) {
    text = '扫描 ' + filesScanned + ' 文件，改动 ' + filesChanged + ' 文件，残留 ' +
      (residuals ?? 0) + ' 处';
  } else {
    text = '适配完成（未读到 ' + relPath(ctx, ctx.adaptReport) + ' 摘要，见日志）';
  }
  return {
    status,
    exitCode: run.exitCode,
    summary: text,
    metrics: Object.keys(metrics).length > 0 ? metrics : undefined,
    commands: [run.command],
    notes: [],
    output: run.output,
  };
}

function runDiff(ctx: Ctx): StageOutcome {
  const before = ctx.adaptSrc as string;
  const after = ctx.fixedDir ?? (opt(ctx, 'adapted') as string);
  const run = runChild(ctx, toolPath(ctx, 'diff'), ['--before', before, '--after', after, '--json']);
  const parsed = asObject(parseJsonValue(run.stdout));
  const counts = parsed ? asObject(parsed.counts) : null;
  const typeOnly = counts ? num(counts.typeOnly) : null;
  const importPath = counts ? num(counts.importPath) : null;
  const needsReview = counts ? num(counts.needsReview) : null;
  const cannotPair = counts ? num(counts.cannotPair) : null;
  const detail = (typeOnly !== null ? 'type-only ' + typeOnly : 'type-only ?') +
    ' / import-path ' + (importPath ?? '?') +
    ' / needs-review ' + (needsReview ?? '?') +
    ' / 无法配对 ' + (cannotPair ?? '?');

  let status: StageStatus;
  if (run.timedOut || run.spawnError || run.signal) status = 'FAIL';
  else if (run.exitCode === 0) status = 'PASS';
  else if (run.exitCode === 3) status = ctx.strictDiff ? 'FAIL' : 'WARN';
  else status = 'FAIL';

  let text: string;
  if (status === 'PASS') {
    text = '0 needs-review（适配只动类型层）；' + detail;
  } else if (run.exitCode === 3 && ctx.strictDiff) {
    text = '有 ' + (needsReview ?? '?') + ' 处 needs-review（--strict-diff 视为失败）；' + detail;
  } else if (status === 'WARN') {
    text = (needsReview ?? '?') + ' 处 needs-review（只告警，不阻断后续阶段）；' + detail;
  } else {
    text = '告警门禁失败：' + failureDetail(run);
  }

  const metrics: Record<string, number | string> = {};
  if (typeOnly !== null) metrics.typeOnly = typeOnly;
  if (importPath !== null) metrics.importPath = importPath;
  if (needsReview !== null) metrics.needsReview = needsReview;
  if (cannotPair !== null) metrics.cannotPair = cannotPair;
  if (status === 'WARN') metrics.verdict = 'WARN';
  if (ctx.strictDiff) metrics.strictDiff = 'true';

  return {
    status,
    exitCode: run.exitCode,
    summary: text,
    metrics: Object.keys(metrics).length > 0 ? metrics : undefined,
    commands: [run.command],
    notes: [],
    output: run.output,
  };
}

interface FidelitySchemaIssue {
  message: string;
  itemsKey: string;
  fieldKey: string | null;
}

function suggestionField(items: unknown[]): string | null {
  const first = items.find((item) => item !== null && typeof item === 'object' && !Array.isArray(item)) as Record<string, unknown> | undefined;
  if (first === undefined) return null;
  for (const key of ['value', 'text', 'label', 'title']) {
    if (key in first) return key;
  }
  for (const [key, value] of Object.entries(first)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return key;
  }
  return Object.keys(first)[0] ?? null;
}

/**
 * 防假 PASS：verify-fidelity 默认 items=pages/field=text；当 golden 用 result/results 等
 * 数组字段时 totalItems=0，场景键相同就会 NO_ITEMS 通过。这里在 spawn 前做 schema 检查，
 * 要求显式 --fidelity-items/--fidelity-field（或改 golden），否则直接 FAIL。
 */
function fidelitySchemaIssue(ctx: Ctx, goldenRel: string): FidelitySchemaIssue | null {
  let parsed: unknown;
  try {
    parsed = parseJsonValue(readFileSync(resolve(ctx.cwd, goldenRel), 'utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const keyName = opt(ctx, 'fidelity-key') ?? 'scenario';
  const itemsOpt = opt(ctx, 'fidelity-items');
  const fieldOpt = opt(ctx, 'fidelity-field');
  // 显式指定任一项时交给 verify-fidelity 判定（保持既有透传契约；本守卫只抓“默认值误用”）
  if (itemsOpt !== null || fieldOpt !== null) return null;
  const itemsKey = 'pages';
  const fieldKey = 'text';
  const scenarios = parsed.filter((item): item is Record<string, unknown> =>
    item !== null && typeof item === 'object' && !Array.isArray(item));
  if (scenarios.length === 0) return null;
  const arrayKeys = new Set<string>();
  for (const scenario of scenarios) {
    for (const [key, value] of Object.entries(scenario)) {
      if (key !== keyName && Array.isArray(value)) arrayKeys.add(key);
    }
  }
  if (arrayKeys.size === 0) return null;
  const known = [...arrayKeys].sort();
  if (!arrayKeys.has(itemsKey)) {
    const firstKey = known[0];
    const values = scenarios.flatMap((scenario) => {
      const value = scenario[firstKey];
      return Array.isArray(value) ? (value as unknown[]) : [];
    });
    const field = suggestionField(values);
    const fieldHint = field === null ? '' : ' --fidelity-field ' + field;
    return {
      itemsKey: firstKey,
      fieldKey: field,
      message: 'golden 使用数组字段 ' + known.join('/') + '（示例字段 ' + (field ?? '?') + '），' +
        '默认 items=pages/field=text 会 totalItems=0 → NO_ITEMS 假 PASS；请加 --fidelity-items ' +
        firstKey + fieldHint + '（或改 golden）。',
    };
  }
  const itemArrays = scenarios.flatMap((scenario) => {
    const value = scenario[itemsKey];
    return Array.isArray(value) ? (value as unknown[]) : [];
  });
  const firstItem = itemArrays.find((item) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)) as Record<string, unknown> | undefined;
  if (firstItem !== undefined && !(fieldKey in firstItem)) {
    const suggested = suggestionField(itemArrays);
    return {
      itemsKey,
      fieldKey: suggested,
      message: 'golden 的 items=' + itemsKey + ' 条目没有字段 ' + fieldKey +
        (suggested === null ? '' : '（示例字段 ' + suggested + '；请加 --fidelity-field ' + suggested + '）') +
        '；继续会逐项比较空字段/假 PASS。',
    };
  }
  return null;
}

function runFidelity(ctx: Ctx): StageOutcome {
  const caseArg = opt(ctx, 'case') as string;
  const caseAbs = resolve(ctx.cwd, caseArg);
  const golden = join(caseArg, 'golden.json');
  const notes: string[] = [];
  const commands: string[] = [];
  const schemaIssue = fidelitySchemaIssue(ctx, golden);
  if (schemaIssue !== null) {
    return {
      status: 'FAIL',
      exitCode: 1,
      summary: 'FAIL：' + schemaIssue.message,
      metrics: { fidelityPct: 0, totalItems: 0, schemaMismatch: 'true' },
      commands,
      notes,
      output: schemaIssue.message + '\n',
    };
  }
  let actual: string | null = opt(ctx, 'actual');
  let actualLabel = '--actual';
  let replayFallback = false;
  if (actual === null) {
    const caseActual = join(caseArg, 'actual.json');
    const hasCaseActual = isFile(join(caseAbs, 'actual.json'));
    const replayTs = join(caseAbs, 'replay.ts');
    if (ctx.replay && isFile(replayTs)) {
      const replayRun = runChild(ctx, replayTs, []);
      commands.push(replayRun.command);
      const stderrLines = replayRun.stderr.trim() === '' ? 0 : replayRun.stderr.trim().split('\n').length;
      if (stderrLines > 0) {
        notes.push('replay stderr ' + stderrLines + ' 行（只进日志，不参与解析）');
      }
      // 只解析/落盘 stdout：Node 的警告（stderr）不能让重放假 SKIP/假 FAIL
      const replayed = replayRun.exitCode === 0 ? parseJsonValue(replayRun.stdout) : null;
      if (replayRun.exitCode === 0 && replayed !== null) {
        writeFileSync(ctx.replayOut, replayRun.stdout, 'utf8');
        actual = ctx.replayOut;
        actualLabel = 'replay.ts';
        notes.push('先重放 replay.ts → ' + relPath(ctx, ctx.replayOut));
      } else {
        const detail = replayRun.exitCode === 0
          ? '输出不是合法 JSON'
          : failureDetail(replayRun);
        notes.push('重放 replay.ts 失败（' + oneLine(detail, 120) + '），回退 ' + join(caseArg, 'actual.json'));
        if (hasCaseActual) {
          actual = caseActual;
          actualLabel = 'case/actual.json';
          replayFallback = true;
        }
      }
    } else if (hasCaseActual) {
      actual = caseActual;
      actualLabel = 'case/actual.json';
    }
  }
  if (actual === null) {
    return {
      status: 'SKIP',
      exitCode: null,
      summary: '无可用 actual：replay.ts 重放失败，且缺少 ' + join(caseArg, 'actual.json'),
      commands,
      notes,
      output: notes.join('\n') + '\n',
    };
  }
  const args = ['--golden', golden, '--actual', actual, '--json'];
  const fidelityKey = opt(ctx, 'fidelity-key');
  if (fidelityKey !== null) args.push('--key', fidelityKey);
  const fidelityItems = opt(ctx, 'fidelity-items');
  if (fidelityItems !== null) args.push('--items', fidelityItems);
  const fidelityField = opt(ctx, 'fidelity-field');
  if (fidelityField !== null) args.push('--field', fidelityField);
  const run = runChild(ctx, toolPath(ctx, 'fidelity'), args);
  commands.push(run.command);
  const parsed = asObject(parseJsonValue(run.stdout));
  const pct = parsed ? num(parsed.fidelityPct) : null;
  const childPass = parsed !== null && typeof parsed.pass === 'boolean' ? parsed.pass : null;
  const status = statusWithChildPass(run, childPass);
  let text: string;
  let metrics: Record<string, number | string> | undefined;
  if (parsed && pct !== null) {
    const sameItems = num(parsed.sameItems);
    const totalItems = num(parsed.totalItems);
    const sameScenarios = num(parsed.sameScenarios);
    const totalScenarios = num(parsed.totalScenarios);
    const missing = num(parsed.missingScenarios) ??
      asArray(parsed.details).filter((item) => asObject(item)?.status === 'missing').length;
    if (status === 'PASS') {
      text = '保真度 ' + pct + '%（' + (sameItems ?? '?') + '/' + (totalItems ?? '?') + ' 页）' +
        '，场景全等 ' + (sameScenarios ?? '?') + '/' + (totalScenarios ?? '?') +
        '，actual=' + actualLabel + (replayFallback ? '（replay 失败已回退）' : '');
    } else if (missing > 0) {
      // FAIL 时不能显示「保真度 100%」：缺场景是独立失败原因
      text = 'FAIL：缺失 ' + missing + ' 场景（已匹配项逐项 ' + pct + '%）' +
        '，actual=' + actualLabel;
    } else {
      text = 'FAIL：保真度 ' + pct + '%（' + (sameItems ?? '?') + '/' + (totalItems ?? '?') + ' 页）' +
        '，场景全等 ' + (sameScenarios ?? '?') + '/' + (totalScenarios ?? '?') +
        '，actual=' + actualLabel + (replayFallback ? '（replay 失败已回退）' : '');
    }
    metrics = {
      fidelityPct: pct,
      sameItems: sameItems ?? 0,
      totalItems: totalItems ?? 0,
      actualSource: actualLabel,
    };
    if (missing > 0) metrics.missingScenarios = missing;
    if (replayFallback) metrics.replayFallback = 'true';
  } else {
    text = status === 'PASS'
      ? '保真度门禁通过（未解析到摘要，见日志）'
      : '保真度未达标：' + failureDetail(run);
  }
  return { status, exitCode: run.exitCode, summary: text, metrics, commands, notes, output: run.output };
}

// ---------------------------------------------------------------------------
// lint/reach FAIL 时自动 explain-errors：只补充定位信息，不改变门禁 PASS/FAIL
// ---------------------------------------------------------------------------

interface ExplainEntry {
  rule: string;
  file: string;
  line: number | null;
  message: string | null;
  level: string | null;
}

/** 挑 explain-errors 的输入：优先把子工具 JSON 里的 errors 落成 <logs>/<stage>-errors.json；否则用已有阶段日志 */
function explainLogFor(ctx: Ctx, stageName: StageName, parsed: Record<string, unknown> | null): string | null {
  if (parsed !== null && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    const path = join(ctx.logsDir, stageName + '-errors.json');
    try {
      writeFileSync(path, JSON.stringify(parsed.errors, null, 2) + '\n', 'utf8');
      return path;
    } catch {
      // 写不进就退回阶段日志
    }
  }
  const stageLog = join(ctx.logsDir, stageName + '.log');
  if (isFile(stageLog)) return stageLog;
  return null;
}

function attachExplain(ctx: Ctx, stageName: StageName, outcome: StageOutcome, parsed: Record<string, unknown> | null): void {
  if (!ctx.explain || outcome.status !== 'FAIL') return;
  const logPath = explainLogFor(ctx, stageName, parsed);
  const metrics = outcome.metrics ?? {};
  if (logPath === null) {
    outcome.metrics = { ...metrics, explain: { ok: false, max: ctx.explainMax, reason: '未找到阶段日志/错误 JSON，跳过 explain' } };
    outcome.extraLines = [...(outcome.extraLines ?? []), '      ↳ explain 跳过：未找到可解析日志（不改变门禁结论）'];
    outcome.notes.push('explain 跳过：未找到可解析日志');
    return;
  }
  const project = opt(ctx, 'project') ?? '';
  const rootAbs = resolve(ctx.cwd, project, ctx.etsSrc);
  const run = runChild(ctx, join(ctx.cliDir, 'explain-errors.ts'), [
    '--log', logPath,
    '--root', rootAbs,
    '--max', String(ctx.explainMax),
    '--json',
  ]);
  outcome.commands.push(run.command);
  const explainLog = relPath(ctx, logPath);
  const report = asObject(parseJsonValue(run.stdout));
  if (run.exitCode !== 0 || report === null || !Array.isArray(report.errors)) {
    outcome.metrics = {
      ...metrics,
      explain: {
        ok: false,
        max: ctx.explainMax,
        log: explainLog,
        error: oneLine(run.stderr.trim() !== '' ? run.stderr : run.stdout, 160),
      },
    };
    outcome.extraLines = [...(outcome.extraLines ?? []), '      ↳ explain WARN：explain-errors 未成功（见 ' + explainLog + '）'];
    outcome.notes.push('explain 自身失败，只记 WARN，不改变门禁结论');
    return;
  }
  const all = report.errors as unknown[];
  const total = num(report.total) ?? all.length;
  const entries: ExplainEntry[] = [];
  for (const item of all.slice(0, ctx.explainMax)) {
    const record = asObject(item);
    if (record === null) continue;
    const rule = String(record.rule ?? record.code ?? '?');
    const file = String(record.sourcePath ?? record.file ?? '?');
    const line = num(record.line);
    const message = typeof record.message === 'string' ? record.message : null;
    const level = typeof record.level === 'string' ? record.level : null;
    entries.push({ rule, file, line, message, level });
  }
  outcome.metrics = {
    ...metrics,
    explain: {
      ok: true,
      total,
      max: ctx.explainMax,
      log: explainLog,
      rules: Array.isArray(report.rules) ? report.rules.slice(0, ctx.explainMax) : [],
      top: entries,
    },
  };
  const lines = entries.slice(0, 3).map((entry) => {
    const location = entry.line === null ? entry.file : entry.file + ':' + entry.line;
    return '      ↳ ' + entry.rule + '  ' + location + (entry.message !== null ? '  ' + oneLine(entry.message, 90) : '');
  });
  if (lines.length === 0) lines.push('      ↳ explain：0 条错误（见 ' + explainLog + '）');
  outcome.extraLines = lines;
  outcome.notes.push('explain：' + total + ' 条错误（top ' + entries.length + '，--explain-max ' + ctx.explainMax + '）');
}

function runLint(ctx: Ctx): StageOutcome {
  const project = opt(ctx, 'project') as string;
  const args = ['--project', project, '--sdk', ctx.sdk, '--hvigor', ctx.hvigor, '--json'];
  const run = runChild(ctx, toolPath(ctx, 'lint'), args);
  const parsed = asObject(parseJsonValue(run.stdout));
  const childPass = parsed !== null && typeof parsed.pass === 'boolean' ? parsed.pass : null;
  const jsonErrors = parsed ? num(parsed.arktsErrors) : null;
  const warnErrors = parsed ? num(parsed.warnArktsErrors) : null;
  // 中文标签解析保留作兜底（旧版子工具没有 --json 时）
  const errors = jsonErrors ?? matchInt(run.output, /ArkTS 错误数:\s*(\d+)/);
  const status = statusWithChildPass(run, childPass);
  let text: string;
  let metrics: Record<string, unknown> | undefined;
  if (errors !== null) {
    text = 'ArkTS 错误 ' + errors + (warnErrors !== null && warnErrors > 0 ? '（其中 WARN 级 ' + warnErrors + '）' : '');
    metrics = { arktsErrors: errors };
    if (warnErrors !== null && warnErrors > 0) metrics.warnArktsErrors = warnErrors;
  } else if (status === 'PASS') {
    text = '构建通过（未解析到错误数，见日志）';
  } else {
    text = '编译失败：' + failureDetail(run);
  }
  const outcome: StageOutcome = { status, exitCode: run.exitCode, summary: text, metrics, commands: [run.command], notes: [], output: run.output };
  attachExplain(ctx, 'lint', outcome, parsed);
  return outcome;
}

function runReach(ctx: Ctx): StageOutcome {
  const project = opt(ctx, 'project') as string;
  const args = [
    '--project', project,
    '--src', ctx.etsSrc,
    '--entry', ctx.entry,
    '--sdk', ctx.sdk,
    '--hvigor', ctx.hvigor,
  ];
  args.push('--json');
  const run = runChild(ctx, toolPath(ctx, 'reach'), args);
  const parsed = asObject(parseJsonValue(run.stdout));
  const childPass = parsed !== null && typeof parsed.pass === 'boolean' ? parsed.pass : null;
  const jsonModules = parsed ? num(parsed.probeModules) : null;
  const jsonErrors = parsed ? num(parsed.arktsErrors) : null;
  const warnErrors = parsed ? num(parsed.warnArktsErrors) : null;
  const modules = jsonModules ?? matchInt(run.output, /探针模块数:\s*(\d+)/);
  const errors = jsonErrors ?? matchInt(run.output, /ArkTS 错误数:\s*(\d+)/);
  const status = statusWithChildPass(run, childPass);
  let text: string;
  let metrics: Record<string, unknown> | undefined;
  if (modules !== null || errors !== null) {
    text = '探针模块 ' + (modules ?? '?') + '，ArkTS 错误 ' + (errors ?? '?') +
      (warnErrors !== null && warnErrors > 0 ? '（其中 WARN 级 ' + warnErrors + '）' : '');
    metrics = {};
    if (modules !== null) metrics.probeModules = modules;
    if (errors !== null) metrics.arktsErrors = errors;
    if (warnErrors !== null && warnErrors > 0) metrics.warnArktsErrors = warnErrors;
  } else if (status === 'PASS') {
    text = '全量可达检查通过（未解析到摘要，见日志）';
  } else {
    text = '全量可达检查失败：' + failureDetail(run);
  }
  const outcome: StageOutcome = { status, exitCode: run.exitCode, summary: text, metrics, commands: [run.command], notes: [], output: run.output };
  attachExplain(ctx, 'reach', outcome, parsed);
  return outcome;
}

function runBuild(ctx: Ctx): StageOutcome {
  const project = opt(ctx, 'project') as string;
  const args = [
    '--project', project,
    '--mode', ctx.mode,
    '--sdk', ctx.sdk,
    '--hvigor', ctx.hvigor,
  ];
  const run = runChild(ctx, toolPath(ctx, 'build'), args);
  const status = statusOf(run);
  const success = /BUILD SUCCESSFUL/.test(run.stdout);
  let text: string;
  if (status === 'PASS') {
    text = success ? 'BUILD SUCCESSFUL' : '构建完成（未匹配到 BUILD SUCCESSFUL，见日志）';
  } else {
    text = '构建失败：' + failureDetail(run);
  }
  return outcomeFromRun(run, text);
}

function runDevice(ctx: Ctx): StageOutcome {
  const logFile = join(ctx.logsDir, 'device-test.log');
  const args = ['--target', ctx.device, '--json', '--log', logFile];
  if (ctx.hdc !== '') args.push('--hdc', ctx.hdc);
  if (ctx.deviceTimeoutMs !== null) args.push('--timeout', String(ctx.deviceTimeoutMs));
  const installMode = ctx.signedHap !== '';
  if (!installMode) {
    args.push('--check');
  } else {
    args.push(
      '--hap', ctx.signedHap,
      '--install',
      '--bundle', ctx.bundle,
      '--ability', ctx.ability,
      '--screenshot', join(ctx.logsDir, 'device.jpeg'),
    );
  }
  const run = runChild(ctx, toolPath(ctx, 'device'), args);
  const status = statusOf(run);
  const parsed = asObject(parseJsonValue(run.stdout));
  const metrics: Record<string, unknown> = {
    target: ctx.device,
    mode: installMode ? 'install' : 'check-only',
  };
  let checkModel: string | null = null;
  if (parsed !== null) {
    const check = asObject(parsed.check);
    if (check !== null) {
      metrics.checkOk = check.ok === true;
      if (typeof check.message === 'string') metrics.checkMessage = oneLine(check.message, 120);
      if (typeof check.model === 'string') checkModel = check.model;
    }
    const install = asObject(parsed.install);
    if (install !== null && typeof install.status === 'string') metrics.installStatus = install.status;
    const launch = asObject(parsed.launch);
    if (launch !== null && typeof launch.status === 'string') metrics.launchStatus = launch.status;
    const screenshot = asObject(parsed.screenshot);
    if (screenshot !== null) {
      if (typeof screenshot.status === 'string') metrics.screenshotStatus = screenshot.status;
      if (typeof screenshot.path === 'string') metrics.screenshotPath = screenshot.path;
    }
    if (typeof parsed.logPath === 'string') metrics.deviceLog = parsed.logPath;
  }
  let text: string;
  if (status === 'PASS') {
    if (!installMode) {
      text = 'device check OK（' + ctx.device + (checkModel !== null ? '，' + checkModel : '') + '）';
    } else {
      const launchStatus = typeof metrics.launchStatus === 'string' ? metrics.launchStatus : '?';
      const shotStatus = typeof metrics.screenshotStatus === 'string' ? metrics.screenshotStatus : '?';
      text = 'install OK（' + ctx.bundle + '/' + ctx.ability + '）+ launch ' + launchStatus + ' + 截图 ' + shotStatus;
    }
  } else if (run.exitCode === EXIT_USAGE) {
    text = 'device-test 用法/前置错误：' + failureDetail(run) + '（检查 --hdc/$HDC/SDK toolchains/hdc 是否可用）';
  } else {
    text = 'device-test 失败：' + failureDetail(run);
  }
  return { status, exitCode: run.exitCode, summary: text, metrics, commands: [run.command], notes: [], output: run.output };
}

function runAutofix(ctx: Ctx): StageOutcome {
  const tool = join(ctx.cliDir, STAGE_TOOL.autofix + '.ts');
  if (!isFile(tool)) {
    return {
      status: 'FAIL',
      exitCode: null,
      summary: 'cli/arkts-fix.ts 不存在（--autofix 已启用；确认工具已落地或去掉 --autofix）',
      commands: [],
      notes: ['--autofix 需要 cli/arkts-fix.ts：' + tool],
      output: '',
    };
  }
  const adapted = opt(ctx, 'adapted') as string;
  const args = ['--src', adapted, '--out', ctx.autofixOut, '--json', '--report', ctx.autofixReport];
  const run = runChild(ctx, tool, args);
  const report = asObject(readJsonFile(ctx.autofixReport)) ?? asObject(parseJsonValue(run.stdout));
  const totals = report !== null ? asObject(report.totals) : null;
  const rulesRaw = report !== null ? asObject(report.rules) : null;
  const rules = rulesRaw !== null ? Object.keys(rulesRaw).length : null;
  const transforms = totals !== null ? num(totals.transforms) : null;
  const changed = totals !== null ? num(totals.changed) : null;
  const skips = totals !== null ? num(totals.skips) : null;
  const status = statusOf(run);
  let text: string;
  if (status === 'FAIL') {
    text = 'arkts-fix 失败：' + failureDetail(run) +
      (run.exitCode === EXIT_USAGE ? '（检查 arkts-fix 的 --src/--out；默认 <logs>/autofix）' : '');
  } else if (transforms === null) {
    text = 'arkts-fix 成功但未读到报告（' + relPath(ctx, ctx.autofixReport) + '）';
  } else if (transforms === 0) {
    text = '0 transforms（直接用 adapt 产物，不复制）；（仅 diff；lint/reach/build 仍按 --project）';
  } else {
    text = '修复 ' + transforms + ' 处（rules ' + (rules ?? '?') + ' / changed ' + (changed ?? '?') +
      ' / skips ' + (skips ?? 0) + '）→ ' + relPath(ctx, ctx.autofixOut) +
      '；（仅 diff；lint/reach/build 仍按 --project）';
  }
  const metrics: Record<string, unknown> = {};
  if (rules !== null) metrics.rules = rules;
  if (transforms !== null) metrics.transforms = transforms;
  if (changed !== null) metrics.changed = changed;
  if (skips !== null) metrics.skips = skips;
  // 诚实标注：fixed 目录只影响 diff；lint/reach/build 仍编译 --project
  metrics.appliedToGates = false;
  metrics.gatesSource = 'project';
  if (status === 'PASS' && transforms !== null) {
    if (transforms > 0) ctx.fixedDir = ctx.autofixOut;
    metrics.fixedDir = relPath(ctx, ctx.fixedDir ?? resolve(ctx.cwd, adapted));
  }
  return {
    status,
    exitCode: run.exitCode,
    summary: text,
    metrics: Object.keys(metrics).length > 0 ? metrics : undefined,
    commands: [run.command],
    notes: [],
    output: run.output,
  };
}

const STAGE_RUN: Record<StageName, (ctx: Ctx) => StageOutcome> = {
  analyze: runAnalyze,
  adapt: runAdapt,
  autofix: runAutofix,
  diff: runDiff,
  fidelity: runFidelity,
  lint: runLint,
  reach: runReach,
  build: runBuild,
  device: runDevice,
};

// ---------------------------------------------------------------------------
// 执行与报告
// ---------------------------------------------------------------------------

function composeLog(ctx: Ctx, stageName: StageName, outcome: StageOutcome, durationMs: number): string {
  const lines: string[] = [
    '# apk2hap 阶段: ' + stageName + '（' + STAGE_TITLE[stageName] + '）',
    '# 状态: ' + outcome.status,
  ];
  for (const command of outcome.commands) lines.push('# 命令: ' + command);
  lines.push('# cwd: ' + ctx.cwd);
  lines.push('# 退出码: ' + (outcome.exitCode === null ? '-' : String(outcome.exitCode)));
  lines.push('# 耗时: ' + durationMs + 'ms');
  for (const note of outcome.notes) lines.push('# ' + note);
  const body = outcome.output;
  const tail = body === '' || body.endsWith('\n') ? '' : '\n';
  return lines.join('\n') + '\n---\n' + body + tail;
}

function writeLog(logPath: string, content: string): void {
  try {
    writeFileSync(logPath, content, 'utf8');
  } catch (error) {
    console.error('port: 无法写入日志 ' + logPath + '：' + errorMessage(error));
    process.exit(EXIT_USAGE);
  }
}

function executeStage(ctx: Ctx, stageName: StageName): StageResult {
  const logPath = join(ctx.logsDir, stageName + '.log');
  const skipReason = STAGE_PREREQ[stageName](ctx);
  if (skipReason !== null) {
    writeLog(logPath, [
      '# apk2hap 阶段: ' + stageName + '（' + STAGE_TITLE[stageName] + '）',
      '# 状态: SKIP',
      '# 原因: ' + skipReason,
      '# 命令: 未执行',
      '',
    ].join('\n'));
    return {
      name: stageName,
      status: 'SKIP',
      exitCode: null,
      durationMs: 0,
      summary: skipReason,
      logPath: relPath(ctx, logPath),
    };
  }
  const startedAt = Date.now();
  let outcome: StageOutcome;
  try {
    outcome = STAGE_RUN[stageName](ctx);
  } catch (error) {
    outcome = {
      status: 'FAIL',
      exitCode: null,
      summary: '编排器异常：' + errorMessage(error),
      commands: [],
      notes: [],
      output: '# 编排器异常\n' + (error instanceof Error && error.stack ? error.stack : errorMessage(error)) + '\n',
    };
  }
  const durationMs = Date.now() - startedAt;
  writeLog(logPath, composeLog(ctx, stageName, outcome, durationMs));
  const result: StageResult = {
    name: stageName,
    status: outcome.status,
    exitCode: outcome.exitCode,
    durationMs,
    summary: oneLine(outcome.summary, 400),
    logPath: relPath(ctx, logPath),
  };
  if (outcome.metrics && Object.keys(outcome.metrics).length > 0) result.metrics = outcome.metrics;
  if (outcome.extraLines !== undefined && outcome.extraLines.length > 0) result.extraLines = outcome.extraLines;
  return result;
}

function formatDuration(durationMs: number): string {
  return (durationMs / 1000).toFixed(2) + 's';
}

function formatStageLine(result: StageResult): string {
  const parts: string[] = [result.status.padEnd(4), result.name.padEnd(8), oneLine(result.summary, 150)];
  if (result.exitCode !== null && result.exitCode !== 0) parts.push('[exit ' + result.exitCode + ']');
  if (result.status !== 'SKIP') parts.push(formatDuration(result.durationMs));
  parts.push(result.logPath);
  return parts.join('  ').replace(/\s+$/, '');
}

function countByStatus(results: StageResult[], status: StageStatus): number {
  return results.filter((result) => result.status === status).length;
}

function buildReport(ctx: Ctx, results: StageResult[], remaining: StageName[], stoppedEarly: boolean) {
  const counts = {
    pass: countByStatus(results, 'PASS'),
    warn: countByStatus(results, 'WARN'),
    fail: countByStatus(results, 'FAIL'),
    skip: countByStatus(results, 'SKIP'),
  };
  // WARN 只告警：不改变 pass 真值（PASS/WARN 都算通过；SKIP 不算通过）
  const pass = counts.fail === 0 && counts.skip === 0 && counts.pass + counts.warn > 0;
  return {
    stages: results,
    pass,
    counts,
    requested: ctx.stages,
    stoppedEarly,
    remaining,
  };
}

interface TranscriptionResult {
  enabled: true;
  taskPath: string;
  promptPath: string;
  counts: { auto: number; agent: number; blocked: number; agentSlots: number };
}

function transcriptionFail(message: string): never {
  console.error('port: 转录任务生成失败（fail-closed）：' + message);
  process.exit(EXIT_FAIL);
}

function runTranscription(ctx: Ctx): TranscriptionResult {
  const closureRaw = ctx.adaptSrc ?? opt(ctx, 'src');
  if (closureRaw === null || closureRaw === '') {
    transcriptionFail('缺少 --src/--adapt-src（transcribe-pack 需要 closure/源码目录）');
  }
  const closure = resolve(ctx.cwd, closureRaw);
  if (!isDirectory(closure)) {
    transcriptionFail('closure/源码目录不存在：' + closureRaw);
  }
  const tool = join(ctx.cliDir, 'transcribe-pack.ts');
  if (!isFile(tool)) {
    transcriptionFail('缺少 cli/transcribe-pack.ts：' + tool);
  }
  const args = ['--closure', closure, '--out', ctx.transcribeOut, '--json'];
  const project = opt(ctx, 'project');
  if (project !== null) args.push('--harmony-project', resolve(ctx.cwd, project));
  if (ctx.sdk !== '') args.push('--sdk', ctx.sdk);
  const caseArg = opt(ctx, 'case');
  if (caseArg !== null) {
    const golden = resolve(ctx.cwd, caseArg, 'golden.json');
    if (isFile(golden)) args.push('--golden', golden);
  }
  const run = runChild(ctx, tool, args);
  const task = asObject(parseJsonValue(run.stdout));
  if (run.exitCode !== 0 || task === null) {
    transcriptionFail('transcribe-pack 退出码 ' + String(run.exitCode) + '：' + failureDetail(run));
  }
  const editPlan = asObject(task.editPlan);
  const countsRaw = editPlan !== null ? asObject(editPlan.counts) : null;
  if (countsRaw === null) {
    transcriptionFail('transcribe-pack 输出缺少 editPlan.counts');
  }
  const taskPath = join(ctx.transcribeOut, 'transcription-task.json');
  const promptPath = join(ctx.transcribeOut, 'prompt.md');
  if (!isFile(taskPath) || !isFile(promptPath)) {
    transcriptionFail('transcribe-pack 未生成任务包：' + taskPath + ' / ' + promptPath);
  }
  return {
    enabled: true,
    taskPath: relPath(ctx, taskPath),
    promptPath: relPath(ctx, promptPath),
    counts: {
      auto: num(countsRaw.auto) ?? 0,
      agent: num(countsRaw.agent) ?? 0,
      blocked: num(countsRaw.blocked) ?? 0,
      agentSlots: num(countsRaw.agentSlots) ?? 0,
    },
  };
}

function writeReport(reportPath: string, report: unknown): void {
  try {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  } catch (error) {
    console.error('port: 无法写入报告 ' + reportPath + '：' + errorMessage(error));
    process.exit(EXIT_USAGE);
  }
}

// ---------------------------------------------------------------------------
// 前置闸门：L1 栈判定（fail-closed；契约 docs/contracts/gate-exit-codes.md）
//
// 只在入口处判定一次：import 判定器的函数（不 fork 子进程），用 0/2/5/6 决定是否
// 允许进入阶段编排。route 非 0 时后续阶段一律不跑，退出码原样透出。
// 判定输入解析：--stack-input（覆盖） > --src；两者都没有 = 输入不合法 exit 2。
// --gate-mode strict（默认）行为/退出码/产物都不变；confirm 额外写 decision-request.json。
// ---------------------------------------------------------------------------

interface StackGateOutcome {
  enabled: boolean;
  skipped: boolean;
  exitCode: number | null;
  pass: boolean;
  /** 人类摘要行：通过时进 stdout 摘要，失败时逐行进 stderr */
  lines: string[];
  /** 报告 JSON 的 stackGate 字段（仅闸门真正执行时写入） */
  summary: Record<string, unknown>;
}

function gateWrite(path: string, content: string): string | null {
  try {
    writeFileSync(path, content, 'utf8');
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

function gateCandidateNames(verdict: {
  projectRoute: { ambiguous: { candidates: Array<{ route: string }> } };
  moduleRoutes: Array<{ ambiguous: { candidates: Array<{ route: string }> } }>;
}): string[] {
  const names: string[] = [];
  for (const candidate of verdict.projectRoute.ambiguous.candidates) names.push(candidate.route);
  for (const moduleRoute of verdict.moduleRoutes) {
    for (const candidate of moduleRoute.ambiguous.candidates) names.push(candidate.route);
  }
  return [...new Set(names)];
}

/** confirm 模式的建议动作与所需输入（映射见 Lead 2026-11-22 裁定，不写 agent 看不懂的话）。 */
function recommendFor(
  exitCode: number,
  kind: string,
  moduleRouteCount: number,
  candidates: string[],
  blockerCount: number,
  decision: 'pending' | 'advisory',
): { action: string; inputs: string[] } {
  if (decision === 'advisory') {
    return {
      action: '继续执行；但需登记各 blocker 的处置（放弃/替换/手工移植）',
      inputs: blockerCount > 0 ? ['blockers 逐模块处置（放弃/替换/手工移植）'] : [],
    };
  }
  if (exitCode === EXIT_STACK_EXTERNAL) {
    return {
      action: '不要在 port 内硬转，按 handoff 包去对应工具链',
      inputs: ['handoff.json 的全部 limits 已读'],
    };
  }
  if (exitCode === EXIT_STACK_TERMINAL) {
    return { action: '本次无可迁移部分，终止', inputs: [] };
  }
  if (kind === 'unknown') {
    return {
      action: '补输入：源码根或 APK 路径，或用 REA 反编译后以 --root 重跑',
      inputs: ['--root <含 settings.gradle 或 pubspec.yaml 的目录>'],
    };
  }
  if (moduleRouteCount === 0) {
    return {
      action: '修正 settings.gradle 的 include，或用 --include 指定模块',
      inputs: ['settings.gradle include 非空', '--include <module>'],
    };
  }
  if (candidates.length > 0) {
    return {
      action: '人工选定路线后以 --stack-input 指向可判定树，或按候选逐一验证',
      inputs: candidates.slice(),
    };
  }
  return { action: '补输入或人工确认判定结论后重跑', inputs: ['--root <可判定的源码树>'] };
}

async function runStackGate(ctx: Ctx): Promise<StackGateOutcome> {
  const skipNote = '已跳过栈判定闸门（--skip-stack-gate，仅用于调试；默认必须开启）';
  if (ctx.skipStackGate) {
    console.error('port: ' + skipNote);
    return { enabled: false, skipped: true, exitCode: null, pass: true, lines: [skipNote], summary: { enabled: false, skipped: true, reason: skipNote } };
  }
  // 判定输入解析顺序（Lead 裁决 2026-11-21）：
  //   --stack-input（可选覆盖：判 APK 或另一个工程树） > --src（默认） > 都没有 = 输入不合法 → exit 2。
  // 默认判 --src 是为了让闸门默认生效：忘记传参不能变成「闸门未执行」的静默绕过。
  const overrideRaw = ctx.stackInput;
  const srcRaw = opt(ctx, 'src');
  const inputRaw = overrideRaw ?? srcRaw;
  const inputSource = overrideRaw !== null ? '--stack-input' : '--src';
  if (inputRaw === null) {
    const lines = ['栈判定失败：输入不合法（exit 2），缺少 --src/--stack-input，无法判定输入类型'];
    for (const line of lines) console.error('port: ' + line);
    return {
      enabled: true,
      skipped: false,
      exitCode: EXIT_USAGE,
      pass: false,
      lines,
      summary: { enabled: true, skipped: false, pass: false, root: null, exitCode: EXIT_USAGE, inputSource: null, reason: '缺少 --src/--stack-input' },
    };
  }
  const rootAbs = resolve(ctx.cwd, inputRaw);
  let detectModule: typeof import('../inventory/detect-stack.ts');
  try {
    detectModule = await import('../inventory/detect-stack.ts');
  } catch (error) {
    const reason = '无法加载判定器 src/inventory/detect-stack.ts：' + errorMessage(error);
    console.error('port: 栈判定失败（fail-closed）：' + reason);
    return {
      enabled: true,
      skipped: false,
      exitCode: EXIT_FAIL,
      pass: false,
      lines: ['栈判定失败（fail-closed）：' + reason],
      summary: { enabled: true, skipped: false, pass: false, root: inputRaw, inputSource, exitCode: EXIT_FAIL, reason },
    };
  }
  const result = detectModule.detectStack({ root: rootAbs });
  const stackDir = join(ctx.logsDir, 'stack');
  const persisted = detectModule.persistResult(result, stackDir);
  // 判定完成但写产物失败：按 gate-exit-codes §2.4 的 1 处理（同样 fail-closed）
  const exitCode = persisted.error !== null ? EXIT_FAIL : result.exitCode;
  const pass = exitCode === 0;
  const verdict = result.verdict;
  // 把 detect 的 scope 交给 analyze：扫描范围的唯一真相在这里，analyze 不重新解析 settings.gradle。
  if (verdict !== null) {
    ctx.stackScope = {
      root: rootAbs,
      modules: verdict.scope.modules
        .filter((module) => module.exists !== false)
        .map((module) => ({ name: module.name, path: module.path })),
      residual: verdict.residual.modules.slice(),
      excluded: verdict.scope.excluded.map((entry) => entry.path),
    };
  }
  const human = verdict === null ? result.human : detectModule.humanSummary(verdict, result.exitCode, result.handoff);
  const logPath = join(ctx.logsDir, 'stack-gate.log');
  const logBody = [
    '# apk2hap 前置闸门: 栈判定（L1 detect-stack）',
    '# 输入: ' + rootAbs,
    '# 退出码: ' + exitCode,
    '',
    human,
  ].join('\n');
  const logError = gateWrite(logPath, logBody.endsWith('\n') ? logBody : logBody + '\n');

  const candidates = verdict === null ? [] : gateCandidateNames(verdict);
  const handoffRel = verdict !== null && verdict.handoffPack !== null ? verdict.handoffPack.path : null;
  const handoffAbs = handoffRel === null ? null : (isAbsolute(handoffRel) ? handoffRel : resolve(ctx.cwd, handoffRel));

  const lines: string[] = [];
  if (exitCode === 0) {
    const route = verdict === null ? '?' : String(verdict.projectRoute.route);
    const confidence = verdict === null ? '?' : verdict.projectRoute.confidence;
    const kind = verdict === null ? '?' : verdict.kind;
    lines.push('栈判定通过：route=' + route + '（kind=' + kind + '，confidence=' + confidence + '，输入=' + rootAbs + '）');
  } else if (exitCode === 2) {
    lines.push('栈判定失败：无法判定输入类型（exit 2）');
    lines.push('  requiresHuman: ' + (verdict === null ? 'true' : String(verdict.projectRoute.requiresHuman)));
    lines.push('  candidates: ' + (candidates.length > 0 ? candidates.join(', ') : '(none)'));
    if (result.rejection !== null) lines.push('  原因: ' + result.rejection.code + ' — ' + result.rejection.message);
    else if (verdict !== null) lines.push('  原因: projectRoute.route=null（confidence=' + verdict.projectRoute.confidence + '）');
    lines.push('  判定产物: ' + relPath(ctx, logPath));
  } else if (exitCode === EXIT_STACK_EXTERNAL) {
    lines.push('栈判定失败：存在 external 路线（exit 5），port 拒绝执行转写阶段');
    lines.push('  route: ' + (result.handoff === null ? '(unknown)' : result.handoff.route.id));
    lines.push('  handoff-pack: ' + (handoffAbs === null ? '(未写入)' : handoffAbs));
    for (const limit of (result.handoff === null ? [] : result.handoff.limits.slice(0, 3))) {
      lines.push('  limits: ' + limit.text);
    }
    lines.push('  判定产物: ' + relPath(ctx, logPath));
  } else if (exitCode === EXIT_STACK_TERMINAL) {
    lines.push('栈判定失败：本次无任何可迁移部分（exit 6），port 拒绝执行');
    for (const blocker of (verdict === null ? [] : verdict.blockers)) {
      lines.push('  blocker: ' + blocker.module + ' — ' + blocker.reason);
    }
    lines.push('  判定产物: ' + relPath(ctx, logPath));
  } else {
    lines.push('栈判定失败：判定器执行失败（exit ' + exitCode + '）' +
      (result.failure === null ? '' : '：' + result.failure.code + ' — ' + result.failure.message) +
      (persisted.error === null ? '' : '；写产物失败：' + persisted.error));
  }

  const summary: Record<string, unknown> = {
    enabled: true,
    skipped: false,
    pass,
    root: relPath(ctx, rootAbs),
    inputSource,
    exitCode,
    kind: verdict === null ? null : verdict.kind,
    route: verdict === null ? null : verdict.projectRoute.route,
    confidence: verdict === null ? null : verdict.projectRoute.confidence,
    requiresHuman: verdict === null ? null : verdict.projectRoute.requiresHuman,
    candidates,
    blockers: verdict === null ? [] : verdict.blockers.map((blocker) => blocker.module),
    handoffPath: handoffAbs === null ? null : relPath(ctx, handoffAbs),
    verdictPath: verdict === null ? null : relPath(ctx, join(stackDir, 'verdict.json')),
    logPath: relPath(ctx, logPath),
  };
  if (result.rejection !== null) summary.rejection = result.rejection.code;
  if (result.failure !== null) summary.failure = result.failure.code;
  if (logError !== null) summary.logError = logError;
  const jsonPath = join(ctx.logsDir, 'stack-gate.json');
  const jsonError = gateWrite(jsonPath, JSON.stringify(summary, null, 2) + '\n');
  if (jsonError !== null) console.error('port: 无法写入 ' + jsonPath + '：' + jsonError);
  if (!pass) {
    for (const line of lines) console.error('port: ' + line);
    console.error('port: 栈判定闸门 fail-closed：后续阶段一律不执行');
  }

  // 半自动门禁（B 方案，Lead 2026-11-22）：confirm 模式写机器可读决策请求。
  // 2/5/6（pending）与 0+blockers（advisory）才写；strict 模式完全不产生该文件（顺手清掉旧文件）。
  const requestPath = join(stackDir, 'decision-request.json');
  if (ctx.gateMode === 'strict') {
    try {
      unlinkSync(requestPath);
    } catch {
      // 不存在就不用删
    }
  } else {
    const gateBlockers = verdict === null ? [] : verdict.blockers;
    const advisory = pass && gateBlockers.length > 0;
    const pending = !pass && (exitCode === EXIT_USAGE || exitCode === EXIT_STACK_EXTERNAL || exitCode === EXIT_STACK_TERMINAL);
    if (advisory || pending) {
      const kind = verdict === null ? 'unknown' : verdict.kind;
      const confidence = verdict === null ? 'low' : verdict.projectRoute.confidence;
      const projectRoute = verdict === null ? null : verdict.projectRoute.route;
      const requiresHuman = verdict === null ? true : verdict.projectRoute.requiresHuman;
      const blockerList = gateBlockers.map((blocker) => ({ module: blocker.module, route: blocker.route, reason: blocker.reason }));
      const residualModules = verdict === null ? [] : verdict.residual.modules.slice();
      const decision: 'pending' | 'advisory' = advisory ? 'advisory' : 'pending';
      const mapped = recommendFor(
        exitCode,
        kind,
        verdict === null ? 0 : verdict.moduleRoutes.length,
        candidates,
        blockerList.length,
        decision,
      );
      const request = {
        schema: 1,
        createdAt: new Date().toISOString(),
        decision,
        exitCode,
        input: { root: rootAbs, inputSource },
        verdict: { kind, confidence, projectRoute, requiresHuman, candidates, blockers: blockerList, residual: residualModules },
        recommendedAction: mapped.action,
        requiredInputs: mapped.inputs,
        handoffPath: handoffRel,
      };
      const writeError = gateWrite(requestPath, JSON.stringify(request, null, 2) + '\n');
      if (writeError !== null) {
        const line = '无法写入决策请求 ' + relPath(ctx, requestPath) + '：' + writeError + '（按 exit 1 处理）';
        console.error('port: ' + line);
        lines.push(line);
        summary.decisionRequest = relPath(ctx, requestPath);
        summary.decisionRequestError = writeError;
        return { enabled: true, skipped: false, exitCode: EXIT_FAIL, pass: false, lines, summary };
      }
      summary.decisionRequest = relPath(ctx, requestPath);
      summary.decision = decision;
      if (advisory) {
        console.error('port: 提示：有 ' + gateBlockers.length + ' 个阻塞模块，见 ' + relPath(ctx, requestPath));
      } else {
        console.error('port: 需要决策：' + mapped.action + '（见 ' + relPath(ctx, requestPath) + '）');
      }
    }
  }
  return { enabled: true, skipped: false, exitCode, pass, lines, summary };
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const raw = parseCliArgs(process.argv.slice(2));
  if (raw.help) {
    console.log(USAGE);
    process.exit(EXIT_PASS);
  }

  const selfPath = fileURLToPath(import.meta.url);
  const repoRoot = codeRoot();
  const cliDir = join(repoRoot, 'cli');
  const cwd = process.cwd();
  const device = optional(raw, 'device') ?? '';
  const signedHap = optional(raw, 'signed-hap') ?? '';
  const bundle = optional(raw, 'bundle') ?? '';
  const ability = optional(raw, 'ability') ?? 'EntryAbility';
  const hdc = optional(raw, 'hdc') ?? '';

  // device 阶段默认不启用：相关参数离开 --device 就没有意义，直接 fail-closed
  if (device === '') {
    const orphan: string[] = [];
    if (raw['signed-hap'] !== undefined) orphan.push('--signed-hap');
    if (raw.bundle !== undefined) orphan.push('--bundle');
    if (raw.ability !== undefined) orphan.push('--ability');
    if (raw.hdc !== undefined) orphan.push('--hdc');
    if (raw['device-timeout'] !== undefined) orphan.push('--device-timeout');
    if (orphan.length > 0) {
      failUsage(orphan.join('/') + ' 需要 --device <ip:port>（device 阶段默认不启用）');
    }
  }
  if (signedHap !== '' && bundle === '') {
    failUsage('--signed-hap（install+launch）需要 --bundle <bundleName>；只做连接检查请去掉 --signed-hap');
  }
  let deviceTimeoutMs: number | null = null;
  const deviceTimeoutRaw = optional(raw, 'device-timeout');
  if (deviceTimeoutRaw !== null) {
    const parsedDeviceTimeout = Number(deviceTimeoutRaw);
    if (!Number.isInteger(parsedDeviceTimeout) || parsedDeviceTimeout < 0) {
      failUsage('--device-timeout 必须是非负整数（毫秒；0=不超时）：' + deviceTimeoutRaw);
    }
    deviceTimeoutMs = parsedDeviceTimeout;
  }

  const autofix = raw.autofix === true && raw['no-autofix'] !== true;
  if (!autofix && raw['arkts-fix-out'] !== undefined) {
    failUsage('--arkts-fix-out 需要 --autofix（autofix 阶段默认不启用）');
  }
  const transcribe = raw['transcribe-pack'] === true;
  if (!transcribe && raw['transcribe-out'] !== undefined) {
    failUsage('--transcribe-out 需要 --transcribe-pack（transcription 默认关闭）');
  }
  const transcribeOut = resolve(cwd, optional(raw, 'transcribe-out') ?? join('out', 'transcription'));
  const stages = resolveStages(raw, device !== '', autofix);

  const mode = optional(raw, 'mode') ?? 'debug';
  if (mode !== 'debug' && mode !== 'release') failUsage('--mode 只能是 debug 或 release：' + mode);

  let timeoutMs = 0;
  const timeoutRaw = optional(raw, 'timeout');
  if (timeoutRaw !== null) {
    const parsed = Number(timeoutRaw);
    if (!Number.isInteger(parsed) || parsed < 0) failUsage('--timeout 必须是非负整数（毫秒）：' + timeoutRaw);
    timeoutMs = parsed;
  }

  let explainMax = 5;
  const explainMaxRaw = optional(raw, 'explain-max');
  if (explainMaxRaw !== null) {
    const parsedExplainMax = Number(explainMaxRaw);
    if (!Number.isInteger(parsedExplainMax) || parsedExplainMax < 1) {
      failUsage('--explain-max 必须是正整数（默认 5）：' + explainMaxRaw);
    }
    explainMax = parsedExplainMax;
  }
  const explain = raw['no-explain'] !== true;

  const etsSrc = optional(raw, 'ets-src') ?? 'entry/src/main/ets';
  if (isAbsolute(etsSrc)) failUsage('--ets-src 必须是工程内相对路径：' + etsSrc);
  const entry = optional(raw, 'entry') ?? 'pages/Index.ets';
  if (isAbsolute(entry)) failUsage('--entry 必须是工程内相对路径：' + entry);

  const adaptSrc = optional(raw, 'adapt-src') ?? optional(raw, 'src');

  let lang = '';
  const langRaw = optional(raw, 'lang');
  if (langRaw !== null) {
    const langsPath = join(repoRoot, 'adapters', 'languages.json');
    const langs = asObject(readJsonFile(langsPath));
    if (langs !== null) {
      if (!(langRaw in langs)) {
        failUsage('未知语言：' + langRaw + '（可用：' + Object.keys(langs).join(', ') + '）');
      }
    }
    lang = langRaw;
  }

  let gateMode: 'strict' | 'confirm' = 'strict';
  const gateModeRaw = optional(raw, 'gate-mode');
  if (gateModeRaw !== null) {
    if (gateModeRaw !== 'strict' && gateModeRaw !== 'confirm') {
      failUsage('--gate-mode 只能是 strict 或 confirm：' + gateModeRaw);
    }
    gateMode = gateModeRaw;
  }

  const sdk = optional(raw, 'sdk') ?? process.env.OHOS_BASE_SDK_HOME ?? '';
  const hvigor = optional(raw, 'hvigor') ?? process.env.HVIGOR_HOME ?? '';
  const sdkAbs = sdk === '' ? '' : resolve(cwd, sdk);
  const hvigorJs = hvigor === '' ? '' : join(resolve(cwd, hvigor), HVIGOR_BIN);

  const logsDir = resolve(cwd, optional(raw, 'logs') ?? join('out', 'logs'));
  const reportPath = resolve(cwd, optional(raw, 'report') ?? join('out', 'port-report.json'));
  const autofixOut = raw['arkts-fix-out'] !== undefined
    ? resolve(cwd, String(raw['arkts-fix-out']))
    : join(logsDir, 'autofix');

  try {
    mkdirSync(logsDir, { recursive: true });
  } catch (error) {
    console.error('port: 无法创建日志目录 ' + logsDir + '：' + errorMessage(error));
    process.exit(EXIT_USAGE);
  }

  const ctx: Ctx = {
    cliDir,
    cwd,
    raw,
    stages,
    doContinue: raw['continue'] === true,
    logsDir,
    reportPath,
    sdk,
    sdkAbs,
    hvigor,
    hvigorJs,
    mode,
    timeoutMs,
    ets: raw['no-ets'] !== true,
    replay: raw['no-replay'] !== true,
    etsSrc,
    entry,
    lang,
    adaptSrc,
    allowResiduals: raw['allow-residuals'] === true,
    strictDiff: raw['strict-diff'] === true,
    stackInput: optional(raw, 'stack-input'),
    skipStackGate: raw['skip-stack-gate'] === true,
    gateMode,
    stackScope: null,
    replayOut: join(logsDir, 'fidelity-replay.json'),
    adaptReport: join(logsDir, 'adapt-report.json'),
    explain,
    explainMax,
    autofix,
    autofixOut,
    autofixReport: join(logsDir, 'autofix-report.json'),
    fixedDir: null,
    transcribe,
    transcribeOut,
    device,
    signedHap,
    bundle,
    ability,
    hdc,
    deviceTimeoutMs,
  };

  // 前置闸门（fail-closed）：栈判定不通过就不进入任何阶段；--skip-stack-gate 仅调试用。
  const stackGate = await runStackGate(ctx);
  if (stackGate.enabled && !stackGate.pass) {
    const gateExit = stackGate.exitCode ?? EXIT_FAIL;
    const gateReport = buildReport(ctx, [], [...stages], true);
    (gateReport as Record<string, unknown>).stackGate = stackGate.summary;
    writeReport(reportPath, gateReport);
    console.error('port: 栈判定未通过（exit ' + gateExit + '），未执行任何阶段；报告：' + relPath(ctx, reportPath));
    process.exit(gateExit);
  }

  const results: StageResult[] = [];
  const remaining: StageName[] = [];
  let stoppedEarly = false;
  let transcription: TranscriptionResult | null = null;
  for (const stageName of stages) {
    if (stoppedEarly) {
      remaining.push(stageName);
      continue;
    }
    // 可选 transcribe-pack：closure/analyze 之后、adapt/fidelity 之前（只生成任务包，不调用 LLM）
    if (ctx.transcribe && transcription === null && stageName !== 'analyze') {
      transcription = runTranscription(ctx);
    }
    const result = executeStage(ctx, stageName);
    results.push(result);
    if (result.status === 'FAIL' && !ctx.doContinue) stoppedEarly = true;
  }
  if (ctx.transcribe && transcription === null && !stoppedEarly) {
    transcription = runTranscription(ctx);
  }

  const report = buildReport(ctx, results, remaining, stoppedEarly);
  if (stackGate.enabled) {
    (report as Record<string, unknown>).stackGate = stackGate.summary;
  }
  if (transcription !== null) {
    (report as Record<string, unknown>).transcription = transcription;
  }
  writeReport(reportPath, report);

  if (raw.json === true) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const counts = report.counts;
    const summaryLines: string[] = [];
    summaryLines.push(
      'apk2hap 门禁  stages=' + stages.join(',') + '  cwd=' + cwd,
    );
    if (stackGate.lines.length > 0) summaryLines.push(stackGate.lines[0]);
    for (const result of results) {
      summaryLines.push(formatStageLine(result));
      if (result.extraLines !== undefined) {
        for (const line of result.extraLines.slice(0, 3)) summaryLines.push(line);
      }
    }
    if (stoppedEarly) {
      const tail = remaining.length > 0 ? '；未运行：' + remaining.join(',') : '';
      summaryLines.push('已停止：遇到 FAIL 未继续（--continue 可继续）' + tail);
    }
    const verdict = report.pass
      ? (counts.warn > 0 ? 'PASS（含 WARN）' : 'PASS')
      : (counts.fail > 0 ? 'FAIL' : 'INCOMPLETE');
    summaryLines.push(
      '结果：' + verdict + '（PASS ' + counts.pass + ' / WARN ' + counts.warn + ' / FAIL ' + counts.fail +
      ' / SKIP ' + counts.skip + '）  报告：' + relPath(ctx, reportPath),
    );
    console.log(summaryLines.join('\n'));
  }

  process.exit(report.pass ? EXIT_PASS : EXIT_FAIL);
}

await main();
