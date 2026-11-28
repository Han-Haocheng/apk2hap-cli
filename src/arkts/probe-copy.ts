/**
 * 探针整树拷贝的唯一实现（reachability-probe 与单测共用）。
 *
 * 为什么要 verbatimSymlinks：默认 cpSync 会把符号链接**解引用**成实体副本，
 * 副本里的 importer 因此变成实体文件、importee 仍指向产品树的绝对路径，
 * 在开启 useNormalizedOHMUrl 的工程上表现为「OhmUrl 解析失败」的假阳性。
 * 保持链接原样后，副本内的相对链接仍指向副本内部，结构与产品树一致。
 *
 * 另外两条「副本侧」逻辑也放在这里，供探针与单测共用：
 *  - stripSigningConfigs()：摘掉副本 build-profile.json5 的 signingConfigs
 *  - SIGNING_ERROR_PATTERNS / isSigningFailure()：签名/profile 类失败的文本判据表
 * 本模块只导出纯函数：不读 argv、不写 stdout、无副作用（除了对 dest 与副本配置的写入）。
 */
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

/** 复制工程时跳过的目录名（构建产物与依赖）。 */
export const COPY_SKIP_NAMES: readonly string[] = ['build', '.hvigor', 'node_modules', 'oh_modules', '.git', '.idea'];

export interface CopyProjectTreeOptions {
  /** 覆盖默认跳过名单（例如 --include-oh-modules 时去掉 oh_modules）。 */
  skipNames?: readonly string[];
}

/** 清空 dest 后递归复制 source；符号链接按原样保留，不解引用、不跟随。 */
export function copyProjectTree(source: string, dest: string, options: CopyProjectTreeOptions = {}): void {
  const skipNames = options.skipNames ?? COPY_SKIP_NAMES;
  rmSync(dest, { recursive: true, force: true });
  cpSync(source, dest, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      const name = src.split(sep).pop() ?? '';
      return !skipNames.includes(name);
    },
  });
}

/** 工程构建配置文件名（signingConfigs 所在，随工程一起被复制）。 */
export const BUILD_PROFILE_FILE = 'build-profile.json5';

export interface StripSigningResult {
  /** 是否真的改写了副本配置。 */
  stripped: boolean;
  /** 为什么剥离/为什么没剥离（写进 JSON 的 signing.reason）。 */
  reason?: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 去掉 JSON5 的 // 与 /* *\/ 注释（字符串内的原样保留）。 */
function stripJson5Comments(text: string): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== '') {
      out += ch;
      if (ch === '\\') { out += text[i + 1] ?? ''; i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; continue; }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

/** 去掉 JSON5 的尾逗号（字符串内的原样保留）。 */
function stripTrailingCommas(text: string): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== '') {
      out += ch;
      if (ch === '\\') { out += text[i + 1] ?? ''; i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; continue; }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/**
 * JSON5 → JSON 的最小降级：只处理注释与尾逗号。
 * 单引号字符串、无引号键、十六进制/NaN 等不处理——解析失败时由调用方降级（不剥离、写明 reason），
 * 绝不静默写出半截配置。
 */
export function json5ToJson(text: string): string {
  return stripTrailingCommas(stripJson5Comments(text));
}

/**
 * 把副本 build-profile.json5 的签名配置摘掉（默认不动原工程）。
 *
 * 为什么连 products[].signingConfig 一起删：只删 signingConfigs 而留下引用时，
 * hvigor 会报 signingConfig 找不到，等于把签名失败换了个说法，探针照样红。
 */
export function stripSigningConfigs(projectDir: string): StripSigningResult {
  const file = join(projectDir, BUILD_PROFILE_FILE);
  if (!existsSync(file)) return { stripped: false, reason: '副本没有 ' + BUILD_PROFILE_FILE };
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return { stripped: false, reason: '读取 ' + BUILD_PROFILE_FILE + ' 失败：' + messageOf(error) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json5ToJson(text));
  } catch (error) {
    return {
      stripped: false,
      reason: '解析 ' + BUILD_PROFILE_FILE + ' 失败（只支持注释与尾逗号），未剥离：' + messageOf(error),
    };
  }
  if (parsed === null || typeof parsed !== 'object') {
    return { stripped: false, reason: BUILD_PROFILE_FILE + ' 不是对象，未剥离' };
  }
  const app = (parsed as Record<string, any>).app;
  if (app === null || typeof app !== 'object') {
    return { stripped: false, reason: BUILD_PROFILE_FILE + ' 没有 app 段，未剥离' };
  }
  const configs: unknown[] = Array.isArray(app.signingConfigs) ? app.signingConfigs : [];
  const references: string[] = [];
  const products: unknown[] = Array.isArray(app.products) ? app.products : [];
  for (const product of products) {
    if (product === null || typeof product !== 'object') continue;
    if (!('signingConfig' in (product as Record<string, any>))) continue;
    references.push(String((product as Record<string, any>).signingConfig));
    delete (product as Record<string, any>).signingConfig;
  }
  if (configs.length === 0 && references.length === 0) {
    return { stripped: false, reason: '副本 ' + BUILD_PROFILE_FILE + ' 没有 signingConfigs' };
  }
  if (configs.length > 0) delete (app as Record<string, any>).signingConfigs;
  try {
    writeFileSync(file, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  } catch (error) {
    return { stripped: false, reason: '写回副本 ' + BUILD_PROFILE_FILE + ' 失败：' + messageOf(error) };
  }
  const parts: string[] = [];
  if (configs.length > 0) parts.push('signingConfigs（' + configs.length + ' 项）');
  if (references.length > 0) parts.push('products 里的 signingConfig 引用（' + references.length + ' 处）');
  return { stripped: true, reason: '已从副本剥离 ' + parts.join(' 与 ') };
}

export interface SigningErrorPattern {
  /** 判据 id，便于报告里指明命中了哪一条。 */
  id: string;
  pattern: RegExp;
  /** 该判据的依据 / 误伤面。 */
  note: string;
}

/**
 * 签名/profile 类失败的文本判据表（命中任意一条即视为签名类）。
 *
 * 这是**文本匹配**，不是结构化判定：hvigor 不会给这类失败单独的 code，
 * 只能认它打印的原话。误伤面见每条 note；使用方还应叠加「该条目没有 arkts-* 规则名」
 * 这一条约束（带规则名的错误一律留在 ArkTS 桶），把误伤压到配置类错误上。
 */
export const SIGNING_ERROR_PATTERNS: readonly SigningErrorPattern[] = [
  { id: 'invalid-profile-value', pattern: /invalid profile value/i, note: 'hvigor 无法接受签名 profile 时的原话' },
  { id: 'p7b-extension', pattern: /\.p7b\b/i, note: 'profile 文件后缀；正常日志里提到 .p7b 也会命中' },
  { id: 'signing-configs-key', pattern: /signingConfigs?\b/i, note: 'build-profile.json5 的签名配置键' },
  { id: 'signing-material', pattern: /signing material/i, note: '签名材料（证书/keystore/profile）相关措辞' },
  { id: 'sign-hap-task', pattern: /@signhap\b/i, note: 'hvigor 的签名任务名（Failed :entry:default@SignHap）' },
];

/**
 * build-profile.json5 路径**不是**签名类触发词，只作佐证（例如写进 reason）。
 *
 * 理由：任何「读不到/写不了/字段非法」的配置错误都会带这个路径。若让它单独触发，
 * 非签名类的配置错误会被静默归进 signingErrors，而消费方通常把 signingErrors 当
 * 「不是 ArkTS 错」，等于把真错误藏进一个看起来更轻的桶。只有关键词（上表）才归签名桶；
 * 也不要求关键词与路径共现——hvigor 有时不打印位置，要求共现会把 P1-5 的原案重新留在 arktsErrors。
 */
export const SIGNING_CONFIG_PATH_PATTERN: RegExp = /build-profile\.json5/i;

/** 文本是否像签名/profile 类失败（只认关键词表；仅配置路径不算）。 */
export function isSigningFailure(text: string): boolean {
  return SIGNING_ERROR_PATTERNS.some((entry) => entry.pattern.test(text));
}
