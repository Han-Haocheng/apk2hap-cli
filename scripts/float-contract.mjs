#!/usr/bin/env node
/**
 * float-contract.mjs — f64→f32 契约 lint：上游 Kotlin 的 Float 类型表 + 产品侧赋值/传参回扫。
 *
 * 做什么:
 *   上游（JVM/Android 侧 Kotlin）字段类型可能是 Float（IEEE-754 binary32）；转写出来的产品侧
 *   .ts/.ets 只有 JS number（binary64）。把 Float 槽位按 number 装/算会产生静默精度偏移，
 *   历史上只能手工 grep 抽查。本脚本把两件事做成一条命令:
 *     1) --upstream <dir>：递归扫 .kt，抽出「Float 类型字段 / 构造参数 / val-var 声明 / 函数参数」，
 *        生成类型表（每条含 字段名、上游 文件:行、文件 sha256）；
 *     2) --product <dir> ：扫 .ts/.ets，对表内符号的赋值点与传参点判定是否出现 double 语义。
 *
 * 精度判据（不是启发式）:
 *   - binary32 尾数 24 位。double 值 x 能被 binary32 精确表示 <=> Math.fround(x) === x。
 *     因此 3 / 0.5 / 0.25 / 1.5 这类整数与二进分数不报；0.1 / 0.3 / 0.30000000000000004 必报。
 *     超出 2^24 的整数在 binary32 也不精确，同样报（同样按 fround 判据，不靠位数猜）。
 *   - 除法、以及 Math.sqrt/log/pow/... 这类返回 binary64 的函数，结果直接写回 Float 槽位
 *     视为「未做 f32 收缩」；整表达式套了 Math.fround(...) 则视为已收缩，不报。
 *   - 只有「表内符号」是确定违规。表外符号只计入 unknown 计数与样例（默认不判错），
 *     --strict 才把 unknown 算违规。宁可少报，也不按名字猜。
 *
 * 用法:
 *   node scripts/float-contract.mjs --upstream <dir>                     # 只生成表并打印摘要
 *   node scripts/float-contract.mjs --upstream cases --upstream templates --write-table   # 多根合并成一张表
 *   node scripts/float-contract.mjs --product <dir>                      # 用已提交的表回扫产品侧
 *   node scripts/float-contract.mjs --upstream <dir> --product <dir>     # 现场生成表再回扫（不写盘）
 *   node scripts/float-contract.mjs --product <dir> --strict             # 表外符号也计为违规
 *   node scripts/float-contract.mjs --product <dir> --json               # 机器可读输出
 *   node scripts/float-contract.mjs --product <dir> --table <path>       # 换表；--out <path> 换写表位置
 *
 * 退出码: 0 = 无违规（含 --strict 下无表外违规）; 1 = 有违规; 2 = 用法错误（参数/缺表/目录不存在）
 *
 * 确定性: 条目按 (file, line, paramIndex, symbol) 排序；单个根时 file 是该根下的相对 POSIX 路径，
 *         多个根时再加一层根目录 basename 前缀（避免同名文件撞车）；不写时间戳、不写绝对路径；
 *         sha = sha256(JSON.stringify(entries))，同一输入重复生成逐字节相同。
 *         改了 cases/ 或 templates/ 下的 .kt 后需重跑:
 *           node scripts/float-contract.mjs --upstream cases --upstream templates --write-table
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), '..');

/** 表文件 schema 版本。 */
export const SCHEMA = 1;
/** 生成者标识，写进表文件，便于人看出表不是手抄的。 */
export const GENERATOR = 'scripts/float-contract.mjs';
/** 默认表位置。 */
export const DEFAULT_TABLE = join(REPO_ROOT, 'rules', 'float-contract.json');

/** Kotlin 里返回 binary64 的 Math 函数（它们的返回值写回 Float 槽位就是漏收缩）。 */
const DOUBLE_MATH_FNS = new Set([
  'sqrt', 'cbrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'pow', 'exp', 'expm1',
  'log', 'log2', 'log10', 'log1p', 'hypot', 'random',
]);

/** 违规原因（也是 --json 里 reason 的取值域）。 */
export const REASONS = [
  'literal-drift',
  'divide-writeback',
  'accumulate-writeback',
  'math-writeback',
  'param-number',
  'unknown-float-symbol',
];

/** 写入即产生 binary64 偏移的表达式归类；param-number / unknown-float-symbol 由传参与表外逻辑另行判定。 */
const DRIFT_KINDS = new Set(REASONS.filter((reason) => reason !== 'param-number' && reason !== 'unknown-float-symbol'));

const USAGE = [
  '用法:',
  '  node scripts/float-contract.mjs --upstream <dir> [--upstream <dir> ...] [--write-table] [--json]',
  '  node scripts/float-contract.mjs --product <dir> [--upstream <dir>] [--strict] [--table <path>] [--json]',
  '',
  '参数:',
  '  --upstream <dir>   递归扫 .kt，抽 Float 类型表（现场生成，不落盘；可重复给多个根，条目按根目录名加前缀）',
  '  --write-table      把表写入 rules/float-contract.json（确定性输出，需配合 --upstream）',
  '  --out <path>       覆盖写表位置（默认 rules/float-contract.json）',
  '  --product <dir>    递归扫 .ts/.ets，判定表内 Float 符号的赋值/传参是否引入 double 语义',
  '  --table <path>     回扫用的表（默认 rules/float-contract.json）',
  '  --strict           表外（unknown）符号也计为违规',
  '  --json             输出 { table, violations, unknown }',
  '  --help, -h         打印本帮助',
  '',
  '退出码: 0 无违规 / 1 有违规 / 2 用法错误',
].join('\n');

/** 用法错误：退出码 2。 */
export class UsageError extends Error {}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function toPosix(path) {
  return path.split(sep).join('/').replace(/\\/g, '/');
}

function requireDirectory(dir, flag) {
  if (!dir || !existsSync(dir)) throw new UsageError(flag + ' 指向的目录不存在: ' + String(dir));
  if (!statSync(dir).isDirectory()) throw new UsageError(flag + ' 需要目录: ' + dir);
  return resolve(dir);
}

/** 递归收集指定扩展名的文件，结果排序，保证确定性。 */
export function walkFiles(root, extensions) {
  const found = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    names.sort();
    for (const name of names) {
      if (name === 'node_modules' || name === '.git') continue;
      const full = join(dir, name);
      let info;
      try {
        info = statSync(full);
      } catch {
        continue;
      }
      if (info.isDirectory()) stack.push(full);
      else if (info.isFile() && extensions.some((ext) => name.endsWith(ext))) found.push(full);
    }
  }
  found.sort();
  return found;
}

/**
 * 把注释与字符串内容替换成空格（保留换行，偏移与行号不变）。
 * 保留长度是为了让所有匹配都能直接换算回原始 file:line。
 */
export function maskSource(text) {
  const chars = text.split('');
  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && text[i] !== '\n') {
        chars[i] = ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] !== '\n') chars[i] = ' ';
        i += 1;
      }
      if (i < n) {
        chars[i] = ' ';
        chars[i + 1] = ' ';
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '\u0060') {
      const triple = ch + ch + ch;
      if (text.startsWith(triple, i)) {
        const end = text.indexOf(triple, i + 3);
        const stop = end === -1 ? n : end + 3;
        for (let k = i; k < stop; k += 1) if (text[k] !== '\n') chars[k] = ' ';
        i = stop;
        continue;
      }
      let k = i + 1;
      while (k < n) {
        const c = text[k];
        if (c === '\\') {
          k += 2;
          continue;
        }
        if (c === ch) {
          k += 1;
          break;
        }
        if (c === '\n') break;
        k += 1;
      }
      for (let q = i; q < Math.min(k, n); q += 1) if (text[q] !== '\n') chars[q] = ' ';
      i = k;
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

function findMatch(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const c = text[i];
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 按顶层逗号切分括号区间，返回每段在原文里的区间。 */
function splitTopLevel(text, start, end) {
  const parts = [];
  let depth = 0;
  let partStart = start + 1;
  for (let i = start + 1; i < end; i += 1) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{' || c === '<') depth += 1;
    else if (c === ')' || c === ']' || c === '}' || c === '>') {
      if (c === '>' && text[i - 1] === '-') continue;
      depth = Math.max(0, depth - 1);
    } else if (c === ',' && depth === 0) {
      parts.push({ start: partStart, end: i, text: text.slice(partStart, i) });
      partStart = i + 1;
    }
  }
  if (partStart <= end) {
    const tail = text.slice(partStart, end);
    if (tail.trim() !== '') parts.push({ start: partStart, end, text: tail });
  }
  return parts;
}

function makeLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') starts.push(i + 1);
  return function lineOf(offset) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** f32 精度判据：Math.fround(x) === x 即 binary32 精确可表示。 */
export function f32Drift(value) {
  const f32 = Math.fround(value);
  return { drift: !Object.is(f32, value), f32 };
}

/** 把 Math.fround(...) 整段收成 F32 占位符，用于「已收缩」判定。 */
function stripFround(expr) {
  let out = '';
  let i = 0;
  const re = /Math\s*\.\s*fround\s*\(/g;
  let m;
  while ((m = re.exec(expr)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = findMatch(expr, open);
    if (close === -1) break;
    out += expr.slice(i, m.index) + 'F32';
    i = close + 1;
    re.lastIndex = close + 1;
  }
  return out + expr.slice(i);
}

function isFloatish(expr, floatNames) {
  if (/\d\.\d|\.\d/.test(expr)) return true;
  const ids = expr.match(/[A-Za-z_$][\w$]*/g);
  if (!ids) return false;
  return ids.some((id) => floatNames.has(id));
}

/**
 * 给一个表达式归类。返回值 kind ∈
 * empty / exact / shrunk / literal-drift / math-writeback / divide-writeback /
 * accumulate-writeback / copy / unknown
 */
export function classifyExpression(rawExpr, floatNames) {
  const expr = String(rawExpr).trim().replace(/[;,]+$/, '').trim();
  if (expr === '') return { kind: 'empty' };
  const literal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.exec(expr);
  if (literal) {
    const value = Number(expr);
    const result = f32Drift(value);
    if (result.drift) {
      return {
        kind: 'literal-drift',
        detail: '字面量 ' + expr + ' 在 binary32 不可精确表示（f32=' + String(result.f32) + '）',
      };
    }
    return { kind: 'exact' };
  }
  const stripped = stripFround(expr);
  if (stripped.trim() === 'F32') return { kind: 'shrunk' };
  const math = /\bMath\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
  let mm;
  while ((mm = math.exec(stripped)) !== null) {
    if (DOUBLE_MATH_FNS.has(mm[1])) {
      return {
        kind: 'math-writeback',
        detail: 'Math.' + mm[1] + '(...) 返回 binary64，写入前未做 f32 收缩',
      };
    }
  }
  if (stripped.includes('/')) {
    return { kind: 'divide-writeback', detail: '除法结果在 TS 是 binary64，写入前未做 f32 收缩' };
  }
  const neutral = stripped.replace(/[eE][+-]?\d+/g, 'E');
  const hasAddSub = /[A-Za-z0-9_$)\]]\s*[+\-]\s*[A-Za-z0-9_$(.]/.test(neutral);
  if (hasAddSub && isFloatish(stripped, floatNames)) {
    return { kind: 'accumulate-writeback', detail: '浮点累加/相减结果直接写回，未做 f32 收缩' };
  }
  if (/^[A-Za-z_$][\w$]*$/.test(expr)) return { kind: 'copy', name: expr };
  return { kind: 'unknown' };
}

/** 解析单个 .kt 文件里的 Float 声明。返回 { entries, relPath }。 */
export function parseUpstreamFile(absPath, upstreamRoot) {
  const raw = readFileSync(absPath);
  const text = raw.toString('utf8');
  const masked = maskSource(text);
  const lineOf = makeLineIndex(masked);
  const relPath = toPosix(relative(upstreamRoot, absPath));
  const fileSha256 = sha256(raw);
  const entries = [];
  const seen = new Set();

  function push(entry) {
    const key = [entry.file, entry.line, entry.kind, entry.symbol, entry.paramIndex].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  }

  // 1) 函数签名区间：拿到 owner 与参数序号，参数序号按「全部参数」计。
  const regions = [];
  const funRe = /\bfun\s+(?:<[^>]*>\s*)?([A-Za-z_$][\w$]*)\s*(?:<[^()]*?>)?\s*\(/g;
  let fm;
  while ((fm = funRe.exec(masked)) !== null) {
    const open = fm.index + fm[0].length - 1;
    const close = findMatch(masked, open);
    if (close === -1) continue;
    regions.push({ owner: fm[1], start: open, end: close });
    const parts = splitTopLevel(masked, open, close);
    parts.forEach((part, index) => {
      const chunk = part.text.trim();
      const m = /^(?:@[A-Za-z_$][\w$]*(?:\([^)]*\))?\s*)*(?:(?:private|internal|public|protected|override|open|final|val|var|const)\s+)*([A-Za-z_$][\w$]*)\s*:\s*Float\b(\?)?/.exec(chunk);
      if (!m) return;
      push({
        symbol: m[1],
        kind: 'fun-param',
        type: m[2] ? 'Float?' : 'Float',
        file: relPath,
        line: lineOf(part.start + (part.text.length - part.text.trimStart().length)),
        owner: fm[1],
        paramIndex: index,
        fileSha256,
      });
    });
  }

  // 2) 其余 Float 声明：val/var 字段与构造参数。
  const useRe = /([A-Za-z_$][\w$]*)\s*:\s*Float\b(\?)?/g;
  let um;
  while ((um = useRe.exec(masked)) !== null) {
    const nameStart = um.index;
    if (regions.some((r) => nameStart > r.start && nameStart < r.end)) continue;
    const before = masked.slice(Math.max(0, nameStart - 24), nameStart);
    const vv = /(?:^|[\s(,])(val|var)\s+$/.exec(before);
    push({
      symbol: um[1],
      kind: vv ? vv[1] : 'ctor-param',
      type: um[2] ? 'Float?' : 'Float',
      file: relPath,
      line: lineOf(nameStart),
      owner: null,
      paramIndex: null,
      fileSha256,
    });
  }

  return { entries, relPath };
}

/** 生成类型表（entries 已排序，sha 由 entries 的紧凑 JSON 得出）。多个根时条目加根目录名前缀。 */
export function buildTable(upstreamRoots) {
  const roots = (Array.isArray(upstreamRoots) ? upstreamRoots : [upstreamRoots])
    .map((dir) => requireDirectory(dir, '--upstream'));
  if (roots.length === 0) throw new UsageError('--upstream 至少要给一个目录');
  const multi = roots.length > 1;
  if (multi) {
    const names = roots.map((root) => toPosix(basename(root)));
    if (new Set(names).size !== names.length) {
      throw new UsageError('多个 --upstream 目录同名（' + names.join(', ') + '），条目路径会撞车');
    }
  }
  const entries = [];
  for (const root of roots) {
    const prefix = multi ? toPosix(basename(root)) + '/' : '';
    for (const absPath of walkFiles(root, ['.kt'])) {
      for (const entry of parseUpstreamFile(absPath, root).entries) {
        entries.push(prefix === '' ? entry : { ...entry, file: prefix + entry.file });
      }
    }
  }
  entries.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    const ai = a.paramIndex === null ? -1 : a.paramIndex;
    const bi = b.paramIndex === null ? -1 : b.paramIndex;
    if (ai !== bi) return ai - bi;
    if (a.symbol !== b.symbol) return a.symbol < b.symbol ? -1 : 1;
    return 0;
  });
  return { entries, sha: sha256(Buffer.from(JSON.stringify(entries), 'utf8')) };
}

export function tableDocument(table) {
  return {
    schema: SCHEMA,
    generator: GENERATOR,
    shaScope: 'sha256(JSON.stringify(entries))',
    sha: table.sha,
    entries: table.entries,
  };
}

function loadTable(tablePath) {
  if (!existsSync(tablePath)) {
    throw new UsageError(
      '找不到类型表 ' + tablePath + '；先跑 node scripts/float-contract.mjs --upstream <dir> --write-table',
    );
  }
  let doc;
  try {
    doc = JSON.parse(readFileSync(tablePath, 'utf8'));
  } catch (error) {
    throw new UsageError('类型表不是合法 JSON: ' + tablePath + '（' + String(error && error.message) + '）');
  }
  if (!doc || !Array.isArray(doc.entries)) throw new UsageError('类型表缺少 entries 数组: ' + tablePath);
  const sha = sha256(Buffer.from(JSON.stringify(doc.entries), 'utf8'));
  return { entries: doc.entries, sha, declaredSha: doc.sha ?? null };
}

/** 产品侧扫描：返回 { files, violations, unknown }。 */
export function scanProduct(productDir, table, options) {
  const strict = Boolean(options && options.strict);
  const root = requireDirectory(productDir, '--product');
  const files = walkFiles(root, ['.ts', '.ets']);

  // 赋值点只认「字段 / val / var / 构造参数」：函数参数只用于传参点比对。
  // 这样能避免产品侧同名局部变量（例如 let pad = 0）被上游 fun-param 名字误伤。
  const bySymbol = new Map();
  const paramsByOwner = new Map();
  for (const entry of table.entries) {
    if (entry.kind === 'fun-param' && entry.owner) {
      let map = paramsByOwner.get(entry.owner);
      if (!map) {
        map = new Map();
        paramsByOwner.set(entry.owner, map);
      }
      if (!map.has(entry.paramIndex)) map.set(entry.paramIndex, entry);
      continue;
    }
    const list = bySymbol.get(entry.symbol) ?? [];
    list.push(entry);
    bySymbol.set(entry.symbol, list);
  }
  for (const list of bySymbol.values()) {
    list.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line));
  }

  const violations = [];
  const unknown = [];
  const seenViolation = new Set();
  const seenUnknown = new Set();

  function upstreamOf(symbol) {
    const list = bySymbol.get(symbol);
    if (!list || list.length === 0) return null;
    return list[0].file + ':' + list[0].line;
  }

  function addViolation(file, line, symbol, reason, detail, upstream) {
    const key = [file, line, symbol, reason].join('|');
    if (seenViolation.has(key)) return;
    seenViolation.add(key);
    violations.push({ file, line, symbol, reason, detail, upstream });
  }

  function addUnknown(file, line, symbol, reason, detail) {
    const key = [file, line, symbol, reason].join('|');
    if (seenUnknown.has(key)) return;
    seenUnknown.add(key);
    unknown.push({ file, line, symbol, reason, detail });
  }

  const STRICT_REASON = 'unknown-float-symbol';

  for (const absPath of files) {
    const relPath = toPosix(relative(root, absPath));
    const text = readFileSync(absPath, 'utf8');
    const masked = maskSource(text);
    const lineOf = makeLineIndex(masked);
    const lines = masked.split('\n');
    const floatNames = new Set(bySymbol.keys());
    const localDecl = new Map();

    // 第一遍：收集本文件的 const/let/var，用于判定「变量里装的是不是 double 值」。
    const declRe = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=(?![=>])\s*(.+)$/;
    for (const line of lines) {
      const m = declRe.exec(line);
      if (!m) continue;
      const result = classifyExpression(m[2], floatNames);
      if (DRIFT_KINDS.has(result.kind)) {
        localDecl.set(m[1], true);
      } else if (result.kind === 'exact' || result.kind === 'shrunk') {
        localDecl.set(m[1], false);
      } else if (result.kind === 'copy' && localDecl.has(result.name)) {
        localDecl.set(m[1], localDecl.get(result.name));
      } else if (!localDecl.has(m[1])) {
        localDecl.set(m[1], null);
      }
    }

    function record(symbol, expr, offset, forceKind) {
      const line = lineOf(offset);
      const result = forceKind
        ? { kind: forceKind, detail: detailFor(forceKind) }
        : classifyExpression(expr, floatNames);
      if (!DRIFT_KINDS.has(result.kind)) return;
      const upstream = upstreamOf(symbol);
      if (upstream) {
        addViolation(relPath, line, symbol, result.kind, result.detail, upstream);
      } else if (strict) {
        addViolation(relPath, line, symbol, STRICT_REASON,
          '表外符号出现 double 语义写入（' + result.kind + '）；--strict 下计为违规', '未知');
      } else {
        addUnknown(relPath, line, symbol, result.kind, result.detail);
      }
    }

    function detailFor(kind) {
      if (kind === 'divide-writeback') return '复合赋值里的除法结果是 binary64，未做 f32 收缩';
      if (kind === 'accumulate-writeback') return '复合赋值累加，未做 f32 收缩';
      return '算术复合赋值，未做 f32 收缩';
    }

    const asgRe = /^\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)*([A-Za-z_$][\w$]*)\s*(?::[^=]*)?([+\-*/]?)=(?![=>])\s*(.+)$/;
    const propRe = /^\s*([A-Za-z_$][\w$]*)\s*:\s*(.*)$/;

    // 第二遍：赋值点与对象字面量属性。
    let offsetCursor = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const lineStart = offsetCursor;
      offsetCursor += line.length + 1;
      if (line.trim() === '') continue;

      const decl = declRe.exec(line);
      if (decl) {
        record(decl[1], decl[2], lineStart + line.indexOf(decl[1]));
        continue;
      }
      const asg = asgRe.exec(line);
      if (asg) {
        const op = asg[2];
        const symbol = asg[1];
        let force = null;
        if (op === '/') force = 'divide-writeback';
        else if ((op === '+' || op === '-') && isFloatish(asg[3], floatNames)) {
          force = 'accumulate-writeback';
        }
        record(symbol, asg[3], lineStart + line.indexOf(symbol), force);
        continue;
      }
      const prop = propRe.exec(line);
      if (prop && /^[-\d.(]|^Math\s*\./.test(prop[2])) {
        record(prop[1], prop[2], lineStart + line.indexOf(prop[1]));
      }
    }

    // 第三遍：把 number 传给表内 Float 参数（按上游参数序号对齐实参）。
    if (paramsByOwner.size > 0) {
      for (const [owner, paramMap] of paramsByOwner) {
        const callRe = new RegExp('(^|[^.\\w$])' + owner.replace(/[$]/g, '\\$') + '\\s*\\(', 'g');
        let cm;
        while ((cm = callRe.exec(masked)) !== null) {
          const prefix = masked.slice(Math.max(0, cm.index - 12), cm.index + cm[1].length);
          if (/(?:function|fun)\s+$/.test(prefix)) continue;
          const open = cm.index + cm[0].length - 1;
          const close = findMatch(masked, open);
          if (close === -1) continue;
          const args = splitTopLevel(masked, open, close);
          for (const [paramIndex, entry] of paramMap) {
            const arg = args[paramIndex];
            if (!arg) continue;
            const text2 = arg.text.trim();
            if (text2 === '') continue;
            const result = classifyExpression(text2, floatNames);
            const line = lineOf(arg.start + (arg.text.length - arg.text.trimStart().length));
            let drifting = false;
            let detail = '';
            if (result.kind === 'copy') {
              const state = localDecl.get(result.name);
              if (state === true) {
                drifting = true;
                detail = '变量 ' + result.name + ' 装着 binary64 值，直接传给上游 Float 参数 ' + entry.symbol;
              } else if (state === null || state === undefined) {
                addUnknown(relPath, line, entry.symbol, 'param-number',
                  '实参 ' + result.name + ' 无法证明是 binary32 值（表内 Float 参数第 ' + paramIndex + ' 位）');
                continue;
              }
            } else if (DRIFT_KINDS.has(result.kind)) {
              drifting = true;
              detail = '实参 ' + text2 + ' 是 binary64：' + result.detail;
            }
            if (!drifting) continue;
            addViolation(relPath, line, entry.symbol, 'param-number',
              detail + '（第 ' + paramIndex + ' 个实参）', entry.file + ':' + entry.line);
          }
        }
      }
    }
  }

  const cmp = (a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1)
    : a.line !== b.line ? a.line - b.line
      : a.symbol !== b.symbol ? (a.symbol < b.symbol ? -1 : 1)
        : a.reason < b.reason ? -1 : 1);
  violations.sort(cmp);
  unknown.sort(cmp);
  return { files: files.length, violations, unknown };
}

/** 输出：--json 的机器格式。 */
export function jsonReport(table, scan, limit) {
  const cap = typeof limit === 'number' ? limit : 10;
  return {
    table: { entries: table.entries, sha: table.sha },
    violations: scan ? scan.violations : [],
    unknown: {
      count: scan ? scan.unknown.length : 0,
      samples: scan ? scan.unknown.slice(0, cap) : [],
    },
  };
}

/** 输出：人读格式。 */
export function humanReport(table, scan, tableSource) {
  const lines = [];
  lines.push('float-contract: 表 ' + table.entries.length + ' 条, sha ' + table.sha.slice(0, 12)
    + '（来源 ' + tableSource + '）');
  if (!scan) return lines.join('\n');
  lines.push('产品侧: ' + scan.files + ' 个 .ts/.ets, 违规 ' + scan.violations.length
    + ' 处, 表外候选 ' + scan.unknown.length + ' 处');
  for (const v of scan.violations) {
    lines.push('  VIOLATION ' + v.file + ':' + v.line + ' ' + v.symbol + ' [' + v.reason + '] '
      + v.detail + ' (upstream ' + v.upstream + ')');
  }
  if (scan.unknown.length > 0) {
    lines.push('  unknown（默认不判错，--strict 才算违规）:');
    for (const u of scan.unknown.slice(0, 10)) {
      lines.push('    ' + u.file + ':' + u.line + ' ' + u.symbol + ' [' + u.reason + '] ' + u.detail);
    }
    if (scan.unknown.length > 10) lines.push('    ... 其余 ' + (scan.unknown.length - 10) + ' 条省略');
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = {
    upstreams: [],
    product: null,
    writeTable: false,
    out: DEFAULT_TABLE,
    table: DEFAULT_TABLE,
    strict: false,
    json: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const [name, inline] = arg.includes('=')
      ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
      : [arg, undefined];
    const take = () => {
      if (inline !== undefined) return inline;
      index += 1;
      if (index >= argv.length) throw new UsageError(name + ' 需要一个值');
      return argv[index];
    };
    if (name === '--upstream') options.upstreams.push(take());
    else if (name === '--product') options.product = take();
    else if (name === '--write-table') options.writeTable = true;
    else if (name === '--out') options.out = take();
    else if (name === '--table') options.table = take();
    else if (name === '--strict') options.strict = true;
    else if (name === '--json') options.json = true;
    else if (name === '--help' || name === '-h') options.help = true;
    else throw new UsageError('未知参数: ' + arg);
  }
  return options;
}

export function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (options.upstreams.length === 0 && !options.product) {
    throw new UsageError('至少需要 --upstream <dir> 或 --product <dir> 之一；--help 查看用法');
  }
  if (options.writeTable && options.upstreams.length === 0) {
    throw new UsageError('--write-table 必须配合 --upstream <dir>（表只能从上游生成，不能手抄）');
  }

  let table;
  let tableSource;
  if (options.upstreams.length > 0) {
    table = buildTable(options.upstreams);
    tableSource = '现场扫描 ' + options.upstreams.join(' + ');
  } else {
    const loaded = loadTable(options.table);
    table = { entries: loaded.entries, sha: loaded.sha };
    tableSource = options.table;
    if (loaded.declaredSha && loaded.declaredSha !== loaded.sha) {
      console.error('警告: 表内 sha 与 entries 重算值不一致（' + options.table + '），表可能被手改过');
    }
  }

  if (options.writeTable) {
    const outPath = resolve(options.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(tableDocument(table), null, 2) + '\n');
    tableSource = tableSource + ' → ' + options.out;
  }

  const scan = options.product ? scanProduct(options.product, table, { strict: options.strict }) : null;

  if (options.json) {
    console.log(JSON.stringify(jsonReport(table, scan), null, 2));
  } else {
    console.log(humanReport(table, scan, tableSource));
  }

  if (scan && scan.violations.length > 0) return 1;
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(SELF).href) {
  // 用 exitCode 而不是 process.exit：管道上的 stdout 是异步写，强退可能截断大 JSON。
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof UsageError) {
      console.error('');
      console.error(USAGE);
      process.exitCode = 2;
    } else {
      process.exitCode = 1;
    }
  }
}
