#!/usr/bin/env node
/**
 * 大常量表外置扫描：扫描 .ts/.ets 中的大数组 / 大对象 / 大字符串字面量，
 * 输出 bytes / estimatedHapBytes / preview / suggestion；只扫描，不自动改写。
 *
 * 用法：apk2hap big-const --root <dir> [--threshold 65536] [--ext ts,ets] [--json] [--md] [--out <dir>] [--limit N] [--loader-template]
 * 退出码：0 = 扫描完成；1 = 读取失败；2 = 用法错误。
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';

const TOOL_VERSION = '1.0.0';
const DEFAULT_THRESHOLD = 65536;
const DEFAULT_EXTENSIONS = ['ts', 'ets'];
const DEFAULT_LIMIT = 20;
const BACKTICK = String.fromCharCode(96);
const SKIP_DIRS = new Set(['node_modules', '.git', 'oh_modules', 'build', 'dist', 'out', '.hvigor', '.idea', 'coverage', '.refs']);

const LOADER_TEMPLATE = [
  '// ArkTS rawfile JSON 加载模板（cli/big-const.ts --loader-template 生成，不写目标文件）',
  "import { util } from '@kit.ArkTS';",
  "import { common } from '@kit.AbilityKit';",
  '',
  'export async function loadRawJson<T>(context: common.UIAbilityContext, name: string): Promise<T> {',
  '  const bytes = await context.resourceManager.getRawFileContent(name);',
  "  const text = util.TextDecoder.create('utf-8').decodeToString(bytes);",
  '  return JSON.parse(text) as T;',
  '}',
  '',
].join('\n');

const USAGE = [
  '用法：',
  '  apk2hap big-const --root <dir> [--threshold 65536] [--ext ts,ets]',
  '       [--json] [--md] [--out <dir>] [--limit N] [--loader-template]',
  '  源码树：node cli/big-const.ts …（参数同上）',
  '',
  '扫描 .ts/.ets 的大数组 / 大对象 / 大字符串（启发式配平，取最外层命中），只扫描不改写。',
  '参数：--root/--threshold/--ext/--limit/--out/--json/--md/--loader-template/--help',
  '估算：estimatedHapBytes = 字面量 UTF-8 字节数（近似上界，HAP 压缩可能略小）。',
  '退出码：0 = 扫描完成；1 = 读取失败；2 = 用法错误',
].join('\n');

interface RawCli {
  [key: string]: string | boolean;
}

type Kind = 'array' | 'object' | 'string';

interface Candidate {
  start: number;
  end: number;
  line: number;
  kind: Kind;
}

interface Finding {
  file: string;
  line: number;
  kind: Kind;
  bytes: number;
  estimatedHapBytes: number;
  estimatedHapMiB: number;
  preview: string;
  suggestion: string;
}

const VALUE_OPTS = new Set(['root', 'threshold', 'ext', 'out', 'limit']);
const BOOL_OPTS = new Set(['json', 'md', 'loader-template', 'help']);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failUsage(message: string): never {
  console.error('big-const: ' + message);
  console.error('用法见：apk2hap big-const --help');
  process.exit(2);
}

function parseArgs(argv: string[]): RawCli {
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

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function isWithin(child: string, parent: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(prefix);
}

function relPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  if (rel === '' || rel.startsWith('..') || rel.startsWith('/')) return path;
  return rel.split(sep).join('/');
}

function oneLine(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + '…';
}

function countNewlines(text: string, start: number, end: number): number {
  let count = 0;
  for (let i = start; i < end && i < text.length; i++) if (text[i] === '\n') count++;
  return count;
}

function previousWord(text: string, index: number): string {
  let i = index - 1;
  while (i >= 0 && /[A-Za-z0-9_$]/.test(text[i])) i--;
  return text.slice(i + 1, index);
}

function isObjectLiteralStart(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && /[ \t\r\n]/.test(text[i])) i--;
  if (i < 0) return false;
  const before = text.slice(Math.max(0, index - 120), index);
  // 排除大 type 字面量（不是运行时常量）
  if (/\btype\s+[A-Za-z0-9_$]+\s*=\s*$/.test(before)) return false;
  const prev = text[i];
  if ('=([,:?&|'.includes(prev)) return true;
  const word = previousWord(text, i + 1);
  if (word === 'return' || word === 'default' || word === 'yield' || word === 'await') return true;
  return false;
}

function findStringEnd(text: string, start: number, quote: string): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === quote) return i;
  }
  return text.length - 1;
}

function findCandidates(text: string, threshold: number): Candidate[] {
  const candidates: Candidate[] = [];
  const stack: Array<{ char: string; start: number; line: number; kind: Kind | 'block' }> = [];
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') { line++; continue; }
    if (ch === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i + 2);
      if (end < 0) break;
      line += countNewlines(text, i, end);
      i = end - 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) break;
      line += countNewlines(text, i, end + 2);
      i = end + 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === BACKTICK) {
      const startLine = line;
      const end = findStringEnd(text, i, ch);
      if (end > i) {
        const bytes = Buffer.byteLength(text.slice(i, end + 1), 'utf8');
        if (bytes >= threshold) candidates.push({ start: i, end, line: startLine, kind: 'string' });
        line += countNewlines(text, i, end + 1);
        i = end;
      }
      continue;
    }
    if (ch === '[') {
      stack.push({ char: ch, start: i, line, kind: 'array' });
      continue;
    }
    if (ch === '{') {
      stack.push({
        char: ch,
        start: i,
        line,
        kind: isObjectLiteralStart(text, i) ? 'object' : 'block',
      });
      continue;
    }
    if (ch === ']' || ch === '}') {
      const open = stack.pop();
      if (open === undefined) continue;
      if ((open.char === '[' && ch !== ']') || (open.char === '{' && ch !== '}')) continue;
      if (open.kind === 'block') continue;
      const bytes = Buffer.byteLength(text.slice(open.start, i + 1), 'utf8');
      if (bytes >= threshold) {
        candidates.push({ start: open.start, end: i, line: open.line, kind: open.kind === 'array' ? 'array' : 'object' });
      }
    }
  }
  return candidates;
}

function outermost(candidates: Candidate[]): Candidate[] {
  const sorted = [...candidates].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Candidate[] = [];
  for (const candidate of sorted) {
    if (kept.some((outer) => outer.start <= candidate.start && candidate.end <= outer.end)) continue;
    kept.push(candidate);
  }
  return kept;
}

function suggestFor(kind: Kind, literal: string): string {
  if (kind === 'array' || kind === 'object') return 'rawfile/JSON：整表外置到 resources/rawfile/*.json，用 loader 读取';
  const body = literal.slice(1, -1).trim();
  if (body.startsWith('{') || body.startsWith('[')) return 'JSON/rawfile：字符串本身是 JSON，可直接落 rawfile/*.json';
  return 'resource/rawfile：大段文本外置到 rawfile 或资源文件';
}

function walkFiles(root: string, extensions: Set<string>, out: string[]): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(full, extensions, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = extname(entry.name).replace(/^\./, '').toLowerCase();
    if (extensions.has(ext)) out.push(full);
  }
}

function parsePositiveInt(value: string | null, fallback: number, label: string): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) failUsage(label + ' 必须是正整数：' + value);
  return parsed;
}

function parseExtensions(value: string | null): Set<string> {
  const rawValue = value === null ? DEFAULT_EXTENSIONS.join(',') : value;
  const extensions = rawValue.split(',').map((item) => item.trim().replace(/^\./, '').toLowerCase()).filter((item) => item !== '');
  if (extensions.length === 0) failUsage('--ext 不能为空（例如 ts,ets）');
  return new Set(extensions);
}

function scanFile(abs: string, cwd: string, threshold: number): Finding[] {
  const text = readFileSync(abs, 'utf8');
  const file = relPath(cwd, abs);
  const findings: Finding[] = [];
  for (const candidate of outermost(findCandidates(text, threshold))) {
    const literal = text.slice(candidate.start, candidate.end + 1);
    const bytes = Buffer.byteLength(literal, 'utf8');
    findings.push({
      file,
      line: candidate.line,
      kind: candidate.kind,
      bytes,
      estimatedHapBytes: bytes,
      estimatedHapMiB: Math.round(bytes / 1024 / 1024 * 1000) / 1000,
      preview: oneLine(literal, 120),
      suggestion: suggestFor(candidate.kind, literal),
    });
  }
  return findings;
}

function buildMarkdown(payload: Record<string, any>): string {
  const lines: string[] = [];
  lines.push('# 大常量表外置扫描（big-const）');
  lines.push('');
  lines.push('- root: ' + payload.root);
  lines.push('- threshold: ' + payload.threshold + ' bytes；ext: ' + payload.extensions.join(',') + '；scannedFiles: ' + payload.scannedFiles);
  lines.push('- findings: ' + payload.totalFindings + '（显示 ' + payload.findings.length + (payload.truncated ? '，已按 --limit 截断' : '') + '）；总 bytes: ' + payload.totalBytes + '（约 ' + (payload.totalBytes / 1024 / 1024).toFixed(2) + ' MiB）');
  lines.push('');
  lines.push('| file:line | kind | bytes | ≈HAP MiB | suggestion | preview |');
  lines.push('|---|---|---:|---:|---|---|');
  for (const finding of payload.findings) {
    lines.push('| ' + finding.file + ':' + finding.line + ' | ' + finding.kind + ' | ' + finding.bytes + ' | ' + finding.estimatedHapMiB.toFixed(3) + ' | ' + String(finding.suggestion).replace(/\|/g, '\\|') + ' | ' + String(finding.preview).replace(/\|/g, '\\|') + ' |');
  }
  lines.push('');
  if (payload.loaderTemplate !== null) {
    lines.push('## ArkTS rawfile/JSON 加载模板');
    lines.push('');
    for (const templateLine of payload.loaderTemplate.split('\n')) lines.push('    ' + templateLine);
    lines.push('');
  }
  lines.push('说明：estimatedHapBytes = 字面量 UTF-8 字节数（近似上界；HAP 压缩可能略小）；只扫描，不自动改写。');
  lines.push('');
  return lines.join('\n');
}

function main(): void {
  const raw = parseArgs(process.argv.slice(2));
  if (raw.help === true) { console.log(USAGE); process.exit(0); }
  const cwd = process.cwd();
  const rootArg = optional(raw, 'root');
  if (rootArg === null) failUsage('缺少 --root（要扫描的目录）');
  const root = resolve(cwd, rootArg);
  if (!isDirectory(root)) failUsage('--root 目录不存在：' + rootArg);

  const threshold = parsePositiveInt(optional(raw, 'threshold'), DEFAULT_THRESHOLD, '--threshold');
  const limit = parsePositiveInt(optional(raw, 'limit'), DEFAULT_LIMIT, '--limit');
  const extensions = parseExtensions(optional(raw, 'ext'));

  const outArg = optional(raw, 'out');
  const outDir = outArg === null ? null : resolve(cwd, outArg);
  if (outDir !== null && isWithin(outDir, root)) {
    failUsage('--out 不能位于 --root 内（big-const 只扫描，不往扫描目录写）：--out=' + outArg + '，--root=' + rootArg);
  }

  const files: string[] = [];
  try {
    walkFiles(root, extensions, files);
    files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch (error) {
    console.error('big-const: 读取失败：' + errorMessage(error));
    process.exitCode = 1;
    return;
  }

  const allFindings: Finding[] = [];
  try {
    for (const abs of files) allFindings.push(...scanFile(abs, cwd, threshold));
  } catch (error) {
    console.error('big-const: 读取失败：' + errorMessage(error));
    process.exitCode = 1;
    return;
  }

  allFindings.sort((a, b) => b.bytes - a.bytes || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line);
  const totalBytes = allFindings.reduce((sum, finding) => sum + finding.bytes, 0);
  const findings = allFindings.slice(0, limit);
  const loaderTemplate = raw['loader-template'] === true ? LOADER_TEMPLATE : null;
  const payload = {
    tool: 'big-const',
    version: TOOL_VERSION,
    root: rootArg,
    threshold,
    extensions: [...extensions].sort(),
    scannedFiles: files.length,
    totalFindings: allFindings.length,
    totalBytes,
    estimatedHapBytes: totalBytes,
    estimatedHapMiB: Math.round(totalBytes / 1024 / 1024 * 1000) / 1000,
    limit,
    truncated: allFindings.length > findings.length,
    findings,
    loaderTemplate,
    estimateNote: 'estimatedHapBytes 取字面量 UTF-8 字节数（近似上界；HAP 压缩后可能略小）',
  };

  const jsonText = JSON.stringify(payload, null, 2) + '\n';
  const mdText = buildMarkdown(payload);
  if (outDir !== null) {
    try {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'big-const-report.json'), jsonText, 'utf8');
      writeFileSync(join(outDir, 'big-const-report.md'), mdText, 'utf8');
    } catch (error) {
      failUsage('无法写 --out ' + outArg + '：' + errorMessage(error));
    }
  }

  if (raw.json === true) process.stdout.write(jsonText);
  if (raw.json === true && raw.md === true) console.log('');
  if (raw.md === true) process.stdout.write(mdText);
  if (raw.json !== true && raw.md !== true) {
    const lines: string[] = [];
    lines.push('big-const  root=' + rootArg + '  threshold=' + threshold + 'B  ext=' + [...extensions].sort().join(','));
    lines.push('扫描 ' + files.length + ' 文件；命中 ' + allFindings.length + ' 处；总 ' + totalBytes + ' bytes（约 ' + (totalBytes / 1024 / 1024).toFixed(2) + ' MiB）' + (payload.truncated ? '；按 --limit 显示前 ' + findings.length + ' 条' : ''));
    for (const finding of findings) {
      lines.push('  ' + String(finding.bytes).padStart(8) + 'B  ' + finding.kind.padEnd(6) + '  ' + finding.file + ':' + finding.line + '  ' + oneLine(finding.suggestion, 70));
      lines.push('            预览: ' + oneLine(finding.preview, 100));
    }
    if (findings.length === 0) lines.push('  （无命中：阈值 ' + threshold + 'B 下没有大数组/对象/字符串）');
    if (loaderTemplate !== null) {
      lines.push('');
      lines.push('ArkTS rawfile/JSON 加载模板（不写目标文件）：');
      for (const templateLine of loaderTemplate.split('\n')) lines.push('  ' + templateLine);
    }
    lines.push('说明：只扫描，不自动改写；estimatedHapBytes≈字面量 UTF-8 字节数。');
    console.log(lines.join('\n'));
  }
}

main();
