#!/usr/bin/env node
/**
 * 全量可达性检查：ArkTS 只对「从 entry 可达」的模块做类型检查，
 * 直接构建会漏掉没人 import 的文件。本工具在**临时副本**上注入探针，
 * 把 src 下所有 .ets 拉进可达图再编译，因此不会污染原工程。
 *
 * 用法：
 *   apk2hap reachability-probe --project <harmony-project> [--src entry/src/main/ets]
 *        [--entry pages/Index.ets] [--sdk <path>] [--hvigor <path>]
 *        [--json] [--report <path>] [--keep]
 *
 * 前置校验（对齐 build-hap）：--project 目录、SDK <sdk>/26.0.0/ets、hvigor bin、
 * <project>/<src> 与入口页存在。缺前置 exit 2。
 * 错误计数包含 ERROR 与 WARN 级的 arkts-* 规则违规（实测 globalThis 是 WARN，
 * 但同样必须卡门禁）；默认输出保留「探针模块数 / ArkTS 错误数 / 门禁」三行。
 *
 * 退出码：0 = 0 个 ArkTS 错误；1 = 有错误或构建失败；2 = 用法/前置缺失。
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { COPY_SKIP_NAMES, copyProjectTree, isSigningFailure, stripSigningConfigs } from './probe-copy.ts';

const USAGE = [
  '用法：',
  '  apk2hap reachability-probe --project <harmony-project> [--src entry/src/main/ets]',
  '       [--entry pages/Index.ets] [--sdk <path>] [--hvigor <path>]',
  '       [--json] [--report <path>] [--keep]',
  '  源码树：node cli/reachability-probe.ts …（参数同上）',
  '',
  '在工程临时副本里注入探针，把 src 下全部 .ets（--files 时只把列出的文件）拉进可达图后编译（不污染原工程）。',
  '',
  '参数：',
  '  --project <dir>   鸿蒙工程目录（必填，必须存在）',
  '  --src <rel>       工程内 .ets 根（默认 entry/src/main/ets）',
  '  --entry <rel>     入口页（相对 --src，默认 pages/Index.ets）',
  '  --files <a,b>     只把列出的 .ets（及其 import 闭包）拉进可达图；逗号分隔、可重复给；',
  '                    路径相对 --project（也接受相对 --src）；找不到 exit 2 并给相近名',
  '  --sdk <path>      OpenHarmony SDK（默认 OHOS_BASE_SDK_HOME；必须有 <sdk>/26.0.0/ets）',
  '  --hvigor <path>   hvigor node_modules 目录（默认 HVIGOR_HOME；必须有 @ohos/hvigor/bin/hvigor.js）',
  '  --json            stdout 只输出结构化 JSON',
  '  --report <path>   把同一份 JSON 写到文件（目录自动创建）',
  '  --keep            保留临时副本（默认清理）',
  '  --include-oh-modules  连 oh_modules 一起复制（默认排除；CMake 靠 oh_modules 注入',
  '                        composeConfig.cmake 的 target 时需要）',
  '  --strip-signing   复制后剥离副本 build-profile.json5 的 signingConfigs（默认关）',
  '                    临时副本里用不了产品树签名材料时，用它把签名问题与 ArkTS 错误分开',
  '  --self-test       阳性对照（默认关）：额外跑一轮独立构建，在副本里注入一处确定的 ArkTS',
  '                    类型错误，断言它出现在这一轮的 errors 里；未出现则整体 pass=false。',
  '                    注入轮单列在 selfTest 里、单独计数，不混入 arktsErrors；代价约翻倍构建时间',
  '  --help, -h        显示本帮助',
  '',
  '输出（默认，供 cli/port.ts 解析）：',
  '  探针模块数: <n>',
  '  注入 <已复制>/<源内总数>  （未被复制进副本、因而不在可达图里的 .ets 逐条列名）',
  '  ArkTS 错误数: <n>（全量可达；已扣除签名/profile 类失败）',
  '  其中 WARN 级: <n>   （仅当有 WARN 级 arkts 违规时打印）',
  '  签名错误数: <n>   （仅当有 profile/signing 类失败时打印；JSON 里是 signingErrors）',
  '  前 10 条： ...',
  '  门禁: PASS|FAIL',
  '',
  'JSON 关键字段（--json / --report）：',
  '  injectedFiles    注入进副本的 .ets 数量（兼容字段，仍是数字）',
  '  injectedCount    同 injectedFiles；文件清单见 injectedList（工程相对路径）',
  '  injectedList     注入进副本的 .ets 清单（超过 2000 条截断，injectedTruncated=true）',
  '  probeFiles       --files 时是本次纳入可达图的文件；未给时等于全部源内 .ets',
  '  skippedFiles     因 --files 未纳入探针的文件（未给 --files 时为 []）',
  '  stages           analyze/cmake/arkts 阶段回执：ran|skipped|failed + reason + durationMs',
  '                   必需阶段任一非 ran 时 pass=false（不再靠错误计数推绿）',
  '  requiredStages   本次 pass 判定的必需阶段（cmake 仅在检测到 native 构建时必需）',
  '  blockers         pass=false 的逐条原因（阶段未跑 / 退出码 / 错误计数）',
  '  selfTest         仅 --self-test 时出现：{ enabled, injected, detected, pass, arktsErrors, reason }',
  '                   注入轮单独构建、单独计数，不污染 arktsErrors',
  '  comparability    totalEts / injectedFiles / probeModules / missingCount：四项任一不同即不可比',
  '  --baseline <json> 与上一份 --json 报告比对；不可比时 exit 2（不拿不同规模的两次跑互相比绿）',
  '                   确认要比就加 --allow-incomparable，会打印不可信警告',
  '',
  '已移除/改名参数：',
  '  --product-tree   已移除；产品树口径改用 --include-oh-modules（连 oh_modules 一起复制）',
  '                   并配合 --strip-signing（剥离副本 signingConfigs）',
  '',
  '退出码：0 = 0 个 ArkTS 错误；1 = 有错误或构建失败；2 = 用法/前置缺失',
].join('\n');

const VALUE_OPTS = new Set(['project', 'src', 'entry', 'sdk', 'hvigor', 'report', 'files', 'baseline']);
const BOOL_OPTS = new Set(['json', 'keep', 'help', 'include-oh-modules', 'strip-signing', 'allow-incomparable', 'self-test']);

/** 列表字段上限：报告保留前 N 条完整清单，超出置 *_Truncated（issue #7 防报告膨胀）。 */
const INJECTED_LIST_LIMIT = 2000;
const PROBE_LIST_LIMIT = 2000;

/**
 * 已移除参数 → 替代口径（issue #6）：旧口径还散落在历史文档里，只回「未知参数」会让人照旧抄一遍再撞墙。
 * 命中即 exit 2（退出码语义不变），但报错带可执行的替代命令。
 */
const REMOVED_OPTS = new Map<string, string>([
  ['product-tree', '--product-tree 已移除；产品树口径请改用 --include-oh-modules' +
    '（连 oh_modules 一起复制，CMake 靠它注入 target）并配合 --strip-signing（剥离副本 signingConfigs）'],
]);

/** 副本复制时默认排除的目录名（--include-oh-modules 时放行 oh_modules）。 */
// 跳过目录名单一真源：./probe-copy.ts（探针拷贝与单测共用）

/** CMake 在找 compose::skikobridge 这类 target 时失败，通常是因为该 target 由 oh_modules 注入。 */
const OH_MODULES_HINT =
  'CMake 配置失败且错误含 was not found：该 target 可能由 oh_modules 注入，试用 --include-oh-modules';

/** 签名/profile 类失败被单列时的提示（v2 外部反馈 P1-5：签名失败曾被计成 arktsErrors）。 */
const STRIP_SIGNING_HINT =
  '签名/profile 类失败已单列 signingErrors（不计入 arktsErrors）：副本用不了产品树签名材料时，加 --strip-signing';

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const WARN_FILE = /ArkTS:WARN File:\s+(.+?):(\d+):(\d+)\s*$/;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failUsage(message: string): never {
  console.error('reachability-probe: ' + message);
  console.error('用法见：apk2hap reachability-probe --help');
  process.exit(2);
}

/** 未知参数：已移除的给迁移口径，其余回常规未知参数（都 exit 2）。 */
function failUnknownOption(key: string): never {
  const replacement = REMOVED_OPTS.get(key);
  if (replacement !== undefined) failUsage(replacement);
  failUsage('未知参数：--' + key);
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  // --files 可重复给（累加，逗号分隔）；其余取值参数保持「后者覆盖」
  const setValue = (key: string, value: string): void => {
    const previous = args[key];
    args[key] = key === 'files' && typeof previous === 'string' ? previous + ',' + value : value;
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') { args.help = true; continue; }
    if (!token.startsWith('--')) failUsage('无法识别的参数：' + token);
    const eq = token.indexOf('=');
    if (eq > 2) {
      const key = token.slice(2, eq);
      const value = token.slice(eq + 1);
      if (!VALUE_OPTS.has(key)) failUnknownOption(key);
      if (value === '') failUsage('参数 --' + key + ' 不能为空');
      setValue(key, value);
      continue;
    }
    const key = token.slice(2);
    if (BOOL_OPTS.has(key)) { args[key] = true; continue; }
    if (!VALUE_OPTS.has(key)) failUnknownOption(key);
    const next = argv[i + 1];
    if (next === undefined || next === '' || next.startsWith('--')) failUsage('参数 --' + key + ' 缺少取值');
    setValue(key, next);
    i++;
  }
  return args;
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

function walkEts(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkEts(p, out);
    else if (e.name.endsWith('.ets')) out.push(p);
  }
  return out;
}

/** 报告与 JSON 一律用工程相对 posix 路径（跨平台一致，也便于核对）。 */
function toPosix(path: string): string {
  return path.split(sep).join('/');
}

/** 形近名建议：同名文件或路径后缀命中，最多 5 条（--files 找不到时的可选项）。 */
function similarFiles(input: string, candidates: string[]): string[] {
  const wanted = toPosix(input).replace(/^\.\//, '');
  const base = wanted.slice(wanted.lastIndexOf('/') + 1);
  return candidates
    .filter((rel) => rel === wanted || rel.endsWith('/' + wanted) || rel.slice(rel.lastIndexOf('/') + 1) === base)
    .slice(0, 5);
}

/**
 * --files（issue #4）：只把这些文件（及它们 import 到的闭包）拉进可达图。
 * 路径相对 --project，也接受相对 --src；查不到 exit 2 并给相近名，免得去翻全量清单。
 */
function resolveProbeFiles(raw: string | undefined, project: string, srcDir: string, sourceEts: string[]): Set<string> | null {
  if (raw === undefined) return null;
  const inputs = String(raw).split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
  if (inputs.length === 0) failUsage('--files 不能为空（给相对 --project 的 .ets 路径，逗号分隔）');
  const candidates = sourceEts.map((file) => toPosix(relative(project, file)));
  const projectPosix = toPosix(project) + '/';
  const selected = new Set<string>();
  for (const input of inputs) {
    if (!input.endsWith('.ets')) failUsage('--files 只接受 .ets：' + input);
    const normalized = toPosix(input).replace(/^\.\//, '');
    const found = [join(project, normalized), join(srcDir, normalized)]
      .find((path) => isFile(path) && toPosix(path).startsWith(projectPosix));
    if (found === undefined) {
      const nearby = similarFiles(normalized, candidates);
      failUsage('--files 找不到：' + input + '（相对 --project，也接受相对 --src）' +
        (nearby.length > 0 ? '；相近：' + nearby.join(', ') : '；例如 ' + toPosix(relative(project, join(srcDir, entryRel)))));
    }
    selected.add(toPosix(relative(project, found)));
  }
  return selected;
}

/** 清单上限：保留前 limit 条，超出用 truncated 标记（报告不因整树清单膨胀）。 */
function capList(list: string[], limit: number): { list: string[]; truncated: boolean } {
  return { list: list.slice(0, limit), truncated: list.length > limit };
}

/** hvigor 任务行："> hvigor Finished :entry:default@CompileArkTS... after 5 s"。 */
const TASK_LINE = /(Finished|UP-TO-DATE|ERROR: Failed)\s+(:[^\s]+)/;
const TASK_DURATION = /after\s+([\d.]+)\s*(ms|s|m)\b/;

/** 阶段 ↔ hvigor 任务名（issue #53：必需阶段是否真的跑过）。 */
const CMAKE_TASKS = ['ConfigureCmake', 'BuildNativeWithCmake', 'BuildNativeWithNinja'];
const ARKTS_TASKS = ['CompileArkTS'];

type StageStatus = 'ran' | 'skipped' | 'failed';

interface StageReceipt {
  status: StageStatus;
  required: boolean;
  reason: string;
  durationMs: number | null;
}

interface SelfTestReport {
  enabled: true;
  injected: string;
  detected: boolean;
  pass: boolean;
  arktsErrors: number;
  newErrors: number;
  hvigorExitCode: number | null;
  spawnError: string | null;
  durationMs: number;
  reason: string;
}

interface TaskEvidence {
  status: 'finished' | 'cached' | 'failed';
  durationMs: number | null;
}

function taskRank(status: TaskEvidence['status']): number {
  return status === 'failed' ? 2 : status === 'cached' ? 1 : 0;
}

/** 从 hvigor 原始输出里收任务执行证据；同一任务多次出现时保留最严重的一条。 */
function collectTasks(log: string): Map<string, TaskEvidence> {
  const tasks = new Map<string, TaskEvidence>();
  for (const line of log.replace(ANSI, '').split('\n')) {
    const match = TASK_LINE.exec(line);
    if (match === null) continue;
    const full = match[2].replace(/\.+$/, '');
    const name = full.slice(full.lastIndexOf('@') + 1);
    const status: TaskEvidence['status'] = match[1] === 'ERROR: Failed'
      ? 'failed'
      : match[1] === 'UP-TO-DATE' ? 'cached' : 'finished';
    const duration = TASK_DURATION.exec(line);
    const durationMs = duration === null
      ? null
      : Math.round(Number(duration[1]) * (duration[2] === 'ms' ? 1 : duration[2] === 's' ? 1000 : 60000));
    const previous = tasks.get(name);
    if (previous === undefined || taskRank(status) > taskRank(previous.status)) {
      tasks.set(name, { status, durationMs });
    }
  }
  return tasks;
}

/** 把任务证据折算成阶段回执：没跑到 = skipped（带原因），跑失败 = failed，跑过 = ran。 */
function stageOf(tasks: Map<string, TaskEvidence>, names: string[], required: boolean, absentReason: string, cachedReason: string): StageReceipt {
  const hits = names.filter((name) => tasks.has(name)).map((name) => tasks.get(name) as TaskEvidence);
  const failed = hits.find((hit) => hit.status === 'failed');
  if (failed !== undefined) {
    return {
      status: 'failed', required,
      reason: names.join('/') + ' 任务失败（hvigor 报 ERROR: Failed）',
      durationMs: failed.durationMs,
    };
  }
  const cached = hits.find((hit) => hit.status === 'cached');
  if (cached !== undefined) return { status: 'skipped', required, reason: cachedReason, durationMs: cached.durationMs };
  const ran = hits.find((hit) => hit.status === 'finished');
  if (ran !== undefined) return { status: 'ran', required, reason: names.join('/') + ' 已执行', durationMs: ran.durationMs };
  return { status: 'skipped', required, reason: absentReason, durationMs: null };
}

/** 工程内是否有 native 构建（决定 cmake 是否必需）：扫 CMakeLists.txt，跳过依赖与产物目录。 */
const CMAKE_SCAN_SKIP = new Set([...COPY_SKIP_NAMES, '.git', '__reachability__', 'build', '.hvigor', '.preview']);

function findCmakeLists(root: string, depth = 0): string | null {
  if (depth > 6) return null;
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (CMAKE_SCAN_SKIP.has(entry.name)) continue;
      const found = findCmakeLists(join(root, entry.name), depth + 1);
      if (found !== null) return found;
    } else if (entry.name === 'CMakeLists.txt') {
      return join(root, entry.name);
    }
  }
  return null;
}

interface ArkTsError {
  level: 'ERROR' | 'WARN';
  rule: string;
  message: string;
  file: string;
  line: number;
  col: number;
  /** 位置到底有没有被解析出来（issue #51）：'?':0 既可能是「拿不到」也可能是「确实没有」，必须分开。 */
  attribution: 'parsed' | 'unavailable';
  attributionReason: string | null;
}

/**
 * 解析 hvigor 日志，同时收 ERROR 与 WARN 级的 arkts-* 违规：
 *  - ERROR：单行 "Error Message: <msg> At File: <path>:<line>:<col>"
 *  - WARN ：两行结构 "ArkTS:WARN File: <path>:<line>:<col>" + 下一行 "<msg> (arkts-*)"
 * 与 cli/lint-arkts.ts、cli/explain-errors.ts 口径一致。
 */
function parseErrors(log: string): ArkTsError[] {
  const clean = log.replace(ANSI, '');
  const lines = clean.split('\n');
  const errors: ArkTsError[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const at = line.indexOf('Error Message:');
    if (at >= 0) {
      let body = line.slice(at + 'Error Message:'.length).trim();
      let file = '?';
      let lineNo = 0;
      let col = 0;
      const pos = /\s+At File:\s+(.+?):(\d+):(\d+)\s*$/.exec(body);
      if (pos) {
        file = pos[1].trim();
        lineNo = Number(pos[2]);
        col = Number(pos[3]);
        body = body.slice(0, pos.index).trim();
      }
      const rule = /\((arkts-[a-z-]+)\)/.exec(body);
      errors.push({
        level: 'ERROR',
        rule: rule ? rule[1] : '?',
        message: body,
        file,
        line: lineNo,
        col,
        attribution: pos ? 'parsed' : 'unavailable',
        attributionReason: pos ? null : 'Error Message 行里没有 At File: <path>:<line>:<col>',
      });
      continue;
    }
    const warn = WARN_FILE.exec(line);
    if (!warn) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const body = lines[j].trim();
      if (body === '') break;
      const rule = /\((arkts-[a-z-]+)\)/.exec(body);
      if (rule) {
        errors.push({
          level: 'WARN',
          rule: rule[1],
          message: body,
          file: warn[1].trim().replace(work, '<project>'),
          line: Number(warn[2]),
          col: Number(warn[3]),
          attribution: warn[1].trim() === '' ? 'unavailable' : 'parsed',
          attributionReason: warn[1].trim() === '' ? 'ArkTS:WARN File: 行里没有路径' : null,
        });
        i = j;
      }
      break;
    }
  }
  return errors;
}

function countRules(log: string): Map<string, number> {
  const rules = new Map<string, number>();
  for (const match of log.replace(ANSI, '').matchAll(/\((arkts-[a-z-]+)\)/g)) {
    rules.set(match[1], (rules.get(match[1]) ?? 0) + 1);
  }
  return rules;
}

function sortedRules(rules: Map<string, number>): Array<[string, number]> {
  return [...rules.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function writeReport(reportPath: string, text: string): void {
  try {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, text, 'utf8');
  } catch (error) {
    failUsage('无法写入 --report ' + reportPath + '：' + errorMessage(error));
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}

if (args.project === undefined) failUsage('缺少 --project（鸿蒙工程目录）');
const projectArg = String(args.project);
const cwd = process.cwd();
const project = resolve(cwd, projectArg);
if (!isDirectory(project)) failUsage('--project 目录不存在：' + projectArg);

const srcRel = String(args.src ?? 'entry/src/main/ets');
const entryRel = String(args.entry ?? 'pages/Index.ets');
const srcDir = join(project, srcRel);
const entryPage = join(srcDir, entryRel);

const sdkArg = args.sdk === undefined ? (process.env.OHOS_BASE_SDK_HOME ?? '') : String(args.sdk);
if (sdkArg === '') failUsage('缺少 OpenHarmony SDK（--sdk 或 OHOS_BASE_SDK_HOME）');
const sdk = resolve(cwd, sdkArg);
if (!isDirectory(join(sdk, '26.0.0', 'ets'))) {
  failUsage('缺少 OpenHarmony SDK（期望 <sdk>/26.0.0/ets）：' + sdkArg +
    '；见 rules/pitfalls.md 的「构建工具链」一节');
}

const hvigorArg = args.hvigor === undefined ? (process.env.HVIGOR_HOME ?? '') : String(args.hvigor);
if (hvigorArg === '') failUsage('缺少 hvigor（--hvigor 或 HVIGOR_HOME）');
const hvigorHome = resolve(cwd, hvigorArg);
const hvigorJs = join(hvigorHome, '@ohos/hvigor/bin/hvigor.js');
if (!isFile(hvigorJs)) failUsage('缺少 hvigor 入口：' + hvigorJs);

if (!isDirectory(srcDir) || !isFile(entryPage)) {
  failUsage('找不到源目录或入口页：' + join(srcRel, entryRel) + '（可用 --src/--entry 覆盖）');
}

// 源内 .ets 清单：注入统计与 --files 校验共用；放在复制前算，--files 写错时不用白复制一遍
let sourceEts: string[] = [];
try {
  sourceEts = walkEts(srcDir).filter((file) => !file.split(sep).includes('__reachability__'));
} catch (error) {
  console.error('reachability-probe: ' + errorMessage(error));
  process.exit(1);
}
const totalEts = sourceEts.length;
const sourceRel = sourceEts.map((file) => toPosix(relative(project, file))).sort();
const selected = resolveProbeFiles(
  args.files === undefined ? undefined : String(args.files), project, srcDir, sourceEts);

const jsonOut = args.json === true;
const keep = args.keep === true;
const includeOhModules = args['include-oh-modules'] === true;
const stripSigning = args['strip-signing'] === true;
const selfTestEnabled = args['self-test'] === true;
const copySkipNames = includeOhModules
  ? COPY_SKIP_NAMES.filter((name) => name !== 'oh_modules')
  : COPY_SKIP_NAMES;
const reportPath = args.report === undefined ? null : resolve(cwd, String(args.report));

let work = '';
let exitCode = 1;
const startedAt = Date.now();

try {
  // 1) 复制到临时目录（排除构建产物与依赖）
  work = join(tmpdir(), 'arkts-probe-' + process.pid);
  // verbatimSymlinks：符号链接按原样保留，否则副本里 importer 实体化会让 OhmUrl 解析出假阳性
  copyProjectTree(project, work, { skipNames: copySkipNames });

  // 1a) --strip-signing：摘掉副本里的签名配置（tempdir 里 .p7b 通常不可用，v2 反馈 P1-5）
  let signing: { stripped: boolean; reason?: string } = { stripped: false };
  if (stripSigning) signing = stripSigningConfigs(work);

  // 1b) 注入覆盖面：源工程里的 .ets 有多少真的进了副本（被复制过滤掉的会进 missing）
  // injectedFiles 仍是数量（向后兼容）；文件清单见 injectedList（issue #7）
  const missing: string[] = [];
  const injectedList: string[] = [];
  for (const file of sourceEts) {
    const rel = toPosix(relative(project, file));
    if (isFile(join(work, rel))) injectedList.push(rel);
    else missing.push(rel);
  }
  missing.sort();
  injectedList.sort();
  const injectedFiles = injectedList.length;
  const injected = capList(injectedList, INJECTED_LIST_LIMIT);

  // 2) 生成探针：侧效应 import 全部 .ets
  const probeDir = join(work, srcRel, '__reachability__');
  mkdirSync(probeDir, { recursive: true });
  // --files：探针只 import 选中的文件，其余交给它们自己的 import 闭包带进来（不给 = 全量，行为不变）
  const modules = walkEts(join(work, srcRel))
    .filter((f) => !f.includes('__reachability__') && f !== join(work, srcRel, entryRel))
    .filter((f) => selected === null || selected.has(toPosix(relative(work, f))));
  // 探针范围回显：--files 时是所选文件，否则等于全部源内 .ets（issue #4 的 probeFiles/skippedFiles）
  const probeScope = selected === null ? sourceRel : [...selected].sort();
  const probe = capList(probeScope, PROBE_LIST_LIMIT);
  // 入口页始终是宿主（没选中也在图里），不算「未纳入」，从 skippedFiles 里排除
  const entryProjectRel = toPosix(join(srcRel, entryRel));
  const skippedScope = selected === null
    ? []
    : sourceRel.filter((rel) => !selected.has(rel) && rel !== entryProjectRel);
  const skipped = capList(skippedScope, PROBE_LIST_LIMIT);

  // 4a) 可比性（issue #52）：两次探测的规模不同就没有可比性，必须拒绝比较，而不是让数字看起来能比
  const comparability = {
    totalEts,
    injectedFiles,
    probeModules: modules.length,
    missingCount: missing.length,
  };
  const baselinePath = args.baseline === undefined ? null : resolve(cwd, String(args.baseline));
  if (baselinePath !== null) {
    let baselineJson: Record<string, unknown> = {};
    try {
      baselineJson = JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, unknown>;
    } catch (error) {
      console.error('reachability-probe: 读不到 baseline（' + baselinePath + '）：' + errorMessage(error));
      process.exit(2);
    }
    const previous = (baselineJson.comparability ?? baselineJson) as Record<string, unknown>;
    const deltas: string[] = [];
    for (const key of Object.keys(comparability) as Array<keyof typeof comparability>) {
      const before = previous[key];
      if (typeof before !== 'number') {
        deltas.push(key + '：baseline 里没有这个计数');
        continue;
      }
      if (before !== comparability[key]) deltas.push(key + '：' + String(before) + ' → ' + String(comparability[key]));
    }
    if (deltas.length > 0) {
      for (const line of deltas) console.error('reachability-probe: 不可比 ' + line);
      if (args['allow-incomparable'] !== true) {
        console.error('reachability-probe: 与 baseline 不可比，拒绝对比（确认要跑就加 --allow-incomparable）');
        process.exit(2);
      }
      console.error('reachability-probe: 已按 --allow-incomparable 继续，本次对比不可信');
    }
  }
  const imports = modules.map((f) => {
    const rel = relative(probeDir, f).split(sep).join('/').replace(/\.ets$/, '');
    return "import '" + (rel.startsWith('.') ? rel : './' + rel) + "';";
  });
  writeFileSync(join(probeDir, 'Probe.ets'), [
    '// 由 apk2hap/src/arkts/reachability-probe.ts 自动生成，仅用于把全部模块拉进可达图',
    ...imports,
    'export const REACHABILITY_PROBE = true;',
    '',
  ].join('\n'), 'utf8');

  // 3) 让探针本身可达（ArkTS 要求 import 在所有语句之前）
  const entryWork = join(work, srcRel, entryRel);
  writeFileSync(entryWork, "import '../__reachability__/Probe';\n" + readFileSync(entryWork, 'utf8'), 'utf8');

  // 4) 在副本里构建
  const res = spawnSync(
    process.execPath,
    [hvigorJs, '--mode', 'module', '-p', 'product=default', '-p', 'buildMode=debug', 'assembleHap', '--no-daemon'],
    {
      cwd: work,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        OHOS_BASE_SDK_HOME: sdk,
        NODE_PATH: hvigorHome,
        NODE_HOME: process.env.NODE_HOME ?? '/usr/bin',
      },
    },
  );
  const spawnError = res.error ? errorMessage(res.error) : null;
  const log = (res.stdout ?? '') + (res.stderr ?? '') +
    (spawnError === null ? '' : '\n[reachability-probe] 无法启动 hvigor：' + spawnError + '\n');

  // 5b) 原始日志落盘（issue #51）：--keep 只保副本，现场在 /tmp/arkts-probe-* 里搜不到带路径的错误块
  let writtenLogPath: string | null = null;
  try {
    const target = join(cwd, 'out', 'logs', 'reachability-probe-hvigor.log');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, log, 'utf8');
    writtenLogPath = target;
  } catch {
    writtenLogPath = null;
  }

  // 5a) 阶段回执（issue #53）：ArkTS 阶段没跑时计数为 0 与「跑了且干净」在计数上不可区分，必须单列
  const tasks = collectTasks(log);
  const hasNative = findCmakeLists(work) !== null;
  const exitText = res.status === null ? '未取到退出码' : 'exit ' + res.status;
  const anyFinished = [...tasks.values()].some((task) => task.status === 'finished');
  const anyFailed = [...tasks.values()].some((task) => task.status === 'failed');
  const stages: { analyze: StageReceipt; cmake: StageReceipt; arkts: StageReceipt } = {
    analyze: anyFinished
      ? { status: 'ran', required: true, reason: 'hvigor 已完成 ' + tasks.size + ' 个任务（依赖/模块解析已发生）', durationMs: null }
      : anyFailed
        ? { status: 'failed', required: true, reason: '首个 hvigor 任务失败，依赖/模块解析未完成', durationMs: null }
        : { status: 'skipped', required: true, reason: '日志里没有任何 hvigor 任务行（' + exitText + '），依赖/模块解析未发生', durationMs: null },
    cmake: stageOf(tasks, CMAKE_TASKS, hasNative,
      hasNative
        ? '日志里没有 CMake 任务（构建在到达前退出，' + exitText + '）'
        : '未检测到 native 构建（工程内无 CMakeLists.txt），不要求',
      'CMake 任务 up-to-date，未实际配置（副本应无缓存，出现即异常）'),
    arkts: stageOf(tasks, ARKTS_TASKS, true,
      '日志里没有 @CompileArkTS 任务（hvigor 未执行 ArkTS 编译，' + exitText + '）',
      'ArkTS 编译任务 up-to-date，未实际编译（副本应无缓存，出现即异常）'),
  };
  const requiredStageNames = (Object.keys(stages) as Array<keyof typeof stages>)
    .filter((name) => stages[name].required);

  // 5) 报告（ERROR + WARN 级 arkts 违规都算；签名/profile 类失败另开一桶）
  const rules = countRules(log);
  const errors = parseErrors(log);
  // 带 arkts-* 规则名的条目一律留在 ArkTS 桶，只有「没有规则名 + 文本像签名失败」的才搬走；
  // 判据表见 probe-copy.ts 的 SIGNING_ERROR_PATTERNS（文本匹配，可能误伤配置类错误）。
  const signingFailures = errors.filter((error) => error.rule === '?' && isSigningFailure(error.message + ' ' + error.file));
  const arktsFailures = errors.filter((error) => !signingFailures.includes(error));
  const total = arktsFailures.length;
  const signingErrorCount = signingFailures.length;
  const warnCount = arktsFailures.filter((error) => error.level === 'WARN').length;
  // 6) --self-test 阳性对照（issue #62）：单独一轮构建，注入一处确定的 ArkTS 类型错误，
  //    断言它出现在这一轮的报告里。单列计数，不并入主轮 arktsErrors（--help 已写明代价）。
  let selfTest: SelfTestReport | null = null;
  if (selfTestEnabled) {
    const injectionFile = join(probeDir, 'SelfTest.ets');
    const injectionRel = toPosix(relative(work, injectionFile));
    writeFileSync(injectionFile, [
      '// 由 apk2hap reachability-probe --self-test 注入：确定会触发 ArkTS 类型错误',
      "export const SELF_TEST_INJECTED: number = 'apk2hap-self-test';",
      '',
    ].join('\n'), 'utf8');
    // 必须让它可达（ArkTS 只检查可达模块），否则注入等于没注入
    const probeFile = join(probeDir, 'Probe.ets');
    writeFileSync(probeFile, "import './SelfTest';\n" + readFileSync(probeFile, 'utf8'), 'utf8');
    const selfStartedAt = Date.now();
    const selfRes = spawnSync(
      process.execPath,
      [hvigorJs, '--mode', 'module', '-p', 'product=default', '-p', 'buildMode=debug', 'assembleHap', '--no-daemon'],
      {
        cwd: work,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          OHOS_BASE_SDK_HOME: sdk,
          NODE_PATH: hvigorHome,
          NODE_HOME: process.env.NODE_HOME ?? '/usr/bin',
        },
      },
    );
    const selfSpawnError = selfRes.error ? errorMessage(selfRes.error) : null;
    const selfLog = (selfRes.stdout ?? '') + (selfRes.stderr ?? '') +
      (selfSpawnError === null ? '' : '\n[reachability-probe] 无法启动 hvigor：' + selfSpawnError + '\n');
    const selfErrors = parseErrors(selfLog);
    const selfHits = selfErrors.filter((error) => /SelfTest/.test(error.file) || /SelfTest/.test(error.message));
    // 主判据是「注入文件被点名」；兜底「较主轮新增了错误」，防止加载器改写位置时把检出误判成未检出
    const detected = selfHits.length > 0 || selfErrors.length > errors.length;
    selfTest = {
      enabled: true,
      injected: injectionRel,
      detected,
      pass: detected,
      arktsErrors: selfErrors.length,
      newErrors: Math.max(0, selfErrors.length - errors.length),
      hvigorExitCode: selfRes.status ?? null,
      spawnError: selfSpawnError,
      durationMs: Date.now() - selfStartedAt,
      reason: detected
        ? '注入的 ' + injectionRel + ' 出现在 errors 里（' + selfHits.length + ' 条命中）'
        : '注入的 ' + injectionRel + ' 没出现在 errors 里（本轮 ' + selfErrors.length + ' 条）：编译器可能没编到它，本次零错误不可信',
    };
    try {
      writeFileSync(join(cwd, 'out', 'logs', 'reachability-probe-selftest.log'), selfLog, 'utf8');
    } catch {
      // 落盘失败不影响判据
    }
  }

  // pass = 必需阶段 AND 判定（issue #53）：阶段没跑时 arktsErrors=0 不构成绿牌
  const stageBlockers = requiredStageNames
    .filter((name) => stages[name].status !== 'ran')
    .map((name) => '阶段 ' + name + '=' + stages[name].status + '（' + stages[name].reason + '）');
  const blockers = [...stageBlockers];
  if (res.status !== 0) blockers.push('hvigor 退出码 ' + String(res.status));
  if (spawnError !== null) blockers.push('无法启动 hvigor：' + spawnError);
  if (total > 0) blockers.push('arktsErrors=' + total);
  if (signingErrorCount > 0) blockers.push('signingErrors=' + signingErrorCount);
  if (selfTest !== null && !selfTest.pass) blockers.push('self-test: 注入的确定错误没有出现在报告里（阳性对照未通过）');
  const ok = blockers.length === 0;
  const hints: string[] = [];
  if (!ok && /was not found/i.test(log)) hints.push(OH_MODULES_HINT);
  if (!stripSigning && signingErrorCount > 0) hints.push(STRIP_SIGNING_HINT);
  if (!signing.stripped && signingErrorCount > 0) {
    signing = {
      ...signing,
      reason: (signing.reason === undefined ? '' : signing.reason + '；') +
        '签名类失败已单列 signingErrors（' + signingErrorCount + ' 条），副本配置未改写',
    };
  }

  const payload = {
    project,
    src: srcRel,
    entry: entryRel,
    sdk,
    hvigor: hvigorHome,
    probeModules: modules.length,
    totalEts,
    injectedFiles,
    injectedCount: injectedFiles,
    injectedList: injected.list,
    injectedTruncated: injected.truncated,
    probeFiles: probe.list,
    probeFilesTruncated: probe.truncated,
    skippedFiles: skipped.list,
    skippedFilesTruncated: skipped.truncated,
    missing,
    ohModulesIncluded: includeOhModules,
    stages,
    comparability,
    requiredStages: requiredStageNames,
    blockers,
    hints,
    arktsErrors: total,
    signingErrors: signingErrorCount,
    signing,
    warnArktsErrors: warnCount,
    pass: ok,
    ...(selfTest === null ? {} : { selfTest }),
    rules: Object.fromEntries(sortedRules(rules)),
    errors,
    hvigorExitCode: res.status ?? null,
    spawnError,
    logPath: writtenLogPath,
    durationMs: Date.now() - startedAt,
    unattributed: errors.filter((error) => error.attribution === 'unavailable').length,
    workDir: keep ? work : null,
  };
  const payloadText = JSON.stringify(payload, null, 1) + '\n';

  if (jsonOut) {
    process.stdout.write(payloadText);
  } else {
    console.log('探针模块数: ' + modules.length);
    console.log('阶段: ' + (Object.keys(stages) as Array<keyof typeof stages>).map((name) =>
      name + '=' + stages[name].status + (stages[name].required ? '' : '(非必需)')).join(' '));
    if (selected !== null) {
      console.log('探针文件（--files）: ' + probeScope.length + ' 个（其余 ' +
        skippedScope.length + ' 个未纳入可达图）:');
      for (const file of probe.list.slice(0, 10)) console.log('  ' + file);
      if (probeScope.length > 10) console.log('  … 其余 ' + (probeScope.length - 10) + ' 个见 --json 的 probeFiles');
    }
    console.log('注入 ' + injectedFiles + '/' + totalEts);
    if (missing.length > 0) {
      console.log('未注入文件（' + missing.length + '）:');
      for (const file of missing.slice(0, 10)) console.log('  ' + file);
      if (missing.length > 10) console.log('  … 其余 ' + (missing.length - 10) + ' 个见 --json 的 missing');
    }
    console.log('ArkTS 错误数: ' + total + (total === 0 ? '（全量可达）' : ''));
    const unattributedCount = errors.filter((error) => error.attribution === 'unavailable').length;
    if (unattributedCount > 0) {
      console.log('归因不可用: ' + unattributedCount + ' 条（日志里没有可用位置，逐条原因见 --json 的 attribution/attributionReason）');
    }
    if (writtenLogPath !== null) console.log('原始日志: ' + writtenLogPath);
    if (signingErrorCount > 0) {
      console.log('签名错误数: ' + signingErrorCount + '（已单列，见 --json 的 signingErrors）');
    }
    if (warnCount > 0) console.log('其中 WARN 级: ' + warnCount);
    if (rules.size > 0) {
      for (const [rule, count] of sortedRules(rules)) {
        console.log('  ' + String(count).padStart(4) + '  ' + rule);
      }
    }
    if (!ok) {
      console.log('');
      console.log('前 10 条：');
      for (const error of errors.slice(0, 10)) {
        console.log('  ' + error.message +
          (error.file === '?' ? '' : '  @ ' + error.file + ':' + error.line + ':' + error.col));
      }
    }
    if (selfTest !== null) {
      console.log('阳性对照: ' + (selfTest.pass ? '通过' : '未通过') + '（' + selfTest.reason + '）');
    }
    for (const blocker of blockers) console.log('阻断: ' + blocker);
    console.log(ok ? '门禁: PASS' : '门禁: FAIL');
    for (const hint of hints) console.log('提示: ' + hint);
    if (keep) console.log('副本保留在: ' + work);
  }

  if (reportPath !== null) writeReport(reportPath, payloadText);
  exitCode = ok ? 0 : 1;
} catch (error) {
  console.error('reachability-probe: ' + errorMessage(error));
  exitCode = 1;
} finally {
  if (work !== '' && !keep) rmSync(work, { recursive: true, force: true });
}
// 用 exitCode 而非 process.exit：--json 大输出走管道时避免截断
process.exitCode = exitCode;