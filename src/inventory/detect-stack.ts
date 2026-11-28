#!/usr/bin/env node
/**
 * detect-stack —— L1 判定器骨架：输入形态（stack-input/5）+ 路线裁决（stack-verdict/3）。
 *
 * 契约（唯一真源，本文件不发明字段）：
 *   docs/contracts/stack-input.md      kind 三值 / 按栈解析 scope / deny 集合 / E_* 拒绝
 *   docs/contracts/stack-verdict.md    verdict 结构 / 规则 C / cannot-recover / 6 收窄
 *   docs/contracts/gate-exit-codes.md  0/5/6/2/1 判定顺序（优先级 2 > 1 > 5 > 0 > 6）
 *   docs/contracts/migration-route.md  8 条路线注册表（handoff.exitCode / selectable）
 *   docs/contracts/handoff-pack.md     exit 5 的交接包
 *   docs/migration-routes.md §5        逐路线检测判据
 *
 * 用法：
 *   node cli/detect-stack.ts --root <dir> [--json] [--out <path>] [--include-vendor]
 *   node cli/detect-stack.ts --apk <file.zip> [--json] [--out <path>]
 *   node cli/detect-stack.ts --help
 *
 * 判定规则（全部机械可判；分值与阈值对齐 out/verify/report.md §3）：
 *   R0 指纹优先（apk）：libflutter.so / assets/index.android.bundle+libhermes /
 *      assets/www 直接定栈，不再评源码路线（stack-input §2.5.2）。
 *   R1 作用域只认 settings.gradle(.kts) 的 include；不自动发现模块；
 *      deny .refs/node_modules/build/.gradle/vendor/third_party/Pods + 任意以 "." 开头的段。
 *   R2 source-translate 分 = android 壳(2；自有 commonMain 时 1) + 平台 import ≥1000→2 / ≥100→1。
 *   R3 kmp-logic-reuse 分 = 3（插件 + commonMain + include 可达）；平台 import ≥2000 时否决为 0。
 *   R4 kmp-cmp-reuse 分 = 4（KMP 三条 + org.jetbrains.compose）；该路线 selectable=false。
 *   R5 recompile-flutter / recompile-rn / electron-desktop = 3；arkweb-host 按 web 类信号加权：
 *      web 栈成立 +2、index.html 与 vite/webpack/rollup 双证据 +1（典型 web 工程 = 3 ⇒ medium）、
 *      tauri +2、capacitor/cordova 或 assets/www +2，同一来源只加一次。
 *      （Lead 裁决 2026-11-21：提高权重让 arkweb-host 可达；「low ⇒ route=null」不改。）
 *   R6 cannot-recover：kind≠unknown 且无任何路线可匹配（或 APK 五栈指纹全未命中）。
 *   R7 置信度：high = 首选 ≥4 且分差 ≥3；medium = 首选 ≥3 且分差 ≥2；其余 low（单命中分差 = ∞）。
 *   R8 低置信度或 ambiguous.candidates 非空 ⇒ route=null + requiresHuman=true（规则 C，
 *      逐层生效；projectRoute.route=null ⇒ 所有 moduleRoutes[].route=null）。
 *   R9 source-translate 与 arkweb-host 并列时按「自有 kt/java <30 且存在 web 资产 →
 *      arkweb-host，否则 source-translate」决胜，写进 tiebreak（report.md §3 第 5 条）。
 *
 * 退出码（gate-exit-codes §2.3/§2.4，先命中先返回）：
 *   2 输入拒绝（E_*）/ kind=unknown / 作用域无法解析 / projectRoute.route=null
 *   1 判定完成但产物写入失败
 *   5 任一路线 external（写 handoff.json，stdout 打印 limits 原文）
 *   0 无 external 且至少一条 internal 可执行（source-translate；blockers 非空必须打印）
 *   6 无 external 且无任何可执行部分（blockers 覆盖全部模块，不产交接包）
 *
 * 说明（schema 3 口径以 Lead 裁决 2026-11-21 为准；与文档的差异都集中在此，不静默发明）：
 *   - 顶层 scope / stacks 必填（stack-verdict/3）；input 内嵌完整 stack-input/5 产物，与 inputRef 同时给
 *     （契约允许二选一，同时给便于一次消费）。
 *   - handoff-pack/2：limits 必填非空；verdict.handoffPack 额外附带 limits 原文数组，
 *     用于满足「JSON 调用方必须有 limits 原文」（handoff-pack §2.4.6）。
 *   - 栈集合 = android / flutter / rn / electron / webview / web（schema 3 新增 web；tauri 归 web）。
 *   - --include-vendor 只放宽 vendor/third_party/Pods；.refs 与隐藏目录永久 deny（stack-input §3.5）。
 *   - 本文件不读 APK 条目内容，只解 central directory 条目名（stack-input §3.6）。
 *   - 注册表版本：migration-route/3（正式，严格 passCriteria）为准；/2 与 /1 兼容加载但 stderr 打弃用提示；
 *     其它版本 E_ROUTES_REGISTRY/exit 1。preconditions[].passCriteria 必填且不得与 check 全文相同（/1 历史缺失时回退 check），
 *     handoff.preconditions 直接用它（保留 id/check/blocking）。
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { findGitignoreRoot, GitignoreMatcher } from './gitignore.ts';
import { PolicyStats, shouldSkipDir, shouldSkipFile } from './scan-policy.ts';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codeRoot } from '../repo-root.ts';
import { EXIT_EXTERNAL, EXIT_OK, EXIT_RUNTIME, EXIT_TERMINAL, EXIT_UNJUDGEABLE } from '../exit-codes.ts';

// ---------------------------------------------------------------------------
// §1 schema / 路线注册表（退出码见 src/exit-codes.ts）
// ---------------------------------------------------------------------------
const SCHEMA_INPUT = 'stack-input/5';
const SCHEMA_VERDICT = 'stack-verdict/3';
const SCHEMA_HANDOFF = 'handoff-pack/2';

/** 路线 id 由注册表决定（v1 固定 8 个，见 rules/migration-routes.json）。 */
export type RouteId = string;

type HandoffKind = 'internal' | 'external' | 'none';

interface RouteMeta {
  id: RouteId;
  title: string;
  handoff: HandoffKind;
  exitCode: 0 | 5 | 6;
  selectable: boolean;
}

/** 注册表（migration-route/2；/1 仅兼容加载）投影后的运行时视图；由 ensureRegistry() 填充。 */
let ROUTES: Record<string, RouteMeta> = {};
let ROUTE_ORDER: string[] = [];
let ROUTE_REASON: Record<string, string> = {};
let HANDOFF_META: Record<string, Omit<HandoffPack, 'schemaVersion' | 'route' | 'input' | 'verdict' | 'blocked'>> = {};
let registryPath = '';
/** 注册表加载产生的弃用提示（main 打到 stderr，不污染 JSON stdout）。 */
let registryWarnings: string[] = [];

/** 判定器会产出/引用的 id（缺一会让行为不可预期，故注册表必须齐全）。 */
const REQUIRED_ROUTE_IDS: string[] = [
  'source-translate',
  'kmp-logic-reuse',
  'kmp-cmp-reuse',
  'recompile-flutter',
  'recompile-rn',
  'electron-desktop',
  'arkweb-host',
  'cannot-recover',
];

/** 默认注册表位置：<codeRoot>/rules/migration-routes.json（与规则数据同源，不手写镜像）。 */
const DEFAULT_REGISTRY_PATH = join(codeRoot(), 'rules', 'migration-routes.json');

interface RegistryRoute {
  id?: unknown;
  title?: unknown;
  selectable?: unknown;
  evidenceLevel?: unknown;
  lastVerified?: unknown;
  limits?: unknown;
  preconditions?: unknown;
  evidence?: unknown;
  unverified?: unknown;
  detect?: { source?: Array<{ check?: string; evidenceRefs?: string[] }>; apk?: unknown };
  handoff?: {
    kind?: unknown;
    exitCode?: unknown;
    packSchema?: unknown;
    steps?: Array<{ order?: unknown; title?: unknown; successCriteria?: unknown; failureAction?: unknown }>;
  };
}

/**
 * Cordova：只认工程根 config.xml 且含 <widget>（Lead 裁决 2026-11-21：root-only）。
 * 一级子目录 / platforms/ohos 内的 config.xml 一律不识别：误判成 cordova 会把用户送去
 * CPF-Cordova（错误生态），而判不了只是 exit 2 让人介入——外部路线误判代价高于未知。
 */
function hasWidgetConfig(rootAbs: string): { hit: boolean; path: string | null } {
  const rel = 'config.xml';
  const text = readText(join(rootAbs, rel));
  if (text !== null && /<widget\b/.test(text)) return { hit: true, path: rel };
  return { hit: false, path: null };
}

function reasonFromRegistry(entry: RegistryRoute): string {
  const checks = (entry.detect?.source ?? [])
    .map((s) => s.check)
    .filter((c): c is string => typeof c === 'string' && c.length > 0);
  return checks.length > 0 ? checks.join('；') : String(entry.title ?? '');
}

function loadRegistryFrom(path: string): { error: string | null } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return {
      error:
        '找不到迁移路线注册表：' + path + '（默认位置 <repo>/rules/migration-routes.json；可用 --routes <path> 或 ARKTS_MIGRATION_ROUTES 指定）',
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: '注册表不是合法 JSON：' + path };
  }
  const schemaVersion = (parsed as { schemaVersion?: unknown }).schemaVersion;
  const warnings: string[] = [];
  // 版本门（契约 migration-route/3，2026-11-21 Lead 裁决）：
  //   /3 正式版本，严格校验 preconditions[].passCriteria（必填、不得与 check 全文相同）；
  //   /2 兼容加载 + 弃用提示（passCriteria 仍按严格口径校验）；
  //   /1 兼容加载 + 弃用提示（历史 schema 允许 passCriteria 缺失，缺失时回退 check）；
  //   其它版本 ⇒ E_ROUTES_REGISTRY / exit 1。
  const strictPassCriteria = schemaVersion === 'migration-route/3' || schemaVersion === 'migration-route/2';
  if (schemaVersion === 'migration-route/3') {
    // 正式版本：严格口径
  } else if (schemaVersion === 'migration-route/2') {
    warnings.push(
      '注册表 schemaVersion=migration-route/2 已弃用：请升级到 migration-route/3（preconditions[].passCriteria 必填、不得与 check 全文相同）；本次按兼容口径加载。',
    );
  } else if (schemaVersion === 'migration-route/1') {
    warnings.push(
      '注册表 schemaVersion=migration-route/1 已弃用：请升级到 migration-route/3（preconditions[].passCriteria 必填、不得与 check 全文相同）；本次按兼容口径加载，缺失 passCriteria 时回退 check。',
    );
  } else {
    return {
      error:
        '注册表 schemaVersion=' + String(schemaVersion) + ' 不受支持（应为 migration-route/3；/2 与 /1 仅允许带弃用提示加载）：' + path,
    };
  }
  const rawRoutes = (parsed as { routes?: unknown }).routes;
  if (!Array.isArray(rawRoutes)) return { error: '注册表缺少 routes[]：' + path };

  const routes: Record<string, RouteMeta> = {};
  const order: string[] = [];
  const reasons: Record<string, string> = {};
  const handoffMeta: Record<string, Omit<HandoffPack, 'schemaVersion' | 'route' | 'input' | 'verdict' | 'blocked'>> = {};

  for (const raw of rawRoutes as RegistryRoute[]) {
    const id = raw.id;
    const title = raw.title;
    if (typeof id !== 'string' || id === '') return { error: '注册表条目缺 id：' + path };
    if (typeof title !== 'string' || title === '') return { error: '注册表条目 ' + id + ' 缺 title' };
    const h = raw.handoff;
    if (h === undefined || (h.kind !== 'internal' && h.kind !== 'external' && h.kind !== 'none')) {
      return { error: '注册表条目 ' + id + ' 的 handoff.kind 必须是 internal/external/none' };
    }
    const kind = h.kind;
    if (typeof h.exitCode !== 'number') return { error: '注册表条目 ' + id + ' 缺 handoff.exitCode' };
    const expectedExit = kind === 'internal' ? 0 : kind === 'external' ? 5 : 6;
    if (h.exitCode !== expectedExit) {
      return { error: '注册表条目 ' + id + ' 的 handoff.exitCode=' + h.exitCode + ' 与 kind=' + kind + ' 的契约绑定（' + expectedExit + '）不符' };
    }
    if (typeof raw.selectable !== 'boolean') return { error: '注册表条目 ' + id + ' 缺 boolean selectable' };
    if (routes[id] !== undefined) return { error: '注册表条目重复 id：' + id };
    routes[id] = { id, title, handoff: kind, exitCode: expectedExit as 0 | 5 | 6, selectable: raw.selectable };
    order.push(id);
    reasons[id] = reasonFromRegistry(raw);

    const limits = (Array.isArray(raw.limits) ? raw.limits : [])
      .filter((l): l is { id?: unknown; text?: unknown } => l !== null && typeof l === 'object')
      .map((l) => ({ id: String(l.id ?? ''), text: String(l.text ?? '') }));
    if (limits.some((l) => /[\n\t]/.test(l.text))) return { error: '注册表条目 ' + id + ' 的 limits.text 含换行或制表符' };
    // preconditions：id/check 保留；passCriteria 在 /2 必填且不得与 check 全文相同（T2/T3）
    const rawPreconditions = (Array.isArray(raw.preconditions) ? raw.preconditions : []).filter(
      (p): p is { id?: unknown; check?: unknown; passCriteria?: unknown; blocking?: unknown } => p !== null && typeof p === 'object',
    );
    const preconditions: Array<{ id: string; check: string; passCriteria: string; blocking?: boolean }> = [];
    for (const p of rawPreconditions) {
      const pid = String(p.id ?? '');
      const pcheck = String(p.check ?? '');
      const rawPass = p.passCriteria;
      if (strictPassCriteria) {
        if (typeof rawPass !== 'string' || rawPass.trim() === '') {
          return { error: '注册表条目 ' + id + ' 的 precondition ' + pid + ' 缺非空 passCriteria（migration-route/2 必填）' };
        }
        if (rawPass === pcheck) {
          return { error: '注册表条目 ' + id + ' 的 precondition ' + pid + ' 的 passCriteria 不得与 check 全文相同（需给可判定的通过条件）' };
        }
      } else if (rawPass !== undefined) {
        if (typeof rawPass !== 'string' || rawPass.trim() === '') {
          return { error: '注册表条目 ' + id + ' 的 precondition ' + pid + ' 的 passCriteria 为空' };
        }
        if (rawPass === pcheck) {
          return { error: '注册表条目 ' + id + ' 的 precondition ' + pid + ' 的 passCriteria 不得与 check 全文相同' };
        }
      }
      const passCriteria = typeof rawPass === 'string' && rawPass.trim() !== '' ? rawPass : pcheck;
      preconditions.push({
        id: pid,
        check: pcheck,
        passCriteria,
        ...(typeof p.blocking === 'boolean' ? { blocking: p.blocking } : {}),
      });
    }
    const steps = (h.steps ?? [])
      .filter((s) => s !== null && typeof s === 'object')
      .map((s) => ({
        order: Number(s.order ?? 0),
        title: String(s.title ?? ''),
        successCriteria: String(s.successCriteria ?? ''),
        ...(typeof s.failureAction === 'string' ? { failureAction: s.failureAction } : {}),
      }));
    const level = typeof raw.evidenceLevel === 'string' ? raw.evidenceLevel : 'self';
    const lastVerified = typeof raw.lastVerified === 'string' ? raw.lastVerified : '1970-01-01';
    const evidence = (Array.isArray(raw.evidence) ? raw.evidence : []).filter((e): e is string => typeof e === 'string');
    const docs: HandoffPack['docs'] = evidence.map((ref) =>
      /^https?:\/\//i.test(ref)
        ? { title: '证据：' + ref, url: ref, evidenceLevel: level, lastVerified }
        : { title: '证据：' + ref, ref, evidenceLevel: level, lastVerified },
    );
    if (level === 'self' && !docs.some((d) => d.ref !== undefined)) {
      const ref =
        (raw.detect?.source ?? []).flatMap((s) => s.evidenceRefs ?? [])[0] ?? 'rules/migration-routes.json';
      docs.push({ title: '证据：' + ref, ref, evidenceLevel: 'self', lastVerified });
    }
    const unverified = (Array.isArray(raw.unverified) ? raw.unverified : []).filter((u): u is string => typeof u === 'string');
    const notCovered =
      unverified.length > 0
        ? unverified.map((t, i) => ({ id: 'unverified-' + (i + 1), text: t }))
        : [{ id: 'unverified', text: '注册表未列出未验证项（registry unverified 为空）' }];
    if (kind === 'external') {
      if (limits.length === 0) return { error: '注册表条目 ' + id + ' 是 external，但 limits 为空（handoff-pack/2 limits 必填非空）' };
      if (steps.length === 0) return { error: '注册表条目 ' + id + ' 是 external，但 handoff.steps 为空' };
      if (preconditions.length === 0) return { error: '注册表条目 ' + id + ' 是 external，但 preconditions 为空' };
    }
    handoffMeta[id] = { preconditions, steps, limits, docs, notCovered };
  }

  const missing = REQUIRED_ROUTE_IDS.filter((id) => routes[id] === undefined);
  if (missing.length > 0) return { error: '注册表缺判定器必需路线 id：' + missing.join(', ') };

  ROUTES = routes;
  ROUTE_ORDER = order;
  ROUTE_REASON = reasons;
  HANDOFF_META = handoffMeta;
  registryPath = path;
  registryWarnings = warnings;
  return { error: null };
}

/**
 * 载入注册表（同一路径只读一次）。路径优先级：--routes > ARKTS_MIGRATION_ROUTES > 默认 <repo>/rules。
 * 失败时返回明确错误（调用方以 exit 1 结束），不静默回退到内置常量。
 */
/** 栈命中但注册表缺对应路线 ⇒ 明确失败（exit 1），不静默降级成 cannot-recover/6。 */
function ensureStackRoutesRegistered(stacks: string[]): { error: string | null } {
  const pairs: Array<[string, string]> = [
    ['cordova', 'recompile-cordova'],
    ['ionic', 'recompile-ionic'],
  ];
  for (const [stack, route] of pairs) {
    if (stacks.includes(stack) && ROUTES[route] === undefined) {
      return {
        error:
          '检测到 ' + stack + ' 栈，但注册表缺路线 ' + route + '；拒绝在缺路线时静默降级（请在 rules/migration-routes.json 补该条目）',
      };
    }
  }
  return { error: null };
}

function ensureRegistry(explicitPath?: string): { error: string | null } {
  const envPath = process.env.ARKTS_MIGRATION_ROUTES;
  const target =
    explicitPath !== undefined && explicitPath !== ''
      ? resolve(explicitPath)
      : envPath !== undefined && envPath !== ''
        ? resolve(envPath)
        : DEFAULT_REGISTRY_PATH;
  if (registryPath === target && Object.keys(ROUTES).length > 0) return { error: null };
  ROUTES = {};
  ROUTE_ORDER = [];
  ROUTE_REASON = {};
  HANDOFF_META = {};
  registryPath = '';
  registryWarnings = [];
  return loadRegistryFrom(target);
}
const STACK_ORDER = ['android', 'flutter', 'rn', 'electron', 'webview', 'web', 'cordova', 'ionic'] as const;

/** web 栈的构建器判据（stack-input schema 3；rollup 一并计入，避免只认 vite/webpack）。 */
const WEB_BUILDER_FILES = [
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'webpack.config.js',
  'webpack.config.ts',
  'webpack.config.mjs',
  'rollup.config.js',
  'rollup.config.ts',
  'rollup.config.mjs',
];
type StackId = (typeof STACK_ORDER)[number];

// ---------------------------------------------------------------------------
// §2 deny 集合（stack-input §2.2.3；§3.4 只允许新增）
// ---------------------------------------------------------------------------
const DENY_SEGMENTS = new Set(['.refs', 'node_modules', 'build', '.gradle', 'vendor', 'third_party', 'Pods']);
const VENDOR_SEGMENTS = new Set(['vendor', 'third_party', 'Pods']);

function denyReason(segment: string, includeVendor: boolean): string | null {
  if (segment === '.refs') return 'deny-segment:.refs';
  if (VENDOR_SEGMENTS.has(segment)) return includeVendor ? null : 'deny-segment:' + segment;
  if (DENY_SEGMENTS.has(segment)) return 'deny-segment:' + segment;
  if (segment.startsWith('.')) return 'deny-segment:hidden';
  return null;
}

// ---------------------------------------------------------------------------
// §3 类型
// ---------------------------------------------------------------------------
export interface DetectOptions {
  root?: string;
  apk?: string;
  includeVendor?: boolean;
  /** 诊断用：关闭 .gitignore 排除（默认开启，契约 stack-input 2.6）。 */
  ignoreGitignore?: boolean;
  /** 诊断用：显式指定祖先 .gitignore 的仓库根（默认向上找 .git）。 */
  gitignoreRoot?: string;
  /** 迁移路线注册表路径（默认 <repo>/rules/migration-routes.json；也可用 ARKTS_MIGRATION_ROUTES）。 */
  routes?: string;
}

export interface CliArgs extends DetectOptions {
  json: boolean;
  out: string | null;
  help: boolean;
}

export interface ModuleEntry {
  name: string;
  path: string;
  exists: boolean;
}

export interface ExcludedEntry {
  path: string;
  reason: string;
}

export interface Scope {
  resolvedBy: string;
  modules: ModuleEntry[];
  extraRoots: string[];
  excluded: ExcludedEntry[];
}

export interface StackInput {
  schemaVersion: string;
  kind: 'source-tree' | 'apk' | 'unknown';
  root: string;
  stacks: string[];
  sources: Array<{ type: string; path: string; sha256?: string }>;
  scope: Scope;
  apk: {
    path: string;
    entryCount: number;
    fingerprints: string[];
    hasManifest: boolean;
    contentHash: string;
  } | null;
  options: { includeVendor: boolean; ignoreGitignore: boolean };
  contentHash: string;
}

interface Candidate {
  route: RouteId;
  reason: string;
}

interface RouteDecision {
  route: RouteId | null;
  confidence: 'high' | 'medium' | 'low';
  ambiguous: { candidates: Candidate[] };
  requiresHuman: boolean;
}

interface Tiebreak {
  ruleId: string;
  applied: boolean;
  chosen: RouteId | null;
}

interface ModuleRoute {
  module: string;
  route: RouteId | null;
  confidence: 'high' | 'medium' | 'low';
  ambiguous: { candidates: Candidate[] };
  requiresHuman: boolean;
  inheritedFromProject: boolean;
  evidenceRefs: string[];
}

interface Blocker {
  module: string;
  route: 'cannot-recover';
  reason: string;
}

interface Residual {
  modules: string[];
  members: Array<{
    module: string;
    slotId?: string | null;
    file?: string | null;
    line?: number | null;
    policyId?: string | null;
    reason?: string;
  }>;
  reason: string;
}

export interface Verdict {
  schemaVersion: string;
  kind: 'source-tree' | 'apk' | 'unknown';
  input: StackInput;
  inputRef: { path: string; contentHash: string };
  stacks: string[];
  scope: Scope;
  projectRoute: RouteDecision;
  moduleRoutes: ModuleRoute[];
  residual: Residual;
  blockers: Blocker[];
  handoffPack: { path: string; schemaVersion: string; limits?: string[] } | null;
  tiebreak: Tiebreak | null;
  scores?: Record<string, number>;
  evidence: Array<{ type: string; value: unknown; ref: string }>;
  notes: string;
}

export interface DetectResult {
  exitCode: number;
  /** 输入拒绝（E_*）：exit 2，不产 verdict。 */
  rejection: { code: string; message: string } | null;
  /** 环境/资源失败（例如注册表不可用）：exit 1，与输入无关。 */
  failure: { code: string; message: string } | null;
  verdict: Verdict | null;
  stackInput: StackInput | null;
  handoff: HandoffPack | null;
  human: string;
}

// ---------------------------------------------------------------------------
// §4 handoff-pack/2（exit 5 用；字段见 docs/contracts/handoff-pack.md §2.2）
// ---------------------------------------------------------------------------
interface HandoffPack {
  schemaVersion: string;
  route: { id: RouteId; title: string };
  input: { kind: string; root: string; contentHash: string };
  verdict: { projectRoute: RouteDecision; moduleRoutes: ModuleRoute[]; residual: Residual };
  preconditions: Array<{ id: string; check: string; passCriteria: string; blocking?: boolean }>;
  steps: Array<{ order: number; title: string; successCriteria: string; failureAction?: string }>;
  limits: Array<{ id: string; text: string }>;
  docs: Array<{ title: string; url?: string; evidenceLevel: string; lastVerified: string; ref?: string }>;
  notCovered: Array<{ id: string; text: string }>;
  blocked: Array<{ module: string; reason: string }>;
}

// ---------------------------------------------------------------------------
// §5 通用工具
// ---------------------------------------------------------------------------
function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

function toPosix(p: string): string {
  return p.split('\\').join('/');
}

function relPosix(rootAbs: string, abs: string): string {
  const rel = toPosix(relative(rootAbs, abs));
  return rel === '' ? '.' : rel;
}

function readText(abs: string): string | null {
  try {
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function isDir(abs: string): boolean {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

function isFile(abs: string): boolean {
  try {
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

function existingDir(rootAbs: string, rel: string): boolean {
  if (!rel || rel.split('/').some((s) => s === '..')) return false;
  return isDir(join(rootAbs, rel));
}

function readJsonDeps(pkgText: string): Record<string, string> {
  const parsed = JSON.parse(pkgText) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
}

// ---------------------------------------------------------------------------
// §6 APK：只解 central directory 条目名（不读内容，stack-input §3.6）
// ---------------------------------------------------------------------------
function readZipEntryNames(file: string): string[] | null {
  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch {
    return null;
  }
  if (buf.length < 22) return null;
  const EOCD = 0x06054b50;
  let eocd = -1;
  const min = Math.max(0, buf.length - 0xffff - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOffset === 0xffffffff) return null; // ZIP64 未实现（契约 §5.8 未定义）
  const names: string[] = [];
  let p = cdOffset;
  const end = Math.min(buf.length, cdOffset + cdSize);
  for (let i = 0; i < total; i++) {
    if (p + 46 > end || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

interface ApkScan {
  entryCount: number;
  fingerprints: string[];
  hasManifest: boolean;
  stacks: StackId[];
  scores: Partial<Record<RouteId, number>>;
}

function scanApk(file: string): ApkScan | null {
  const names = readZipEntryNames(file);
  if (names === null) return null;
  const isName = (re: RegExp): string | null => {
    const hit = names.find((n) => re.test(n));
    return hit ?? null;
  };
  const flutterHit = isName(/(^|\/)libflutter\.so$/);
  const bundleHit = isName(/(^|\/)assets\/index\.android\.bundle$/);
  const hermesHit = isName(/(^|\/)(libhermes[^/]*|libreactnativejni)\.so$/);
  const wwwHit = isName(/(^|\/)assets\/www\//);
  const manifestHit = isName(/(^|\/)AndroidManifest\.xml$/);
  // Cordova / Ionic 的 APK 指纹（2026-11-21）：assets/www/config.xml ↔ cordova；
  // assets/www/capacitor.config.* ↔ ionic（Capacitor 优先于 Cordova）。
  const cordovaConfigHit = isName(/(^|\/)assets\/www\/config\.xml$/);
  const ionicConfigHit = isName(/(^|\/)assets\/www\/capacitor\.config\.(json|js)$/) ?? isName(/(^|\/)capacitor\.config\.(json|js)$/);
  const stacks: StackId[] = [];
  const scores: Partial<Record<RouteId, number>> = {};
  const fingerprints: string[] = [];
  if (flutterHit) {
    stacks.push('flutter');
    fingerprints.push(flutterHit);
    scores['recompile-flutter'] = 4;
  }
  if (bundleHit && hermesHit) {
    stacks.push('rn');
    fingerprints.push(bundleHit, hermesHit);
    scores['recompile-rn'] = 4;
  }
  if (ionicConfigHit) {
    stacks.push('ionic');
    fingerprints.push(ionicConfigHit);
    scores['recompile-ionic'] = wwwHit ? 3 : 2;
  } else if (cordovaConfigHit) {
    stacks.push('cordova');
    fingerprints.push(cordovaConfigHit);
    scores['recompile-cordova'] = wwwHit ? 3 : 2;
  } else if (wwwHit) {
    stacks.push('webview');
    fingerprints.push(wwwHit);
    scores['arkweb-host'] = 2;
  }
  return {
    entryCount: names.length,
    fingerprints: [...new Set(fingerprints)].sort(),
    hasManifest: manifestHit !== null,
    stacks,
    scores,
  };
}

// ---------------------------------------------------------------------------
// §7 settings.gradle(.kts)：include 解析 + projectDir 覆盖
// ---------------------------------------------------------------------------
interface IncludeParse {
  includes: string[]; // 原始 gradle 路径，如 ":app"
  projectDirs: Map<string, string>; // ":baselineprofile" -> "baselineProfile"
  escaped: string[]; // 逃出输入根的 include
}

function parseSettings(text: string, rootAbs: string): IncludeParse {
  const includes: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*include\b(.*)$/.exec(line);
    if (!m) continue;
    for (const q of m[1].matchAll(/["'](:[^"']+)["']/g)) includes.push(q[1]);
  }
  const projectDirs = new Map<string, string>();
  for (const m of text.matchAll(/project\s*\(\s*["'](:[^"']+)["']\s*\)\s*\.projectDir\s*=\s*file\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    projectDirs.set(m[1], m[2]);
  }
  const escaped: string[] = [];
  for (const inc of includes) {
    const p = normalize(inc.replace(/^:/, '').replace(/:/g, '/'));
    const d = projectDirs.get(inc);
    const target = p === '' ? '.' : p;
    if (isAbsolute(target) || target.split('/').some((s) => s === '..')) escaped.push(inc);
    if (d !== undefined) {
      const dn = normalize(d);
      if (isAbsolute(dn) || dn.split('/').some((s) => s === '..')) escaped.push(inc);
    }
  }
  return { includes, projectDirs, escaped };
}

function includeToModule(inc: string, projectDirs: Map<string, string>): ModuleEntry {
  const name = inc.replace(/^:/, '');
  const override = projectDirs.get(inc);
  const path = override !== undefined ? toPosix(normalize(override)) : name.split(':').join('/');
  return { name, path, exists: false };
}

// ---------------------------------------------------------------------------
// §8 scope 解析（stack-input §2.2）
// ---------------------------------------------------------------------------
interface SourceEvidence {
  settingsText: string;
  settingsPath: string;
  rootBuildText: string;
  rootBuildPath: string;
  pubspecText: string;
  pkgText: string;
  deps: Record<string, string>;
  includeParse: IncludeParse;
  androidManifestRel: string | null;
  moduleDirsExist: Map<string, boolean>;
}

interface ScanStats {
  files: number;
  kotlinFiles: number;
  platformImports: number;
  buildText: string;
  buildPath: string;
  manifestPath: string | null;
  assetsWww: boolean;
  commonMain: boolean;
  nclassTokens: string[];
  androidPlugin: boolean;
  applicationPlugin: boolean;
  testOnlyPlugin: boolean;
  kmpPlugin: boolean;
}

function emptyStats(): ScanStats {
  return {
    files: 0,
    kotlinFiles: 0,
    platformImports: 0,
    buildText: '',
    buildPath: '',
    manifestPath: null,
    assetsWww: false,
    commonMain: false,
    nclassTokens: [],
    androidPlugin: false,
    applicationPlugin: false,
    testOnlyPlugin: false,
    kmpPlugin: false,
  };
}

function pushExcluded(list: ExcludedEntry[], path: string, reason: string): void {
  if (list.length >= 500) return;
  // 契约 2.6 第 2 条：同一路径只允许一条记录（deny/hidden 先判，因此 gitignore 不会覆盖已有原因）
  if (list.some((e) => e.path === path)) return;
  list.push({ path, reason });
}

interface WalkResult {
  stats: Map<string, ScanStats>;
  excluded: ExcludedEntry[];
  truncated: boolean;
  visitedFiles: number;
  /** 已加载的 .gitignore 规则条数（关闭时为 0） */
  gitignoreRules: number;
  /** 祖先 .gitignore 所在目录（绝对路径；排查“为什么被忽略”） */
  gitignoreRoots: string[];
  /** .gitignore 不可读/格式异常的降级提示（不改变退出码） */
  warnings: string[];
}

/** 构建带祖先 .gitignore 的匹配器（向上找 .git 仓库根；--gitignore-root 可覆盖）。 */
function buildGitignore(
  scanRootAbs: string,
  ignoreGitignore: boolean,
  explicitRoot?: string,
): { matcher: GitignoreMatcher | null; roots: string[]; warnings: string[] } {
  if (ignoreGitignore) return { matcher: null, roots: [], warnings: [] };
  const info = findGitignoreRoot(scanRootAbs, explicitRoot);
  const warnings: string[] = [];
  if (info.warning !== null) warnings.push(info.warning);
  const matcher = new GitignoreMatcher(scanRootAbs);
  let roots: string[] = [];
  if (info.root !== null) roots = matcher.loadAncestors(info.root, scanRootAbs);
  return { matcher, roots, warnings };
}

function walkScope(
  rootAbs: string,
  modules: ModuleEntry[],
  includeVendor: boolean,
  gitignore: GitignoreMatcher | null,
): WalkResult {
  const stats = new Map<string, ScanStats>();
  for (const m of modules) stats.set(m.name, emptyStats());
  const dotModule = modules.find((m) => m.path === '.');
  const dirModules = modules
    .filter((m) => m.path !== '.' && m.exists)
    .map((m) => ({ name: m.name, dir: toPosix(m.path) }))
    .sort((a, b) => b.dir.length - a.dir.length);

  const moduleOf = (rel: string): string | null => {
    for (const d of dirModules) {
      if (rel === d.dir || rel.startsWith(d.dir + '/')) return d.name;
    }
    return dotModule ? dotModule.name : null;
  };

  const excluded: ExcludedEntry[] = [];
  const policy = { includeVendor, gitignore };
  const MAX_FILES = 20000;
  let visitedFiles = 0;
  let truncated = false;
  const stack: Array<{ abs: string; rel: string }> = [{ abs: rootAbs, rel: '' }];

  while (stack.length > 0) {
    const cur = stack.pop() as { abs: string; rel: string };
    // 增量加载当前目录的 .gitignore：祖先先加载、后代后加载 ⇒ 深层优先
    if (gitignore !== null) gitignore.addFile(cur.abs, cur.rel);
    let names: string[];
    try {
      names = readdirSync(cur.abs).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const abs = join(cur.abs, name);
      const rel = cur.rel ? cur.rel + '/' + name : name;
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        pushExcluded(excluded, rel, 'symlink-skipped');
        continue;
      }
      if (st.isDirectory()) {
        const skip = shouldSkipDir(rel, name, policy);
        if (skip !== null) {
          // 目录被忽略但存在取反规则可能重新包含其子孙 ⇒ 仍然下钻，逐文件判定
          if (skip.layer === 'gitignore' && gitignore !== null && gitignore.mightReincludeBelow(rel)) {
            stack.push({ abs, rel });
            continue;
          }
          pushExcluded(excluded, rel, skip.reason);
          continue;
        }
        stack.push({ abs, rel });
        continue;
      }
      if (gitignore !== null) {
        const skipFile = shouldSkipFile(rel, policy);
        if (skipFile !== null) {
          pushExcluded(excluded, rel, skipFile.reason);
          continue;
        }
      }
      if (visitedFiles >= MAX_FILES) {
        truncated = true;
        continue;
      }
      visitedFiles += 1;
      const modName = moduleOf(rel);
      if (modName === null) continue;
      const s = stats.get(modName);
      if (s === undefined) continue;
      s.files += 1;
      if (!/\.(kt|java)$/.test(name)) continue;
      s.kotlinFiles += 1;
      if (st.size <= 2 * 1024 * 1024) {
        const text = readText(abs);
        if (text !== null) {
          for (const line of text.split(/\r?\n/)) {
            if (/^\s*import\s+(android|androidx|com\.google\.android)\./.test(line)) s.platformImports += 1;
          }
        }
      }
    }
  }
  return {
    stats,
    excluded,
    truncated,
    visitedFiles,
    gitignoreRules: gitignore === null ? 0 : gitignore.ruleCount,
    warnings: gitignore === null ? [] : gitignore.warnings,
    gitignoreRoots: [],
  };
}

// ---------------------------------------------------------------------------
// §9 源码侧栈检测（stack-input §2.1/§2.2）
// ---------------------------------------------------------------------------
function detectSourceStacks(rootAbs: string, ev: SourceEvidence): {
  stacks: StackId[];
  moduleDirs: Map<string, ModuleEntry>;
} {
  const stacks: StackId[] = [];
  const modules = new Map<string, ModuleEntry>();
  for (const inc of ev.includeParse.includes) {
    const m = includeToModule(inc, ev.includeParse.projectDirs);
    m.exists = isDir(join(rootAbs, m.path));
    modules.set(m.name, m);
  }
  const androidManifest = ev.androidManifestRel !== null;
  const android = (ev.settingsPath !== '' || ev.rootBuildPath !== '') && androidManifest;
  if (android) stacks.push('android');
  if (ev.pubspecText !== '' && /sdk:\s*flutter/.test(ev.pubspecText)) stacks.push('flutter');
  if (Object.keys(ev.deps).some((d) => /^(react-native|expo|@react-native[-/])/.test(d))) stacks.push('rn');
  if (
    ev.deps.electron !== undefined ||
    existsSync(join(rootAbs, 'electron-builder.yml')) ||
    existsSync(join(rootAbs, 'electron-builder.yaml')) ||
    existsSync(join(rootAbs, 'electron-builder.json')) ||
    Object.keys(ev.deps).some((d) => d.startsWith('@electron-forge/'))
  ) {
    stacks.push('electron');
  }
  if (android && [...modules.values()].some((m) => m.exists && existingDir(rootAbs, m.path + '/src/main/assets/www'))) {
    stacks.push('webview');
  }
  // web 栈（Lead 裁决 2026-11-21）：根 index.html 或 vite/webpack/rollup 构建配置，且不是 electron；
  // tauri 工程（src-tauri/ 或 @tauri-apps/api）也归 web（子标记由 evidence 的 tauri 承载）。
  const hasWebEntry = isFile(join(rootAbs, 'index.html'));
  const hasWebBuilder = WEB_BUILDER_FILES.some((f) => isFile(join(rootAbs, f)));
  // ── Cordova / Ionic（2026-11-21 Lead：两条独立路线 recompile-cordova / recompile-ionic）──
  // 互斥口径：electron / tauri 命中属"桌面壳"，不判 cordova/ionic；
  // Capacitor 是 Ionic 的运行时，两者同时命中时判 ionic（Cordova 插件可共存）。
  const tauriHit = existsSync(join(rootAbs, 'src-tauri')) || ev.deps['@tauri-apps/api'] !== undefined;
  const shellHit = stacks.includes('electron') || tauriHit;
  const widget = hasWidgetConfig(rootAbs);
  const hasWwwIndex = isFile(join(rootAbs, 'www', 'index.html'));
  const hasWwwCordovaJs = isFile(join(rootAbs, 'www', 'cordova.js'));
  const cordovaDep = Object.keys(ev.deps).some((d) => /^cordova($|[-/@])/.test(d) || d.startsWith('@cordova/'));
  const capacitorConfig = ['capacitor.config.json', 'capacitor.config.ts', 'capacitor.config.js'].some((f) => isFile(join(rootAbs, f)));
  const capacitorDep = Object.keys(ev.deps).some((d) => d.startsWith('@capacitor/'));
  const ionicDep = Object.keys(ev.deps).some((d) => d.startsWith('@ionic/') || /^ionic(-|$)/.test(d));
  const ionicHit = !shellHit && (capacitorConfig || capacitorDep || ionicDep);
  const cordovaHit = !shellHit && !ionicHit && (widget.hit || cordovaDep || hasWwwIndex);
  if (ionicHit) stacks.push('ionic');
  if (cordovaHit) stacks.push('cordova');
  // web 与 cordova/ionic 互斥：更具体的 WebView 宿主壳优先，否则与 arkweb-host 恒为 ambiguous
  if ((hasWebEntry || hasWebBuilder) && !stacks.includes('electron') && !ionicHit && !cordovaHit) stacks.push('web');
  return { stacks, moduleDirs: modules };
}

interface ResolvedScope extends Scope {
  scopeUnresolvable: boolean;
  unresolvedReason: string | null;
}

function resolveScope(
  rootAbs: string,
  kind: 'source-tree' | 'apk' | 'unknown',
  stacks: StackId[],
  moduleDirs: Map<string, ModuleEntry>,
  includeVendor: boolean,
): ResolvedScope {
  if (kind === 'unknown') {
    return {
      resolvedBy: 'unknown',
      modules: [{ name: '.', path: '.', exists: true }],
      extraRoots: [],
      excluded: [],
      scopeUnresolvable: false,
      unresolvedReason: null,
    };
  }
  if (kind === 'apk') {
    return {
      // stack-input schema 3：apk 且五栈指纹均未命中时用 apk-default，不再借用 unknown
      resolvedBy: stacks[0] ?? 'apk-default',
      modules: [{ name: 'apk', path: 'apk', exists: true }],
      extraRoots: [],
      excluded: [],
      scopeUnresolvable: false,
      unresolvedReason: null,
    };
  }

  const modules: ModuleEntry[] = [];
  const extraRoots: string[] = [];
  const excluded: ExcludedEntry[] = [];
  const android = stacks.includes('android');
  if (android) {
    for (const inc of moduleDirs.values()) {
      // deny 命中：include 指向被跳过目录时不得成模块（stack-input §2.2.3）
      const segs = toPosix(inc.path).split('/');
      const denied = segs.find((s) => s !== '.' && denyReason(s, includeVendor) !== null);
      if (denied !== undefined) {
        pushExcluded(excluded, inc.path, denyReason(denied, includeVendor) as string);
        continue;
      }
      modules.push(inc);
    }
    const settingsName = existsSync(join(rootAbs, 'settings.gradle.kts')) ? 'settings.gradle.kts' : 'settings.gradle';
    if (modules.length === 0) {
      return {
        resolvedBy: 'android',
        modules: [],
        extraRoots: [],
        excluded,
        scopeUnresolvable: true,
        unresolvedReason:
          'android 作用域为空：' + settingsName + ' 存在但 include 为空/未命中可解析模块（stack-input §2.2 第 9 条）',
      };
    }
  }
  for (const stack of stacks) {
    if (stack === 'android') continue;
    if (!modules.some((m) => m.path === '.')) modules.push({ name: '.', path: '.', exists: true });
    if (stack === 'flutter') {
      for (const r of ['lib', 'ohos']) if (existingDir(rootAbs, r) && !extraRoots.includes(r)) extraRoots.push(r);
    }
    if (stack === 'rn') {
      for (const r of ['android/app/src/main/assets', 'android/app/src/main/jni', 'android/app/src/main/java', 'ios']) {
        if (existingDir(rootAbs, r) && !extraRoots.includes(r)) extraRoots.push(r);
      }
    }
    // stack-input §2.2 第 8 条：web 的项目根 + dist/ 或 www/（存在才记）
    if (stack === 'web') {
      for (const r of ['dist', 'www']) if (existingDir(rootAbs, r) && !extraRoots.includes(r)) extraRoots.push(r);
    }
    // cordova / ionic：项目根 + 各自的 web 资产目录（cordova=www，ionic=dist/www）
    if (stack === 'cordova' || stack === 'ionic') {
      for (const r of ['www', 'dist']) if (existingDir(rootAbs, r) && !extraRoots.includes(r)) extraRoots.push(r);
    }
    if (stack === 'webview') {
      for (const m of modules) {
        if (!m.exists) continue;
        const rel = m.path === '.' ? 'src/main/assets/www' : m.path + '/src/main/assets/www';
        if (existingDir(rootAbs, rel) && !extraRoots.includes(rel)) extraRoots.push(rel);
      }
    }
  }
  return {
    resolvedBy: stacks[0],
    modules,
    extraRoots,
    excluded,
    scopeUnresolvable: false,
    unresolvedReason: null,
  };
}

/** 出闭包工程目录（有构建描述符但不在 include 内）逐条记录，不汇总成数字。 */
function collectOutOfScope(rootAbs: string, modules: ModuleEntry[], includeVendor: boolean, excluded: ExcludedEntry[], stacks: StackId[]): void {
  if (modules.some((m) => m.path === '.') || !stacks.includes('android')) return;
  const moduleDirs = modules.map((m) => toPosix(m.path));
  const descriptors = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'pubspec.yaml', 'package.json'];
  const candidates: string[] = [];
  let depth1: string[] = [];
  try {
    depth1 = readdirSync(rootAbs).sort();
  } catch {
    return;
  }
  for (const d of depth1) {
    if (!isDir(join(rootAbs, d))) continue;
    candidates.push(d);
    let depth2: string[] = [];
    try {
      depth2 = readdirSync(join(rootAbs, d)).sort();
    } catch {
      depth2 = [];
    }
    for (const e of depth2) if (isDir(join(rootAbs, d, e))) candidates.push(d + '/' + e);
  }
  for (const rel of candidates) {
    const segs = rel.split('/');
    if (segs.some((s) => denyReason(s, includeVendor) !== null)) continue;
    if (moduleDirs.some((m) => rel === m || rel.startsWith(m + '/') || m.startsWith(rel + '/'))) continue;
    if (descriptors.some((f) => existsSync(join(rootAbs, rel, f)))) {
      pushExcluded(excluded, rel, 'not-in-include-closure');
    }
  }
}

// ---------------------------------------------------------------------------
// §10 证据与打分（report.md §1/§3）
// ---------------------------------------------------------------------------
interface Evidence {
  stacks: StackId[];
  androidShell: boolean;
  manifest: boolean;
  kmpOwn: boolean;
  composeMp: boolean;
  platformImports: number;
  kotlinFiles: number;
  flutter: boolean;
  rn: boolean;
  electron: boolean;
  tauri: boolean;
  webStack: boolean;
  hasHtml: boolean;
  builder: boolean;
  capacitorCordova: boolean;
  webAssetsOwn: boolean;
  /** Cordova / Ionic 证据（2026-11-21 新增两条路线） */
  cordovaStack: boolean;
  ionicStack: boolean;
  cordovaWidget: boolean;
  cordovaWwwIndex: boolean;
  cordovaWwwJs: boolean;
  cordovaDep: boolean;
  capacitorConfig: boolean;
  capacitorDep: boolean;
  ionicDep: boolean;
  includeCount: number;
}

function computeEvidence(rootAbs: string, ev: SourceEvidence, stacks: StackId[], stats: Map<string, ScanStats>): Evidence {
  const stackList = new Set(stacks);
  const kmpOwn = [...stats.values()].some((s) => s.commonMain && s.kmpPlugin);
  const composeMp = [...stats.values()].some((s) => /org\.jetbrains\.compose|compose\.multiplatform/.test(s.buildText)) ||
    /org\.jetbrains\.compose|compose\.multiplatform/.test(ev.rootBuildText);
  let platformImports = 0;
  let kotlinFiles = 0;
  for (const s of stats.values()) {
    platformImports += s.platformImports;
    kotlinFiles += s.kotlinFiles;
  }
  const tauri = existsSync(join(rootAbs, 'src-tauri')) || ev.deps['@tauri-apps/api'] !== undefined;
  const electron = stackList.has('electron');
  const hasHtml = existsSync(join(rootAbs, 'index.html'));
  const builder = WEB_BUILDER_FILES.some((f) => existsSync(join(rootAbs, f)));
  // 只认 Capacitor 配置：config.xml 属于 Cordova 证据，由 cordova 栈/路线承载，不能算 arkweb 加权
  const capacitorCordova = ['capacitor.config.ts', 'capacitor.config.json', 'capacitor.config.js'].some((f) => existsSync(join(rootAbs, f)));
  const webAssetsOwn = [...stats.values()].some((s) => s.assetsWww) || existsSync(join(rootAbs, 'public', 'index.html'));
  const widget = hasWidgetConfig(rootAbs);
  const cordovaWwwIndex = existsSync(join(rootAbs, 'www', 'index.html'));
  const cordovaWwwJs = existsSync(join(rootAbs, 'www', 'cordova.js'));
  const cordovaDep = Object.keys(ev.deps).some((d) => /^cordova($|[-/@])/.test(d) || d.startsWith('@cordova/'));
  const capacitorConfig = ['capacitor.config.json', 'capacitor.config.ts', 'capacitor.config.js'].some((f) => existsSync(join(rootAbs, f)));
  const capacitorDep = Object.keys(ev.deps).some((d) => d.startsWith('@capacitor/'));
  const ionicDep = Object.keys(ev.deps).some((d) => d.startsWith('@ionic/') || /^ionic(-|$)/.test(d));
  return {
    stacks,
    androidShell: stackList.has('android'),
    manifest: ev.androidManifestRel !== null,
    kmpOwn,
    composeMp,
    platformImports,
    kotlinFiles,
    flutter: stackList.has('flutter'),
    rn: stackList.has('rn'),
    electron,
    tauri,
    webStack: stackList.has('web'),
    hasHtml,
    builder,
    capacitorCordova,
    webAssetsOwn,
    cordovaStack: stackList.has('cordova'),
    ionicStack: stackList.has('ionic'),
    cordovaWidget: widget.hit,
    cordovaWwwIndex,
    cordovaWwwJs,
    cordovaDep,
    capacitorConfig,
    capacitorDep,
    ionicDep,
    includeCount: ev.includeParse.includes.length,
  };
}

function scoreSourceRoutes(ev: Evidence): Partial<Record<RouteId, number>> {
  const scores: Partial<Record<RouteId, number>> = {};
  const add = (id: RouteId, v: number): void => {
    scores[id] = (scores[id] ?? 0) + v;
  };
  if (ev.androidShell) add('source-translate', ev.kmpOwn ? 1 : 2);
  if (ev.platformImports >= 1000) add('source-translate', 2);
  else if (ev.platformImports >= 100) add('source-translate', 1);

  const veto = ev.platformImports >= 2000 ? -3 : 0;
  if (ev.kmpOwn) add('kmp-logic-reuse', 3 + veto);
  if (ev.kmpOwn && ev.composeMp) add('kmp-cmp-reuse', 4 + veto);

  if (ev.flutter) add('recompile-flutter', 3);
  if (ev.rn) add('recompile-rn', 3);
  if (ev.electron) add('electron-desktop', 3);
  // R5′ web 类信号加权（Lead 裁决 2026-11-21：arkweb-host 必须可达，但「low ⇒ route=null」不动，
  // 只能靠让证据够重来达到 ≥3 分）：
  //   web 栈成立 +2；index.html 与 vite/webpack/rollup 双证据再 +1（典型 web 工程 = 3 ⇒ medium）；
  //   tauri +2（官方判据 @tauri-apps/api / src-tauri）；capacitor/cordova 或 assets/www +2。
  // ── Cordova / Ionic（两条独立路线；栈成立 2 分，关键双证据 +1 ⇒ 3 分 medium 可达；
  //    单弱信号（只有 www/index.html）停在 2 分 ⇒ low ⇒ route=null，规则不放宽）─────────────
  //   Cordova 双证据：含 <widget> 的 config.xml + www/cordova.js
  //   Ionic 双证据：capacitor.config.(json|ts|js) + package.json 的 @capacitor/* 依赖
  if (ev.ionicStack) add('recompile-ionic', 2 + (ev.capacitorConfig && ev.capacitorDep ? 1 : 0));
  if (ev.cordovaStack) add('recompile-cordova', 2 + (ev.cordovaWidget && ev.cordovaWwwJs ? 1 : 0));
  if (ev.webStack) add('arkweb-host', 2);
  if (ev.webStack && ev.hasHtml && ev.builder) add('arkweb-host', 1);
  if (ev.tauri && !ev.ionicStack && !ev.cordovaStack) add('arkweb-host', 2);
  // capacitor/cordova 痕迹只在没有专门路线可走时才作为 arkweb 证据（避免与专门路线抢分）
  if ((ev.capacitorCordova || ev.webAssetsOwn) && !ev.ionicStack && !ev.cordovaStack && !ev.electron) add('arkweb-host', 2);
  const out: Partial<Record<RouteId, number>> = {};
  for (const [id, v] of Object.entries(scores) as Array<[RouteId, number]>) if (v > 0) out[id] = v;
  return out;
}

// ---------------------------------------------------------------------------
// §11 路线裁决（stack-verdict §2.3 / §2.6）
// ---------------------------------------------------------------------------
function confidenceOf(topScore: number, margin: number): 'high' | 'medium' | 'low' {
  if (topScore >= 4 && margin >= 3) return 'high';
  if (topScore >= 3 && margin >= 2) return 'medium';
  return 'low';
}

interface Ranked {
  id: RouteId;
  score: number;
}

function rank(scores: Partial<Record<RouteId, number>>): Ranked[] {
  return (Object.entries(scores) as Array<[RouteId, number]>)
    .filter(([, v]) => v > 0)
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || ROUTE_ORDER.indexOf(a.id) - ROUTE_ORDER.indexOf(b.id));
}

function decideProjectRoute(
  scores: Partial<Record<RouteId, number>>,
  ev: Evidence | null,
): { decision: RouteDecision; tiebreak: Tiebreak | null; ranked: Ranked[] } {
  const ranked = rank(scores);
  if (ranked.length === 0) {
    return {
      decision: { route: 'cannot-recover', confidence: 'medium', ambiguous: { candidates: [] }, requiresHuman: true },
      tiebreak: null,
      ranked,
    };
  }
  const top = ranked[0];
  const margin = ranked.length > 1 ? top.score - ranked[1].score : Number.POSITIVE_INFINITY;
  const near = ranked.filter((r) => top.score - r.score <= 2);
  let primary = top.id;
  let tiebreak: Tiebreak | null = null;

  const nearIds = near.map((r) => r.id).slice().sort();
  if (
    nearIds.length === 2 &&
    nearIds[0] === 'arkweb-host' &&
    nearIds[1] === 'source-translate' &&
    ev !== null
  ) {
    const chosen: RouteId = ev.kotlinFiles < 30 && ev.webAssetsOwn ? 'arkweb-host' : 'source-translate';
    tiebreak = { ruleId: 'report-§3.5:thin-native+web-assets', applied: true, chosen };
    primary = chosen;
  }

  const confidence = confidenceOf(top.score, margin);
  const candidateList = (): Candidate[] => near.map((r) => ({ route: r.id, reason: ROUTE_REASON[r.id] }));
  let route: RouteId | null = primary;
  let requiresHuman = false;
  let candidates: Candidate[] = [];

  if (ROUTES[primary].selectable === false) {
    route = null;
    requiresHuman = true;
    candidates = candidateList();
  } else if (!tiebreak && near.length > 1) {
    route = null;
    requiresHuman = true;
    candidates = candidateList();
  }
  if (confidence === 'low') {
    route = null;
    requiresHuman = true;
    if (candidates.length === 0 && near.length > 1) candidates = candidateList();
  }
  return {
    decision: { route, confidence, ambiguous: { candidates }, requiresHuman },
    tiebreak,
    ranked,
  };
}

// ---------------------------------------------------------------------------
// §12 模块级判定（moduleRoutes 覆盖每个 in-scope 模块；stack-verdict §2.2）
// ---------------------------------------------------------------------------
const NCLASS_PATTERNS: Array<{ token: string; re: RegExp }> = [
  { token: 'rhino', re: /org\.mozilla:rhino|mozilla\.rhino|libs\.mozilla\.rhino/i },
  { token: 'cronet', re: /\bcronet\b/i },
  { token: 'libarchive', re: /\blibarchive\b/i },
];

function buildModuleRoutes(
  modules: ModuleEntry[],
  stats: Map<string, ScanStats>,
  projectDecision: RouteDecision,
  projectRouteIsUnresolved: boolean,
  defaultRef: string,
): { moduleRoutes: ModuleRoute[]; blockers: Blocker[] } {
  const moduleRoutes: ModuleRoute[] = [];
  const blockers: Blocker[] = [];

  for (const m of modules) {
    const s = stats.get(m.name) ?? emptyStats();
    const evidenceRefs: string[] = [];
    if (s.buildPath) evidenceRefs.push(s.buildPath + ':1');
    if (s.manifestPath !== null) evidenceRefs.push(s.manifestPath);
    if (evidenceRefs.length === 0) evidenceRefs.push(defaultRef);

    // 规则 C 第 3 条：项目层判不出 ⇒ 模块层全 null，禁止从模块层绕过
    if (projectRouteIsUnresolved) {
      moduleRoutes.push({
        module: m.name,
        route: null,
        confidence: 'low',
        ambiguous: { candidates: [] },
        requiresHuman: true,
        inheritedFromProject: true,
        evidenceRefs,
      });
      continue;
    }

    if (!m.exists) {
      moduleRoutes.push({
        module: m.name,
        route: null,
        confidence: 'low',
        ambiguous: { candidates: [] },
        requiresHuman: true,
        inheritedFromProject: false,
        evidenceRefs,
      });
      continue;
    }

    const nclass = s.applicationPlugin ? undefined : NCLASS_PATTERNS.find((p) => p.re.test(s.buildText));
    if (nclass !== undefined) {
      moduleRoutes.push({
        module: m.name,
        route: 'cannot-recover',
        confidence: 'high',
        ambiguous: { candidates: [] },
        requiresHuman: true,
        inheritedFromProject: false,
        evidenceRefs,
      });
      blockers.push({ module: m.name, route: 'cannot-recover', reason: 'N 类动态/原生依赖：' + nclass.token + '（migration-routes.md §5.1 limits④）' });
      continue;
    }
    if (s.testOnlyPlugin) {
      moduleRoutes.push({
        module: m.name,
        route: 'cannot-recover',
        confidence: 'high',
        ambiguous: { candidates: [] },
        requiresHuman: true,
        inheritedFromProject: false,
        evidenceRefs,
      });
      blockers.push({ module: m.name, route: 'cannot-recover', reason: 'Android 测试专用模块（com.android.test），无 ArkTS 对应物' });
      continue;
    }
    if (s.kmpPlugin && s.commonMain) {
      if (s.buildText && /org\.jetbrains\.compose|compose\.multiplatform/.test(s.buildText)) {
        moduleRoutes.push({
          module: m.name,
          route: null,
          confidence: 'low',
          ambiguous: {
            candidates: [
              { route: 'kmp-cmp-reuse', reason: ROUTE_REASON['kmp-cmp-reuse'] },
              { route: 'kmp-logic-reuse', reason: ROUTE_REASON['kmp-logic-reuse'] },
            ],
          },
          requiresHuman: true,
          inheritedFromProject: false,
          evidenceRefs,
        });
        continue;
      }
      moduleRoutes.push({
        module: m.name,
        route: 'kmp-logic-reuse',
        confidence: 'high',
        ambiguous: { candidates: [] },
        requiresHuman: false,
        inheritedFromProject: projectDecision.route !== 'kmp-logic-reuse',
        evidenceRefs,
      });
      continue;
    }

    // 其余模块继承项目结论（项目 route 非 null 时）
    const inherited = projectDecision.route;
    moduleRoutes.push({
      module: m.name,
      route: inherited,
      confidence: projectDecision.confidence,
      ambiguous: { candidates: [] },
      requiresHuman: projectDecision.confidence === 'low',
      inheritedFromProject: true,
      evidenceRefs,
    });
    if (inherited === 'cannot-recover') {
      blockers.push({ module: m.name, route: 'cannot-recover', reason: '无可匹配路线（继承项目层 cannot-recover）' });
    }
  }
  return { moduleRoutes, blockers };
}

// ---------------------------------------------------------------------------
// §13 输入产物与证据收集
// ---------------------------------------------------------------------------
interface SourceLoad {
  ev: SourceEvidence;
  rejection: { code: string; message: string } | null;
}

function loadSourceEvidence(rootAbs: string): SourceLoad {
  const settingsFile = ['settings.gradle.kts', 'settings.gradle'].map((f) => join(rootAbs, f)).find((p) => isFile(p)) ?? null;
  let settingsText = '';
  if (settingsFile !== null) {
    const text = readText(settingsFile);
    if (text === null) {
      return { ev: emptyEvidence(), rejection: { code: 'E_DESCRIPTOR_UNREADABLE', message: 'settings.gradle 不可读：' + relPosix(rootAbs, settingsFile) } };
    }
    settingsText = text;
  }
  const rootBuildFile = ['build.gradle.kts', 'build.gradle'].map((f) => join(rootAbs, f)).find((p) => isFile(p)) ?? null;
  const rootBuildText = rootBuildFile === null ? '' : (readText(rootBuildFile) ?? '');
  const pubspecFile = join(rootAbs, 'pubspec.yaml');
  let pubspecText = '';
  if (isFile(pubspecFile)) {
    const text = readText(pubspecFile);
    if (text === null) return { ev: emptyEvidence(), rejection: { code: 'E_DESCRIPTOR_UNREADABLE', message: 'pubspec.yaml 不可读' } };
    pubspecText = text;
  }
  const pkgFile = join(rootAbs, 'package.json');
  let pkgText = '';
  let deps: Record<string, string> = {};
  if (isFile(pkgFile)) {
    const text = readText(pkgFile);
    if (text === null) return { ev: emptyEvidence(), rejection: { code: 'E_DESCRIPTOR_UNREADABLE', message: 'package.json 不可读' } };
    pkgText = text;
    try {
      deps = readJsonDeps(text);
    } catch {
      return { ev: emptyEvidence(), rejection: { code: 'E_DESCRIPTOR_UNREADABLE', message: 'package.json 不是合法 JSON' } };
    }
  }
  const includeParse: IncludeParse = settingsText === '' ? { includes: [], projectDirs: new Map(), escaped: [] } : parseSettings(settingsText, rootAbs);
  if (includeParse.escaped.length > 0) {
    return {
      ev: emptyEvidence(),
      rejection: { code: 'E_INCLUDE_ESCAPE', message: 'include 逃出输入根：' + includeParse.escaped.join(', ') },
    };
  }
  // 栈判定需要先看 include 闭包里的 manifest
  const moduleDirs = new Map<string, ModuleEntry>();
  for (const inc of includeParse.includes) {
    const m = includeToModule(inc, includeParse.projectDirs);
    m.exists = isDir(join(rootAbs, m.path));
    moduleDirs.set(m.name, m);
  }
  let androidManifestRel: string | null = null;
  for (const m of moduleDirs.values()) {
    if (m.exists && isFile(join(rootAbs, m.path, 'src/main/AndroidManifest.xml'))) {
      androidManifestRel = toPosix(m.path) + '/src/main/AndroidManifest.xml';
      break;
    }
  }
  if (androidManifestRel === null && isFile(join(rootAbs, 'src/main/AndroidManifest.xml'))) androidManifestRel = 'src/main/AndroidManifest.xml';
  return {
    ev: {
      settingsText,
      settingsPath: settingsFile === null ? '' : relPosix(rootAbs, settingsFile),
      rootBuildText,
      rootBuildPath: rootBuildFile === null ? '' : relPosix(rootAbs, rootBuildFile),
      pubspecText,
      pkgText,
      deps,
      includeParse,
      androidManifestRel,
      moduleDirsExist: new Map([...moduleDirs.values()].map((m) => [m.name, m.exists])),
    },
    rejection: null,
  };
}

function emptyEvidence(): SourceEvidence {
  return {
    settingsText: '',
    settingsPath: '',
    rootBuildText: '',
    rootBuildPath: '',
    pubspecText: '',
    pkgText: '',
    deps: {},
    includeParse: { includes: [], projectDirs: new Map(), escaped: [] },
    androidManifestRel: null,
    moduleDirsExist: new Map(),
  };
}

function enrichStats(rootAbs: string, modules: ModuleEntry[], stats: Map<string, ScanStats>): void {
  for (const m of modules) {
    const s = stats.get(m.name);
    if (s === undefined) continue;
    const base = m.path === '.' ? rootAbs : join(rootAbs, m.path);
    const buildCandidates = ['build.gradle.kts', 'build.gradle'].map((f) => join(base, f)).filter((p) => isFile(p));
    if (buildCandidates.length > 0) {
      const text = buildCandidates.map((p) => readText(p) ?? '').join('\n');
      s.buildText = text;
      s.buildPath = m.path === '.' ? relPosix(rootAbs, buildCandidates[0]) : m.path + '/' + relPosix(base, buildCandidates[0]);
      s.androidPlugin = /com\.android\.(application|library)|alias\(libs\.plugins\.android\.(application|library)|android\.application|android\.library/.test(text);
      s.applicationPlugin = /com\.android\.application|alias\(libs\.plugins\.android\.application|android\.application/.test(text);
      s.testOnlyPlugin = /com\.android\.test|alias\(libs\.plugins\.android\.test/.test(text);
      s.kmpPlugin = /kotlin\(\s*["']multiplatform["']\s*\)|org\.jetbrains\.kotlin\.multiplatform|alias\(libs\.plugins\.kotlin\.multiplatform/.test(text);
      for (const p of NCLASS_PATTERNS) if (p.re.test(text) && !s.nclassTokens.includes(p.token)) s.nclassTokens.push(p.token);
    }
    if (m.exists) {
      const manifestRel = m.path === '.' ? 'src/main/AndroidManifest.xml' : m.path + '/src/main/AndroidManifest.xml';
      if (isFile(join(rootAbs, manifestRel))) s.manifestPath = manifestRel;
      else if (m.path === '.' && isFile(join(rootAbs, 'AndroidManifest.xml'))) s.manifestPath = 'AndroidManifest.xml';
      s.commonMain = isDir(join(base, 'src/commonMain')) || isDir(join(base, 'commonMain'));
      s.assetsWww = isDir(join(base, 'src/main/assets/www'));
    }
  }
}

// ---------------------------------------------------------------------------
// §14 主流程
// ---------------------------------------------------------------------------
export function detectStack(options: DetectOptions): DetectResult {
  // D1：判定器与注册表同源。注册表缺失/不合法 ⇒ 明确错误 + exit 1，不静默回退。
  const registry = ensureRegistry(options.routes);
  if (registry.error !== null) return fail('E_ROUTES_REGISTRY', registry.error);
  const includeVendor = options.includeVendor === true;
  const ignoreGitignore = options.ignoreGitignore === true;
  const apkInput = options.apk !== undefined && options.apk !== '';
  const rootInput = options.root !== undefined && options.root !== '';
  if (!apkInput && !rootInput) {
    return reject('E_INPUT_MISSING', '缺少 --root <dir> 或 --apk <file>');
  }
  const inputPath = apkInput ? resolve(options.apk as string) : resolve(options.root as string);
  if (!existsSync(inputPath)) {
    return reject('E_INPUT_MISSING', '输入路径不存在：' + inputPath);
  }
  const isZipFile = isFile(inputPath);

  // ---- APK 分支（只读 central directory 条目名）----
  if (apkInput || isZipFile) {
    const scan = scanApk(inputPath);
    if (scan === null) return reject('E_APK_NOT_ZIP', '.apk 不是 zip 或 central directory 不可读：' + inputPath);
    if (!scan.hasManifest) return reject('E_APK_NO_MANIFEST', 'zip 条目里没有 AndroidManifest.xml：' + inputPath);
    const sources = [{ type: 'apk', path: basename(inputPath), sha256: sha256(readFileSync(inputPath)) }];
    const stacks = scan.stacks as string[];
    const stackRoutes = ensureStackRoutesRegistered(stacks);
    if (stackRoutes.error !== null) return fail('E_ROUTES_REGISTRY', stackRoutes.error);
    const scope = resolveScope(inputPath, 'apk', scan.stacks, new Map(), includeVendor);
    const evidence: Evidence | null = null;
    const { decision, tiebreak, ranked } = decideProjectRoute(scan.scores, evidence);
    const apkMeta = {
      path: inputPath,
      entryCount: scan.entryCount,
      fingerprints: scan.fingerprints,
      hasManifest: scan.hasManifest,
      contentHash: 'sha256:' + sources[0].sha256,
    };
    const stackInput: StackInput = {
      schemaVersion: SCHEMA_INPUT,
      kind: 'apk',
      root: inputPath,
      stacks,
      sources,
      scope,
      apk: apkMeta,
      options: { includeVendor, ignoreGitignore },
      contentHash: contentHashOf('apk', stacks, inputPath, sources),
    };
    const stats = new Map<string, ScanStats>([[ 'apk', emptyStats() ]]);
    const { moduleRoutes, blockers } = buildModuleRoutes(scope.modules, stats, decision, decision.route === null, basename(inputPath) + ':zip');
    const exitCode = decideExit({ kind: 'apk', scopeUnresolvable: false, projectRoute: decision, moduleRoutes, stacks });
    const inputRef = { path: '', contentHash: stackInput.contentHash };
    const { verdict, handoff } = finishVerdict({
      stackInput,
      inputRef,
      decision,
      moduleRoutes,
      blockers,
      tiebreak,
      ranked,
      evidence: scan.fingerprints.map((f) => ({ type: 'apkFingerprint', value: f, ref: basename(inputPath) })),
      exitCode,
      includeVendor,
      scopeUnresolvable: false,
      unresolvedReason: null,
    });
    return { exitCode, rejection: null, failure: null, verdict, stackInput, handoff, human: humanSummary(verdict, exitCode, handoff) };
  }

  // ---- 源码树分支 ----
  if (!isDir(inputPath)) return reject('E_INPUT_MISSING', '目录输入不可读：' + inputPath);
  const loaded = loadSourceEvidence(inputPath);
  if (loaded.rejection !== null) return reject(loaded.rejection.code, loaded.rejection.message);
  const evSrc = loaded.ev;
  const detected = detectSourceStacks(inputPath, evSrc);
  let stacks = detected.stacks;
  const stackRoutes = ensureStackRoutesRegistered(stacks);
  if (stackRoutes.error !== null) return fail('E_ROUTES_REGISTRY', stackRoutes.error);
  const kind: 'source-tree' | 'unknown' = stacks.length > 0 ? 'source-tree' : 'unknown';

  if (kind === 'unknown') {
    let observedFiles: string[] = [];
    try {
      observedFiles = readdirSync(inputPath)
        .filter((n) => isFile(join(inputPath, n)))
        .slice(0, 20);
    } catch {
      observedFiles = [];
    }
    const sources = [
      ...['settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts', 'pubspec.yaml', 'package.json', 'index.html']
        .filter((f) => isFile(join(inputPath, f)))
        .map((f) => ({ type: 'observed-entry', path: f })),
      ...observedFiles.map((n) => ({ type: 'observed-entry', path: n })),
    ];
    const uniq = dedupeSources(sources);
    const scope = resolveScope(inputPath, 'unknown', [], new Map(), includeVendor);
    // 零栈证据也要把被跳过路径逐条落盘（stack-input §2.2 第 10 条）
    const unknownGi = buildGitignore(inputPath, ignoreGitignore, options.gitignoreRoot);
    const unknownWalk = walkScope(inputPath, scope.modules, includeVendor, unknownGi.matcher);
    unknownWalk.gitignoreRoots = unknownGi.roots;
    scope.excluded = unknownWalk.excluded.sort((a, b) => (a.path + a.reason).localeCompare(b.path + b.reason));
    const stackInput: StackInput = {
      schemaVersion: SCHEMA_INPUT,
      kind: 'unknown',
      root: inputPath,
      stacks: [],
      sources: uniq,
      scope,
      apk: null,
      options: { includeVendor, ignoreGitignore },
      contentHash: contentHashOf('unknown', [], inputPath, uniq),
    };
    const decision: RouteDecision = { route: null, confidence: 'low', ambiguous: { candidates: [] }, requiresHuman: true };
    const moduleRoutes: ModuleRoute[] = [
      {
        module: '.',
        route: null,
        confidence: 'low',
        ambiguous: { candidates: [] },
        requiresHuman: true,
        inheritedFromProject: true,
        evidenceRefs: uniq.map((s) => s.path + ':1').slice(0, 3),
      },
    ];
    const exitCode = decideExit({ kind, scopeUnresolvable: false, projectRoute: decision, moduleRoutes, stacks });
    const inputRef = { path: '', contentHash: stackInput.contentHash };
    const residual: Residual = { modules: [], members: [], reason: '零栈证据（kind=unknown）：判不出路线，不产转写白名单；未列入者一律不转写。' };
    const verdict: Verdict = {
      schemaVersion: SCHEMA_VERDICT,
      kind,
      input: stackInput,
      inputRef,
      stacks: [],
      scope,
      projectRoute: decision,
      moduleRoutes,
      residual,
      blockers: [],
      handoffPack: null,
      tiebreak: null,
      evidence: [{ type: 'observedEntries', value: uniq.length, ref: 'scope.sources' }],
      notes: '零栈证据：目录存在但无构建描述符/框架指纹（stack-verdict §2.3 第 4 条）；退出码 2，需人工确认。',
    };
    return { exitCode, rejection: null, failure: null, verdict, stackInput, handoff: null, human: humanSummary(verdict, exitCode, null) };
  }

  // 已知栈：解析 scope（按栈并集）
  const scopeResolved = resolveScope(inputPath, kind, stacks, detected.moduleDirs, includeVendor);
  const gitignore = buildGitignore(inputPath, ignoreGitignore, options.gitignoreRoot);
  const walk = walkScope(inputPath, scopeResolved.modules, includeVendor, gitignore.matcher);
  walk.gitignoreRoots = gitignore.roots;
  enrichStats(inputPath, scopeResolved.modules, walk.stats);
  collectOutOfScope(inputPath, scopeResolved.modules, includeVendor, walk.excluded, stacks);
  const excluded = [...scopeResolved.excluded, ...walk.excluded].sort((a, b) => (a.path + a.reason).localeCompare(b.path + b.reason));
  const scope: Scope = { resolvedBy: scopeResolved.resolvedBy, modules: scopeResolved.modules, extraRoots: scopeResolved.extraRoots, excluded };

  const ev = computeEvidence(inputPath, evSrc, stacks, walk.stats);
  const scores = scoreSourceRoutes(ev);
  const { decision, tiebreak, ranked } = decideProjectRoute(scores, ev);
  if (scopeResolved.scopeUnresolvable) {
    // stack-verdict §2.3 第 7 条：作用域无法解析 ⇒ route=null、low、requiresHuman=true
    decision.route = null;
    decision.confidence = 'low';
    decision.requiresHuman = true;
    decision.ambiguous = { candidates: [] };
  }

  const sources = buildSourceList(inputPath, evSrc, kind, walk.stats);
  const stackInput: StackInput = {
    schemaVersion: SCHEMA_INPUT,
    kind,
    root: inputPath,
    stacks,
    sources,
    scope,
    apk: null,
    options: { includeVendor, ignoreGitignore },
    contentHash: contentHashOf(kind, stacks, inputPath, sources),
  };

  const defaultRef = ['settings.gradle.kts', 'settings.gradle', 'build.gradle.kts', 'build.gradle', 'pubspec.yaml', 'package.json', 'index.html']
    .map((f) => ({ rel: f, present: isFile(join(inputPath, f)) }))
    .filter((x) => x.present)[0]?.rel ?? 'settings.gradle';
  const { moduleRoutes, blockers } = scopeResolved.scopeUnresolvable
    ? { moduleRoutes: [] as ModuleRoute[], blockers: [] as Blocker[] }
    : buildModuleRoutes(scope.modules, walk.stats, decision, decision.route === null, defaultRef + ':1');

  const exitCode = decideExit({ kind, scopeUnresolvable: scopeResolved.scopeUnresolvable, projectRoute: decision, moduleRoutes, stacks });
  const evidence = buildEvidenceEntries(ev, scope, walk, tiebreak);
  const { verdict, handoff } = finishVerdict({
    stackInput,
    inputRef: { path: '', contentHash: stackInput.contentHash },
    decision,
    moduleRoutes,
    blockers,
    tiebreak,
    ranked,
    evidence,
    exitCode,
    includeVendor,
    scopeUnresolvable: scopeResolved.scopeUnresolvable,
    unresolvedReason: scopeResolved.unresolvedReason,
  });
  if (walk.truncated) verdict.notes += ' 扫描达到 20000 文件上限，统计为下界。';
  const gitignoreExcluded = walk.excluded.filter((e) => e.reason.startsWith('gitignore:')).length;
  if (!ignoreGitignore && walk.gitignoreRules > 0) {
    verdict.notes += ' .gitignore 已启用：读取 ' + walk.gitignoreRules + ' 条规则，排除 ' + gitignoreExcluded + ' 项（stack-input 2.6）。';
  }
  if (ignoreGitignore) verdict.notes += ' 已开启 --ignore-gitignore（诊断用）：excluded 不含 gitignore:* 条目。';
  for (const warning of walk.warnings) verdict.notes += ' gitignore warning: ' + warning;
  for (const warning of gitignore.warnings) verdict.notes += ' gitignore warning: ' + warning;
  if (walk.gitignoreRoots.length > 0) verdict.notes += ' gitignoreRoots: ' + walk.gitignoreRoots.join(', ');
  return { exitCode, rejection: null, failure: null, verdict, stackInput, handoff, human: humanSummary(verdict, exitCode, handoff) };
}

function dedupeSources(list: Array<{ type: string; path: string; sha256?: string }>): Array<{ type: string; path: string; sha256?: string }> {
  const seen = new Set<string>();
  const out: Array<{ type: string; path: string; sha256?: string }> = [];
  for (const s of list) {
    const key = s.type + ':' + s.path;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out.sort((a, b) => (a.type + a.path).localeCompare(b.type + b.path));
}

/**
 * 输入指纹。契约原文只拼 sources，会让「零描述符的不同输入」同 hash（假象）；
 * 这里按 Lead 裁决 D4.2 把 kind / stacks / root 一起纳入，保证不同输入不同 hash，同输入稳定。
 * 代价：hash 与绝对路径相关（同一仓库换挂载点会变），已在报告登记。
 */
function contentHashOf(kind: string, stacks: string[], rootAbs: string, sources: Array<{ type: string; path: string; sha256?: string }>): string {
  const material = [
    'kind:' + kind,
    'stacks:' + stacks.join(','),
    'root:' + toPosix(rootAbs),
    ...sources.map((s) => s.type + ':' + s.path + ':' + (s.sha256 ?? '')),
  ].join('\n');
  return 'sha256:' + sha256(material);
}

function buildSourceList(rootAbs: string, ev: SourceEvidence, kind: string, stats: Map<string, ScanStats>): Array<{ type: string; path: string; sha256?: string }> {
  const list: Array<{ type: string; path: string; sha256?: string }> = [];
  const addFile = (type: string, rel: string): void => {
    const abs = join(rootAbs, rel);
    if (!isFile(abs)) return;
    try {
      list.push({ type, path: toPosix(rel), sha256: sha256(readFileSync(abs)) });
    } catch {
      list.push({ type, path: toPosix(rel) });
    }
  };
  if (ev.settingsPath !== '') addFile('settings', ev.settingsPath);
  if (ev.rootBuildPath !== '') addFile('root-build', ev.rootBuildPath);
  if (ev.androidManifestRel !== null) addFile('manifest', ev.androidManifestRel);
  if (ev.pubspecText !== '') addFile('pubspec', 'pubspec.yaml');
  if (ev.pkgText !== '') addFile('package', 'package.json');
  for (const s of stats.values()) {
    if (s.buildPath !== '') addFile('module-build', s.buildPath);
    if (s.manifestPath !== null) addFile('manifest', s.manifestPath);
  }
  return dedupeSources(list);
}

interface FinishArgs {
  stackInput: StackInput;
  inputRef: { path: string; contentHash: string };
  decision: RouteDecision;
  moduleRoutes: ModuleRoute[];
  blockers: Blocker[];
  tiebreak: Tiebreak | null;
  ranked: Ranked[];
  evidence: Array<{ type: string; value: unknown; ref: string }>;
  exitCode: number;
  includeVendor: boolean;
  scopeUnresolvable: boolean;
  unresolvedReason: string | null;
}

function finishVerdict(args: FinishArgs): { verdict: Verdict; handoff: HandoffPack | null } {
  const { stackInput, decision, moduleRoutes, tiebreak, ranked, exitCode } = args;
  const isExternal = [decision.route, ...moduleRoutes.map((m) => m.route)].some((r) => r !== null && ROUTES[r].handoff === 'external');
  const residual = buildResidual(args, isExternal);
  const handoff = exitCode === EXIT_EXTERNAL ? buildHandoff(args, residual) : null;
  const scores: Record<string, number> = {};
  for (const r of ranked) scores[r.id] = r.score;
  const blockers = args.blockers;
  const notes: string[] = [];
  if (args.scopeUnresolvable && args.unresolvedReason !== null) notes.push(args.unresolvedReason);
  if (stackInput.kind === 'apk') notes.push('APK 形态只读 central directory 条目名，不读条目内容、不反编译、不解析 dex（stack-input §2.2 第 11 条）。');
  if (args.includeVendor) notes.push('已开启 --include-vendor：仅放宽 vendor/third_party/Pods，.refs 与隐藏目录仍永久 deny（stack-input §3.5）。');
  if (blockers.length > 0) notes.push('blockers 非空：' + blockers.map((b) => b.module).join(', ') + ' 不可迁移，已逐条打印；部分可做不报 6（gate-exit-codes §2.3）。');
  if (stackInput.scope.excluded.length > 0) notes.push('scope.excluded 逐条记录被跳过路径，未汇总成数字（stack-input §2.2 第 10 条）。');
  notes.push('stack-verdict/3：顶层 scope/stacks 必填，input 内嵌 stack-input/5 且与 inputRef 同时给；handoff-pack/2 的 limits 必填非空，verdict.handoffPack 附 limits 原文。');
  const verdict: Verdict = {
    schemaVersion: SCHEMA_VERDICT,
    kind: stackInput.kind,
    input: stackInput,
    inputRef: args.inputRef,
    stacks: stackInput.stacks,
    scope: stackInput.scope,
    projectRoute: decision,
    moduleRoutes,
    residual,
    blockers,
    handoffPack: handoff === null ? null : { path: '', schemaVersion: SCHEMA_HANDOFF, limits: handoff.limits.map((l) => l.text) },
    tiebreak,
    evidence: args.evidence,
    notes: notes.join(' '),
  };
  if (Object.keys(scores).length > 0) verdict.scores = scores;
  return { verdict, handoff };
}

function buildResidual(args: FinishArgs, isExternal: boolean): Residual {
  const { moduleRoutes, exitCode, stackInput } = args;
  if (stackInput.kind === 'unknown') {
    return { modules: [], members: [], reason: '零栈证据（kind=unknown）：判不出路线，不产转写白名单；未列入者一律不转写。' };
  }
  if (args.scopeUnresolvable) {
    return { modules: [], members: [], reason: 'android 作用域为空：include 为空，不给模块条目也不转写任何模块（stack-verdict §2.3 第 7 条）。' };
  }
  if (args.decision.route === null) {
    return { modules: [], members: [], reason: '判不出（route=null / low / ambiguous）：本次不产转写白名单；未列入者一律不转写。' };
  }
  const internal = moduleRoutes.filter((m) => m.route === 'source-translate');
  if (exitCode === EXIT_EXTERNAL) {
    const external = [args.decision.route, ...moduleRoutes.map((m) => m.route)]
      .filter((r): r is RouteId => r !== null && ROUTES[r].handoff === 'external');
    return {
      modules: [],
      members: [],
      reason:
        '本次无转写白名单：路线 ' +
        [...new Set(external)].join('/') +
        ' 由外部链路执行（handoff-pack/2），本工具不转写；未列入者一律不转写。',
    };
  }
  const blocked = moduleRoutes.filter((m) => m.route === 'cannot-recover').map((m) => m.module);
  if (internal.length === 0) {
    return {
      modules: [],
      members: [],
      reason:
        '空白名单：无 source-translate 可执行模块' +
        (blocked.length > 0 ? '（' + blocked.join(', ') + ' 均不可迁移）' : '') +
        '；未列入者一律不转写。',
    };
  }
  return {
    modules: internal.map((m) => m.module),
    members: [],
    reason:
      '白名单：仅 source-translate 可执行模块 ' +
      internal.map((m) => m.module).join(', ') +
      (blocked.length > 0 ? '；' + blocked.join(', ') + ' 不可迁移，不转写' : '') +
      '；residual.members 由二阶段转写任务包（transcribe-pack）填充，未列入者一律不转写。',
  };
}

function buildHandoff(args: FinishArgs, residual: Residual): HandoffPack {
  const externalCandidates: RouteId[] = [];
  if (args.decision.route !== null && ROUTES[args.decision.route].handoff === 'external') externalCandidates.push(args.decision.route);
  for (const m of args.moduleRoutes) if (m.route !== null && ROUTES[m.route].handoff === 'external') externalCandidates.push(m.route);
  const routeId = externalCandidates[0] ?? 'arkweb-host';
  const meta = HANDOFF_META[routeId];
  return {
    schemaVersion: SCHEMA_HANDOFF,
    route: { id: routeId, title: ROUTES[routeId].title },
    input: { kind: args.stackInput.kind, root: args.stackInput.root, contentHash: args.stackInput.contentHash },
    verdict: { projectRoute: args.decision, moduleRoutes: args.moduleRoutes, residual },
    preconditions: meta.preconditions,
    steps: meta.steps,
    limits: meta.limits,
    docs: meta.docs,
    notCovered: meta.notCovered,
    blocked: args.blockers.map((b) => ({ module: b.module, reason: b.reason })),
  };
}

function buildEvidenceEntries(ev: Evidence, scope: Scope, walk: WalkResult, tiebreak: Tiebreak | null): Array<{ type: string; value: unknown; ref: string }> {
  const out: Array<{ type: string; value: unknown; ref: string }> = [];
  out.push({ type: 'settingsIncludeCount', value: ev.includeCount, ref: 'settings.gradle:1' });
  out.push({ type: 'inScopeModules', value: scope.modules.map((m) => m.name), ref: 'input.scope.modules' });
  out.push({ type: 'excludedCount', value: scope.excluded.length, ref: 'input.scope.excluded' });
  out.push({ type: 'platformImportCount', value: ev.platformImports, ref: 'in-scope kt/java imports' });
  out.push({ type: 'kotlinFilesInScope', value: ev.kotlinFiles, ref: 'in-scope kt/java files' });
  if (ev.manifest) out.push({ type: 'androidManifest', value: true, ref: 'scope modules src/main/AndroidManifest.xml' });
  if (ev.kmpOwn) out.push({ type: 'kmpOwnModule', value: true, ref: 'module build.gradle + src/commonMain' });
  if (ev.composeMp) out.push({ type: 'composeMultiplatformDep', value: true, ref: 'module/root build.gradle' });
  if (ev.flutter) out.push({ type: 'flutterPubspec', value: true, ref: 'pubspec.yaml' });
  if (ev.rn) out.push({ type: 'reactNativeDep', value: true, ref: 'package.json' });
  if (ev.electron) out.push({ type: 'electronDep', value: true, ref: 'package.json' });
  if (ev.tauri) out.push({ type: 'tauri', value: true, ref: 'src-tauri | @tauri-apps/api' });
  if (ev.webStack) out.push({ type: 'webStack', value: true, ref: 'index.html | vite/webpack/rollup config' });
  if (ev.hasHtml && ev.builder) out.push({ type: 'webEntryAndBuilder', value: true, ref: 'index.html + bundler config' });
  if (ev.capacitorCordova) out.push({ type: 'capacitorCordova', value: true, ref: 'capacitor.config.*' });
  if (ev.cordovaStack) out.push({ type: 'cordovaStack', value: true, ref: 'config.xml(widget) | cordova deps | www/index.html' });
  if (ev.ionicStack) out.push({ type: 'ionicStack', value: true, ref: 'capacitor.config.* | @capacitor/* deps' });
  if (ev.cordovaWidget) out.push({ type: 'cordovaWidgetConfig', value: true, ref: 'config.xml <widget>' });
  if (ev.cordovaWwwJs) out.push({ type: 'cordovaWwwCordovaJs', value: true, ref: 'www/cordova.js' });
  if (ev.capacitorDep) out.push({ type: 'capacitorDep', value: true, ref: 'package.json @capacitor/*' });
  if (walk.gitignoreRules > 0) out.push({ type: 'gitignoreRules', value: walk.gitignoreRules, ref: '.gitignore' });
  if (walk.gitignoreRoots.length > 0) out.push({ type: 'gitignoreRoots', value: walk.gitignoreRoots, ref: 'ancestor .gitignore' });
  const gitignoreExcluded = walk.excluded.filter((e) => e.reason.startsWith('gitignore:')).length;
  if (gitignoreExcluded > 0) out.push({ type: 'gitignoreExcluded', value: gitignoreExcluded, ref: 'scope.excluded' });
  if (ev.webAssetsOwn) out.push({ type: 'webAssets', value: true, ref: 'assets/www | public/index.html' });
  if (walk.truncated) out.push({ type: 'scanTruncated', value: true, ref: 'walkScope MAX_FILES=20000' });
  if (tiebreak !== null) out.push({ type: 'tiebreak', value: tiebreak.chosen, ref: tiebreak.ruleId });
  return out;
}

interface ExitArgs {
  kind: 'source-tree' | 'apk' | 'unknown';
  scopeUnresolvable: boolean;
  projectRoute: RouteDecision;
  moduleRoutes: ModuleRoute[];
  stacks: string[];
}

function decideExit(args: ExitArgs): number {
  if (args.kind === 'unknown') return EXIT_UNJUDGEABLE;
  if (args.scopeUnresolvable) return EXIT_UNJUDGEABLE;
  if (args.projectRoute.route === null) return EXIT_UNJUDGEABLE;
  const routes = [args.projectRoute.route, ...args.moduleRoutes.map((m) => m.route)].filter((r): r is RouteId => r !== null);
  if (routes.some((r) => ROUTES[r].handoff === 'external')) return EXIT_EXTERNAL;
  if (routes.some((r) => ROUTES[r].handoff === 'internal')) return EXIT_OK;
  const allCannotRecover =
    args.moduleRoutes.length > 0
      ? args.moduleRoutes.every((m) => m.route === 'cannot-recover')
      : args.projectRoute.route === 'cannot-recover';
  if (allCannotRecover) return EXIT_TERMINAL;
  return EXIT_TERMINAL;
}

function reject(code: string, message: string): DetectResult {
  return {
    exitCode: EXIT_UNJUDGEABLE,
    rejection: { code, message },
    failure: null,
    verdict: null,
    stackInput: null,
    handoff: null,
    human: '拒绝：' + code + ' — ' + message,
  };
}

function fail(code: string, message: string): DetectResult {
  return {
    exitCode: EXIT_RUNTIME,
    rejection: null,
    failure: { code, message },
    verdict: null,
    stackInput: null,
    handoff: null,
    human: '失败：' + code + ' — ' + message,
  };
}

// ---------------------------------------------------------------------------
// §15 人类可读摘要（blockers 非空逐条打印；exit 5 打印 handoff-pack/route/limits 三行）
// ---------------------------------------------------------------------------
export function humanSummary(verdict: Verdict, exitCode: number, handoff: HandoffPack | null): string {
  const lines: string[] = [];
  lines.push('kind: ' + verdict.kind);
  lines.push('root: ' + verdict.input.root);
  lines.push('stacks: ' + (verdict.stacks.length > 0 ? verdict.stacks.join(', ') : '(none)'));
  lines.push('scope.resolvedBy: ' + verdict.scope.resolvedBy);
  lines.push('scope.modules: ' + (verdict.scope.modules.length > 0 ? verdict.scope.modules.map((m) => m.name + ' [' + m.path + ']').join(', ') : '(none)'));
  lines.push('scope.excluded: ' + verdict.scope.excluded.length);
  for (const e of verdict.scope.excluded) lines.push('  excluded: ' + e.path + ' (' + e.reason + ')');
  const p = verdict.projectRoute;
  lines.push('projectRoute: ' + (p.route ?? 'null') + ' / ' + p.confidence + ' / requiresHuman=' + p.requiresHuman);
  if (p.ambiguous.candidates.length > 0) lines.push('  candidates: ' + p.ambiguous.candidates.map((c) => c.route).join(', '));
  lines.push('moduleRoutes: ' + verdict.moduleRoutes.length);
  for (const m of verdict.moduleRoutes) {
    lines.push('  - ' + m.module + ': ' + (m.route ?? 'null') + ' / ' + m.confidence + (m.inheritedFromProject ? ' / inherited' : '') + (m.ambiguous.candidates.length > 0 ? ' / candidates=' + m.ambiguous.candidates.map((c) => c.route).join(',') : ''));
  }
  lines.push('residual.modules: ' + (verdict.residual.modules.length > 0 ? verdict.residual.modules.join(', ') : '(empty)'));
  lines.push('residual.members: ' + verdict.residual.members.length);
  lines.push('residual.reason: ' + verdict.residual.reason);
  lines.push('blockers: ' + verdict.blockers.length);
  for (const b of verdict.blockers) lines.push('  blocker: ' + b.module + ' — ' + b.reason);
  if (verdict.tiebreak !== null) lines.push('tiebreak: ' + verdict.tiebreak.ruleId + ' -> ' + (verdict.tiebreak.chosen ?? 'null'));
  if (handoff !== null) {
    // JSON 里 handoffPack.path 是相对 cwd 的可迁移路径；stdout 行按 handoff-pack §2.1 打印绝对路径
    const rel = verdict.handoffPack !== null ? verdict.handoffPack.path : '';
    const printable = rel === '' ? '(未写入)' : isAbsolute(rel) ? toPosix(rel) : toPosix(resolve(process.cwd(), rel));
    lines.push('handoff-pack: ' + printable);
    lines.push('route: ' + handoff.route.id);
    for (const l of handoff.limits) lines.push('limits: ' + l.text);
  }
  lines.push('notes: ' + verdict.notes);
  lines.push('退出码: ' + exitCode);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// §16 CLI
// ---------------------------------------------------------------------------
const USAGE = [
  '用法：',
  '  node cli/detect-stack.ts --root <dir> [--json] [--out <path>] [--include-vendor]',
  '  node cli/detect-stack.ts --apk <file.apk> [--json] [--out <path>]',
  '  node cli/detect-stack.ts --help',
  '',
  'L1 判定器：--root 源码树，或 --apk zip（只读条目名）→ stack-verdict/3 JSON。',
  '',
  '参数：',
  '  --root <dir>      源码树根目录',
  '  --apk <file>      APK/zip 输入（只解 central directory 条目名）',
  '  --json            输出 verdict JSON（stdout 只含 JSON）',
  '  --out <path>      额外把 verdict 写到该路径（默认写 <cwd>/out/stack/verdict.json）',
  '  --include-vendor  放宽 vendor/third_party/Pods（.refs 与隐藏目录仍永久 deny）',
  '  --ignore-gitignore 诊断用：关闭 .gitignore 排除（默认开启；deny/隐藏目录优先级不变）',
  '  --gitignore-root <dir> 诊断用：显式指定祖先 .gitignore 的仓库根（默认向上找 .git）',
  '  --routes <path>   迁移路线注册表（默认 <repo>/rules/migration-routes.json）',
  '  --help, -h        打印本帮助',
  '',
  '退出码：0 可执行（internal）；5 存在 external 路线；6 无任何可执行部分；2 输入拒绝/判不出；1 写产物失败。',
];

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { json: false, out: null, help: false, includeVendor: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--json') args.json = true;
    else if (a === '--include-vendor') args.includeVendor = true;
    else if (a === '--ignore-gitignore') args.ignoreGitignore = true;
    else if (a === '--gitignore-root') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error('--gitignore-root 缺少取值');
      args.gitignoreRoot = v;
      i += 1;
    }
    else if (a === '--root' || a === '--apk' || a === '--out' || a === '--routes') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(a + ' 缺少取值');
      if (a === '--root') args.root = v;
      else if (a === '--apk') args.apk = v;
      else if (a === '--routes') args.routes = v;
      else args.out = v;
      i += 1;
    } else {
      throw new Error('未知参数：' + a);
    }
  }
  return args;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function removeIfExists(path: string): void {
  try {
    if (isFile(path)) unlinkSync(path);
  } catch {
    /* 清理失败不影响判定 */
  }
}

/** 把 input/verdict/handoff 落盘并回填 inputRef.path，返回 cwd 相对路径。 */
export function persistResult(result: DetectResult, outDirAbs: string): { error: string | null } {
  if (result.rejection !== null || result.verdict === null || result.stackInput === null) {
    removeIfExists(join(outDirAbs, 'verdict.json'));
    removeIfExists(join(outDirAbs, 'handoff.json'));
    removeIfExists(join(outDirAbs, 'input.json'));
    return { error: null };
  }
  const verdict = result.verdict;
  const inputPath = join(outDirAbs, 'input.json');
  const verdictPath = join(outDirAbs, 'verdict.json');
  const handoffPath = join(outDirAbs, 'handoff.json');
  try {
    writeJson(inputPath, result.stackInput);
    verdict.inputRef = { path: relFromCwd(inputPath), contentHash: result.stackInput.contentHash };
    if (verdict.handoffPack !== null) {
      if (result.handoff === null) throw new Error('exit 5 但没有交接包');
      // 产物引用必须可迁移：JSON 里给相对 cwd 的路径（与 inputRef 一致），stdout 另行打印绝对路径
      verdict.handoffPack.path = relFromCwd(handoffPath);
      writeJson(handoffPath, result.handoff);
    } else {
      removeIfExists(handoffPath);
    }
    writeJson(verdictPath, verdict);
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function relFromCwd(abs: string): string {
  const rel = toPosix(relative(process.cwd(), abs));
  return rel.startsWith('..') ? toPosix(abs) : rel;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n\n' + USAGE.join('\n') + '\n');
    process.exitCode = EXIT_UNJUDGEABLE;
    return EXIT_UNJUDGEABLE;
  }
  if (args.help) {
    process.stdout.write(USAGE.join('\n') + '\n');
    process.exitCode = EXIT_OK;
    return EXIT_OK;
  }
  const outDirAbs = args.out !== null ? dirname(resolve(args.out)) : resolve(process.cwd(), 'out/stack');
  const result = detectStack({
    root: args.root,
    apk: args.apk,
    includeVendor: args.includeVendor,
    ignoreGitignore: args.ignoreGitignore,
    gitignoreRoot: args.gitignoreRoot,
    routes: args.routes,
  });
  if (registryWarnings.length > 0) {
    process.stderr.write(registryWarnings.map((w) => 'warning: ' + w).join('\n') + '\n');
  }
  if (result.failure !== null) {
    const payload = { error: result.failure.code, message: result.failure.message };
    if (args.json) process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    else process.stderr.write(result.human + '\n');
    process.exitCode = EXIT_RUNTIME;
    return EXIT_RUNTIME;
  }
  const persisted = persistResult(result, outDirAbs);
  if (persisted.error !== null) {
    process.stderr.write('失败：写产物失败 — ' + persisted.error + '\n');
    process.exitCode = EXIT_RUNTIME;
    return EXIT_RUNTIME;
  }
  if (args.out !== null && result.verdict !== null) {
    try {
      writeJson(resolve(args.out), result.verdict);
    } catch (error) {
      process.stderr.write('失败：写 --out 失败 — ' + (error instanceof Error ? error.message : String(error)) + '\n');
      process.exitCode = EXIT_RUNTIME;
      return EXIT_RUNTIME;
    }
  }
  if (result.rejection !== null) {
    const payload = { error: result.rejection.code, message: result.rejection.message };
    process.stdout.write(args.json ? JSON.stringify(payload, null, 2) + '\n' : result.human);
    process.exitCode = result.exitCode;
    return result.exitCode;
  }
  // persistResult 会回填 inputRef/handoffPack 路径，人读摘要必须在落盘之后重算
  const human = result.verdict === null ? result.human : humanSummary(result.verdict, result.exitCode, result.handoff);
  process.stdout.write(args.json ? JSON.stringify(result.verdict, null, 2) + '\n' : human);
  process.exitCode = result.exitCode;
  return result.exitCode;
}

const invokedDirectly = (() => {
  const argv1 = process.argv[1];
  if (argv1 === undefined) return false;
  try {
    return pathToFileURL(resolve(argv1)).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedDirectly) main();
