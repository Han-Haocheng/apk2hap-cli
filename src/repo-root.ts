/**
 * 仓库根三层解析。
 *
 * 背景（2026-11-26）：git 元数据、文档与仓库级公共文件（README.md / README.zh-CN.md /
 * AGENTS.md / HANDOFF.md / LICENSE / THIRD_PARTY_LICENSES / docs/）已提到项目根，
 * 代码留在 apk2hap/。原先「相对代码包写死 ../.. 」的路径在拆包（apk2hap-cli /
 * apk2hap-plugin-kit / dsh-apk2hap）后会全部失效，统一从这里取：
 *
 *   codeRoot()    代码包根：含 package.json，且同目录有 cli/ 或 src/（当前 = apk2hap/；
 *                 拆包后 = apk2hap-cli/ 等各包自己的根）
 *   projectRoot() projectRoot = codeRoot() 的父目录（当前 = /mnt/d/Project/harmony-support）
 *   docRoot()     projectRoot()/docs
 *
 * 从 import.meta.url 所在目录逐级上溯定位，不按固定层级数写死。
 * 覆盖：APK2HAP_CODE_ROOT / APK2HAP_PROJECT_ROOT（测试与非常规布局）。
 * 找不到就抛错并给出可读原因（列出已尝试的目录），不做静默兜底。
 * 纯 TS、零依赖，只用 node 内置模块。
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

let cachedCodeRoot: string | null = null;
let cachedProjectRoot: string | null = null;
let cachedDocRoot: string | null = null;

function envOverride(name: string): string | null {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? null : resolve(value.trim());
}

function looksLikeCodeRoot(dir: string): boolean {
  return existsSync(join(dir, 'package.json')) && (existsSync(join(dir, 'cli')) || existsSync(join(dir, 'src')));
}

/** 代码包根：含 package.json 且同目录有 cli/ 或 src/ 的最近祖先目录。 */
export function codeRoot(): string {
  if (cachedCodeRoot !== null) return cachedCodeRoot;
  const override = envOverride('APK2HAP_CODE_ROOT');
  if (override !== null) {
    if (!existsSync(join(override, 'package.json'))) {
      throw new Error('repo-root: APK2HAP_CODE_ROOT=' + override + ' 下没有 package.json');
    }
    cachedCodeRoot = override;
    return override;
  }
  const tried: string[] = [];
  let current = HERE;
  for (;;) {
    tried.push(current);
    if (looksLikeCodeRoot(current)) {
      cachedCodeRoot = current;
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(
    'repo-root: 从 ' + HERE + ' 上溯未找到代码包根（要求同目录含 package.json 与 cli/ 或 src/）；' +
      '已尝试：' + tried.join(' → ') + '；可用 APK2HAP_CODE_ROOT 显式指定',
  );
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

/** 解析项目根路径（README.md / HANDOFF.md / docs/x.md …）：先 cwd，再 projectRoot，最后 docRoot。 */
export function resolveProjectPath(file: string, cwd?: string): string {
  const fromCwd = resolve(cwd ?? process.cwd(), file);
  if (existsSync(fromCwd)) return fromCwd;
  const fromProject = resolve(projectRoot(), file);
  if (existsSync(fromProject)) return fromProject;
  const fromDocs = resolve(docRoot(), file);
  return existsSync(fromDocs) ? fromDocs : fromProject;
}
