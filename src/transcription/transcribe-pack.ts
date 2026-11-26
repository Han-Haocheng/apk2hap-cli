#!/usr/bin/env node
/**
 * src/transcription/transcribe-pack.ts —— 语义转写任务包（agent 核心的确定性支撑）。
 *
 * 只做确定性抽取与模板化，不调用 LLM、不联网、不改上游源码：
 *   - 输入：源码切片 / closure 目录，或 --root + --entry（内部跑 extract-closure）；
 *   - 输出：<out>/transcription-task.json + <out>/prompt.md；
 *   - 任务包给 agent 的 edit plan：按符号/文件分 auto | agent | blocked；
 *       auto    = 模板/脚本可直接生成（枚举/typealias/interface 骨架/const/注解删除/API import 映射）；
 *       agent   = 必须 AI 的最小符号范围（agentSlots；只给签名/风险/规则，不要求读整文件）；
 *       blocked = 原因明确（JNI/动态反射/平台耦合文件/测试源集），agent 不应尝试；
 *   - 一个切片一个 batch；agent 只填 agentSlots，不按文件逐个探索。
 *
 * 用法：
 *   node cli/transcribe-pack.ts --closure <dir> [--lang jvm] [--out <dir>]
 *        [--fidelity-key <key>] [--golden <json>] [--rules <dir>] [--sdk <dir>]
 *        [--harmony-project <dir>] [--json | --md]
 *   node cli/transcribe-pack.ts --root <dir> --entry <file> [...同上]
 *   node cli/transcribe-pack.ts --help
 *
 * 退出码：0 = 成功；1 = 运行时失败（读源码/写文件/golden JSON 解析）；2 = 用法/参数错误。
 * 确定性：所有数组按 path/line/name/id 排序；内容不含时间戳/随机数；同输入两次逐字节相同。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  countLines, extractClosure, loadLangConfig, parseSource, scanProject, stripCommentsAndStrings,
} from '../closure/extract-closure.ts';
import { extractSignatures } from '../closure/pack-context.ts';

const TOOL = 'transcribe-pack';
const SCHEMA_VERSION = 1;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_RULES_DIR = join(repoRoot, 'rules');
const DEFAULT_OUT = join('out', 'transcription');

const USAGE = [
  '用法：',
  '  node cli/transcribe-pack.ts --closure <dir> [--lang jvm] [--out <dir>]',
  '       [--fidelity-key <key>] [--golden <json>] [--rules <dir>] [--sdk <dir>]',
  '       [--harmony-project <dir>] [--json | --md]',
  '  node cli/transcribe-pack.ts --root <dir> --entry <file> [...同上]',
  '  node cli/transcribe-pack.ts --help',
  '',
  '  --closure <dir>     源码切片/closure 目录（extract-closure --out 的产物，或任意纯源码目录）',
  '  --root <dir>        工程根；与 --entry 一起用，内部跑 extract-closure 得到 include/coupled/test',
  '  --entry <file>      入口文件（相对 --root 或绝对路径）',
  '  --out <dir>         任务包输出目录（默认 out/transcription；写 transcription-task.json + prompt.md）',
  '  --fidelity-key <k>  保真度用例 key（写进验收命令与任务包，不调用任何服务）',
  '  --golden <json>     golden 场景 JSON（顶层数组，元素含 scenario 字段；或对象）',
  '  --rules <dir>       ArkTS 规则目录（默认仓库 rules/；读 arkts-rules.json + android-equivalence.json）',
  '  --sdk <dir>         OpenHarmony SDK 路径（只记录/提示，不拷贝、不联网）',
  '  --harmony-project <dir> 鸿蒙工程目录（写进 lint/reach 验收命令；缺省用 <harmony-project> 占位）',
  '  --exclude <glob>    额外排除的文件/目录（可重复；glob 支持 *、**、?\'；不含 / 时也匹配 basename）',
  '  --include-harness   关闭 harness 类文件的默认排除（判定表见下）',
  '  harness 判定（basename，默认排除，不进转写面）：Main.kt / Main.java / *Harness*.kt / *Harness*.java / *replay*',
  '  --json              stdout 输出任务包 JSON（与 transcription-task.json 一致）',
  '  --md                stdout 输出 prompt.md',
  '  --help, -h          显示本帮助',
  '',
  '任务包内容：文件/符号/签名、Kotlin/Java 语义风险、Android API 到 Harmony 映射、ArkTS 规则、',
  'golden 场景、验收命令（fidelity/lint/reach）、manualPoints（agent 待办）、token 预算、',
  'editPlan（auto/agent/blocked 分类 + agentSlots + 批次）。',
  '',
  '退出码：0 成功；1 运行时失败；2 用法/参数错误',
].join('\n');

class UsageError extends Error {}
class RuntimeFailure extends Error {}

// ---------------------------------------------------------------- 风险定义

interface RiskDef {
  id: string;
  severity: 'high' | 'medium' | 'low';
  note: string;
  blocked?: string;
  test: (masked: string) => boolean;
}

const RISK_DEFS: RiskDef[] = [
  { id: 'kotlin-nullability', severity: 'high', note: '可空类型 / !! / 安全调用 / 默认值：ArkTS 严格空安全语义不同，必须显式判空', test: (masked) => /!!|\?\.|\?:|\?[,)>\]\s]/.test(masked) || /\blateinit\b/.test(masked) },
  { id: 'kotlin-exceptions', severity: 'medium', note: 'try/catch/finally/throw：ArkTS 异常传播与 catch 类型不同，需要显式转换', test: (masked) => /\b(try|catch|finally|throw)\b/.test(masked) },
  { id: 'kotlin-coroutines', severity: 'high', note: 'suspend/launch/withContext/async/Flow：ArkTS 用 Promise 或 @ohos.taskpool，取消/并发语义要重写', test: (masked) => /\b(suspend|launch|withContext|async|await|Flow|collect|Dispatchers|CoroutineScope|viewModelScope|lifecycleScope)\b/.test(masked) },
  { id: 'kotlin-properties', severity: 'medium', note: '自定义 getter/setter/委托属性：ArkTS 没有属性访问器，需要改写 getX()/setX() 或普通字段', test: (masked) => /get\s*\(\)\s*=/.test(masked) || /set\s*\([^)]*\)\s*=/.test(masked) || /\bby\s+[A-Za-z_]/.test(masked) || /\blateinit\b/.test(masked) },
  { id: 'kotlin-operators', severity: 'medium', note: 'operator fun / 运算符重载：ArkTS 不支持运算符重载，调用点要改成显式方法', test: (masked) => /\boperator\s+fun\b/.test(masked) },
  { id: 'kotlin-data-class', severity: 'medium', note: 'data class 的 copy/equals/hashCode/componentN：ArkTS 只保留字段与构造器，语义要显式补', test: (masked) => /\bdata\s+class\b/.test(masked) },
  { id: 'kotlin-companion', severity: 'medium', note: 'companion object / @JvmStatic：ArkTS 用 static 方法或模块级函数', test: (masked) => /\bcompanion\s+object\b/.test(masked) },
  { id: 'kotlin-annotations', severity: 'low', note: 'JVM 注解（@JvmStatic/@JvmField/@Throws/@Synchronized/@Volatile/@Transient）：ArkTS 无对应，删除或改写', test: (masked) => /@(JvmStatic|JvmField|JvmOverloads|Throws|Synchronized|Volatile|Transient)\b/.test(masked) },
  { id: 'kotlin-sealed-when', severity: 'medium', note: 'sealed class / when 穷尽分支：ArkTS 用联合类型或 enum 分支，穷尽性要显式处理', test: (masked) => /\bsealed\s+(class|interface)\b|\bwhen\s*\(/.test(masked) },
  { id: 'kotlin-extension', severity: 'medium', note: '扩展函数：ArkTS 没有扩展函数，改成普通函数或并入类型', test: (masked) => /\bfun\s+[A-Za-z_][\w.<>?]*\.\w+\s*\(/.test(masked) },
  { id: 'kotlin-default-params', severity: 'medium', note: '默认参数/命名参数：ArkTS 需要重载或显式默认值', test: (masked) => /\bfun\b[^\n]*\([^)]*=[^)]*\)/.test(masked) },
  { id: 'kotlin-varargs', severity: 'low', note: 'vararg：ArkTS 用剩余参数 ...args', test: (masked) => /\bvararg\b/.test(masked) },
  { id: 'kotlin-generics', severity: 'low', note: '泛型变型/reified：ArkTS 泛型能力较弱，需要显式类型参数', test: (masked) => /\breified\b|<[^>]*\b(out|in)\b/.test(masked) },
  { id: 'java-interop', severity: 'medium', note: 'JVM/JDK 专有 API（System/Thread/synchronized/java.*/String.format）：ArkTS 需换 @ohos 或自实现', test: (masked) => /\b(System\.|Thread\b|synchronized\b|java\.|javax\.|String\.format|StringBuilder\b|Objects\.)/.test(masked) },
  { id: 'serialization', severity: 'medium', note: 'Serializable/Parcelable/Parcelize：ArkTS 用 JSON 或显式序列化', test: (masked) => /\b(Serializable|Parcelable|Parcelize|SerializedName)\b/.test(masked) },
  { id: 'reflection', severity: 'high', note: '反射（::class/javaClass/KClass）：ArkTS 反射受限，尽量改成显式分派', test: (masked) => /::class|javaClass|KClass|\.reflect\b|getDeclared(Method|Field)|isAccessible/.test(masked) },
  { id: 'reflection-dynamic', severity: 'high', blocked: '动态反射（Class.forName / getDeclaredMethod / isAccessible）：ArkTS 无等价能力，需改设计（显式注册表）', test: (masked) => /Class\.forName|getDeclared(Method|Field)|isAccessible/.test(masked) },
  { id: 'jni-native', severity: 'high', blocked: 'JNI/native（external fun / System.loadLibrary）：ArkTS 无 JNI，必须走 NAPI 重写或放弃', test: (masked) => /\bexternal\s+fun\b|\bSystem\.loadLibrary\b|\bnative\s+fun\b/.test(masked) },
];

const TAG_RULE_IDS: Record<string, string[]> = {
  'kotlin-annotations': ['arkts-no-untyped-obj-literals'],
  'kotlin-data-class': ['arkts-unique-names', 'arkts-no-untyped-obj-literals'],
  'kotlin-sealed-when': ['arkts-no-untyped-obj-literals'],
  'kotlin-generics': ['arkts-no-any-unknown'],
  'java-interop': ['arkts-no-any-unknown'],
  'reflection': ['reflect-apply', 'arkts-no-any-unknown'],
  'reflection-dynamic': ['reflect-apply', 'arkts-no-any-unknown'],
  'jni-native': ['arkts-no-any-unknown'],
  'serialization': ['arkts-no-untyped-obj-literals'],
};
const ALWAYS_RULE_IDS = ['arkts-no-any-unknown', 'arkts-unique-names', 'arkts-no-untyped-obj-literals'];

/** C1 import-annotation（P0）：只删纯编译期注解 import；Room/JDK 不在 allowlist，混入即 residual。 */
const ANNOTATION_IMPORT_ALLOWLIST = new Set([
  'androidx.annotation.Keep',
  'androidx.annotation.NonNull',
  'androidx.annotation.Nullable',
  'androidx.annotation.IntDef',
  'androidx.annotation.Retention',
  'androidx.annotation.Target',
  'androidx.compose.runtime.Stable',
  'androidx.compose.runtime.Immutable',
]);

/**
 * 「可移除注解」的显式标记（P0 补充）：映射/manualRules 的 note 里写明「可移除」（例如
 * 「标注可移除：ProGuard 保活语义在 ArkTS 侧无对应，直接删 import 即可」）时，该注解 import
 * 仍走 C1 自动删除，而不是因为「查到了映射」就退化成人工点。
 *
 * 为什么需要显式标记：注解 import 能否删除是注解语义（编译期无副作用）决定的，不能靠
 * 「规则表里查不到」这个隐式条件来推断；一旦补了同名映射，隐式条件就会让自动删除失效。
 * 已在 ANNOTATION_IMPORT_ALLOWLIST 里的注解不需要再写标记。
 *
 * 与 rules 侧的约定：marker 的规范前缀是「可移除：」（rules/api-mapping.md 的 manual 节正按
 * 该前缀规范化，例如「可移除：ProGuard 保活语义在 ArkTS 侧无对应，直接删 import 即可」）；
 * 读取侧用「包含 可移除」判断，天然兼容带前缀的写法，也兼容历史的「标注可移除：…」。
 */
const REMOVABLE_ANNOTATION_NOTE = '可移除';

/** import 级命中能否按「编译期注解直接删 import」自动处理。 */
function isRemovableAnnotationImport(api: ApiHit): boolean {
  if (api.status === 'mapped') return false;
  if (ANNOTATION_IMPORT_ALLOWLIST.has(api.api)) return true;
  return api.status === 'manual' && api.note.includes(REMOVABLE_ANNOTATION_NOTE);
}

// ---------------------------------------------------------------- 类型

interface SourceSymbol {
  name: string;
  kind: string;
  visibility: 'public' | 'private';
  line: number;
  endLine: number;
  lineCount: number;
  signature: string;
  memberSignatures: string[];
}

interface RiskHit {
  id: string;
  severity: 'high' | 'medium' | 'low';
  file: string;
  symbol: string | null;
  line: number;
  evidence: string;
  note: string;
  blocked: boolean;
  blockedReason: string | null;
  rules: string[];
}

interface ApiHit {
  file: string;
  line: number;
  api: string;
  harmony: string | null;
  confidence: string;
  note: string;
  symbol: string | null;
  /**
   * mapped=可机械替换：只有 kind=symbol|method 且 automation=measured|inferred 才成立；
   * manual=映射存在但必须人工：kind=none、kind=architecture（只给设计方向）、automation=manual-only；
   * unmapped=未收录。
   */
  status: 'mapped' | 'manual' | 'unmapped';
  kind: MappingKind | null;
  automation: MappingAutomation | null;
  deprecated: boolean;
}

interface AutoAction {
  id: string;
  symbol: string | null;
  kind: string;
  line: number;
  lines: number;
  template: string;
  target: string;
}

interface AgentSlot {
  id: string;
  file: string;
  symbol: string;
  kind: string;
  line: number;
  endLine: number;
  lineCount: number;
  signature: string;
  risks: string[];
  rules: string[];
  apis: string[];
  context: string;
  scaffold: string | null;
  acceptance: string[];
  tokenEstimate: number;
}

interface BlockedItem {
  file: string;
  symbol: string | null;
  kind: string;
  reason: string;
  line: number;
  lines: number;
}

interface FileEdit {
  path: string;
  role: 'include' | 'blocked';
  blockedReason: string | null;
  auto: AutoAction[];
  agent: AgentSlot[];
  blocked: BlockedItem[];
}

interface RuleRow {
  id: string;
  title: string;
  kind: string;
  severity: string;
  meaning: string;
  fix: string;
  source: string;
}

interface ManualPoint {
  id: string;
  kind: 'agent-slot' | 'blocked' | 'input';
  title: string;
  detail: string;
  files: string[];
  symbols: string[];
  slotId: string | null;
  rules: string[];
  severity: 'high' | 'medium' | 'low';
}

interface Acceptance {
  id: 'fidelity' | 'lint' | 'reach';
  command: string | null;
  expectedExit: number;
  status: 'ready' | 'pending-input';
  note: string;
}

interface TranscribePack {
  schemaVersion: number;
  tool: string;
  batchId: string;
  source: {
    mode: 'closure' | 'root-entry';
    lang: string;
    closureDir: string | null;
    root: string | null;
    entry: string | null;
    rulesDir: string;
    rulesGeneratedBy: string;
    sdk: string | null;
    harmonyProject: string | null;
    golden: string | null;
    fidelityKey: string | null;
  };
  summary: {
    files: number;
    includeFiles: number;
    blockedFiles: number;
    symbols: number;
    risks: number;
    androidApis: number;
    rules: number;
    manualPoints: number;
    auto: number;
    agent: number;
    blocked: number;
    agentSlots: number;
    autoLines: number;
    agentLines: number;
    blockedLines: number;
    /** 默认排除的 harness 类文件数（--include-harness 关闭） */
    harnessFiles: number;
    /** --exclude 显式排除的文件数 */
    excludedFiles: number;
  };
  files: {
    path: string;
    loc: number;
    package: string;
    role: 'include' | 'blocked';
    blockedReason: string | null;
    symbols: SourceSymbol[];
    risks: string[];
    androidApis: string[];
    edit: { auto: number; agent: number; blocked: number };
  }[];
  /** harness 类文件（默认不进转写面；单列供审计，不进入 files/slots） */
  harnessFiles: { path: string; pattern: string }[];
  /** --exclude 显式排除的文件（不进入 files/slots） */
  excludedFiles: { path: string; pattern: string }[];
  risks: RiskHit[];
  androidApis: ApiHit[];
  arktsRules: RuleRow[];
  golden: { path: string; scenarios: string[] } | null;
  acceptance: Acceptance[];
  manualPoints: ManualPoint[];
  editPlan: {
    batch: { id: string; instruction: string; slotIds: string[] };
    files: FileEdit[];
    counts: {
      auto: number; agent: number; blocked: number; agentSlots: number;
      autoLines: number; agentLines: number; blockedLines: number;
    };
  };
  warnings: string[];
  tokenBudget: {
    promptChars: number;
    promptTokens: number;
    taskJsonBytes: number;
    taskJsonTokens: number;
    agentSlotTokens: number;
    totalTokens: number;
  };
}

interface TranscribeOptions {
  closure: string | null;
  root: string | null;
  entry: string | null;
  lang: string;
  out: string;
  fidelityKey: string | null;
  golden: string | null;
  rulesDir: string;
  sdk: string | null;
  harmonyProject: string | null;
  /** --exclude <glob>（可重复）：显式排除的文件，命中即不进转写面 */
  exclude: string[];
  /** --include-harness：关闭 harness 类文件的默认排除 */
  includeHarness: boolean;
}

// ---------------------------------------------------------------- 基础工具

function readText(path: string, what: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new RuntimeFailure('读取' + what + '失败：' + path + '：' + (error as Error).message);
  }
}

function ensureDir(path: string): void {
  try {
    mkdirSync(path, { recursive: true });
  } catch (error) {
    throw new RuntimeFailure('创建目录失败：' + path + '：' + (error as Error).message);
  }
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function relativeTo(base: string, target: string): string {
  return relative(base, target).split(sep).join('/');
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

// ---------------------------------------------------------------- 规则 / 映射加载

interface RuleCatalog {
  rules: RuleRow[];
  rulesMissing: boolean;
  warnings: string[];
}

function loadRules(rulesDir: string): RuleCatalog {
  const rulesPath = join(rulesDir, 'arkts-rules.json');
  const warnings: string[] = [];
  if (!existsSync(rulesPath)) {
    warnings.push('rules-missing：未找到 ' + rulesPath + '（降级：arktsRules 为空；用 arkts-query --refresh 生成）');
    return { rules: [], rulesMissing: true, warnings };
  }
  try {
    const parsed = JSON.parse(stripBom(readText(rulesPath, '规则文件'))) as { rules?: unknown };
    const rows: RuleRow[] = [];
    if (Array.isArray(parsed.rules)) {
      for (const item of parsed.rules) {
        if (item === null || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        if (typeof row.id !== 'string') continue;
        rows.push({
          id: row.id,
          title: String(row.title ?? ''),
          kind: String(row.kind ?? 'rule'),
          severity: String(row.severity ?? ''),
          meaning: String(row.meaning ?? ''),
          fix: String(row.fix ?? ''),
          source: String(row.source ?? ''),
        });
      }
    }
    rows.sort((a, b) => a.id.localeCompare(b.id));
    return { rules: rows, rulesMissing: false, warnings };
  } catch (error) {
    warnings.push('rules-parse-failed：' + rulesPath + '（降级：arktsRules 为空）：' + (error as Error).message);
    return { rules: [], rulesMissing: true, warnings };
  }
}

type MappingKind = 'symbol' | 'method' | 'architecture' | 'none';
type MappingAutomation = 'measured' | 'inferred' | 'manual-only';

const MAPPING_KINDS: string[] = ['symbol', 'method', 'architecture', 'none'];
const MAPPING_AUTOMATIONS: string[] = ['measured', 'inferred', 'manual-only'];

function splitAlternatives(android: string): string[] {
  return android.split('/').map((part) => part.trim()).filter((part) => part.length > 0);
}

/** 未知 kind 仍按 symbol 兜底（消费方 fail-open，坏数据不能炸掉转写），但必须留一条可诊断的 warning。 */
function normalizeKind(value: unknown, warnings: string[]): MappingKind {
  if (typeof value === 'string' && MAPPING_KINDS.includes(value)) return value as MappingKind;
  warnings.push('android-mapping-kind-invalid：kind=' + (value === undefined ? '<缺失>' : JSON.stringify(value)) +
    '，按 symbol 兜底（无法识别的 kind 不参与分流）');
  return 'symbol';
}

/** 旧契约只有 confidence；缺失时按 inferred（保守：不当实测用）。 */
function normalizeAutomation(value: unknown, legacyConfidence: unknown): MappingAutomation {
  if (typeof value === 'string' && MAPPING_AUTOMATIONS.includes(value)) return value as MappingAutomation;
  if (legacyConfidence === 'measured') return 'measured';
  if (legacyConfidence === 'manual-only') return 'manual-only';
  return 'inferred';
}

interface MappingRow {
  android: string;
  alternatives: string[];
  harmony: string;
  kind: MappingKind;
  automation: MappingAutomation;
  note: string;
  source: string;
  deprecated: boolean;
  /** 内部约定（不是 api-mapping.md 的契约字段）：只给人工手写映射用，生成物不写；exact=只认全路径/短名相等，regex=android 当正则。 */
  match: 'default' | 'exact' | 'regex';
}

interface MappingCatalog {
  mappings: MappingRow[];
  warnings: string[];
}

/** 消费者侧只告警不失败：JSON 的 sourceSha256 与当前 api-mapping.md 不符时提示规则可能过期。
 *  md 缺失（只装 JSON 的旧部署）静默跳过，不当成异常。 */
function mappingStaleWarning(rulesDir: string, declared: string): string | null {
  const mappingMd = join(rulesDir, 'api-mapping.md');
  if (!existsSync(mappingMd)) return null;
  const actual = createHash('sha256').update(readFileSync(mappingMd, 'utf8'), 'utf8').digest('hex');
  if (declared === actual) return null;
  return 'android-mapping-stale：' + mappingMd + ':1 的 sha256 与 ' + join(rulesDir, 'android-equivalence.json') +
    ' 的 sourceSha256 不一致（' + (declared === '' ? '缺失' : declared) + ' ≠ ' + actual +
    '）：android 映射规则可能已过期，建议重跑 node cli/arkts-query.ts --refresh 重新生成';
}

function loadMappings(rulesDir: string): MappingCatalog {
  const path = join(rulesDir, 'android-equivalence.json');
  if (!existsSync(path)) {
    return { mappings: [], warnings: ['android-mapping-missing：未找到 ' + path + '（Android API 全部标 unmapped）'] };
  }
  try {
    const parsed = JSON.parse(stripBom(readText(path, 'Android 映射文件'))) as {
      schema?: unknown;
      mappings?: unknown;
      manualRules?: unknown;
    };
    const mappings: MappingRow[] = [];
    const warnings: string[] = [];
    const manualKeys = new Set<string>();
    // manualRules 先入：即使 mappings 里漏了 kind=none，也要落成人工类别，不允许被当成可用映射。
    if (Array.isArray(parsed.manualRules)) {
      for (const item of parsed.manualRules) {
        if (item === null || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        if (typeof row.android !== 'string' || row.android.trim() === '') continue;
        const android = row.android.trim();
        manualKeys.add(android);
        mappings.push({
          android,
          alternatives: splitAlternatives(android),
          harmony: '',
          kind: 'none',
          automation: 'manual-only',
          note: String(row.reason ?? row.note ?? ''),
          source: String(row.source ?? ''),
          deprecated: false,
          match: 'default',
        });
      }
    }
    if (Array.isArray(parsed.mappings)) {
      for (const item of parsed.mappings) {
        if (item === null || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        if (typeof row.android !== 'string') continue;
        const android = row.android;
        const kind = normalizeKind(row.kind, warnings);
        if (manualKeys.has(android)) {
          if (kind !== 'none') warnings.push('android-mapping-conflict：' + android + ' 同时出现在 mappings 与 manualRules（按 manualRules 记为人工）');
          continue;
        }
        if (kind === 'none') warnings.push('android-mapping-manual-missing：kind=none 的 ' + android + ' 未在 manualRules 登记');
        const match: MappingRow['match'] = row.match === 'regex' ? 'regex' : row.match === 'exact' ? 'exact' : 'default';
        if (match === 'regex') {
          // 非法正则不能抛未捕获异常：记 warning 后保留条目，匹配阶段降级为「永不命中」。
          try {
            new RegExp(android);
          } catch (error) {
            warnings.push('android-mapping-regex-invalid：' + android + '：' + (error as Error).message);
          }
        }
        mappings.push({
          android,
          alternatives: splitAlternatives(android),
          harmony: kind === 'none' ? '' : String(row.harmony ?? ''),
          kind,
          automation: normalizeAutomation(row.automation, row.confidence),
          note: String(row.note ?? ''),
          source: String(row.source ?? ''),
          deprecated: row.deprecated === true,
          match,
        });
      }
    }
    if (typeof parsed.schema === 'number' && parsed.schema !== 2) {
      warnings.push('android-mapping-schema：期望 schema 2，实际 ' + String(parsed.schema) + '（按兼容模式解析）');
    }
    const stale = mappingStaleWarning(rulesDir, typeof parsed.sourceSha256 === 'string' ? parsed.sourceSha256 : '');
    if (stale !== null) warnings.push(stale);
    mappings.sort((a, b) => a.android.localeCompare(b.android));
    return { mappings, warnings };
  } catch (error) {
    return { mappings: [], warnings: ['android-mapping-parse-failed：' + path + '：' + (error as Error).message] };
  }
}

// 匹配优先级：exact(4) > path 后缀(3) > simpleName(2) > method 调用形态(1)。
// method 级条目只在调用点扫源码，不参与 import 匹配，避免抢走 exact/path/simple 的命中。
const MATCH_RANK_EXACT = 4;
const MATCH_RANK_PATH = 3;
const MATCH_RANK_SIMPLE = 2;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function importMatchRank(mapping: MappingRow, importPath: string, simpleName: string): number {
  let best = 0;
  for (const alternative of mapping.alternatives) {
    const bare = alternative.replace(/^@/, '').trim();
    if (bare === '') continue;
    if (mapping.match === 'exact') {
      if (bare === importPath || bare === simpleName) best = Math.max(best, MATCH_RANK_EXACT);
      continue;
    }
    if (bare === importPath) best = Math.max(best, MATCH_RANK_EXACT);
    else if (bare.includes('.') && importPath.endsWith('.' + bare)) best = Math.max(best, MATCH_RANK_PATH);
    else if (!bare.includes('.') && simpleName === bare) best = Math.max(best, MATCH_RANK_SIMPLE);
  }
  return best;
}

/** 带调用形态（含 '(' / regex）的条目只在调用点匹配；裸符号即使 kind=method 仍按 import 的 simpleName 兜底。 */
function isCallShapeMapping(mapping: MappingRow): boolean {
  return mapping.match === 'regex' || mapping.android.includes('(');
}

function matchMappingRanked(importPath: string, mappings: MappingRow[]): { mapping: MappingRow; rank: number } | null {
  const simpleName = importPath.split('.').pop() ?? importPath;
  let best: { mapping: MappingRow; rank: number } | null = null;
  for (const mapping of mappings) {
    if (isCallShapeMapping(mapping)) continue;
    const rank = importMatchRank(mapping, importPath, simpleName);
    if (rank === 0) continue;
    if (best === null || rank > best.rank) best = { mapping, rank };
  }
  return best;
}

function matchMapping(importPath: string, mappings: MappingRow[]): MappingRow | null {
  return matchMappingRanked(importPath, mappings)?.mapping ?? null;
}

/**
 * 方法级条目：android 写成调用形态（如 Charset.forName("GBK")），参数不强制匹配，只锚定被调符号。
 * regex 维度是内部约定（非契约字段）；非法正则在 loadMappings 已记 android-mapping-regex-invalid，
 * 这里 catch 后返回 null 表示「永不命中」，不向调用方抛异常。
 */
function methodPattern(mapping: MappingRow): RegExp | null {
  if (mapping.match === 'regex') {
    try {
      return new RegExp(mapping.android);
    } catch {
      return null;
    }
  }
  const open = mapping.android.indexOf('(');
  const callee = (open >= 0 ? mapping.android.slice(0, open) : mapping.android).trim();
  if (callee === '') return null;
  return new RegExp('\\b' + escapeRegExp(callee) + '\\s*\\(');
}

// ---------------------------------------------------------------- 文件模型

interface SourceFileModel {
  rel: string;
  loc: number;
  packageName: string;
  imports: { path: string; line: number }[];
  symbols: SourceSymbol[];
  src: string;
  masked: string;
  role: 'include' | 'blocked';
  blockedReason: string | null;
}

function stripMask(src: string): string {
  const lines = src.split('\n');
  return lines.map((line) => {
    let out = '';
    let inString = false;
    let inChar = false;
    let escaped = false;
    for (let index = 0; index < line.length; index++) {
      const ch = line[index];
      if (escaped) { out += ' '; escaped = false; continue; }
      if (ch === '\\' && (inString || inChar)) { out += ' '; escaped = true; continue; }
      if (ch === '"' && !inChar) { inString = !inString; out += ' '; continue; }
      if (ch === "'" && !inString) { inChar = !inChar; out += ' '; continue; }
      if (inString || inChar) { out += ' '; continue; }
      if (ch === '/' && line[index + 1] === '/') { out += ' '.repeat(line.length - index); break; }
      out += ch;
    }
    return out;
  }).join('\n');
}

function collectSymbols(src: string, rel: string, cfg: ReturnType<typeof loadLangConfig>): SourceSymbol[] {
  const info = parseSource(rel, src, cfg, 'jvm');
  const signatures = extractSignatures(src, { members: false });
  const members = extractSignatures(src, { members: true });
  const sigByLine = new Map<number, string>();
  for (const signature of signatures) sigByLine.set(signature.line, signature.text);
  const topLines = new Set(signatures.map((signature) => signature.line));
  const decls = info.decls.slice().sort((a, b) => a.line - b.line);
  const symbols: SourceSymbol[] = [];
  for (let index = 0; index < decls.length; index++) {
    const decl = decls[index];
    const endLine = index + 1 < decls.length ? decls[index + 1].line - 1 : info.loc;
    if (!topLines.has(decl.line)) {
      // extractSignatures 只收 public；private 顶层声明也要进任务包（agent 需要转写逻辑）
      const raw = src.split('\n')[decl.line - 1] ?? '';
      symbols.push({
        name: decl.name, kind: decl.kind, visibility: decl.visibility,
        line: decl.line, endLine: Math.max(decl.line, endLine),
        lineCount: Math.max(1, endLine - decl.line + 1),
        signature: raw.trim().slice(0, 200), memberSignatures: [],
      });
      continue;
    }
    const memberSignatures = members
      .filter((signature) => signature.member && signature.line > decl.line && signature.line <= endLine)
      .map((signature) => signature.text);
    symbols.push({
      name: decl.name,
      kind: decl.kind,
      visibility: decl.visibility,
      line: decl.line,
      endLine: Math.max(decl.line, endLine),
      lineCount: Math.max(1, endLine - decl.line + 1),
      signature: sigByLine.get(decl.line) ?? decl.name,
      memberSignatures,
    });
  }
  return symbols;
}

// ---------------------------------------------------------------- 风险 / API

function detectRisks(file: SourceFileModel): RiskHit[] {
  const hits: RiskHit[] = [];
  const maskedLines = file.masked.split('\n');
  const originalLines = file.src.split('\n');
  for (let lineIndex = 0; lineIndex < maskedLines.length; lineIndex++) {
    const masked = maskedLines[lineIndex];
    if (masked.trim() === '') continue;
    for (const def of RISK_DEFS) {
      if (!def.test(masked)) continue;
      const line = lineIndex + 1;
      const symbol = file.symbols.find((item) => line >= item.line && line <= item.endLine) ?? null;
      hits.push({
        id: def.id,
        severity: def.severity,
        file: file.rel,
        symbol: symbol === null ? null : symbol.name,
        line,
        evidence: (originalLines[lineIndex] ?? '').trim().slice(0, 160),
        note: def.note,
        blocked: def.blocked !== undefined,
        blockedReason: def.blocked ?? null,
        rules: TAG_RULE_IDS[def.id] ?? [],
      });
    }
  }
  const seen = new Set<string>();
  return hits.filter((hit) => {
    const key = hit.id + '\u0000' + hit.file + '\u0000' + (hit.symbol ?? '') + '\u0000' + hit.line;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    return a.id.localeCompare(b.id);
  });
}

function classifyMapping(mapping: MappingRow): { status: 'mapped' | 'manual'; harmony: string | null; note: string } {
  // 槽位判定不能只看「有没有映射」：kind=architecture 给的是设计方向，kind=none / manual-only
  // 明确要求人工改写；只有 kind=symbol|method 且 automation=measured|inferred 才算可机械替换。
  const manual = mapping.kind === 'none' || mapping.kind === 'architecture' || mapping.automation === 'manual-only';
  const notes: string[] = [];
  if (mapping.kind === 'none') notes.push('kind=none：无直接对应，需人工迁移');
  else if (mapping.kind === 'architecture') notes.push('kind=architecture：只给设计方向，需人工改写');
  else if (mapping.automation === 'manual-only') notes.push('automation=manual-only：需人工迁移，不能按机械替换处理');
  if (mapping.deprecated) notes.push('deprecated：该映射已废弃，落地前需复核');
  if (mapping.note !== '') notes.push(mapping.note);
  return {
    status: manual ? 'manual' : 'mapped',
    harmony: mapping.kind === 'none' ? null : mapping.harmony,
    note: notes.join('；'),
  };
}

function detectApis(file: SourceFileModel, mappings: MappingRow[]): ApiHit[] {
  const hits: ApiHit[] = [];
  for (const imported of file.imports) {
    const mapping = matchMapping(imported.path, mappings);
    const isAndroid = /^(android|androidx|com\.google\.android|com\.android|com\.huawei\.)/.test(imported.path);
    const isJdk = /^(java|javax)\./.test(imported.path);
    if (!isAndroid && !isJdk && mapping === null) continue;
    let symbol: string | null = null;
    const simpleName = imported.path.split('.').pop() ?? '';
    if (simpleName !== '*' && simpleName.length > 0) {
      const usagePattern = new RegExp('\\b' + escapeRegExp(simpleName) + '\\b');
      const maskedLines = file.masked.split('\n');
      for (const candidate of file.symbols) {
        for (let line = candidate.line; line <= candidate.endLine; line++) {
          if (line === imported.line) continue;
          if (usagePattern.test(maskedLines[line - 1] ?? '')) { symbol = candidate.name; break; }
        }
        if (symbol !== null) break;
      }
    }
    if (mapping !== null) {
      const classified = classifyMapping(mapping);
      hits.push({
        file: file.rel, line: imported.line, api: imported.path, harmony: classified.harmony,
        confidence: mapping.automation, note: classified.note, symbol,
        status: classified.status, kind: mapping.kind, automation: mapping.automation, deprecated: mapping.deprecated,
      });
    } else {
      hits.push({
        file: file.rel, line: imported.line, api: imported.path, harmony: null,
        confidence: 'unmapped', note: '未命中 rules/android-equivalence.json 的实测映射；用 arkts-query --android <api> 查', symbol,
        status: 'unmapped', kind: null, automation: null, deprecated: false,
      });
    }
  }
  // 方法级条目：import 匹配不到，按调用形态扫原始源码行（跳过整行注释）。
  const methodEntries: { mapping: MappingRow; re: RegExp }[] = [];
  for (const mapping of mappings) {
    if (!isCallShapeMapping(mapping)) continue;
    const re = methodPattern(mapping);
    if (re !== null) methodEntries.push({ mapping, re });
  }
  if (methodEntries.length > 0) {
    const srcLines = file.src.split('\n');
    for (let index = 0; index < srcLines.length; index++) {
      const line = srcLines[index];
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      for (const entry of methodEntries) {
        if (!entry.re.test(line)) continue;
        const lineNo = index + 1;
        const classified = classifyMapping(entry.mapping);
        const owner = file.symbols.find((item) => lineNo >= item.line && lineNo <= item.endLine) ?? null;
        hits.push({
          file: file.rel, line: lineNo, api: entry.mapping.android, harmony: classified.harmony,
          confidence: entry.mapping.automation, note: classified.note,
          symbol: owner === null ? null : owner.name,
          status: classified.status, kind: entry.mapping.kind,
          automation: entry.mapping.automation, deprecated: entry.mapping.deprecated,
        });
      }
    }
  }
  return hits
    .sort((a, b) => (a.file !== b.file ? a.file.localeCompare(b.file) : a.line - b.line || a.api.localeCompare(b.api)))
    .filter((hit, index, list) => index === 0 || list[index - 1].file !== hit.file || list[index - 1].api !== hit.api);
}

// ---------------------------------------------------------------- 类型映射 / auto 模板

/**
 * 按顶层逗号切分函数类型参数：只有 () 与 <> 嵌套深度为 0 的逗号才是参数分隔符。
 * 否则 `(Map<String, Int>) -> Unit` 会被裸 split(',') 撕成两个参数（P2 边界）。
 */
function splitTopLevelParams(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let cursor = 0; cursor < text.length; cursor++) {
    const ch = text[cursor];
    if (ch === '(' || ch === '<') depth++;
    else if (ch === ')') depth = depth > 0 ? depth - 1 : 0;
    // 箭头 -> 与 => 的 '>' 不是泛型闭合
    else if (ch === '>' && text[cursor - 1] !== '=' && text[cursor - 1] !== '-') depth = depth > 0 ? depth - 1 : 0;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, cursor));
      start = cursor + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function mapFunctionTypes(text: string): string {
  let out = text;
  // 每轮改写可识别的函数类型；嵌套/成组括号需要下探，上限比旧实现宽松。
  for (let guard = 0; guard < 16; guard++) {
    let changed = false;
    let index = 0;
    while (index < out.length) {
      if (out[index] !== '(') { index++; continue; }
      let depth = 0;
      let close = -1;
      for (let cursor = index; cursor < out.length; cursor++) {
        if (out[cursor] === '(') depth++;
        else if (out[cursor] === ')') {
          depth--;
          if (depth === 0) { close = cursor; break; }
        }
      }
      if (close < 0) break;
      const arrow = /^\s*->\s*/.exec(out.slice(close + 1));
      // 成组括号（其后不是 ->）内部仍可能有函数类型：下探一个字符，不能整组跳过。
      // 旧实现整组跳过导致 ((Int) -> Unit)、(() -> Unit)? 泄漏裸 ->（P3-D1）。
      if (arrow === null) { index++; continue; }
      // 带接收者函数类型 A.() -> R / A.(B) -> R：接收者类型紧贴在 ( 前（P3-D2）。
      const receiver = /([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:<[^<>]*>)?)\s*\.\s*$/.exec(out.slice(0, index));
      const receiverType = receiver === null ? null : receiver[1];
      const receiverStart = receiver === null ? index : index - receiver[0].length;
      const retStart = close + 1 + arrow[0].length;
      const ret = readTypeExpr(out, retStart);
      if (ret === null) { index++; continue; }
      const params = mapFunctionTypes(out.slice(index + 1, close)).trim();
      // (Unit) -> R 在 Kotlin 里等价于无参；p0: void 不是合法 ArkTS（P3-D2）。
      const parts = (params === '' ? [] : splitTopLevelParams(params).map((part) => part.trim()))
        .filter((part) => part !== '' && part !== 'Unit' && part !== 'Unit?');
      const mappedParams: string[] = [];
      if (receiverType !== null) mappedParams.push('receiver: ' + receiverType);
      for (let position = 0; position < parts.length; position++) {
        const part = parts[position];
        mappedParams.push(/^\w+\s*:/.test(part) ? part : 'p' + position + ': ' + part);
      }
      const replacement = '(' + mappedParams.join(', ') + ') => ' + mapFunctionTypes(ret);
      out = out.slice(0, receiverStart) + replacement + out.slice(retStart + ret.length);
      changed = true;
      index = receiverStart + replacement.length;
    }
    if (!changed) break;
  }
  return out;
}

/**
 * 读取一个完整类型表达式：()、[]、<> 配平，遇顶层逗号或外层闭合符停止。
 * 与旧的 /^[^,)]+/ 相比，(A) -> (B, C) -> R 的返回类型不会被括号/逗号截断（P3-D1）。
 */
function readTypeExpr(text: string, start: number): string | null {
  let cursor = start;
  while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
  const from = cursor;
  let round = 0;
  let square = 0;
  let angle = 0;
  while (cursor < text.length) {
    const ch = text[cursor];
    if (ch === '(') round++;
    else if (ch === ')') {
      if (round === 0) break;
      round--;
    } else if (ch === '[') square++;
    else if (ch === ']') {
      if (square === 0) break;
      square--;
    } else if (ch === '<') angle++;
    else if (ch === '>') {
      // 箭头 -> 与 => 的 > 不是泛型闭合
      if (text[cursor - 1] === '-' || text[cursor - 1] === '=') { cursor++; continue; }
      if (angle === 0) break;
      angle--;
    } else if ((ch === ',' || ch === ';' || ch === '}') && round === 0 && square === 0 && angle === 0) break;
    cursor++;
  }
  if (cursor === from) return null;
  return text.slice(from, cursor).trim();
}

/**
 * 递归映射 Kotlin 容器泛型：List<Map<String, Int>> -> Array<Map<String, Int>>。
 * 旧的扁平正则在参数里含 < 时整条失配，嵌套容器/函数类型实参因此漏映射（P3-D1）。
 */
function mapGenericTypes(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    if (!/[A-Za-z_]/.test(text[index]) || (index > 0 && /\w/.test(text[index - 1]))) {
      out += text[index];
      index++;
      continue;
    }
    const name = /^[A-Za-z_]\w*/.exec(text.slice(index))?.[0];
    if (name === undefined) { out += text[index]; index++; continue; }
    const tail = /^\s*</.exec(text.slice(index + name.length));
    if (tail === null) {
      out += name;
      index += name.length;
      continue;
    }
    const open = index + name.length + tail[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let cursor = open; cursor < text.length; cursor++) {
      const ch = text[cursor];
      if (ch === '<') depth++;
      else if (ch === '>') {
        if (text[cursor - 1] === '-' || text[cursor - 1] === '=') continue;
        depth--;
        if (depth === 0) { close = cursor; break; }
      }
    }
    if (close < 0) {
      out += name;
      index += name.length;
      continue;
    }
    const inner = mapGenericTypes(text.slice(open + 1, close));
    const args = splitTopLevelParams(inner).map((part) => part.trim()).filter((part) => part !== '');
    if (name === 'Pair' && args.length === 2) out += '[' + args.join(', ') + ']';
    else if (name === 'Triple' && args.length === 3) out += '[' + args.join(', ') + ']';
    else if (/^(MutableList|ArrayList|List)$/.test(name)) out += 'Array<' + args.join(', ') + '>';
    else if (/^(MutableMap|HashMap|LinkedHashMap|Map)$/.test(name)) out += 'Map<' + args.join(', ') + '>';
    else if (/^(MutableSet|HashSet|Set)$/.test(name)) out += 'Set<' + args.join(', ') + '>';
    else out += name + '<' + args.join(', ') + '>';
    index = close + 1;
  }
  return out;
}

/**
 * P3-D3：函数类型/lambda 是静态形态替换，ArkTS 不推断 lambda 形参类型；
 * 接收者、Unit 形参、可空函数类型还有额外语义差，必须给 agent 可执行的提示。
 */
function functionTypeHints(signature: string): string[] {
  if (!signature.includes('->')) return [];
  const hints: string[] = ['函数类型已按形态映射为 (p0: T) => R；ArkTS 不推断 lambda 形参类型，调用点（含 map/filter 等高阶函数的入参）必须按签名显式标注参数类型或抽成具名函数'];
  if (/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:<[^<>]*>)?\s*\.\s*\([^()]*\)\s*->/.test(signature)) {
    hints.push('带接收者的函数类型 A.() -> R 已映射为显式首参 (receiver: A) => R；apply/run/with 一类调用点必须改成显式传 receiver 或普通函数');
  }
  if (/\(\s*Unit\s*[,)]/.test(signature)) {
    hints.push('Unit 形参在 ArkTS 无合法类型（(p0: void) 非法），已按 Kotlin 语义折叠为空参数表；调用点不要传哑参');
  }
  if (/\)\s*\?/.test(signature)) {
    hints.push('可空函数类型 (...)? 已映射成函数类型与 null 的联合，调用前必须显式判空');
  }
  if ((signature.match(/->/g) ?? []).length >= 2) {
    hints.push('高阶函数：形参/返回值里嵌套了函数类型，每个 lambda 层都要显式标注类型，不要依赖推断');
  }
  return hints;
}

function withFunctionTypeHints(signature: string, context: string): string {
  const hints = functionTypeHints(signature);
  return hints.length === 0 ? context : context + ' | fn-type: ' + hints.join('；');
}

function mapType(text: string): string {
  let out = text.trim();
  for (let pass = 0; pass < 4; pass++) {
    // 先映射 Kotlin 原始数组，否则 FloatArray 会漏成非法类型
    out = out
      .replace(/\bCharArray\b/g, 'Array<string>')
      .replace(/\bBooleanArray\b/g, 'Array<boolean>')
      .replace(/\b(Float|Int|Long|Short|Byte|Double)Array\b/g, 'Array<number>');
    out = mapGenericTypes(out);
    // Kotlin 函数类型 `(A, B) -> R` / 嵌套 `(() -> Unit) -> Unit` -> `(p0: A) => R`
    out = mapFunctionTypes(out);
  }
  out = out
    .replace(/\b(\d+(?:\.\d+)?)[lLfFdD]\b/g, '$1')
    .replace(/\b(String|CharSequence|Char)\?/g, 'string | null')
    .replace(/\b(String|CharSequence|Char)\b/g, 'string')
    .replace(/\b(Int|Long|Short|Byte|Float|Double)\?/g, 'number | null')
    .replace(/\b(Int|Long|Short|Byte|Float|Double)\b/g, 'number')
    .replace(/\bBoolean\?/g, 'boolean | null')
    .replace(/\bBoolean\b/g, 'boolean')
    .replace(/\bUnit\b/g, 'void')
    .replace(/\bAny\b/g, 'Object')
    .replace(/\bNothing\b/g, 'never')
    .replace(/\?(?=\s*(?:[,)>\]};]|$))/g, ' | null');
  return out.replace(/\s+/g, ' ').trim();
}

function mapSignature(signature: string, kind: string): string {
  let text = signature.trim();
  if (kind === 'fun' && text.startsWith('fun ')) {
    text = text.slice(4);
    const colon = text.lastIndexOf(':');
    if (colon > 0) text = text.slice(0, colon + 1) + ' ' + mapType(text.slice(colon + 1));
    const paren = text.indexOf('(');
    if (paren >= 0) text = text.slice(0, paren + 1) + mapType(text.slice(paren + 1));
    return text.replace(/\s+/g, ' ').trim() + ';';
  }
  if (kind === 'val' || kind === 'var') {
    text = text.replace(/^(private\s+|public\s+|internal\s+)?(val|var)\s+/, '');
    const colon = text.indexOf(':');
    if (colon >= 0) text = text.slice(0, colon + 1) + ' ' + mapType(text.slice(colon + 1));
    return text.split('=')[0].trim() + ';';
  }
  return mapType(text) + ';';
}

function foldNumericExpression(expr: string): string | null {
  let cleaned = expr.replace(/_/g, '').replace(/(\d)[lLfFdD]\b/g, '$1').trim();
  cleaned = cleaned.replace(/\b0[xX][0-9a-fA-F]+\b/g, (text) => String(parseInt(text.slice(2), 16)));
  if (!/^[0-9+\-*() ]+$/.test(cleaned)) return null;
  const tokens = cleaned.match(/\d+(?:\.\d+)?|[+\-*()]/g);
  if (tokens === null) return null;
  let index = 0;
  const parseExpr = (): number | null => {
    let value = parseTerm();
    if (value === null) return null;
    while (index < tokens.length && (tokens[index] === '+' || tokens[index] === '-')) {
      const op = tokens[index++];
      const right = parseTerm();
      if (right === null) return null;
      value = op === '+' ? value + right : value - right;
    }
    return value;
  };
  const parseTerm = (): number | null => {
    let value = parseFactor();
    if (value === null) return null;
    while (index < tokens.length && tokens[index] === '*') {
      index++;
      const right = parseFactor();
      if (right === null) return null;
      value *= right;
    }
    return value;
  };
  const parseFactor = (): number | null => {
    const token = tokens[index];
    if (token === undefined) return null;
    index++;
    if (token === '-') {
      const inner = parseFactor();
      return inner === null ? null : -inner;
    }
    if (token === '+') return parseFactor();
    if (token === '(') {
      const inner = parseExpr();
      if (inner === null || tokens[index] !== ')') return null;
      index++;
      return inner;
    }
    if (token === ')') return null;
    const numeric = Number(token);
    return Number.isFinite(numeric) ? numeric : null;
  };
  const value = parseExpr();
  if (value === null || index !== tokens.length || !Number.isFinite(value)) return null;
  return String(value);
}

/** C4 interface-skeleton：只接无 body/无嵌套类型的纯签名接口；默认属性 getter=null 转 optional。 */
function interfaceSkeletonTarget(src: string, symbol: SourceSymbol): string | null {
  const lines = src.split('\n');
  const decl = lines[symbol.line - 1] ?? '';
  if (/sealed\s+interface/.test(decl)) return null;
  const spanLines = lines.slice(symbol.line - 1, symbol.endLine).slice(1);
  const maskedLines = stripCommentsAndStrings(spanLines.join('\n'))
    .split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  while (maskedLines.length > 0 && /^\};?$/.test(maskedLines[maskedLines.length - 1])) maskedLines.pop();
  const masked = maskedLines.join('\n');
  if (masked.includes('{') || masked.includes('}') || masked.includes('@')) return null;
  if (/\b(data\s+class|class|object|enum|interface|typealias)\b/.test(masked)) return null;
  const members: string[] = [];
  for (const raw of masked.split('\n')) {
    const line = raw.trim();
    if (line.length === 0) continue;
    if (!/^(fun|val|var)\b/.test(line)) return null;
    if (line.startsWith('fun ')) {
      if (line.includes('=')) return null;
      members.push('  ' + mapSignature(line, 'fun'));
      continue;
    }
    const optional = /\bget\s*\(\s*\)\s*=\s*null\b/.test(line);
    if (line.includes('=') && !optional) return null;
    const cleaned = line.replace(/\s+get\s*\(\s*\)\s*=\s*null\s*$/, '').trim();
    const prop = /^(val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/.exec(cleaned);
    if (prop === null) return null;
    const type = mapType(prop[3].replace(/\?$/, '').trim());
    members.push('  ' + prop[2] + (optional ? '?: ' : ': ') + type);
  }
  if (members.length === 0) return null;
  return 'export interface ' + symbol.name + ' {\n' + members.join('\n') + '\n}';
}

/** C3 object-const：只接「object 仅含 public val/const val 字面量或简单数值表达式」，无 fun/Regex/注解/var/委托/嵌套类型。 */
export function objectConstantTarget(src: string, symbol: SourceSymbol): string | null {
  const lines = src.split('\n');
  const decl = (lines[symbol.line - 1] ?? '').trim();
  const maskedDecl = stripCommentsAndStrings(decl).trim();
  if (!/^(?:(?:public|private|internal)\s+)?object\s+[A-Za-z_][A-Za-z0-9_]*\s*\{\s*$/.test(maskedDecl)) return null;
  for (let index = symbol.line - 2; index >= 0; index--) {
    const above = (lines[index] ?? '').trim();
    if (above === '') continue;
    if (above.startsWith('@')) {
      if (!/^@(Suppress|file:Suppress)\b/.test(above)) return null;
      continue;
    }
    break;
  }
  const spanLines = lines.slice(symbol.line - 1, symbol.endLine).slice(1);
  const props: { name: string; type: string; value: string }[] = [];
  const names = new Set<string>();
  for (const raw of spanLines) {
    const masked = stripCommentsAndStrings(raw).trim();
    if (masked === '' || masked === '}' || masked === '};') continue;
    if (masked.includes('@')) return null;
    if (/\b(fun|var|class|interface|object|enum|companion)\b/.test(masked)) return null;
    if (/\b(get|set)\s*\(/.test(masked)) return null;
    const match = /^(?:(?:public|private|internal|protected|const|override|open|final)\s+)*(val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*([^=]+))?=\s*(.+)$/.exec(raw.trim());
    if (match === null) return null;
    if (match[1] !== 'val') return null;
    if (/\bprivate\b/.test(raw)) return null;
    if (names.has(match[2])) return null;
    names.add(match[2]);
    const initializer = match[4].trim().replace(/;?$/, '');
    if (initializer.includes('"""')) return null;
    let value: string;
    let inferred: string;
    if (/^("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')$/.test(initializer)) {
      if (/\\$[A-Za-z_{]/.test(initializer)) return null;
      value = initializer;
      inferred = initializer.startsWith("'") ? 'Char' : 'String';
    } else if (/^(true|false)$/.test(initializer)) {
      value = initializer;
      inferred = 'Boolean';
    } else if (initializer === 'null') {
      if (match[3] === undefined) return null;
      value = 'null';
      inferred = match[3];
      if (!mapType(inferred).includes('null')) return null;
    } else {
      const folded = foldNumericExpression(initializer);
      if (folded === null) return null;
      value = folded;
      inferred = 'Int';
    }
    const type = mapType(match[3] ?? inferred);
    props.push({ name: match[2], type, value });
  }
  if (props.length === 0) return null;
  const body = props.map((prop) => '  static readonly ' + prop.name + ': ' + prop.type + ' = ' + prop.value + ';').join('\n');
  return 'export class ' + symbol.name + ' {\n' + body + '\n}';
}

/** C2 data-simple：只接顶层、无类体、字段全标量、默认值全字面量的 data class；不生成 copy/equals/componentN。 */
const DATA_CLASS_SCALAR_TYPES = new Set(['String', 'Char', 'Int', 'Long', 'Short', 'Byte', 'Float', 'Double', 'Boolean']);

/** 与 C1 同口径：这些注解是纯编译期提示，删掉不影响 ArkTS 运行语义。 */
const COMPILE_TIME_ANNOTATIONS = new Set(
  [...ANNOTATION_IMPORT_ALLOWLIST].map((fqn) => fqn.split('.').pop() ?? fqn),
);

/** 剥掉行首编译期注解（C1 allowlist + @Suppress）；出现其它注解返回 null（保守拒绝）。 */
function stripCompileTimeAnnotations(text: string): { rest: string; dropped: string[] } | null {
  const dropped: string[] = [];
  let rest = text.trim();
  while (rest.startsWith('@')) {
    const match = /^@([A-Za-z_][A-Za-z0-9_.]*)(\s*\()?/.exec(rest);
    if (match === null) return null;
    const simple = match[1].split('.').pop() ?? match[1];
    if (!COMPILE_TIME_ANNOTATIONS.has(simple) && simple !== 'Suppress') return null;
    dropped.push(simple);
    let end = match[0].length;
    if (match[2] !== undefined) {
      // 注解参数里的字符串已被 mask 成空格，这里只按括号配对跳过
      let depth = 0;
      let closed = false;
      for (let index = end - 1; index < rest.length; index++) {
        if (rest[index] === '(') depth++;
        else if (rest[index] === ')') {
          depth--;
          if (depth === 0) { end = index + 1; closed = true; break; }
        }
      }
      if (!closed) return null;
    }
    rest = rest.slice(end).trim();
  }
  return { rest, dropped };
}

function dataClassScalarType(text: string): string | null {
  const trimmed = text.trim();
  const nullable = trimmed.endsWith('?');
  const base = (nullable ? trimmed.slice(0, -1) : trimmed).trim();
  if (!DATA_CLASS_SCALAR_TYPES.has(base)) return null;
  return mapType(base + (nullable ? '?' : ''));
}

function dataClassLiteral(raw: string, nullable: boolean): string | null {
  const trimmed = raw.trim();
  if (/^("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/.test(trimmed)) {
    if (/[$][A-Za-z_{]/.test(trimmed)) return null;
    return trimmed;
  }
  if (trimmed === 'true' || trimmed === 'false') return trimmed;
  if (trimmed === 'null') return nullable ? 'null' : null;
  const numeric = trimmed.replace(/_/g, '');
  if (!/^[-+]?(\d+(\.\d+)?)([eE][-+]?\d+)?[lLfFdD]?$/.test(numeric)) return null;
  const value = Number(numeric.replace(/[lLfFdD]$/, ''));
  if (!Number.isFinite(value)) return null;
  return String(value);
}

export function dataClassTarget(src: string, symbol: SourceSymbol): string | null {
  if (symbol.kind !== 'class') return null;
  const lines = src.split('\n');
  const decl = (lines[symbol.line - 1] ?? '').trim();
  const maskedDeclLine = stripCommentsAndStrings(decl).trim();
  const prefix = stripCompileTimeAnnotations(maskedDeclLine);
  if (prefix === null) return null;
  const maskedDecl = prefix.rest;
  const declMatch = /^((?:(?:public|internal|private|open|abstract|final|actual|expect)\s+)*)data\s+class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/
    .exec(maskedDecl);
  if (declMatch === null) return null;
  if (declMatch[2] !== symbol.name) return null;
  // 泛型 data class 不进模板（字段类型无法静态收窄）
  if (maskedDecl.includes('<')) return null;
  const droppedAnnotations: string[] = [...prefix.dropped];
  for (let index = symbol.line - 2; index >= 0; index--) {
    const above = stripCommentsAndStrings(lines[index] ?? '').trim();
    if (above === '') continue;
    if (above.startsWith('@')) {
      const stripped = stripCompileTimeAnnotations(above);
      if (stripped === null || stripped.rest.length > 0) return null;
      droppedAnnotations.push(...stripped.dropped);
      continue;
    }
    break;
  }
  const spanRaw = lines.slice(symbol.line - 1, symbol.endLine).join('\n');
  const spanMasked = stripCommentsAndStrings(spanRaw);
  // 从 `data class <Name>` 之后找主构造器左括号，避免命中注解参数括号
  const ctorMatch = /data\s+class\s+[A-Za-z_][A-Za-z0-9_]*\s*(?=\()/.exec(spanMasked);
  if (ctorMatch === null) return null;
  const openIndex = ctorMatch.index + ctorMatch[0].length;
  let depth = 0;
  let closeIndex = -1;
  for (let index = openIndex; index < spanMasked.length; index++) {
    const ch = spanMasked[index];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) { closeIndex = index; break; }
    }
  }
  if (closeIndex < 0) return null;
  // 主构造器之后只允许空语句/空白；下一个符号的注解行会被 endLine 带进来，按注解忽略。
  const trailing = spanMasked.slice(closeIndex + 1)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('@'))
    .join('');
  if (trailing.replace(/[;\s]/g, '').length > 0) return null;
  const paramsMasked = spanMasked.slice(openIndex + 1, closeIndex);
  if (/[{}<>]/.test(paramsMasked) || paramsMasked.includes('@')) return null;
  const paramsRaw = spanRaw.slice(openIndex + 1, closeIndex);
  const parts: { raw: string; masked: string }[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  for (let index = 0; index <= paramsMasked.length; index++) {
    const ch = paramsMasked[index];
    if (index === paramsMasked.length || (ch === ',' && paren === 0 && bracket === 0)) {
      const raw = paramsRaw.slice(start, index);
      const masked = paramsMasked.slice(start, index);
      if (masked.trim().length > 0) parts.push({ raw, masked });
      start = index + 1;
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
  }
  if (parts.length === 0) return null;
  const fields: { name: string; type: string; value: string | null }[] = [];
  const names = new Set<string>();
  for (const part of parts) {
    const equalsIndex = part.masked.indexOf('=');
    const leftMasked = (equalsIndex >= 0 ? part.masked.slice(0, equalsIndex) : part.masked).trim();
    const member = /^((?:(?:private|internal|protected|override|open|final|vararg)\s+)*)(val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=]+)$/
      .exec(leftMasked);
    if (member === null) return null;
    if (/private|internal|protected|override|vararg/.test(member[1])) return null;
    if (names.has(member[3])) return null;
    const type = dataClassScalarType(member[4]);
    if (type === null) return null;
    let value: string | null = null;
    if (equalsIndex >= 0) {
      const nullable = member[4].trim().endsWith('?');
      value = dataClassLiteral(part.raw.slice(equalsIndex + 1), nullable);
      if (value === null) return null;
    }
    names.add(member[3]);
    fields.push({ name: member[3], type, value });
  }
  const fieldLines = fields.map((field) => '  ' + field.name + ': ' + field.type + ';');
  const params = fields.map((field) => field.name + ': ' + field.type + (field.value === null ? '' : ' = ' + field.value));
  const assigns = fields.map((field) => '    this.' + field.name + ' = ' + field.name + ';');
  const uniqueDropped = [...new Set(droppedAnnotations)].sort();
  const droppedNote = uniqueDropped.length === 0
    ? ''
    : '// 已删除编译期注解：' + uniqueDropped.map((name) => '@' + name).join(', ') + '（ArkTS 无对应）\n';
  return droppedNote + 'export class ' + symbol.name + ' {\n' + fieldLines.join('\n')
    + '\n  constructor(' + params.join(', ') + ') {\n' + assigns.join('\n') + '\n  }\n}';
}

function enumEntries(src: string, symbol: SourceSymbol): string[] | null {
  // C4 enum-simple：注释/字符串先掩掉；允许结尾 `;`（其后必须为空），拒绝构造参数/方法/注解。
  const masked = stripCommentsAndStrings(src).split('\n').slice(symbol.line - 1, symbol.endLine).join('\n');
  const match = /enum\s+class\s+[A-Za-z_][A-Za-z0-9_]*[^{]*\{([\s\S]*?)\}/.exec(masked);
  if (match === null) return null;
  let body = match[1];
  const semicolon = body.indexOf(';');
  if (semicolon >= 0) {
    const rest = body.slice(semicolon + 1).trim();
    if (rest.length > 0) return null;
    body = body.slice(0, semicolon);
  }
  if (body.includes('(') || body.includes('@') || /\b(fun|val|var|companion|object)\b/.test(body)) return null;
  const entries = body.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
  if (entries.length === 0 || entries.some((entry) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry))) return null;
  return entries;
}

function buildAutoAction(src: string, symbol: SourceSymbol): AutoAction | null {
  if (symbol.kind === 'enum') {
    const entries = enumEntries(src, symbol);
    if (entries === null) return null;
    return {
      id: 'auto-enum-' + symbol.name, symbol: symbol.name, kind: 'enum', line: symbol.line,
      lines: symbol.lineCount, template: 'enum',
      target: 'export enum ' + symbol.name + ' { ' + entries.join(', ') + ' }',
    };
  }
  if (symbol.kind === 'typealias') {
    const line = src.split('\n')[symbol.line - 1] ?? '';
    const match = /typealias\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(line.trim());
    if (match === null) return null;
    return {
      id: 'auto-typealias-' + symbol.name, symbol: symbol.name, kind: 'typealias', line: symbol.line,
      lines: symbol.lineCount, template: 'typealias',
      target: 'export type ' + match[1] + ' = ' + mapType(match[2]),
    };
  }
  if (symbol.kind === 'annotation') {
    return {
      id: 'auto-annotation-' + symbol.name, symbol: symbol.name, kind: 'annotation', line: symbol.line,
      lines: symbol.lineCount, template: 'drop-annotation',
      target: '// ArkTS 无注解对应：删除 @' + symbol.name,
    };
  }
  if (symbol.kind === 'object') {
    const target = objectConstantTarget(src, symbol);
    if (target === null) return null;
    return {
      id: 'auto-object-' + symbol.name, symbol: symbol.name, kind: 'object', line: symbol.line,
      lines: symbol.lineCount, template: 'object-const',
      target,
    };
  }
  if (symbol.kind === 'class') {
    const target = dataClassTarget(src, symbol);
    if (target === null) return null;
    return {
      id: 'auto-data-class-' + symbol.name, symbol: symbol.name, kind: 'class', line: symbol.line,
      lines: symbol.lineCount, template: 'data-class',
      target,
    };
  }
  if (symbol.kind === 'interface') {
    const target = interfaceSkeletonTarget(src, symbol);
    if (target === null) return null;
    return {
      id: 'auto-interface-' + symbol.name, symbol: symbol.name, kind: 'interface', line: symbol.line,
      lines: symbol.lineCount, template: 'interface-skeleton',
      target,
    };
  }
  if (symbol.kind === 'val' || symbol.kind === 'var') {
    const line = src.split('\n')[symbol.line - 1] ?? '';
    const match = /^(?:(?:public|private|internal|protected|const|override|open|final|inline|lateinit)\s+)*(?:val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*([^=]+))?=\s*([\s\S]+)$/.exec(line.trim());
    if (match === null) return null;
    const initializer = match[3].trim().replace(/;?$/, '');
    const literal = /^("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?[fFlL]?|true|false)$/.exec(initializer);
    let valueText: string;
    let inferred: string;
    if (literal !== null) {
      valueText = initializer.replace(/(\d)[lLfFdD]$/, '$1');
      inferred = /^(true|false)$/.test(initializer) ? 'Boolean' : /^["']/.test(initializer) ? 'String' : 'Int';
    } else {
      const folded = foldNumericExpression(initializer);
      if (folded === null) return null;
      valueText = folded;
      inferred = 'Int';
    }
    const type = mapType(match[2] ?? inferred);
    return {
      id: 'auto-const-' + symbol.name, symbol: symbol.name, kind: symbol.kind, line: symbol.line,
      lines: symbol.lineCount, template: 'const',
      target: 'export const ' + match[1] + ': ' + type + ' = ' + valueText,
    };
  }
  return null;
}

/**
 * C5 bounded scaffold：只生成可编译壳 + TODO，不计入 auto。
 * 仅用于 data-complex / object-logic / function-logic / class-bounded；
 * 语义（方法体、集合链、空值控制流、copy/equals）仍由 agent 填。
 */
export function buildScaffold(symbol: SourceSymbol): string | null {
  const todo = '  // TODO(C5): 在此实现语义；scaffold 不计入 auto，验收仍走 lint + fidelity';
  // 非 void 返回必须有终止语句，否则 TS2355；throw 对任意返回类型都合法，且不会被误当成实现
  const stub = todo + '\n  throw new Error(\'TODO(C5)\');';
  if (symbol.kind === 'fun') {
    const signature = symbol.signature.trim();
    if (/^fun\s+[^()]*\.\w+\s*\(/.test(signature)) {
      return '// scaffold(C5) 扩展函数：需手工搬到接收者类型的工具类\n'
        + '// ' + signature + '\n'
        + '// TODO(C5): 扩展接收者/集合链/空值控制流由 agent 决定';
    }
    if (!signature.startsWith('fun ')) return '// scaffold(C5): ' + signature + '\n// TODO(C5): 手工转写';
    // 有类型参数的 fun 不做壳：ArkTS 泛型函数签名位置/约束不同，交给 agent
    if (/^fun\s*<[^>]*>/.test(signature)) {
      return '// scaffold(C5): ' + signature + '\n// TODO(C5): 泛型函数签名由 agent 转写';
    }
    const mapped = mapSignature(signature, 'fun').replace(/,\s*\)/g, ')');
    // 无显式返回类型 = 隐式 Unit；显式 Unit 也映射成 void。两者都不需要终止语句。
    const isVoid = /:\s*void\s*;$/.test(mapped) || !/\)\s*:/.test(mapped);
    return 'export function ' + mapped.slice(0, -1) + ' {\n'
      + (isVoid ? todo : stub) + '\n}';
  }
  if (symbol.kind === 'class' || symbol.kind === 'object') {
    return 'export class ' + symbol.name + ' {\n' + todo + '\n}';
  }
  return null;
}

// ---------------------------------------------------------------- 分类

/**
 * C2 data-class residual：模板只生成字段+构造器，不生成 copy/equals/hashCode/componentN。
 * 闭包内出现 .copy( / componentN 时只列 residual（file:line），不回退 auto、不假装语义等价。
 */
function collectDataClassResiduals(files: SourceFileModel[], edits: FileEdit[]): string[] {
  const hasDataClassAuto = edits.some((edit) => edit.auto.some((action) => action.template === 'data-class'));
  if (!hasDataClassAuto) return [];
  const hits: { file: string; line: number; note: string }[] = [];
  for (const file of files) {
    if (file.role !== 'include') continue;
    const lines = file.src.split('\n');
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (/\.copy\s*\(/.test(line)) {
        hits.push({ file: file.rel, line: index + 1, note: '含 .copy( 调用，相等性/解构语义需 agent 确认' });
      } else if (/\bcomponent[0-9]+\b/.test(line)) {
        hits.push({ file: file.rel, line: index + 1, note: '含 componentN 解构调用，模板不生成 componentN' });
      }
    }
  }
  if (hits.length === 0) return [];
  hits.sort((a, b) => (a.file !== b.file ? a.file.localeCompare(b.file) : a.line - b.line));
  const limit = 20;
  const out = hits.slice(0, limit).map((hit) => 'data-class-residual: ' + hit.file + ':' + hit.line + ' ' + hit.note);
  if (hits.length > limit) out.push('data-class-residual: 另有 ' + (hits.length - limit) + ' 处未列出（共 ' + hits.length + ' 处）');
  return out;
}

function classifyFile(file: SourceFileModel, risks: RiskHit[], apis: ApiHit[]): FileEdit {
  const edit: FileEdit = { path: file.rel, role: file.role, blockedReason: file.blockedReason, auto: [], agent: [], blocked: [] };
  if (file.role === 'blocked') {
    edit.blocked.push({
      file: file.rel, symbol: null, kind: 'file', reason: file.blockedReason ?? '文件不可直接转写',
      line: 1, lines: Math.max(1, file.loc),
    });
    return edit;
  }
  for (const symbol of file.symbols) {
    const symbolRisks = risks.filter((risk) => risk.file === file.rel && risk.symbol === symbol.name);
    const blockedRisks = symbolRisks.filter((risk) => risk.blocked);
    if (blockedRisks.length > 0) {
      edit.blocked.push({
        file: file.rel, symbol: symbol.name, kind: symbol.kind,
        reason: sortedUnique(blockedRisks.map((risk) => risk.blockedReason ?? risk.note)).join('；'),
        line: symbol.line, lines: symbol.lineCount,
      });
      continue;
    }
    const auto = buildAutoAction(file.src, symbol);
    if (auto !== null && blockedRisks.length === 0) {
      edit.auto.push(auto);
      continue;
    }
    const rules = sortedUnique(symbolRisks.flatMap((risk) => risk.rules));
    const apiList = sortedUnique(apis.filter((api) => api.file === file.rel && api.symbol === symbol.name).map((api) => api.api));
    edit.agent.push({
      id: 'slot-pending', file: file.rel, symbol: symbol.name, kind: symbol.kind,
      line: symbol.line, endLine: symbol.endLine, lineCount: symbol.lineCount,
      signature: symbol.signature,
      risks: sortedUnique(symbolRisks.map((risk) => risk.id)),
      rules, apis: apiList,
      context: withFunctionTypeHints(
        symbol.signature,
        symbol.signature + (symbol.memberSignatures.length > 0 ? ' | members: ' + symbol.memberSignatures.join(' ; ') : ''),
      ),
      scaffold: buildScaffold(symbol),
      acceptance: ['lint', 'fidelity'],
      tokenEstimate: Math.ceil((symbol.signature.length + 400) / 4),
    });
  }
  // import 级命中只认落在 import 行上的 API：方法级命中（调用行）不属于 import 槽。
  const importLines = new Set(file.imports.map((item) => item.line));
  const importApis = apis
    .filter((api) => api.file === file.rel && importLines.has(api.line))
    .sort((a, b) => a.line - b.line || a.api.localeCompare(b.api));
  const removable = importApis.filter((api) => isRemovableAnnotationImport(api));
  // 槽位判定看 automation/kind，不只看「有没有映射」：manual/unmapped 都必须留在人工点里，
  // 否则补一条映射就会把人工槽「虚减」成已解决（Room 注解就是这种情况）。
  const pending = importApis.filter((api) => api.status !== 'mapped' && !isRemovableAnnotationImport(api));
  if (pending.length > 0) {
    const listed = [...pending, ...removable].sort((a, b) => a.line - b.line || a.api.localeCompare(b.api));
    const lines = listed.map((api) => api.line).sort((a, b) => a - b);
    const manualApis = pending.filter((api) => api.status === 'manual');
    const unmappedApis = pending.filter((api) => api.status === 'unmapped');
    const notes: string[] = [];
    if (manualApis.length > 0) notes.push(manualApis.length + ' 条有对应方向但需人工改写（' + manualApis.map((api) => api.api).join(', ') + '）');
    if (unmappedApis.length > 0) notes.push(unmappedApis.length + ' 条未收录');
    if (removable.length > 0) notes.push(removable.length + ' 条编译期注解可直接删 import');
    // lineCount 按「实际列出的 import 行数」计，不按起止跨度：跨度会把中间的空行/注释/调用行
    // 都算成工作量（例如 GsonExtensions L3-25 实际只有 5 行 import）。line/endLine 仍保留跨度端点。
    edit.agent.push({
      id: 'slot-pending', file: file.rel, symbol: 'imports', kind: 'imports',
      line: lines[0], endLine: lines[lines.length - 1], lineCount: new Set(lines).size,
      signature: listed.map((api) => api.api).join(', '),
      risks: ['platform-api'], rules: ['arkts-no-any-unknown'],
      apis: listed.map((api) => api.api),
      context: 'import 槽需人工处理（' + notes.join('；') + '）',
      scaffold: null,
      acceptance: ['lint'],
      tokenEstimate: Math.ceil((listed.map((api) => api.api).join(', ').length + 300) / 4),
    });
  } else if (removable.length > 0) {
    // 全部 import 都可机械处理（映射 resolved 或编译期注解可移除）→ C1 自动删除注解 import。
    const target = removable.map((api) => {
      const annotation = api.api.split('.').pop() ?? api.api;
      return '// 删除 import ' + api.api + '（编译期注解，无 ArkTS 对应）；同步删除源码中的 @' + annotation + ' 使用';
    }).join('\n');
    edit.auto.push({
      id: 'auto-import-annotation-' + removable[0].line,
      symbol: null, kind: 'imports',
      line: removable[0].line,
      lines: removable[removable.length - 1].line - removable[0].line + 1,
      template: 'import-annotation',
      target,
    });
  }
  edit.auto.sort((a, b) => (a.line !== b.line ? a.line - b.line : a.id.localeCompare(b.id)));
  edit.agent.sort((a, b) => (a.line !== b.line ? a.line - b.line : a.symbol.localeCompare(b.symbol)));
  edit.blocked.sort((a, b) => (a.line !== b.line ? a.line - b.line : (a.symbol ?? '').localeCompare(b.symbol ?? '')));
  return edit;
}

// ---------------------------------------------------------------- 任务包

interface BuildResult {
  pack: TranscribePack;
  prompt: string;
  warnings: string[];
}

function loadGolden(goldenPath: string | null, warnings: string[]): { path: string; scenarios: string[] } | null {
  if (goldenPath === null) {
    warnings.push('golden-missing：未提供 --golden；fidelity 验收命令待补（先用 gen-golden 生成）');
    return null;
  }
  const resolved = resolve(goldenPath);
  const text = stripBom(readText(resolved, 'golden'));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new RuntimeFailure('golden JSON 解析失败：' + goldenPath + '：' + (error as Error).message);
  }
  const scenarios: string[] = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item !== null && typeof item === 'object') {
        const row = item as Record<string, unknown>;
        if (typeof row.scenario === 'string') scenarios.push(row.scenario);
      }
    }
  } else if (parsed !== null && typeof parsed === 'object') {
    scenarios.push(...Object.keys(parsed as Record<string, unknown>));
  }
  return { path: goldenPath, scenarios: sortedUnique(scenarios) };
}

function buildAcceptance(options: TranscribeOptions, golden: { path: string; scenarios: string[] } | null, warnings: string[]): Acceptance[] {
  const project = options.harmonyProject ?? '<harmony-project>';
  if (options.harmonyProject === null) warnings.push('harmony-project-missing：未提供 --harmony-project；lint/reach 命令用 <harmony-project> 占位');
  if (options.sdk === null) warnings.push('sdk-missing：未提供 --sdk（只影响版本提示，不影响任务包生成）');
  const fidelity: Acceptance = golden === null
    ? { id: 'fidelity', command: null, expectedExit: 0, status: 'pending-input', note: '缺 golden：先运行 gen-golden 生成 golden，再用 verify-fidelity 比对 actual' }
    : {
      id: 'fidelity',
      command: 'node cli/verify-fidelity.ts --golden ' + golden.path + ' --actual ' + join(options.out, 'actual.json') + ' --json',
      expectedExit: 0, status: 'ready',
      note: 'golden 场景全等（' + golden.scenarios.length + ' 个场景）；actual 由转写实现重放生成',
    };
  return [
    fidelity,
    { id: 'lint', command: 'node cli/lint-arkts.ts --project ' + project + ' --json', expectedExit: 0, status: options.harmonyProject === null ? 'pending-input' : 'ready', note: 'ArkTS 编译零错误（clean build）' },
    { id: 'reach', command: 'node cli/reachability-probe.ts --project ' + project + ' --json', expectedExit: 0, status: options.harmonyProject === null ? 'pending-input' : 'ready', note: '全部 .ets 可达且编译通过' },
  ];
}

function buildManualPoints(slots: AgentSlot[], blocked: BlockedItem[], golden: { path: string; scenarios: string[] } | null, options: TranscribeOptions): ManualPoint[] {
  const points: ManualPoint[] = [];
  for (const slot of slots) {
    points.push({
      id: 'mp-pending', kind: 'agent-slot',
      title: '转写 ' + slot.symbol + '（' + slot.file + ':' + slot.line + '-' + slot.endLine + '）',
      detail: slot.kind === 'imports'
        ? '只填这个槽：' + slot.context + '；不要读整文件'
        : '只填这个槽：' + (slot.risks.length > 0 ? '风险 ' + slot.risks.join('/') : '无显式风险但含逻辑') + '；不要读整文件',
      files: [slot.file], symbols: [slot.symbol], slotId: slot.id, rules: slot.rules,
      severity: slot.risks.length > 0 ? 'high' : 'medium',
    });
  }
  for (const item of blocked) {
    points.push({
      id: 'mp-pending', kind: 'blocked',
      title: '阻塞：' + (item.symbol ?? item.file) + '（' + item.file + '）',
      detail: item.reason,
      files: [item.file], symbols: item.symbol === null ? [] : [item.symbol], slotId: null, rules: [],
      severity: 'high',
    });
  }
  if (golden === null) {
    points.push({
      id: 'mp-pending', kind: 'input', title: '补 golden 场景（fidelity 验收前置）',
      detail: '用 gen-golden 生成 golden JSON，然后用任务包 --golden 指向它；当前 fidelity 验收为 pending-input',
      files: [], symbols: [], slotId: null, rules: [], severity: 'high',
    });
  }
  if (options.harmonyProject === null) {
    points.push({
      id: 'mp-pending', kind: 'input', title: '补 --harmony-project（lint/reach 验收前置）',
      detail: '把 lint-arkts 与 reachability-probe 命令里的 <harmony-project> 换成实际鸿蒙工程目录',
      files: [], symbols: [], slotId: null, rules: [], severity: 'medium',
    });
  }
  points.sort((a, b) => (a.kind !== b.kind ? a.kind.localeCompare(b.kind) : a.title.localeCompare(b.title)));
  for (let index = 0; index < points.length; index++) points[index].id = 'mp-' + String(index + 1).padStart(3, '0');
  return points;
}

/**
 * harness 类文件的默认判定（basename）：Main.kt / Main.java、*Harness*.kt / *Harness*.java、*replay*。
 * 这些文件是 gen-golden 的跑数入口，不是待转写源码；默认单列到 harnessFiles[]、不进转写面。
 */
function harnessPatternOf(rel: string): string | null {
  const base = rel.split('/').pop() ?? rel;
  if (base === 'Main.kt' || base === 'Main.java') return 'basename=' + base;
  if (/Harness[^/]*\.(kt|java)$/i.test(base)) return 'basename≈*Harness*.kt|*.java';
  if (/replay/i.test(base)) return 'basename≈*replay*';
  return null;
}

/** glob → 正则：'*' 不跨 '/'，'**' 跨目录，'?' 单字符；供 --exclude 使用。 */
function globToRegExp(glob: string): RegExp {
  let out = '^';
  let index = 0;
  if (glob.startsWith('**/')) {
    out += '(?:.*/)?';
    index = 3;
  }
  for (; index < glob.length; index++) {
    const ch = glob[index];
    if (ch === '*') {
      if (glob[index + 1] === '*') {
        out += '.*';
        index++;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(out + '$');
}

/** --exclude 匹配：不含 '/' 的 glob 同时匹配 basename（与常见 ignore 直觉一致）。 */
function globMatches(rel: string, glob: string): boolean {
  const pattern = glob.replace(/\\/g, '/').trim();
  if (pattern === '') return false;
  const regex = globToRegExp(pattern);
  if (regex.test(rel)) return true;
  if (pattern.includes('/')) return false;
  return regex.test(rel.split('/').pop() ?? rel);
}

/**
 * 内部 root+entry 模式跑 extractClosure 时显式传的闭包口径（唯一调用点，不做隐式默认）。
 * closureMode 必须显式 opt-in：extractClosure 的缺省值历史上从 full 收敛到 minimal 时曾把闭包
 * 放大 40 倍，转写任务包不能依赖「当前默认是什么」。要改口径只能改这里，并让 golden 重新对账。
 */
export function internalClosureOptions(root: string, entry: string): { root: string; entry: string; lang: string; closureMode: 'minimal' } {
  return { root, entry, lang: 'jvm', closureMode: 'minimal' };
}

export function buildTranscribePack(options: TranscribeOptions): BuildResult {
  if (options.lang !== 'jvm') throw new UsageError('transcribe-pack 目前只支持 --lang jvm（Kotlin/Java），实际：' + options.lang);
  const warnings: string[] = [];
  const rulesDir = resolve(options.rulesDir);
  const ruleCatalog = loadRules(rulesDir);
  warnings.push(...ruleCatalog.warnings);
  const mappingCatalog = loadMappings(rulesDir);
  warnings.push(...mappingCatalog.warnings);
  const cfg = loadLangConfig('jvm');

  let files: SourceFileModel[] = [];
  let mode: 'closure' | 'root-entry';
  let closureDir: string | null = null;
  let rootArg: string | null = null;
  let entryArg: string | null = null;
  let root: string;

  if (options.closure !== null) {
    mode = 'closure';
    closureDir = resolve(options.closure);
    if (!existsSync(closureDir) || !statSync(closureDir).isDirectory()) throw new UsageError('--closure 不是目录：' + options.closure);
    root = closureDir;
    const index = scanProject(root, 'jvm');
    for (const rel of [...index.files.keys()].sort()) {
      const src = stripBom(readText(join(root, rel), '源码'));
      const info = parseSource(rel, src, cfg, 'jvm');
      files.push({
        rel, loc: info.loc, packageName: info.pkg,
        imports: info.imports.map((item) => ({ path: item.fqn, line: item.line })),
        symbols: collectSymbols(src, rel, cfg),
        src, masked: stripMask(src),
        role: 'include', blockedReason: null,
      });
    }
  } else {
    mode = 'root-entry';
    if (options.root === null || options.entry === null) throw new UsageError('需要 --closure <dir>，或 --root <dir> 与 --entry <file>');
    rootArg = resolve(options.root);
    if (!existsSync(rootArg) || !statSync(rootArg).isDirectory()) throw new UsageError('--root 不是目录：' + options.root);
    const entryResolved = resolve(rootArg, options.entry);
    if (!existsSync(entryResolved) || !statSync(entryResolved).isFile()) throw new UsageError('--entry 不存在：' + options.entry);
    entryArg = relativeTo(rootArg, entryResolved);
    if (entryArg.startsWith('..')) throw new UsageError('--entry 不在 --root 内：' + options.entry);
    const index = scanProject(rootArg, 'jvm');
    const report = extractClosure(index, entryArg, internalClosureOptions(rootArg, entryArg));
    const includePaths = report.files.filter((row) => row.role === 'include').map((row) => row.path).sort();
    const blockedPaths = report.files
      .filter((row) => row.role === 'coupled' || row.role === 'test')
      .map((row) => ({
        path: row.path,
        reason: row.role === 'coupled'
          ? '平台耦合文件（boundary）：先做边界拆分/适配器，不能直接语义转写'
          : '测试源集：不参与转写',
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
    root = rootArg;
    for (const rel of includePaths) {
      const src = stripBom(readText(join(root, rel), '源码'));
      const info = parseSource(rel, src, cfg, 'jvm');
      files.push({
        rel, loc: info.loc, packageName: info.pkg,
        imports: info.imports.map((item) => ({ path: item.fqn, line: item.line })),
        symbols: collectSymbols(src, rel, cfg),
        src, masked: stripMask(src),
        role: 'include', blockedReason: null,
      });
    }
    for (const blocked of blockedPaths) {
      const src = stripBom(readText(join(root, blocked.path), '源码'));
      files.push({
        rel: blocked.path, loc: countLines(src), packageName: '',
        imports: [], symbols: [], src, masked: stripMask(src),
        role: 'blocked', blockedReason: blocked.reason,
      });
    }
    files.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  // ---- harness / --exclude：在风险/API/槽分类之前剔除，确保不计入 slots/agentSlots/agentLines ----
  const harnessFiles: { path: string; pattern: string }[] = [];
  const excludedFiles: { path: string; pattern: string }[] = [];
  const keptFiles: SourceFileModel[] = [];
  for (const file of files) {
    const matchedPattern = options.exclude.find((pattern) => globMatches(file.rel, pattern));
    if (matchedPattern !== undefined) {
      excludedFiles.push({ path: file.rel, pattern: matchedPattern });
      continue;
    }
    // 默认只把 include 里的 harness 类文件单列；blocked（coupled/test）本来就不进转写面，保留原分类
    const harnessPattern = options.includeHarness || file.role !== 'include' ? null : harnessPatternOf(file.rel);
    if (harnessPattern !== null) {
      harnessFiles.push({ path: file.rel, pattern: harnessPattern });
      continue;
    }
    keptFiles.push(file);
  }
  files = keptFiles;
  harnessFiles.sort((a, b) => a.path.localeCompare(b.path));
  excludedFiles.sort((a, b) => a.path.localeCompare(b.path));
  if (harnessFiles.length > 0) {
    warnings.push('harness-excluded：' + harnessFiles.length + ' 个 harness 类文件不进转写面（' +
      harnessFiles.map((item) => item.path).join(', ') + '）；确需转写加 --include-harness');
  }
  if (excludedFiles.length > 0) {
    warnings.push('exclude-files：--exclude 排除 ' + excludedFiles.length + ' 个文件（' +
      excludedFiles.map((item) => item.path + ' ← ' + item.pattern).join(', ') + '）');
  }

  const allRisks: RiskHit[] = [];
  const allApis: ApiHit[] = [];
  for (const file of files) {
    if (file.role !== 'include') continue;
    allRisks.push(...detectRisks(file));
    allApis.push(...detectApis(file, mappingCatalog.mappings));
  }
  allRisks.sort((a, b) => (a.file !== b.file ? a.file.localeCompare(b.file) : a.line - b.line || a.id.localeCompare(b.id)));
  allApis.sort((a, b) => (a.file !== b.file ? a.file.localeCompare(b.file) : a.line - b.line || a.api.localeCompare(b.api)));

  const golden = loadGolden(options.golden, warnings);
  const acceptance = buildAcceptance(options, golden, warnings);

  const ruleIds = new Set<string>();
  for (const rule of ruleCatalog.rules) {
    if (ALWAYS_RULE_IDS.includes(rule.id)) ruleIds.add(rule.id);
  }
  for (const risk of allRisks) for (const ruleId of risk.rules) ruleIds.add(ruleId);
  const arktsRules = ruleCatalog.rules.filter((rule) => ruleIds.has(rule.id)).sort((a, b) => a.id.localeCompare(b.id));

  const edits: FileEdit[] = [];
  for (const file of files) edits.push(classifyFile(file, allRisks, allApis));
  warnings.push(...collectDataClassResiduals(files, edits));

  const agentSlots: AgentSlot[] = [];
  for (const edit of edits) for (const slot of edit.agent) agentSlots.push(slot);
  agentSlots.sort((a, b) => (a.file !== b.file ? a.file.localeCompare(b.file) : a.line - b.line || a.symbol.localeCompare(b.symbol)));
  // 稳定唯一 ID：file + line + symbol (+ occurrence)；sha1 截断，冲突时自动加长（仍确定性）
  agentSlots.sort((a, b) => (a.file !== b.file ? a.file.localeCompare(b.file)
    : a.line !== b.line ? a.line - b.line
      : a.endLine !== b.endLine ? a.endLine - b.endLine
        : a.symbol !== b.symbol ? a.symbol.localeCompare(b.symbol)
          : a.kind.localeCompare(b.kind)));
  const usedIds = new Set<string>();
  const occurrences = new Map<string, number>();
  for (const slot of agentSlots) {
    const base = slot.file + '\u0000' + slot.line + '\u0000' + slot.symbol;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    const digest = sha1(base + '\u0000' + occurrence);
    let length = 8;
    let id = 'as-' + digest.slice(0, length);
    while (usedIds.has(id)) {
      length += 4;
      if (length > 40) throw new RuntimeFailure('agentSlot ID 无法唯一化：' + base);
      id = 'as-' + digest.slice(0, length);
    }
    usedIds.add(id);
    slot.id = id;
    slot.acceptance = ['lint', 'fidelity'];
  }
  const slotIds = agentSlots.map((slot) => slot.id);
  if (new Set(slotIds).size !== agentSlots.length) {
    throw new RuntimeFailure('agentSlot ID 不唯一：' + slotIds.length + ' slots / ' + new Set(slotIds).size + ' unique');
  }
  for (const edit of edits) {
    edit.auto.sort((a, b) => (a.line !== b.line ? a.line - b.line : a.id.localeCompare(b.id)));
    edit.agent.sort((a, b) => (a.line !== b.line ? a.line - b.line : a.symbol.localeCompare(b.symbol)));
    edit.blocked.sort((a, b) => (a.line !== b.line ? a.line - b.line : (a.symbol ?? '').localeCompare(b.symbol ?? '')));
  }

  const batchId = 'batch-' + sha1(agentSlots.map((slot) => slot.id + ':' + slot.file + ':' + slot.line + ':' + slot.symbol).join('|')).slice(0, 10);
  const autoActions = edits.flatMap((edit) => edit.auto);
  const blockedItems = edits.flatMap((edit) => edit.blocked);
  const counts = {
    auto: autoActions.length,
    agent: agentSlots.filter((slot) => slot.kind !== 'imports').length,
    blocked: blockedItems.length,
    agentSlots: agentSlots.length,
    autoLines: autoActions.reduce((sum, action) => sum + action.lines, 0),
    agentLines: agentSlots.reduce((sum, slot) => sum + slot.lineCount, 0),
    blockedLines: blockedItems.reduce((sum, item) => sum + item.lines, 0),
  };

  const manualPoints = buildManualPoints(agentSlots, blockedItems, golden, options);
  const summary = {
    files: files.length,
    includeFiles: files.filter((file) => file.role === 'include').length,
    blockedFiles: files.filter((file) => file.role === 'blocked').length,
    symbols: files.reduce((sum, file) => sum + file.symbols.length, 0),
    risks: allRisks.length,
    androidApis: allApis.length,
    rules: arktsRules.length,
    manualPoints: manualPoints.length,
    harnessFiles: harnessFiles.length,
    excludedFiles: excludedFiles.length,
    ...counts,
  };

  const pack: TranscribePack = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    batchId,
    source: {
      mode, lang: 'jvm',
      closureDir: closureDir === null ? null : options.closure,
      root: rootArg === null ? null : options.root,
      entry: entryArg,
      rulesDir: options.rulesDir,
      rulesGeneratedBy: 'arkts-query',
      sdk: options.sdk,
      harmonyProject: options.harmonyProject,
      golden: options.golden,
      fidelityKey: options.fidelityKey,
    },
    summary,
    files: files.map((file) => {
      const edit = edits.find((item) => item.path === file.rel);
      return {
        path: file.rel, loc: file.loc, package: file.packageName, role: file.role,
        blockedReason: file.blockedReason,
        symbols: file.symbols,
        risks: sortedUnique(allRisks.filter((risk) => risk.file === file.rel).map((risk) => risk.id)),
        androidApis: sortedUnique(allApis.filter((api) => api.file === file.rel).map((api) => api.api)),
        edit: {
          auto: edit?.auto.length ?? 0,
          agent: edit?.agent.length ?? 0,
          blocked: edit?.blocked.length ?? 0,
        },
      };
    }),
    harnessFiles,
    excludedFiles,
    risks: allRisks,
    androidApis: allApis,
    arktsRules,
    golden,
    acceptance,
    manualPoints,
    editPlan: {
      batch: {
        id: batchId,
        instruction: '一个切片一个批次：只填 agentSlots（按槽填写），不要读整文件、不要逐文件调用；auto 交给模板/脚本，blocked 不要尝试。',
        slotIds,
      },
      files: edits,
      counts,
    },
    warnings: sortedUnique(warnings),
    tokenBudget: {
      promptChars: 0, promptTokens: 0, taskJsonBytes: 0, taskJsonTokens: 0,
      agentSlotTokens: agentSlots.reduce((sum, slot) => sum + slot.tokenEstimate, 0),
      totalTokens: 0,
    },
  };

  // tokenBudget 与 prompt 正文互相引用，迭代到不动点（数字位数稳定后 1-2 轮收敛）
  const agentSlotTokens = agentSlots.reduce((sum, slot) => sum + slot.tokenEstimate, 0);
  pack.tokenBudget = {
    promptChars: 0, promptTokens: 0, taskJsonBytes: 0, taskJsonTokens: 0,
    agentSlotTokens, totalTokens: 0,
  };
  let prompt = renderPromptMd(pack);
  for (let round = 0; round < 8; round++) {
    const jsonText = JSON.stringify(pack, null, 2) + '\n';
    const next = {
      promptChars: prompt.length,
      promptTokens: Math.ceil(prompt.length / 4),
      taskJsonBytes: Buffer.byteLength(jsonText, 'utf8'),
      taskJsonTokens: Math.ceil(jsonText.length / 4),
      agentSlotTokens,
      totalTokens: Math.ceil(prompt.length / 4) + agentSlotTokens,
    };
    const changed = JSON.stringify(next) !== JSON.stringify(pack.tokenBudget);
    pack.tokenBudget = next;
    prompt = renderPromptMd(pack);
    if (!changed) break;
  }
  return { pack, prompt, warnings: pack.warnings };
}

export function renderPromptMd(pack: TranscribePack): string {
  const lines: string[] = [];
  lines.push('# 语义转写任务包：' + pack.batchId);
  lines.push('');
  lines.push('> 由 transcribe-pack 确定性生成；不调用 LLM、不联网、不改上游源码。manualPoints 是 agent 待办（不是人工）。');
  lines.push('');
  lines.push('## 批次（一个切片一个批次）');
  lines.push('');
  lines.push('- batchId：' + pack.batchId);
  lines.push('- 输入：' + (pack.source.mode === 'closure'
    ? 'closure ' + (pack.source.closureDir ?? '')
    : 'root ' + (pack.source.root ?? '') + ' / entry ' + (pack.source.entry ?? '')));
  lines.push('- 文件 ' + pack.summary.files + '（include ' + pack.summary.includeFiles + ' / blocked ' + pack.summary.blockedFiles + '）'
    + '；符号 ' + pack.summary.symbols + '；风险 ' + pack.summary.risks + '；规则 ' + pack.summary.rules);
  lines.push('- 转写面：计入 ' + pack.summary.files + ' 文件（include ' + pack.summary.includeFiles +
    ' / blocked ' + pack.summary.blockedFiles + '）；排除 harness ' + pack.summary.harnessFiles +
    ' 文件（--include-harness 可关闭默认）/ --exclude ' + pack.summary.excludedFiles + ' 文件');
  if (pack.harnessFiles.length > 0 || pack.excludedFiles.length > 0) {
    lines.push('');
    lines.push('### 排除文件（不转写、不要读）');
    for (const item of pack.harnessFiles) lines.push('- harness  ' + item.path + '（' + item.pattern + '）');
    for (const item of pack.excludedFiles) lines.push('- --exclude  ' + item.path + '（' + item.pattern + '）');
  }
  lines.push('- editPlan：auto ' + pack.editPlan.counts.auto + ' / agent ' + pack.editPlan.counts.agent
    + ' / blocked ' + pack.editPlan.counts.blocked + '；agentSlots ' + pack.editPlan.counts.agentSlots
    + '（auto 行 ' + pack.editPlan.counts.autoLines + ' / agent 行 ' + pack.editPlan.counts.agentLines
    + ' / blocked 行 ' + pack.editPlan.counts.blockedLines + '）');
  lines.push('');
  lines.push('**硬规则**：只填 agentSlots；auto 由模板/脚本直接做；blocked 不要尝试；不要浏览整文件、不要按文件逐个调用；一次批次完成。');
  lines.push('');
  lines.push('## 文件与 auto（脚本/模板可直接生成）');
  lines.push('');
  for (const file of pack.editPlan.files) {
    lines.push('### ' + file.path + (file.role === 'blocked' ? '（blocked）' : ''));
    if (file.blockedReason !== null) lines.push('- blocked：' + file.blockedReason);
    if (file.auto.length === 0 && file.role === 'include') lines.push('- auto：无');
    for (const action of file.auto) {
      lines.push('- [' + action.template + '] ' + action.symbol + '（L' + action.line + '，' + action.lines + ' 行）');
      for (const targetLine of action.target.split('\n')) lines.push('    ' + targetLine);
    }
    lines.push('');
  }
  lines.push('## agentSlots（只填这些，最小范围）');
  lines.push('');
  if (pack.editPlan.batch.slotIds.length === 0) lines.push('（无）');
  for (const file of pack.editPlan.files) {
    for (const slot of file.agent) {
      lines.push('### ' + slot.id + '  ' + slot.file + ' :: ' + slot.symbol + '（L' + slot.line + '-' + slot.endLine + '，' + slot.lineCount + ' 行）');
      lines.push('- 签名：' + slot.signature);
      lines.push('- 风险：' + (slot.risks.length > 0 ? slot.risks.join(', ') : '（无显式风险）'));
      lines.push('- 规则：' + (slot.rules.length > 0 ? slot.rules.join(', ') : '（无）'));
      lines.push('- 相关 API：' + (slot.apis.length > 0 ? slot.apis.join(', ') : '（无）'));
      lines.push('- 上下文：' + slot.context);
      if (slot.scaffold !== null) {
        lines.push('- scaffold（C5，只生成壳，不算 auto）：');
        for (const scaffoldLine of slot.scaffold.split('\n')) lines.push('    ' + scaffoldLine);
      }
      lines.push('- 验收：' + slot.acceptance.join(' + '));
      lines.push('');
    }
  }
  lines.push('## blocked（不要尝试，记录原因）');
  lines.push('');
  if (pack.editPlan.files.every((file) => file.blocked.length === 0)) lines.push('（无）');
  for (const file of pack.editPlan.files) {
    for (const item of file.blocked) {
      lines.push('- ' + (item.symbol ?? item.file) + '（' + item.file + ':' + item.line + '）：' + item.reason);
    }
  }
  lines.push('');
  lines.push('## Android API 到 Harmony 映射');
  lines.push('');
  if (pack.androidApis.length === 0) lines.push('（无）');
  for (const api of pack.androidApis) {
    const target = api.status === 'manual'
      ? '人工迁移' + (api.harmony !== null ? '（参考 ' + api.harmony + '）' : '')
      : (api.harmony ?? '未映射');
    const deprecated = api.deprecated ? '（deprecated：映射已废弃，需复核）' : '';
    lines.push('- ' + api.file + ':' + api.line + '  ' + api.api + ' → ' + target + '（' + api.status + '）' + deprecated + (api.note !== '' ? '：' + api.note : ''));
  }
  lines.push('');
  lines.push('## ArkTS 规则（必须遵守）');
  lines.push('');
  lines.push('规则来源：rules/arkts-rules.json（由 cli/arkts-query.ts 生成，本工具只读、不联网）。');
  if (pack.arktsRules.length === 0) lines.push('（rules 缺失：先 node cli/arkts-query.ts --refresh 生成）');
  for (const rule of pack.arktsRules) {
    lines.push('- ' + rule.id + ' [' + rule.severity + '] ' + rule.title + (rule.fix !== '' ? '；修法：' + rule.fix : ''));
  }
  lines.push('');
  lines.push('## golden 场景');
  lines.push('');
  if (pack.golden === null) lines.push('（缺 golden：先用 gen-golden 生成）');
  else {
    lines.push('- ' + pack.golden.path + '：' + pack.golden.scenarios.length + ' 个场景');
    for (const scenario of pack.golden.scenarios) lines.push('  - ' + scenario);
  }
  lines.push('');
  lines.push('## 验收命令（逐条执行）');
  lines.push('');
  for (const item of pack.acceptance) {
    lines.push('### ' + item.id + '（expected exit ' + item.expectedExit + '，' + item.status + '）');
    lines.push(item.command === null ? '- 待补：' + item.note : '    ' + item.command);
    lines.push('');
  }
  lines.push('## manualPoints（agent 待办）');
  lines.push('');
  if (pack.manualPoints.length === 0) lines.push('（无）');
  for (const point of pack.manualPoints) lines.push('- ' + point.id + ' [' + point.kind + '/' + point.severity + '] ' + point.title + '：' + point.detail);
  lines.push('');
  lines.push('## token 预算');
  lines.push('');
  lines.push('- prompt：' + pack.tokenBudget.promptChars + ' 字符 ≈ ' + pack.tokenBudget.promptTokens + ' tokens');
  lines.push('- task JSON：' + pack.tokenBudget.taskJsonBytes + ' 字节 ≈ ' + pack.tokenBudget.taskJsonTokens + ' tokens');
  lines.push('- agentSlots：≈ ' + pack.tokenBudget.agentSlotTokens + ' tokens');
  lines.push('- 合计（prompt + slots）：≈ ' + pack.tokenBudget.totalTokens + ' tokens');
  lines.push('');
  lines.push('## 限制');
  lines.push('');
  lines.push('- 本工具只生成任务定义，不转写、不调用 LLM、不联网、不改源码；auto 的 target 是模板输出，落盘由脚本/agent 执行。');
  lines.push('- 风险/API 检测是静态规则（不含类型推断）；不确定处已进 manualPoints，不要猜。');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- CLI

interface CliArgs {
  closure: string | null;
  root: string | null;
  entry: string | null;
  lang: string;
  out: string;
  fidelityKey: string | null;
  golden: string | null;
  rules: string;
  sdk: string | null;
  harmonyProject: string | null;
  exclude: string[];
  includeHarness: boolean;
  json: boolean;
  md: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    closure: null, root: null, entry: null, lang: 'jvm', out: DEFAULT_OUT,
    fidelityKey: null, golden: null, rules: DEFAULT_RULES_DIR, sdk: null, harmonyProject: null,
    exclude: [], includeHarness: false,
    json: false, md: false, help: false,
  };
  const valueFlags = new Set(['closure', 'root', 'entry', 'lang', 'out', 'fidelity-key', 'golden', 'rules', 'sdk', 'harmony-project', 'exclude']);
  const boolFlags = new Set(['json', 'md', 'help', 'h', 'include-harness']);
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new UsageError('无法识别的参数：' + token);
    const eq = token.indexOf('=');
    const name = eq > 2 ? token.slice(2, eq) : token.slice(2);
    let value = eq > 2 ? token.slice(eq + 1) : null;
    if (valueFlags.has(name)) {
      if (value === null) {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--')) throw new UsageError('参数 --' + name + ' 缺少取值');
        value = next;
        index++;
      }
      if (value === '') throw new UsageError('参数 --' + name + ' 不能为空');
      if (name === 'closure') args.closure = value;
      else if (name === 'root') args.root = value;
      else if (name === 'entry') args.entry = value;
      else if (name === 'lang') args.lang = value;
      else if (name === 'out') args.out = value;
      else if (name === 'fidelity-key') args.fidelityKey = value;
      else if (name === 'golden') args.golden = value;
      else if (name === 'rules') args.rules = value;
      else if (name === 'sdk') args.sdk = value;
      else if (name === 'harmony-project') args.harmonyProject = value;
      else if (name === 'exclude') args.exclude.push(value);
      continue;
    }
    if (boolFlags.has(name)) {
      if (name === 'json') args.json = true;
      else if (name === 'md') args.md = true;
      else if (name === 'include-harness') args.includeHarness = true;
      else args.help = true;
      continue;
    }
    throw new UsageError('未知参数：--' + name);
  }
  if (args.json && args.md) throw new UsageError('--json 与 --md 只能二选一');
  if (!args.help) {
    if (args.closure !== null && (args.root !== null || args.entry !== null)) throw new UsageError('--closure 与 --root/--entry 只能二选一');
    if (args.closure === null && (args.root === null || args.entry === null)) throw new UsageError('需要 --closure <dir>，或同时给 --root <dir> 与 --entry <file>');
  }
  return args;
}

export function main(): void {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error('transcribe-pack: ' + error.message);
      console.error('用 --help 看用法');
      process.exit(2);
    }
    throw error;
  }
  if (args.help) { console.log(USAGE); return; }
  if (args.lang !== 'jvm') {
    console.error('transcribe-pack: 只支持 --lang jvm，实际：' + args.lang);
    process.exit(2);
  }
  const outDir = resolve(args.out);
  if (existsSync(outDir) && !statSync(outDir).isDirectory()) {
    console.error('transcribe-pack: --out 是文件而不是目录：' + outDir);
    process.exit(2);
  }
  try {
    const options: TranscribeOptions = {
      closure: args.closure, root: args.root, entry: args.entry, lang: args.lang, out: args.out,
      fidelityKey: args.fidelityKey, golden: args.golden, rulesDir: args.rules, sdk: args.sdk,
      harmonyProject: args.harmonyProject,
      exclude: args.exclude, includeHarness: args.includeHarness,
    };
    const result = buildTranscribePack(options);
    ensureDir(outDir);
    const jsonPath = join(outDir, 'transcription-task.json');
    const promptPath = join(outDir, 'prompt.md');
    writeFileSync(jsonPath, JSON.stringify(result.pack, null, 2) + '\n', 'utf8');
    writeFileSync(promptPath, result.prompt, 'utf8');
    if (args.json) {
      process.stdout.write(JSON.stringify(result.pack, null, 2) + '\n');
      return;
    }
    if (args.md) {
      process.stdout.write(result.prompt);
      return;
    }
    const counts = result.pack.editPlan.counts;
    const lines = [
      'transcribe-pack: ' + result.pack.batchId,
      '输入 ' + result.pack.source.mode + '  |  文件 ' + result.pack.summary.files + '（include ' + result.pack.summary.includeFiles + ' / blocked ' + result.pack.summary.blockedFiles + '）',
      '转写面 ' + result.pack.summary.files + ' 文件；排除 harness ' + result.pack.summary.harnessFiles + ' / --exclude ' + result.pack.summary.excludedFiles,
      '符号 ' + result.pack.summary.symbols + ' / 风险 ' + result.pack.summary.risks + ' / Android API ' + result.pack.summary.androidApis + ' / 规则 ' + result.pack.summary.rules,
      'editPlan：auto ' + counts.auto + ' / agent ' + counts.agent + ' / blocked ' + counts.blocked + '；agentSlots ' + counts.agentSlots,
      '行数：auto ' + counts.autoLines + ' / agent ' + counts.agentLines + ' / blocked ' + counts.blockedLines,
      'manualPoints ' + result.pack.manualPoints.length + '；token 预算 ≈ ' + result.pack.tokenBudget.totalTokens,
      '已写 ' + relativeTo(process.cwd(), jsonPath) + ' 与 ' + relativeTo(process.cwd(), promptPath),
    ];
    if (result.pack.warnings.length > 0) {
      lines.push('warnings：');
      for (const warning of result.pack.warnings) lines.push('  - ' + warning);
    }
    console.log(lines.join('\n'));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error('transcribe-pack: ' + error.message);
      process.exit(2);
    }
    console.error('transcribe-pack: ' + (error as Error).message);
    process.exit(1);
  }
}

const invokedDirectly = (() => {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try { return fileURLToPath(import.meta.url) === resolve(argv1); } catch { return false; }
})();

if (invokedDirectly) main();
