#!/usr/bin/env node
/**
 * scripts/semantic-diff.mjs —— 语义对抗语料「双跑差分」驱动（纵深切片：只接入 whitespace 一类）。
 *
 * 做什么（一条链，四个环节都有证据）:
 *   1) 语料：import scripts/semantic-corpus.mjs 的导出（buildCorpus），不复制任何语料常量；
 *   2) 输入：把语料确定性生成为 templates/kotlin-harness/whitespace/cases.generated.json，
 *      JVM 侧 harness.kt 与 TS 侧 harness.ts 同读这一份（同一个输入，才谈得上比输出）；
 *   3) 两侧实现：kotlinc 编译 harness.kt（真 JVM Kotlin），node 跑 harness.ts；
 *   4) 比较：spawn templates/kotlin-harness/compare.mjs（沿用它的稳定性检查与逐字段判据：
 *      Int 数值、Long=BigInt、Float/Double=raw bits；本类只用到 String/Int/Boolean），
 *      拿到 diffs → 逐列判定 → 落盘 diff-table.json（机器）+ diff-table.md（人读表）。
 *
 * 判定（逐列，2026-11-28 契约）:
 *   每列先比 JVM 与 TS 得 actual（same / diff），再与该列期望
 *   expected = expectByField[列] ?? 顶层 expect 比，ok = expected === actual。
 *   顶层 expect 只代表**主列**（whitespace 的主列是 trim/blank 语义：trimmed / trimmedLength /
 *   isEmpty / isBlank），列级分叉由 expectByField 显式声明；未声明的列继承顶层 expect。
 *   条目 ok = 该条所有列都 ok；条目 expected / actual = 各列的聚合（有任一列 diff 即 diff）。
 *
 * 失败模式:
 *   --fail-on-unexpected（默认，门禁用）: 只有「实测 ≠ 该列期望」才 exit 1；
 *     期望内的差异（expected=diff 且实测 diff）算通过 —— 语料承认的语义分叉不算失败，
 *     但「该分叉的地方没分叉」同样是失败（unexpected same）。
 *   --fail-on-diff（探索用）: 任何一列实测有差异就 exit 1。
 *
 * 为什么不做「自己再写一遍比较」: 编码契约（i64/f32/f64）只在 compare.mjs 里实现一次；
 *   本脚本只从它返回的 diffs 里读 actual，并对每个字段用 JSON 原生相等做一次交叉校验
 *   （不一致即 exit 2，绝不把两套判据混着用）。
 *
 * 退出码:
 *   0 = 按所选失败模式判为通过
 *   1 = 按所选失败模式判为失败
 *   2 = 用法错误 / 该类未接入 / 工具链缺失（kotlinc、kotlin）/ 编译失败 / 比较器执行失败 /
 *       语料 expect·expectByField 非法
 *       —— 全部 fail-closed：不伪造 JVM 结果，也不把基础设施失败伪装成「有差异」。
 *
 * 确定性: 语料 → cases 字节固定；报告不含时间戳与绝对路径（--ts/--kotlin 指向仓外调试文件时除外）；
 *         同一台机器重复运行，diff-table.json / diff-table.md 逐字节相同。
 *
 * 用法:
 *   node scripts/semantic-diff.mjs [--class whitespace] [--out <dir>] [--json]
 *        [--fail-on-unexpected | --fail-on-diff] [--classes <dir>] [--ts <file>] [--kotlin <file>]
 *        [--card <id>] [--help]
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../src/cli-main.ts';
import {
  CLASS_COLUMNS,
  CLASS_IDS,
  CORPUS_VERSION,
  MAIN_COLUMNS,
  buildCorpus,
  resolveExpectation,
} from './semantic-corpus.mjs';

const SELF = fileURLToPath(import.meta.url);
const PACKAGE_ROOT = resolve(dirname(SELF), '..');

export const TOOL = 'semantic-diff';
export const VERSION = 2;

/** 已接入的类：本切片只有 whitespace。 */
export const WIRED_CLASSES = Object.freeze(['whitespace']);

export const HARNESS_DIR_REL = 'templates/kotlin-harness/whitespace';
export const JVM_HARNESS_REL = HARNESS_DIR_REL + '/harness.kt';
export const TS_HARNESS_REL = HARNESS_DIR_REL + '/harness.ts';
export const CASES_REL = HARNESS_DIR_REL + '/cases.generated.json';
export const COMPARE_REL = 'templates/kotlin-harness/compare.mjs';
export const CORPUS_REL = 'scripts/semantic-corpus.mjs';
export const CASES_SCHEMA_VERSION = 1;

/** harness.kt → HarnessKt（与 compare.mjs 的推导规则一致）。 */
export const MAIN_CLASS = 'HarnessKt';

/**
 * whitespace 类的五列：直接取语料的列登记表（CLASS_COLUMNS.whitespace），本脚本不复制列名；
 * 顺序即 JSON 键序、markdown 列序、报告字段序。语料没登记该类列就无法继续（fail-closed）。
 */
export const WHITESPACE_FIELDS = CLASS_COLUMNS.whitespace;
if (!Array.isArray(WHITESPACE_FIELDS) || WHITESPACE_FIELDS.length === 0) {
  throw new Error('语料未在 CLASS_COLUMNS 里登记 whitespace 类列，semantic-diff 无法判定');
}

/** 主列：顶层 expect 表达的那几列，expectByField 不允许覆盖（与语料 MAIN_COLUMNS 同源）。 */
export const WHITESPACE_MAIN_FIELDS = MAIN_COLUMNS.whitespace ?? Object.freeze([]);

/** 每一列只允许两种期望值。 */
export const EXPECT_VALUES = Object.freeze(['same', 'diff']);

/** 两种失败模式：默认只对「实测 ≠ 期望」失败；探索模式对任何差异失败。 */
export const FAILURE_MODES = Object.freeze(['fail-on-unexpected', 'fail-on-diff']);
export const DEFAULT_FAILURE_MODE = 'fail-on-unexpected';

/** 每列的判据与两侧差异来源：进 markdown 的「判据」表，也进每条差异的 why。 */
export const FIELD_RULES = Object.freeze({
  trimmed: {
    rule: 'UTF-16 逐码元相等（===；不做归一化）',
    note: 'JS trim 去 ES WhiteSpace（含 U+FEFF）；Kotlin trim 去 isWhitespace||isSpaceChar（不含 U+FEFF）',
  },
  trimmedLength: {
    rule: 'Int 数值相等（UTF-16 单元数）',
    note: '两侧都按 UTF-16 单元计数，不按码点',
  },
  isEmpty: {
    rule: 'Boolean 相等（原串长度 === 0）',
    note: 'Kotlin isEmpty() ↔ JS s.length===0',
  },
  isBlank: {
    rule: 'Boolean 相等（trim 后长度 === 0）',
    note: 'Kotlin isBlank() ↔ JS trim().length===0（NBSP 这类 Zs 两边都算空白）',
  },
  splitSegments: {
    rule: 'Int 数值相等（段数）',
    note: 'JS \s 含 Unicode Zs（NBSP / U+2007 / U+202F / U+3000…）；java.util.regex 默认 \s 只有 [ \t\n\x0B\f\r]，Zs 不参与切分（Kotlin Regex.split 与 JS split 一样保留末尾空段，见 ws-control-run 两侧同为 3 段）',
  },
});

export const UNWIRED_HINT = '该类尚未接入：本切片只实现 whitespace（语料 → 两侧 harness → 逐字段比较 → 差异表）。';

export const KOTLINC_HINT = [
  '未找到 kotlinc / kotlin：JVM 侧真值必须由真编译器产出，本脚本不允许伪造结果（fail-closed）。',
  '安装 Kotlin 编译器后重跑：',
  '  Arch:          sudo pacman -S kotlin',
  '  Debian/Ubuntu: sudo apt install kotlin（或 getkotlin 官方发行版）',
  '  sdkman:        sdk install kotlin',
].join('\n');

const USAGE = [
  '用法：',
  '  node scripts/semantic-diff.mjs [--class whitespace] [--out <dir>] [--json]',
  '       [--fail-on-unexpected | --fail-on-diff] [--classes <dir>] [--ts <file>] [--kotlin <file>]',
  '       [--card <id>] [--help]',
  '',
  '把语料（scripts/semantic-corpus.mjs）喂给 JVM 侧（kotlinc + harness.kt）与 TS 侧（node + harness.ts），',
  '用 templates/kotlin-harness/compare.mjs 逐字段比较，逐列判定后产出 diff-table.json（机器）与 diff-table.md（人读）。',
  '',
  '  --class <id>    只接受 whitespace（默认）；其余类报「未接入」并 exit 2',
  '  --out <dir>     落盘 diff-table.json / diff-table.md（另附两侧 golden 原始输出）',
  '  --json          机器可读报告（与 diff-table.json 同字节）；默认输出人读表格（与 diff-table.md 同字节）',
  '  --fail-on-unexpected  默认：只有「实测 ≠ 该列期望」才 exit 1；期望内的差异算通过',
  '                        例：expectByField.splitSegments=diff 时，split 真分叉 → ok；未分叉 → 失败',
  '  --fail-on-diff        探索用：任何一列实测有差异就 exit 1（不管期望怎么说）',
  '                        （与 --fail-on-unexpected 互斥，同时给报用法错误）',
  '  --classes <dir> 复用已编译 class 目录',
  '  --ts <file>     覆盖 TS 侧 harness（判据自检：喂必然不同的实现，验证必须判 diff）',
  '  --kotlin <file> 覆盖 JVM 侧 harness（同上）',
  '  --card <id>     可选，写进 markdown 表头做追溯',
  '  --help, -h      显示本帮助',
  '',
  '逐列期望：expected = 语料条目的 expectByField[列] ?? 顶层 expect（顶层只代表主列）；ok = expected === actual。',
  '退出码：0 = 按所选失败模式判为通过；1 = 判为失败；2 = 用法错误 / 类未接入 / 工具链缺失 / 编译失败 / 比较器失败 / 语料 expect 非法。',
].join('\n');

export class UsageError extends Error {}
export class InfraError extends Error {}

const VALUE_OPTS = new Set(['class', 'out', 'classes', 'ts', 'kotlin', 'card']);
const BOOL_OPTS = new Set(['json', 'help', 'fail-on-unexpected', 'fail-on-diff']);

function assign(args, key, value) {
  if (key === 'class') args.classSpec = value;
  else if (key === 'card') args.card = value;
  else args[key] = resolve(process.cwd(), value);
}

export function parseArgs(argv) {
  const args = {
    classSpec: 'whitespace',
    out: null,
    classes: null,
    ts: null,
    kotlin: null,
    card: '',
    json: false,
    help: false,
    failureMode: DEFAULT_FAILURE_MODE,
  };
  let unexpectedSeen = false;
  let diffSeen = false;
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === '-h') {
      args.help = true;
      continue;
    }
    if (!token.startsWith('--')) throw new UsageError('无法识别的参数：' + token);
    const eq = token.indexOf('=');
    let key;
    let value = null;
    if (eq > 2) {
      key = token.slice(2, eq);
      value = token.slice(eq + 1);
      if (value === '') throw new UsageError('参数 --' + key + ' 不能为空');
    } else {
      key = token.slice(2);
    }
    if (BOOL_OPTS.has(key)) {
      if (value !== null) throw new UsageError('布尔参数 --' + key + ' 不接受值');
      if (key === 'json') args.json = true;
      else if (key === 'fail-on-unexpected') unexpectedSeen = true;
      else if (key === 'fail-on-diff') diffSeen = true;
      else args.help = true;
      continue;
    }
    if (!VALUE_OPTS.has(key)) throw new UsageError('未知参数：--' + key);
    if (value === null) {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw new UsageError('参数 --' + key + ' 缺少值');
      value = next;
      index += 1;
    }
    assign(args, key, value);
  }
  if (unexpectedSeen && diffSeen) {
    throw new UsageError('--fail-on-unexpected 与 --fail-on-diff 互斥，只能选一个（默认 --fail-on-unexpected）');
  }
  if (diffSeen) args.failureMode = 'fail-on-diff';
  return args;
}

/** --class 只放行已接入的类；未知类与未接入类都是用法错误（exit 2），文案不同。 */
export function resolveClasses(spec) {
  const wanted = String(spec)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (wanted.length === 0) throw new UsageError('--class 不能为空（可用：' + CLASS_IDS.join(', ') + '）');
  for (const id of wanted) {
    if (!CLASS_IDS.includes(id)) throw new UsageError('未知类 id：' + id + '（可用：' + CLASS_IDS.join(', ') + '）');
    if (!WIRED_CLASSES.includes(id)) throw new UsageError('类未接入：' + id + '。' + UNWIRED_HINT);
  }
  const unique = [...new Set(wanted)];
  if (unique.length !== 1) {
    throw new UsageError('本切片一次只接一类（收到：' + unique.join(', ') + '）；' + UNWIRED_HINT);
  }
  return unique[0];
}

/** 解码 \uXXXX（语料的 stringEscaped 只产出这一种转义）。 */
export function decodeEscaped(text) {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '\\') {
      const marker = text[index + 1];
      if (marker === 'u') {
        if (index + 6 > text.length) throw new UsageError('\\u 转义不完整：' + text);
        const hex = text.slice(index + 2, index + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new UsageError('\\u 后的十六进制不合法：' + text);
        out += String.fromCharCode(parseInt(hex, 16));
        index += 6;
        continue;
      }
      if (marker === 'n') { out += '\n'; index += 2; continue; }
      if (marker === 't') { out += '\t'; index += 2; continue; }
      if (marker === 'r') { out += '\r'; index += 2; continue; }
      throw new UsageError('不支持的转义（语料契约只允许 \\uXXXX）：' + text);
    }
    out += ch;
    index += 1;
  }
  return out;
}

/** 编码成纯 ASCII 的 \uXXXX 形式（小写四位）；" 与 \ 也转义，保证行式 JSON 里没有裸引号。 */
export function encodeEscaped(text) {
  let out = '';
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0x22 || code === 0x5c || code < 0x20 || code > 0x7e) {
      out += '\\u' + code.toString(16).padStart(4, '0');
    } else {
      out += text[index];
    }
  }
  return out;
}

/** 显示用：字符串加引号且转义成 ASCII，数字/布尔原样。 */
export function displayValue(value) {
  if (typeof value === 'string') return '"' + encodeEscaped(value) + '"';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  return '<missing>';
}

export function codepointsOf(text) {
  const parts = [];
  for (const ch of text) parts.push('U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0'));
  return parts;
}

function assertEscapedSafe(escaped, id) {
  if (!/^[\x20-\x7e]*$/.test(escaped)) throw new UsageError('条目 ' + id + ' 的转义形式含非 ASCII 字符，无法写进行式 JSON');
  if (escaped.includes('"')) throw new UsageError('条目 ' + id + ' 的转义形式含裸引号，无法写进行式 JSON');
  const stripped = escaped.replace(/\\u[0-9a-f]{4}/g, '');
  if (stripped.includes('\\')) throw new UsageError('条目 ' + id + ' 的转义形式含非 \\uXXXX 反斜杠，无法写进行式 JSON');
}

/** 语料类 → cases 文档（schema 1）。值类型只接 stringEscaped：其它类型没有对应口径，fail-closed。 */
export function buildCases(classDoc) {
  const entries = classDoc.inputs.map((item) => {
    if (item.valueKind !== 'stringEscaped') {
      throw new UsageError('valueKind 未接入：' + item.valueKind + '（条目 ' + item.id + '）。whitespace 类当前只接 stringEscaped。');
    }
    const decoded = decodeEscaped(item.value);
    const inputEscaped = encodeEscaped(decoded);
    assertEscapedSafe(inputEscaped, item.id);
    if (decodeEscaped(inputEscaped) !== decoded) throw new UsageError('条目 ' + item.id + ' 转义不可逆');
    return { id: item.id, valueKind: item.valueKind, inputEscaped };
  });
  return {
    schemaVersion: CASES_SCHEMA_VERSION,
    class: classDoc.id,
    corpus: CORPUS_REL,
    corpusVersion: CORPUS_VERSION,
    entries,
  };
}

/**
 * 确定性序列化：抬头两格缩进，条目一行一条（两侧 harness 的行式读取契约）。
 *
 * inputEscaped 按 JSON 自身的 \uXXXX 转义直接写进字符串（不是再套一层 JSON.stringify）：
 * 这样同一份字节对两种读者都成立 ——
 *   1) 真正的 JSON 解析器（测试、下游工具）拿到的是**真实输入串**；
 *   2) 行式读取器（harness.kt / harness.ts，无 JSON 库）拿到的是**转义文本**，自己做一次 \uXXXX 解码。
 * 反例（曾经的写法）：JSON.stringify(entry.inputEscaped) 会把反斜杠翻倍，harness 解出的是字面量 \u2007，
 * 于是两侧都在比「同一个错误输入」，差异表看起来还很一致 —— 比的是假数据。
 */
export function serializeCases(doc) {
  const lines = [];
  lines.push('{');
  lines.push('  "schemaVersion": ' + doc.schemaVersion + ',');
  lines.push('  "class": ' + JSON.stringify(doc.class) + ',');
  lines.push('  "corpus": ' + JSON.stringify(doc.corpus) + ',');
  lines.push('  "corpusVersion": ' + doc.corpusVersion + ',');
  lines.push('  "entries": [');
  doc.entries.forEach((entry, index) => {
    const suffix = index === doc.entries.length - 1 ? '' : ',';
    lines.push(
      '    {"id":' + JSON.stringify(entry.id) +
        ',"valueKind":' + JSON.stringify(entry.valueKind) +
        ',"inputEscaped":"' + entry.inputEscaped + '"}' + suffix,
    );
  });
  lines.push('  ]');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

/** 自检：生成的 cases 既是合法 JSON（解析后就是真实输入），又能被行式读取器逐条取到。 */
export function verifyCasesText(text, cases) {
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError('cases.generated.json 不是合法 JSON：' + error.message);
  }
  if (parsed.schemaVersion !== CASES_SCHEMA_VERSION) throw new UsageError('cases schemaVersion 不符');
  if (parsed.class !== cases.class) throw new UsageError('cases class 不符');
  if (!Array.isArray(parsed.entries) || parsed.entries.length !== cases.entries.length) {
    throw new UsageError('cases 条目数与语料不符');
  }
  const entryLines = text.split('\n').filter((line) => line.includes('"id":"')).length;
  if (entryLines !== cases.entries.length) throw new UsageError('cases 条目行数与语料不符（行式读取契约）');
  cases.entries.forEach((entry, index) => {
    const row = parsed.entries[index];
    if (row.id !== entry.id) throw new UsageError('cases 第 ' + String(index) + ' 条 id 与语料不符：' + String(row.id));
    if (row.inputEscaped !== decodeEscaped(entry.inputEscaped)) {
      throw new UsageError('cases 第 ' + String(index) + ' 条输入与语料解码结果不符：' + entry.id);
    }
    if (!text.includes('"inputEscaped":"' + entry.inputEscaped + '"')) {
      throw new UsageError('cases 第 ' + String(index) + ' 条的转义文本没有原样写进行式 JSON：' + entry.id);
    }
  });
  return parsed;
}

/** 语料的期望字段：顶层 expect 必须是 same/diff；expectByField 的键必须属于本类列、值必须 same/diff。 */
export function validateExpects(classDoc) {
  for (const item of classDoc.inputs) {
    if (!EXPECT_VALUES.includes(item.expect)) {
      throw new UsageError('条目 ' + item.id + ' 的 expect 只能是 same / diff（收到：' + String(item.expect) + '）');
    }
    const byField = item.expectByField;
    if (byField === undefined || byField === null) continue;
    if (typeof byField !== 'object' || Array.isArray(byField)) {
      throw new UsageError('条目 ' + item.id + ' 的 expectByField 必须是对象');
    }
    for (const [key, value] of Object.entries(byField)) {
      if (!WHITESPACE_FIELDS.includes(key)) {
        throw new UsageError('条目 ' + item.id + ' 的 expectByField 含本类未定义的列：' + key + '（可用：' + WHITESPACE_FIELDS.join(', ') + '）');
      }
      if (!EXPECT_VALUES.includes(value)) {
        throw new UsageError('条目 ' + item.id + ' 的 expectByField.' + key + ' 只能是 same / diff（收到：' + String(value) + '）');
      }
      if (WHITESPACE_MAIN_FIELDS.includes(key)) {
        throw new UsageError('条目 ' + item.id + ' 的 expectByField 覆盖了主列 ' + key + '：主列由顶层 expect 表达（与语料 MAIN_COLUMNS 同规则）');
      }
    }
  }
}

/** 某列的期望：直接复用语料的 resolveExpectation（expectByField[列] ?? 顶层 expect），不另写一套。 */
export function expectedFor(corpusItem, field) {
  return resolveExpectation(corpusItem, field);
}

/** 失败模式 → 退出码：默认只看「实测 ≠ 期望」，探索模式看任何实测差异。 */
export function computeExitCode(summary, mode) {
  if (mode === 'fail-on-diff') return summary.diffColumns > 0 ? 1 : 0;
  if (mode === DEFAULT_FAILURE_MODE) return summary.unexpectedColumns > 0 ? 1 : 0;
  throw new UsageError('未知失败模式：' + String(mode) + '（可用：' + FAILURE_MODES.join(' / ') + '）');
}

/** 工具链探测：只要拿不到版本号就当缺失（fail-closed）。 */
export function probeToolchain() {
  const versionOf = (command) => {
    const result = spawnSync(command, ['-version'], { encoding: 'utf8', timeout: 120000 });
    if (result.error !== undefined && result.error !== null) return null;
    const text = String(result.stdout ?? '') + '\n' + String(result.stderr ?? '');
    const match = /([0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text);
    if (match !== null) return match[1];
    return result.status === 0 ? 'unknown' : null;
  };
  const kotlinc = versionOf('kotlinc');
  const kotlin = versionOf('kotlin');
  return { ok: kotlinc !== null && kotlin !== null, kotlinc, kotlin };
}

function tailOf(text, count = 15) {
  return String(text ?? '').trim().split('\n').slice(-count).join('\n');
}

/** 编译 harness.kt；源码比 class 新时重编（--classes 复用也不会拿到旧 class）。 */
export function ensureCompiled(kotlinPath, classesDir) {
  if (!existsSync(kotlinPath)) throw new InfraError('找不到 JVM harness：' + kotlinPath);
  mkdirSync(classesDir, { recursive: true });
  const classFile = join(classesDir, MAIN_CLASS + '.class');
  if (existsSync(classFile) && statSync(classFile).mtimeMs >= statSync(kotlinPath).mtimeMs) {
    return { compiled: false };
  }
  const result = spawnSync('kotlinc', [kotlinPath, '-d', classesDir], { encoding: 'utf8', timeout: 600000 });
  if (result.status !== 0) {
    throw new InfraError('HARNESS_COMPILE_FAILED（kotlinc exit ' + String(result.status) + '）：\n' + tailOf(result.stderr ?? result.stdout));
  }
  return { compiled: true };
}

/** 调 compare.mjs（不 import：它是脚本，import 会执行 main；它的职责正是「跑两次 + 逐字段比较」）。 */
export function runCompare(options) {
  const comparePath = join(PACKAGE_ROOT, COMPARE_REL);
  const argv = [
    comparePath,
    '--ts', options.tsPath,
    '--kotlin', options.kotlinPath,
    '--classes', options.classesDir,
    '--out', options.outDir,
    '--json',
  ];
  const result = spawnSync(process.execPath, argv, { cwd: options.cwd, encoding: 'utf8', timeout: 600000 });
  return { code: result.status, signal: result.signal, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
}

/** compare.mjs 的失败里只有「真实 diff（exit 1 + JSON）」算结论，其余一律基础设施失败（exit 2）。 */
export function parseCompareReport(run) {
  if (run.code === 2) throw new InfraError('比较器用法错误（compare.mjs exit 2）：\n' + tailOf(run.stderr));
  if (run.code !== 0 && run.code !== 1) {
    throw new InfraError('比较器执行失败（compare.mjs exit ' + String(run.code) + '）：\n' + tailOf(run.stderr !== '' ? run.stderr : run.stdout));
  }
  let parsed = null;
  try {
    parsed = JSON.parse(run.stdout);
  } catch (error) {
    throw new InfraError('比较器没有输出可解析的 JSON（exit ' + String(run.code) + '）：\n' + tailOf(run.stderr !== '' ? run.stderr : run.stdout));
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.diffs)) {
    throw new InfraError('比较器报告结构不符：缺少 diffs 数组');
  }
  return parsed;
}

/** diffs 的 path 形如 entries.<条目 id>.<列>：按条目归组，遇到非预期路径立即报错（不猜）。 */
export function mapDiffsByEntry(diffs) {
  const map = new Map();
  for (const diff of diffs) {
    const parts = String(diff.path ?? '').split('.');
    if (parts.length !== 3 || parts[0] !== 'entries') {
      throw new InfraError('比较器返回了非预期路径：' + String(diff.path) + '（期望 entries.<条目 id>.<列>）');
    }
    const id = parts[1];
    const field = parts[2];
    if (!WHITESPACE_FIELDS.includes(field)) throw new InfraError('比较器报出本类未定义的列：' + String(diff.path));
    const list = map.get(id) ?? [];
    list.push({ field, kind: diff.kind, jvm: diff.kotlin, ts: diff.ts });
    map.set(id, list);
  }
  return map;
}

function relOf(path) {
  const rel = relative(PACKAGE_ROOT, path);
  if (rel === '' || rel.startsWith('..')) return path.split('\\').join('/');
  return rel.split('\\').join('/');
}

/** 逐列判定 + 与语料期望比对，汇总 entry 级结论。 */
export function buildReport(input) {
  const { classId, classDoc, cases, compareReport, jvmRaw, tsRaw, toolchain, args = {} } = input;
  const failureMode = args.failureMode ?? DEFAULT_FAILURE_MODE;
  const jvmEntries = (jvmRaw !== null && typeof jvmRaw === 'object' && jvmRaw.entries) || {};
  const tsEntries = (tsRaw !== null && typeof tsRaw === 'object' && tsRaw.entries) || {};
  const diffMap = mapDiffsByEntry(compareReport.diffs);

  const entries = cases.entries.map((caseEntry, index) => {
    const corpusItem = classDoc.inputs[index];
    if (corpusItem === undefined || corpusItem.id !== caseEntry.id) {
      throw new InfraError('语料与 cases 顺序不一致：' + caseEntry.id);
    }
    const jvm = jvmEntries[caseEntry.id];
    const ts = tsEntries[caseEntry.id];
    if (jvm === undefined || jvm === null || ts === undefined || ts === null) {
      throw new InfraError('harness 输出缺少条目：' + caseEntry.id);
    }
    const reported = diffMap.get(caseEntry.id) ?? [];
    const columns = WHITESPACE_FIELDS.map((field) => {
      const rule = FIELD_RULES[field];
      const jvmValue = jvm[field];
      const tsValue = ts[field];
      if (jvmValue === undefined || tsValue === undefined) {
        throw new InfraError('harness 输出缺少列：' + caseEntry.id + '.' + field);
      }
      const equal = jvmValue === tsValue;
      const reportedDiff = reported.some((diff) => diff.field === field);
      if (equal === reportedDiff) {
        throw new InfraError(
          '判据交叉校验失败：' + caseEntry.id + '.' + field + '（compare.mjs 报 ' + (reportedDiff ? 'diff' : 'same') +
            '，本地复核判 ' + (equal ? 'same' : 'diff') + '）',
        );
      }
      const actual = equal ? 'same' : 'diff';
      const expected = expectedFor(corpusItem, field);
      return {
        field,
        rule: rule.rule,
        note: rule.note,
        expected,
        actual,
        equal,
        ok: expected === actual,
        jvm: displayValue(jvmValue),
        ts: displayValue(tsValue),
      };
    });
    const diffFields = columns.filter((column) => column.actual === 'diff').map((column) => column.field);
    const expectedFields = columns.filter((column) => column.expected === 'diff').map((column) => column.field);
    const unexpectedFields = columns.filter((column) => !column.ok).map((column) => column.field);
    const actual = diffFields.length === 0 ? 'same' : 'diff';
    const expected = expectedFields.length === 0 ? 'same' : 'diff';
    return {
      id: caseEntry.id,
      inputEscaped: caseEntry.inputEscaped,
      inputCodepoints: codepointsOf(decodeEscaped(caseEntry.inputEscaped)),
      expect: corpusItem.expect,
      expectByField: corpusItem.expectByField === undefined || corpusItem.expectByField === null ? {} : corpusItem.expectByField,
      expected,
      actual,
      ok: unexpectedFields.length === 0,
      expectMatch: expected === actual,
      jvm,
      ts,
      columns,
      diffFields,
      expectedFields,
      unexpectedFields,
      why: corpusItem.why,
    };
  });

  const allColumns = entries.flatMap((entry) => entry.columns);
  const summary = {
    inputs: entries.length,
    okEntries: entries.filter((entry) => entry.ok).length,
    failedEntries: entries.filter((entry) => !entry.ok).length,
    columns: allColumns.length,
    okColumns: allColumns.filter((column) => column.ok).length,
    unexpectedColumns: allColumns.filter((column) => !column.ok).length,
    diffColumns: allColumns.filter((column) => column.actual === 'diff').length,
    expectedDiffColumns: allColumns.filter((column) => column.expected === 'diff').length,
    comparedNodes: typeof compareReport.comparedNodes === 'number' ? compareReport.comparedNodes : 0,
  };
  summary.failureMode = failureMode;
  summary.exitCode = computeExitCode(summary, failureMode);

  return {
    tool: TOOL,
    version: VERSION,
    card: args.card ?? '',
    class: classId,
    corpus: { source: CORPUS_REL, version: CORPUS_VERSION, inputs: entries.length },
    cases: { generated: CASES_REL, entries: entries.length },
    failureMode,
    sides: {
      jvm: {
        harness: relOf(args.kotlin ?? join(PACKAGE_ROOT, JVM_HARNESS_REL)),
        mainClass: MAIN_CLASS,
        kotlinc: toolchain.kotlinc,
        kotlin: toolchain.kotlin,
        runs: compareReport.kotlin === undefined ? 0 : compareReport.kotlin.runs,
        bytes: compareReport.kotlin === undefined ? 0 : compareReport.kotlin.bytes,
        sha256: compareReport.kotlin === undefined ? '' : compareReport.kotlin.sha256,
      },
      ts: {
        harness: relOf(args.ts ?? join(PACKAGE_ROOT, TS_HARNESS_REL)),
        node: process.version,
        runs: compareReport.ts === undefined ? 0 : compareReport.ts.runs,
        bytes: compareReport.ts === undefined ? 0 : compareReport.ts.bytes,
        sha256: compareReport.ts === undefined ? '' : compareReport.ts.sha256,
      },
    },
    compare: {
      tool: COMPARE_REL,
      comparedNodes: summary.comparedNodes,
      diffs: compareReport.diffs.length,
      ok: compareReport.ok === true,
    },
    summary,
    entries,
  };
}

export function serializeReport(report) {
  return JSON.stringify(report, null, 2) + '\n';
}

/** markdown 表格里的行内代码分隔符（避免在本文件里直接出现反引号）。 */
const TICK = String.fromCharCode(96);

function mdCell(text) {
  return String(text).split('|').join('\\|').split('\n').join(' ');
}

function shortSha(sha) {
  const text = String(sha ?? '');
  if (text === '') return '<unknown>';
  return text.slice(0, 12);
}

function renderFields(object) {
  return WHITESPACE_FIELDS.map((field) => field + '=' + displayValue(object[field])).join('; ');
}

function compactList(fields) {
  return fields.length === 0 ? '<空>' : fields.join(', ');
}

/** 「这条为什么算/不算不符」：逐列实测 vs 该列期望，不拿语料 why 当结论。 */
export function explainEntry(entry) {
  const head = '条目期望=' + entry.expected + ' / 实测=' + entry.actual + ' → ' + (entry.ok ? 'ok' : '不符');
  if (entry.unexpectedFields.length === 0) {
    const diffs = entry.diffFields.length === 0 ? '无实测差异' : '实测差异列 ' + entry.diffFields.join('、') + ' 全部在期望内';
    return '不算不符：' + diffs + '（' + String(entry.columns.length) + ' 列逐列 ok）；' + head;
  }
  const details = entry.unexpectedFields.map((field) => {
    const column = entry.columns.find((item) => item.field === field);
    return field + '（期望 ' + column.expected + ' / 实测 ' + column.actual + '；JVM ' + column.jvm + ' / TS ' + column.ts + '）';
  });
  return '算不符：' + details.join('；') + '；其余 ' + String(entry.columns.length - entry.unexpectedFields.length) + ' 列 ok。' + head;
}

/** 人读表 = diff-table.md 的同一份字节（默认 stdout 与落盘文件一致，便于 diff）。 */
export function renderMarkdown(report) {
  const lines = [];
  const push = (line = '') => lines.push(line);
  push('# semantic-diff —— ' + report.class + ' 类双跑差分表（逐列期望）');
  push('');
  if (report.card !== '') push('- 卡片：' + report.card);
  push('- 判据：每列先比 JVM/TS 得 actual，再与该列 expected（= expectByField[列] ?? 顶层 expect）比，ok = expected === actual');
  push('- 失败模式：' + report.failureMode + (report.failureMode === DEFAULT_FAILURE_MODE ? '（默认：只对「实测 ≠ 期望」失败）' : '（探索：任何实测差异即失败）'));
  push('- 语料真源：' + report.corpus.source + '（v' + String(report.corpus.version) + '，' + String(report.corpus.inputs) + ' 条；expect / expectByField / why 全套来自该文件，本脚本不复制语料常量）');
  push('- 生成输入：' + report.cases.generated + '（由语料确定性生成；两侧 harness 同读这一份，才有可比性）');
  push('- JVM 侧：' + report.sides.jvm.harness + '（kotlinc ' + String(report.sides.jvm.kotlinc) + ' / kotlin ' + String(report.sides.jvm.kotlin) + ' → 主类 ' + report.sides.jvm.mainClass + '；2 次运行逐字节相同，' + String(report.sides.jvm.bytes) + ' B，sha256 ' + shortSha(report.sides.jvm.sha256) + '…）');
  push('- TS 侧：' + report.sides.ts.harness + '（' + report.sides.ts.node + '；2 次运行逐字节相同，' + String(report.sides.ts.bytes) + ' B，sha256 ' + shortSha(report.sides.ts.sha256) + '…）');
  push('- 比较器：' + report.compare.tool + '（逐字段；本类只用 String/Int/Boolean，Long=BigInt 与 Float/Double=raw bits 的编码未被触发）');
  push('');
  push('## 汇总');
  push('');
  push('| 项 | 数 |');
  push('| --- | --- |');
  push('| 语料条目 | ' + String(report.summary.inputs) + ' |');
  push('| 条目 ok / 不符 | ' + String(report.summary.okEntries) + ' / ' + String(report.summary.failedEntries) + ' |');
  push('| 列数（条目 × 5） | ' + String(report.summary.columns) + ' |');
  push('| 列级 ok / 不符（实测 ≠ 期望） | ' + String(report.summary.okColumns) + ' / ' + String(report.summary.unexpectedColumns) + ' |');
  push('| 实测有差异的列 | ' + String(report.summary.diffColumns) + ' |');
  push('| 期望为 diff 的列 | ' + String(report.summary.expectedDiffColumns) + ' |');
  push('| 比较节点数（compare.mjs comparedNodes） | ' + String(report.summary.comparedNodes) + ' |');
  push('| 失败模式 | ' + report.summary.failureMode + ' |');
  push('| 退出码 | ' + String(report.summary.exitCode) + '（' + (report.summary.exitCode === 0 ? 'PASS' : 'FAIL') + '） |');
  push('');
  push('## 不符明细（实测 ≠ 期望：哪条、哪列、期望什么、实测什么）');
  push('');
  push('| 条目 id | 列 | 期望 | 实测 | JVM 值 | TS 值 | 说明 |');
  push('| --- | --- | --- | --- | --- | --- | --- |');
  const unexpectedRows = [];
  for (const entry of report.entries) {
    for (const column of entry.columns) {
      if (column.ok) continue;
      unexpectedRows.push('| ' + [
        entry.id,
        column.field,
        column.expected,
        column.actual,
        mdCell(column.jvm),
        mdCell(column.ts),
        mdCell(column.note),
      ].join(' | ') + ' |');
    }
  }
  if (unexpectedRows.length === 0) push('| — | — | — | — | — | — | 全部列实测 = 期望 |');
  for (const row of unexpectedRows) push(row);
  push('');
  push('## 逐条对照');
  push('');
  push('| 条目 id | 输入（转义形式） | JVM 结果 | TS 结果 | 期望为 diff 的列 | 实测有差异的列 | 结论 | why（这条为什么算/不算不符） |');
  push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const entry of report.entries) {
    push('| ' + [
      entry.id,
      TICK + mdCell(entry.inputEscaped) + TICK,
      mdCell(renderFields(entry.jvm)),
      mdCell(renderFields(entry.ts)),
      mdCell(compactList(entry.expectedFields)),
      mdCell(compactList(entry.diffFields)),
      entry.ok ? 'ok' : '**不符**',
      mdCell(explainEntry(entry)),
    ].join(' | ') + ' |');
  }
  push('');
  push('## 逐列判定（每列 expected / actual / ok）');
  push('');
  push('| 条目 id | 列 | 期望 | 实测 | JVM | TS | ok |');
  push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const entry of report.entries) {
    for (const column of entry.columns) {
      push('| ' + [
        entry.id,
        column.field,
        column.expected,
        column.actual,
        mdCell(column.jvm),
        mdCell(column.ts),
        column.ok ? 'ok' : '**不符**',
      ].join(' | ') + ' |');
    }
  }
  push('');
  push('## 每列判据（比较器比什么）');
  push('');
  push('| 列 | 判据 | 两侧差异来源（陷阱） |');
  push('| --- | --- | --- |');
  for (const field of WHITESPACE_FIELDS) {
    const rule = FIELD_RULES[field];
    push('| ' + field + ' | ' + mdCell(rule.rule) + ' | ' + mdCell(rule.note) + ' |');
  }
  push('');
  push('## 语料 expect / expectByField vs 实测');
  push('');
  push('| 条目 id | 顶层 expect（主列） | expectByField | 条目期望 | 条目实测 | 条目 ok |');
  push('| --- | --- | --- | --- | --- | --- |');
  for (const entry of report.entries) {
    const byField = Object.keys(entry.expectByField).length === 0 ? '—' : JSON.stringify(entry.expectByField);
    push('| ' + [
      entry.id,
      entry.expect,
      mdCell(byField),
      entry.expected,
      entry.actual,
      entry.ok ? 'ok' : '不符',
    ].join(' | ') + ' |');
  }
  push('');
  push('## 语料原判（' + report.corpus.source + ' 的 why，原样引用，未改动）');
  push('');
  for (const entry of report.entries) {
    push('### ' + entry.id + '（expect=' + entry.expect + '，实测=' + entry.actual + '，' + (entry.ok ? 'ok' : '不符') + '）');
    push('');
    push('> ' + entry.why.split('\n').join(' '));
    push('');
  }
  push('## 结论');
  push('');
  push('- 条目 ok ' + String(report.summary.okEntries) + ' / 不符 ' + String(report.summary.failedEntries) + '（共 ' + String(report.summary.inputs) + ' 条）；列级 ok ' + String(report.summary.okColumns) + ' / 不符 ' + String(report.summary.unexpectedColumns) + '（共 ' + String(report.summary.columns) + ' 列）。');
  push('- 实测有差异的列 ' + String(report.summary.diffColumns) + '，其中期望为 diff 的列 ' + String(report.summary.expectedDiffColumns) + '。');
  const mismatched = report.entries.filter((entry) => !entry.ok);
  if (mismatched.length === 0) {
    push('- 无不符条目：所有列的实测都与该列期望一致（' + report.failureMode + ' 判为通过）。');
  } else {
    const brief = mismatched.map((entry) => entry.id + '（' + entry.unexpectedFields.map((field) => {
      const column = entry.columns.find((item) => item.field === field);
      return field + ': 期望 ' + column.expected + ' / 实测 ' + column.actual;
    }).join('、') + '）');
    push('- 不符清单：' + brief.join('；') + '。');
    const unexpectedFieldCount = new Map();
    for (const entry of mismatched) {
      for (const field of entry.unexpectedFields) {
        unexpectedFieldCount.set(field, (unexpectedFieldCount.get(field) ?? 0) + 1);
      }
    }
    const fields = [...unexpectedFieldCount.keys()];
    if (fields.length === 1) {
      push('- 共同点（本表实测归纳）：' + String(unexpectedFieldCount.get(fields[0])) + ' 条不符都只落在 ' + fields[0] + ' 一列 —— 该列的真实语义分叉需要语料用 expectByField 声明，否则按顶层 expect 继承就会被判不符。');
    }
    push('- 处置：语料是另一张卡的真源，本卡只如实报差异，不改语料；口径以本表「每列判据」为准。');
  }
  push('- 失败模式 ' + report.summary.failureMode + '（' + (report.summary.failureMode === DEFAULT_FAILURE_MODE ? '门禁用：期望内差异算通过' : '探索用：任何差异即失败') + '），退出码 ' + String(report.summary.exitCode) + '。');
  push('- 证据文件（--out 目录）：diff-table.json（机器）/ diff-table.md（本表）/ golden.kotlin.json 与 golden.ts.json（两侧 harness 原始输出）。');
  push('- 复现：node scripts/semantic-diff.mjs --out <dir> [--json] [--fail-on-diff]；同机两次运行，本表与 json 逐字节相同。');
  push('');
  return lines.join('\n');
}

export function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(TOOL + ': ' + error.message + '\n' + USAGE + '\n');
      return 2;
    }
    throw error;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  let classId;
  try {
    classId = resolveClasses(args.classSpec);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(TOOL + ': ' + error.message + '\n');
      return 2;
    }
    throw error;
  }

  const corpus = buildCorpus({ classes: classId });
  const classDoc = corpus.classes[0];
  if (classDoc === undefined) {
    process.stderr.write(TOOL + ': 语料里没有类 ' + classId + '\n');
    return 2;
  }

  let cases;
  try {
    validateExpects(classDoc);
    cases = buildCases(classDoc);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(TOOL + ': ' + error.message + '\n');
      return 2;
    }
    throw error;
  }
  const casesPath = join(PACKAGE_ROOT, CASES_REL);
  const casesText = serializeCases(cases);
  try {
    verifyCasesText(casesText, cases);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(TOOL + ': ' + error.message + '\n');
      return 2;
    }
    throw error;
  }
  writeFileSync(casesPath, casesText, 'utf8');

  const toolchain = probeToolchain();
  if (!toolchain.ok) {
    process.stderr.write(TOOL + ': ' + KOTLINC_HINT + '\n');
    return 2;
  }

  const jvmHarness = args.kotlin ?? join(PACKAGE_ROOT, JVM_HARNESS_REL);
  const tsHarness = args.ts ?? join(PACKAGE_ROOT, TS_HARNESS_REL);
  const workRoot = mkdtempSync(join(tmpdir(), 'semantic-diff-'));
  let report = null;
  let jvmGolden = '';
  let tsGolden = '';
  try {
    const classesDir = args.classes ?? join(workRoot, 'classes');
    const goldenDir = join(workRoot, 'golden');
    ensureCompiled(jvmHarness, classesDir);
    const run = runCompare({
      tsPath: tsHarness,
      kotlinPath: jvmHarness,
      classesDir,
      outDir: goldenDir,
      cwd: join(PACKAGE_ROOT, HARNESS_DIR_REL),
    });
    const compareReport = parseCompareReport(run);
    if (!existsSync(join(goldenDir, 'golden.kotlin.json')) || !existsSync(join(goldenDir, 'golden.ts.json'))) {
      throw new InfraError('比较器没有落盘两侧 golden（--out ' + goldenDir + '）');
    }
    jvmGolden = readFileSync(join(goldenDir, 'golden.kotlin.json'), 'utf8');
    tsGolden = readFileSync(join(goldenDir, 'golden.ts.json'), 'utf8');
    let jvmRaw = null;
    let tsRaw = null;
    try {
      jvmRaw = JSON.parse(jvmGolden);
      tsRaw = JSON.parse(tsGolden);
    } catch (error) {
      throw new InfraError('两侧 golden 不是合法 JSON：' + error.message);
    }
    report = buildReport({ classId, classDoc, cases, compareReport, jvmRaw, tsRaw, toolchain, args });
  } catch (error) {
    if (error instanceof UsageError || error instanceof InfraError) {
      process.stderr.write(TOOL + ': ' + error.message + '\n');
      return 2;
    }
    throw error;
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }

  const markdown = renderMarkdown(report);
  const jsonText = serializeReport(report);
  if (args.out !== null) {
    mkdirSync(args.out, { recursive: true });
    writeFileSync(join(args.out, 'diff-table.json'), jsonText, 'utf8');
    writeFileSync(join(args.out, 'diff-table.md'), markdown, 'utf8');
    writeFileSync(join(args.out, 'golden.kotlin.json'), jvmGolden, 'utf8');
    writeFileSync(join(args.out, 'golden.ts.json'), tsGolden, 'utf8');
  }
  process.stdout.write(args.json ? jsonText : markdown);
  return report.summary.exitCode;
}

const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
