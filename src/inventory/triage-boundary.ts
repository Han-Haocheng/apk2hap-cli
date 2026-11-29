#!/usr/bin/env node
/**
 * triage-boundary —— 低 API 文件边界拆分分诊器（JVM/Kotlin）。
 *
 * 背景（task-52 实测）：低 API ≠ 可拆。真正值得做“纯逻辑 + platform adapter”拆分的文件，
 * 平台耦合必须只有协程（kotlinx.coroutines），且内部依赖面窄、不是 UI、行数够大。
 * 本工具把当时的一次性脚本沉淀成确定性 CLI：扫 .kt → 分类 → 漏斗计数 → 候选 top N。
 *
 * 用法：
 *   apk2hap triage-boundary --root <dir> [--json | --md] [--out <path>]
 *                               [--min-lines 100] [--top 8]
 *   apk2hap triage-boundary --help
 *
 * 参数：
 *   --root <dir>     源码根目录（必填；路径都相对它；只读，不改仓库）
 *   --json           输出机器 JSON
 *   --md             输出 Markdown 报告（与 --json 二选一）
 *   --out <path>     把输出写文件（父目录不存在会创建）；stdout 不再打印
 *   --min-lines <n>  计入漏斗的最小物理行数（默认 100，正整数）
 *   --top <n>        候选表输出前 n 个（默认 8，正整数）
 *   --help, -h       打印帮助
 *
 * 指标（每个文件）：
 *   - loc：物理行数（末尾换行不算一行）
 *   - imports：android / androidx / compose（androidx.compose.*，属于 androidx 的子集，单列）
 *     / google（com.google.android.*，只算平台库，不含 gson 之类普通三方库）/ dagger
 *     / coroutines（kotlinx.coroutines）/ internal（项目内包）/ otherExternal（其余三方 + JDK）
 *   - ui：import 级或声明级 UI 标记（ViewModel/Activity/Fragment/Composable/RecyclerView…）；
 *     uiPath 单列但不参与分类（避免把 ui/ 目录下的纯逻辑文件误杀）
 *   - async：suspend 函数数、Flow 用法数、每百行异步密度
 *
 * 分类（只对命中 jvm platformPatterns 的 coupled 文件）：
 *   splittable-candidate：platform=0 && coroutines>0 && internal<=8 && !ui && loc>=minLines
 *   ui：命中 UI 标记（优先于 boundary-only）
 *   boundary-only：android/androidx/google/dagger import > 0
 *   not-worth：短于 minLines / 无协程耦合 / internal>8
 *
 * 排序：loc 降序（价值优先）→ internal 升序（越少越好拆）→ suspend+Flow 升序 → 路径升序。
 *
 * 退出码：0 成功；1 运行时（读/写失败）；2 用法或参数错误。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isMain } from '../cli-main.ts';
import { codeRoot } from '../repo-root.ts';
import { findGitignoreRoot, GitignoreMatcher } from './gitignore.ts';
import { PolicyStats, shouldSkipDir, shouldSkipFile } from './scan-policy.ts';
import { EXIT_OK, EXIT_RUNTIME, EXIT_USAGE } from '../exit-codes.ts';

const TOOL = 'triage-boundary';
const VERSION = 2;
const MAX_INTERNAL_IMPORTS = 8;
const EXTRACT_CLOSURE_CLI = join(codeRoot(), 'cli', 'extract-closure.ts');
const CLOSURE_CONCURRENCY = 4;
const CLOSURE_TIMEOUT_MS = 120000;
/** 默认 verdict：相对于 cwd（与 port/detect-stack 的默认落盘一致）。 */
const DEFAULT_VERDICT = join('out', 'logs', 'stack', 'verdict.json');

const USAGE = [
  '用法：',
  '  apk2hap triage-boundary --root <dir> [--json | --md] [--out <path>]',
  '                              [--min-lines 100] [--top 8]',
  '  apk2hap triage-boundary --help',
  '  源码树：node cli/triage-boundary.ts …（参数同上）',
  '',
  '低 API 文件边界拆分分诊：扫 .kt，按平台耦合/依赖面/UI/行数分类，输出漏斗计数与候选 top N。',
  '',
  '参数：',
  '  --root <dir>     源码根目录（必填；只读；报告里的路径都相对它）',
  '  --json           输出机器 JSON（与 --md 二选一）',
  '  --md             输出 Markdown 报告（与 --json 二选一）',
  '  --out <path>     写文件而不是打 stdout（父目录会创建）',
  '  --min-lines <n>  计入漏斗的最小物理行数（默认 100）',
  '  --top <n>        候选表输出前 n 个（默认 8）',
  '  --ignore-gitignore 诊断用：关闭 .gitignore 排除（默认开启；隐藏/deny 优先级不变）',
  '  --gitignore-root <dir> 诊断用：显式指定祖先 .gitignore 的仓库根（默认向上找 .git）',
  '  --closure-size   为每个候选抽最小闭包（extract-closure --closure-mode minimal，并发 ' + CLOSURE_CONCURRENCY + '），',
  '                   报告增加 closureFiles/closureLoc 并按 closureLoc 升序（真正的成本顺序；默认关）',
  '  --verdict <path> detect-stack 的 verdict.json（默认 ' + DEFAULT_VERDICT + '；缺省文件则跳过并提示）',
  '                   命中 blockers 的模块对应候选会移入 blockedSkipped[]，不静默丢弃',
  '  --help, -h       打印本帮助',
  '',
  '分类：splittable-candidate / boundary-only / ui / not-worth（详见文件头注释）。',
  '退出码：0 = 成功；1 = 读写失败；2 = 用法错误。',
];

interface Args {
  root: string;
  json: boolean;
  md: boolean;
  out: string | null;
  minLines: number;
  top: number;
  ignoreGitignore: boolean;
  gitignoreRoot: string;
  closureSize: boolean;
  verdict: string | null;
  help: boolean;
}

// ---------------------------------------------------------------- 平台配置

const configPath = join(codeRoot(), 'adapters', 'languages.json');
const JVM_FALLBACK_PATTERN = '^\\s*import\\s+(android\\.|androidx\\.|com\\.google\\.android\\.|dagger\\.|kotlinx\\.coroutines)';

function loadJvmPattern(): string {
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as { jvm?: { platformPatterns?: unknown } };
    const pattern = parsed.jvm?.platformPatterns;
    if (Array.isArray(pattern) && typeof pattern[0] === 'string') return pattern[0];
  } catch {
    // 配置缺失/损坏时用内置兜底（与 adapters/languages.json#jvm 同义）
  }
  return JVM_FALLBACK_PATTERN;
}

// ---------------------------------------------------------------- 参数

function parsePositiveInt(name: string, raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return value;
}

function parseArgs(argv: string[]): { args?: Args; error?: string } {
  const args: Args = { root: '', json: false, md: false, out: null, minLines: 100, top: 8, ignoreGitignore: false, gitignoreRoot: '', closureSize: false, verdict: null, help: false };
  const seen = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith('--') && token !== '-h') return { error: '未知参数：' + token };
    const name = token === '-h' ? 'help' : token.slice(2);
    if (seen.has(name)) return { error: '参数重复：--' + name };
    seen.add(name);
    switch (name) {
      case 'help':
        args.help = true;
        continue;
      case 'json':
        args.json = true;
        continue;
      case 'md':
        args.md = true;
        continue;
      case 'ignore-gitignore':
        args.ignoreGitignore = true;
        continue;
      case 'gitignore-root': {
        const value = argv[++index];
        if (value === undefined || value === '' || value.startsWith('--')) return { error: '--gitignore-root 缺少取值' };
        args.gitignoreRoot = value;
        continue;
      }
      case 'closure-size':
        args.closureSize = true;
        continue;
      case 'verdict': {
        const value = argv[++index];
        if (value === undefined || value === '' || value.startsWith('--')) return { error: '--verdict 缺少路径' };
        args.verdict = value;
        continue;
      }
      case 'root': {
        const value = argv[++index];
        if (value === undefined || value.startsWith('--')) return { error: '--root 缺少目录' };
        args.root = value;
        continue;
      }
      case 'out': {
        const value = argv[++index];
        if (value === undefined || value.startsWith('--')) return { error: '--out 缺少路径' };
        args.out = value;
        continue;
      }
      case 'min-lines': {
        const value = argv[++index];
        const parsed = value === undefined ? null : parsePositiveInt('min-lines', value);
        if (parsed === null) return { error: '--min-lines 需要正整数，实际：' + String(value) };
        args.minLines = parsed;
        continue;
      }
      case 'top': {
        const value = argv[++index];
        const parsed = value === undefined ? null : parsePositiveInt('top', value);
        if (parsed === null) return { error: '--top 需要正整数，实际：' + String(value) };
        args.top = parsed;
        continue;
      }
      default:
        return { error: '未知参数：--' + name };
    }
  }
  if (args.help) return { args };
  if (args.root === '') return { error: '缺少 --root（源码根目录）' };
  if (args.json && args.md) return { error: '--json 与 --md 只能二选一' };
  return { args };
}

function failUsage(message: string): never {
  process.stderr.write('错误：' + message + '\n\n' + USAGE.join('\n') + '\n');
  process.exit(EXIT_USAGE);
}

// ---------------------------------------------------------------- 扫描

// 共享扫描策略（scan-policy）负责隐藏目录/deny 段/.gitignore；这里只保留本工具特有的额外跳过项。
const EXTRA_DENY_SEGMENTS = ['target', 'obj', 'bin', '.vscode', '.next', '.nuxt', '.hvigor', '.ohos-tools', '.cxx'];
const TEST_SOURCE_PATH = /(^|\/)src\/(test|androidTest)\//;

function toPosix(path: string): string {
  return path.split('\\').join('/');
}

function listKotlinFiles(root: string, ignoreGitignore: boolean, explicitGitignoreRoot: string = ''): {
  files: string[];
  skippedTestSources: number;
  skippedByPolicy: ReturnType<PolicyStats['toJSON']>;
  gitignoreRoots: string[];
  gitignoreWarnings: string[];
} {
  const files: string[] = [];
  let skippedTestSources = 0;
  const gitignore = ignoreGitignore ? null : new GitignoreMatcher(root);
  const gitignoreRoots: string[] = [];
  const gitignoreWarnings: string[] = [];
  if (gitignore !== null) {
    const info = findGitignoreRoot(root, explicitGitignoreRoot);
    if (info.warning !== null) gitignoreWarnings.push(info.warning);
    if (info.root !== null) gitignoreRoots.push(...gitignore.loadAncestors(info.root, root));
  }
  const policy = { includeVendor: false, gitignore, extraDenySegments: EXTRA_DENY_SEGMENTS };
  const stats = new PolicyStats();
  const walk = (dir: string): void => {
    if (gitignore !== null) gitignore.addFile(dir, toPosix(relative(root, dir)));
    const entries = readdirSync(dir, { withFileTypes: true })
      .slice()
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const abs = join(dir, entry.name);
      const rel = toPosix(relative(root, abs));
      if (entry.isDirectory()) {
        const skip = shouldSkipDir(rel, entry.name, policy);
        if (skip !== null) {
          if (skip.layer === 'gitignore' && gitignore !== null && gitignore.mightReincludeBelow(rel)) {
            walk(abs);
            continue;
          }
          stats.mark(skip);
          continue;
        }
        walk(abs);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.kt')) continue;
      const fileSkip = shouldSkipFile(rel, policy);
      if (fileSkip !== null) {
        stats.mark(fileSkip);
        continue;
      }
      if (TEST_SOURCE_PATH.test(rel)) {
        skippedTestSources++;
        continue;
      }
      files.push(rel);
    }
  };
  walk(root);
  files.sort();
  return { files, skippedTestSources, skippedByPolicy: stats.toJSON(), gitignoreRoots, gitignoreWarnings };
}

// ---------------------------------------------------------------- 单文件指标

function countLines(source: string): number {
  return source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
}

function packageNameOf(source: string): string | null {
  const match = /^\s*package\s+([\w.]+)/m.exec(source);
  return match === null ? null : match[1];
}

function importsOf(source: string): string[] {
  return [...source.matchAll(/^\s*import\s+([\w.]+)(?:\s+as\s+\w+)?/gm)].map((match) => match[1]);
}

function projectPackageRoot(packages: string[]): string | null {
  if (packages.length === 0) return null;
  const counts = new Map<string, number>();
  for (const name of packages) {
    const segments = name.split('.').filter((segment) => segment.length > 0);
    const root = segments.slice(0, Math.min(3, segments.length)).join('.');
    if (root === '') continue;
    counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((left, right) => {
    if (right[1] !== left[1]) return right[1] - left[1];
    return left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0;
  });
  return ranked.length === 0 ? null : ranked[0][0];
}

const UI_IMPORT_PREFIXES = [
  'androidx.lifecycle.ViewModel',
  'androidx.activity.',
  'androidx.fragment.',
  'androidx.compose.',
  'androidx.recyclerview.',
  'androidx.viewpager',
  'androidx.navigation.',
  'com.google.android.material.',
];

const UI_DECLARATIONS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /@Composable\b/, reason: 'Composable 注解' },
  { pattern: /:\s*ViewModel\s*[({]/, reason: '继承 ViewModel' },
  { pattern: /:\s*(?:Component)?Activity\s*[({]/, reason: '继承 Activity' },
  { pattern: /:\s*Fragment\s*[({]/, reason: '继承 Fragment' },
];

interface ImportCounts {
  android: number;
  androidx: number;
  compose: number;
  google: number;
  dagger: number;
  coroutines: number;
  internal: number;
  otherExternal: number;
}

interface FileMetrics {
  file: string;
  loc: number;
  coupled: boolean;
  imports: ImportCounts;
  platformImports: number;
  ui: { value: boolean; reasons: string[]; uiPath: boolean };
  async: { suspendCount: number; flowCount: number; per100Loc: number };
  classification: Classification;
  reason: string;
  /** 旧 scan-candidates.mjs 的子串 UI 标记命中（仅用于解释 67 vs 71，不参与分类）。 */
  legacyScanUiMention: boolean;
}

type Classification = 'splittable-candidate' | 'boundary-only' | 'ui' | 'not-worth';

function classify(row: { loc: number; platformImports: number; imports: ImportCounts; ui: { value: boolean } }, minLines: number): { classification: Classification; reason: string } {
  if (row.loc < minLines) return { classification: 'not-worth', reason: '短于 --min-lines（' + row.loc + ' < ' + minLines + '）' };
  if (row.ui.value) return { classification: 'ui', reason: 'UI 标记命中（见 ui.reasons）' };
  if (row.platformImports > 0) return { classification: 'boundary-only', reason: '平台 import ' + row.platformImports + ' 条（android/androidx/google/dagger）' };
  if (row.imports.coroutines === 0) return { classification: 'not-worth', reason: '无协程耦合，拆分无增益' };
  if (row.imports.internal > MAX_INTERNAL_IMPORTS) {
    return { classification: 'not-worth', reason: '内部依赖 ' + row.imports.internal + ' > ' + MAX_INTERNAL_IMPORTS };
  }
  return { classification: 'splittable-candidate', reason: '仅协程耦合 + 依赖面窄 + 非 UI' };
}

function analyzeSource(rel: string, source: string, pattern: RegExp, projectRoot: string | null, minLines: number): FileMetrics {
  const loc = countLines(source);
  const importList = importsOf(source);
  const imports: ImportCounts = {
    android: 0, androidx: 0, compose: 0, google: 0, dagger: 0,
    coroutines: 0, internal: 0, otherExternal: 0,
  };
  for (const name of importList) {
    if (name.startsWith('android.')) imports.android++;
    if (name.startsWith('androidx.')) imports.androidx++;
    if (name.startsWith('androidx.compose.')) imports.compose++;
    if (name.startsWith('com.google.android.')) imports.google++;
    if (name.startsWith('dagger.')) imports.dagger++;
    if (name.startsWith('kotlinx.coroutines')) imports.coroutines++;
    if (projectRoot !== null && (name === projectRoot || name.startsWith(projectRoot + '.'))) imports.internal++;
    if (!name.startsWith('android.') && !name.startsWith('androidx.') &&
      !name.startsWith('com.google.android.') && !name.startsWith('dagger.') &&
      !name.startsWith('kotlinx.coroutines') && !name.startsWith('kotlin.') &&
      !(projectRoot !== null && (name === projectRoot || name.startsWith(projectRoot + '.')))) {
      imports.otherExternal++;
    }
  }
  const platformImports = imports.android + imports.androidx + imports.google + imports.dagger;
  const uiReasons: string[] = [];
  for (const prefix of UI_IMPORT_PREFIXES) {
    if (importList.some((name) => name === prefix || name.startsWith(prefix))) {
      uiReasons.push('import ' + prefix);
      break;
    }
  }
  for (const declaration of UI_DECLARATIONS) {
    if (declaration.pattern.test(source)) uiReasons.push(declaration.reason);
  }
  const uiPath = /(^|\/)(ui|compose)\//.test(rel);
  const legacyScanUiMention = /@Composable|:\s*ViewModel\s*\(|ViewModel |:\s*Activity|Activity\(|:\s*Fragment|Fragment\(|ComponentActivity|NavHostController|MutableState<|remember \{/.test(source);
  const suspendCount = (source.match(/\bsuspend\s+fun\b/g) ?? []).length;
  const flowCount = (source.match(/\b(?:Mutable)?(?:State|Shared)?Flow\s*<|\bflowOf\s*\(|\.collect\b/g) ?? []).length;
  const base = {
    loc,
    platformImports,
    imports,
    ui: { value: uiReasons.length > 0, reasons: uiReasons, uiPath },
  };
  const verdict = classify(base, minLines);
  return {
    file: rel,
    loc,
    coupled: pattern.test(source),
    imports,
    platformImports,
    ui: base.ui,
    async: {
      suspendCount,
      flowCount,
      per100Loc: loc === 0 ? 0 : Math.round(((suspendCount + flowCount) * 1000) / loc) / 10,
    },
    classification: verdict.classification,
    reason: verdict.reason,
    legacyScanUiMention,
  };
}

// ---------------------------------------------------------------- 漏斗

interface Funnel {
  scannedKotlinFiles: number;
  skippedTestSources: number;
  coupledFiles: number;
  coupledAtLeastMinLines: number;
  zeroPlatformImports: number;
  narrowDepsNonUi: number;
  zeroInternalImports: number;
  legacyPathUi: { narrowDepsNonUi: number; excludedOnlyByPath: number };
  legacyScanUi: { zeroPlatformImports: number; falsePositiveFiles: number };
}

function computeFunnel(files: FileMetrics[], scanned: number, skippedTestSources: number, minLines: number): Funnel {
  const coupled = files.filter((row) => row.coupled);
  const coupledBig = coupled.filter((row) => row.loc >= minLines);
  const zeroPlatform = coupledBig.filter((row) => row.platformImports === 0);
  const narrow = zeroPlatform.filter((row) => row.imports.internal <= MAX_INTERNAL_IMPORTS && !row.ui.value);
  const narrowLegacyPath = narrow.filter((row) => !row.ui.uiPath);
  const legacyFalsePositives = zeroPlatform.filter((row) => !row.ui.value && row.legacyScanUiMention).length;
  return {
    scannedKotlinFiles: scanned,
    skippedTestSources,
    coupledFiles: coupled.length,
    coupledAtLeastMinLines: coupledBig.length,
    zeroPlatformImports: zeroPlatform.length,
    narrowDepsNonUi: narrow.length,
    zeroInternalImports: zeroPlatform.filter((row) => row.imports.internal === 0).length,
    legacyPathUi: {
      narrowDepsNonUi: narrowLegacyPath.length,
      excludedOnlyByPath: narrow.length - narrowLegacyPath.length,
    },
    legacyScanUi: {
      zeroPlatformImports: zeroPlatform.length - legacyFalsePositives,
      falsePositiveFiles: legacyFalsePositives,
    },
  };
}

// ---------------------------------------------------------------- 成本排序（--closure-size）与 blocked 过滤（--verdict）

interface ClosureInfo {
  files: number | null;
  loc: number | null;
  error?: string;
}

interface BlockedModule {
  module: string;
  route: string;
  reason: string;
}

interface BlockedSkipped {
  file: string;
  loc: number;
  module: string;
  route: string;
  reason: string;
}

interface BlockedFilter {
  applied: boolean;
  verdict: string;
  blocks: BlockedModule[];
  skipped: BlockedSkipped[];
  reason?: string;
}

/** 读 detect-stack verdict，把 blockers 模块对应的候选标记出来（不静默丢弃）。 */
function loadBlockedFilter(verdictPathAbs: string, displayPath: string, candidates: FileMetrics[]): BlockedFilter {
  if (!existsSync(verdictPathAbs)) {
    return {
      applied: false,
      verdict: displayPath,
      blocks: [],
      skipped: [],
      reason: 'verdict 不存在（未做 blocked 过滤）：' + displayPath + '；可用 --verdict <path> 指定',
    };
  }
  let parsed: { blockers?: unknown; scope?: { modules?: unknown } };
  try {
    parsed = JSON.parse(readFileSync(verdictPathAbs, 'utf8')) as { blockers?: unknown; scope?: { modules?: unknown } };
  } catch (error) {
    return {
      applied: false,
      verdict: displayPath,
      blocks: [],
      skipped: [],
      reason: 'verdict 解析失败（' + (error as Error).message + '）：' + displayPath,
    };
  }
  const blockersRaw = Array.isArray(parsed.blockers) ? (parsed.blockers as Array<Record<string, unknown>>) : [];
  const modulesRaw = Array.isArray(parsed.scope?.modules) ? (parsed.scope?.modules as Array<Record<string, unknown>>) : [];
  const modulePath = (name: string): string => {
    const hit = modulesRaw.find((module) => module.name === name);
    const raw = typeof hit?.path === 'string' ? hit.path : name;
    const normalized = toPosix(raw).replace(/^\.\/+/, '').replace(/\/+$/, '');
    return normalized === '' ? '.' : normalized;
  };
  const blocks: BlockedModule[] = [];
  for (const raw of blockersRaw) {
    const moduleName = typeof raw.module === 'string' ? raw.module : null;
    if (moduleName === null) continue;
    const route = typeof raw.route === 'string' ? raw.route : 'unknown';
    const reason = typeof raw.reason === 'string' && raw.reason !== '' ? raw.reason : 'detect-stack 判定 ' + route;
    blocks.push({ module: moduleName, route, reason });
  }
  const skipped: BlockedSkipped[] = [];
  for (const row of candidates) {
    const hit = blocks.find((block) => {
      const prefix = modulePath(block.module);
      if (prefix === '.') return true;
      return row.file === prefix || row.file.startsWith(prefix + '/');
    });
    if (hit !== undefined) {
      skipped.push({ file: row.file, loc: row.loc, module: hit.module, route: hit.route, reason: hit.reason });
    }
  }
  const reason = blocks.length > 0 && skipped.length === 0
    ? 'verdict 有 ' + blocks.length + ' 个 blocker 模块，但没有候选落在这些模块下（检查 --root 与 verdict 的 root 是否一致）'
    : undefined;
  return { applied: true, verdict: displayPath, blocks, skipped, ...(reason !== undefined ? { reason } : {}) };
}

/**
 * 并发限流地为候选抽最小闭包（extract-closure --closure-mode minimal）。
 * CLI 门面是同步签名（process.exit(main(...))），所以并发池放在一个子进程驱动里：
 * 本进程 spawnSync 一次 node -e <driver>，driver 内部用 spawn 跑 N 个 extract-closure。
 */
function closureForCandidates(
  rootAbs: string,
  candidates: FileMetrics[],
): { map: Map<string, ClosureInfo>; elapsedMs: number } {
  const map = new Map<string, ClosureInfo>();
  if (candidates.length === 0) return { map, elapsedMs: 0 };
  const config = JSON.stringify({
    root: rootAbs,
    cli: EXTRACT_CLOSURE_CLI,
    entries: candidates.map((row) => row.file),
    concurrency: CLOSURE_CONCURRENCY,
    timeoutMs: CLOSURE_TIMEOUT_MS,
  });
  const driver = String.raw`
const { spawn } = require('node:child_process');
const cfg = JSON.parse(process.argv[1]);
const results = Object.create(null);
let cursor = 0;
const started = Date.now();
function run(entry) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cfg.cli, '--root', cfg.root, '--entry', entry, '--lang', 'jvm', '--closure-mode', 'minimal', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ files: null, loc: null, error: 'timeout ' + cfg.timeoutMs + 'ms' }); }, cfg.timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ files: null, loc: null, error: 'spawn: ' + e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { resolve({ files: null, loc: null, error: 'exit ' + code + ': ' + err.trim().slice(-200) }); return; }
      try {
        const parsed = JSON.parse(out);
        const list = Array.isArray(parsed.files) ? parsed.files : [];
        resolve({ files: list.length, loc: list.reduce((sum, row) => sum + (Number(row.loc) || 0), 0) });
      } catch (e) { resolve({ files: null, loc: null, error: 'parse: ' + e.message }); }
    });
  });
}
(async () => {
  const workers = Array.from({ length: Math.min(cfg.concurrency, cfg.entries.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= cfg.entries.length) return;
      const entry = cfg.entries[index];
      results[entry] = await run(entry);
    }
  });
  await Promise.all(workers);
  process.stdout.write(JSON.stringify({ entries: results, elapsedMs: Date.now() - started }));
})().catch((error) => { process.stderr.write(String(error && error.message ? error.message : error)); process.exit(1); });
`;
  const budget = CLOSURE_TIMEOUT_MS * Math.ceil(candidates.length / CLOSURE_CONCURRENCY) + 60000;
  const started = Date.now();
  const result = spawnSync(process.execPath, ['-e', driver, config], { encoding: 'utf8', timeout: budget, maxBuffer: 32 * 1024 * 1024 });
  const elapsedMs = Date.now() - started;
  if (result.status !== 0) {
    for (const row of candidates) {
      map.set(row.file, { files: null, loc: null, error: 'driver exit ' + String(result.status) + '：' + (result.stderr ?? '').trim().slice(0, 300) });
    }
    return { map, elapsedMs };
  }
  try {
    const parsed = JSON.parse(result.stdout) as { entries?: Record<string, ClosureInfo>; elapsedMs?: number };
    for (const row of candidates) {
      const info = parsed.entries?.[row.file];
      map.set(row.file, info !== undefined && (typeof info.files === 'number' || info.error !== undefined)
        ? info
        : { files: null, loc: null, error: 'driver 未返回该 entry' });
    }
    return { map, elapsedMs: parsed.elapsedMs ?? elapsedMs };
  } catch (error) {
    for (const row of candidates) {
      map.set(row.file, { files: null, loc: null, error: 'driver JSON 解析失败：' + (error as Error).message });
    }
    return { map, elapsedMs };
  }
}

/** 默认按 loc 排；开启 --closure-size 后按 closureLoc 升序（失败项排末尾，再退回 loc）。 */
function sortCandidates(rows: FileMetrics[], closure: Map<string, ClosureInfo> | null): FileMetrics[] {
  if (closure === null) return rows.slice().sort(compareCandidates);
  return rows.slice().sort((left, right) => {
    const leftClosure = closure.get(left.file);
    const rightClosure = closure.get(right.file);
    const leftLoc = leftClosure?.loc ?? Number.POSITIVE_INFINITY;
    const rightLoc = rightClosure?.loc ?? Number.POSITIVE_INFINITY;
    if (leftLoc !== rightLoc) return leftLoc - rightLoc;
    const leftFiles = leftClosure?.files ?? Number.POSITIVE_INFINITY;
    const rightFiles = rightClosure?.files ?? Number.POSITIVE_INFINITY;
    if (leftFiles !== rightFiles) return leftFiles - rightFiles;
    return compareCandidates(left, right);
  });
}

function candidateRows(
  files: FileMetrics[],
  minLines: number,
  blocked: BlockedFilter | null,
  closure: Map<string, ClosureInfo> | null,
): FileMetrics[] {
  const base = files
    .filter((row) => row.coupled && row.loc >= minLines && row.classification === 'splittable-candidate')
    .sort(compareCandidates);
  const visible = blocked !== null && blocked.skipped.length > 0
    ? base.filter((row) => !blocked.skipped.some((skip) => skip.file === row.file))
    : base;
  return sortCandidates(visible, closure);
}

function sortBasis(closure: Map<string, ClosureInfo> | null): string[] {
  return closure === null
    ? ['loc:desc', 'internal-imports:asc', 'suspend+flow:asc', 'path:asc']
    : ['closureLoc:asc', 'closureFiles:asc', 'loc:desc', 'path:asc'];
}

// ---------------------------------------------------------------- 报告

function compareCandidates(left: FileMetrics, right: FileMetrics): number {
  if (left.loc !== right.loc) return right.loc - left.loc;
  if (left.imports.internal !== right.imports.internal) return left.imports.internal - right.imports.internal;
  const leftAsync = left.async.suspendCount + left.async.flowCount;
  const rightAsync = right.async.suspendCount + right.async.flowCount;
  if (leftAsync !== rightAsync) return leftAsync - rightAsync;
  return left.file < right.file ? -1 : left.file > right.file ? 1 : 0;
}

function buildPayload(
  files: FileMetrics[],
  funnel: Funnel,
  minLines: number,
  top: number,
  skippedByPolicy: ReturnType<PolicyStats['toJSON']>,
  gitignoreRoots: string[],
  gitignoreWarnings: string[],
  closure: { map: Map<string, ClosureInfo>; elapsedMs: number } | null = null,
  blocked: BlockedFilter | null = null,
): Record<string, unknown> {
  const coupledBig = files.filter((row) => row.coupled && row.loc >= minLines);
  const closureMap = closure === null ? null : closure.map;
  const candidates = candidateRows(files, minLines, blocked, closureMap);
  const byClass: Record<Classification, number> = {
    'splittable-candidate': 0,
    'boundary-only': 0,
    ui: 0,
    'not-worth': 0,
  };
  for (const row of coupledBig) byClass[row.classification]++;
  const excludedShort = files
    .filter((row) => row.coupled && row.loc < minLines)
    .sort((left, right) => (left.file < right.file ? -1 : left.file > right.file ? 1 : 0))
    .map((row) => ({ file: row.file, loc: row.loc, reason: row.reason }));
  return {
    tool: TOOL,
    version: VERSION,
    root: '.',
    minLines,
    top,
    sort: sortBasis(closureMap),
    closure: closure === null
      ? { enabled: false }
      : {
        enabled: true,
        extractor: 'extract-closure',
        mode: 'minimal',
        concurrency: CLOSURE_CONCURRENCY,
        elapsedMs: closure.elapsedMs,
        failures: [...closure.map.entries()].filter(([, info]) => info.error !== undefined).map(([entry, info]) => ({ file: entry, error: info.error })),
        entries: candidates.map((row) => ({ file: row.file, closureFiles: closure.map.get(row.file)?.files ?? null, closureLoc: closure.map.get(row.file)?.loc ?? null })),
      },
    blockedFilter: blocked ?? { applied: false, verdict: '', blocks: [], skipped: [], reason: '未启用' },
    blockedSkipped: blocked === null ? [] : blocked.skipped,
    funnel,
    counts: {
      coupledAtLeastMinLines: coupledBig.length,
      splittableCandidates: candidates.length,
      blockedSkipped: blocked === null ? 0 : blocked.skipped.length,
      byClass,
    },
    top: candidates.slice(0, top).map((row) => publicRow(row, closureMap)),
    candidates: candidates.map((row) => publicRow(row, closureMap)),
    excludedShort,
    skippedByPolicy,
    gitignoreRoots,
    gitignoreWarnings,
    notes: [
      '路径都相对 --root；无时间戳/绝对路径，同输入两次输出逐字节相同。',
      'LOC 用物理行数（split 换行后去掉末尾空行），coupled = 命中 adapters/languages.json#jvm.platformPatterns。',
      'compose import 计入 androidx，也单列 compose（platformImports 只算 android/androidx/google/dagger，不重复加 compose）。',
      'internal import = 以项目主包前缀（多数文件的 package 前三段）开头的 import；kotlin.* 不算 otherExternal。',
      'UI 判定看 import 与声明（ViewModel/Activity/Fragment/Composable/RecyclerView…）；uiPath（/ui/、/compose/ 目录）单列但不参与分类，防止误杀 ui/ 下的纯逻辑文件。',
      '旧口径对照：out/boundary-pilot 的 67 = 本工具 zeroPlatformImports 71 减去 4 个把注释里出现 “ViewModel ” 误判为 UI 的文件（scan-candidates.mjs 的字符串启发式）；32 = 本工具 narrowDepsNonUi 35 减去 3 个仅因位于 ui/ 目录被排除的纯逻辑文件（aggregate.mjs 的路径启发式，其中包含已拆成功的 WholeBookPageCoordinator）。',
      'legacyPathUi 给出旧路径启发式下的窄依赖计数（narrowDepsNonUiPath）与被路径单独排除的文件数。',
      'legacyScanUi 给出旧 scan-candidates.mjs 子串 UI 启发式下的 zero-platform 计数（71 - 4 = 67）与误判文件数。',
      '--root 建议指向被移植模块的生产源集（如 legado 的 app/src/main/java）；扫整个仓库会把其他模块（modules/rhino、baselineProfile）和测试源集算进漏斗，数字会变大。',
      closureMap === null
        ? '排序：按 loc 降序，非成本顺序；要按闭包成本排产请加 --closure-size（按 closureLoc 升序）。'
        : '排序：按最小闭包 closureLoc 升序（extract-closure --closure-mode minimal，并发 ' + CLOSURE_CONCURRENCY + '；失败项排末尾）。',
      blocked === null || !blocked.applied
        ? 'blocked 过滤未启用：' + (blocked?.reason ?? '未提供 verdict')
        : 'blocked 过滤：verdict ' + blocked.verdict + ' 中 ' + blocked.blocks.length + ' 个 blocker 模块，跳过 ' + blocked.skipped.length + ' 个候选（见 blockedSkipped）。',
      ...(blocked !== null && blocked.reason !== undefined ? ['blocked 提示：' + blocked.reason] : []),
    ],
  };
}

function publicRow(row: FileMetrics, closure: Map<string, ClosureInfo> | null = null): Record<string, unknown> {
  const info = closure === null ? undefined : closure.get(row.file);
  return {
    file: row.file,
    loc: row.loc,
    ...(closure === null ? {} : {
      closureFiles: info?.files ?? null,
      closureLoc: info?.loc ?? null,
      ...(info?.error !== undefined ? { closureError: info.error } : {}),
    }),
    imports: row.imports,
    platformImports: row.platformImports,
    ui: { value: row.ui.value, reasons: row.ui.reasons, uiPath: row.ui.uiPath },
    async: row.async,
    classification: row.classification,
    reason: row.reason,
  };
}

function renderMarkdown(
  files: FileMetrics[],
  funnel: Funnel,
  minLines: number,
  top: number,
  closure: { map: Map<string, ClosureInfo>; elapsedMs: number } | null = null,
  blocked: BlockedFilter | null = null,
): string {
  const closureMap = closure === null ? null : closure.map;
  const coupledBig = files.filter((row) => row.coupled && row.loc >= minLines);
  const candidates = candidateRows(files, minLines, blocked, closureMap);
  const byClass: Record<Classification, number> = {
    'splittable-candidate': 0,
    'boundary-only': 0,
    ui: 0,
    'not-worth': 0,
  };
  for (const row of coupledBig) byClass[row.classification]++;
  const lines: string[] = [];
  lines.push('# 低 API 文件边界拆分分诊');
  lines.push('');
  lines.push('工具：' + TOOL + ' v' + VERSION + '。root：.；最小行数：' + minLines + '；候选 top ' + top + '。');
  lines.push(closureMap === null
    ? '排序：LOC 降序（非成本顺序；加 --closure-size 改按 closureLoc 升序）。'
    : '排序：最小闭包 closureLoc 升序（extract-closure --closure-mode minimal，并发 ' + CLOSURE_CONCURRENCY + '，用时 ' + closure?.elapsedMs + 'ms）。');
  lines.push('');
  lines.push('## 漏斗');
  lines.push('');
  lines.push('| 阶段 | 文件数 |');
  lines.push('| --- | ---: |');
  lines.push('| 扫描 .kt（跳过 test/androidTest） | ' + funnel.scannedKotlinFiles + ' |');
  lines.push('| coupled（命中 jvm platformPatterns） | ' + funnel.coupledFiles + ' |');
  lines.push('| coupled 且 ≥ ' + minLines + ' 行 | ' + funnel.coupledAtLeastMinLines + ' |');
  lines.push('| 0 平台 import | ' + funnel.zeroPlatformImports + ' |');
  lines.push('| 窄依赖（internal ≤ ' + MAX_INTERNAL_IMPORTS + '）且非 UI | ' + funnel.narrowDepsNonUi + ' |');
  lines.push('| 其中 0 internal import | ' + funnel.zeroInternalImports + ' |');
  lines.push('');
  const shortCoupled = files.filter((row) => row.coupled && row.loc < minLines);
  if (shortCoupled.length > 0) {
    lines.push('coupled 但短于 ' + minLines + ' 行（不参与分类与候选）：' + shortCoupled.length + ' 个。');
    lines.push('');
  }
  lines.push('旧口径对照：路径 UI 启发式下“窄依赖且非 UI”为 ' + funnel.legacyPathUi.narrowDepsNonUi +
    '（' + funnel.legacyPathUi.excludedOnlyByPath + ' 个纯逻辑文件仅因位于 ui/ 目录被排除）。');
  lines.push('task-52 的 67 = 71 - ' + funnel.legacyScanUi.falsePositiveFiles +
    ' 个被字符串启发式误判的“注释里出现 ViewModel ”文件；本工具用 import/声明判定，对应 ' + funnel.zeroPlatformImports + '。');
  lines.push('');
  lines.push('## 分类计数（coupled 且 ≥ ' + minLines + ' 行）');
  lines.push('');
  lines.push('| 分类 | 文件数 |');
  lines.push('| --- | ---: |');
  lines.push('| splittable-candidate | ' + byClass['splittable-candidate'] + ' |');
  lines.push('| boundary-only | ' + byClass['boundary-only'] + ' |');
  lines.push('| ui | ' + byClass.ui + ' |');
  lines.push('| not-worth | ' + byClass['not-worth'] + ' |');
  lines.push('');
  lines.push('## 候选 top ' + top + '（排序：' + (closureMap === null
    ? 'LOC 降序 → 内部依赖升序 → suspend+Flow 升序 → 路径'
    : 'closureLoc 升序 → closureFiles 升序 → LOC 降序 → 路径') + '）');
  lines.push('');
  if (closureMap === null) {
    lines.push('| # | 文件 | LOC | 协程 import | 内部依赖 | suspend | Flow |');
    lines.push('| ---: | --- | ---: | ---: | ---: | ---: | ---: |');
    candidates.slice(0, top).forEach((row, index) => {
      lines.push('| ' + (index + 1) + ' | ' + row.file + ' | ' + row.loc + ' | ' + row.imports.coroutines +
        ' | ' + row.imports.internal + ' | ' + row.async.suspendCount + ' | ' + row.async.flowCount + ' |');
    });
  } else {
    lines.push('| # | 文件 | LOC | closureFiles | closureLoc | 协程 import | 内部依赖 |');
    lines.push('| ---: | --- | ---: | ---: | ---: | ---: | ---: |');
    candidates.slice(0, top).forEach((row, index) => {
      const info = closureMap.get(row.file);
      const filesText = info?.files === null || info?.files === undefined ? '失败' : String(info.files);
      const locText = info?.loc === null || info?.loc === undefined ? '失败' : String(info.loc);
      lines.push('| ' + (index + 1) + ' | ' + row.file + ' | ' + row.loc + ' | ' + filesText + ' | ' + locText +
        ' | ' + row.imports.coroutines + ' | ' + row.imports.internal + ' |');
    });
  }
  lines.push('');
  lines.push('## blocked（detect-stack verdict）');
  lines.push('');
  if (blocked === null || !blocked.applied) {
    lines.push('未启用：' + (blocked?.reason ?? '未提供 verdict'));
  } else if (blocked.blocks.length === 0) {
    lines.push('verdict ' + blocked.verdict + ' 没有 blockers。');
  } else {
    lines.push('blocker 模块：' + blocked.blocks.map((block) => block.module + ' → ' + block.route).join('；'));
    lines.push('');
    lines.push('已跳过 ' + blocked.skipped.length + ' 个候选（blockedSkipped）：');
    lines.push('');
    for (const skip of blocked.skipped) {
      lines.push('- ' + skip.file + '（' + skip.module + ' = ' + skip.route + '；' + skip.reason + '）');
    }
    if (blocked.skipped.length === 0) lines.push('- （无候选落在这些模块下，检查 --root 与 verdict root 是否一致）');
  }
  lines.push('');
  lines.push('## 复跑');
  lines.push('');
  lines.push('    apk2hap triage-boundary --root <源码根目录> --md');
  lines.push('    apk2hap triage-boundary --root <源码根目录> --json --out triage.json');
  lines.push('');
  lines.push('源码树：node cli/triage-boundary.ts …（参数同上）');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- main

function main(argv: string[]): number {
  const parsed = parseArgs(argv);
  if (parsed.error !== undefined) failUsage(parsed.error);
  const args = parsed.args as Args;
  if (args.help) {
    process.stdout.write(USAGE.join('\n') + '\n');
    return EXIT_OK;
  }
  const root = resolve(args.root);
  let files: string[];
  let skippedTestSources: number;
  let skippedByPolicy: ReturnType<PolicyStats['toJSON']> = { hidden: 0, deny: 0, gitignore: 0, scope: 0, total: 0 };
  let gitignoreRoots: string[] = [];
  let gitignoreWarnings: string[] = [];
  try {
    const listed = listKotlinFiles(root, args.ignoreGitignore, args.gitignoreRoot);
    files = listed.files;
    skippedTestSources = listed.skippedTestSources;
    skippedByPolicy = listed.skippedByPolicy;
    gitignoreRoots = listed.gitignoreRoots;
    gitignoreWarnings = listed.gitignoreWarnings;
  } catch (error) {
    process.stderr.write('错误：无法读取 --root：' + args.root + '（' + (error as Error).message + '）\n');
    return EXIT_USAGE;
  }
  const pattern = new RegExp(loadJvmPattern(), 'm');
  const sources = files.map((rel) => ({ rel, text: readFileSync(join(root, rel), 'utf8') }));
  const projectRoot = projectPackageRoot(
    sources.map((entry) => packageNameOf(entry.text)).filter((name): name is string => name !== null),
  );
  const metrics = sources.map((entry) => analyzeSource(entry.rel, entry.text, pattern, projectRoot, args.minLines));
  const funnel = computeFunnel(metrics, files.length, skippedTestSources, args.minLines);
  // #8：与 detect-stack 结论对齐——blockers 模块的候选进 blockedSkipped，不静默丢弃
  const baseCandidates = metrics
    .filter((row) => row.coupled && row.loc >= args.minLines && row.classification === 'splittable-candidate')
    .sort(compareCandidates);
  const verdictDisplay = args.verdict ?? DEFAULT_VERDICT;
  const blocked = loadBlockedFilter(resolve(verdictDisplay), verdictDisplay, baseCandidates);
  if (!blocked.applied) process.stderr.write('提示：' + (blocked.reason ?? '未启用 blocked 过滤') + '\n');
  const remaining = blocked.skipped.length > 0
    ? baseCandidates.filter((row) => !blocked.skipped.some((skip) => skip.file === row.file))
    : baseCandidates;
  // #7：--closure-size 才抽最小闭包（并发限流），否则保持 loc 排序并显式声明非成本
  const closure = args.closureSize ? closureForCandidates(root, remaining) : null;
  const content = args.json
    ? JSON.stringify(buildPayload(metrics, funnel, args.minLines, args.top, skippedByPolicy, gitignoreRoots, gitignoreWarnings, closure, blocked), null, 2) + '\n'
    : args.md
      ? renderMarkdown(metrics, funnel, args.minLines, args.top, closure, blocked)
      : renderSummary(funnel, metrics, args.minLines, args.top, closure, blocked);
  if (args.out !== null) {
    const outPath = resolve(args.out);
    try {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, content, 'utf8');
    } catch (error) {
      process.stderr.write('错误：无法写入 --out：' + args.out + '（' + (error as Error).message + '）\n');
      return EXIT_RUNTIME;
    }
    return EXIT_OK;
  }
  process.stdout.write(content);
  return EXIT_OK;
}

function renderSummary(
  funnel: Funnel,
  files: FileMetrics[],
  minLines: number,
  top: number,
  closure: { map: Map<string, ClosureInfo>; elapsedMs: number } | null = null,
  blocked: BlockedFilter | null = null,
): string {
  const closureMap = closure === null ? null : closure.map;
  const candidates = candidateRows(files, minLines, blocked, closureMap);
  const lines: string[] = [];
  lines.push('扫描 ' + funnel.scannedKotlinFiles + ' 个 .kt（跳过测试源集 ' + funnel.skippedTestSources + ' 个）');
  lines.push('漏斗：coupled ' + funnel.coupledFiles + ' → coupled≥' + minLines + ' ' + funnel.coupledAtLeastMinLines +
    ' → 0 平台 import ' + funnel.zeroPlatformImports + ' → 窄依赖非 UI ' + funnel.narrowDepsNonUi +
    ' → 0 internal ' + funnel.zeroInternalImports);
  lines.push(closureMap === null
    ? '排序：按 loc 降序，非成本顺序（加 --closure-size 改按最小闭包 closureLoc 升序）'
    : '排序：按最小闭包 closureLoc 升序（extract-closure --closure-mode minimal，用时 ' + closure?.elapsedMs + 'ms）');
  if (blocked !== null && blocked.applied) {
    lines.push('blocked：verdict 命中 ' + blocked.blocks.length + ' 个 blocker 模块，跳过 ' + blocked.skipped.length + ' 个候选' +
      (blocked.skipped.length > 0 ? '（' + blocked.skipped.map((skip) => skip.file + ' ← ' + skip.module + '=' + skip.route).join('；') + '）' : ''));
  } else {
    lines.push('blocked：未启用（' + (blocked?.reason ?? '未提供 verdict') + '）');
  }
  lines.push('候选（top ' + top + '，共 ' + candidates.length + '）：');
  candidates.slice(0, top).forEach((row, index) => {
    const info = closureMap === null ? undefined : closureMap.get(row.file);
    const cost = closureMap === null ? '' : '  closureFiles=' + (info?.files ?? '失败') + ' closureLoc=' + (info?.loc ?? '失败');
    lines.push('  ' + String(index + 1).padStart(2, ' ') + '. ' + row.file +
      '  loc=' + row.loc + cost + ' coroutines=' + row.imports.coroutines + ' internal=' + row.imports.internal +
      ' suspend=' + row.async.suspendCount + ' flow=' + row.async.flowCount);
  });
  lines.push('用 --json 或 --md 拿完整结果。');
  return lines.join('\n') + '\n';
}

const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  process.exit(main(process.argv.slice(2)));
}

export { main, parseArgs, listKotlinFiles, analyzeSource, computeFunnel, buildPayload, renderMarkdown, compareCandidates, classify, projectPackageRoot };
