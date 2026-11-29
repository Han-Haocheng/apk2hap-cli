#!/usr/bin/env node
/**
 * arkts-query —— 本地 ArkTS/HarmonyOS API + ArkTS 规则 + Android 等价映射查询（零依赖、不联网）。
 *
 * 索引：扫描 OpenHarmony SDK 的 ets/api、ets/kits、ets/component、ets/arkts（只读，不拷进仓库），
 * 把声明（module/name/kind/signature/@since/@deprecated/@permission/doc/file:line）写成确定性 JSON；
 * 默认输出 out/arkts-index（gitignored）。规则与等价映射分别从 rules/api-mapping.md、
 * rules/arkts-restrictions.md 生成 rules/*.json；android-equivalence.json 为 schema 2（含 sourceSha256/manualRules），
 * harmony 列出现中文散文直接报错。
 *
 * 版本守卫：SDK 元数据来自 ets/oh-uni-package.json；给 --project 时读 build-profile 的 compileSdkVersion，
 * 与 SDK platformVersion 不一致 → exit 2。
 *
 * 用法：
 *   apk2hap arkts-query [--sdk <sdk>] [--index <dir>] [--project <harmony工程>]
 *        [--build|--refresh] [--query <text>] [--kind api|rule|android|platform|all] [--module <m>]
 *        [--android <api>] [--rule <id>] [--limit N] [--json] [--report <json>] [--rules-dir <dir>]
 *
 * 退出码：0 = 查询成功（0 命中也是 0）；1 = 索引/解析失败；2 = 用法错误或版本不一致。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRoot } from '../repo-root.ts';

const SCHEMA_VERSION = 1;
/** android-equivalence.json 的契约版本（与索引/规则的 schema 1 独立）。 */
const EQUIVALENCE_SCHEMA = 2;
const INDEX_TOOL = 'arkts-query';
const DEFAULT_INDEX = 'out/arkts-index';
const MAX_DOC = 240;
const MAX_SIGNATURE = 200;
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 20;

const USAGE = [
  '用法：',
  '  apk2hap arkts-query [--sdk <sdk>] [--index <dir>] [--project <harmony工程>]',
  '       [--build|--refresh] [--query <text>] [--kind api|rule|android|platform|all] [--module <m>]',
  '       [--android <api>] [--rule <id>] [--limit N] [--json] [--report <json>] [--rules-dir <dir>]',
  '  源码树：node cli/arkts-query.ts …（参数同上）',
  '',
  'SDK API / ArkTS 规则 / Android 等价映射的本地查询（零依赖、不联网、不拷 SDK 进仓库）。',
  '',
  '参数：',
  '  --sdk <dir>      OpenHarmony SDK 根（含 ets/oh-uni-package.json）；默认 $OHOS_BASE_SDK_HOME，',
  '                   两者都没给时直接报错（issue #26 起不再回退任何写死的内置路径）',
  '  --index <dir>    索引目录（默认 out/arkts-index，gitignored）；缺失时自动 build；不能位于 SDK 内',
  '  --build          强制重建索引；--refresh 同义',
  '  --project <dir>  鸿蒙工程根：读 build-profile 的 compileSdkVersion 与 SDK platformVersion 比对，',
  '                   不一致 exit 2（版本守卫）',
  '  --query <text>   关键词：按 exact > prefix > 子串排序（api 搜 name/module/signature/doc；rule 搜 id/title/meaning/fix；android 搜 android/harmony）',
  '  --kind <k>       限定结果类型：api | rule | android | platform | all（默认 all）',
  '  --module <m>     只查某个 module（如 @ohos.data.relationalStore 或 relationalStore 子串）',
  '  --android <api>  Android → Harmony 等价映射查询（如 RoomDatabase）',
  '  --rule <id>      ArkTS 规则查询（如 arkts-no-as-const 或平台限制 reflect-apply）',
  '  --limit <n>      最多返回 n 条（默认 ' + DEFAULT_LIMIT + '，上限 ' + MAX_LIMIT + '）',
  '  --json           stdout 只输出结构化 JSON',
  '  --report <path>  把同一份 JSON 写到文件',
  '  --rules-dir <d>  rules/*.md 所在目录（默认仓库 rules/；同时生成 android-equivalence.json / arkts-rules.json）',
  '  --help, -h       显示本帮助',
  '',
  'JSON 字段：{ ok, kind, query, sdk{apiVersion,platformVersion,version,releaseType}, project, index{built,files,declarations},',
  '  counts{api,rules,platform,mappings}, results[] }；api 结果含 module/name/kind/signature/since/deprecated/permission/doc/file/line；',
  '  rule 结果含 id/title/ruleKind/platform/severity/meaning/trigger/fix/source；android 结果含 android/harmony/mappingKind/automation/deprecated/note/source。',
  '',
  '退出码：0 = 查询成功（含 0 命中）；1 = 索引/解析失败；2 = 用法错误或版本不一致。',
].join('\n');

interface QueryArgs {
  sdk: string | null;
  index: string;
  project: string | null;
  build: boolean;
  refresh: boolean;
  query: string | null;
  kind: string;
  module: string | null;
  android: string | null;
  rule: string | null;
  limit: number;
  json: boolean;
  report: string | null;
  rulesDir: string | null;
  help: boolean;
}

const VALUE_OPTS = new Set(['sdk', 'index', 'project', 'query', 'kind', 'module', 'android', 'rule', 'limit', 'report', 'rules-dir']);
const BOOL_OPTS = new Set(['build', 'refresh', 'json', 'help']);

function fail(message: string, code: number): never {
  console.error('arkts-query: ' + message);
  process.exit(code);
}

function parseArgs(argv: string[]): QueryArgs {
  const args: QueryArgs = {
    sdk: null, index: DEFAULT_INDEX, project: null, build: false, refresh: false,
    query: null, kind: 'all', module: null, android: null, rule: null,
    limit: DEFAULT_LIMIT, json: false, report: null, rulesDir: null, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') { args.help = true; continue; }
    if (!token.startsWith('--')) fail('无法识别的参数：' + token, 2);
    const eq = token.indexOf('=');
    const key = eq > 2 ? token.slice(2, eq) : token.slice(2);
    const inline = eq > 2 ? token.slice(eq + 1) : null;
    if (BOOL_OPTS.has(key)) {
      if (inline !== null) fail('参数 --' + key + ' 是开关，不能带取值', 2);
      if (key === 'build') args.build = true;
      else if (key === 'refresh') args.refresh = true;
      else if (key === 'json') args.json = true;
      else args.help = true;
      continue;
    }
    if (!VALUE_OPTS.has(key)) fail('未知参数：--' + key, 2);
    let value: string;
    if (inline !== null) {
      value = inline;
    } else {
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('--')) fail('参数 --' + key + ' 缺少取值', 2);
      value = next;
      i++;
    }
    if (key === 'sdk') args.sdk = value;
    else if (key === 'index') args.index = value;
    else if (key === 'project') args.project = value;
    else if (key === 'query') args.query = value;
    else if (key === 'kind') args.kind = value;
    else if (key === 'module') args.module = value;
    else if (key === 'android') args.android = value;
    else if (key === 'rule') args.rule = value;
    else if (key === 'limit') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) fail('--limit 必须是正整数：' + value, 2);
      args.limit = Math.min(parsed, MAX_LIMIT);
    } else if (key === 'report') args.report = value;
    else args.rulesDir = value;
  }
  if (['api', 'rule', 'android', 'platform', 'all'].indexOf(args.kind) < 0) fail('--kind 只能是 api | rule | android | platform | all：' + args.kind, 2);
  return args;
}

function comparePath(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function isInsideOrEqual(parent: string, child: string): boolean {
  const p = comparePath(resolve(parent));
  const c = comparePath(resolve(child));
  const prefix = p.endsWith(sep) ? p : p + sep;
  return c === p || c.startsWith(prefix);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function writeJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

interface SdkMetadata {
  apiVersion: string;
  platformVersion: string;
  version: string;
  releaseType: string;
}

function readSdkMetadata(sdkRoot: string): SdkMetadata {
  const path = join(sdkRoot, 'ets', 'oh-uni-package.json');
  if (!existsSync(path)) fail('找不到 SDK 元数据：' + path + '（--sdk 应指向含 ets/oh-uni-package.json 的目录）', 2);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    fail('SDK 元数据不是合法 JSON：' + path, 2);
  }
  const meta = parsed as Record<string, unknown>;
  const apiVersion = typeof meta.apiVersion === 'string' ? meta.apiVersion : '';
  const platformVersion = typeof meta.platformVersion === 'string' ? meta.platformVersion : '';
  const version = typeof meta.version === 'string' ? meta.version : '';
  const releaseType = typeof meta.releaseType === 'string' ? meta.releaseType : '';
  if (apiVersion === '' || platformVersion === '') fail('SDK 元数据缺 apiVersion/platformVersion：' + path, 2);
  return { apiVersion, platformVersion, version, releaseType };
}

interface ProjectCheck {
  dir: string;
  compileSdkVersion: string;
  match: boolean;
}

function readCompileSdkVersion(projectDir: string): string {
  const candidates = ['build-profile.json5', 'build-profile.json', join('AppScope', 'build-profile.json5')];
  for (const name of candidates) {
    const path = join(projectDir, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    const match = /["']?compileSdkVersion["']?\s*:\s*["']?([0-9][0-9.]*)/.exec(text);
    if (match !== null) return match[1];
  }
  fail('--project 里找不到 compileSdkVersion（build-profile.json5）：' + projectDir, 2);
}

/* ---------------------------------------------------------------- SDK 声明解析 */

interface DeclEntry {
  module: string;
  name: string;
  kind: string;
  signature: string;
  since: string | null;
  deprecated: string | null;
  permission: string | null;
  doc: string;
  file: string;
  line: number;
}

const DECL_RE = /^(?:export\s+)?(?:declare\s+)?(class|interface|enum|type|function|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/;
const NS_RE = /^(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][A-Za-z0-9_$]*)/;

function moduleOf(relPath: string): string {
  let rel = relPath.split(sep).join('/');
  if (rel.startsWith('ets/')) rel = rel.slice(4);
  const withoutExt = rel.replace(/\.d\.(ts|ets)$/, '').replace(/\.(ts|ets)$/, '');
  const base = withoutExt.split('/').pop() as string;
  if (base.startsWith('@')) return base;
  return withoutExt.split('/').join('.');
}

interface DocInfo {
  doc: string;
  since: string | null;
  deprecated: string | null;
  permission: string | null;
}

function parseDoc(raw: string): DocInfo {
  let text = raw.trim();
  if (text.startsWith('/**')) text = text.slice(3);
  if (text.endsWith('*/')) text = text.slice(0, -2);
  const lines = text.split('\n');
  const docLines: string[] = [];
  let since: string | null = null;
  let deprecated: string | null = null;
  const permissions: string[] = [];
  for (const line of lines) {
    const trimmed = line.replace(/^\s*\*\s?/, '').trim();
    if (trimmed === '') continue;
    if (trimmed.startsWith('@since')) {
      const value = trimmed.slice(6).trim();
      since = value.split(/\s+/)[0] || null;
      continue;
    }
    if (trimmed.startsWith('@deprecated')) {
      deprecated = trimmed.slice(11).trim();
      continue;
    }
    if (trimmed.startsWith('@permission')) {
      const value = trimmed.slice(11).trim();
      if (value !== '') permissions.push(value.split(/\s+/)[0]);
      continue;
    }
    if (trimmed.startsWith('@')) continue;
    docLines.push(trimmed);
  }
  let doc = docLines.join(' ').replace(/\s+/g, ' ').trim();
  if (doc.length > MAX_DOC) doc = doc.slice(0, MAX_DOC);
  return { doc, since, deprecated, permission: permissions.length === 0 ? null : permissions.join(',') };
}

function braceDelta(code: string): number {
  let delta = 0;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '{') delta++;
    else if (ch === '}') delta--;
  }
  return delta;
}

function signatureOf(line: string, kind: string): string {
  let sig = line.trim();
  if (kind === 'class' || kind === 'interface' || kind === 'enum' || kind === 'namespace') {
    const cut = sig.indexOf('{');
    if (cut >= 0) sig = sig.slice(0, cut);
  } else {
    const cut = sig.indexOf(';');
    if (cut >= 0) sig = sig.slice(0, cut);
  }
  sig = sig.replace(/\s+/g, ' ').trim();
  if (sig.length > MAX_SIGNATURE) sig = sig.slice(0, MAX_SIGNATURE);
  return sig;
}

function parseDtsFile(relPath: string, text: string): DeclEntry[] {
  const module = moduleOf(relPath);
  const lines = text.split('\n');
  const entries: DeclEntry[] = [];
  const namespaceStack: Array<{ name: string; openDepth: number }> = [];
  let depth = 0;
  let docRaw: string | null = null;
  let commentMode: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (commentMode !== null) {
      docRaw = commentMode === 'doc' ? (docRaw === null ? trimmed : docRaw + '\n' + trimmed) : docRaw;
      if (trimmed.endsWith('*/')) commentMode = null;
      continue;
    }
    if (trimmed.startsWith('/**')) {
      docRaw = trimmed;
      commentMode = trimmed.endsWith('*/') ? null : 'doc';
      if (commentMode === null) {
        // 单行 JSDoc：直接作为 pending doc
        docRaw = trimmed;
      }
      continue;
    }
    if (trimmed.startsWith('/*')) {
      docRaw = null;
      commentMode = trimmed.endsWith('*/') ? null : 'block';
      continue;
    }
    if (trimmed === '' || trimmed.startsWith('//')) continue;
    const nsMatch = NS_RE.exec(trimmed);
    if (nsMatch !== null && trimmed.indexOf('{') >= 0) {
      const fullName = namespaceStack.map((item) => item.name).concat(nsMatch[1]).join('.');
      const nsInfo = docRaw === null ? { doc: '', since: null, deprecated: null, permission: null } : parseDoc(docRaw);
      entries.push({
        module, name: fullName, kind: 'namespace', signature: signatureOf(trimmed, 'namespace'),
        since: nsInfo.since, deprecated: nsInfo.deprecated, permission: nsInfo.permission,
        doc: nsInfo.doc, file: relPath, line: i + 1,
      });
      namespaceStack.push({ name: nsMatch[1], openDepth: depth + 1 });
      depth += braceDelta(trimmed);
      while (namespaceStack.length > 0 && depth < namespaceStack[namespaceStack.length - 1].openDepth) namespaceStack.pop();
      docRaw = null;
      continue;
    }
    const declMatch = DECL_RE.exec(trimmed);
    if (declMatch !== null && depth === namespaceStack.length) {
      const kind = declMatch[1];
      const baseName = declMatch[2];
      const prefix = namespaceStack.map((item) => item.name).join('.');
      const fullName = prefix === '' ? baseName : prefix + '.' + baseName;
      const info = docRaw === null ? { doc: '', since: null, deprecated: null, permission: null } : parseDoc(docRaw);
      entries.push({
        module, name: fullName, kind, signature: signatureOf(trimmed, kind),
        since: info.since, deprecated: info.deprecated, permission: info.permission,
        doc: info.doc, file: relPath, line: i + 1,
      });
      docRaw = null;
    } else if (docRaw !== null && declMatch === null) {
      docRaw = null;
    }
    depth += braceDelta(trimmed);
    while (namespaceStack.length > 0 && depth < namespaceStack[namespaceStack.length - 1].openDepth) namespaceStack.pop();
  }
  return entries;
}

function walkSdkFiles(sdkRoot: string): string[] {
  const roots = ['api', 'kits', 'component', 'arkts'];
  const out: string[] = [];
  for (const name of roots) {
    const dir = join(sdkRoot, 'ets', name);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    walkDir(dir, sdkRoot, out);
  }
  out.sort();
  return out;
}

function walkDir(dir: string, root: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { walkDir(path, root, out); continue; }
    if (!entry.isFile()) continue;
    if (!/\.d\.(ts|ets)$/.test(entry.name)) continue;
    out.push(relative(root, path).split(sep).join('/'));
  }
}

/* ---------------------------------------------------------------- rules/*.md 解析与生成 */

type MappingKind = 'symbol' | 'method' | 'architecture' | 'none';
type MappingAutomation = 'measured' | 'inferred' | 'manual-only';

interface AndroidMapping {
  android: string;
  harmony: string;
  kind: MappingKind;
  automation: MappingAutomation;
  note: string;
  source: string;
  deprecated: boolean;
}

interface ManualRule {
  android: string;
  reason: string;
  source: string;
}

interface ArktsRule {
  id: string;
  title: string;
  kind: 'rule' | 'platform';
  platform: boolean;
  severity: string;
  meaning: string;
  trigger: string;
  fix: string;
  source: string;
}

interface RulesBundle {
  rules: ArktsRule[];
  mappings: AndroidMapping[];
  manualRules: ManualRule[];
  /** api-mapping.md 原文的 sha256（从 JSON 回读时沿用其中的 sourceSha256）。 */
  mappingSha256: string;
}

const BACKTICK = String.fromCharCode(96);

const MAPPING_KINDS: readonly string[] = ['symbol', 'method', 'architecture', 'none'];
const MAPPING_AUTOMATIONS: readonly string[] = ['measured', 'inferred', 'manual-only'];
/** harmony 列不允许出现 CJK 汉字/标点/全角字符：说明必须写进 note。 */
const CJK_TEXT = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
/** kind=none 的 harmony 占位符。 */
const NO_HARMONY = '—';
/** note 以此前缀开头表示映射已废弃；解析时剥离前缀并置 deprecated=true（不新增列）。 */
const DEPRECATED_PREFIX = 'DEPRECATED:';
/** 表格分隔行（`|---|` / `|:---:|---|`）：表头识别的结构性判据（表头 = 紧邻分隔行的上一行）。 */
function isTableSeparatorRow(line: string | undefined): boolean {
  if (line === undefined) return false;
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return false;
  const cells = trimmed.slice(1, -1).split('|');
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s/g, '')));
}

/** Markdown 表格行（首尾都为 `|`）。 */
const TABLE_ROW_LINE = /^\|(.+)\|$/;

const MANUAL_SECTION = /manual|无对应/i;

function stripCell(cell: string): string {
  return cell.split(BACKTICK).join('').replace(/\s+/g, ' ').trim();
}

function sectionSlug(section: string): string {
  return section
    .replace(/^#+\s*/, '')
    .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/** 同节内同一 android 重复：保留首条并留一条可诊断告警（文案与跨节重复区分）。 */
function warnSameSectionDuplicate(android: string, where: string): void {
  console.error('arkts-query: warning: android-mapping-duplicate：' + android + where +
    '（同节重复，保留首条并丢弃后续行）');
}

/** 表头/分隔行结构诊断：畸形表格必须在 stderr 留痕，不能静默吞行或静默生成垃圾规则。
 *  api-mapping.md 表格结构契约（与 rules/ 文档同步维护）：
 *  1) 表头 = 表格块首行（上一行不是表格行：空行/标题/普通文本）且下一行是 |---| 分隔行；
 *     表头只允许出现在表格块首行，出现第二组表头时必须告警。
 *  2) 分隔行只能紧跟在表头之后；出现在数据行之后属于畸形表格（D-1）：
 *     解析器保留该数据行、丢弃多余分隔行，并输出 android-mapping-stray-separator 告警。
 *  3) manual 节表格必须以「表头 + 分隔行」开头；首行缺分隔行时直接报错（fail-closed），
 *     因为无分隔行时表头与「首列为 Android 的数据行」无法区分（D-2）。
 */
function warnMappingStructure(code: string, message: string): void {
  console.error('arkts-query: warning: ' + code + '：' + message);
}

/** 取表格行的首格（用于告警上下文）；非表格行按普通文本处理。 */
function firstCellOf(line: string | undefined): string {
  if (line === undefined) return '';
  const row = TABLE_ROW_LINE.exec(line.trim());
  return row === null ? stripCell(line.trim()) : stripCell(row[1].split('|')[0]);
}

function parseApiMapping(text: string): { mappings: AndroidMapping[]; manualRules: ManualRule[] } {
  const mappings: AndroidMapping[] = [];
  // 与 mappings 一一对应：true = 该条由 manual 节生成（manual 节是「无对应」的权威来源）。
  const manualFlags: boolean[] = [];
  const manualRules: ManualRule[] = [];
  let section = '';
  let lineNo = 0;
  const reject = (message: string): never => fail('api-mapping.md:' + lineNo + ' ' + message, 1);
  // 同节去重：manual 节与数据表各自只保留首条，同节重复行在解析阶段丢弃并告警。
  const manualSeen = new Set<string>();
  const dataSeen = new Set<string>();
  const lines = text.split('\n');
  // 结构状态（按 ## 节重置）：本节是否已出现过表头；上一行被判定为表头并跳过的索引；
  // manual 节是否已确认过「表格首行 = 表头」。
  let headerSeen = false;
  let headerRowIndex = -1;
  let manualHeaderChecked = false;
  for (let index = 0; index < lines.length; index++) {
    lineNo = index + 1;
    const line = lines[index];
    const heading = /^##\s+(.+)$/.exec(line.trim());
    if (heading !== null) {
      section = heading[1].trim();
      headerSeen = false;
      headerRowIndex = -1;
      manualHeaderChecked = false;
      continue;
    }
    const row = TABLE_ROW_LINE.exec(line.trim());
    if (row === null) continue;
    const cells = row[1].split('|').map(stripCell);
    if (cells.length < 2) continue;
    if (cells[0] === '') continue;
    // 分隔行只能紧跟在表头之后。出现在数据行之后是畸形表格（D-1）：保留上一数据行、
    // 丢弃本分隔行，并告警——绝不能把上一数据行当表头静默吞掉。
    if (isTableSeparatorRow(line)) {
      if (index - 1 !== headerRowIndex) {
        warnMappingStructure('android-mapping-stray-separator',
          'api-mapping.md:' + lineNo + ' 分隔行前面不是表头（上一行是数据行 ' +
          firstCellOf(lines[index - 1]) + '）；已保留该数据行并忽略此分隔行，' +
          '表头必须是表格首行且紧跟分隔行（疑似第二组表头或多余分隔行）');
      }
      continue;
    }
    // 表头判定用结构性位置：表头 = 表格块首行（上一行不是表格行）且下一行是 |---| 分隔行。
    // 不再靠首列词表——否则 `API` / `平台` / `侧` / `端` 这类真实数据行会被静默吞掉。
    const previousIsTableRow = index > 0 && TABLE_ROW_LINE.test(lines[index - 1].trim());
    if (isTableSeparatorRow(lines[index + 1]) && !previousIsTableRow) {
      if (headerSeen) {
        warnMappingStructure('android-mapping-header-skip',
          'api-mapping.md:' + lineNo + ' 同一节内出现第二组表头（' + cells.join(' | ') + '），' +
          '已跳过该行与紧随的分隔行；表头只允许出现在表格首行，请检查是否把小标题表插进了数据表');
      }
      headerSeen = true;
      headerRowIndex = index;
      if (MANUAL_SECTION.test(section)) manualHeaderChecked = true;
      continue;
    }
    // manual 节（D-2）：表格首行必须是「表头 + 分隔行」。首行缺分隔行时无法与
    // 「首列为 Android 的数据行」区分，按 fail-closed 报错，而不是静默生成一条名为 Android 的规则。
    if (MANUAL_SECTION.test(section) && !manualHeaderChecked) {
      reject('manual 节表格首行必须是表头且紧跟 |---| 分隔行（缺分隔行时无法与数据行区分，fail-closed）：' +
        cells.join(' | '));
    }
    if (/Android/i.test(cells[0]) && /Harmony/i.test(cells[1] ?? '')) {
      // 兜底：5 列表头缺分隔行时仍按表头跳过，但必须告警，不能静默（D-2 同源问题）。
      warnMappingStructure('android-mapping-header-skip',
        'api-mapping.md:' + lineNo + ' 表头（' + cells.join(' | ') + '）缺少紧随的 |---| 分隔行，已按表头跳过；请补分隔行');
      continue;
    }
    const source = 'api-mapping.md#' + sectionSlug(section);
    if (MANUAL_SECTION.test(section)) {
      // manual 节：每行同时生成 kind=none 的 mapping 与 manualRules 记录，避免同一原因写两遍。
      const reason = cells[1] ?? '';
      if (reason === '') reject('manual 行的原因列不能为空：' + cells[0]);
      if (manualSeen.has(cells[0])) {
        warnSameSectionDuplicate(cells[0], ' 在 manual 节内重复出现');
        continue;
      }
      manualSeen.add(cells[0]);
      mappings.push({
        android: cells[0], harmony: NO_HARMONY, kind: 'none', automation: 'manual-only',
        note: reason, source, deprecated: false,
      });
      manualFlags.push(true);
      manualRules.push({ android: cells[0], reason, source });
      continue;
    }
    if (cells.length !== 5) {
      reject('列数必须为 5（Android | HarmonyOS | kind | automation | note），实际 ' + cells.length + ' 列：' + cells.join(' | '));
    }
    const android = cells[0];
    const harmony = cells[1];
    const kind = cells[2].toLowerCase();
    const automation = cells[3].toLowerCase();
    let note = cells[4];
    let deprecated = false;
    if (note.startsWith(DEPRECATED_PREFIX)) {
      deprecated = true;
      note = note.slice(DEPRECATED_PREFIX.length).trim();
    }
    if (harmony === '') reject('harmony 为空：' + android);
    if (CJK_TEXT.test(harmony)) {
      reject('harmony 含中文散文（' + harmony + '）：只允许纯净符号、kit 路径或架构级表达式，说明请写进 note');
    }
    if (MAPPING_KINDS.indexOf(kind) < 0) reject('kind 非法（' + cells[2] + '）：只允许 symbol | method | architecture | none');
    if (MAPPING_AUTOMATIONS.indexOf(automation) < 0) reject('automation 非法（' + cells[3] + '）：只允许 measured | inferred | manual-only');
    if (kind === 'none' && harmony !== NO_HARMONY) reject('kind=none 的 harmony 必须记为 ' + NO_HARMONY + '：' + android);
    if (dataSeen.has(android)) {
      warnSameSectionDuplicate(android, ' 在数据表内重复出现');
      continue;
    }
    dataSeen.add(android);
    mappings.push({
      android, harmony, kind: kind as MappingKind, automation: automation as MappingAutomation,
      note, source, deprecated,
    });
    manualFlags.push(false);
  }
  // 去重：统一按 android 建 Map<android, 记录>，manual 优先。同节重复在解析阶段已「保留首条 + 告警」丢弃，
  // 这里处理跨节重复：manual 节是权威来源——数据表重复写了 manual 节的行时丢弃数据表那条；
  // 与 manual 记录等价（kind=none + manual-only + harmony 占位 + 同一原因）视为同一条且不告警；
  // 不一致说明两侧描述冲突，告警但仍以 manual 为准（同一 android 不允许在两处各记一条）。
  const manualByAndroid = new Map(manualRules.map((rule) => [rule.android, rule]));
  const byAndroid = new Map<string, { mapping: AndroidMapping; manual: boolean }>();
  for (let index = 0; index < mappings.length; index++) {
    const mapping = mappings[index];
    const isManual = manualFlags[index];
    const existing = byAndroid.get(mapping.android);
    if (existing === undefined) {
      byAndroid.set(mapping.android, { mapping, manual: isManual });
      continue;
    }
    const manualRule = manualByAndroid.get(mapping.android);
    if (existing.manual && !isManual) {
      const equivalent = manualRule !== undefined && mapping.kind === 'none' && mapping.automation === 'manual-only' &&
        mapping.harmony === NO_HARMONY && mapping.note === manualRule.reason;
      if (!equivalent) {
        console.error('arkts-query: warning: android-mapping-duplicate：' + mapping.android +
          ' 同时出现在数据表与 manual 节（数据表 kind=' + mapping.kind + '），已按 manual 节记为 kind=none 并丢弃数据表重复行');
      }
      continue;
    }
    if (!existing.manual && isManual) {
      const equivalent = manualRule !== undefined && existing.mapping.kind === 'none' &&
        existing.mapping.automation === 'manual-only' && existing.mapping.harmony === NO_HARMONY &&
        existing.mapping.note === manualRule.reason;
      if (!equivalent) {
        console.error('arkts-query: warning: android-mapping-duplicate：' + mapping.android +
          ' 同时出现在数据表与 manual 节（数据表 kind=' + existing.mapping.kind + '），已按 manual 节记为 kind=none 并丢弃数据表重复行');
      }
      // manual 记录按解析位置保留（与旧实现一致），内容以 manual 为准。
      byAndroid.delete(mapping.android);
      byAndroid.set(mapping.android, { mapping, manual: true });
      continue;
    }
    // 同节重复已在解析阶段丢弃，这里只剩防御性保留首条。
  }
  const deduped: AndroidMapping[] = Array.from(byAndroid.values()).map((entry) => entry.mapping);
  const manualAndroid = new Set(manualRules.map((rule) => rule.android));
  for (const mapping of deduped) {
    if (mapping.kind === 'none' && !manualAndroid.has(mapping.android)) {
      fail('api-mapping.md：kind=none 的条目缺少 manual 记录：' + mapping.android, 1);
    }
  }
  for (const rule of manualRules) {
    if (!deduped.some((mapping) => mapping.android === rule.android && mapping.kind === 'none')) {
      fail('api-mapping.md：manual 记录没有对应的 kind=none 条目：' + rule.android, 1);
    }
  }
  return { mappings: deduped, manualRules };
}

function parseRestrictions(text: string): ArktsRule[] {
  const rules: ArktsRule[] = [];
  let section = '';
  for (const line of text.split('\n')) {
    const heading = /^##\s+(.+)$/.exec(line.trim());
    if (heading !== null) { section = heading[1].trim(); continue; }
    const row = /^\|(.+)\|$/.exec(line.trim());
    if (row === null) continue;
    const cells = row[1].split('|').map(stripCell);
    const isPlatform = /平台|运行时/.test(section);
    if (isPlatform) {
      if (cells.length < 6) continue;
      if (cells[0] === 'ID' || /^:?-{3,}:?$/.test(cells[0].replace(/\s/g, ''))) continue;
      const id = cells[0];
      if (!/^[a-z][a-z0-9-]+$/.test(id)) continue;
      const severity = cells[1].toLowerCase() === 'warn' ? 'warn' : 'error';
      const meaning = cells[2] ?? '';
      const trigger = cells[3] ?? '';
      const fix = cells[4] ?? '';
      const sourceDetail = cells[5] === '' ? '用户实测' : cells[5];
      rules.push({
        id,
        title: meaning.length > 60 ? meaning.slice(0, 57) + '…' : (meaning === '' ? id : meaning),
        kind: 'platform',
        platform: true,
        severity,
        meaning,
        trigger,
        fix,
        source: 'arkts-restrictions.md#platform（' + sourceDetail + '）',
      });
      continue;
    }
    if (cells.length < 4) continue;
    if (cells[0] === '规则' || /^:?-{3,}:?$/.test(cells[0].replace(/\s/g, ''))) continue;
    const id = cells[0];
    if (!/^arkts-[A-Za-z0-9-]+$/.test(id)) continue;
    const meaning = cells[3] ?? '';
    const fix = cells[4] ?? '';
    const severity = /WARN/.test(cells[1] + ' ' + cells[2]) ? 'warn' : 'error';
    const sectionName = section === '' || /先看这条|限制清单/.test(section) ? 'rules' : sectionSlug(section);
    rules.push({
      id,
      title: meaning.length > 60 ? meaning.slice(0, 60) : (meaning === '' ? id : meaning),
      kind: 'rule',
      platform: false,
      severity,
      meaning,
      trigger: '',
      fix,
      source: 'arkts-restrictions.md#' + sectionName,
    });
  }
  return rules;
}

function readRulesMd(rulesDir: string): RulesBundle {
  const mappingPath = join(rulesDir, 'api-mapping.md');
  const restrictionsPath = join(rulesDir, 'arkts-restrictions.md');
  const mappingText = existsSync(mappingPath) ? readFileSync(mappingPath, 'utf8') : '';
  const parsed = mappingText === '' ? { mappings: [], manualRules: [] } : parseApiMapping(mappingText);
  const rules = existsSync(restrictionsPath) ? parseRestrictions(readFileSync(restrictionsPath, 'utf8')) : [];
  return {
    rules,
    mappings: parsed.mappings,
    manualRules: parsed.manualRules,
    mappingSha256: sha256(mappingText),
  };
}

function writeGeneratedRules(rulesDir: string, bundle: RulesBundle): void {
  writeJsonFile(join(rulesDir, 'android-equivalence.json'), {
    schema: EQUIVALENCE_SCHEMA,
    source: 'api-mapping.md',
    sourceSha256: bundle.mappingSha256,
    mappings: bundle.mappings,
    manualRules: bundle.manualRules,
  });
  writeJsonFile(join(rulesDir, 'arkts-rules.json'), {
    schema: SCHEMA_VERSION,
    source: 'arkts-restrictions.md',
    note: '由 cli/arkts-query.ts 从 rules/arkts-restrictions.md 生成；severity 仅来自文档标注；kind=rule 为编译器规则，kind=platform 为平台/运行时限制。',
    rules: bundle.rules,
  });
}

/** 生成物自校验：android-equivalence.json 的 sourceSha256 必须等于当前 api-mapping.md 的哈希。
 *  md 缺失（例如只装 JSON 的部署）属于正常边界，降级为 warning 而不是硬失败。 */
function verifyMappingSourceSha(rulesDir: string, mappingJson: string, mappingRaw: string, declared: string): void {
  const mappingMd = join(rulesDir, 'api-mapping.md');
  if (!existsSync(mappingMd)) {
    console.error('arkts-query: warning: android-mapping-unverified：未找到 ' + mappingMd +
      '，跳过 ' + mappingJson + ' 的 sourceSha256 校验（按只读 JSON 部署处理）');
    return;
  }
  const actual = sha256(readFileSync(mappingMd, 'utf8'));
  if (declared === actual) return;
  const sourceLine = mappingRaw.split(/\r?\n/).findIndex((line) => line.includes('"sourceSha256"')) + 1;
  fail('android-mapping-stale：' + mappingJson + ':' + (sourceLine > 0 ? sourceLine : 1) +
    ' 的 sourceSha256=' + (declared === '' ? '<缺失>' : declared) + ' 与 ' + mappingMd +
    ':1 的实际哈希 ' + actual + ' 不一致：映射 JSON 已过期（md 改过但没有重新生成）。' +
    '请重跑 apk2hap arkts-query --build（或 --refresh）重新生成 ' + mappingJson, 1);
}

function loadRules(rulesDir: string): RulesBundle {
  const mappingJson = join(rulesDir, 'android-equivalence.json');
  const rulesJson = join(rulesDir, 'arkts-rules.json');
  if (existsSync(mappingJson) && existsSync(rulesJson)) {
    try {
      const mappingRaw = readFileSync(mappingJson, 'utf8');
      const mappingDoc = JSON.parse(mappingRaw) as Record<string, unknown>;
      const rulesDoc = JSON.parse(readFileSync(rulesJson, 'utf8')) as Record<string, unknown>;
      const mappings = Array.isArray(mappingDoc.mappings) ? mappingDoc.mappings as AndroidMapping[] : [];
      const manualRules = Array.isArray(mappingDoc.manualRules) ? mappingDoc.manualRules as ManualRule[] : [];
      const rules = Array.isArray(rulesDoc.rules) ? rulesDoc.rules as ArktsRule[] : [];
      const mappingSha256 = typeof mappingDoc.sourceSha256 === 'string' ? mappingDoc.sourceSha256 : '';
      if (mappings.length > 0 || rules.length > 0) {
        verifyMappingSourceSha(rulesDir, mappingJson, mappingRaw, mappingSha256);
        return { rules, mappings, manualRules, mappingSha256 };
      }
    } catch {
      // 落到 .md 重新解析
    }
  }
  return readRulesMd(rulesDir);
}

/* ---------------------------------------------------------------- 索引构建/加载 */

interface IndexMeta {
  schema: number;
  tool: string;
  sdk: SdkMetadata;
  sources: Record<string, { files: number; declarations: number }>;
  totals: { files: number; declarations: number };
  rules: { count: number; source: string };
  equivalence: { count: number; source: string };
  sha256: string;
}

interface BuiltIndex {
  meta: IndexMeta;
  declarations: DeclEntry[];
  built: boolean;
}

function compareEntries(a: DeclEntry, b: DeclEntry): number {
  if (a.module !== b.module) return a.module < b.module ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  return a.line - b.line;
}

function resolveSdk(args: QueryArgs): string {
  const fromFlag = args.sdk !== null ? resolve(args.sdk) : null;
  const fromEnv = process.env.OHOS_BASE_SDK_HOME !== undefined ? resolve(process.env.OHOS_BASE_SDK_HOME) : null;
  const sdkRoot = fromFlag !== null ? fromFlag : fromEnv;
  // issue #26：这里曾写死作者本机 SDK 绝对路径，第三方机器拿到它只会报「SDK 不存在」，
  // 而真实原因是「你根本没指定」；现在未指定就点名怎么补，且不再回退任何内置路径。
  if (sdkRoot === null) {
    fail('SDK 未指定：用 --sdk <dir> 指定含 ets/oh-uni-package.json 的 SDK 根，或设 OHOS_BASE_SDK_HOME（两者都没有，内置默认路径已移除）', 2);
  }
  if (!existsSync(join(sdkRoot, 'ets', 'oh-uni-package.json'))) {
    fail('SDK 不存在或不完整：' + sdkRoot + '（用 --sdk 指定含 ets/oh-uni-package.json 的目录）', 2);
  }
  return sdkRoot;
}

function buildIndex(sdkRoot: string, indexDir: string, rulesDir: string): BuiltIndex {
  const sdk = readSdkMetadata(sdkRoot);
  const relFiles = walkSdkFiles(sdkRoot);
  const declarations: DeclEntry[] = [];
  const sources: Record<string, { files: number; declarations: number }> = {};
  for (const rel of relFiles) {
    const path = join(sdkRoot, rel.split('/').join(sep));
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    const entries = parseDtsFile(rel, text);
    const top = rel.split('/')[1] ?? 'other';
    if (sources[top] === undefined) sources[top] = { files: 0, declarations: 0 };
    sources[top].files += 1;
    sources[top].declarations += entries.length;
    for (const entry of entries) declarations.push(entry);
  }
  declarations.sort(compareEntries);
  const rulesBundle = readRulesMd(rulesDir);
  writeGeneratedRules(rulesDir, rulesBundle);
  const meta: IndexMeta = {
    schema: SCHEMA_VERSION,
    tool: INDEX_TOOL,
    sdk,
    sources,
    totals: { files: relFiles.length, declarations: declarations.length },
    rules: { count: rulesBundle.rules.length, source: 'rules/arkts-rules.json' },
    equivalence: { count: rulesBundle.mappings.length, source: 'rules/android-equivalence.json' },
    sha256: sha256(JSON.stringify(declarations)),
  };
  writeJsonFile(join(indexDir, 'index.json'), { meta, declarations });
  writeJsonFile(join(indexDir, 'meta.json'), meta);
  return { meta, declarations, built: true };
}

function loadIndex(indexDir: string): BuiltIndex | null {
  const path = join(indexDir, 'index.json');
  if (!existsSync(path)) return null;
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8')) as { meta?: IndexMeta; declarations?: DeclEntry[] };
    if (doc.meta === undefined || !Array.isArray(doc.declarations)) return null;
    if (doc.meta.schema !== SCHEMA_VERSION || doc.meta.tool !== INDEX_TOOL) return null;
    return { meta: doc.meta, declarations: doc.declarations, built: false };
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- 查询 */

interface ApiResult {
  kind: 'api';
  module: string;
  name: string;
  declKind: string;
  signature: string;
  since: string | null;
  deprecated: string | null;
  permission: string | null;
  doc: string;
  file: string;
  line: number;
  score: number;
}

interface RuleResult {
  kind: 'rule';
  id: string;
  title: string;
  ruleKind: 'rule' | 'platform';
  platform: boolean;
  severity: string;
  meaning: string;
  trigger: string;
  fix: string;
  source: string;
  score: number;
}

interface AndroidResult {
  kind: 'android';
  android: string;
  harmony: string;
  mappingKind: string;
  automation: string;
  deprecated: boolean;
  note: string;
  source: string;
  score: number;
}

type QueryResult = ApiResult | RuleResult | AndroidResult;

function scoreText(text: string, query: string, exact: number, prefix: number, sub: number): number {
  if (text === '') return 0;
  if (text === query) return exact;
  if (text.startsWith(query)) return prefix;
  if (text.indexOf(query) >= 0) return sub;
  return 0;
}

function searchApi(declarations: DeclEntry[], query: string, moduleFilter: string | null): ApiResult[] {
  const q = query.toLowerCase();
  const filter = moduleFilter === null ? null : moduleFilter.toLowerCase();
  const results: ApiResult[] = [];
  for (const entry of declarations) {
    if (filter !== null && entry.module.toLowerCase().indexOf(filter) < 0) continue;
    const baseName = entry.name.indexOf('.') >= 0 ? entry.name.slice(entry.name.lastIndexOf('.') + 1) : entry.name;
    let score = scoreText(entry.name.toLowerCase(), q, 1000, 800, 600);
    score = Math.max(score, scoreText(baseName.toLowerCase(), q, 1000, 800, 600));
    score = Math.max(score, scoreText(entry.module.toLowerCase(), q, 500, 400, 300));
    score = Math.max(score, scoreText(entry.signature.toLowerCase(), q, 0, 0, 200));
    score = Math.max(score, scoreText(entry.doc.toLowerCase(), q, 0, 0, 100));
    if (score === 0) continue;
    results.push({
      kind: 'api', module: entry.module, name: entry.name, declKind: entry.kind,
      signature: entry.signature, since: entry.since, deprecated: entry.deprecated,
      permission: entry.permission, doc: entry.doc, file: entry.file, line: entry.line, score,
    });
  }
  results.sort((a, b) => b.score - a.score || compareStrings(a.module, b.module) || compareStrings(a.name, b.name) ||
    compareStrings(a.declKind, b.declKind) || compareStrings(a.file, b.file) || a.line - b.line);
  return results;
}

function searchRules(rules: ArktsRule[], query: string, only: 'rule' | 'platform' | null = null): RuleResult[] {
  const q = query.toLowerCase();
  const results: RuleResult[] = [];
  for (const rule of rules) {
    const ruleKind: 'rule' | 'platform' = rule.kind === 'platform' ? 'platform' : 'rule';
    if (only !== null && ruleKind !== only) continue;
    const score = Math.max(
      scoreText(rule.id.toLowerCase(), q, 1000, 800, 600),
      scoreText(rule.title.toLowerCase(), q, 0, 0, 400),
      scoreText(rule.meaning.toLowerCase(), q, 0, 0, 300),
      scoreText((rule.trigger ?? '').toLowerCase(), q, 0, 0, 250),
      scoreText(rule.fix.toLowerCase(), q, 0, 0, 200),
      scoreText((rule.source ?? '').toLowerCase(), q, 0, 0, 100),
    );
    if (score === 0) continue;
    results.push({ kind: 'rule', id: rule.id, title: rule.title, ruleKind, platform: ruleKind === 'platform', severity: rule.severity, meaning: rule.meaning, trigger: rule.trigger ?? '', fix: rule.fix, source: rule.source, score });
  }
  results.sort((a, b) => b.score - a.score || compareStrings(a.id, b.id));
  return results;
}

function searchMappings(mappings: AndroidMapping[], query: string): AndroidResult[] {
  const q = query.toLowerCase();
  const results: AndroidResult[] = [];
  for (const mapping of mappings) {
    const score = Math.max(
      scoreText(mapping.android.toLowerCase(), q, 1000, 800, 600),
      scoreText(mapping.harmony.toLowerCase(), q, 0, 0, 300),
      scoreText(mapping.note.toLowerCase(), q, 0, 0, 100),
    );
    if (score === 0) continue;
    results.push({
      kind: 'android', android: mapping.android, harmony: mapping.harmony,
      mappingKind: mapping.kind, automation: mapping.automation, deprecated: mapping.deprecated === true,
      note: mapping.note, source: mapping.source, score,
    });
  }
  results.sort((a, b) => b.score - a.score || compareStrings(a.android, b.android));
  return results;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function stripScore<T extends { score: number }>(items: T[]): Array<Omit<T, 'score'>> {
  return items.map((item) => {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(item)) {
      if (key === 'score') continue;
      copy[key] = (item as unknown as Record<string, unknown>)[key];
    }
    return copy as Omit<T, 'score'>;
  });
}

/* ---------------------------------------------------------------- 输出 */

interface QueryReport {
  ok: boolean;
  kind: string;
  query: { text: string | null; rule: string | null; android: string | null; module: string | null; limit: number };
  sdk: SdkMetadata;
  project: { compileSdkVersion: string; match: boolean } | null;
  index: { built: boolean; files: number; declarations: number };
  counts: { api: number; rules: number; platform: number; mappings: number; results: number };
  results: QueryResult[];
}

function formatHuman(report: QueryReport): string {
  const lines: string[] = [];
  lines.push('SDK: ' + report.sdk.platformVersion + '（api ' + report.sdk.apiVersion + '，' + report.sdk.releaseType +
    (report.sdk.version === '' ? '' : '，version ' + report.sdk.version) + '）' +
    (report.project === null ? '' : ' · project compileSdkVersion ' + report.project.compileSdkVersion + '（匹配）'));
  lines.push('索引: ' + report.index.declarations + ' 声明 / ' + report.index.files + ' 文件' +
    (report.index.built ? '（本次构建）' : '') +
    ' · 规则 ' + report.counts.rules + ' · 等价映射 ' + report.counts.mappings);
  const queryParts: string[] = [];
  if (report.query.text !== null) queryParts.push('query="' + report.query.text + '"');
  if (report.query.rule !== null) queryParts.push('rule=' + report.query.rule);
  if (report.query.android !== null) queryParts.push('android=' + report.query.android);
  if (report.query.module !== null) queryParts.push('module=' + report.query.module);
  lines.push('查询: ' + (queryParts.length === 0 ? '（仅构建索引）' : queryParts.join(' · ')) +
    ' · kind=' + report.kind + ' → ' + report.results.length + ' 条（limit ' + report.query.limit + '）');
  for (const result of report.results) {
    if (result.kind === 'api') {
      const since = result.since === null ? '' : ' @since ' + result.since;
      const deprecated = result.deprecated === null ? '' : ' [deprecated]';
      lines.push('  [' + result.module + '] ' + result.name + '  (' + result.declKind + ')' + since + deprecated +
        '  ' + result.file + ':' + result.line);
      if (result.doc !== '') lines.push('    ' + result.doc);
    } else if (result.kind === 'rule') {
      lines.push('  ' + result.id + '  [' + result.severity + ']' + (result.platform ? ' [platform]' : '') + '  ' + result.title);
      if (result.meaning !== '') lines.push('    含义: ' + result.meaning);
      if (result.trigger !== '') lines.push('    触发条件: ' + result.trigger);
      if (result.fix !== '') lines.push('    修法: ' + result.fix);
      if (result.source !== '') lines.push('    source: ' + result.source);
    } else {
      lines.push('  ' + result.android + '  →  ' + result.harmony + '  [' + result.mappingKind + '/' + result.automation +
        (result.deprecated ? '/deprecated' : '') + ']');
      if (result.note !== '') lines.push('    备注: ' + result.note);
      if (result.source !== '') lines.push('    source: ' + result.source);
    }
  }
  return lines.join('\n');
}

/* ---------------------------------------------------------------- 入口 */

function repoRootDir(): string {
  return codeRoot();
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const sdkRoot = resolveSdk(args);
  const indexDir = resolve(args.index);
  if (isInsideOrEqual(sdkRoot, indexDir)) {
    fail('--index 不能位于 SDK 内（索引是派生产物，不能写回 SDK）：' + indexDir, 2);
  }
  const rulesDir = args.rulesDir !== null ? resolve(args.rulesDir) : join(repoRootDir(), 'rules');

  // 版本守卫在构建之前：先读 SDK 元数据，再读工程 compileSdkVersion
  const sdk = readSdkMetadata(sdkRoot);
  let project = null as { compileSdkVersion: string; match: boolean } | null;
  if (args.project !== null) {
    const projectDir = resolve(args.project);
    if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) fail('--project 不是目录：' + args.project, 2);
    const compileSdkVersion = readCompileSdkVersion(projectDir);
    const match = compileSdkVersion === sdk.platformVersion;
    if (!match) {
      fail('版本不一致：project compileSdkVersion=' + compileSdkVersion + '，SDK platformVersion=' + sdk.platformVersion + '（拒绝查询）', 2);
    }
    project = { compileSdkVersion, match };
  }

  let index: BuiltIndex | null = null;
  if (args.build || args.refresh) {
    index = buildIndex(sdkRoot, indexDir, rulesDir);
  } else {
    index = loadIndex(indexDir);
    if (index === null) index = buildIndex(sdkRoot, indexDir, rulesDir);
  }
  const bundle = loadRules(rulesDir);

  let kind = args.kind;
  // --module 是 api 维度：未显式指定 rule/android 时只查 api，避免把无 module 的规则/映射混进结果
  if (args.module !== null && kind === 'all') kind = 'api';
  const results: QueryResult[] = [];
  if (args.android !== null) {
    kind = 'android';
    results.push(...searchMappings(bundle.mappings, args.android));
  } else if (args.rule !== null) {
    const found = searchRules(bundle.rules, args.rule, null);
    kind = found.some((rule) => rule.platform) ? 'platform' : 'rule';
    results.push(...found);
  } else if (args.query !== null) {
    if (kind === 'api' || kind === 'all') results.push(...searchApi(index.declarations, args.query, args.module));
    if (kind === 'rule') results.push(...searchRules(bundle.rules, args.query, 'rule'));
    else if (kind === 'platform') results.push(...searchRules(bundle.rules, args.query, 'platform'));
    else if (kind === 'all') results.push(...searchRules(bundle.rules, args.query, null));
    if (kind === 'android' || kind === 'all') results.push(...searchMappings(bundle.mappings, args.query));
    results.sort((a, b) => b.score - a.score || kindOrder(a.kind) - kindOrder(b.kind) ||
      compareStrings(resultKey(a), resultKey(b)));
  } else if (!args.build && !args.refresh) {
    fail('缺少查询：给 --query 或 --android 或 --rule（或 --build 只建索引）', 2);
  }

  const limited = results.slice(0, args.limit);
  const report: QueryReport = {
    ok: true,
    kind,
    query: { text: args.query, rule: args.rule, android: args.android, module: args.module, limit: args.limit },
    sdk: index.meta.sdk,
    project,
    index: { built: index.built, files: index.meta.totals.files, declarations: index.meta.totals.declarations },
    counts: { api: index.declarations.length, rules: bundle.rules.filter((rule) => rule.kind !== 'platform').length, platform: bundle.rules.filter((rule) => rule.kind === 'platform' || rule.platform === true).length, mappings: bundle.mappings.length, results: results.length },
    results: stripScore(limited) as QueryResult[],
  };
  const text = args.json ? JSON.stringify(report, null, 2) + '\n' : formatHuman(report);
  if (args.report !== null) writeJsonFile(resolve(args.report), report);
  process.stdout.write(text);
}

function kindOrder(kind: string): number {
  if (kind === 'api') return 0;
  if (kind === 'rule') return 1;
  if (kind === 'platform') return 2;
  return 3;
}

function resultKey(result: QueryResult): string {
  if (result.kind === 'api') return result.module + '|' + result.name;
  if (result.kind === 'rule') return result.id;
  return result.android;
}

main();
