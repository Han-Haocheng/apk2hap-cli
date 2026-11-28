#!/usr/bin/env node
/**
 * semantic-scan —— 上游 JVM 源码（.kt/.java）的「转写到 JS/ArkTS 会变语义」调用点扫描。
 *
 * 做什么:
 *   APK→HAP 的源码级迁移要把 Kotlin/Java 逻辑改写成 ArkTS/JS。有一批调用点的语义在两种运行时
 *   并不相等（空白定义、码元/码点、默认 Locale、binary32/binary64、时间基准、集合相等与遍历顺序），
 *   历史上只能靠人肉 review 记，容易漏。本脚本把它们做成一条命令：递归扫 .kt/.java，
 *   按 6 个固定 riskClass 报出「触发 token + 文件:行 + 源码片段」。
 *
 * 6 类 riskClass（id 是对外契约，不要改名）:
 *   whitespace  isBlank/isWhitespace/trim()/replace(" ","")/split(" ")、isEmpty 与 isBlank 混用
 *   codepoint   Regex/toRegex/Pattern、反斜杠 s 字面量、isLetter/isDigit、codePoint* 与码元操作混用
 *   case        equalsIgnoreCase/lowercase()/lowercase(Locale)/uppercase()/uppercase(Locale)/
 *               toLowerCase(Locale)/toUpperCase(Locale)/capitalize()/Locale.getDefault
 *   numeric     Float/Double 累加、toFloat()/toDouble()、Float.compare、Math.round 后转整型、BigDecimal(double)
 *   time        new Date()/Calendar/GregorianCalendar/Joda/Instant/LocalDate/TimeZone/SimpleDateFormat
 *   collection  sort/sorted/Comparator、override equals/hashCode、distinct/groupBy、哈希容器 + 遍历点
 *
 * 判据（宁可少报，不可乱报）:
 *   1) 每条命中都锚在一个具体 token 上：api 就是那个 token，不是「这行里出现 Float 就报」。
 *      复合判据（Float 累加、Math.round 后 toInt、码点混用、哈希容器 + 遍历点）必须两侧条件同时成立才报。
 *   2) 注释与字符串字面量里的 token 不算。按行做词法剥离：行注释、块注释（Kotlin 允许嵌套，按层计数）、
 *      """ 原样字符串、普通字符串与字符字面量。只有少数针对字面量参数的规则例外
 *      （replace(" ","")、split(" ")、反斜杠 s），它们在一份「只剥注释、保留字面量」的视图上匹配。
 *   3) 同一行内同 (api, riskClass) 只记一次（取最靠左的那次）。
 *   4) import / package 行默认跳过，避免 java.util.Comparator 这类纯声明被当成用法。
 *   5) 只报有证据的：不按名字猜类型，不做跨文件数据流。Float/Double 累加只在同文件能看到声明时才报。
 *
 * 用法:
 *   node scripts/semantic-scan.mjs [--root <dir>]... [--class <id>[,<id>]] [--json] [--fail-on-risk] [--help]
 *
 *   --root <dir>     扫描根，可多次；默认当前目录。递归 .kt/.java，
 *                    跳过 .git/node_modules/build/out/.gradle/.idea/.agents/.dsh-ops；不跟随软链
 *   --class <ids>    只保留这些 riskClass（逗号分隔，可多次）；未知 id 报用法错误
 *   --json           输出机器可读 JSON
 *   --fail-on-risk   有命中时退出码 1（默认 0）
 *
 * JSON 形状（固定，不含时间戳、不含绝对路径）:
 *   { version: 1,
 *     roots: ["<相对 POSIX 路径>", ...],
 *     findings: [{ file, line, riskClass, api, excerpt }],
 *     summary: { byClass: { whitespace, codepoint, case, numeric, time, collection } } }
 *   file     相对扫描根的 POSIX 路径；多根时前缀该根目录的 basename（避免同名文件撞车）
 *   api      触发它的 token：API 规则给 API 名（如 isBlank / Float.compare / Float +=），
 *            字面量规则给源码原文（反斜杠 s 字面量原样照抄，不做规范化）
 *   excerpt  源码原文片段，原文不做任何改写：短行是整行 trim 后内容；长行以命中 token 为中心截取，
 *            两端被截断处以 … 标记。命中 token 必在其中；字面量规则里 api 与 excerpt 里的 token 逐字相同。
 *            «» 高亮只出现在人读模式，JSON 里没有。
 *
 * 退出码: 0 = 扫完（含零命中）；1 = --fail-on-risk 且 findings 非空；2 = 用法错误（参数/根不存在/未知 class）
 *
 * 确定性: findings 按 (file, line, riskClass, api) 排序；同输入重复运行 stdout 逐字节相同；
 *         不联网、不装依赖、不写盘。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

/** 输出 schema 版本。 */
export const VERSION = 1;

/** 6 个固定 riskClass；顺序即人读汇总的顺序，也是 JSON 里 byClass 的键序。 */
export const RISK_CLASSES = ['whitespace', 'codepoint', 'case', 'numeric', 'time', 'collection'];

const SOURCE_EXTS = new Set(['.kt', '.java']);
const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'build', 'out', '.gradle', '.idea', '.agents', '.dsh-ops',
]);

class UsageError extends Error {}

const USAGE = [
  '用法：',
  '  node scripts/semantic-scan.mjs [--root <dir>]... [--class <id>[,<id>]] [--json] [--fail-on-risk]',
  '',
  '递归扫 .kt/.java，报出「转写到 JS/ArkTS 会变语义」的调用点，按 6 类 riskClass 归类：',
  '  whitespace  空白定义差异（isBlank/isWhitespace/trim()/replace(" ","")/split(" ")、isEmpty 与 isBlank 混用）',
  '  codepoint   码元 vs 码点（Regex/toRegex/Pattern、反斜杠 s 字面量、isLetter/isDigit、codePoint* 与 length/substring 混用）',
  '  case        大小写与 Locale（equalsIgnoreCase/lowercase()/lowercase(Locale)/uppercase()/uppercase(Locale)/',
  '              toLowerCase(Locale)/toUpperCase(Locale)/capitalize()/Locale.getDefault）',
  '  numeric     binary32 vs binary64（Float/Double 累加、toFloat/toDouble、Float.compare、Math.round 后转整型、BigDecimal(double)）',
  '  time        时间基准（new Date()/Calendar/GregorianCalendar/Joda/Instant/LocalDate/TimeZone/SimpleDateFormat）',
  '  collection  集合相等与顺序（sort/sorted/Comparator、override equals/hashCode、distinct/groupBy、哈希容器 + 遍历点）',
  '',
  '  --root <dir>     扫描根，可多次；默认当前目录。递归 .kt/.java，跳过 .git/node_modules/build/out/.gradle/.idea',
  '  --class <ids>    只保留这些 riskClass（逗号分隔，可多次）；未知 id 报用法错误',
  '  --json           输出机器可读 JSON',
  '  --fail-on-risk   有命中时退出码 1（默认 0）',
  '  --help, -h       显示本帮助',
  '',
  '退出码：0 = 扫完；1 = --fail-on-risk 且 findings 非空；2 = 用法错误。',
].join('\n');

/**
 * 按行剥离注释与字面量，返回两份等长视图。
 *
 *   mask = 注释 + 字符串/字符字面量全部替换成空格（匹配标识符类 token 用，注释与字面量里的
 *          trim() / isBlank 之类不会被误报）
 *   code = 只剥离注释、保留字面量原文（匹配 replace(" ","") 这类字面量参数用）
 *
 * state 跨行携带：block 是块注释嵌套层数（Kotlin 允许嵌套块注释），raw 表示正处在 """ 原样字符串内。
 */
function stripLine(line, state) {
  const maskArr = line.split('');
  const codeArr = line.split('');
  const blank = (arr, from, to) => {
    const end = Math.min(to, arr.length);
    for (let k = from; k < end; k += 1) arr[k] = ' ';
  };
  let i = 0;
  while (i < line.length) {
    if (state.block > 0) {
      if (line.startsWith('/*', i)) {
        state.block += 1;
        blank(maskArr, i, i + 2);
        blank(codeArr, i, i + 2);
        i += 2;
        continue;
      }
      if (line.startsWith('*/', i)) {
        state.block -= 1;
        blank(maskArr, i, i + 2);
        blank(codeArr, i, i + 2);
        i += 2;
        continue;
      }
      blank(maskArr, i, i + 1);
      blank(codeArr, i, i + 1);
      i += 1;
      continue;
    }
    if (state.raw) {
      if (line.startsWith('"""', i)) {
        state.raw = false;
        blank(maskArr, i, i + 3);
        i += 3;
        continue;
      }
      blank(maskArr, i, i + 1);
      i += 1;
      continue;
    }
    if (line.startsWith('//', i)) {
      blank(maskArr, i, line.length);
      blank(codeArr, i, line.length);
      break;
    }
    if (line.startsWith('/*', i)) {
      state.block = 1;
      blank(maskArr, i, i + 2);
      blank(codeArr, i, i + 2);
      i += 2;
      continue;
    }
    if (line.startsWith('"""', i)) {
      state.raw = true;
      blank(maskArr, i, i + 3);
      i += 3;
      continue;
    }
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      blank(maskArr, i, Math.min(j, line.length));
      i = j;
      continue;
    }
    i += 1;
  }
  return { mask: maskArr.join(''), code: codeArr.join('') };
}

/** excerpt 窗口上限：短行给整行，长行以命中 token 为中心截取。 */
const EXCERPT_MAX = 200;

/**
 * 截取源码片段。原文不改写；只有 highlight=true（人读模式）才给命中 token 套 «»，
 * JSON 里的 excerpt 保持源码原文，便于直接对回文件。
 */
function excerptOf(line, start, end, highlight) {
  let from = 0;
  let to = line.length;
  if (line.length > EXCERPT_MAX) {
    from = Math.max(0, start - 60);
    to = Math.min(line.length, from + EXCERPT_MAX);
    if (to - from < EXCERPT_MAX) from = Math.max(0, to - EXCERPT_MAX);
  }
  let text = line.slice(from, to);
  if (highlight) {
    const a = start - from;
    const b = end - from;
    if (a >= 0 && b <= text.length && b > a) {
      text = text.slice(0, a) + '«' + text.slice(a, b) + '»' + text.slice(b);
    }
  }
  text = text.replace(/^\s+/, '').replace(/\s+$/, '');
  if (text === '') text = line.trim();
  return (from > 0 ? '…' : '') + text + (to < line.length ? '…' : '');
}

/**
 * 单 token 规则表。
 *   re           带 g 的正则；每行开始前会把 lastIndex 归零
 *   view         'mask' = 剥掉注释与字面量后匹配（默认）；'code' = 保留字面量（字面量参数规则用）
 *   api          命中后写进 findings 的 token 名；可以是 (m) => string
 *   onImport     是否允许在 import/package 行命中（默认 false）
 *   accept       额外判据（m 命中时再确认一次），返回 false 则不算命中
 */
/** 一个反斜杠字符：本文件里不写转义序列，省得与规则本身的反斜杠互相干扰。 */
const BS = String.fromCharCode(92);
/** 一个双引号：用来拼出 api 里字面量的写法。 */
const DQ = String.fromCharCode(34);

/**
 * 字面量里的反斜杠 s：手写扫描器，不走正则，免得规则的正则又要处理一层反斜杠转义。
 * 逐字符跳过字符串字面量，看体里有没有 1~2 个反斜杠紧跟小写 s，且 s 后面不是标识符字符。
 * 该写法在 JVM 里是正则的空白类；JS/ArkTS 的空白类还含 NBSP、BOM 等，语义并不等价。
 */
function scanBackslashS(text) {
  const hits = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== DQ) { i += 1; continue; }
    const bodyStart = i + 1;
    let j = bodyStart;
    while (j < text.length) {
      if (text[j] === BS) { j += 2; continue; }
      if (text[j] === DQ) break;
      j += 1;
    }
    const body = text.slice(bodyStart, Math.min(j, text.length));
    if (matchesEscapedS(body)) {
      const end = Math.min(j + 1, text.length);
      hits.push({ api: text.slice(i, end), start: i, end });
    }
    i = j + 1;
  }
  return hits;
}

/** body 里是否有 1~2 个反斜杠紧跟小写 s（排除大写 S 与后面的单词字符）。 */
function matchesEscapedS(body) {
  let i = 0;
  while (i < body.length) {
    if (body[i] !== BS) { i += 1; continue; }
    let j = i;
    while (j < body.length && body[j] === BS) j += 1;
    const runLength = j - i;
    if ((runLength === 1 || runLength === 2) && body[j] === 's') {
      const next = body[j + 1];
      if (next === undefined || !/[A-Za-z0-9_]/.test(next)) return true;
    }
    i = j;
  }
  return false;
}

const TOKEN_RULES = [
  // ---- whitespace ----
  { riskClass: 'whitespace', api: 'isBlank', re: /\bisBlank\s*\(/g },
  { riskClass: 'whitespace', api: 'isWhitespace', re: /\bisWhitespace\s*\(/g },
  { riskClass: 'whitespace', api: 'trim', re: /\.\s*trim\s*\(\s*\)/g },
  {
    riskClass: 'whitespace',
    view: 'code',
    api: (m) => m[1] + '(" ", "")',
    re: /\.\s*(replace|replaceAll)\s*\(\s*(["']) \2\s*,\s*(["'])\3\s*\)/g,
  },
  { riskClass: 'whitespace', view: 'code', api: 'split(" ")', re: /\.\s*split\s*\(\s*(["']) \1\s*[,)]/g },

  // ---- codepoint ----
  { riskClass: 'codepoint', api: 'Regex', re: /\bRegex\s*\(/g },
  { riskClass: 'codepoint', api: 'toRegex()', re: /\.\s*toRegex\s*\(\s*\)/g },
  { riskClass: 'codepoint', api: 'Pattern.compile', re: /\bPattern\s*\.\s*compile\s*\(/g },
  {
    riskClass: 'codepoint',
    view: 'code',
    api: DQ + BS + 's' + DQ,
    scan: (text) => scanBackslashS(text),
  },
  { riskClass: 'codepoint', api: 'isLetter', re: /\bisLetter\s*\(/g },
  { riskClass: 'codepoint', api: 'isDigit', re: /\bisDigit\s*\(/g },

  // ---- case ----
  { riskClass: 'case', api: 'equalsIgnoreCase', re: /\bequalsIgnoreCase\s*\(/g },
  { riskClass: 'case', api: 'toLowerCase(Locale)', re: /\.\s*toLowerCase\s*\(\s*[A-Za-z_][\w$]*/g },
  { riskClass: 'case', api: 'toLowerCase()', re: /\.\s*toLowerCase\s*\(\s*\)/g },
  { riskClass: 'case', api: 'toUpperCase(Locale)', re: /\.\s*toUpperCase\s*\(\s*[A-Za-z_][\w$]*/g },
  { riskClass: 'case', api: 'toUpperCase()', re: /\.\s*toUpperCase\s*\(\s*\)/g },
  { riskClass: 'case', api: 'lowercase()', re: /\.\s*lowercase\s*\(\s*\)/g },
  { riskClass: 'case', api: 'lowercase(Locale)', re: /\.\s*lowercase\s*\(\s*[A-Za-z_][\w$]*/g },
  { riskClass: 'case', api: 'uppercase()', re: /\.\s*uppercase\s*\(\s*\)/g },
  { riskClass: 'case', api: 'uppercase(Locale)', re: /\.\s*uppercase\s*\(\s*[A-Za-z_][\w$]*/g },
  { riskClass: 'case', api: 'capitalize()', re: /\.\s*capitalize\s*\(\s*\)/g },
  { riskClass: 'case', api: 'Locale.getDefault', re: /\bLocale\s*\.\s*getDefault\s*\(/g },

  // ---- numeric ----
  { riskClass: 'numeric', api: 'toFloat()', re: /\.\s*toFloat\s*\(\s*\)/g },
  { riskClass: 'numeric', api: 'toDouble()', re: /\.\s*toDouble\s*\(\s*\)/g },
  { riskClass: 'numeric', api: 'Float.compare', re: /\bFloat\s*\.\s*compare\s*\(/g },
  { riskClass: 'numeric', api: 'Double.compare', re: /\bDouble\s*\.\s*compare\s*\(/g },
  {
    riskClass: 'numeric',
    api: 'new BigDecimal(double)',
    re: /\bnew\s+BigDecimal\s*\(\s*[-+]?\d+\.\d+[fFdD]?\s*[,)]/g,
  },
  {
    riskClass: 'numeric',
    api: 'BigDecimal.valueOf(double)',
    re: /\bBigDecimal\s*\.\s*valueOf\s*\(\s*[-+]?\d+\.\d+/g,
  },

  // ---- time ----
  { riskClass: 'time', api: (m) => m[0].trim().replace(/\s+/g, ' '), re: /\bnew\s+Date\s*\(\s*\)|\bDate\s*\(\s*\)/g },
  { riskClass: 'time', api: 'Calendar.getInstance', re: /\bCalendar\s*\.\s*getInstance\s*\(/g },
  { riskClass: 'time', api: 'GregorianCalendar', re: /\bGregorianCalendar\s*\(/g },
  { riskClass: 'time', api: 'org.joda.time', re: /\borg\s*\.\s*joda\s*\.\s*time\b/g, onImport: true },
  { riskClass: 'time', api: 'Instant.now', re: /\bInstant\s*\.\s*now\s*\(/g },
  { riskClass: 'time', api: 'LocalDate.now', re: /\bLocalDate(?:Time)?\s*\.\s*now\s*\(/g },
  { riskClass: 'time', api: 'TimeZone', re: /\bTimeZone\s*\.\s*(?:getDefault|getTimeZone)\s*\(/g },
  { riskClass: 'time', api: 'SimpleDateFormat', re: /\bSimpleDateFormat\s*\(/g },
  { riskClass: 'time', api: 'setGregorianChange', re: /\bsetGregorianChange\s*\(/g },

  // ---- collection ----
  {
    riskClass: 'collection',
    api: (m) => m[1] + '()',
    re: /\.\s*(sort|sorted|sortBy|sortedBy|sortWith|sortedWith)\s*[({]/g,
  },
  { riskClass: 'collection', api: 'Comparator', re: /\bComparator\b(?![A-Za-z0-9_])/g },
  { riskClass: 'collection', api: 'compareBy(', re: /\bcompareBy\s*\(/g },
  { riskClass: 'collection', api: 'override hashCode', re: /\boverride\s+fun\s+hashCode\s*\(/g },
  { riskClass: 'collection', api: 'override equals', re: /\boverride\s+fun\s+equals\s*\(/g },
  { riskClass: 'collection', api: 'public int hashCode', re: /\bpublic\s+int\s+hashCode\s*\(/g },
  { riskClass: 'collection', api: 'public boolean equals', re: /\bpublic\s+boolean\s+equals\s*\(/g },
  { riskClass: 'collection', api: 'distinct()', re: /\.\s*distinct\s*\(\s*\)/g },
  { riskClass: 'collection', api: 'groupBy(', re: /\.\s*groupBy\s*[({]/g },
];

/** import/package 行：纯声明，不当用法。 */
function isDeclarationLine(mask) {
  return /^\s*(import|package)\s/.test(mask);
}

/** 收集 Float/Double 声明的名字（同文件内可见的声明才算证据）。 */
function collectFloatNames(views) {
  const names = new Map();
  for (const view of views) {
    if (isDeclarationLine(view.mask)) continue;
    const colonRe = /\b([A-Za-z_$][\w$]*)\s*:\s*(Float|Double)\b/g;
    let m;
    while ((m = colonRe.exec(view.mask)) !== null) names.set(m[1], m[2]);
    const javaRe = /\b(float|double|Float|Double)\s+([A-Za-z_$][\w$]*)\s*[=;,)]/g;
    while ((m = javaRe.exec(view.mask)) !== null) {
      names.set(m[2], m[1] === 'float' || m[1] === 'Float' ? 'Float' : 'Double');
    }
  }
  return names;
}

/**
 * 扫描单个源码文本，返回内部 finding 列表（含 start/end 与两种 excerpt）。
 * 行号 1-based；start/end 是该行内的列偏移，用于截取 excerpt 与去重取最左。
 */
export function scanText(text, file) {
  const lines = text.split(/\r?\n/);
  const views = [];
  const state = { block: 0, raw: false };
  for (const line of lines) {
    const view = stripLine(line, state);
    views.push({ line, mask: view.mask, code: view.code });
  }

  const hits = [];
  const push = (index, riskClass, api, start, end) => {
    hits.push({ line: index + 1, riskClass, api, start, end });
  };

  // 1) 单 token 规则
  for (let index = 0; index < views.length; index += 1) {
    const view = views[index];
    const decl = isDeclarationLine(view.mask);
    for (const rule of TOKEN_RULES) {
      if (decl && !rule.onImport) continue;
      const haystack = rule.view === 'code' ? view.code : view.mask;
      if (!haystack) continue;
      if (rule.scan) {
        for (const hit of rule.scan(haystack)) push(index, rule.riskClass, hit.api, hit.start, hit.end);
        continue;
      }
      rule.re.lastIndex = 0;
      let m = rule.re.exec(haystack);
      while (m !== null) {
        if (!rule.accept || rule.accept(m)) {
          const start = m.index;
          const end = start + m[0].length;
          const api = typeof rule.api === 'function' ? rule.api(m) : rule.api;
          push(index, rule.riskClass, api, start, end);
        }
        if (m[0].length === 0) rule.re.lastIndex += 1;
        m = rule.re.exec(haystack);
      }
    }
  }

  // 2) Float/Double 累加：同文件先看到声明，才认这个名字的 +=
  const floatNames = collectFloatNames(views);
  if (floatNames.size > 0) {
    const accRe = /\b([A-Za-z_$][\w$]*)\s*\+=(?!=)/g;
    for (let index = 0; index < views.length; index += 1) {
      const view = views[index];
      if (isDeclarationLine(view.mask)) continue;
      accRe.lastIndex = 0;
      let m = accRe.exec(view.mask);
      while (m !== null) {
        const type = floatNames.get(m[1]);
        if (type) push(index, 'numeric', type + ' +=', m.index, m.index + m[0].length);
        m = accRe.exec(view.mask);
      }
    }
  }

  // 3) Math.round/floor/ceil 后立刻转整型：(int) Math.x(...) 或 Math.x(...).toInt()
  {
    const castRe = /\(\s*int\s*\)\s*Math\s*\.\s*(round|floor|ceil)\s*\(/g;
    const callRe = /Math\s*\.\s*(round|floor|ceil)\s*\(/g;
    const tailRe = /\)\s*\.\s*toInt\s*\(\s*\)/;
    for (let index = 0; index < views.length; index += 1) {
      const mask = views[index].mask;
      if (!mask || isDeclarationLine(mask)) continue;
      castRe.lastIndex = 0;
      let m = castRe.exec(mask);
      while (m !== null) {
        push(index, 'numeric', '(int) Math.' + m[1], m.index, m.index + m[0].length);
        m = castRe.exec(mask);
      }
      callRe.lastIndex = 0;
      m = callRe.exec(mask);
      while (m !== null) {
        const after = mask.slice(m.index + m[0].length);
        const tail = tailRe.exec(after);
        if (tail) {
          const end = m.index + m[0].length + tail.index + tail[0].length;
          if (!/^\s*\(\s*int\s*\)/.test(mask.slice(Math.max(0, m.index - 8), m.index))) {
            push(index, 'numeric', 'Math.' + m[1] + '().toInt()', m.index, end);
          }
        }
        m = callRe.exec(mask);
      }
    }
  }

  // 4) isEmpty 与 isBlank 混用：同一接收者在本文件里两种都用了 → 锚在 isEmpty 那处
  {
    const emptyRe = /\b([A-Za-z_$][\w$]*)\s*\.\s*isEmpty\s*\(\s*\)/g;
    const blankRe = /\b([A-Za-z_$][\w$]*)\s*\.\s*isBlank\s*\(\s*\)/g;
    const emptyAt = new Map();
    const blankSeen = new Set();
    for (const view of views) {
      if (isDeclarationLine(view.mask)) continue;
      emptyRe.lastIndex = 0;
      let m = emptyRe.exec(view.mask);
      while (m !== null) {
        const list = emptyAt.get(m[1]) || [];
        list.push({ mask: view.mask, index: m.index, length: m[0].length });
        emptyAt.set(m[1], list);
        m = emptyRe.exec(view.mask);
      }
      blankRe.lastIndex = 0;
      m = blankRe.exec(view.mask);
      while (m !== null) {
        blankSeen.add(m[1]);
        m = blankRe.exec(view.mask);
      }
    }
    for (const [name, where] of emptyAt) {
      if (!blankSeen.has(name)) continue;
      for (const hit of where) {
        const index = views.findIndex((v) => v.mask === hit.mask);
        if (index < 0) continue;
        push(index, 'whitespace', 'isEmpty', hit.index, hit.index + hit.length);
      }
    }
  }

  // 5) 码点 vs 码元混用：同文件既有 codePoint* 又有 substring/indexOf/length → 锚在 codePoint* 上
  {
    const cpRe = /\b(codePointCount|codePointAt|offsetByCodePoints|codePoints)\s*\(/g;
    const codeUnitRe = /\.\s*(?:substring|indexOf|subSequence)\s*\(|\.\s*length\b/;
    const cpAt = [];
    let hasCodeUnit = false;
    for (let index = 0; index < views.length; index += 1) {
      const mask = views[index].mask;
      if (!mask || isDeclarationLine(mask)) continue;
      if (!hasCodeUnit && codeUnitRe.test(mask)) hasCodeUnit = true;
      cpRe.lastIndex = 0;
      let m = cpRe.exec(mask);
      while (m !== null) {
        cpAt.push({ index, api: m[1], start: m.index, end: m.index + m[0].length });
        m = cpRe.exec(mask);
      }
    }
    if (hasCodeUnit) {
      for (const hit of cpAt) push(hit.index, 'codepoint', hit.api, hit.start, hit.end);
    }
  }

  // 6) 集合顺序依赖：同文件既有哈希容器创建点又有遍历点 → 锚在容器创建 token 上
  {
    const hashRe = /\b(?:new\s+)?(HashMap|HashSet|hashMapOf|hashSetOf)\s*(?:<[^>]*>)?\s*[<(]/g;
    const iterRe = /\bfor\s*\(|\.\s*(?:forEach|iterator|asSequence|entries|keys|values)\b/;
    const hashAt = [];
    let hasIter = false;
    for (let index = 0; index < views.length; index += 1) {
      const mask = views[index].mask;
      if (!mask || isDeclarationLine(mask)) continue;
      if (!hasIter && iterRe.test(mask)) hasIter = true;
      hashRe.lastIndex = 0;
      let m = hashRe.exec(mask);
      while (m !== null) {
        hashAt.push({ index, api: m[1], start: m.index, end: m.index + m[0].length });
        m = hashRe.exec(mask);
      }
    }
    if (hasIter) {
      for (const hit of hashAt) push(hit.index, 'collection', hit.api, hit.start, hit.end);
    }
  }

  // 同 (line, riskClass, api) 只留最左一条
  hits.sort((a, b) => a.line - b.line || a.start - b.start || (a.api < b.api ? -1 : a.api > b.api ? 1 : 0));
  const seen = new Set();
  const findings = [];
  for (const hit of hits) {
    const key = hit.line + '|' + hit.riskClass + '|' + hit.api;
    if (seen.has(key)) continue;
    seen.add(key);
    const raw = views[hit.line - 1].line;
    findings.push({
      file,
      line: hit.line,
      riskClass: hit.riskClass,
      api: hit.api,
      excerpt: excerptOf(raw, hit.start, hit.end, false),
      excerptHi: excerptOf(raw, hit.start, hit.end, true),
      start: hit.start,
      end: hit.end,
    });
  }
  return findings;
}

/** 目录递归：按名字排序保证遍历顺序确定；跳过 SKIP_DIRS 与软链（软链可能成环或指到仓外）。 */
function walkSources(rootAbs, rel, out) {
  const entries = readdirSync(rel === '' ? rootAbs : resolve(rootAbs, rel), { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const childRel = rel === '' ? entry.name : rel + '/' + entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkSources(rootAbs, childRel, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SOURCE_EXTS.has(extname(entry.name).toLowerCase())) continue;
    out.push(childRel);
  }
  return out;
}

function toPosix(p) {
  return p.split(sep).join('/');
}

/** 根路径归一成相对 cwd 的 POSIX 路径（不吐绝对路径）。 */
function normalizeRoot(spec, cwd) {
  const rel = relative(cwd, resolve(cwd, spec));
  if (rel === '') return '.';
  return toPosix(rel);
}

/** 排序契约：(file, line, riskClass, api)。 */
export function sortFindings(findings) {
  return findings.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1)
    : a.line !== b.line ? a.line - b.line
      : a.riskClass !== b.riskClass ? (a.riskClass < b.riskClass ? -1 : 1)
        : a.api < b.api ? -1 : a.api > b.api ? 1 : 0));
}

/**
 * 扫多个根。返回 { roots, findings, files }：
 *   roots   归一后的相对 POSIX 根列表（去重、保持入参顺序）
 *   findings 已排序的内部 finding（含 excerptHi/start/end，序列化时只取 5 个字段）
 *   files   实际读到的 .kt/.java 个数
 */
export function scanRoots(rootSpecs, options) {
  const opts = options || {};
  const cwd = opts.cwd || process.cwd();
  const specs = rootSpecs.length === 0 ? ['.'] : rootSpecs;
  const roots = [];
  for (const spec of specs) {
    const normalized = normalizeRoot(spec, cwd);
    if (!roots.includes(normalized)) roots.push(normalized);
  }
  const multi = roots.length > 1;
  const findings = [];
  let files = 0;
  for (const root of roots) {
    const abs = resolve(cwd, root);
    if (!existsSync(abs)) throw new UsageError('扫描根不存在: ' + root);
    if (!statSync(abs).isDirectory()) throw new UsageError('扫描根不是目录: ' + root);
    const relPaths = walkSources(abs, '', []);
    const prefix = multi ? basename(abs) + '/' : '';
    for (const relPath of relPaths) {
      const text = readFileSync(resolve(abs, relPath), 'utf8');
      const found = scanText(text, prefix + relPath);
      for (const item of found) findings.push(item);
      files += 1;
    }
  }
  sortFindings(findings);
  return { roots, findings, files };
}

/** 只保留指定 riskClass。 */
export function filterByClass(findings, classes) {
  if (classes.length === 0) return findings;
  const keep = new Set(classes);
  return findings.filter((item) => keep.has(item.riskClass));
}

/** JSON 输出（字段固定 5 个，顺序固定）。 */
export function jsonReport(roots, findings) {
  const byClass = {};
  for (const id of RISK_CLASSES) byClass[id] = 0;
  for (const item of findings) byClass[item.riskClass] += 1;
  return {
    version: VERSION,
    roots,
    findings: findings.map((item) => ({
      file: item.file,
      line: item.line,
      riskClass: item.riskClass,
      api: item.api,
      excerpt: item.excerpt,
    })),
    summary: { byClass },
  };
}

/** 人读输出：一行一处命中，命中 token 用 « » 高亮。 */
export function humanReport(roots, findings, fileCount) {
  const byClass = {};
  for (const id of RISK_CLASSES) byClass[id] = 0;
  for (const item of findings) byClass[item.riskClass] += 1;
  const lines = [];
  lines.push('semantic-scan: 根 ' + roots.length + ' 个，扫 ' + fileCount + ' 个 .kt/.java 文件，命中 '
    + findings.length + ' 处');
  lines.push('  byClass: ' + RISK_CLASSES.map((id) => id + '=' + byClass[id]).join(' '));
  for (const item of findings) {
    lines.push('  ' + item.file + ':' + item.line + '  ' + item.riskClass.padEnd(11) + ' '
      + item.api.padEnd(24) + ' ' + item.excerptHi);
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { roots: [], classes: [], json: false, failOnRisk: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    const take = () => {
      if (inline !== undefined) return inline;
      index += 1;
      if (index >= argv.length) throw new UsageError(name + ' 需要一个值');
      return argv[index];
    };
    if (name === '--root') options.roots.push(take());
    else if (name === '--class') {
      for (const raw of take().split(',')) {
        const id = raw.trim();
        if (id === '') throw new UsageError('--class 不接受空 id');
        options.classes.push(id);
      }
    } else if (name === '--json') options.json = true;
    else if (name === '--fail-on-risk') options.failOnRisk = true;
    else if (name === '--help' || name === '-h') options.help = true;
    else throw new UsageError('未知参数: ' + arg);
  }
  for (const id of options.classes) {
    if (!RISK_CLASSES.includes(id)) {
      throw new UsageError('未知 riskClass: ' + id + '（可选: ' + RISK_CLASSES.join(', ') + '）');
    }
  }
  return options;
}

export function main(argv, cwd) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const scan = scanRoots(options.roots, { cwd: cwd || process.cwd() });
  const findings = filterByClass(scan.findings, options.classes);
  if (options.json) {
    console.log(JSON.stringify(jsonReport(scan.roots, findings), null, 2));
  } else {
    console.log(humanReport(scan.roots, findings, scan.files));
  }
  if (options.failOnRisk && findings.length > 0) return 1;
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(SELF).href) {
  // 用 exitCode 而不是 process.exit：管道上的 stdout 是异步写，强退可能截断大 JSON。
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error('semantic-scan: ' + error.message);
      console.error('用法见: node scripts/semantic-scan.mjs --help');
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 2;
  }
}
