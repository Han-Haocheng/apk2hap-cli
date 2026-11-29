/**
 * 仓库根三层解析。
 *
 * 背景（2026-11-26）：git 元数据、文档与仓库级公共文件（README.md / README.zh-CN.md /
 * AGENTS.md / HANDOFF.md / LICENSE / THIRD_PARTY_LICENSES / docs/）已提到项目根，
 * 代码留在 apk2hap/。原先「相对代码包写死 ../.. 」的路径在拆包（apk2hap-cli /
 * dsh-apk2hap 两个包）后会全部失效，统一从这里取：
 *
 *   codeRoot()    代码包根：含 package.json，且同目录有 cli/ 或 src/，或 package.json
 *                 自带 harmonySupportRole 标记（插件包没有 cli//src/，见下）（当前 = apk2hap/；
 *                 拆包后 = apk2hap-cli / dsh-apk2hap 各自的根）
 *   projectRoot() projectRoot = codeRoot() 的父目录（当前 = /mnt/d/Project/harmony-support）
 *   docRoot()     projectRoot()/docs
 *
 * 从 import.meta.url 所在目录逐级上溯定位，不按固定层级数写死。
 * 覆盖：APK2HAP_CODE_ROOT / APK2HAP_PROJECT_ROOT（测试与非常规布局）。
 * 找不到就抛错并给出可读原因（列出已尝试的目录），不做静默兜底。
 * 纯 TS、零依赖，只用 node 内置模块。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

let cachedCodeRoot: string | null = null;
let cachedProjectRoot: string | null = null;
let cachedDocRoot: string | null = null;

function envOverride(name: string): string | null {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? null : resolve(value.trim());
}

/**
 * package.json 里的「本包是什么角色」标记字段，是包根识别里唯一与「包身份」相关的依据：
 * apk2hap-cli 声明 "cli"、dsh-apk2hap 声明 "dsh-plugin"。这里只认字段、不写死任何包目录名，
 * 所以新增/改名/删减 workspace 包都不需要改本节代码。
 */
const ROLE_FIELD = 'harmonySupportRole';

/** 读 package.json 里的角色标记：读不到/坏 JSON/空值一律当作「没有标记」，绝不抛。 */
function roleMarkerOf(packageJsonPath: string): string | null {
  let text: string;
  try {
    text = readFileSync(packageJsonPath, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const role = (parsed as Record<string, unknown>)[ROLE_FIELD];
    return typeof role === 'string' && role.trim() !== '' ? role.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 是否是「代码包根」。三种认法，任一成立即可：
 *   1. 同目录有 cli/（CLI 包，如 apk2hap-cli）；
 *   2. 同目录有 src/（库包）；
 *   3. package.json 声明了 harmonySupportRole（拆包出来的插件包：只有 index.js 与 src/ 之外的
 *      少量文件，既没有 cli/ 也没有 src/，但同样是「包根」，必须能被上溯认出来）。
 * 没有 package.json 一律不是包根。
 */
export function isCodeRootDir(dir: string): boolean {
  const packageJson = join(dir, 'package.json');
  if (!existsSync(packageJson)) return false;
  if (existsSync(join(dir, 'cli')) || existsSync(join(dir, 'src'))) return true;
  return roleMarkerOf(packageJson) !== null;
}

/**
 * 从 startDir 起逐级上溯找代码包根（只看模块位置，不看 cwd）。找不到就抛错并列全部尝试路径。
 * 单独导出是为了可测：codeRoot() 的入参固定是本模块所在目录，在正常检出里必然能上溯到包根，
 * 否则那条失败分支从公开 API 永远走不到（测试需要一个任意的 startDir 才能覆盖它）。
 */
export function locateCodeRoot(startDir: string = HERE): string {
  const tried: string[] = [];
  let current = resolve(startDir);
  for (;;) {
    tried.push(current);
    if (isCodeRootDir(current)) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(
    'repo-root: 从 ' + resolve(startDir) + ' 上溯未找到代码包根（要求同目录含 package.json，且有 cli/ 或 src/，' +
      '或在 package.json 里声明 harmonySupportRole）；' +
      '已尝试：' + tried.join(' → ') + '；可用 APK2HAP_CODE_ROOT 显式指定',
  );
}

/** 代码包根：isCodeRootDir() 成立的最近祖先目录（APK2HAP_CODE_ROOT 优先）。 */
export function codeRoot(): string {
  if (cachedCodeRoot !== null) return cachedCodeRoot;
  const override = envOverride('APK2HAP_CODE_ROOT');
  if (override !== null) {
    if (!existsSync(join(override, 'package.json'))) {
      // 显式 override 是唯一的候选，所以「已尝试」只有这一项；两条失败路径的报文形状保持一致
      //（都点名 env、都给「已尝试：」清单），调用方不必区分。
      throw new Error(
        'repo-root: APK2HAP_CODE_ROOT=' + override + ' 下没有 package.json（要求同目录含 package.json，' +
          '且有 cli/ 或 src/，或在 package.json 里声明 harmonySupportRole）；已尝试：' + override,
      );
    }
    cachedCodeRoot = override;
    return override;
  }
  const found = locateCodeRoot(HERE);
  cachedCodeRoot = found;
  return found;
}

/** 项目根：代码包根的父目录（放根级 README / HANDOFF / LICENSE / docs）。 */
export function projectRoot(): string {
  if (cachedProjectRoot !== null) return cachedProjectRoot;
  const override = envOverride('APK2HAP_PROJECT_ROOT');
  if (override !== null) {
    cachedProjectRoot = override;
    return override;
  }
  const code = codeRoot();
  const parent = dirname(code);
  if (parent === code) {
    throw new Error('repo-root: 代码包根 ' + code + ' 没有父目录，无法定位项目根；可用 APK2HAP_PROJECT_ROOT 显式指定');
  }
  cachedProjectRoot = parent;
  return parent;
}

/** 文档根：项目根下的 docs/。 */
export function docRoot(): string {
  if (cachedDocRoot !== null) return cachedDocRoot;
  const docs = join(projectRoot(), 'docs');
  if (!existsSync(docs)) {
    throw new Error('repo-root: 文档目录不存在：' + docs + '（项目根=' + projectRoot() + '，可用 APK2HAP_PROJECT_ROOT 覆盖）');
  }
  cachedDocRoot = docs;
  return docs;
}

/** 解析代码包内路径（rules/ cases/ templates/ adapters/ …）：先 cwd，再 codeRoot。 */
export function resolveCodePath(file: string, cwd?: string): string {
  const fromCwd = resolve(cwd ?? process.cwd(), file);
  if (existsSync(fromCwd)) return fromCwd;
  const fromCode = resolve(codeRoot(), file);
  return existsSync(fromCode) ? fromCode : fromCwd;
}


// ---------------------------------------------------------------------------
// 工具内脚本解析（源码树 ↔ npm 安装形态）
// ---------------------------------------------------------------------------

/**
 * 为什么放在本文件：这里的沙箱夹具（tests/case.test.ts）会按固定名单拷贝 src 依赖，
 * 多一个新模块就会让那些用例在装不到模块时整片红；路径解析本来就是本文件的职责。
 * src/tool-script.ts 是同一套 API 的对外门面（重新导出），供新代码按功能命名引用。
 *
 * 背景：cases/<id>/case.json 的 stage argv 写的是源码路径（cli/gen-golden.ts / cli/diff-gate.ts …），
 * 属「工具内路径」；但 npm 安装形态只发 dist/（cli 与 src 下的 .ts 已擦类型为 dist 下同名 .js），
 * 安装包里没有 cli/，照源码路径 spawn 只会得到 CJS loader 的 MODULE_NOT_FOUND。
 *
 * 契约：只对工具内路径生效（相对 + cli/ | src/ | scripts/ 前缀 + 脚本后缀），
 * 绝对路径与用户输入一律不动；候选 <codeRoot>/<rel> → <codeRoot>/dist/<rel，TS 后缀换 .js>；
 * 都不存在则 fail-closed 抛错，报文列出两个候选并提示安装形态缺 dist 产物。
 */

/** 工具内路径的顶层前缀（cases/ 与其他都是 case 数据或外部输入，不在此列）。 */
const TOOL_PREFIXES = ['cli/', 'src/', 'scripts/'];

/** 会被当作脚本 spawn 的后缀。 */
const SCRIPT_SUFFIX = /\.(?:ts|tsx|mts|cts|mjs|cjs|js)$/;

/** dist 里源码后缀的归宿：只有 TypeScript 需要换成 .js，.mjs/.js 原样保留。 */
const TS_SOURCE_SUFFIX = /\.(?:ts|tsx|mts|cts)$/;

/** 这个 argv 值是否属于「工具内脚本」；绝对路径与用户输入返回 false。 */
export function isToolScriptPath(value: string): boolean {
  if (value === '') return false;
  if (isAbsolute(value)) return false;
  const normalized = value.replace(/\\/g, '/');
  if (!TOOL_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return false;
  return SCRIPT_SUFFIX.test(normalized);
}

/** 两个候选路径，顺序即优先级：源码树原样 → 安装形态 dist 产物。 */
export function toolScriptCandidates(value: string, code: string): string[] {
  const normalized = value.replace(/\\/g, '/');
  const source = resolve(code, normalized);
  const dist = TS_SOURCE_SUFFIX.test(normalized)
    ? join(code, 'dist', normalized.replace(TS_SOURCE_SUFFIX, '.js'))
    : join(code, 'dist', normalized);
  return source === dist ? [source] : [source, dist];
}

/** 解析工具内脚本：源码树命中源码，安装形态命中 dist 产物；都找不到则 fail-closed。 */
export function resolveToolScript(value: string, code: string): string {
  const candidates = toolScriptCandidates(value, code);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    'tool-script: 找不到工具脚本 ' + value + '；已尝试：' + candidates.join(' → ') +
      '；若这是安装形态（安装包只发 dist/，不含 cli/ 与 src/），说明 dist 产物缺失或不完整，' +
      '请重装该包，或在源码树里先跑 npm run build:dist',
  );
}

/**
 * 解析项目根路径（README.md / HANDOFF.md / docs/x.md …）：先 cwd，再 projectRoot，最后 docRoot。
 *
 * 独立仓形态（apk2hap-cli 单独切出）没有项目根 docs/：这时 docRoot() 会抛错，但「文件不存在」
 * 仍必须由调用方按读取失败处理（用法错误 → exit 2），不能让路径解析把 CLI 打崩成 exit 1。
 */
export function resolveProjectPath(file: string, cwd?: string): string {
  const fromCwd = resolve(cwd ?? process.cwd(), file);
  if (existsSync(fromCwd)) return fromCwd;
  const fromProject = resolve(projectRoot(), file);
  if (existsSync(fromProject)) return fromProject;
  let docsRoot: string;
  try {
    docsRoot = docRoot();
  } catch {
    return fromProject;
  }
  const fromDocs = resolve(docsRoot, file);
  return existsSync(fromDocs) ? fromDocs : fromProject;
}
