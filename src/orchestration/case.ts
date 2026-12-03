#!/usr/bin/env node
/**
 * cli/case.ts —— 通用 case runner（契约见 docs/case-runner.md）。
 *
 * 只做编排/聚合，不复制断言：
 *   - stages 模式：按清单 argv 顺序 spawn 现有 CLI；PASS/FAIL 以退出码 + 清单 expect.exit 为准；
 *     stage 自己 exit 3（#37）或缺可执行文件 ENOENT（#38）都算「该阶段未就绪」→ SKIP，不算工程失败；
 *   - runner 模式：整案委托 case 自带 run.mjs；整体 PASS/FAIL 信 runner 的 evidence.pass 与 gates[].status。
 * 报告 schema 对齐 port：{stages, pass, counts, requested, stoppedEarly, remaining}。
 *
 * 退出码（三态）：
 *   0 = 请求的 stage 全 PASS/WARN（SKIP 只允许出现在 optional:true 的 stage）
 *   1 = 任一 stage FAIL（含超时 / 非 ENOENT 的 spawn 失败 / 非 3 的非零退出）
 *   2 = 用法错误 / 清单非法 / 未知 case 或 stage / --update 不被支持
 *   3 = 无 FAIL，但至少一个非 optional stage 因外部前置缺失（refs/SDK/hvigor/device/upstream）SKIP，
 *       或 stage 自己 exit 3、spawn ENOENT（#37/#38 同属未就绪）
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRoot, isToolScriptPath, resolveToolScript } from '../repo-root.ts';
import { EXIT_FAIL, EXIT_NOT_READY, EXIT_OK, EXIT_USAGE } from '../exit-codes.ts';

/**
 * 代码包根：延迟到真正用到时才解析（P0-4）。
 *
 * codeRoot() 在 $APK2HAP_CODE_ROOT 配错时会抛（报文形如「repo-root: …；已尝试：…」）。在模块顶层
 * 调用它等于把异常抛在 import 阶段——调用方只看到 rc=1 与空输出，真因埋在栈里，只能靠直接 import 复现。
 * 延迟到 main() 内部解析，就能由入口 catch 统一写 stderr，并按「环境/用法错误」exit 2。
 */
let codeRootCache: string | null = null;
function repoRootPath(): string {
  if (codeRootCache === null) codeRootCache = codeRoot();
  return codeRootCache;
}

/**
 * 调用者 cwd：运行产物（out/logs、out/case/<id>、默认报告）一律落这里。
 * 安装形态（npm i -g --prefix …）的包根可能只读，绝不能往里写；只有只读数据（rules/cases/templates…）用 repoRoot。
 */
const WORK_DIR = process.cwd();

/** 相对且以 out/ 开头 = 运行产物（写）；其余相对路径是 case 只读数据，仍由子进程按包根 cwd 解析。 */
function isOutRelative(value: string): boolean {
  return !isAbsolute(value) && /^out[\\/]/.test(value);
}

/** 运行产物路径：一律以调用者 cwd 为基准（绝对路径原样保留）。 */
function outPath(path: string): string {
  return isAbsolute(path) ? path : resolve(WORK_DIR, path);
}

/**
 * 工具只读数据路径（cases/ rules/ templates/ adapters/ skills/ …）：改写成代码包根绝对路径。
 *
 * 为什么按「存在性」判定而不是前缀白名单：子进程 cwd 已是调用者 cwd，argv 里任何相对路径都可能
 * 被脚本按 cwd 解析。白名单只覆盖今天想得到的目录（新增 data/ corpus/ 就漏），而
 * 「不以 - 开头 + 非绝对 + 非 out/ 产物 + 在包根下真实存在」四条正好刻画「本包自带的只读数据」；
 * 不在包根里存在的相对路径一定是产物名或参数值，原样交给脚本按 cwd 处理。
 */
function toolDataPath(value: string): string {
  if (value === '' || value.startsWith('-') || isAbsolute(value) || isOutRelative(value)) return value;
  const inPackage = resolve(repoRootPath(), value);
  return existsSync(inPackage) ? inPackage : value;
}

/**
 * 工具内路径：一律以代码包根（runtime 产物/仓库数据）为基准解析，绝不看 cwd。
 * 用于 case.json 里声明的上游路径、产物目录等「工具数据」，保证同一条 case 换个 cwd 结果不变。
 * 用户输入（--case / --refs / --sdk / --hvigor / --report、以及对应 env）仍按 cwd 解析，见各 handler。
 */
interface StagePathContext {
  /** 调用者 cwd：诊断候选之一（也是「外部语料就放在 ./cases 下」的天然基准）。 */
  cwd: string;
  /** --case 解析出的案例目录（绝对路径）。 */
  caseDir: string;
  /** 语料根：--cases-dir/$APK2HAP_CASES_DIR 优先，否则由案例目录推导（<root>/cases/<id> → <root>/cases）。 */
  casesDir: string;
}

/** argv 项是否属于「case 语料」相对路径（cases/ 前缀；绝对路径、参数值都不算）。 */
function isCasesRelativePath(value: string): boolean {
  return value !== '' && !isAbsolute(value) && /^cases[\\/]/.test(value);
}

/**
 * stage argv 里 `cases/…` 相对项的解析（P0-3：外部语料被工具自带同名 case 抢走的事故）。
 *
 * 旧行为走 toolDataPath：只认代码包根，于是 `--case /my/cases/foo` 里写的
 * `cases/foo/prepare.mjs` 仍落到 `<codeRoot>/cases/foo/prepare.mjs` —— 跑的是工具自带的同名 case
 * （日志首行 `# 命令: node …/apk2hap-cli/cases/foo/prepare.mjs`），随后在只读的安装目录里 EROFS。
 *
 * 现在的顺序（第一个存在者胜）：
 *   1) <casesDir>/<rest>  语料根优先：外部语料、调用者 cwd 语料、工具自带语料都从这里起算；
 *   2) <codeRoot>/<item>  工具自带语料兜底（源码树与安装形态同一套，仍按包根解析）。
 * 两个都不存在就 fail-closed 抛错，并把四种可能基准（cwd、--case 目录、casesDir、codeRoot）逐条列出，
 * 不许再静默换成工具自带的那份。非 cases/ 前缀的项继续走 toolDataPath，行为不变。
 */
function resolveStagePath(item: string, ctx: StagePathContext): string {
  const rest = stripCasesPrefix(item);
  const viaCases = join(ctx.casesDir, rest);
  const viaCodeRoot = join(repoRootPath(), item);
  if (existsSync(viaCases)) return viaCases;
  if (existsSync(viaCodeRoot)) return viaCodeRoot;
  throw new Error([
    'stage 路径无法解析：' + item + '（四种基准都不含它）',
    '  a) cwd：' + join(ctx.cwd, item),
    '  b) --case 目录：' + join(ctx.caseDir, rest),
    '  c) casesDir：' + viaCases,
    '  d) codeRoot：' + viaCodeRoot,
    '  实际查找顺序：c → d；外部语料用 --cases-dir <dir> 指定语料根，或用 --case <绝对路径> 指明案例目录',
  ].join('\n'));
}

function toolPath(path: string, base: string = repoRootPath()): string {
  return isAbsolute(path) ? path : resolve(base, path);
}
/** 工具自带语料根（<codeRoot>/cases）：延迟解析，理由同 repoRootPath()。 */
function toolCasesDir(): string {
  return join(repoRootPath(), 'cases');
}
/**
 * 外部工具链目录的发现约定（issue #26：不再写死作者本机工程绝对路径）。
 *
 * 历史默认值是作者本机工程（legado-with-MD3 的 .ohos-sdk / .ohos-tools）的绝对路径，随包发布后任何第三方机器拿到的都是空串，
 * 空值又被折成 SKIP（「这个 stage 不需要跑」），把「缺外部前置」伪装成「无需执行」。
 * 现在按序解析：显式参数 → manifest/env → cwd 向上按目录约定 → SDK 布局推导 → 空；
 * 空值不再静默：调用方必须把「试过哪些候选」写进 SKIP/exit 3 的原因（见 missingDirReason）。
 */
const TOOLS_CONVENTION = join('.ohos-tools', 'node_modules');
const SDK_CONVENTION = join('.ohos-sdk', 'linux');
// 外部证据根的便携约定（issue #28）：案例数据不再写死作者机器的绝对路径，改从 cwd 向上按
// 「同一工作根下的兄弟检出」探测；命中才用，每个候选都写进 attempts 供 --dry-run / 报错解释。
const REFS_CONVENTION = join('legado-with-MD3', '.refs');
/** cwd 向上最多看几层（含 cwd 自己）；再多只会把原因写成一长串无关目录。 */
const ANCESTOR_DEPTH = 6;
const DEFAULT_REPORT = join('out', 'case-report.json');
const LOGS_DIR = join('out', 'logs');

const HUMAN_MAX_LINES = 15;
const PLACEHOLDER = /\$\{([a-z]+)\}/g;

const USAGE = [
  '用法：',
  '  apk2hap case --case <id|dir> [--stage all|<name>[,<name>...]]',
  '                   [--cases-dir <dir>] [--list] [--digest] [--dry-run] [--json] [--report <path.json>] [--update]',
  '                   [--refs <dir>] [--sdk <p>] [--hvigor <p>] [--device <ip:port>]',
  '                   [--continue] [--timeout <ms>] [--case-arg <arg>]... [--help]',
  '  源码树：node cli/case.ts …（参数同上）',
  '',
  '  --case <id|dir>   案例 id（如 js-ts）或含 case.json 的目录；解析顺序：',
  '                    绝对路径 → --cases-dir/$APK2HAP_CASES_DIR → <cwd>/cases/ → <cwd>/ → 工具自带 cases/',
  '  --cases-dir <dir> 外部语料根（<dir>/<id>/case.json）；优先于 cwd，报告里 casesSource=cases-dir',
  '  --stage <list>    默认 all；按清单顺序执行子集；未知 stage → exit 2',
  '  --list            列出发现到的 case（id/mode/stages/是否就绪），不执行；发现顺序同 --case：',
  '                    --cases-dir/$APK2HAP_CASES_DIR → <cwd>/cases → <cwd> → 工具自带 cases/；纯文本先',
  '                    回显 # source: <dir> (<n> cases, source=…)；JSON 顶层带 sources[]；同 id 冲突时',
  '                    高优先级根胜出，落败者列在 shadowed[]',
  '                    第三列：EXT = 依赖外部语料/工具链（needsExternal），LOCAL = 清单 authorLocal:true',
  '                    （只能跑作者语料）；两者都不标才是装好即可直接跑',
  '  --digest          只算摘要（caseSha/toolSha/digest），不执行任何 stage、不写 out/；配 --json 只输出摘要 JSON',
  '                    与 --dry-run 同给时本项优先：先短路，不输出 dry-run 报告',
  '  --dry-run         只解析不执行（不 spawn 任何子进程、不写 out/ 与报告）：逐 stage 打印解析后的',
  '                    argv / 子进程 cwd / 注入的 env，以及命中的 caseDir、casesSource 与 refs/sdk/',
  '                    hvigor 的来源（flag / env / 清单 / 目录约定）；--explain 是等价别名（只把报告里的',
  '                    explain 记为 true）；与 --digest 同给时 --digest 先短路，本项不生效',
  '  --json            stdout 只输出统一报告 JSON（与 --report 一致）',
  '  --report <path>   报告路径（默认 ' + DEFAULT_REPORT + '）',
  '  --update          仅 runner 模式支持时透传（更新 golden/actual）；stages 模式 → exit 2',
  '  --refs <dir>      外部证据根（优先于 $ARKTS_PORT_CASE_REFS、清单 refsDefault 与 cwd 向上的',
  '                    legado-with-MD3/.refs 约定；清单 refsDefault 按代码包根解析，不按 cwd）',
  '  --sdk/--hvigor    透传；缺省读 $OHOS_BASE_SDK_HOME / $HVIGOR_HOME，仍无则从 cwd 向上按',
  '                   .ohos-sdk/linux、.ohos-tools/node_modules 与 SDK 布局推导（无内置绝对路径）；',
  '                   解析不到 → SKIP 且原因列出试过的候选',
  '  --device <ip:port> 仅当清单 argv 使用占位符 device 时生效（当前三 case 不消费）',
  '  --continue        FAIL 后继续跑剩余 stage（默认 FAIL 即停）',
  '  --timeout <ms>    单 stage 超时（默认 0 = 不超时），超时记 FAIL',
  '  --case-arg <arg>  透传给 runner 的额外参数（可重复；仅 runner 模式）',
  '',
  '退出码：0 = 全 PASS/WARN（仅 optional SKIP）；1 = FAIL；2 = 用法错误；',
  '        3 = 无 FAIL 但非 optional stage 因外部前置缺失 SKIP',
  '        --dry-run：0 = 全部可解析；1 = 有 stage 会因解析失败 FAIL；2 = 用法错误',
  '        与真实执行同码，唯一例外：非 optional 阶段的 SKIP 在真实执行下 exit 3，而干跑不执行、',
  '        不产出 SKIP 判定，只按可解析性给 0/1',
].join('\n');

interface StageDef {
  name: string;
  title?: string;
  argv: string[];
  optional?: boolean;
  stdoutFile?: string;
  report?: string;
  reportPath?: string;
  expect?: { exit?: number; report?: Record<string, unknown> };
}

interface RunnerDef {
  cmd: string[];
  jsonFlag?: string;
  stageFlag?: string;
  updateFlag?: string;
  stages: string[];
  passthrough?: string[];
  evidence?: string;
}

interface Manifest {
  schemaVersion: number;
  id: string;
  title: string;
  lang: string;
  mode: 'stages' | 'runner';
  upstream?: { paths?: string[]; license?: string; inRepo?: boolean; note?: string };
  external?: { refsEnv?: string; refsDefault?: string; requires?: boolean };
  defaults?: { sdkEnv?: string; hvigorEnv?: string; deviceEnv?: string };
  runner?: RunnerDef;
  stages?: StageDef[];
  expected?: Record<string, unknown>;
  /** 只能跑作者机器/作者语料：--list 必须显示，不许伪装成可直接运行（issue #28）。 */
  authorLocal?: boolean;
  /** authorLocal 的出处说明：--list 的 reason 直接回显它。 */
  authorLocalNote?: string;
}

interface Args {
  caseArg: string;
  stages: string;
  json: boolean;
  report: string;
  update: boolean;
  refs: string | null;
  sdk: string;
  hvigor: string;
  device: string;
  doContinue: boolean;
  timeoutMs: number;
  caseArgs: string[];
  list: boolean;
  casesDir: string | null;
  /** 只算摘要（--digest）：不执行 stage，输出 caseSha/toolSha/digest。 */
  digest: boolean;
  /** 只解析不执行（--dry-run）：逐 stage 输出解析后的 argv/cwd/env 与来源，零 spawn。 */
  dryRun: boolean;
  /** --explain：与 --dry-run 等价的别名，只在报告里记录触发方式。 */
  explain: boolean;
}

interface StageResult {
  name: string;
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL' | 'SKIP';
  exitCode: number | null;
  durationMs: number;
  summary: string;
  metrics?: Record<string, unknown>;
  logPath: string;
  reportPath?: string;
  optional: boolean;
}

interface Report {
  schemaVersion: 1;
  case: string;
  title: string;
  lang: string;
  mode: 'stages' | 'runner';
  requested: string[];
  stages: StageResult[];
  pass: boolean;
  counts: { pass: number; warn: number; fail: number; skip: number };
  stoppedEarly: boolean;
  remaining: string[];
  refs: string | null;
  sdk: string;
  hvigor: string;
  skippedNonOptional: number;
  skipReason: string | null;
  warnings: string[];
  casesSource: CasesSource;
  caseDir: string;
  reportPath: string;
}

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

const VALUE_OPTS = new Set(['case', 'stage', 'report', 'refs', 'sdk', 'hvigor', 'device', 'timeout', 'case-arg', 'cases-dir']);
const BOOL_OPTS = new Set(['list', 'json', 'update', 'continue', 'help', 'digest', 'dry-run', 'explain']);

function failUsage(message: string): never {
  console.error('case: ' + message);
  console.error('用法见：apk2hap case --help');
  process.exit(EXIT_USAGE);
}

function parseArgs(argv: string[]): Args {
  const raw: Record<string, string | boolean> = {};
  const caseArgs: string[] = [];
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
      if (key === 'case-arg') {
        caseArgs.push(value);
        continue;
      }
      if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
      if (value === '') failUsage('--' + key + ' 不能为空');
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
    if (next === undefined || next === '') failUsage('--' + key + ' 缺少取值');
    // --case-arg 的值本身可能就是 --no-fix/--restage 这类 flag
    if (key !== 'case-arg' && next.startsWith('--')) failUsage('--' + key + ' 缺少取值');
    if (key === 'case-arg') caseArgs.push(next);
    else raw[key] = next;
    i++;
  }
  return {
    caseArg: typeof raw.case === 'string' ? raw.case : '',
    stages: typeof raw.stage === 'string' ? raw.stage : 'all',
    json: raw.json === true,
    report: typeof raw.report === 'string' ? raw.report : DEFAULT_REPORT,
    update: raw.update === true,
    refs: typeof raw.refs === 'string' ? raw.refs : null,
    sdk: typeof raw.sdk === 'string' ? raw.sdk : '',
    hvigor: typeof raw.hvigor === 'string' ? raw.hvigor : '',
    device: typeof raw.device === 'string' ? raw.device : '',
    doContinue: raw.continue === true,
    timeoutMs: 0,
    caseArgs,
    list: raw.list === true,
    casesDir: typeof raw['cases-dir'] === 'string' ? raw['cases-dir'] : null,
    digest: raw.digest === true,
    dryRun: raw['dry-run'] === true || raw.explain === true,
    explain: raw.explain === true,
  };
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function isDirectory(value: string): boolean {
  try {
    return statSync(value).isDirectory();
  } catch {
    return false;
  }
}

function isFile(value: string): boolean {
  try {
    return statSync(value).isFile();
  } catch {
    return false;
  }
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return isObject(value) ? value : null;
}

function parseJsonText(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function oneLine(text: string, max = 160): string {
  const clean = String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function firstMeaningfulLine(text: string): string {
  const clean = String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  for (const line of clean.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') return oneLine(trimmed, 160);
  }
  return '(无输出)';
}

/** stderr 末 n 行（去空行、每行截 200 字）：FAIL 摘要带真因，别只留栈首帧（P1-4）。 */
function stderrTailLines(text: string, maxLines = 3, perLine = 200): string {
  const rows = String(text)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return rows
    .slice(-maxLines)
    .map((line) => (line.length <= perLine ? line : line.slice(0, perLine - 1) + '…'))
    .join(' | ');
}

/**
 * stage FAIL 摘要：现有内容 + stderr 末 3 行 + 日志绝对路径（P1-4）。
 *
 * 事故里 JSON 只给了 `"summary": "exit 1：node:fs:3028"`（栈首帧），真因只在 out/logs/… 里、
 * 而调用方不知道路径。所以这里把「末 3 行 stderr」与「日志绝对路径」直接塞进摘要。
 * 总长仍守既有上限（默认 200）：超了先截 stderr，再截路径（路径保留尾部，文件名比根目录有用）。
 */
function failSummary(base: string, stderr: string, logPath: string, max = 200): string {
  const head = oneLine(base, max);
  const tail = stderrTailLines(stderr);
  const stderrTag = '；stderr：';
  const logTag = '；日志：';
  const full = head + (tail === '' ? '' : stderrTag + tail) + logTag + logPath;
  if (full.length <= max) return full;
  const roomForTail = max - head.length - logTag.length - logPath.length - stderrTag.length - 1;
  if (tail !== '' && roomForTail >= 8) {
    return head + stderrTag + tail.slice(0, roomForTail) + '…' + logTag + logPath;
  }
  const roomForPath = max - head.length - logTag.length - 1;
  if (roomForPath >= 12) return head + logTag + '…' + logPath.slice(-(roomForPath - 1));
  return head;
}

/** 报告里的展示路径：先在代码包根内取相对路径（跨 cwd 稳定），再退回 cwd 相对。 */
function relPath(path: string): string {
  for (const base of [WORK_DIR, repoRootPath()]) {
    const rel = relative(base, path);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
    return rel;
  }
  return path;
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

// ---------------------------------------------------------------------------
// case 发现 / 清单校验
// ---------------------------------------------------------------------------

/** --case 的解析来源，落到报告里，调用者能知道这次跑的到底是哪份语料。 */
type CasesSource = 'explicit' | 'cwd' | 'cases-dir' | 'codeRoot';

interface CaseResolution {
  /** 解析出的案例目录（绝对路径）。 */
  dir: string;
  source: CasesSource;
  /** 按优先级尝试过的目录（末项即命中项）：--dry-run 用它解释「为什么是这个 case 目录」。 */
  attempts: string[];
}

/** 同时接受 `<id>` 与 `cases/<id>`：拼「cases 根」前先剥前缀，避免 cases/cases/<id>。 */
function stripCasesPrefix(value: string): string {
  return value.replace(/^cases[\\/]/, '');
}

/**
 * --cases-dir / $APK2HAP_CASES_DIR：调用者显式指定的外部语料根（相对按 cwd 解析）。
 * 优先级高于 cwd 与工具自带语料——用户指了语料根，就不该被同名 id 抢走。
 */
function resolveCasesDirOverride(raw: string | null): string | null {
  if (raw !== null && raw !== '') return resolve(WORK_DIR, raw);
  const env = process.env.APK2HAP_CASES_DIR;
  if (typeof env === 'string' && env.trim() !== '') return resolve(WORK_DIR, env.trim());
  return null;
}

/** --list 在 parseArgs 之前短路，这里单独取 --cases-dir 原始值（`--cases-dir=<dir>` 也认）。 */
function casesDirRawFromArgv(argv: string[]): string | null {
  let raw: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--cases-dir') {
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('--')) failUsage('--cases-dir 缺少取值');
      raw = next;
      i++;
      continue;
    }
    if (token.startsWith('--cases-dir=')) {
      const value = token.slice('--cases-dir='.length);
      if (value === '') failUsage('--cases-dir 不能为空');
      raw = value;
    }
  }
  return raw;
}

/**
 * --case 解析顺序（卡 T-20261128193000；外部用户「静默换源」事故的契约）：
 *   a) 绝对路径 → 直接用（必须是含 case.json 的目录；缺了就点名该路径报错，不回落同名 id）；
 *   b) --cases-dir / $APK2HAP_CASES_DIR → <dir>/<value>；
 *   c) <cwd>/cases/<value> → <cwd>/<value>；
 *   d) 兜底 <codeRoot>/cases/<value>（工具自带语料；命中必须往 stderr 提示，绝不静默换源）。
 * 全部未命中时报错列出所有尝试过的路径（顺序同上），并提示 --list / --cases-dir。
 *
 * --list 复用同一套优先级做多根发现（无 --cases-dir 时：<cwd>/cases → <cwd> → 工具自带 cases/），
 * 每个条目回显来源根；同 id 冲突按该顺序「高优先级根胜出」，落败者进 shadowed[]，不静默丢弃。
 */
function resolveCaseDir(value: string, casesDir: string | null): CaseResolution {
  const tried: string[] = [];
  const attempt = (dir: string, source: CasesSource): CaseResolution | null => {
    if (!tried.includes(dir)) tried.push(dir);
    return isFile(join(dir, 'case.json')) ? { dir, source, attempts: [...tried] } : null;
  };

  // a) 绝对路径：直接用，绝不回落到工具自带同名 id
  if (isAbsolute(value)) {
    const dir = resolve(value);
    const hit = attempt(dir, 'explicit');
    if (hit !== null) return hit;
    failUsage('绝对路径下没有 case.json：' + dir + '（--case 只接受含 case.json 的目录；不会按同名 id 回落到工具自带语料）');
  }

  const id = stripCasesPrefix(value);

  // b) 外部语料根（显式指定的必须赢过 cwd 与工具自带同名 case）
  if (casesDir !== null) {
    const hit = attempt(resolve(casesDir, id), 'cases-dir');
    if (hit !== null) return hit;
  }

  // c) 调用者 cwd 下的语料
  const inCwdCases = attempt(resolve(WORK_DIR, 'cases', id), 'cwd');
  if (inCwdCases !== null) return inCwdCases;
  const inCwd = attempt(resolve(WORK_DIR, value), 'cwd');
  if (inCwd !== null) return inCwd;

  // d) 兜底：工具自带语料（命中必须提示，否则就是「静默换源」）
  const inTool = attempt(join(toolCasesDir(), id), 'codeRoot');
  if (inTool !== null) {
    console.error('case: 用的是工具自带语料：' + inTool.dir);
    console.error('case: 这是工具自带语料（codeRoot/cases），不是调用者的语料；要跑自己的 case 用 --case <绝对路径> 或 --cases-dir <dir>');
    return inTool;
  }

  failUsage([
    '未知 case：' + value,
    '  已尝试（按优先级）：',
    ...tried.map((dir, n) => '    ' + (n + 1) + ') ' + dir),
    '  可用 --list 查看工具自带语料；外部语料用 --cases-dir <dir> 或 --case <绝对路径>',
  ].join('\n'));
}

function discoverAll(baseDir: string): Array<{ dir: string; manifest: Manifest | null; path: string }> {
  if (!isDirectory(baseDir)) failUsage('cases 目录不存在：' + baseDir);
  const found: Array<{ dir: string; manifest: Manifest | null; path: string }> = [];
  for (const dirName of readdirSync(baseDir).sort()) {
    const dir = join(baseDir, dirName);
    const manifestPath = join(dir, 'case.json');
    if (!isFile(manifestPath)) continue;
    found.push({ dir, manifest: validateManifest(manifestPath, true), path: manifestPath });
  }
  return found;
}

function validateManifest(manifestPath: string, tolerant: boolean): Manifest | null {
  const raw = readJsonFile(manifestPath);
  const record = asObject(raw);
  if (record === null) return tolerant ? null : failUsage('case.json 不是合法 JSON 对象：' + manifestPath);
  const schemaVersion = record.schemaVersion;
  if (schemaVersion !== 1) {
    if (tolerant) return null;
    failUsage('case.json schemaVersion 必须是 1：' + manifestPath);
  }
  const id = typeof record.id === 'string' ? record.id : '';
  const lang = typeof record.lang === 'string' ? record.lang : '';
  const mode = record.mode === 'stages' || record.mode === 'runner' ? record.mode : '';
  if (id === '' || lang === '' || mode === '') {
    if (tolerant) return null;
    failUsage('case.json 缺少 id/lang/mode：' + manifestPath);
  }
  const manifest = record as unknown as Manifest;
  manifest.id = id;
  manifest.lang = lang;
  manifest.mode = mode;
  manifest.title = typeof record.title === 'string' ? record.title : id;
  if (mode === 'runner') {
    const runner = asObject(record.runner);
    if (runner === null || !Array.isArray(runner.cmd) || runner.cmd.length === 0 || !Array.isArray(runner.stages)) {
      if (tolerant) return null;
      failUsage('case.json runner 模式必须有 runner.cmd 与 runner.stages：' + manifestPath);
    }
    manifest.runner = runner as unknown as RunnerDef;
  } else {
    if (!Array.isArray(record.stages) || record.stages.length === 0) {
      if (tolerant) return null;
      failUsage('case.json stages 模式必须有 stages 数组：' + manifestPath);
    }
    for (const stage of record.stages as unknown[]) {
      const item = asObject(stage);
      if (item === null || typeof item.name !== 'string' || !Array.isArray(item.argv)) {
        if (tolerant) return null;
        failUsage('case.json stages[] 每项必须有 name 与 argv 数组：' + manifestPath);
      }
    }
    manifest.stages = record.stages as unknown as StageDef[];
  }
  return manifest;
}

function runnerStages(manifest: Manifest): string[] {
  return manifest.mode === 'runner' && manifest.runner !== undefined ? [...manifest.runner.stages] : [];
}

function stageNames(manifest: Manifest): string[] {
  return manifest.mode === 'runner' ? runnerStages(manifest) : (manifest.stages ?? []).map((stage) => stage.name);
}

function requestedStages(manifest: Manifest, requested: string): string[] {
  const all = stageNames(manifest);
  const lower = all.map((stage) => stage.toLowerCase());
  const pieces = requested.split(',').map((item) => item.trim()).filter((item) => item !== '');
  if (pieces.length === 0) failUsage('--stage 不能为空');
  if (pieces.length === 1 && pieces[0].toLowerCase() === 'all') return all;
  const picked = new Set<string>();
  for (const piece of pieces) {
    const index = lower.indexOf(piece.toLowerCase());
    if (index < 0) failUsage('未知 stage：' + piece + '（可用：all 或 ' + all.join(',') + '）');
    picked.add(all[index]);
  }
  return all.filter((stage) => picked.has(stage));
}

// ---------------------------------------------------------------------------
// 外部前置与占位符
// ---------------------------------------------------------------------------

interface Probe {
  /** 人类可读来源标签（--sdk / $HVIGOR_HOME / cwd 向上 .ohos-tools/node_modules / SDK 布局…）。 */
  source: string;
  path: string;
}

/** 目录型外部前置的解析结果：path === '' 表示未解析到（下游按既有语义 SKIP / exit 3）。 */
interface DirResolution {
  path: string;
  /** 按序尝试过的候选（含来源）：把「为什么是空」写进可行动原因的唯一依据。 */
  attempts: Probe[];
  /** 显式参数 / env 给了但不可用时的说明；不许静默吞掉。 */
  note: string | null;
}

interface RefsResolution {
  path: string | null;
  attempts: Probe[];
}

interface ExternalTools {
  refs: RefsResolution;
  sdk: DirResolution;
  hvigor: DirResolution;
}

/** cwd 及其父目录（最多 ANCESTOR_DEPTH 层，不含文件系统根）：按目录约定从当前工程往上找。 */
function ancestorDirs(start: string): string[] {
  const dirs: string[] = [];
  let current = resolve(start);
  while (dirs.length < ANCESTOR_DEPTH) {
    const parent = dirname(current);
    if (parent === current) break;
    dirs.push(current);
    current = parent;
  }
  return dirs;
}

/** 目录约定的候选：<cwd 及祖先>/<relative>。 */
function conventionProbes(relative: string, label: string): Probe[] {
  return ancestorDirs(WORK_DIR).map((dir) => ({ source: label, path: join(dir, relative) }));
}

/**
 * 解析「外部目录型前置」（SDK / hvigor）。
 * 顺序：显式参数 → manifest/env 指定的变量 → 约定候选（cwd 向上、SDK 布局推导）。
 * 显式参数或 env 一旦给出就不再回退：用户指错了必须报出来，不能悄悄换用别的目录。
 */
function resolveDir(flagValue: string, flagLabel: string, envName: string, candidates: Probe[]): DirResolution {
  const attempts: Probe[] = [];
  const check = (source: string, value: string): DirResolution => {
    const resolved = isAbsolute(value) ? value : resolve(process.cwd(), value);
    attempts.push({ source, path: resolved });
    if (isDirectory(resolved)) return { path: resolved, attempts, note: null };
    return { path: '', attempts, note: source + ' 不是目录：' + resolved };
  };
  if (flagValue !== '') return check(flagLabel, flagValue);
  const fromEnv = process.env[envName];
  if (fromEnv !== undefined && fromEnv !== '') return check('$' + envName, fromEnv);
  for (const probe of candidates) {
    attempts.push(probe);
    if (isDirectory(probe.path)) return { path: probe.path, attempts, note: null };
  }
  return { path: '', attempts, note: null };
}

function resolveRefs(manifest: Manifest, args: Args): RefsResolution {
  const external = manifest.external;
  const envName = external?.refsEnv ?? 'ARKTS_PORT_CASE_REFS';
  const envValue = process.env[envName];
  const attempts: Probe[] = [];
  const check = (source: string, value: string): RefsResolution => {
    const resolved = isAbsolute(value) ? value : resolve(process.cwd(), value);
    attempts.push({ source, path: resolved });
    return { path: isDirectory(resolved) ? resolved : null, attempts };
  };
  if (args.refs !== null) return check('--refs', args.refs);
  if (envValue !== undefined && envValue !== '') return check('$' + envName, envValue);
  if (external?.refsDefault !== undefined && external.refsDefault !== '') {
    // 清单默认值是工具数据：按代码包根解析（绝对路径原样保留），绝不按 cwd —— 否则同一个 case
    // 在不同 cwd 下会静默换到另一份语料，正是 issue #28 点名的 refsDefault cwd 陷阱。
    const resolved = toolPath(external.refsDefault);
    attempts.push({ source: 'case.json refsDefault', path: resolved });
    return { path: isDirectory(resolved) ? resolved : null, attempts };
  }
  for (const probe of conventionProbes(REFS_CONVENTION, 'cwd 向上 ' + REFS_CONVENTION)) {
    attempts.push(probe);
    if (isDirectory(probe.path)) return { path: probe.path, attempts };
  }
  return { path: null, attempts };
}

function resolveSdk(manifest: Manifest, args: Args): DirResolution {
  const envName = manifest.defaults?.sdkEnv ?? 'OHOS_BASE_SDK_HOME';
  // 约定：DevEco 工程常把 SDK 摊在 <工程>/.ohos-sdk/linux——相对当前树推导，不是作者本机绝对路径。
  return resolveDir(args.sdk, '--sdk', envName, conventionProbes(SDK_CONVENTION, 'cwd 向上 ' + SDK_CONVENTION));
}

function resolveHvigor(manifest: Manifest, args: Args, sdk: string): DirResolution {
  const envName = manifest.defaults?.hvigorEnv ?? 'HVIGOR_HOME';
  const candidates = conventionProbes(TOOLS_CONVENTION, 'cwd 向上 ' + TOOLS_CONVENTION);
  if (sdk !== '') {
    // SDK 布局推导：hvigor 常与 SDK 同装（<sdk>/hvigor、<sdk>/toolchains/hvigor），
    // 或位于 SDK 同级的 .ohos-tools/node_modules（DevEco 工程的本地工具目录）。
    const sdkParent = dirname(sdk);
    candidates.push(
      { source: 'SDK 布局 <sdk>/hvigor', path: join(sdk, 'hvigor') },
      { source: 'SDK 布局 <sdk>/toolchains/hvigor', path: join(sdk, 'toolchains', 'hvigor') },
      { source: 'SDK 布局 <sdk 同级>/' + TOOLS_CONVENTION, path: join(sdkParent, TOOLS_CONVENTION) },
    );
  }
  return resolveDir(args.hvigor, '--hvigor', envName, candidates);
}

function resolveExternal(manifest: Manifest, args: Args): ExternalTools {
  const refs = resolveRefs(manifest, args);
  const sdk = resolveSdk(manifest, args);
  const hvigor = resolveHvigor(manifest, args, sdk.path);
  return { refs, sdk, hvigor };
}

/** 「来源=路径 → …」；空清单写「（无候选）」，不留空白让人以为是 bug。 */
function describeAttempts(attempts: Probe[]): string {
  if (attempts.length === 0) return '（无候选）';
  return attempts.map((probe) => probe.source + '=' + probe.path).join(' → ');
}

/** 可行动原因：缺什么 + 试了哪些 + 怎么补；绝不给一个空值让下游自己去猜。 */
function missingDirReason(label: string, flag: string, envName: string, resolution: DirResolution): string {
  const head = resolution.note === null
    ? '缺少 ' + label + '：' + flag + ' / $' + envName + ' 均未给出可用目录'
    : '缺少 ' + label + '：' + resolution.note;
  return head + '；已尝试：' + describeAttempts(resolution.attempts) + '；用 ' + flag + ' <dir> 或设 ' + envName + '=<dir>';
}

function upstreamReady(manifest: Manifest, refsPath: string | null = null): { ready: boolean; reason: string | null } {
  const paths = manifest.upstream?.paths;
  if (paths === undefined || paths.length === 0) return { ready: true, reason: null };
  let unresolvedRefs = false;
  for (const raw of paths) {
    // ${refs} 占位：上游落在外部证据根里时（如 .refs/arkts-adapt-baseline）用 refs 展开，
    // 案例数据不必写死作者机器路径；refs 未解析时记一次，最后给出可行动理由。
    if (raw.includes('$' + '{refs}')) {
      if (refsPath === null) {
        unresolvedRefs = true;
        continue;
      }
      if (existsSync(join(refsPath, raw.split('$' + '{refs}').join('')))) return { ready: true, reason: null };
      continue;
    }
    // case.json 的上游路径是工具数据：按代码包根解析（历史 fixture 即 repo 相对），不看 cwd。
    if (existsSync(toolPath(raw))) return { ready: true, reason: null };
  }
  if (unresolvedRefs) {
    const envName = manifest.external?.refsEnv ?? 'ARKTS_PORT_CASE_REFS';
    return {
      ready: false,
      reason: '上游路径含未解析的 ${refs}：先给 --refs <dir> 或设 ' + envName + '=<dir>（上游：' + paths.join(' 或 ') + '）',
    };
  }
  return { ready: false, reason: '上游源码缺失：' + paths.join(' 或 ') };
}

function placeholderSkipReason(argv: string[], manifest: Manifest, args: Args, external: ExternalTools): string | null {
  const source = argv.join(' ');
  const refsEnv = manifest.external?.refsEnv ?? 'ARKTS_PORT_CASE_REFS';
  if (source.includes('$' + '{refs}') && external.refs.path === null) {
    return '外部证据缺失：--refs / $' + refsEnv + ' 均未给出可用目录；已尝试：' + describeAttempts(external.refs.attempts) +
      '；用 --refs <dir> 或设 ' + refsEnv + '=<dir>';
  }
  if (source.includes('$' + '{sdk}') && external.sdk.path === '') {
    return missingDirReason('SDK', '--sdk', manifest.defaults?.sdkEnv ?? 'OHOS_BASE_SDK_HOME', external.sdk);
  }
  if (source.includes('$' + '{hvigor}') && external.hvigor.path === '') {
    return missingDirReason('hvigor', '--hvigor', manifest.defaults?.hvigorEnv ?? 'HVIGOR_HOME', external.hvigor);
  }
  if (source.includes('$' + '{device}') && args.device === '') return '缺少 --device <ip:port>';
  return null;
}

function substitute(value: string, vars: Record<string, string>): string {
  return value.replace(PLACEHOLDER, (match, key: string) => {
    const replacement = vars[key];
    return replacement === undefined ? match : replacement;
  });
}

function looksBinary(command: string): string {
  return /^node(\.exe)?$/.test(command) ? process.execPath : command;
}

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

interface ChildRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  spawnError: string | null;
  /** spawn 失败的 errno 码（ENOENT = 可执行文件不在 PATH；其余仍是真失败）。 */
  spawnErrorCode: string | null;
  command: string;
}

function runProcess(command: string, argv: string[], cwd: string, timeoutMs: number, env: Record<string, string>): ChildRun {
  const startedAt = Date.now();
  const res = spawnSync(looksBinary(command), argv, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs > 0 ? timeoutMs : undefined,
    env: Object.assign({}, process.env, env),
  });
  const durationMs = Date.now() - startedAt;
  const error = res.error as { code?: string; message?: string } | null | undefined;
  const spawnErrorCode = error !== null && error !== undefined && error.code !== 'ETIMEDOUT' ? (error.code ?? null) : null;
  return {
    exitCode: res.status,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : '',
    durationMs,
    timedOut: error !== null && error !== undefined && error.code === 'ETIMEDOUT',
    spawnError: error !== null && error !== undefined && error.code !== 'ETIMEDOUT' ? String(error.message ?? error) : null,
    spawnErrorCode,
    command: [command, ...argv].join(' '),
  };
}

function evaluateExpectReport(expected: Record<string, unknown>, metrics: Record<string, unknown> | null): string[] {
  const mismatches: string[] = [];
  if (metrics === null) return ['报告不可解析'];
  for (const [key, value] of Object.entries(expected)) {
    const actual = metrics[key];
    if (typeof value === 'number' && typeof actual === 'number') {
      if (Math.abs(value - actual) > 1e-9) mismatches.push(key + '=' + String(actual) + '（期望 ' + String(value) + '）');
      continue;
    }
    if (JSON.stringify(actual) !== JSON.stringify(value)) mismatches.push(key + '=' + JSON.stringify(actual) + '（期望 ' + JSON.stringify(value) + '）');
  }
  return mismatches;
}

// ---------------------------------------------------------------------------
// stage 规划（真实执行与 --dry-run 共用同一份解析，判据不复制第二份）
// ---------------------------------------------------------------------------

/**
 * 一个 stage 解析后的执行计划。
 *
 * 为什么单独抽出来：--dry-run 的全部价值在于「与真实执行同一套解析」——argv 拼装、cases/ 前缀的
 * 基准、工具脚本的源码/dist 候选、子进程 cwd 与注入的 env、SKIP/FAIL 判据都必须只有一份实现；
 * 否则 dry-run 说能跑、真跑却走另一条路，诊断结论就是假的。runStages() 只负责按计划 spawn。
 */
interface StagePlan {
  name: string;
  title: string;
  /** 解析后的完整 argv：argv[0] 是可执行（looksBinary 之前的值，与日志「# 命令:」同一口径）。 */
  argv: string[];
  /** 子进程 cwd（stages 模式 = 调用者 cwd；runner 模式 = 代码包根）。 */
  cwd: string;
  /** 注入子进程的环境（runProcess 会合并到 process.env 之上）。 */
  env: Record<string, string>;
  optional: boolean;
  logPath: string;
  /** 清单声明，执行期消费（--dry-run 也把它们报出来，便于确认落盘目标）。 */
  stdoutFile: string | null;
  reportPath: string | null;
  expectExit: number;
  expectReport: Record<string, unknown> | null;
  /** 非 null = 真实执行走 SKIP 分支（外部前置缺失 / 占位符未解析），值为原因。 */
  skipReason: string | null;
  /** 非 null = 真实执行走 FAIL 分支（脚本或 stage 路径解析失败），值为原因。 */
  failReason: string | null;
}

function stageLogPath(manifestId: string, stageName: string): string {
  return join(join(WORK_DIR, LOGS_DIR), 'case-' + manifestId + '-' + stageName + '.log');
}

/**
 * 解析 stage argv（真实执行与 --dry-run 的唯一实现）：
 *   工具脚本 cli/ | src/ | scripts/ → 源码树命中源码、安装形态回落到 dist 产物；
 *   cases/… → 语料根优先、代码包根兜底；out/… → 调用者 cwd；其余相对路径 → 包根只读数据。
 * 解析失败不在这里抛：把原因带回给调用方，由它决定走 FAIL 还是只做展示。
 */
function resolveStageArgv(stage: StageDef, vars: Record<string, string>, pathCtx: StagePathContext): { argv: string[]; scriptError: string | null; stagePathError: string | null } {
  const argv: string[] = [];
  let scriptError: string | null = null;
  let stagePathError: string | null = null;
  for (const item of stage.argv.map((entry) => substitute(entry, vars))) {
    if (isToolScriptPath(item)) {
      try {
        argv.push(resolveToolScript(item, repoRootPath()));
      } catch (error) {
        argv.push(item);
        scriptError = (error as Error).message;
      }
      continue;
    }
    // cases/… 是「case 语料」相对路径：按语料根解析，不再无条件落到代码包根（P0-3）
    if (isCasesRelativePath(item)) {
      try {
        argv.push(resolveStagePath(item, pathCtx));
      } catch (error) {
        argv.push(item);
        stagePathError = (error as Error).message;
      }
      continue;
    }
    // out/… 是运行产物 → cwd 绝对路径；其余相对路径若是包根下的只读数据 → 包根绝对路径
    argv.push(isOutRelative(item) ? outPath(item) : toolDataPath(item));
  }
  return { argv, scriptError, stagePathError };
}

/**
 * stages 模式的执行计划：按清单顺序，对 requested 里的每个 stage 做同一套解析并判定 SKIP/FAIL。
 * SKIP 优先于 FAIL —— 与真实执行的分支顺序一致（SKIP 先 continue，不会走到 FAIL 分支）。
 */
function planStages(manifest: Manifest, args: Args, external: ExternalTools, pathCtx: StagePathContext): StagePlan[] {
  const vars = { refs: external.refs.path ?? '', sdk: external.sdk.path, hvigor: external.hvigor.path, device: args.device };
  const upstream = upstreamReady(manifest, external.refs.path);
  const env = { ARKTS_PORT_CASE_REFS: external.refs.path ?? '' };
  const requested = requestedStages(manifest, args.stages);
  return (manifest.stages ?? []).filter((stage) => requested.includes(stage.name)).map((stage) => {
    const { argv, scriptError, stagePathError } = resolveStageArgv(stage, vars, pathCtx);
    const optional = stage.optional === true;
    PLACEHOLDER.lastIndex = 0;
    const unresolvedArgv = argv.filter((item) => item.includes('$' + '{'));
    const skip = !upstream.ready ? upstream.reason : placeholderSkipReason(stage.argv, manifest, args, external);
    let skipReason: string | null = null;
    if (skip !== null || unresolvedArgv.length > 0) {
      skipReason = unresolvedArgv.length > 0
        ? '占位符未解析：' + unresolvedArgv[0] + '（未知占位符：仅支持 refs / sdk / hvigor / device）'
        : (skip ?? '外部前置缺失');
    }
    const failReason = skipReason === null && (scriptError !== null || stagePathError !== null)
      ? (stagePathError ?? ('工具脚本缺失：' + scriptError))
      : null;
    return {
      name: stage.name,
      title: stage.title ?? stage.name,
      argv,
      cwd: WORK_DIR,
      env,
      optional,
      logPath: stageLogPath(manifest.id, stage.name),
      stdoutFile: stage.stdoutFile ?? null,
      reportPath: stage.reportPath ?? null,
      expectExit: stage.expect !== undefined && typeof stage.expect.exit === 'number' ? stage.expect.exit : 0,
      expectReport: stage.expect !== undefined && isObject(stage.expect.report) ? stage.expect.report : null,
      skipReason,
      failReason,
    };
  });
}

/** runner argv 里第一个「像脚本文件」的项（.mjs/.js/.cjs/.ts，含路径分隔符或绝对路径）。 */
function runnerScriptPath(argv: string[], base: string): string | null {
  for (const item of argv) {
    if (!/\.(?:mjs|cjs|js|ts)$/.test(item)) continue;
    if (!isAbsolute(item) && !item.includes('/') && !item.includes('\\')) continue;
    return isAbsolute(item) ? item : resolve(base, item);
  }
  return null;
}

/**
 * runner 模式的调用计划：整案一次委托（--stage all）或逐 stage 委托。
 * runner 自带 run.mjs 会按包根 cwd 派生脚本、按 cases/… 相对路径读数据，所以子进程 cwd 保持包根，
 * 只把 argv 里的 case 数据路径绝对化；产物根用 --out-root 指向调用者 cwd。
 */
function planRunnerInvocations(manifest: Manifest, args: Args, external: ExternalTools): StagePlan[] {
  const runner = manifest.runner as RunnerDef;
  const requested = requestedStages(manifest, args.stages);
  const invocations = args.stages === 'all' ? ['all'] : requested;
  const env = { ARKTS_PORT_CASE_REFS: external.refs.path ?? '' };
  return invocations.map((invocation) => {
    const argv = runner.cmd.slice(1).map((item) => toolDataPath(item));
    argv.push(runner.jsonFlag ?? '--json');
    argv.push(runner.stageFlag ?? '--stage', invocation);
    // 产物根 = 调用者 cwd：runner 的 out/ 写入不再落到（安装形态只读的）包根
    argv.push('--out-root', WORK_DIR);
    if (args.update) {
      if (runner.updateFlag === undefined) failUsage('case ' + manifest.id + ' 的 runner 不支持 --update');
      argv.push(runner.updateFlag);
    }
    if (external.sdk.path !== '') argv.push('--sdk', external.sdk.path);
    if (external.hvigor.path !== '') argv.push('--hvigor', external.hvigor.path);
    for (const extra of args.caseArgs) argv.push(extra);
    const fullArgv = [runner.cmd[0], ...argv];
    // runner 的判决权在 runner 自己（exit code / evidence.pass）：这里只预判「脚本文件是否存在」，
    // 供 --dry-run 报 FAIL；真实执行照原样 spawn，不因预判改变行为（已知边界，见 operations.md）。
    const scriptPath = runnerScriptPath(fullArgv, repoRootPath());
    const failReason = scriptPath !== null && !isFile(scriptPath) ? 'runner 脚本不存在：' + scriptPath : null;
    return {
      name: invocation,
      title: 'runner',
      argv: fullArgv,
      cwd: repoRootPath(),
      env,
      optional: false,
      logPath: stageLogPath(manifest.id, invocation.replace(/[^a-zA-Z0-9_-]/g, '_')),
      stdoutFile: null,
      reportPath: null,
      expectExit: 0,
      expectReport: null,
      skipReason: null,
      failReason,
    };
  });
}

function runStages(manifest: Manifest, args: Args, external: ExternalTools, pathCtx: StagePathContext): StageResult[] {
  const plans = planStages(manifest, args, external, pathCtx);
  const results: StageResult[] = [];
  mkdirSync(join(WORK_DIR, LOGS_DIR), { recursive: true });
  for (const plan of plans) {
    if (plan.skipReason !== null) {
      writeFileSync(plan.logPath, '# 状态: SKIP\n# 原因: ' + plan.skipReason + '\n', 'utf8');
      results.push({ name: plan.name, title: plan.title, status: 'SKIP', exitCode: null, durationMs: 0, summary: 'SKIP：' + plan.skipReason, logPath: relPath(plan.logPath), optional: plan.optional });
      // SKIP 不阻断后续（port 语义相反），继续跑，最终按非 optional SKIP 判 exit 3
      continue;
    }
    if (plan.failReason !== null) {
      // fail-closed：脚本/路径解析不出来就不要 spawn 一个不存在的文件（否则只会得到 CJS loader 的 MODULE_NOT_FOUND）
      writeFileSync(plan.logPath, '# 状态: FAIL\n# 命令: ' + plan.argv.join(' ') + '\n# 原因: ' + plan.failReason + '\n', 'utf8');
      results.push({ name: plan.name, title: plan.title, status: 'FAIL', exitCode: null, durationMs: 0, summary: oneLine(plan.failReason, 240), logPath: relPath(plan.logPath), optional: plan.optional });
      if (!args.doContinue) break;
      continue;
    }
    const command = plan.argv[0];
    const childArgs = plan.argv.slice(1);
    // 子进程 cwd = 调用者 cwd：产物与相对读写都落在用户当前目录，安装包根只读也能跑
    const run = runProcess(command, childArgs, plan.cwd, args.timeoutMs, plan.env);
    const logLines = ['# 命令: ' + run.command, '# 退出码: ' + String(run.exitCode), '# 耗时: ' + run.durationMs + 'ms', '---', run.stdout, run.stderr];
    writeFileSync(plan.logPath, logLines.join('\n') + '\n', 'utf8');
    if (plan.stdoutFile !== null) {
      const target = outPath(plan.stdoutFile);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, run.stdout, 'utf8');
    }
    const expectedExit = plan.expectExit;
    const metricsRaw = parseJsonText(run.stdout);
    const metrics = asObject(metricsRaw);
    // P1-4：FAIL 摘要里的「日志：」要求绝对路径（result.logPath 仍是相对路径）
    const stageLogAbs = plan.logPath;
    let status: StageResult['status'] = 'PASS';
    let summary = '';
    // #37/#38：以下两种属于「该阶段未就绪」（外部前置缺失），进 SKIP 桶而不是 FAIL：
    //   - stage 自己以 exit 3 结束（清单没把 3 当期望值）；
    //   - spawnSync ENOENT（可执行文件不在 PATH）。
    // 其余非零退出、非 ENOENT 的启动失败、超时仍然是真失败。
    if (run.timedOut) {
      status = 'FAIL';
      summary = failSummary('超时（--timeout ' + args.timeoutMs + 'ms）', run.stderr, stageLogAbs);
    } else if (run.spawnError !== null) {
      if (run.spawnErrorCode === 'ENOENT') {
        status = 'SKIP';
        summary = 'SKIP：缺可执行文件 ' + command + '（spawnSync ENOENT，外部前置缺失）：装上它，' +
          '或把所在目录加进 PATH 后重跑；日志：' + stageLogAbs;
      } else {
        status = 'FAIL';
        summary = failSummary('无法启动：' + run.spawnError, run.stderr, stageLogAbs);
      }
    } else if (run.exitCode === expectedExit) {
      summary = 'exit ' + String(run.exitCode);
    } else if (run.exitCode === EXIT_NOT_READY) {
      status = 'SKIP';
      summary = 'SKIP：stage 以 exit 3 结束（该阶段未就绪，非失败）：外部前置缺失时请补齐证据/工具链' +
        '（或把该 stage 标 optional）；日志：' + stageLogAbs;
    } else {
      status = 'FAIL';
      summary = failSummary('exit ' + String(run.exitCode) + '：' + firstMeaningfulLine(run.stderr || run.stdout), run.stderr, stageLogAbs);
    }
    if (status === 'SKIP') {
      // 未就绪也要在日志里留因，否则只剩「退出码 3 / ENOENT」看不出为什么不算失败
      appendFileSync(plan.logPath, '# 状态: SKIP（未就绪）\n# 原因: ' + summary + '\n', 'utf8');
    }
    if (status === 'PASS' && plan.expectReport !== null) {
      const mismatches = evaluateExpectReport(plan.expectReport, metrics);
      if (mismatches.length > 0) {
        status = 'WARN';
        summary += '；期望展示不一致：' + mismatches.join('，') + '（以工具结果为准）';
      } else if (metrics !== null) {
        const parts = Object.keys(plan.expectReport).map((key) => key + '=' + String(metrics[key]));
        summary += '；' + parts.join('，');
      }
    }
    const result: StageResult = {
      name: plan.name,
      title: plan.title,
      status,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      summary: oneLine(summary, 200),
      metrics: metrics ?? undefined,
      logPath: relPath(plan.logPath),
      optional: plan.optional,
    };
    if (plan.reportPath !== null) result.reportPath = relPath(outPath(plan.reportPath));
    results.push(result);
    if (status === 'FAIL' && !args.doContinue) break;
  }
  return results;
}

function readRunnerEvidence(manifest: Manifest): Record<string, unknown> | null {
  const evidence = manifest.runner?.evidence;
  if (evidence === undefined) return null;
  return asObject(readJsonFile(outPath(evidence)));
}

function normalizeGates(evidence: Record<string, unknown>, logPath: string, reportPath: string | null): StageResult[] {
  const gates = Array.isArray(evidence.gates) ? evidence.gates : [];
  const results: StageResult[] = [];
  for (const item of gates) {
    const gate = asObject(item);
    if (gate === null) continue;
    const rawStatus = typeof gate.status === 'string' ? gate.status : '';
    const status: StageResult['status'] = rawStatus === 'FAIL' ? 'FAIL' : rawStatus === 'INFO' ? 'WARN' : rawStatus === 'SKIP' ? 'SKIP' : 'PASS';
    const result: StageResult = {
      name: typeof gate.gate === 'string' ? gate.gate : 'gate',
      title: typeof gate.title === 'string' ? gate.title : (typeof gate.gate === 'string' ? gate.gate : 'gate'),
      status,
      exitCode: null,
      durationMs: 0,
      summary: oneLine(typeof gate.detail === 'string' ? gate.detail : '', 240),
      metrics: asObject(gate.metrics) ?? undefined,
      logPath,
      optional: false,
    };
    if (reportPath !== null) result.reportPath = reportPath;
    results.push(result);
  }
  return results;
}

function runRunner(manifest: Manifest, args: Args, external: ExternalTools): StageResult[] {
  // 与 --dry-run 共用 planRunnerInvocations：argv 拼装、子进程 cwd、注入 env、日志路径只有一份实现
  const plans = planRunnerInvocations(manifest, args, external);
  const runner = manifest.runner as RunnerDef;
  const results: StageResult[] = [];
  // 日志与 runner 的 evidence 都是本工具的运行产物 → 调用者 cwd：runner 收到 --out-root 后
  // 把 out/ 产物（含 evidence）写到 <WORK_DIR>/out/…，这里按同一基准读回。
  mkdirSync(join(WORK_DIR, LOGS_DIR), { recursive: true });
  const evidencePath = runner.evidence === undefined ? null : outPath(runner.evidence);
  for (const plan of plans) {
    const invocation = plan.name;
    // 防止读到上一次运行的 stale evidence
    if (evidencePath !== null) rmSync(evidencePath, { force: true });
    const run = runProcess(plan.argv[0], plan.argv.slice(1), plan.cwd, args.timeoutMs, plan.env);
    writeFileSync(plan.logPath, ['# 命令: ' + run.command, '# 退出码: ' + String(run.exitCode), '# 耗时: ' + run.durationMs + 'ms', '---', run.stdout, run.stderr].join('\n') + '\n', 'utf8');
    const evidence = evidencePath !== null && isFile(evidencePath) ? asObject(readJsonFile(evidencePath)) : asObject(parseJsonText(run.stdout));
    let stageResults: StageResult[] = [];
    if (evidence !== null) {
      stageResults = normalizeGates(evidence, relPath(plan.logPath), evidencePath === null ? null : relPath(evidencePath));
      // 逐 stage 委托时 runner 的 evidence 可能仍含全部 gates：按 evidence.selected / 本次 stage 过滤
      const selected = Array.isArray(evidence.selected) ? evidence.selected.filter((item) => typeof item === 'string') : [];
      const keep = invocation === 'all' ? selected : selected.includes(invocation) ? [invocation] : selected;
      if (keep.length > 0) {
        const filtered = stageResults.filter((stage) => keep.includes(stage.name));
        if (filtered.length > 0) stageResults = filtered;
      }
      const pass = evidence.pass === true;
      if (!pass && !stageResults.some((stage) => stage.status === 'FAIL')) {
        stageResults.push({
          name: invocation === 'all' ? 'runner' : invocation,
          title: 'runner',
          status: 'FAIL',
          exitCode: run.exitCode,
          durationMs: 0,
          summary: 'runner report pass=false（exit ' + String(run.exitCode) + '）：' + firstMeaningfulLine(run.stderr || run.stdout),
          logPath: relPath(plan.logPath),
          optional: false,
        });
      }
      if (run.exitCode !== 0 && !stageResults.some((stage) => stage.status === 'FAIL')) {
        stageResults.push({
          name: invocation === 'all' ? 'runner' : invocation,
          title: 'runner',
          status: 'FAIL',
          exitCode: run.exitCode,
          durationMs: 0,
          summary: 'runner exit ' + String(run.exitCode) + '：' + firstMeaningfulLine(run.stderr || run.stdout),
          logPath: relPath(plan.logPath),
          optional: false,
        });
      }
    } else {
      stageResults = [{
        name: invocation === 'all' ? 'runner' : invocation,
        title: 'runner',
        status: run.exitCode === 0 ? 'PASS' : 'FAIL',
        exitCode: run.exitCode,
        durationMs: 0,
        summary: run.exitCode === 0 ? 'runner exit 0（无 evidence JSON）' : 'runner exit ' + String(run.exitCode) + '：' + firstMeaningfulLine(run.stderr || run.stdout),
        logPath: relPath(plan.logPath),
        optional: false,
      }];
    }
    for (const item of stageResults) {
      item.durationMs = item.durationMs === 0 ? run.durationMs : item.durationMs;
      results.push(item);
    }
    const failed = run.exitCode !== 0 || stageResults.some((stage) => stage.status === 'FAIL') || (evidence !== null && evidence.pass !== true);
    if (failed && !args.doContinue) break;
  }
  return results;
}

// ---------------------------------------------------------------------------
// --dry-run / --explain（只解析不执行）
// ---------------------------------------------------------------------------

/**
 * --dry-run 的报告字段是**固定集合**：少一个字段，外部消费方就得自己再写一套解析去猜，
 * 那正是「dry-run 说能跑、真跑走另一条路」的起点。所以这里逐字段显式列出，不做「按需裁剪」。
 */
interface DryRunStageEntry {
  name: string;
  /** RUN = 真实执行会 spawn；SKIP = 外部前置缺失/占位符未解析；FAIL = 脚本或路径解析失败。 */
  status: 'RUN' | 'SKIP' | 'FAIL';
  optional: boolean;
  argv: string[];
  /** 实际被 spawn 的可执行文件（node → process.execPath），与 runProcess 的 looksBinary 同一口径。 */
  exePath: string;
  cwd: string;
  /** 注入子进程的环境（runProcess 会合并到 process.env 之上）。 */
  env: Record<string, string>;
  logPath: string;
  stdoutFile: string | null;
  reportPath: string | null;
  expectExit: number;
  skipReason: string | null;
  failReason: string | null;
}

interface DryRunExternalEntry {
  path: string | null;
  /** 命中的来源标签（--refs / $ARKTS_PORT_CASE_REFS / case.json refsDefault / cwd 向上…）。 */
  source: string | null;
  /** 依次尝试过的候选，形如 source=path（与真实执行同一份 attempts）。 */
  attempts: string[];
  note: string | null;
}

interface DryRunReport {
  dryRun: true;
  /** true = 本次由 --explain 触发（--dry-run 与它完全等价，只记录触发方式）。 */
  explain: boolean;
  case: string;
  title: string;
  lang: string;
  mode: 'stages' | 'runner';
  requested: string[];
  cwd: string;
  codeRoot: string;
  caseDir: string;
  casesSource: CasesSource;
  casesDir: string | null;
  /** --case 解析时按序尝试过的目录（末项即命中项）。 */
  caseAttempts: string[];
  external: { refs: DryRunExternalEntry; sdk: DryRunExternalEntry; hvigor: DryRunExternalEntry };
  /** 计划期环境子集：PATH / ARKTS_PORT_CASE_REFS 恒在，APK2HAP_CODE_ROOT / NODE_HOME 设了才列。 */
  env: Record<string, string>;
  stages: DryRunStageEntry[];
  counts: { run: number; skip: number; fail: number };
  warnings: string[];
  /** true = 至少一个 stage 会因解析失败 FAIL（真实执行会 exit 1）。 */
  wouldFail: boolean;
  exitCode: number;
}

function dryRunExternalEntry(path: string | null, attempts: Probe[], note: string | null): DryRunExternalEntry {
  const hit = path === null ? undefined : attempts[attempts.length - 1];
  return {
    path,
    source: path === null || hit === undefined ? null : hit.source,
    attempts: attempts.map((probe) => probe.source + '=' + probe.path),
    note,
  };
}

function dryRunEnvOf(refs: string): Record<string, string> {
  const env: Record<string, string> = {
    // 计划期 PATH：这就是子进程会继承的那份，除非案例脚本自己再改
    PATH: process.env.PATH ?? '',
    ARKTS_PORT_CASE_REFS: refs,
  };
  const codeRootEnv = process.env.APK2HAP_CODE_ROOT;
  if (codeRootEnv !== undefined && codeRootEnv !== '') env.APK2HAP_CODE_ROOT = codeRootEnv;
  const nodeHome = process.env.NODE_HOME;
  if (nodeHome !== undefined && nodeHome !== '') env.NODE_HOME = nodeHome;
  return env;
}

function dryRunStages(plans: StagePlan[]): DryRunStageEntry[] {
  return plans.map((plan) => ({
    name: plan.name,
    status: plan.skipReason !== null ? 'SKIP' : plan.failReason !== null ? 'FAIL' : 'RUN',
    optional: plan.optional,
    argv: plan.argv,
    exePath: looksBinary(plan.argv[0]),
    cwd: plan.cwd,
    env: plan.env,
    logPath: relPath(plan.logPath),
    stdoutFile: plan.stdoutFile === null ? null : relPath(outPath(plan.stdoutFile)),
    reportPath: plan.reportPath === null ? null : relPath(outPath(plan.reportPath)),
    expectExit: plan.expectExit,
    skipReason: plan.skipReason,
    failReason: plan.failReason,
  }));
}

function buildDryRunReport(manifest: Manifest, args: Args, external: ExternalTools, resolved: CaseResolution, pathCtx: StagePathContext, warnings: string[], casesDir: string | null): DryRunReport {
  // 关键：不复制判据 —— 与 runStages / runRunner 调同两个 plan* 函数
  const plans = manifest.mode === 'runner' ? planRunnerInvocations(manifest, args, external) : planStages(manifest, args, external, pathCtx);
  const stages = dryRunStages(plans);
  const counts = {
    run: stages.filter((entry) => entry.status === 'RUN').length,
    skip: stages.filter((entry) => entry.status === 'SKIP').length,
    fail: stages.filter((entry) => entry.status === 'FAIL').length,
  };
  const wouldFail = counts.fail > 0;
  return {
    dryRun: true,
    explain: args.explain,
    case: manifest.id,
    title: manifest.title,
    lang: manifest.lang,
    mode: manifest.mode,
    requested: requestedStages(manifest, args.stages),
    cwd: WORK_DIR,
    codeRoot: repoRootPath(),
    caseDir: resolved.dir,
    casesSource: resolved.source,
    casesDir,
    caseAttempts: resolved.attempts,
    external: {
      refs: dryRunExternalEntry(external.refs.path, external.refs.attempts, null),
      sdk: dryRunExternalEntry(external.sdk.path === '' ? null : external.sdk.path, external.sdk.attempts, external.sdk.note),
      hvigor: dryRunExternalEntry(external.hvigor.path === '' ? null : external.hvigor.path, external.hvigor.attempts, external.hvigor.note),
    },
    env: dryRunEnvOf(external.refs.path ?? ''),
    stages,
    counts,
    warnings,
    wouldFail,
    exitCode: wouldFail ? EXIT_FAIL : EXIT_OK,
  };
}

function printDryRun(report: DryRunReport): void {
  const header: string[] = [];
  header.push('dry-run  case ' + report.case + '  mode=' + report.mode + '  lang=' + report.lang +
    '  stage=' + report.requested.join(',') + '  （只解析，不 spawn、不写 out/）');
  header.push('case 目录 ' + report.caseDir + '  来源=' + report.casesSource +
    '  尝试: ' + (report.caseAttempts.length === 0 ? '（无）' : report.caseAttempts.join(' → ')));
  const externalKeys: Array<'refs' | 'sdk' | 'hvigor'> = ['refs', 'sdk', 'hvigor'];
  for (const key of externalKeys) {
    const entry = report.external[key];
    header.push(key.padEnd(6) + (entry.path === null ? '（未解析）' : entry.path) + '  来源=' + (entry.source ?? '（未给出）') +
      (entry.note === null ? '' : '  注意: ' + oneLine(entry.note, 80)));
  }
  header.push('env    ' + Object.entries(report.env).map(([key, value]) => key + '=' + oneLine(value, 90)).join('  '));
  // WARN 与结论行不受行数上限约束：上限只裁 stage 明细（全量在 --json），绝不能把结论行挤掉
  const tail: string[] = [];
  if (report.warnings.length > 0) tail.push('WARN  ' + report.warnings.join('；'));
  tail.push('结果: ' + (report.wouldFail ? '有 stage 会因解析失败 FAIL' : '全部可解析') +
    '（RUN ' + report.counts.run + ' / SKIP ' + report.counts.skip + ' / FAIL ' + report.counts.fail + '）→ exit ' + report.exitCode);
  const room = Math.max(1, HUMAN_MAX_LINES - header.length - tail.length);
  const stageLines: string[] = [];
  for (const stage of report.stages.slice(0, room)) {
    const reason = stage.status === 'SKIP' ? stage.skipReason : stage.status === 'FAIL' ? stage.failReason : null;
    stageLines.push(stage.status.padEnd(4) + '  ' + stage.name.padEnd(14) + oneLine(stage.argv.join(' '), 100) +
      (reason === null ? '' : '  ← ' + oneLine(reason, 120)));
  }
  const hidden = report.stages.length - stageLines.length;
  if (hidden > 0) {
    const note = '…还有 ' + hidden + ' 个 stage 未列出（--json 看全量）';
    if (stageLines.length >= room) stageLines[room - 1] = note;
    else stageLines.push(note);
  }
  console.log([...header, ...stageLines, ...tail].join('\n'));
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

function countsOf(stages: StageResult[]): Report['counts'] {
  return {
    pass: stages.filter((stage) => stage.status === 'PASS').length,
    warn: stages.filter((stage) => stage.status === 'WARN').length,
    fail: stages.filter((stage) => stage.status === 'FAIL').length,
    skip: stages.filter((stage) => stage.status === 'SKIP').length,
  };
}

function stageLine(stage: StageResult): string {
  const numbers = stage.metrics === undefined ? '' : '';
  return [stage.status.padEnd(4), stage.name.padEnd(12), oneLine(stage.summary, 110) + numbers, stage.logPath].join('  ');
}

function writeReport(reportPath: string, report: Report): void {
  // --report 是用户输入：相对 cwd 解析。
  const absolute = resolve(process.cwd(), reportPath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

// ---------------------------------------------------------------------------
// --digest（案例摘要：给外部消费方的门禁缓存键）
// ---------------------------------------------------------------------------

/**
 * 摘要排除的目录名（任意层级）：out/ 是运行产物、.git/ 与 node_modules/ 是版本库/依赖元数据，
 * 都不该改变「同一个 case」的身份。逐层按名字排除，子目录里的同样排掉。
 */
const DIGEST_EXCLUDED_DIRS = new Set(['out', '.git', 'node_modules']);

interface CaseDigest {
  caseSha: string;
  caseFileCount: number;
}

/**
 * caseSha：caseDir 下全部条目按「相对路径排序」后流式喂
 * `relpath \0 sha256(content)`，最后对整个流取 sha256。
 *
 * 软链不跟随（lstat + readlink）：按 `relpath \0 link \0 target` 参与，于是「目标内容变了、
 * link 文本没变」时摘要不变 —— 否则同一份语料会因为软链指向的仓库更新而漂移。
 * 绝对路径不进摘要，换 cwd / 换盘符摘要不变。
 */
function caseDigestOf(caseDir: string): CaseDigest {
  const entries: Array<{ rel: string; link: string | null }> = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const rel = prefix === '' ? name : prefix + '/' + name;
      const st = lstatSync(abs, { throwIfNoEntry: false });
      if (st === undefined) continue;
      if (st.isDirectory()) {
        if (DIGEST_EXCLUDED_DIRS.has(name)) continue;
        walk(abs, rel);
        continue;
      }
      if (st.isSymbolicLink()) {
        entries.push({ rel, link: readlinkSync(abs) });
        continue;
      }
      if (st.isFile()) entries.push({ rel, link: null });
    }
  };
  walk(caseDir, '');
  entries.sort((left, right) => (left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0));
  const hash = createHash('sha256');
  for (const entry of entries) {
    hash.update(entry.rel);
    hash.update('\0');
    if (entry.link === null) {
      hash.update(sha256File(join(caseDir, entry.rel)));
    } else {
      hash.update('link');
      hash.update('\0');
      hash.update(entry.link);
    }
  }
  return { caseSha: hash.digest('hex'), caseFileCount: entries.length };
}

/**
 * toolSha：构建标识里的 gitSha。源码树没有 dist/build-info.json → 'source'（明确的「未构建」）；
 * dist 形态的发布包把 build-info.json 放在包根（scripts/build-dist.mjs 的布局），也认，
 * 否则装出来的包会自报 source，缓存键就失去「工具版本」这一维。
 */
function toolBuildSha(): string {
  for (const file of [join(repoRootPath(), 'dist', 'build-info.json'), join(repoRootPath(), 'build-info.json')]) {
    const info = asObject(readJsonFile(file));
    if (info === null) continue;
    const sha = info.gitSha;
    if (typeof sha === 'string' && sha.trim() !== '') return sha.trim();
    return 'unknown';
  }
  return 'source';
}

/** toolVersion：代码包根 package.json 的 version（读不到报 'unknown'，不编造）。 */
function toolVersionOf(): string {
  const info = asObject(readJsonFile(join(repoRootPath(), 'package.json')));
  const version = info === null ? null : info.version;
  return typeof version === 'string' && version.trim() !== '' ? version.trim() : 'unknown';
}

interface DigestReport {
  caseId: string;
  caseDir: string;
  casesSource: CasesSource;
  caseSha: string;
  caseFileCount: number;
  toolSha: string;
  toolVersion: string;
  digest: string;
}

/** digest = sha256("case:<caseSha>\ntool:<toolSha>\nversion:<toolVersion>")：三个分量可复算，无时间戳。 */
function digestOf(caseSha: string, toolSha: string, version: string): string {
  return createHash('sha256').update('case:' + caseSha + '\ntool:' + toolSha + '\nversion:' + version).digest('hex');
}

/**
 * --digest：只算摘要，不执行任何 stage、不写 out/ 与报告（缓存键的输入侧必须零副作用）。
 * 用法错误 / 未知 case 仍走 failUsage（exit 2），与正常执行同一套前置校验。
 */
function runDigest(manifest: Manifest, resolved: CaseResolution, json: boolean): void {
  const computed = caseDigestOf(resolved.dir);
  const toolSha = toolBuildSha();
  const toolVersion = toolVersionOf();
  const report: DigestReport = {
    caseId: manifest.id,
    caseDir: resolved.dir,
    casesSource: resolved.source,
    caseSha: computed.caseSha,
    caseFileCount: computed.caseFileCount,
    toolSha,
    toolVersion,
    digest: digestOf(computed.caseSha, toolSha, toolVersion),
  };
  if (json) {
    console.log(JSON.stringify(report));
    return;
  }
  console.log('case ' + report.caseId);
  console.log('caseDir ' + report.caseDir);
  console.log('caseSha ' + report.caseSha + '（' + report.caseFileCount + ' 个条目）');
  console.log('tool build ' + report.toolSha + ', version ' + report.toolVersion);
  console.log('digest ' + report.digest);
}

// ---------------------------------------------------------------------------
// --list
// ---------------------------------------------------------------------------

/** --list 的发现根：与 --case 同一优先级顺序（显式语料根独占，否则 cwd → 工具自带）。 */
interface ListRoot {
  dir: string;
  source: CasesSource;
}

interface ListedCase {
  id: string;
  title: string;
  lang: string;
  mode: string;
  stages: string[];
  ready: boolean;
  reason: string | null;
  dir: string;
  /** 该条目来自哪个根（与 --case 报告同名），用于解释「为什么找到 / 为什么没找到」。 */
  casesSource: CasesSource;
  /** 依赖外部语料/工具链（与「可直接跑」区分；即使此刻已就位也为 true）。 */
  needsExternal: boolean;
  /** 清单声明 authorLocal:true：只能跑作者机器/作者语料。 */
  authorLocal: boolean;
}

/**
 * 无显式 --cases-dir / $APK2HAP_CASES_DIR 时的发现根（按优先级、去重）：
 * <cwd>/cases → <cwd> → <codeRoot>/cases。
 * 显式语料根仍然独占：用户指了语料根，就不该被 cwd 或工具自带语料稀释（与 --case 的优先级一致）。
 * 仓内 codeRoot === cwd 时两个根会指向同一目录，用 resolve 去重，避免同一条目报两次。
 */
function listRoots(casesDir: string | null): ListRoot[] {
  if (casesDir !== null) return [{ dir: casesDir, source: 'cases-dir' }];
  const roots: ListRoot[] = [];
  const seen = new Set<string>();
  const push = (dir: string, source: CasesSource): void => {
    const abs = resolve(dir);
    if (seen.has(abs)) return;
    seen.add(abs);
    roots.push({ dir: abs, source });
  };
  push(join(WORK_DIR, 'cases'), 'cwd');
  push(WORK_DIR, 'cwd');
  push(toolCasesDir(), 'codeRoot');
  return roots;
}

function listedCase(entry: { dir: string; manifest: Manifest | null }, root: ListRoot): ListedCase {
  if (entry.manifest === null) {
    return {
      id: relative(root.dir, entry.dir), title: '', lang: '', mode: 'invalid', stages: [],
      ready: false, needsExternal: false, authorLocal: false, reason: 'case.json 非法', dir: entry.dir, casesSource: root.source,
    };
  }
  const manifest = entry.manifest;
  const external = resolveExternal(manifest, parseArgs([]));
  const upstream = upstreamReady(manifest, external.refs.path);
  const argv = manifest.mode === 'stages' ? (manifest.stages ?? []).flatMap((stage) => stage.argv) : [];
  const placeholderMissing = placeholderSkipReason(argv, manifest, parseArgs([]), external);
  const authorLocal = manifest.authorLocal === true;
  const refsEnv = manifest.external?.refsEnv ?? 'ARKTS_PORT_CASE_REFS';
  const refsRequired = manifest.external?.requires === true;
  const refsMissing = refsRequired && external.refs.path === null;
  // needsExternal：输入依赖外部语料/工具链（不论此刻是否已就位），用来和「可直接跑」分开。
  const needsExternal = authorLocal || refsRequired || manifest.upstream !== undefined ||
    argv.some((item) => item.includes('$' + '{refs}') || item.includes('$' + '{sdk}') ||
      item.includes('$' + '{hvigor}') || item.includes('$' + '{device}'));
  const refsHint = '需外部语料：--refs / $' + refsEnv + ' 均未给出可用目录；已尝试：' +
    describeAttempts(external.refs.attempts) + '；用 --refs <dir> 或设 ' + refsEnv + '=<dir>';
  let reason: string | null;
  let ready = false;
  if (authorLocal) {
    reason = manifest.authorLocalNote ?? 'author-local：这份 case 只能跑作者机器/作者语料（不算可直接运行）';
  } else if (!upstream.ready) {
    reason = upstream.reason;
  } else if (refsMissing) {
    reason = refsHint;
  } else if (placeholderMissing !== null) {
    reason = placeholderMissing;
  } else {
    ready = true;
    reason = null;
  }
  return {
    id: manifest.id,
    title: manifest.title,
    lang: manifest.lang,
    mode: manifest.mode,
    stages: stageNames(manifest),
    ready,
    needsExternal,
    authorLocal,
    reason,
    dir: entry.dir,
    casesSource: root.source,
  };
}

function listCases(json: boolean, casesDir: string | null): void {
  const roots = listRoots(casesDir);
  const listed: ListedCase[] = [];
  const byId = new Map<string, ListedCase>();
  const shadowed: Array<{ id: string; dir: string; casesSource: CasesSource }> = [];
  const sources: Array<{ dir: string; source: CasesSource; cases: number }> = [];
  for (const root of roots) {
    if (!isDirectory(root.dir)) {
      // 显式 --cases-dir 指错必须报错（不许静默列空）；cwd / 工具自带根不存在的只是「没这一档」，跳过
      if (root.source === 'cases-dir') failUsage('cases 目录不存在：' + root.dir);
      continue;
    }
    const entries = discoverAll(root.dir);
    if (entries.length > 0) sources.push({ dir: root.dir, source: root.source, cases: entries.length });
    for (const entry of entries) {
      const row = listedCase(entry, root);
      if (byId.has(row.id)) {
        // 同 id 冲突：先扫到的根（优先级更高）胜出；落败者不静默丢弃，进 shadowed
        shadowed.push({ id: row.id, dir: row.dir, casesSource: row.casesSource });
        continue;
      }
      byId.set(row.id, row);
      listed.push(row);
    }
  }
  listed.sort((a, b) => a.id.localeCompare(b.id));
  shadowed.sort((a, b) => a.id.localeCompare(b.id));
  if (json) {
    console.log(JSON.stringify({ schemaVersion: 1, sources, cases: listed, shadowed }, null, 2));
    return;
  }
  for (const source of sources) {
    console.log('# source: ' + source.dir + ' (' + source.cases + ' cases, source=' + source.source + ')');
  }
  for (const row of listed) {
    // 第 3 列显式区分「可直接跑 / 需外部语料 / 作者本机」（issue #28）：ready 只说明此刻可跑，
    // EXT/LOCAL 说明它靠什么才可跑，免得用户以为装了工具就什么都能跑。
    const flags = row.authorLocal ? 'LOCAL ' : (row.needsExternal ? 'EXT   ' : '      ');
    console.log(String(row.id).padEnd(12) + '  ' + String(row.mode).padEnd(7) + '  ' + flags +
      (row.ready ? 'ready ' : 'SKIP  ') + String(row.stages.join(',')).padEnd(16) + '  ' +
      (row.reason === null ? '' : row.reason));
  }
  for (const loser of shadowed) {
    console.log('# shadowed: ' + loser.id + ' 在 ' + loser.dir + '（被更高优先级的同名 case 覆盖）');
  }
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

function main(): void {
  if (process.argv.includes('-h') || process.argv.includes('--help')) {
    console.log(USAGE);
    process.exit(EXIT_OK);
  }
  if (process.argv.includes('--list')) {
    listCases(process.argv.includes('--json'), resolveCasesDirOverride(casesDirRawFromArgv(process.argv.slice(2))));
    process.exit(EXIT_OK);
  }
  const args = parseArgs(process.argv.slice(2));
  const timeoutRaw = process.argv.indexOf('--timeout');
  if (timeoutRaw >= 0) {
    const parsed = Number(process.argv[timeoutRaw + 1]);
    if (!Number.isInteger(parsed) || parsed < 0) failUsage('--timeout 必须是非负整数（毫秒）：' + process.argv[timeoutRaw + 1]);
    args.timeoutMs = parsed;
  }
  if (args.caseArg === '') failUsage('缺少 --case <id|dir>');
  if (args.update && !args.caseArg) failUsage('--update 需要 --case');

  const casesDirOverride = resolveCasesDirOverride(args.casesDir);
  const resolved = resolveCaseDir(args.caseArg, casesDirOverride);
  const caseDir = resolved.dir;
  // stage argv 里 cases/… 的解析基准（P0-3）：语料根优先，代码包根兜底
  const pathCtx: StagePathContext = {
    cwd: WORK_DIR,
    caseDir,
    casesDir: casesDirOverride ?? dirname(caseDir),
  };
  const manifest = validateManifest(join(caseDir, 'case.json'), false) as Manifest;
  // --digest 在 stage 规划之前短路：只算摘要，不解析 refs/sdk/hvigor，更不执行 stage。
  if (args.digest) {
    runDigest(manifest, resolved, args.json);
    process.exit(EXIT_OK);
  }
  const requested = requestedStages(manifest, args.stages);
  if (args.update && manifest.mode !== 'runner') failUsage('case ' + manifest.id + ' 不支持 --update（stages 模式无更新语义）');

  const external = resolveExternal(manifest, args);
  const refs = external.refs.path;
  const sdk = external.sdk.path;
  const hvigor = external.hvigor.path;
  const warnings: string[] = [];
  // 显式参数 / env 给了但不可用：即使没有 stage 消费它也要报出来（不许静默降级）
  if (external.sdk.note !== null) warnings.push(external.sdk.note);
  if (external.hvigor.note !== null) warnings.push(external.hvigor.note);
  const upstream = upstreamReady(manifest, refs);
  if (!upstream.ready) warnings.push(upstream.reason ?? '上游缺失');
  if (manifest.authorLocal === true) {
    warnings.push(manifest.authorLocalNote ?? 'author-local：这份 case 只能跑作者机器/作者语料');
  }
  if (args.device !== '') {
    const consumed = manifest.mode === 'stages' && (manifest.stages ?? []).some((stage) => stage.argv.some((item) => item.includes('$' + '{device}')));
    if (!consumed) warnings.push('--device 已提供，但当前清单没有消费 device 的 stage（WARN）');
  }

  if (args.dryRun) {
    // 只解析不执行：不 mkdir out/logs、不写报告、不 spawn 任何子进程（与 --digest 一样在副作用之前短路）
    const dryRunReport = buildDryRunReport(manifest, args, external, resolved, pathCtx, warnings, casesDirOverride);
    if (args.json) {
      console.log(JSON.stringify(dryRunReport, null, 2));
    } else {
      printDryRun(dryRunReport);
    }
    process.exit(dryRunReport.wouldFail ? EXIT_FAIL : EXIT_OK);
  }

  let stages: StageResult[] = [];
  if (manifest.mode === 'runner') {
    stages = runRunner(manifest, args, external);
  } else {
    stages = runStages(manifest, args, external, pathCtx);
  }

  const requestedSet = new Set(requested);
  const executedNames = new Set(stages.map((stage) => stage.name));
  const remaining = requested.filter((name) => !executedNames.has(name));
  const stoppedEarly = remaining.length > 0;
  const counts = countsOf(stages);
  const skippedNonOptional = stages.filter((stage) => stage.status === 'SKIP' && stage.optional !== true).length;
  const nonOptionalSkipReason = stages.find((stage) => stage.status === 'SKIP' && stage.optional !== true)?.summary ?? null;
  const ok = counts.fail === 0 && skippedNonOptional === 0;

  const report: Report = {
    schemaVersion: 1,
    case: manifest.id,
    title: manifest.title,
    lang: manifest.lang,
    mode: manifest.mode,
    requested,
    stages,
    pass: ok,
    counts,
    stoppedEarly,
    remaining,
    refs,
    sdk,
    hvigor,
    skippedNonOptional,
    skipReason: nonOptionalSkipReason,
    warnings,
    casesSource: resolved.source,
    caseDir,
    reportPath: relPath(resolve(process.cwd(), args.report)),
  };
  writeReport(args.report, report);

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const lines: string[] = [];
    lines.push('case ' + manifest.id + '  mode=' + manifest.mode + '  lang=' + manifest.lang +
      '  stage=' + (args.stages === 'all' ? 'all' : requested.join(',')));
    for (const stage of stages) lines.push(stageLine(stage));
    if (warnings.length > 0) lines.push('WARN  ' + warnings.join('；'));
    const verdict = counts.fail > 0 ? 'FAIL' : skippedNonOptional > 0 ? 'SKIPPED（外部前置缺失）' : 'PASS';
    lines.push('结果: ' + verdict + '（PASS ' + counts.pass + ' / WARN ' + counts.warn + ' / FAIL ' + counts.fail +
      ' / SKIP ' + counts.skip + '）  报告: ' + report.reportPath);
    console.log(lines.slice(0, HUMAN_MAX_LINES).join('\n'));
  }
  process.exit(counts.fail > 0 ? EXIT_FAIL : skippedNonOptional > 0 ? EXIT_NOT_READY : EXIT_OK);
}

/**
 * 入口兜底（P0-4）：工具内部本来就有可读的具体报错（例如 repo-root 的「已尝试」清单），
 * 漏到顶层就变成 rc=1 + 空输出，调用方只能靠直接 import 复现。
 * 这里统一写到 stderr：环境/用法类（repo-root / APK2HAP_CODE_ROOT / APK2HAP_PROJECT_ROOT）→ exit 2，
 * 其余 → exit 1；无论如何至少留一行 stderr。
 */
function reportFatal(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  const text = message.trim() === '' ? '未捕获错误（无 message）' : message;
  const environmental = /repo-root:|APK2HAP_CODE_ROOT|APK2HAP_PROJECT_ROOT/.test(text);
  const lines: string[] = ['case: ' + text];
  if (!environmental) {
    // 环境类报文已经点名该改哪个变量，再贴栈只是噪音；其余错误保留末 3 帧便于定位
    const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack.split('\n').slice(1, 4) : [];
    for (const frame of stack) {
      const line = frame.trim();
      if (line !== '') lines.push('  ' + line);
    }
  }
  process.stderr.write(lines.join('\n') + '\n');
  process.exit(environmental ? EXIT_USAGE : EXIT_FAIL);
}

try {
  main();
} catch (error) {
  reportFatal(error);
}
