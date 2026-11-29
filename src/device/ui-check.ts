#!/usr/bin/env node
/**
 * 设备 UI 核查：dumpLayout 组件树 + 截图非全黑 + 动作前后归一化 diff + hilog 稳定性，fail-closed 出报告。
 *
 * 用法：
 *   apk2hap ui-check --target <ip:port> --bundle <name>
 *        [--hap <pkg.hap> --install] [--ability EntryAbility]
 *        [--routes routes.json] [--expect expect.json]
 *        [--cold --emulator-instance <name>]
 *        [--snapshots <dir>] [--json] [--report <path>] [--log <path>]
 *        [--timeout <ms>] [--hdc <path>] [--hilog-filter <regex>]
 *
 * 前置事实（2026-11-29 实测，勿按直觉改）：
 *   - 设备侧工具是 /bin/uitest，子命令 dumpLayout / screenCap / uiInput；
 *   - dumpLayout 折叠成一条 hdc shell 约 2.1s，分两次调用约 3.5s；stdout 首行是提示语，要截到第一个 {；
 *   - force-stop 后 dump 不失败：rc=0 但只有 420B 空树，所以判据绝不能看 rc，只能看内容；
 *   - 同页两次 dump 逐字节相同，只有状态栏时钟子树 2-3 个节点的 text/originalText 在变，
 *     所以归一化 diff 必须剔除时钟子树，否则每次动作都被判成「有效果」；
 *   - Emulator -start <name> 只启动已存在的实例，不创建：实例不存在时它立刻打印
 *     "... is not found. Please create the device(folder) ..." 并非 0 退出，所以 --cold 的轮询
 *     必须同时看子进程是否已退出（否则空转满 180s）；Emulator -create 只写默认实例根 <SDK 根>/<name>，
 *     用 -instancePath 建到别处的实例 -start 找不到。
 *
 * 判据（fail-closed，逐条给 route + 断言名 + 快照路径）：
 *   1 实例健康前置（整批一次）：dump 节点数 >= 20 且截图非全黑；否则整批 ENV_UNUSABLE、exit 3，不逐 route 判红；
 *   2 成功：节点数 >= expect.minNodes，且根 child[0] 的 bundleName/abilityName/pagePath 命中；
 *   3 渲染：litPct >= expect.litPct（默认 1.0）且 Text 节点数 >= expect.minTextNodes；
 *   4 动作：有 enter 时动作前后各 dump，归一化 diff 非空且变化落在 mustContainTypes/pagePath；
 *   5 稳定性：该时段 hilog 无 forbidLog 命中。
 *
 * 退出码：0 = 全 PASS；1 = 任一 FAIL；2 = 用法/前置缺失（含 --cold 的实例不存在）；
 *         3 = 环境不可用（健康前置失败、Emulator 启动失败、被信号终止或实例未就绪超时）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { EXIT_FAIL, EXIT_OK, EXIT_USAGE } from '../exit-codes.ts';
import { isMain } from '../cli-main.ts';
import { BLACK_LIT_PCT, BLACK_MEAN, isBlackSample, sampleLuma } from './png-lite.ts';

/** 3 = 工具特定：环境不可用。exit-codes.ts 的 3 已被四个工具占用，这里按本工具契约本地定义，不改单一真源。 */
const EXIT_ENV_UNUSABLE = 3;

const SDK_VERSION = '26.0.0';
const DEFAULT_TIMEOUT_MS = 60000;
const DEFAULT_MIN_NODES = 20;
const DEFAULT_LIT_PCT = 1.0;
const DEFAULT_MUST_CONTAIN_TYPES = ['Text'];
const HEALTH_MIN_NODES = 20;
const LUMA_STEP = 4;
const REMOTE_DIR = '/data/local/tmp';
const HILOG_MAX_LINES = 200;
const COLD_POLL_INTERVAL_MS = 2000;
const COLD_BOOT_TIMEOUT_MS = 180000;
const HDC_PORT_MIN = 10000;
const HDC_PORT_MAX = 16555;
/** 首次探测的等待上限：Emulator -start 立刻崩时不等满一个轮询周期，尽快判失败。 */
const COLD_FIRST_PROBE_MS = 250;
/** 实例不存在时 Emulator -start 的实测输出（两种写法都出现过）。 */
const MISSING_INSTANCE_RE = /is not found|Please create the device/i;
/** Emulator -create 的默认镜像根、设备类型与系统版本（issue #10 实测命令里的真实默认值）。 */
const EMULATOR_DEFAULT_SDK_ROOT = '/opt/deveco-sdk';
const EMULATOR_CREATE_DEVICE_TYPE = 'phone';
const EMULATOR_CREATE_OS_VERSION = 'HarmonyOS 7.0.0(26.0.0)';
/** 实例名只允许字母/数字/下划线/空格/加号（实测约束）。 */
const INSTANCE_NAME_RE = /^[A-Za-z0-9_ +]+$/;
/** 截图文件名/远程文件名共用计数器。 */
let remoteCounter = 0;
/** Emulator 输出日志文件名计数器（每次 --cold 一份，落在系统临时目录里）。 */
let emulatorLogCounter = 0;

const USAGE = [
  '用法：',
  '  apk2hap ui-check --target <ip:port> --bundle <name>',
  '       [--hap <pkg.hap> --install] [--ability EntryAbility]',
  '       [--routes routes.json] [--expect expect.json]',
  '       [--cold --emulator-instance <name>]',
  '       [--snapshots <dir>] [--json] [--report <path>] [--log <path>]',
  '       [--timeout <ms>] [--hdc <path>] [--hilog-filter <regex>]',
  '  源码树：node cli/ui-check.ts …（参数同上）',
  '',
  '判据（fail-closed，逐条给 route + 断言名 + 快照路径）：',
  '  1 实例健康前置（整批一次）：dump 节点数 >= 20 且截图非全黑；否则整批 ENV_UNUSABLE、exit 3',
  '  2 成功：节点数 >= expect.minNodes，且根 child[0] 的 bundleName/abilityName/pagePath 命中',
  '  3 渲染：litPct >= expect.litPct（默认 1.0）且 Text 节点数 >= expect.minTextNodes',
  '  4 动作：有 enter 时动作前后各 dump，归一化 diff（剔除时钟子树）非空且落在 mustContainTypes/pagePath',
  '  5 稳定性：该时段 hilog 无 forbidLog 命中',
  '',
  '参数：',
  '  --target <ip:port>       设备地址（hdc -t；必填）',
  '  --bundle <name>          被核查的 bundleName（必填）',
  '  --hap <path>             安装用 HAP（必须与 --install 一起）',
  '  --install                安装 HAP（hdc install -r）',
  '  --ability <name>         启动/断言的 abilityName（默认 EntryAbility）',
  '  --routes <path>          routes.json：逐页进入方式与 expectKey（缺省只做首屏断言）',
  '  --expect <path>          expect.json：按 expectKey 给阈值',
  '  --cold                   启动已存在的实例：Emulator -start <name> -noWindow -hdcPort <port>（不创建）',
  '                           实例不存在会立即失败并给出 Emulator -create 命令，不空转到超时',
  '  --emulator-instance <n>  --cold 的实例名（字母/数字/下划线/空格/加号）',
  '                           实例根固定为默认的 <SDK 根>/<name>：Emulator -create 只写这里，',
  '                           -instancePath 建到别处的实例 -start 找不到',
  '  --snapshots <dir>        快照目录（默认 out/ui-check/<bundle>）',
  '  --json                   stdout 只输出结构化 JSON',
  '  --report <path>          同一份 JSON 写入文件',
  '  --log <path>             hdc 命令日志（默认 out/logs/ui-check.log）',
  '  --timeout <ms>           单条 hdc 命令超时（默认 60000；0 = 不超时）',
  '  --hdc <path>             hdc 可执行文件（默认 $HDC > SDK toolchains > PATH）',
  '  --hilog-filter <regex>   追加 forbid 正则（与 expect.forbidLog 一起判）',
  '  --help, -h               显示本帮助',
  '',
  '退出码：0 全 PASS；1 任一 FAIL；2 用法/前置缺失（含 --cold 的实例不存在）',
  '        3 环境不可用（健康前置失败、Emulator 启动失败或实例未就绪超时）',
].join('\n');

const VALUE_OPTS = new Set([
  'target', 'bundle', 'ability', 'hap', 'routes', 'expect', 'emulator-instance',
  'snapshots', 'report', 'log', 'timeout', 'hdc', 'hilog-filter',
]);
const BOOL_OPTS = new Set(['install', 'cold', 'json', 'help']);

interface RawCli {
  [key: string]: string | boolean;
}

interface LayoutNode {
  attributes: Record<string, unknown>;
  children: LayoutNode[];
}

interface LayoutRecord {
  path: string;
  type: string;
  bounds: string;
  text: string;
  originalText: string;
  checked: string;
  selected: string;
  childCount: number;
}

interface LayoutChange {
  path: string;
  type: string;
  field: string;
  from: string;
  to: string;
}

interface AppInfo {
  bundleName: string | null;
  abilityName: string | null;
  pagePath: string | null;
}

type AssertionStatus = 'PASS' | 'FAIL';

interface Assertion {
  name: string;
  status: AssertionStatus;
  detail: string;
  snapshot: string | null;
}

interface Snapshots {
  root: string;
  pathOf(rel: string): string;
  write(rel: string, data: string | Uint8Array): string | null;
  rel(rel: string): string;
}

interface HdcCommand {
  command: string;
  argv: string[];
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  spawnError: string | null;
  stdout: string;
  stderr: string;
}

interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  text: string;
  timedOut: boolean;
  spawnError: string | null;
  durationMs: number;
}

interface HdcCtx {
  cwd: string;
  target: string;
  hdc: string;
  timeoutMs: number;
  commands: HdcCommand[];
  snapshots: Snapshots;
}

interface DumpResult {
  ok: boolean;
  root: LayoutNode | null;
  raw: string;
  error: string | null;
  snapshot: string | null;
}

interface ShotResult {
  ok: boolean;
  path: string | null;
  bytes: number | null;
  sample: ReturnType<typeof sampleLuma> | null;
  error: string | null;
  snapshot: string | null;
}

interface EnterStart {
  type: 'start';
}

interface EnterTap {
  type: 'tap';
  x: number;
  y: number;
}

type EnterAction = EnterStart | EnterTap;

interface RouteSpec {
  route: string | null;
  enter: EnterAction | null;
  expectKey: string | null;
}

interface ExpectSpec {
  minNodes: number;
  bundleName: string | null;
  abilityName: string | null;
  pagePath: string | null;
  mustContainTypes: string[];
  minTextNodes: number;
  litPct: number;
  forbidLog: string[];
}

interface RouteRun {
  index: number;
  route: string | null;
  expectKey: string | null;
  status: AssertionStatus;
  pagePath: string | null;
  assertions: Assertion[];
  snapshotDir: string;
}

interface ColdResult {
  instance: string;
  port: number;
  ok: boolean;
  /** 失败时的退出码：2 = 前置缺失（实例不存在），3 = 环境不可用（启动失败/被信号终止/未就绪超时）。 */
  exitCode: number;
  message: string;
}

interface UiCheckReport {
  ok: boolean;
  exitCode: number;
  target: string;
  hdc: string;
  bundle: string;
  ability: string;
  routesFile: string | null;
  expectFile: string | null;
  cold: ColdResult | null;
  install: { requested: boolean; ok: boolean; message: string } | null;
  health: {
    ok: boolean;
    nodes: number;
    litPct: number;
    mean: number;
    message: string;
    assertions: Assertion[];
  } | null;
  routes: RouteRun[];
  snapshotsDir: string;
  logPath: string | null;
  commands: Array<{ command: string; exitCode: number | null; durationMs: number; timedOut: boolean }>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failUsage(message: string): never {
  console.error('ui-check: ' + message);
  console.error('用法见：apk2hap ui-check --help');
  process.exit(EXIT_USAGE);
}

function oneLine(text: string, max = 200): string {
  const clean = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function fmt1(value: number): string {
  return value.toFixed(1);
}

function relPath(cwd: string, target: string): string {
  return target.startsWith(cwd + '/') ? target.slice(cwd.length + 1) : target;
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function quoteArg(arg: string): string {
  return /[\s"']/.test(arg) ? JSON.stringify(arg) : arg;
}

function sleepMs(ms: number): void {
  if (ms <= 0) return;
  const flag = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(flag, 0, 0, ms);
}

function sanitizeName(text: string): string {
  const cleaned = text.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned === '' ? 'route' : cleaned;
}

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------

function parseCliArgs(argv: string[]): RawCli {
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

function parseTimeout(raw: RawCli): number {
  const text = optional(raw, 'timeout');
  if (text === null) return DEFAULT_TIMEOUT_MS;
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < 0) failUsage('--timeout 必须是非负整数（毫秒）：' + text);
  return parsed;
}

function parseHilogFilter(raw: RawCli): string[] {
  const text = optional(raw, 'hilog-filter');
  if (text === null) return [];
  try {
    new RegExp(text);
  } catch (error) {
    failUsage('--hilog-filter 不是合法正则：' + text + '（' + errorText(error) + '）');
  }
  return [text];
}

function resolveHdcPath(raw: RawCli, cwd: string): string {
  const explicit = optional(raw, 'hdc') ?? process.env.HDC ?? '';
  if (explicit !== '') {
    const absolute = resolve(cwd, explicit);
    if (!isFile(absolute)) failUsage('--hdc / $HDC 指向的文件不存在：' + explicit);
    return absolute;
  }
  const sdkHome = process.env.OHOS_BASE_SDK_HOME ?? '';
  if (sdkHome !== '') {
    const sdkRoot = resolve(cwd, sdkHome);
    const fixed = join(sdkRoot, SDK_VERSION, 'toolchains', 'hdc');
    if (isFile(fixed)) return fixed;
  }
  return 'hdc';
}

// ---------------------------------------------------------------------------
// 布局解析与归一化（纯函数，测试直接引用）
// ---------------------------------------------------------------------------

function toLayoutNode(value: unknown, where: string): LayoutNode {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('布局节点不是对象：' + where);
  }
  const record = value as Record<string, unknown>;
  const rawAttributes = record.attributes;
  const attributes: Record<string, unknown> =
    rawAttributes !== null && typeof rawAttributes === 'object' && !Array.isArray(rawAttributes)
      ? rawAttributes as Record<string, unknown>
      : {};
  const children: LayoutNode[] = [];
  const rawChildren = record.children;
  if (Array.isArray(rawChildren)) {
    for (let i = 0; i < rawChildren.length; i++) children.push(toLayoutNode(rawChildren[i], where + '.' + i));
  }
  return { attributes, children };
}

/**
 * 从 dumpLayout 的 stdout 里取布局 JSON：首行是提示语，截到第一个 {。
 * 只做语法/形状校验，不做任何「rc 是否成功」的判断（设备上 force-stop 后 rc=0 但只有空树）。
 */
export function parseLayoutText(text: string): LayoutNode {
  const start = text.indexOf('{');
  const arrayStart = text.search(/\[\s*\{/);
  if (arrayStart >= 0 && (start < 0 || arrayStart < start)) {
    throw new Error('dumpLayout 返回数组（uitest -i 窗口列表形态）；本工具只接受默认单窗口对象');
  }
  if (start < 0) throw new Error('dumpLayout 输出里没有 JSON（找不到 {）');
  const end = text.lastIndexOf('}');
  if (end <= start) throw new Error('dumpLayout 输出里的 JSON 不完整（缺少闭合 }）');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    throw new Error('dumpLayout JSON 解析失败：' + errorText(error));
  }
  if (Array.isArray(parsed)) {
    throw new Error('dumpLayout 返回数组（uitest -i 窗口列表形态）；本工具只接受默认单窗口对象');
  }
  return toLayoutNode(parsed, 'root');
}

export function nodeCount(root: LayoutNode): number {
  let total = 1;
  for (const child of root.children) total += nodeCount(child);
  return total;
}

function attrString(node: LayoutNode, key: string): string | null {
  const value = node.attributes[key];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

/** 根是合成节点（type=""），child[0] 才带 bundleName/abilityName/pagePath；缺失时向树内兜底找。 */
export function appInfo(root: LayoutNode): AppInfo {
  const candidates: LayoutNode[] = [];
  const preferred = root.children.length > 0 ? root.children[0] : root;
  candidates.push(preferred);
  candidates.push(root);
  const stack: LayoutNode[] = [root];
  while (stack.length > 0) {
    const node = stack.shift() as LayoutNode;
    candidates.push(node);
    for (const child of node.children) stack.push(child);
  }
  for (const node of candidates) {
    if (attrString(node, 'bundleName') !== null) {
      return {
        bundleName: attrString(node, 'bundleName'),
        abilityName: attrString(node, 'abilityName'),
        pagePath: attrString(node, 'pagePath'),
      };
    }
  }
  return {
    bundleName: attrString(preferred, 'bundleName'),
    abilityName: attrString(preferred, 'abilityName'),
    pagePath: attrString(preferred, 'pagePath'),
  };
}

/** 时钟文本形如 12:34 / 12:34:56（可带上午/下午/AM/PM）。 */
const CLOCK_TEXT_RE = /^(?:上午|下午|AM|PM)?\s*\d{1,2}:\d{2}(?::\d{2})?$/i;

export function isClockText(text: string): boolean {
  return CLOCK_TEXT_RE.test(text.trim());
}

export function isClockNode(node: LayoutNode): boolean {
  if (attrString(node, 'type') === 'Clock') return true;
  const text = attrString(node, 'text');
  if (text !== null && isClockText(text)) return true;
  const original = attrString(node, 'originalText');
  return original !== null && isClockText(original);
}

/** 归一化：时钟子树整棵剔除，其余节点按 path 记 type/bounds/text 等稳定字段。 */
export function normalizeLayout(root: LayoutNode): LayoutRecord[] {
  const records: LayoutRecord[] = [];
  const walk = (node: LayoutNode, path: string): void => {
    if (isClockNode(node)) return;
    records.push({
      path,
      type: attrString(node, 'type') ?? '',
      bounds: attrString(node, 'bounds') ?? '',
      text: attrString(node, 'text') ?? '',
      originalText: attrString(node, 'originalText') ?? '',
      checked: attrString(node, 'checked') ?? '',
      selected: attrString(node, 'selected') ?? '',
      childCount: node.children.length,
    });
    for (let i = 0; i < node.children.length; i++) walk(node.children[i], path + '.' + i);
  };
  walk(root, 'r');
  return records;
}

/** 稳定签名：同一页两次 dump 必须相等（时钟子树已剔除）。 */
export function layoutSignature(root: LayoutNode): string {
  return normalizeLayout(root).map((record) => [
    record.path, record.type, record.bounds, record.text, record.originalText,
    record.checked, record.selected, String(record.childCount),
  ].join('|')).join('\n');
}

const DIFF_FIELDS: Array<keyof LayoutRecord> = ['type', 'bounds', 'text', 'originalText', 'checked', 'selected', 'childCount'];

/** 归一化 diff：新增/删除/字段变化，按 path 排序。 */
export function diffLayouts(before: LayoutNode, after: LayoutNode): LayoutChange[] {
  const beforeMap = new Map<string, LayoutRecord>();
  for (const record of normalizeLayout(before)) beforeMap.set(record.path, record);
  const afterMap = new Map<string, LayoutRecord>();
  for (const record of normalizeLayout(after)) afterMap.set(record.path, record);
  const changes: LayoutChange[] = [];
  for (const [path, record] of afterMap) {
    const old = beforeMap.get(path);
    if (old === undefined) {
      changes.push({ path, type: record.type, field: 'added', from: '', to: record.text !== '' ? record.text : record.type });
      continue;
    }
    for (const field of DIFF_FIELDS) {
      const from = String(old[field]);
      const to = String(record[field]);
      if (from !== to) changes.push({ path, type: record.type, field: String(field), from, to });
    }
  }
  for (const [path, record] of beforeMap) {
    if (!afterMap.has(path)) changes.push({ path, type: record.type, field: 'removed', from: record.text !== '' ? record.text : record.type, to: '' });
  }
  changes.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return changes;
}

/** 渲染文本节点：type=Text 且 text 非空（与归一化一致，不含时钟子树）。 */
export function collectTextNodes(root: LayoutNode): LayoutNode[] {
  const found: LayoutNode[] = [];
  const walk = (node: LayoutNode): void => {
    if (isClockNode(node)) return;
    if (attrString(node, 'type') === 'Text' && attrString(node, 'text') !== null) found.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return found;
}

// ---------------------------------------------------------------------------
// hdc 执行
// ---------------------------------------------------------------------------

function runHdc(ctx: HdcCtx, argv: string[], timeoutOverride?: number): RunResult {
  const startedAt = Date.now();
  const timeoutMs = timeoutOverride === undefined ? ctx.timeoutMs : timeoutOverride;
  const fullArgv = ['-t', ctx.target, ...argv];
  const res = spawnSync(ctx.hdc, fullArgv, {
    cwd: ctx.cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs > 0 ? timeoutMs : undefined,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const durationMs = Date.now() - startedAt;
  let spawnError: string | null = null;
  let timedOut = false;
  if (res.error) {
    const error = res.error as { code?: string; message?: string };
    timedOut = error.code === 'ETIMEDOUT';
    spawnError = timedOut
      ? '超时（--timeout ' + timeoutMs + 'ms）'
      : (error.code === 'ENOENT' ? '找不到 hdc 可执行文件：' + ctx.hdc : (error.message ?? String(res.error)));
  }
  const stdout = typeof res.stdout === 'string' ? res.stdout : '';
  const stderr = typeof res.stderr === 'string' ? res.stderr : '';
  const result: RunResult = {
    exitCode: res.status,
    stdout,
    stderr,
    text: stdout + stderr,
    timedOut,
    spawnError,
    durationMs,
  };
  ctx.commands.push({
    command: 'hdc ' + fullArgv.map(quoteArg).join(' '),
    argv: fullArgv,
    exitCode: res.status,
    durationMs,
    timedOut,
    spawnError,
    stdout,
    stderr,
  });
  return result;
}

// ---------------------------------------------------------------------------
// 设备动作：dump / screenshot / hilog / 动作
// ---------------------------------------------------------------------------

function dumpLayout(ctx: HdcCtx, snapshotRel: string | null): DumpResult {
  remoteCounter += 1;
  const remote = REMOTE_DIR + '/apk2hap-ui-check-' + process.pid + '-' + remoteCounter + '.json';
  // 折叠成一条 hdc shell（实测 2.1s；分两次调用 3.5s）。rc 不看：force-stop 后 rc=0 但内容只有空树。
  const result = runHdc(ctx, ['shell', 'uitest dumpLayout -p ' + remote + '; cat ' + remote]);
  let root: LayoutNode | null = null;
  let error: string | null = null;
  if (result.spawnError !== null) {
    error = result.spawnError;
  } else if (result.timedOut) {
    error = 'uitest dumpLayout 超时';
  } else {
    try {
      root = parseLayoutText(result.text);
    } catch (parseError) {
      error = errorText(parseError);
    }
  }
  const snapshot = snapshotRel === null ? null : ctx.snapshots.write(snapshotRel, result.text);
  return { ok: error === null && root !== null, root, raw: result.text, error, snapshot };
}

function captureScreenshot(ctx: HdcCtx, snapshotRel: string): ShotResult {
  remoteCounter += 1;
  const remote = REMOTE_DIR + '/apk2hap-ui-check-' + process.pid + '-' + remoteCounter + '.png';
  const localAbs = ctx.snapshots.pathOf(snapshotRel);
  try {
    mkdirSync(dirname(localAbs), { recursive: true });
  } catch (error) {
    return { ok: false, path: localAbs, bytes: null, sample: null, error: '无法创建快照目录：' + errorText(error), snapshot: null };
  }
  const capture = runHdc(ctx, ['shell', 'uitest screenCap -p ' + remote]);
  if (capture.spawnError !== null || capture.timedOut || /^\s*error:/im.test(capture.text)) {
    return {
      ok: false, path: localAbs, bytes: null, sample: null,
      error: capture.spawnError ?? (capture.timedOut ? 'uitest screenCap 超时' : 'uitest screenCap 失败：' + oneLine(capture.text, 120)),
      snapshot: relPath(ctx.cwd, localAbs),
    };
  }
  const recv = runHdc(ctx, ['file', 'recv', remote, localAbs]);
  if (recv.spawnError !== null || recv.timedOut || !isFile(localAbs)) {
    return {
      ok: false, path: localAbs, bytes: null, sample: null,
      error: recv.spawnError ?? (recv.timedOut ? 'hdc file recv 超时' : 'file recv 后本地截图不存在：' + oneLine(recv.text, 120)),
      snapshot: relPath(ctx.cwd, localAbs),
    };
  }
  let bytes = 0;
  try {
    bytes = statSync(localAbs).size;
  } catch { bytes = 0; }
  if (bytes === 0) {
    return { ok: false, path: localAbs, bytes: 0, sample: null, error: '截图文件为空', snapshot: relPath(ctx.cwd, localAbs) };
  }
  try {
    const sample = sampleLuma(readFileSync(localAbs), LUMA_STEP);
    return { ok: true, path: localAbs, bytes, sample, error: null, snapshot: relPath(ctx.cwd, localAbs) };
  } catch (error) {
    return { ok: false, path: localAbs, bytes, sample: null, error: '截图解码失败：' + errorText(error), snapshot: relPath(ctx.cwd, localAbs) };
  }
}

function collectHilog(ctx: HdcCtx): { ok: boolean; lines: string[]; error: string | null } {
  const result = runHdc(ctx, ['shell', 'hilog', '-x'], Math.max(ctx.timeoutMs, 30000));
  if (result.spawnError !== null || result.timedOut) {
    return { ok: false, lines: [], error: result.spawnError ?? 'hilog 超时' };
  }
  const lines = result.text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  return { ok: true, lines, error: null };
}

function startAbility(ctx: HdcCtx, bundle: string, ability: string): { ok: boolean; detail: string } {
  const result = runHdc(ctx, ['shell', 'aa', 'start', '-a', ability, '-b', bundle]);
  if (result.spawnError !== null || result.timedOut) {
    return { ok: false, detail: result.spawnError ?? 'aa start 超时' };
  }
  const text = result.text;
  const errorCode = /Error Code:\s*(\d+)/i.exec(text);
  const started = /start ability successfully|successfully/i.test(text) && errorCode === null;
  return {
    ok: started,
    detail: started ? 'aa start 成功' : 'aa start 失败：' + (errorCode !== null ? 'Error Code ' + errorCode[1] : oneLine(text, 120)),
  };
}

function tapOnce(ctx: HdcCtx, x: number, y: number): { ok: boolean; detail: string } {
  const result = runHdc(ctx, ['shell', 'uitest uiInput click ' + String(x) + ' ' + String(y)]);
  if (result.spawnError !== null || result.timedOut) {
    return { ok: false, detail: result.spawnError ?? 'uitest uiInput 超时' };
  }
  return { ok: true, detail: 'tap ' + String(x) + ',' + String(y) };
}

function waitAfterAction(action: EnterAction): number {
  const envKey = action.type === 'start' ? 'APK2HAP_UI_CHECK_START_WAIT_MS' : 'APK2HAP_UI_CHECK_TAP_WAIT_MS';
  const fallback = action.type === 'start' ? 1200 : 600;
  const raw = Number(process.env[envKey] ?? fallback);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

function installHap(ctx: HdcCtx, hapAbs: string): { ok: boolean; message: string } {
  const result = runHdc(ctx, ['install', '-r', hapAbs]);
  if (result.spawnError !== null || result.timedOut) {
    return { ok: false, message: result.spawnError ?? 'hdc install 超时' };
  }
  const success = /install bundle successfully|successfully installed|install success/i.test(result.text);
  return {
    ok: success,
    message: success ? 'install bundle successfully' : '安装失败：' + oneLine(result.text, 160),
  };
}

/** 冷启动失败：2 = 前置缺失（实例不存在），3 = 环境不可用（启动失败/信号终止/未就绪超时）。 */
function coldFailure(instance: string, port: number, exitCode: number, message: string): ColdResult {
  return { instance, port, ok: false, exitCode, message };
}

/** 环境变量覆盖（测试用）：非负整数才生效，空串/非法值回落默认值。 */
function envInt(name: string, fallback: number): number {
  const text = process.env[name];
  if (text === undefined || text.trim() === '') return fallback;
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

/** 必须真的把事件循环让出去：Atomics.wait 会卡住 spawn 的 exit 事件，fail-fast 就永远不会触发。 */
async function sleepAsync(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((done) => { setTimeout(done, ms); });
}

/** 读 Emulator 的输出日志并压成一行；读不出返回空串（不影响判定）。 */
function emulatorOutput(logPath: string, max = 240): string {
  let text = '';
  try {
    text = readFileSync(logPath, 'utf8');
  } catch {
    return '';
  }
  const flat = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '').join(' ');
  return oneLine(flat, max);
}

/** 可直接执行的建实例命令：镜像根认 $OHOS_BASE_SDK_HOME，回落实测默认 /opt/deveco-sdk。 */
function emulatorCreateCommand(instance: string): string {
  const imageRoot = process.env.OHOS_BASE_SDK_HOME ?? EMULATOR_DEFAULT_SDK_ROOT;
  return 'Emulator -create "' + instance + '" -deviceType ' + EMULATOR_CREATE_DEVICE_TYPE +
    ' -osVersion "' + EMULATOR_CREATE_OS_VERSION + '" -imageRoot ' + imageRoot;
}

function missingInstanceMessage(instance: string, output: string): string {
  const reason = output === '' ? 'Emulator -start 立刻退出' : 'Emulator -start 立刻退出：' + output;
  return '实例「' + instance + '」不存在（' + reason + '）。先建实例再重试：' + emulatorCreateCommand(instance) +
    '（-create 只写默认实例根 <SDK 根>/<name>，-instancePath 建到别处的实例 -start 找不到；' +
    '实例名只允许字母/数字/下划线/空格/加号，Emulator -list 可查看现有实例）';
}

/**
 * Emulator -start 子进程已退出时的判定（fail-fast）：
 *   - 输出里出现「is not found / Please create the device」→ 前置缺失 exit 2，message 给 -create 命令；
 *   - 退出码非 0 或被信号终止 → 环境不可用 exit 3；
 *   - 退出码 0（守护化形态）→ 返回 null，仍按原语义轮询到超时，不改变既有行为。
 */
function emulatorExitFailure(
  instance: string,
  port: number,
  code: number | null,
  signal: string | null,
  logPath: string,
): ColdResult | null {
  const output = emulatorOutput(logPath);
  if (MISSING_INSTANCE_RE.test(output)) {
    return coldFailure(instance, port, EXIT_USAGE, missingInstanceMessage(instance, output));
  }
  if (code === 0 && signal === null) return null;
  const why = signal !== null ? '被信号 ' + signal + ' 终止' : '退出码 ' + String(code);
  return coldFailure(
    instance, port, EXIT_ENV_UNUSABLE,
    'Emulator -start 已退出（' + why + '），实例不会就绪' + (output === '' ? '' : '：' + output) +
      '（输出日志：' + logPath + '）',
  );
}

/** spawn 与文件重定向分开，避免 child 在 try/finally 里被「可能未赋值」判定挡住。 */
function spawnEmulator(
  emulator: string, instance: string, port: number, cwd: string, logPath: string,
): { child: ReturnType<typeof spawn> | null; error: string | null } {
  try {
    const fd = openSync(logPath, 'w');
    try {
      return {
        child: spawn(emulator, ['-start', instance, '-noWindow', '-hdcPort', String(port)], {
          cwd,
          stdio: ['ignore', fd, fd],
          detached: true,
        }),
        error: null,
      };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return { child: null, error: errorText(error) };
  }
}

/**
 * 冷启动：Emulator -start <name> -noWindow -hdcPort <port>，轮询到首次可 dump。
 *
 * 两个实测约束决定这个实现（勿按直觉改）：
 *   1 -start 只启动已存在的实例、不创建；实例不存在时它立刻非 0 退出并打印 "is not found"，
 *     所以轮询期间必须同时看子进程是否已退出，否则要空转满 COLD_BOOT_TIMEOUT_MS 才报超时；
 *   2 子进程要长期驻留，stdio 用文件 fd 而不是 pipe：pipe 会挂住事件循环，本进程退出后写端还会 EPIPE。
 */
async function coldStart(ctx: HdcCtx, instance: string, port: number): Promise<ColdResult> {
  const emulator = resolveEmulatorPath();
  if (emulator === null) {
    return coldFailure(instance, port, EXIT_ENV_UNUSABLE, '找不到 Emulator：设 $DEVECO_EMULATOR，或把 Emulator 放进 PATH');
  }
  emulatorLogCounter += 1;
  const logPath = join(tmpdir(), 'apk2hap-emulator-' + String(process.pid) + '-' + String(emulatorLogCounter) + '.log');
  const spawned = spawnEmulator(emulator, instance, port, ctx.cwd, logPath);
  if (spawned.child === null) {
    return coldFailure(instance, port, EXIT_ENV_UNUSABLE, 'Emulator 启动失败：' + String(spawned.error));
  }
  const child = spawned.child;
  let spawnError: string | null = null;
  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: string | null = null;
  child.on('error', (error) => { spawnError = errorText(error); });
  child.on('exit', (code, signal) => { exited = true; exitCode = code; exitSignal = signal; });
  // 与原先一致：脱离父进程，ui-check 结束后模拟器继续跑；监听仍在本进程存活期间生效（故需要 async 轮询）。
  child.unref();
  const timeoutMs = envInt('APK2HAP_UI_CHECK_COLD_TIMEOUT_MS', COLD_BOOT_TIMEOUT_MS);
  const pollMs = envInt('APK2HAP_UI_CHECK_COLD_POLL_MS', COLD_POLL_INTERVAL_MS);
  const deadline = Date.now() + timeoutMs;
  let first = true;
  while (Date.now() < deadline) {
    const waitMs = Math.min(first ? COLD_FIRST_PROBE_MS : pollMs, Math.max(0, deadline - Date.now()));
    first = false;
    await sleepAsync(waitMs);
    if (spawnError !== null) {
      return coldFailure(instance, port, EXIT_ENV_UNUSABLE, 'Emulator 启动失败：' + spawnError);
    }
    if (exited) {
      const failed = emulatorExitFailure(instance, port, exitCode, exitSignal, logPath);
      if (failed !== null) return failed;
    }
    runHdc(ctx, ['tconn', ctx.target]);
    const dump = dumpLayout(ctx, null);
    if (dump.ok && dump.root !== null && nodeCount(dump.root) >= 1) {
      try {
        unlinkSync(logPath);
      } catch {
        // 日志删不掉不影响结论
      }
      return {
        instance, port, ok: true, exitCode: EXIT_OK,
        message: '实例 ' + instance + ' 首次可 dump（hdcPort ' + String(port) + '）',
      };
    }
  }
  return coldFailure(
    instance, port, EXIT_ENV_UNUSABLE,
    '等待实例可 dump 超时（' + String(timeoutMs) + 'ms）；实测冷启动到首次可 dump 约 72s',
  );
}

function resolveEmulatorPath(): string | null {
  const explicit = process.env.DEVECO_EMULATOR ?? '';
  if (explicit !== '' && isFile(explicit)) return explicit;
  const sdkHome = process.env.OHOS_BASE_SDK_HOME ?? '';
  const candidates: string[] = [];
  if (sdkHome !== '') {
    candidates.push(join(sdkHome, 'emulator', 'Emulator'));
    candidates.push(join(sdkHome, 'tools', 'emulator', 'Emulator'));
  }
  candidates.push('/opt/deveco-sdk/emulator/Emulator');
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  const probe = spawnSync('Emulator', ['-h'], { encoding: 'utf8', timeout: 5000 });
  if (probe.error === undefined) return 'Emulator';
  const code = (probe.error as { code?: string }).code;
  return code === 'ENOENT' ? null : 'Emulator';
}

// ---------------------------------------------------------------------------
// routes.json / expect.json
// ---------------------------------------------------------------------------

function readJsonFile(cwd: string, arg: string, label: string): unknown {
  const absolute = resolve(cwd, arg);
  if (!isFile(absolute)) failUsage(label + ' 文件不存在：' + arg);
  try {
    return JSON.parse(readFileSync(absolute, 'utf8'));
  } catch (error) {
    failUsage(label + ' 不是合法 JSON：' + arg + '（' + errorText(error) + '）');
  }
}

function expectNumber(value: unknown, label: string, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) failUsage(label + ' 必须是数字');
  return value;
}

function normalizeExpect(key: string, value: unknown): ExpectSpec {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    failUsage('expect.json 的 ' + key + ' 必须是对象');
  }
  const record = value as Record<string, unknown>;
  const typesRaw = record.mustContainTypes;
  const mustContainTypes: string[] = [];
  if (typesRaw !== undefined && typesRaw !== null) {
    if (!Array.isArray(typesRaw) || typesRaw.some((item) => typeof item !== 'string')) {
      failUsage('expect.json 的 ' + key + '.mustContainTypes 必须是字符串数组');
    }
    for (const item of typesRaw as string[]) mustContainTypes.push(item);
  }
  const forbidRaw = record.forbidLog;
  const forbidLog: string[] = [];
  if (forbidRaw !== undefined && forbidRaw !== null) {
    if (!Array.isArray(forbidRaw) || forbidRaw.some((item) => typeof item !== 'string')) {
      failUsage('expect.json 的 ' + key + '.forbidLog 必须是字符串数组');
    }
    for (const item of forbidRaw as string[]) {
      try {
        new RegExp(item);
      } catch (error) {
        failUsage('expect.json 的 ' + key + '.forbidLog 不是合法正则：' + item + '（' + errorText(error) + '）');
      }
      forbidLog.push(item);
    }
  }
  const text = (field: string): string | null => {
    const raw = record[field];
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string' || raw.trim() === '') failUsage('expect.json 的 ' + key + '.' + field + ' 必须是非空字符串');
    return raw.trim();
  };
  return {
    minNodes: expectNumber(record.minNodes, 'expect.json 的 ' + key + '.minNodes', DEFAULT_MIN_NODES),
    bundleName: text('bundleName'),
    abilityName: text('abilityName'),
    pagePath: text('pagePath'),
    mustContainTypes: mustContainTypes.length > 0 ? mustContainTypes : DEFAULT_MUST_CONTAIN_TYPES.slice(),
    minTextNodes: expectNumber(record.minTextNodes, 'expect.json 的 ' + key + '.minTextNodes', 0),
    litPct: expectNumber(record.litPct, 'expect.json 的 ' + key + '.litPct', DEFAULT_LIT_PCT),
    forbidLog,
  };
}

function loadExpect(cwd: string, arg: string | null): Record<string, ExpectSpec> {
  if (arg === null) return {};
  const parsed = readJsonFile(cwd, arg, '--expect');
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    failUsage('--expect 必须是 {expectKey: 阈值对象} 形态的 JSON 对象：' + arg);
  }
  const map: Record<string, ExpectSpec> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    map[key] = normalizeExpect(key, value);
  }
  return map;
}

function normalizeEnter(value: unknown, index: number): EnterAction | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    failUsage('routes.json 第 ' + index + ' 项的 enter 必须是对象');
  }
  const record = value as Record<string, unknown>;
  const type = record.type;
  if (type === 'start') return { type: 'start' };
  if (type === 'tap') {
    const x = record.x;
    const y = record.y;
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
      failUsage('routes.json 第 ' + index + ' 项的 tap 需要数字 x/y');
    }
    return { type: 'tap', x, y };
  }
  failUsage('routes.json 第 ' + index + ' 项的 enter.type 只支持 "start" 或 "tap"');
}

function loadRoutes(cwd: string, arg: string | null): RouteSpec[] {
  if (arg === null) return [];
  const parsed = readJsonFile(cwd, arg, '--routes');
  if (!Array.isArray(parsed)) failUsage('--routes 必须是数组：' + arg);
  const routes: RouteSpec[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      failUsage('routes.json 第 ' + i + ' 项必须是对象');
    }
    const record = item as Record<string, unknown>;
    const routeRaw = record.route;
    if (routeRaw !== undefined && routeRaw !== null && typeof routeRaw !== 'string') {
      failUsage('routes.json 第 ' + i + ' 项的 route 必须是字符串');
    }
    const keyRaw = record.expectKey;
    if (keyRaw !== undefined && keyRaw !== null && typeof keyRaw !== 'string') {
      failUsage('routes.json 第 ' + i + ' 项的 expectKey 必须是字符串');
    }
    routes.push({
      route: typeof routeRaw === 'string' && routeRaw.trim() !== '' ? routeRaw.trim() : null,
      enter: normalizeEnter(record.enter, i),
      expectKey: typeof keyRaw === 'string' && keyRaw.trim() !== '' ? keyRaw.trim() : null,
    });
  }
  return routes;
}

/** 无 routes 时选默认期望：优先 default 键，其次唯一键，没有就是默认阈值。 */
function resolveDefaultExpect(map: Record<string, ExpectSpec>): ExpectSpec | null {
  const keys = Object.keys(map);
  if (keys.length === 0) return null;
  if (map.default !== undefined) return map.default;
  if (keys.length === 1) return map[keys[0]];
  failUsage('--expect 有多个键但没有 "default"，且未给 --routes：无法决定首屏用哪套阈值');
}

function defaultExpect(): ExpectSpec {
  return {
    minNodes: DEFAULT_MIN_NODES,
    bundleName: null,
    abilityName: null,
    pagePath: null,
    mustContainTypes: DEFAULT_MUST_CONTAIN_TYPES.slice(),
    minTextNodes: 0,
    litPct: DEFAULT_LIT_PCT,
    forbidLog: [],
  };
}

// ---------------------------------------------------------------------------
// 断言与判定
// ---------------------------------------------------------------------------

function makeAssertion(name: string, ok: boolean, detail: string, snapshot: string | null): Assertion {
  return { name, status: ok ? 'PASS' : 'FAIL', detail, snapshot };
}

function statusOf(assertions: Assertion[]): AssertionStatus {
  return assertions.every((item) => item.status === 'PASS') ? 'PASS' : 'FAIL';
}

function checkHealth(ctx: HdcCtx): { ok: boolean; nodes: number; litPct: number; mean: number; message: string; assertions: Assertion[] } {
  const assertions: Assertion[] = [];
  const dump = dumpLayout(ctx, 'health/layout.json');
  const nodes = dump.root === null ? 0 : nodeCount(dump.root);
  assertions.push(makeAssertion('env.dump', dump.ok, dump.error ?? ('dumpLayout 成功，' + String(nodes) + ' 节点'), dump.snapshot));
  assertions.push(makeAssertion('env.nodes', dump.ok && nodes >= HEALTH_MIN_NODES,
    String(nodes) + ' >= ' + String(HEALTH_MIN_NODES) + '（空树/force-stop 现场会小于该值）', dump.snapshot));
  const shot = captureScreenshot(ctx, 'health/screen.png');
  assertions.push(makeAssertion('env.screenshot', shot.ok, shot.error ?? ('截图 ' + String(shot.bytes) + ' 字节'), shot.snapshot));
  const sample = shot.sample;
  const notBlack = shot.ok && sample !== null && !isBlackSample(sample);
  assertions.push(makeAssertion('env.render', notBlack,
    sample === null
      ? '无亮度采样'
      : ('litPct=' + fmt1(sample.litPct) + ' mean=' + fmt1(sample.mean) +
        (notBlack ? '（非全黑）' : '（判全黑：litPct<' + String(BLACK_LIT_PCT) + '% 或 mean<' + String(BLACK_MEAN) + '）')),
    shot.snapshot));
  const ok = statusOf(assertions) === 'PASS';
  return {
    ok,
    nodes,
    litPct: sample === null ? 0 : sample.litPct,
    mean: sample === null ? 0 : sample.mean,
    message: ok ? '实例健康：' + String(nodes) + ' 节点，非全黑' : '实例不可用（ENV_UNUSABLE）：dump 空树或截图全黑',
    assertions,
  };
}

function routeDirName(index: number, spec: RouteSpec): string {
  const label = spec.route === null ? 'default' : sanitizeName(spec.route);
  return 'route-' + String(index).padStart(2, '0') + '-' + label;
}

function runRoute(
  ctx: HdcCtx,
  index: number,
  spec: RouteSpec,
  expect: ExpectSpec | null,
  bundle: string,
  ability: string,
  extraForbid: string[],
): RouteRun {
  const dir = routeDirName(index, spec);
  const assertions: Assertion[] = [];
  if (expect === null) {
    assertions.push(makeAssertion('route.expect', false,
      'expect.json 缺 expectKey "' + String(spec.expectKey) + '"（fail-closed：无法判定即 FAIL）', null));
    return {
      index, route: spec.route, expectKey: spec.expectKey, status: statusOf(assertions),
      pagePath: null, assertions, snapshotDir: ctx.snapshots.rel(dir),
    };
  }

  let before: DumpResult | null = null;
  if (spec.enter !== null) before = dumpLayout(ctx, dir + '/layout-before.json');

  let actionError: string | null = null;
  if (spec.enter !== null) {
    if (spec.enter.type === 'start') {
      const started = startAbility(ctx, bundle, ability);
      if (!started.ok) actionError = started.detail;
    } else if (before === null || !before.ok) {
      actionError = '动作前 dump 不可用，未执行 tap';
    } else {
      const tapped = tapOnce(ctx, spec.enter.x, spec.enter.y);
      if (!tapped.ok) actionError = tapped.detail;
    }
    sleepMs(waitAfterAction(spec.enter));
  }

  const after = dumpLayout(ctx, dir + (spec.enter === null ? '/layout.json' : '/layout-after.json'));
  const nodes = after.root === null ? 0 : nodeCount(after.root);
  const info = after.root === null ? { bundleName: null, abilityName: null, pagePath: null } : appInfo(after.root);
  assertions.push(makeAssertion('success.dump', after.ok, after.error ?? ('dumpLayout 成功，' + String(nodes) + ' 节点'), after.snapshot));
  assertions.push(makeAssertion('success.nodes', after.ok && nodes >= expect.minNodes,
    String(nodes) + ' >= ' + String(expect.minNodes), after.snapshot));
  const wantBundle = expect.bundleName ?? bundle;
  const wantAbility = expect.abilityName ?? ability;
  assertions.push(makeAssertion('success.bundle', info.bundleName === wantBundle,
    '实际 ' + String(info.bundleName) + '，期望 ' + wantBundle, after.snapshot));
  assertions.push(makeAssertion('success.ability', info.abilityName === wantAbility,
    '实际 ' + String(info.abilityName) + '，期望 ' + wantAbility, after.snapshot));
  if (expect.pagePath !== null) {
    assertions.push(makeAssertion('success.pagePath', info.pagePath === expect.pagePath,
      '实际 ' + String(info.pagePath) + '，期望 ' + expect.pagePath, after.snapshot));
  } else {
    assertions.push(makeAssertion('success.pagePath', info.pagePath !== null,
      '实际 ' + String(info.pagePath) + '，期望非空（expect 未给 pagePath 时不比对具体值）', after.snapshot));
  }

  const shot = captureScreenshot(ctx, dir + '/screen.png');
  assertions.push(makeAssertion('render.screenshot', shot.ok, shot.error ?? ('截图 ' + String(shot.bytes) + ' 字节'), shot.snapshot));
  if (shot.ok && shot.sample !== null) {
    const litOk = shot.sample.litPct >= expect.litPct;
    assertions.push(makeAssertion('render.litPct', litOk,
      'litPct=' + fmt1(shot.sample.litPct) + ' >= ' + String(expect.litPct) + (litOk ? '' : '（偏暗/全黑）'), shot.snapshot));
  } else {
    assertions.push(makeAssertion('render.litPct', false, '无亮度采样（截图失败）', shot.snapshot));
  }
  const textNodes = after.root === null ? 0 : collectTextNodes(after.root).length;
  assertions.push(makeAssertion('render.textNodes', after.ok && textNodes >= expect.minTextNodes,
    String(textNodes) + ' >= ' + String(expect.minTextNodes), after.snapshot));

  if (spec.enter !== null) {
    if (actionError !== null) {
      assertions.push(makeAssertion('action.effect', false, 'ACTION_NO_EFFECT ' + actionError, after.snapshot));
    } else if (before === null || !before.ok || before.root === null || after.root === null) {
      assertions.push(makeAssertion('action.effect', false, 'ACTION_NO_EFFECT 动作前/后 dump 不可用', after.snapshot));
    } else {
      const changes = diffLayouts(before.root, after.root);
      const beforeInfo = appInfo(before.root);
      const pagePathChanged = beforeInfo.pagePath !== info.pagePath;
      const attributed = changes.some((change) => expect.mustContainTypes.indexOf(change.type) !== -1);
      const changedTypes = changes.map((change) => change.type).filter((type, i, all) => all.indexOf(type) === i);
      const ok = changes.length > 0 && (pagePathChanged || attributed);
      let detail: string;
      if (ok) {
        detail = '归一化 diff ' + String(changes.length) + ' 处' + (pagePathChanged ? '，pagePath ' + String(beforeInfo.pagePath) + ' -> ' + String(info.pagePath) : '，类型 ' + JSON.stringify(changedTypes));
      } else if (changes.length === 0) {
        detail = 'ACTION_NO_EFFECT 归一化 diff 为空（时钟子树已剔除，动作没有改变组件树）';
      } else {
        detail = 'ACTION_NO_EFFECT 变化未落在 mustContainTypes=' + JSON.stringify(expect.mustContainTypes) + '（实际变化类型：' + JSON.stringify(changedTypes) + '）';
      }
      assertions.push(makeAssertion('action.effect', ok, detail, after.snapshot));
    }
  }

  const hilog = collectHilog(ctx);
  const hilogSnapshot = ctx.snapshots.write(dir + '/hilog.txt', hilog.lines.join('\n') + '\n');
  assertions.push(makeAssertion('log.hilog', hilog.ok, hilog.error ?? ('hilog ' + String(hilog.lines.length) + ' 行'), hilogSnapshot));
  const patterns = expect.forbidLog.concat(extraForbid);
  const hits: Array<{ pattern: string; line: string }> = [];
  for (const pattern of patterns) {
    const regex = new RegExp(pattern);
    for (const line of hilog.lines) {
      if (regex.test(line)) { hits.push({ pattern, line }); break; }
    }
  }
  const forbidOk = hilog.ok && hits.length === 0;
  const forbidDetail = forbidOk
    ? 'forbidLog=' + JSON.stringify(patterns) + ' 无命中'
    : (hits.length > 0
      ? 'LOG_ERROR 命中 forbidLog=' + hits[0].pattern + '：' + oneLine(hits[0].line, 160)
      : 'LOG_ERROR hilog 不可用：' + String(hilog.error));
  assertions.push(makeAssertion('log.forbidden', forbidOk, forbidDetail, hilogSnapshot));

  return {
    index,
    route: spec.route,
    expectKey: spec.expectKey,
    status: statusOf(assertions),
    pagePath: info.pagePath,
    assertions,
    snapshotDir: ctx.snapshots.rel(dir),
  };
}

// ---------------------------------------------------------------------------
// 快照 / 日志 / 报告
// ---------------------------------------------------------------------------

function createSnapshots(cwd: string, dirArg: string | null, bundle: string): Snapshots {
  const root = resolve(cwd, dirArg ?? join('out', 'ui-check', sanitizeName(bundle)));
  const pathOf = (rel: string): string => join(root, rel);
  return {
    root,
    pathOf,
    rel: (rel: string): string => relPath(cwd, pathOf(rel)),
    write: (rel: string, data: string | Uint8Array): string | null => {
      const absolute = pathOf(rel);
      try {
        mkdirSync(dirname(absolute), { recursive: true });
        writeFileSync(absolute, data);
        return relPath(cwd, absolute);
      } catch (error) {
        console.error('ui-check: 无法写快照 ' + absolute + '：' + errorText(error));
        return null;
      }
    },
  };
}

function truncateForLog(text: string, maxLines = 200): { text: string; truncated: boolean; totalLines: number } {
  const lines = text.replace(/\s+$/, '').split('\n');
  if (lines.length <= maxLines) return { text: lines.join('\n'), truncated: false, totalLines: lines.length };
  return { text: lines.slice(-maxLines).join('\n'), truncated: true, totalLines: lines.length };
}

function writeCommandLog(ctx: HdcCtx, logAbs: string, target: string, hdc: string): string | null {
  const lines: string[] = [
    '# apk2hap ui-check 日志',
    '# target: ' + target,
    '# hdc: ' + hdc,
    '# 命令数: ' + String(ctx.commands.length),
    '',
  ];
  for (const command of ctx.commands) {
    lines.push('## ' + command.command);
    lines.push('# 退出码: ' + (command.exitCode === null ? '-' : String(command.exitCode)) +
      '  耗时: ' + String(command.durationMs) + 'ms  超时: ' + (command.timedOut ? 'yes' : 'no'));
    if (command.spawnError !== null) lines.push('# 启动错误: ' + command.spawnError);
    const stdout = truncateForLog(command.stdout);
    if (stdout.truncated) lines.push('# stdout 截断：共 ' + String(stdout.totalLines) + ' 行，保留最后 200 行');
    lines.push('--- stdout');
    lines.push(stdout.text);
    if (command.stderr !== '') {
      const stderr = truncateForLog(command.stderr);
      if (stderr.truncated) lines.push('# stderr 截断：共 ' + String(stderr.totalLines) + ' 行，保留最后 200 行');
      lines.push('--- stderr');
      lines.push(stderr.text);
    }
    lines.push('');
  }
  try {
    mkdirSync(dirname(logAbs), { recursive: true });
    writeFileSync(logAbs, lines.join('\n') + '\n', 'utf8');
    return relPath(ctx.cwd, logAbs);
  } catch (error) {
    console.error('ui-check: 无法写日志 ' + logAbs + '：' + errorText(error));
    return null;
  }
}

function assertionLine(assertion: Assertion): string {
  const snapshot = assertion.snapshot === null ? '' : '  快照=' + assertion.snapshot;
  return '  ' + assertion.status + '  ' + assertion.name + '  ' + assertion.detail + snapshot;
}

function humanLines(report: UiCheckReport): string[] {
  const lines: string[] = [];
  lines.push('ui-check  target=' + report.target + '  bundle=' + report.bundle + '  hdc=' + report.hdc);
  if (report.cold !== null) {
    lines.push('cold      ' + (report.cold.ok ? 'started  ' : 'FAILED  ') + 'instance=' + report.cold.instance +
      ' port=' + String(report.cold.port) + '  ' + report.cold.message);
  }
  if (report.install !== null) {
    lines.push('install   ' + (report.install.ok ? 'installed' : 'FAILED') + '  ' + report.install.message);
  }
  if (report.health !== null) {
    lines.push('health    ' + (report.health.ok ? 'PASS  ' : 'FAIL  ') + String(report.health.nodes) + ' 节点  litPct=' +
      fmt1(report.health.litPct) + '  mean=' + fmt1(report.health.mean));
    for (const assertion of report.health.assertions) {
      if (assertion.status === 'FAIL') lines.push(assertionLine(assertion));
    }
  }
  for (const route of report.routes) {
    lines.push('route[' + String(route.index) + ']  ' + (route.route === null ? '(首屏)' : route.route) +
      '  expect=' + (route.expectKey === null ? '-' : route.expectKey) + '  ' + route.status +
      '  pagePath=' + String(route.pagePath));
    if (route.status === 'FAIL') {
      for (const assertion of route.assertions) if (assertion.status === 'FAIL') lines.push(assertionLine(assertion));
    }
  }
  lines.push('结果: ' + (report.ok ? 'PASS' : 'FAIL') + '（exit ' + String(report.exitCode) + '）  快照: ' +
    report.snapshotsDir + (report.logPath === null ? '' : '  日志: ' + report.logPath));
  return lines;
}

function emitReport(
  cwd: string,
  raw: RawCli,
  report: UiCheckReport,
): void {
  const reportArg = optional(raw, 'report');
  if (reportArg !== null) {
    const reportAbs = resolve(cwd, reportArg);
    try {
      mkdirSync(dirname(reportAbs), { recursive: true });
      writeFileSync(reportAbs, JSON.stringify(report, null, 2) + '\n', 'utf8');
    } catch (error) {
      failUsage('无法写入 --report ' + reportArg + '：' + errorText(error));
    }
  }
  if (raw.json === true) console.log(JSON.stringify(report, null, 2));
  else console.log(humanLines(report).join('\n'));
  // 用 exitCode 而非 process.exit：大 JSON 走管道时避免截断
  process.exitCode = report.exitCode;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const raw = parseCliArgs(process.argv.slice(2));
  if (raw.help === true) {
    console.log(USAGE);
    process.exit(EXIT_OK);
  }
  const cwd = process.cwd();
  const target = optional(raw, 'target');
  if (target === null) failUsage('缺少 --target（设备地址，如 127.0.0.1:5555）');
  const bundle = optional(raw, 'bundle');
  if (bundle === null) failUsage('缺少 --bundle（被核查的 bundleName）');
  const ability = optional(raw, 'ability') ?? 'EntryAbility';

  const installRequested = raw.install === true;
  const hapArg = optional(raw, 'hap');
  if (installRequested && hapArg === null) failUsage('--install 需要 --hap <path>');
  if (hapArg !== null && !installRequested) failUsage('--hap 需要同时给 --install（避免误以为已安装）');
  const hapAbs = hapArg === null ? null : resolve(cwd, hapArg);
  if (hapAbs !== null && !isFile(hapAbs)) failUsage('--hap 文件不存在：' + hapArg);

  const timeoutMs = parseTimeout(raw);
  const extraForbid = parseHilogFilter(raw);
  const hdc = resolveHdcPath(raw, cwd);

  const routesArg = optional(raw, 'routes');
  const expectArg = optional(raw, 'expect');
  const routes = loadRoutes(cwd, routesArg);
  const expectMap = loadExpect(cwd, expectArg);
  const defaultSpec = routes.length === 0 ? (resolveDefaultExpect(expectMap) ?? defaultExpect()) : null;

  const coldRequested = raw.cold === true;
  const instanceArg = optional(raw, 'emulator-instance');
  if (coldRequested && instanceArg === null) failUsage('--cold 需要 --emulator-instance <name>');
  if (!coldRequested && instanceArg !== null) failUsage('--emulator-instance 只在 --cold 下有意义');
  if (coldRequested && instanceArg !== null && !INSTANCE_NAME_RE.test(instanceArg)) {
    failUsage('实例名只允许字母/数字/下划线/空格/加号：' + instanceArg);
  }
  let coldPort = 0;
  if (coldRequested) {
    const matched = /:(\d+)$/.exec(target);
    coldPort = matched === null ? NaN : Number(matched[1]);
    if (!Number.isInteger(coldPort) || coldPort < HDC_PORT_MIN || coldPort > HDC_PORT_MAX) {
      failUsage('--cold 的 target 端口必须是 ' + String(HDC_PORT_MIN) + '-' + String(HDC_PORT_MAX) + '（hdcPort 约束）：' + target);
    }
  }

  const snapshotsArg = optional(raw, 'snapshots');
  if (snapshotsArg !== null && isDirectory(resolve(cwd, snapshotsArg))) {
    // 目录已存在是正常的；这里只挡「把文件当目录」的情况
  }
  const snapshots = createSnapshots(cwd, snapshotsArg, bundle);
  const ctx: HdcCtx = { cwd, target, hdc, timeoutMs, commands: [], snapshots };

  let exitCode = EXIT_OK;
  let cold: ColdResult | null = null;
  let install: { requested: boolean; ok: boolean; message: string } | null = null;
  let health: UiCheckReport['health'] = null;
  const routeRuns: RouteRun[] = [];

  const base = (): UiCheckReport => ({
    ok: exitCode === EXIT_OK,
    exitCode,
    target,
    hdc,
    bundle,
    ability,
    routesFile: routesArg,
    expectFile: expectArg,
    cold,
    install,
    health,
    routes: routeRuns,
    snapshotsDir: snapshots.rel(''),
    logPath: null,
    commands: ctx.commands.map((command) => ({
      command: command.command,
      exitCode: command.exitCode,
      durationMs: command.durationMs,
      timedOut: command.timedOut,
    })),
  });

  const finish = (): void => {
    // 尽力清理设备临时文件（失败不影响结论）；先清理再写日志，日志与报告的命令表才一致
    runHdc(ctx, ['shell', 'rm -f ' + REMOTE_DIR + '/apk2hap-ui-check-' + process.pid + '-*'], 5000);
    const logArg = optional(raw, 'log');
    const logAbs = resolve(cwd, logArg ?? join('out', 'logs', 'ui-check.log'));
    const logPath = writeCommandLog(ctx, logAbs, target, hdc);
    const report = base();
    report.logPath = logPath;
    report.ok = exitCode === EXIT_OK;
    emitReport(cwd, raw, report);
  };

  if (coldRequested) {
    cold = await coldStart(ctx, instanceArg as string, coldPort);
    if (!cold.ok) {
      // 冷启动失败自己带退出码：实例不存在是前置缺失（2），其余是环境不可用（3）。
      exitCode = cold.exitCode;
      finish();
      return;
    }
  }

  const connect = runHdc(ctx, ['tconn', target]);
  if (connect.spawnError !== null && connect.spawnError.indexOf('找不到 hdc') === 0) failUsage(connect.spawnError);

  if (installRequested && hapAbs !== null) {
    const installed = installHap(ctx, hapAbs);
    install = { requested: true, ok: installed.ok, message: installed.message };
    if (!installed.ok) {
      exitCode = EXIT_FAIL;
      finish();
      return;
    }
  }

  health = checkHealth(ctx);
  if (!health.ok) {
    exitCode = EXIT_ENV_UNUSABLE;
    finish();
    return;
  }

  const specs: RouteSpec[] = routes.length > 0
    ? routes
    : [{ route: null, enter: null, expectKey: null }];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    let expect: ExpectSpec | null;
    if (spec.expectKey === null) {
      expect = expectMap.default ?? (defaultSpec === null ? defaultExpect() : defaultSpec);
    } else {
      expect = expectMap[spec.expectKey] === undefined ? null : expectMap[spec.expectKey];
    }
    const run = runRoute(ctx, i, spec, expect, bundle, ability, extraForbid);
    routeRuns.push(run);
    if (run.status === 'FAIL') exitCode = EXIT_FAIL;
  }

  finish();
}

const invokedDirectly = isMain(import.meta.url);

if (invokedDirectly) {
  // main 现在要 await 冷启动轮询（fail-fast 依赖事件循环派发 exit 事件），异常统一按执行错误 1 收起。
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = EXIT_FAIL;
  });
}

export { main };
