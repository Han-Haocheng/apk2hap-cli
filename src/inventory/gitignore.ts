#!/usr/bin/env node
/**
 * gitignore —— .gitignore 的最小实现（纯函数 + 零依赖）。
 * 契约：docs/contracts/stack-input.md 2.6 / 5.12（schema 5）。
 * 支持：注释/空行；尾部斜杠仅目录；前导斜杠锚定；模式含斜杠即锚定；星号不跨目录；
 *       双星号跨目录；问号单字符；字符类；叹号取反（后规则胜出）；嵌套 .gitignore 深层优先。
 * 不支持：global excludes、.git/info/exclude、子模块、大小写折叠、尾随空格转义。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export interface GitignoreRule {
  raw: string;
  pattern: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  baseDir: string;
  /** 祖先 .gitignore 的绝对目录；设置时匹配改用相对该目录的路径（跨扫描根用） */
  absBaseDir?: string;
  source: string;
  line: number;
  regex: RegExp;
}

export interface ParsedGitignore {
  rules: GitignoreRule[];
  warnings: string[];
}

function escapeRegexChar(ch: string): string {
  return /[.*+?^{}()$|[\]\\]/.test(ch) ? '\\' + ch : ch;
}

function globToRegexSource(glob: string): string {
  let out = '';
  let i = 0;
  const n = glob.length;
  while (i < n) {
    const ch = glob[i];
    if (ch === '\\' && i + 1 < n) {
      out += escapeRegexChar(glob[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        const atStart = i === 0 || glob[i - 1] === '/';
        if (atStart && glob[i + 2] === '/') {
          out += '(?:[^/]+/)*';
          i += 3;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      let cls = '';
      if (glob[j] === '!' || glob[j] === '^') {
        cls += '^';
        j += 1;
      }
      if (glob[j] === ']') {
        cls += '\\]';
        j += 1;
      }
      while (j < n && glob[j] !== ']') {
        const cc = glob[j];
        if (cc === '\\' && j + 1 < n) {
          cls += '\\' + glob[j + 1];
          j += 2;
          continue;
        }
        cls += cc === '^' ? '\\^' : cc;
        j += 1;
      }
      if (j >= n) {
        out += '\\[';
        i += 1;
        continue;
      }
      out += '[' + cls + ']';
      i = j + 1;
      continue;
    }
    out += escapeRegexChar(ch);
    i += 1;
  }
  return out;
}

export function parseGitignore(
  text: string,
  opts: { baseDir?: string; absBaseDir?: string; source?: string } = {},
): ParsedGitignore {
  const baseDir = opts.baseDir ?? '';
  const source = opts.source ?? '.gitignore';
  const warnings: string[] = [];
  const rules: GitignoreRule[] = [];
  if (text.indexOf(String.fromCharCode(0)) >= 0) {
    warnings.push(source + ' 含 NUL 字节，按格式异常处理：降级为空规则');
    return { rules, warnings };
  }
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    let raw = lines[idx];
    if (raw.endsWith('\r')) raw = raw.slice(0, -1);
    if (raw.trim() === '') continue;
    if (raw.startsWith('#') && !raw.startsWith('\\#')) continue;
    if (raw.startsWith('\\#')) raw = raw.slice(1);
    let negated = false;
    if (raw.startsWith('!') && !raw.startsWith('\\!')) {
      negated = true;
      raw = raw.slice(1);
    } else if (raw.startsWith('\\!')) {
      raw = raw.slice(1);
    }
    if (raw === '') continue;
    let pattern = raw;
    const dirOnly = pattern.endsWith('/');
    if (dirOnly) pattern = pattern.slice(0, -1);
    let anchored = false;
    if (pattern.startsWith('/')) {
      anchored = true;
      pattern = pattern.slice(1);
    }
    if (pattern === '') continue;
    if (!anchored && pattern.includes('/')) anchored = true;
    let regexSource: string;
    try {
      regexSource = '^' + globToRegexSource(pattern) + '$';
    } catch {
      warnings.push(source + ':' + (idx + 1) + ' 模式无法解析，已忽略：' + raw);
      continue;
    }
    rules.push({
      raw,
      pattern,
      negated,
      dirOnly,
      anchored,
      baseDir,
      ...(opts.absBaseDir !== undefined ? { absBaseDir: opts.absBaseDir } : {}),
      source,
      line: idx + 1,
      regex: new RegExp(regexSource),
    });
  }
  return { rules, warnings };
}

export function readGitignoreFile(absPath: string, baseDir: string, source: string): ParsedGitignore | null {
  let text: string;
  try {
    text = readFileSync(absPath, 'utf8');
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    return { rules: [], warnings: [source + ' 不可读（' + String(code ?? 'unknown') + '）：降级为空规则'] };
  }
  return parseGitignore(text, { baseDir, source });
}

export interface GitignoreRootInfo {
  root: string | null;
  source: 'explicit' | 'dotgit' | 'none';
  warning: string | null;
}

/** 向上找仓库根：最近一个含 .git 的目录（文件/目录均可，兼容 worktree）。 */
export function findGitignoreRoot(scanRootAbs: string, explicitRoot?: string): GitignoreRootInfo {
  if (explicitRoot !== undefined && explicitRoot !== '') {
    const abs = resolve(explicitRoot);
    if (!existsSync(abs)) {
      return { root: null, source: 'explicit', warning: '--gitignore-root 不存在：' + abs + '，只加载扫描根及以下的 .gitignore' };
    }
    return { root: abs, source: 'explicit', warning: null };
  }
  let dir = resolve(scanRootAbs);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return { root: dir, source: 'dotgit', warning: null };
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { root: null, source: 'none', warning: '未找到 git 仓库根（向上未发现 .git），只加载扫描根及以下的 .gitignore' };
}

function toPosixPath(p: string): string {
  return p.split('\\').join('/');
}

function relFromBase(baseDir: string, relPath: string): string | null {
  if (baseDir === '') return relPath;
  if (relPath === baseDir) return null;
  if (!relPath.startsWith(baseDir + '/')) return null;
  return relPath.slice(baseDir.length + 1);
}

function ruleMatches(rule: GitignoreRule, relPath: string, isDir: boolean, scanRootAbs: string): boolean {
  let rel: string | null;
  if (rule.absBaseDir !== undefined && scanRootAbs !== '') {
    const abs = join(scanRootAbs, relPath);
    const r = toPosixPath(relative(rule.absBaseDir, abs));
    rel = r === '' || r.startsWith('..') || isAbsolute(r) ? null : r;
  } else {
    rel = relFromBase(rule.baseDir, relPath);
  }
  if (rel === null || rel === '') return false;
  const candidates: Array<{ path: string; isDir: boolean }> = [];
  if (!isDir) candidates.push({ path: rel, isDir: false });
  const segs = rel.split('/');
  for (let i = isDir ? segs.length : segs.length - 1; i >= 1; i--) {
    candidates.push({ path: segs.slice(0, i).join('/'), isDir: true });
  }
  for (const cand of candidates) {
    if (rule.dirOnly && !cand.isDir) continue;
    const target = rule.anchored ? cand.path : (cand.path.split('/').pop() as string);
    if (rule.regex.test(target)) return true;
  }
  return false;
}

export class GitignoreMatcher {
  private files: Array<{ baseDir: string; rules: GitignoreRule[] }> = [];
  readonly warnings: string[] = [];
  /** 扫描根绝对路径；祖先规则按「相对其 .gitignore 所在目录」匹配时必需 */
  private readonly scanRootAbs: string;

  constructor(scanRootAbs: string = '') {
    this.scanRootAbs = scanRootAbs;
  }

  /** 加载扫描根之上的祖先 .gitignore（可能位于扫描根之外，按绝对目录匹配）。 */
  addAncestorFile(dirAbs: string, source?: string): void {
    const abs = join(dirAbs, '.gitignore');
    if (!existsSync(abs)) return;
    const src = source ?? toPosixPath(dirAbs) + '/.gitignore';
    const baseDir = toPosixPath(relative(this.scanRootAbs, dirAbs));
    const parsed = parseGitignore(readFileTextSafe(abs), { baseDir, absBaseDir: dirAbs, source: src });
    for (const w of parsed.warnings) this.warnings.push(w);
    if (parsed.rules.length > 0) this.files.push({ baseDir, rules: parsed.rules });
  }

  /**
   * 自仓库根向下加载到扫描根的父目录（祖先先入、深层后入 ⇒ 深层优先）。
   * 扫描根不在 repoRoot 子树内时返回 []，不改动匹配器。
   */
  loadAncestors(repoRootAbs: string, scanRootAbs: string): string[] {
    const scan = resolve(scanRootAbs);
    const root = resolve(repoRootAbs);
    if (scan === root) return [];
    const chain: string[] = [];
    let dir = dirname(scan);
    for (;;) {
      if (dir === root) {
        chain.push(dir);
        break;
      }
      if (dir.length <= root.length || !dir.startsWith(root)) return [];
      chain.push(dir);
      const parent = dirname(dir);
      if (parent === dir) return [];
      dir = parent;
    }
    const levels = chain.reverse();
    const withRules = levels.filter((level) => existsSync(join(level, '.gitignore')));
    for (const level of levels) this.addAncestorFile(level);
    return withRules;
  }

  addFile(dirAbs: string, baseDir: string, source?: string): void {
    const src = source ?? (baseDir === '' ? '.gitignore' : baseDir + '/.gitignore');
    const parsed = readGitignoreFile(joinPath(dirAbs, '.gitignore'), baseDir, src);
    if (parsed === null) return;
    for (const w of parsed.warnings) this.warnings.push(w);
    if (parsed.rules.length > 0) this.files.push({ baseDir, rules: parsed.rules });
  }

  addRules(baseDir: string, rules: GitignoreRule[]): void {
    if (rules.length > 0) this.files.push({ baseDir, rules });
  }

  get ruleCount(): number {
    return this.files.reduce((n, f) => n + f.rules.length, 0);
  }

  isIgnored(relPath: string, isDir: boolean): GitignoreRule | null {
    let decision: GitignoreRule | null = null;
    for (const file of this.files) {
      for (const rule of file.rules) {
        if (ruleMatches(rule, relPath, isDir, this.scanRootAbs)) decision = rule;
      }
    }
    return decision !== null && !decision.negated ? decision : null;
  }

  mightReincludeBelow(dirRel: string): boolean {
    for (const file of this.files) {
      for (const rule of file.rules) {
        if (!rule.negated) continue;
        if (!rule.anchored) return true;
        const full = rule.baseDir === '' ? rule.pattern : rule.baseDir + '/' + rule.pattern;
        if (full.startsWith(dirRel + '/')) return true;
      }
    }
    return false;
  }
}

function readFileTextSafe(absPath: string): string {
  try {
    return readFileSync(absPath, 'utf8');
  } catch {
    return '';
  }
}

function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : dir + '/' + name;
}
