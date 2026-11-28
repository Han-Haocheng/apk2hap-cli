#!/usr/bin/env node
/**
 * semantic-corpus.mjs —— 确定性对抗语料表：给「JVM 侧实现 vs JS/ArkTS 侧转写」的双跑差分
 * （后续 compare.mjs）提供固定输入 + 预期判据。
 *
 * 做什么:
 *   输出一张 6 类的语料表（version 1）：每类给若干 input，每条 input 说明「这一条在 JS 侧
 *   与 JVM 侧分别会得到什么」，并用 expect 标明两侧输出应当不同（diff）还是逐字节相同（same）。
 *   它不是断言器，只是数据的唯一真源：驱动侧按 valueKind 把 value 装进两侧 harness，
 *   再拿实际差分结果与本表比对（表里 expect=diff 却一致 → 驱动侧红；expect=same 却不一致 → 也红）。
 *
 * 为什么要有它:
 *   「转写正确」目前靠零散经验（Float 槽位、正则 \s、trim、排序稳定性……）。这些坑分两类：
 *   一类是真的 JVM 与 JS 语义不同，转写必须补偿；一类是看起来危险但其实两侧一致，补偿就是噪声。
 *   两类混在一起时，任何「加一层兼容」都无法验证。语料表把两类都写死，并给出每条的实证依据。
 *
 * 类的 id 与扫描器（scripts/semantic-scan.mjs）一致（顺序固定）:
 *   whitespace / codepoint / case / numeric / time / collection
 *
 * 每类口径（compare.mjs 按这个口径产出可比较的列）:
 *   whitespace  (trim 后字符串, 该串长度, 原串 isEmpty(), 原串 isBlank(), split(Regex("\s+")) 段数)
 *   codepoint   UTF-16 单元数 / 码点数 / 无标志正则 . 的匹配次数；list 值记录两侧判等结果
 *   case        toLowerCase 结果 / toUpperCase 结果 / 忽略大小写判等结果
 *   numeric     求值后十进制字符串（JS String(x) / JVM Double.toString）+ 解析类 (ok, text)
 *   time        三列 UTC 毫秒：js / jvm_time（java.time）/ jvm_calendar（GregorianCalendar 混合历）
 *   collection  容器迭代序列 / 尺寸 / 判等结果（JS Map·Set·Array#sort，JVM HashMap·HashSet·List.sort）
 *
 * 列级期望（expectByField，可选字段）:
 *   顶层 expect 只代表**主列**（whitespace 的主列是 trimmed，即 trim 后的字符串）。
 *   为什么主列不是「trim 那四列都算」：ws-bom-trim 实测 trimmed 不同（"a" vs "\ufeffa"）而 isEmpty/isBlank 相同（都 false），
 *   四列一起当主列就无法用单个顶层 expect 表达 —— 所以主列只取 trimmed，其余列与主列结论不同时必须显式覆盖。
 *   某一列与主列结论相反时，在该条上写 expectByField: { "<列名>": "diff" | "same" }；未列出的列一律继承 expect。
 *   列名必须是该类已登记的列（CLASS_COLUMNS），不许写主列、不许与顶层 expect 同值 —— 未知列/主列/冗余覆盖都当场报错（退出码 2）。
 *   已登记列只到「已接入差分的类」（今天只有 whitespace）；未登记的类写 expectByField 会报「还没登记列」。
 *
 * JVM 侧取 Kotlin 还是 Java 的口径:
 *   上游语言决定。上游是 Kotlin 的地方（trim/isBlank/split(Regex)/Float/Locale），本表按 Kotlin 计；
 *   Kotlin 与 Java 同名 API 结论不同时（典型：String.trim() 只去 <= U+0020，Kotlin trim() 还认
 *   Character.isSpaceChar，故 NBSP/U+3000 结论相反），一律在 why 里写成陷阱，不作为本类口径。
 *
 * valueKind 的约定:
 *   string        可见 ASCII 字面串，直接可用。
 *   stringEscaped 带 \uXXXX 转义的可打印形式（源码保持纯 ASCII，避免编辑器/编码把不可见字符吃掉）；
 *                 驱动侧先解码再喂给两侧。代理对写成两个 \uXXXX。
 *   number        JSON 数字字面量（有限、非 -0）；两侧都按 IEEE-754 binary64 读入。
 *                 id 以 -f32 结尾的条目例外：JVM 侧按 Float 字面量读入再提升为 double，差异即收缩偏移。
 *   numberExpr    JS 表达式文本（NaN / -0 / 求和循环 / Math.round 这类 JSON 装不下的东西只能这样写）；
 *                 JVM 侧的等价式写在 why 里。辅助调用名（sumLoop / sort）由驱动侧实现。
 *   list          有序列值（元素可为标量、数组或对象），驱动侧按 JSON 结构原样构造容器。
 *
 * 用法:
 *   node scripts/semantic-corpus.mjs                        # 人读表格
 *   node scripts/semantic-corpus.mjs --json                 # 机器可读 {version, classes[]}
 *   node scripts/semantic-corpus.mjs --class numeric,time   # 只出这两类（类内仍按 id 排序）
 *   node scripts/semantic-corpus.mjs --out /tmp/corpus.json # 落盘（写的是 --json 的同一份字节）
 *   node scripts/semantic-corpus.mjs --help
 *
 * 退出码: 0 = 正常输出（含 --help）；1 = 落盘失败；2 = 用法错误（未知参数 / 未知类 id / --class 为空）
 *
 * 确定性: 类按 CLASS_IDS 固定顺序；类内 input 按 id 的码元序升序；不写时间戳、不写绝对路径、
 *         不用随机数与 localeCompare；同一份源码两次运行（含不同 TZ/LANG）逐字节相同。
 *         实测基线: Node 26.13.1 + OpenJDK 27.0.1.1 + kotlinc 2.4.21；why 里标「实测」的都是这对版本跑出来的。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

/** 语料文档 schema 版本，写进输出的 version 字段。 */
export const CORPUS_VERSION = 1;

/** 工具标识（人读输出的第一行，便于认出产物来源）。 */
export const TOOL = 'semantic-corpus';

/** value 的取值域：决定这一条怎么被装进两侧实现。 */
export const VALUE_KINDS = Object.freeze(['string', 'stringEscaped', 'number', 'numberExpr', 'list']);

/** 期望判据取值域。diff = 两侧可观测输出必须不同；same = 必须逐字节相同。 */
export const EXPECTS = Object.freeze(['diff', 'same']);

/**
 * 每类的列登记表（expectByField 的键必须来自这里）。
 * 只登记「已接入差分」的类：whitespace 的列名与 scripts/semantic-diff.mjs 的 WHITESPACE_FIELDS 同名同序
 * （测试用 deepEqual 钉住，任一侧改名就红）。其余类等差分工具接入时再登记。
 */
export const CLASS_COLUMNS = Object.freeze({
  whitespace: Object.freeze(['trimmed', 'trimmedLength', 'isEmpty', 'isBlank', 'splitSegments']),
});

/**
 * 主列：顶层 expect 已经表达的那一列，不允许再用 expectByField 覆盖。
 * whitespace 的主列只取 trimmed —— 见文件头：ws-bom-trim 证明 trim 结果与 isEmpty/isBlank 会分头走。
 */
export const MAIN_COLUMNS = Object.freeze({
  whitespace: Object.freeze(['trimmed']),
});

/** 类 id（与扫描器对齐），顺序即输出顺序，不随参数变化。 */
export const CLASS_IDS = Object.freeze(['whitespace', 'codepoint', 'case', 'numeric', 'time', 'collection']);

/** 用法错误：退出码 2。 */
export class UsageError extends Error {}

/** 语料数据错误（未知列名 / 覆盖主列 / 冗余覆盖）：同样按退出码 2 处理。 */
export class CorpusDataError extends Error {}

const USAGE = [
  '用法:',
  '  node scripts/semantic-corpus.mjs [--class <id>[,<id>]] [--json] [--out <file>]',
  '',
  '输出确定性的对抗语料表（version ' + CORPUS_VERSION + '），供 compare.mjs 做 JVM/JS 双跑差分。',
  '类 id（顺序固定）: ' + CLASS_IDS.join(' / '),
  '',
  '参数:',
  '  --class <id>[,<id>]  只输出指定类（可重复给；输出仍按固定类顺序，类内仍按 id 排序）',
  '  --json               机器可读 { version, classes[{ id, title, rationale, inputs[] }] }',
  '  --out <file>         把 --json 的同一份字节写到文件（人读模式下多打一行落盘回执）',
  '  --help, -h           打印本帮助',
  '',
  '期望口径:',
  '  顶层 expect 只代表主列（whitespace 的主列是 trimmed，即 trim 后的字符串；isEmpty/isBlank 这类派生列不算）。',
  '  某列与主列结论相反时，该条带可选字段 expectByField: { "<列名>": "diff" | "same" }；未列出的列继承 expect。',
  '  列名必须来自 CLASS_COLUMNS（今天只有 whitespace 已登记），写主列或写与顶层同值都算数据错误。',
  '',
  '退出码: 0 正常 / 1 落盘失败 / 2 用法错误或语料数据错误（未知列名 / 覆盖主列 / 冗余覆盖）。',
].join('\n');

/**
 * 造一条 input：字段顺序固定为 id, value, valueKind, expect[, expectByField], why（决定 JSON 字节）。
 * expectByField 只在「某列与主列结论相反」时给；不给就整条继承 expect。
 */
function input(id, value, valueKind, expect, why, expectByField) {
  const row = { id, value, valueKind, expect };
  if (expectByField !== undefined) row.expectByField = expectByField;
  row.why = why;
  return Object.freeze(row);
}

/** 类内 input 的可读顺序：按 id 的码元序（不用 localeCompare，避免 locale 影响字节）。 */
export function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// 语料表本体
//   每条 why 都要写清「JS 侧怎样 / JVM 侧怎样」，它是给未来读差异表的人看的依据，不是装饰。
//   标「实测」的结论在 Node 26.13.1 + OpenJDK 27.0.1.1 + kotlinc 2.4.21 上跑过；标「待实测」的是候选。
// ---------------------------------------------------------------------------
export const CLASSES = Object.freeze([
  Object.freeze({
    id: "whitespace",
    title: "首尾空白与空白切分",
    rationale: "口径：对 value 记录 (trim 后的字符串, 该串长度, 原串 isEmpty(), 原串 isBlank(), split(Regex(\"\\s+\")) 段数)。"
      + "JS 侧 trim()/split(/\\s+/)/length===0；JVM 侧按上游语言取 Kotlin：CharSequence.trim()、isEmpty()/isBlank()、split(Regex(\"\\s+\"))。"
      + "Kotlin 的空白谓词是 Char.isWhitespace || Character.isSpaceChar，"
      + "Java 的 String.trim() 只去 <= U+0020 —— 两者结论不同的地方写进每条 why 的陷阱里，本类口径跟随 Kotlin（上游是 Kotlin 源码）。"
      + "列名与列序：trimmed / trimmedLength / isEmpty / isBlank / splitSegments（与 scripts/semantic-diff.mjs 的 WHITESPACE_FIELDS 同名同序）。"
      + "顶层 expect 只代表主列 trimmed（trim 后的字符串）；trimmedLength、isEmpty、isBlank、splitSegments 与主列结论相反的条目"
      + "用 expectByField 单独标注（量很小：只有 ws-bom-trim 的 isEmpty/isBlank 与 6 条的 splitSegments），未列出的列继承 expect。",
    inputs: Object.freeze([
      input("ws-nbsp-trim", "\\u00a0a\\u00a0", "stringEscaped", "same",
        "JS: trim() 去掉两端 U+00A0（ES WhiteSpace 含 NBSP），长度 1（实测）。"
        + "Kotlin: trim() 也去掉 —— 谓词含 Character.isSpaceChar 而 isSpaceChar(U+00A0)=true（实测），长度 1（实测）→ same。"
        + "陷阱：Java 的 String.trim() 只去 <= U+0020，同一串给长度 3（实测）—— 照 Java 结论加补偿只会造出假差异。"
        + "splitSegments 是真差异：JS \\s 含 Zs（U+00A0 在内）→ 3 段；java.util.regex 默认 \\s 只有 [ \\t\\n\\x0B\\f\\r] → 1 段（两侧实测），故该列单标 diff。",
        Object.freeze({ splitSegments: "diff" })),
      input("ws-2007-trim", "\\u2007a\\u2007", "stringEscaped", "same",
        "JS: U+2007 FIGURE SPACE 属 Zs，trim() 去掉，长度 1（实测）。"
        + "Kotlin: isSpaceChar(U+2007)=true（实测），trim() 后长度 1（实测）→ same。"
        + "只有 JVM 侧显式调用 java.lang.String.trim()（只去 <= U+0020，给 3）才会分叉。"
        + "splitSegments 不同：JS \\s 含 U+2007 → 3 段，java.util.regex 默认 \\s 不含 Zs → 1 段（实测），该列单标 diff。",
        Object.freeze({ splitSegments: "diff" })),
      input("ws-202f-trim", "\\u202fa\\u202f", "stringEscaped", "same",
        "JS: U+202F NARROW NO-BREAK SPACE 属 Zs，trim() 去掉，长度 1（实测）。"
        + "Kotlin: isSpaceChar(U+202F)=true（实测），trim() 后长度 1（实测）→ same。"
        + "splitSegments 不同：JS \\s 含 U+202F → 3 段，java.util.regex 默认 \\s 不含 Zs → 1 段（实测），该列单标 diff。",
        Object.freeze({ splitSegments: "diff" })),
      input("ws-200b-trim", "\\u200ba\\u200b", "stringEscaped", "same",
        "JS: U+200B ZWSP 是 Cf（格式字符），不在 ES WhiteSpace 里，trim() 保留，长度 3（实测）。"
        + "Kotlin: isWhitespace/isSpaceChar(U+200B) 都是 false（实测），trim() 也保留，长度 3（实测）→ same。"
        + "别把「零宽」当空白补偿 —— 两侧一致。"),
      input("ws-3000-trim", "\\u3000a\\u3000", "stringEscaped", "same",
        "JS: U+3000 属 Zs，trim() 去掉，长度 1（实测）。Kotlin: isSpaceChar(U+3000)=true，trim() 后长度 1（实测）→ same。"
        + "陷阱：Java String.trim() 只去 <= U+0020，同串给 3（实测）—— 同一段文本在 Java 与 Kotlin 的 trim 下结论相反。"
        + "splitSegments 不同：JS \\s 含 U+3000 → 3 段，java.util.regex 默认 \\s 不含 Zs → 1 段（实测），该列单标 diff。",
        Object.freeze({ splitSegments: "diff" })),
      input("ws-bom-trim", "\\ufeffa", "stringEscaped", "diff",
        "JS: U+FEFF 在 ES 里算 WhiteSpace，trim() 去掉，长度 1（实测）。"
        + "Kotlin: isWhitespace 与 isSpaceChar 对 U+FEFF 都是 false（实测），trim() 保留，长度 2（实测）→ diff。"
        + "模板文件头带 BOM 时两侧长度差 1，这是本类真差异之一。"
        + "splitSegments 也不同（JS \\s 含 U+FEFF → 2 段 / Kotlin 1 段，实测），与主列同向，继承 diff。"
        + "isEmpty/isBlank 两侧都是 false/false（trim 后仍有 \"a\"，原串也非空），与主列反向，故这两列显式标 same。",
        Object.freeze({ isEmpty: "same", isBlank: "same" })),
      input("ws-control-run", "\\t\\n\\r a \\r\\n\\t", "stringEscaped", "same",
        "JS 与 Kotlin 都把 TAB/LF/CR 当空白：trim() 后都是 \"a\"、长度 1（两侧实测；"
        + "Character.isWhitespace 对三者均为 true，实测）→ same。"
        + "控制字符组合本身不制造差异。"),
      input("ws-3000-split", "a\\u3000b", "stringEscaped", "same",
        "主列（trim/blank）两侧一致：内部 U+3000 不被 trim 动、长度 3、isEmpty/isBlank 都 false（实测）→ 顶层 expect=same。"
        + "差异只在 splitSegments：JS \"a\\u3000b\".split(/\\s+/) 认 U+3000（\\s 含 Zs）→ 2 段；"
        + "Kotlin split(Regex(\"\\s+\")) 走 java.util.regex，默认 \\s 仅 [ \\t\\n\\x0B\\f\\r]，U+3000 不切 → 1 段（实测）→ 该列 diff。"
        + "两侧要一致须改用 UNICODE_CHARACTER_CLASS 或 \\p{Zs}；NBSP 同样不切（实测 1 段）。",
        Object.freeze({ splitSegments: "diff" })),
      input("ws-nbsp-blank", " \\u00a0 ", "stringEscaped", "same",
        "原串 \" \\u00a0 \"：JS 侧 trim() 得 \"\"（trim 后判空 true）、原串 length 非 0；"
        + "Kotlin 侧原串 isEmpty()=false、isBlank()=true、trim() 后长度 0（三者实测）→ 四项列都对齐，判 same。"
        + "陷阱在映射而不是值：Kotlin isBlank() 对应 JS「trim 后 length===0」，isEmpty() 对应「原串 length===0」；"
        + "把 isBlank() 翻成原串判空会漏掉 NBSP。"
        + "splitSegments 也不同：整串都是空白时 JS \" \\u00a0 \".split(/\\s+/) → 2 段（[\"\",\"\"]），Kotlin 3 段（实测），该列单标 diff。",
        Object.freeze({ splitSegments: "diff" })),
    ]),
  }),

  Object.freeze({
    id: "codepoint",
    title: "码点与 UTF-16 单元",
    rationale: "口径：记录 (UTF-16 单元数, 码点数, 无标志正则 . 的匹配次数)；list 值记录两侧判等结果。"
      + "JS 侧 s.length / [...s].length / s.match(/./g)；"
      + "JVM 侧 String.length() / codePointCount / 按码点替换（Kotlin Regex(\".\") 同 java.util.regex）。"
      + "Java 的 Pattern 按码点匹配，JS 无 /u 标志时按 UTF-16 单元匹配 —— 这是本类主要分叉点。",
    inputs: Object.freeze([
      input("cp-emoji-surrogate-pair", "\\ud83d\\ude00", "stringEscaped", "diff",
        "JS: 无 /u 的 . 匹配 2 次（一个 emoji 是两个 UTF-16 单元）。"
        + "JVM: Pattern 的 . 匹配 1 次（按码点，实测）。UTF-16 长度两侧都是 2、码点数两侧都是 1，所以只差在正则口径。"),
      input("cp-combining-e-acute", "e\\u0301", "stringEscaped", "same",
        "JS 与 JVM 都是长度 2、码点 2、. 匹配 2（实测）；两侧都不自动归一化 —— 与下一条一起看才完整。"),
      input("cp-precomposed-vs-combined", ["\\u00e9","e\\u0301"], "list", "same",
        "JS: \"\\u00e9\" !== \"e\\u0301\"（码元逐一比）。JVM: equals 也是 false。"
        + "两侧都要显式归一化才相等（JS String.prototype.normalize(\"NFC\") / JVM java.text.Normalizer.normalize(s, NFC)）—— API 名不同、语义一致，"
        + "故判 same。"),
      input("cp-dotted-capital-i", "\\u0130", "stringEscaped", "same",
        "JS 侧与 JVM 侧都是单码点：UTF-16 长度 1、码点 1、. 匹配 1。"
        + "大小写折叠的分叉归 case 类，本条只锁码点口径。"),
      input("cp-dotless-small-i", "\\u0131", "stringEscaped", "same",
        "JS 侧与 JVM 侧都是单码点（U+0131），长度/码点/. 匹配三项一致；"
        + "它与 \"i\" 的折叠差异归 case 类。"),
      input("cp-fullwidth-digit", "\\uff11", "stringEscaped", "same",
        "JS 侧与 JVM 侧：U+FF11 单码点，长度 1、码点 1、. 匹配 1。"
        + "数值解析与排序差异归 numeric 类，本条只锁码点口径。"),
      input("cp-halfwidth-fullwidth-digit", ["\\uff11","1"], "list", "same",
        "JS: \"\\uff11\" !== \"1\"（码点 FF11 vs 0031，实测）。"
        + "JVM: equals 也 false；两侧都不做「全角归一化」，NFKC 才把 FF11 还原成 \"1\"（实测 Normalizer 与 String.normalize 都是 \"1\"）。"
        + "数值解析才是真分叉（见 numeric 类的全角解析条目）。"),
      input("cp-sharp-s", "\\u00df", "stringEscaped", "same",
        "JS 侧与 JVM 侧：U+00DF 单码点，长度 1、码点 1、. 匹配 1。"
        + "它的大写展开（ß→SS，1 码点变 2）归 case 类。"),
      input("cp-sigma-forms", ["\\u03a3","\\u03c3","\\u03c2"], "list", "same",
        "JS: 三个不同码点，放进 Set 有 3 个元素（实测）。JVM: HashSet 里同样是 3 个（codepoint 层面不折叠，实测）→ same；"
        + "三态在 equalsIgnoreCase 下会被并成一类，那是 case 类的差异，不在这里。"),
      input("cp-cyrillic-homoglyph", ["a","\\u0430"], "list", "same",
        "JS: \"a\" !== \"\\u0430\"（西里尔 а）。JVM: equals 也是 false；"
        + "NFC/NFKC 都不折叠西里尔—拉丁同形字（实测 NFKC 后仍不等）。危险在视觉混淆与人工 review，而不是判等差异 —— 别给它加归一化补偿。"),
      input("cp-ligature-fi", "\\ufb01", "stringEscaped", "same",
        "JS 侧与 JVM 侧：U+FB01 单码点，长度 1；两侧 NFKC 都还原成 \"fi\"（实测）。"
        + "连字的大小写行为归 case 类。"),
      input("cp-zwj-family", "\\ud83d\\udc68\\u200d\\ud83d\\udc69\\u200d\\ud83d\\udc67", "stringEscaped", "diff",
        "JS: 码点 5、UTF-16 单元 8；无 /u 的 . 匹配 8 次。JVM: 码点 5、. 匹配 5 次（按码点计数由单 emoji 实测外推）→ diff。"
        + "字素簇两侧都是 1，但两侧都没有字素级切分 API —— 想按「一个字」处理得自己上 Intl.Segmenter / BreakIterator。"),
    ]),
  }),

  Object.freeze({
    id: "case",
    title: "大小写折叠与忽略大小写比较",
    rationale: "口径：记录 (toLowerCase 结果, toUpperCase 结果, 忽略大小写判等结果)。"
      + "JS 侧 toLowerCase()/toUpperCase()/===；JVM 侧 String.toLowerCase(Locale.ROOT)/toUpperCase(Locale.ROOT)/equalsIgnoreCase()（Kotlin 的 equals(other, ignoreCase=true) 走同一套 regionMatches，"
      + "实测结论一致）。"
      + "JVM 的 equalsIgnoreCase 走 simple case folding，与「先 toLowerCase 再比」并不等价，"
      + "JS 压根没有 equalsIgnoreCase —— 这是本类主要分叉点。",
    inputs: Object.freeze([
      input("case-sharp-s-upper", "\\u00df", "stringEscaped", "same",
        "JS 与 JVM：String 级 toUpperCase 都把 ß 展开成 \"SS\"（2 码点，实测）。"
        + "JVM 的 Character.toUpperCase(ß) 仍是 ß（char 级，实测），所以 JVM 侧必须用 String 级 API 才能与 JS 对齐。"),
      input("case-ligature-upper", "\\ufb01", "stringEscaped", "same",
        "JS: U+FB01 连字 toUpperCase() = \"FI\"；JVM: String.toUpperCase(Locale.ROOT) 也是 \"FI\"（实测 JDK 27 / Node 26）→ same。"
        + "连字分解只有 NFKC 才做，大小写不负责拆连字。"),
      input("case-dotted-i-lower", "\\u0130", "stringEscaped", "same",
        "JS: \"\\u0130\".toLowerCase() = \"i\" + U+0307（2 码点，实测）。"
        + "JVM: String.toLowerCase(Locale.ROOT) 同样给 2 码点（实测）；"
        + "但 Character.toLowerCase(\\u0130) 只给单码点 \"i\"（实测）—— JVM 侧误用 char 级折叠就会与 JS 分叉。"),
      input("case-dotted-i-vs-i", ["\\u0130","i"], "list", "diff",
        "JVM: equalsIgnoreCase(\"\\u0130\",\"i\") = true（simple folding 把 İ 折成 i；"
        + "Java 与 Kotlin equals(ignoreCase=true) 实测都是 true）。"
        + "JS: \"\\u0130\".toLowerCase() 是 i + U+0307（2 码点），与 \"i\" 不等 → false（实测）→ diff。"),
      input("case-sigma-final-eq", ["\\u03a3","\\u03c2"], "list", "diff",
        "JVM: \"\\u03a3\".equalsIgnoreCase(\"\\u03c2\") = true（simple folding 把 Σ/σ/ς 并成一类，实测）。"
        + "JS: \"\\u03a3\".toLowerCase()=\"\\u03c3\" !== \"\\u03c2\".toLowerCase()=\"\\u03c2\" → false（实测）→ diff。"),
      input("case-sigma-triple-eq", ["\\u03a3","\\u03c3","\\u03c2"], "list", "diff",
        "JVM: equalsIgnoreCase 对 Σ/σ/ς 三者互等（实测 true/true/true）。"
        + "JS: 折叠后 σ/σ/ς，只有前两者相等（实测）→ 三态里必然出现一对不一致。"),
      input("case-dotless-vs-i-eq", ["I","\\u0131"], "list", "diff",
        "JVM: equalsIgnoreCase(\"I\",\"\\u0131\") = true（toUpperCase(ı)=I 之后逐字符相等；"
        + "Java 与 Kotlin 实测都是 true）。JS: \"I\".toLowerCase()=\"i\" !== \"ı\" → false（实测）→ diff。"),
      input("case-turkish-i-lower", "I", "string", "diff",
        "JVM: String.toLowerCase(new Locale(\"tr\")) 给 \"\\u0131\"（土耳其语无点 i，Java 与 Kotlin 都实测）。"
        + "JS: toLowerCase() 与 locale 无关给 \"i\"，只有 toLocaleLowerCase(\"tr\") 才给 \"\\u0131\"（实测）→ diff。"
        + "JVM 侧改用 Locale.ROOT 又会变回 \"i\"，与 JS 对齐。"),
      input("case-sharp-s-vs-ss", ["\\u00df","SS"], "list", "same",
        "JVM: equalsIgnoreCase(\"ß\",\"SS\") = false（长度不同，走字符比对失败；"
        + "Java 与 Kotlin 实测都是 false）。JS: 折叠 ß→ß、SS→ss，不相等 → 两侧都 false。"
        + "陷阱是「先 toUpperCase 再比」——那样两侧都会得到 \"SS\"==\"SS\"=true，把本来不等的两个值判成相等。"),
    ]),
  }),

  Object.freeze({
    id: "numeric",
    title: "浮点精度、格式化与解析",
    rationale: "口径：求值后按十进制字符串输出（JS String(x) / JVM Double.toString），外加解析类 (ok, text) 判据。"
      + "id 以 -f32 结尾的条目约定：JS 侧按 number 字面量读入（binary64），JVM 侧按 Float 字面量读入再提升为 double（binary32→binary64），"
      + "差异就是收缩偏移。"
      + "numberExpr 的 value 用 JS 表达式书写，JVM 等价式写在 why 里；"
      + "sumLoop(step, times) 与 sort(...) 由驱动侧实现。",
    inputs: Object.freeze([
      input("num-f64-0.1-plus-0.2", "0.1 + 0.2", "numberExpr", "same",
        "JS 与 JVM 都是 IEEE-754 binary64，结果同一串 0.30000000000000004（实测两侧 toString）→ same。"
        + "它在两侧都「不精确」但都一致，属于不该加补偿的那类；差异只出现在指数区间格式化（见 num-1e21-format）。"),
      input("num-2pow24-plus1-f64", "16777216 + 1", "numberExpr", "same",
        "16777217 在 binary64 精确可表示，JS 与 JVM 都是 16777217（实测）→ same。"
        + "按 binary64 比较时没有坑，坑在 f32（下一条）。"),
      input("num-2pow24-plus1-f32", 16777217, "number", "diff",
        "f32 尾数 24 位，16777217 落到 16777216：JVM (double)16777217f = 1.6777216E7（实测）；"
        + "JS 只有 f64，字面量保持 16777217 → diff。转写侧要用 Math.fround 才与 Float 槽位等价。"),
      input("num-f32-max", 3.4028235e+38, "number", "diff",
        "Float.MAX：JVM (double)3.4028235e38f = 3.4028234663852886E38（实测）；"
        + "JS 字面量 3.4028235e38 是 f64 的最近值 3.4028235e+38（实测）→ diff。"
        + "这是 f32 上边界最容易漏的一条：数值量级看着一样，逐位不同。"),
      input("num-f32-min-normal", 1.1754944e-38, "number", "diff",
        "Float.MIN_NORMAL：JVM (double)1.1754944e-38f = 1.1754943508222875E-38（实测）；"
        + "JS 保持 1.1754944e-38 → diff。再往下进入次正规数区，f32 与 f64 的 denormal 阈值不同（f32 从 1.4e-45 起），"
        + "转写侧不能靠 number 兜底。"),
      input("num-f32-writeback-0.1", 0.1, "number", "diff",
        "Float 槽位写回：JVM (double)0.1f = 0.10000000149011612（实测）；"
        + "JS 0.1 是 binary64 的最近值，打印 0.1（实测）→ diff。"
        + "这是 float-contract 之外最常见的漏收缩点。"),
      input("num-neg-zero-sign", "-0", "numberExpr", "diff",
        "JS: String(-0) 与 JSON.stringify(-0) 都给 \"0\"，符号丢失；"
        + "要辨符号只能 Object.is(x,-0) 或 1/x === -Infinity（实测）。"
        + "JVM: Double.toString(-0.0) = \"-0.0\"（实测），符号在打印里就保住了 → diff。"),
      input("num-nan-compare", "NaN", "numberExpr", "same",
        "JS 与 JVM 的 toString 都是 \"NaN\"，且 NaN != NaN 两侧都成立（JS === false / JVM == false）→ same。"
        + "分叉在排序与容器键语义（JVM Double.compare(NaN,x)>0 有序、JS 比较器返回 NaN 视为 +0），归 collection 类。"),
      input("num-1e-8-accum-1e7", "sumLoop(1e-8, 10000000)", "numberExpr", "same",
        "顺序累加 1e7 次：JS 与 JVM 都得到 0.09999999998802997（实测 Node 26.13.1 / JDK 27.0.1.1）→ same。"
        + "同一舍入链就同一结果；只要一侧换成 Kahan 求和或 f32 累加就会分叉，那才是要抓的差异。"),
      input("num-1e7-format", 10000000, "number", "diff",
        "JVM: Double.toString(1e7) = \"1.0E7\"（>=1e7 转科学计数，实测）。"
        + "JS: String(10000000) = \"10000000\"（JS 到 1e21 才转，实测）→ diff。"
        + "数值完全相等，纯打印分叉 —— 差分驱动若直接比文本，这里必然红。"),
      input("num-1e21-format", 1e+21, "number", "diff",
        "JS: String(1e21) = \"1e+21\"；JVM: Double.toString(1e21) = \"1.0E21\"（实测）→ diff。"
        + "指数标记（e+ 与 E）和小数位都不同。"),
      input("num-1e-7-format", 1e-7, "number", "diff",
        "JS: String(1e-7) = \"1e-7\"（< 1e-6 转指数）；JVM: Double.toString(1e-7) = \"1.0E-7\"（实测）→ diff。"),
      input("num-round-neg-half", "Math.round(-0.5)", "numberExpr", "diff",
        "JS: Math.round(-0.5) 返回 -0（Object.is 可辨，实测）—— JS 的 Math.round 是 floor(x+0.5)，"
        + "落在 (-0.5, 0] 上的结果带负号位。JVM 侧三种写法结论互不相同："
        + "kotlin.math.round(-0.5) = -0.0（半偶舍入 + 保留符号位，rawBits=-9223372036854775808、isNegZero=true，实测）、"
        + "Math.round(-0.5) = 0L（同为 floor(x+0.5)，但返回 long、没有 -0，实测）、(-0.5).roundToInt() = 0（实测）。"
        + "本表按 Math.round/roundToInt 取 diff；若上游用的是 kotlin.math.round，符号位与 JS 一致，判据要改成「-0.0 与 -0 是否等价」。"
        + "三者对正半数也不同：kotlin.math.round(2.5)=2.0（半偶）、Math.round(2.5)=3（上取整），选哪个 API 会直接改判据。"),
      input("num-nbsp-number", "1\\u00a0", "stringEscaped", "diff",
        "JS: Number(\"1\"+U+00A0) = 1（NBSP 属 ES WhiteSpace，实测）。"
        + "JVM: Integer.parseInt / Double.parseDouble 都抛 NumberFormatException（实测）→ diff。"),
      input("num-fullwidth-int-parse", "\\uff11\\uff12\\uff13", "stringEscaped", "diff",
        "JVM: Integer.parseInt(\"\\uff11\\uff12\\uff13\") = 123（Character.digit 接受全角十进制数字，实测 JDK 27）。"
        + "JS: Number 与 parseInt 都给 NaN（实测）→ diff。"),
      input("num-fullwidth-double-parse", "\\uff11.\\uff15", "stringEscaped", "same",
        "JVM: Double.parseDouble(\"\\uff11.\\uff15\") 抛 NumberFormatException（只认 ASCII 路径，实测）。"
        + "JS: Number 得 NaN（实测），两侧都判失败 (ok=false, text=\"ERR\") → same。"
        + "注意同一种串在 JVM 的 int 与 double 解析器之间就不一致（上一条）。"),
    ]),
  }),

  Object.freeze({
    id: "time",
    title: "历法与夏令时",
    rationale: "口径：value 形如 \"YYYY-MM-DDTHH:MM:SS[.SSS]Z\" 或 \"YYYY-MM-DDTHH:MM:SS <ZoneId>\"；"
      + "每条约输出三列 UTC 毫秒：js（JS Date，前推格里历）、jvm_time（java.time，"
      + "前推格里历）、jvm_calendar（java.util.GregorianCalendar 混合历 + 宽松模式）。"
      + "expect=diff 表示三列不全等。三列口径是有意的：JVM 侧换 API 就会换结论，只比一列会漏掉真差异。",
    inputs: Object.freeze([
      input("time-epoch-zero", "1970-01-01T00:00:00Z", "string", "same",
        "JS 与 JVM 三列（js / jvm_time / jvm_calendar）都是 0 / 1970-01-01T00:00:00Z（实测）。"
        + "纪元原点是两侧共同的锚，拿来当驱动侧的自检输入。"),
      input("time-pre-epoch-minus-1ms", "1969-12-31T23:59:59.999Z", "string", "same",
        "三列都是 -1。JS getTime() 与 JVM toEpochMilli() 都是有符号 64 位，负毫秒不会出错（实测）。"),
      input("time-y2038", "2038-01-19T03:14:08Z", "string", "same",
        "三列都是 2147483648000 / 2038-01-19T03:14:08Z（实测）。"
        + "风险不在 64 位路径，而在 JVM 侧把秒塞进 Int（epochSecond.toInt() 会回绕到 1901），JS 没有这个问题。"),
      input("time-gregorian-start-1582-10-15", "1582-10-15T00:00:00Z", "string", "same",
        "JS 与 JVM 三列都是 -12219292800000（实测）。这是格列高利历生效首日，JVM 的混合历在这一天也没有跳变。"),
      input("time-julian-cutover-1582-10-10", "1582-10-10T00:00:00Z", "string", "diff",
        "JS 与 JVM 的 java.time 路径（jvm_time）都给 -12219724800000（前推格里历的 1582-10-10，实测）；"
        + "JVM 的 GregorianCalendar 路径（jvm_calendar）把这一本地日期归一到 1582-10-20T05:00:00Z（实测）→ 三列不全等 → diff。"
        + "JVM 侧只要用了 Calendar/Date(y,m,d) 就会掉 10 天，用 java.time 则与 JS 一致。"),
      input("time-year-0050-iso", "0050-01-01T00:00:00Z", "string", "same",
        "ISO 解析三列都是 -60589296000000（实测）。陷阱在构造器而不是解析：JS new Date(50,0,1) 把 0–99 映射成 1950，"
        + "JVM LocalDate.of(50,1,1) 是 0050（实测）—— 驱动侧必须走 ISO 解析，别用构造器。"),
      input("time-dst-gap-ny-2026-03-08", "2026-03-08T02:30:00 America/New_York", "string", "same",
        "纽约 2026-03-08 本地 02:30 不存在（春季前拨）：JS new Date(2026,2,8,2,30) 前移到 03:30 EDT = 07:30Z（实测）；"
        + "JVM 的 java.time of() 也前移 07:30Z，GregorianCalendar 同为 07:30Z（实测）→ same。"
        + "JS 与 JVM 的「前移」策略一致。"),
      input("time-dst-overlap-ny-2026-11-01", "2026-11-01T01:30:00 America/New_York", "string", "diff",
        "秋季回拨使本地 01:30 出现两次：JS 取较早偏移（EDT）→ 05:30Z；"
        + "JVM 的 java.time atZone() 也取较早 05:30Z；JVM 的 GregorianCalendar 取较晚（EST）→ 06:30Z（三者实测）→ 三列不全等 → diff。"),
      input("time-eastern-summer-midnight", "2026-07-01T00:00:00 America/New_York", "string", "same",
        "夏令期间纽约本地零点 = 04:00Z，JS 与 JVM 三列一致（实测）。用来锁住「两侧都按 IANA 规则算偏移」这个前提。"),
    ]),
  }),

  Object.freeze({
    id: "collection",
    title: "容器迭代顺序、排序稳定性与判等契约",
    rationale: "口径：把 value 装进两侧默认容器后记录可观测序列 / 尺寸 / 判等结果：JS 侧 Map·Set·对象属性枚举·Array.prototype.sort（稳定）·===；"
      + "JVM 侧 HashMap·LinkedHashMap·HashSet·List.sort（TimSort 稳定）·equals。"
      + "list 值按 JSON 结构原样构造（元素可为标量、数组或对象）。",
    inputs: Object.freeze([
      input("col-map-insertion-order", ["apple","banana","cherry"], "list", "diff",
        "JS: Map 迭代序 = 插入序 [apple,banana,cherry]。"
        + "JVM: HashMap 迭代序由哈希桶决定，实测 [banana,apple,cherry]（实测）→ diff。"),
      input("col-map-reversed-insert", ["cherry","banana","apple"], "list", "diff",
        "JS: 反射插入序 [cherry,banana,apple]。JVM: HashMap 实测 [banana,cherry,apple] —— 同一组键换插入序在 JVM 得到不同顺序（实测），"
        + "说明它既不等插入序也不跨插入序稳定 → diff。"),
      input("col-object-key-order", ["2","1","x"], "list", "diff",
        "JS: 对象属性枚举把「整数样」键升序前置 → [\"1\",\"2\",\"x\"]（实测）。"
        + "JVM: LinkedHashMap 保插入序 → [\"2\",\"1\",\"x\"]（实测）→ diff。"),
      input("col-object-identity-key", [{"k":"a"},{"k":"a"}], "list", "diff",
        "JS: Map 按引用比键 → 两个内容相同的对象是两个键、size 2（实测）。"
        + "JVM: HashMap 按 equals/hashCode → size 1（实测，Map.of 两份也折叠成 1）→ diff。"),
      input("col-nested-list-equality", [[1,2],[1,2]], "list", "diff",
        "JS: [1,2] === [1,2] 为 false（引用比较，实测）。JVM: List.of(1,2).equals(List.of(1,2)) 为 true（实测）→ diff。"),
      input("col-stable-sort-ties", ["b1","a2","b3","a4"], "list", "same",
        "按首字符排序、同键保序：JS Array#sort 自 ES2019 起稳定 → [a2,a4,b1,b3]（实测）；"
        + "JVM List.sort 是 TimSort，实测同一结果 → same。真正不稳的是 JVM 的基本类型数组（Arrays.sort(double[]) 走双轴快排），"
        + "那要另一条用例并显式指定。"),
      input("col-nan-sort-order", "sort([1, NaN, 2])", "numberExpr", "diff",
        "JS: 比较器返回 NaN 视为 +0，排序稳定不动 → [1,NaN,2]（实测）。"
        + "JVM: Arrays.sort(double[]) 把 NaN 排到最末 → [1.0,2.0,NaN]（实测）→ diff。"),
      input("col-set-dedup-case", ["a","A","a"], "list", "same",
        "大小写敏感去重：JS Set 用 SameValueZero、JVM HashSet 用 equals/hashCode，两侧 size 都是 2（实测）→ same。"),
    ]),
  }),
]);

/** 某条在某一列上的期望：expectByField 里有就用它，没有就继承顶层 expect。 */
export function resolveExpectation(item, field) {
  const overrides = item.expectByField;
  if (overrides !== undefined && Object.prototype.hasOwnProperty.call(overrides, field)) return overrides[field];
  return item.expect;
}

function checkExpectByField(classId, item) {
  const overrides = item.expectByField;
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new CorpusDataError(item.id + ' 的 expectByField 必须是对象');
  }
  const known = CLASS_COLUMNS[classId];
  if (known === undefined) {
    throw new CorpusDataError('类 ' + classId + ' 还没登记列（CLASS_COLUMNS），不能写 expectByField: ' + item.id);
  }
  const main = MAIN_COLUMNS[classId] ?? [];
  const fields = Object.keys(overrides);
  if (fields.length === 0) throw new CorpusDataError(item.id + ' 的 expectByField 不能为空对象（没差异就别写）');
  for (const field of fields) {
    if (!known.includes(field)) {
      throw new CorpusDataError(item.id + ' 的 expectByField 列名未知: ' + field + '（可用: ' + known.join(', ') + '）');
    }
    if (main.includes(field)) {
      throw new CorpusDataError(item.id + ' 想用 expectByField 覆盖主列 ' + field + '：主列由顶层 expect 表达，改顶层');
    }
    if (!EXPECTS.includes(overrides[field])) {
      throw new CorpusDataError(item.id + ' 的 expectByField.' + field + ' 非法: ' + String(overrides[field]));
    }
    if (overrides[field] === item.expect) {
      throw new CorpusDataError(item.id + ' 的 expectByField.' + field + ' 与顶层 expect 同值（' + item.expect + '），冗余');
    }
  }
}

/**
 * 校验语料表结构：id 唯一、kind/expect 合法、why 非空、expectByField 合法。
 * expectByField 的三条硬规则：键必须是该类的已登记列、不许碰主列、不许与顶层 expect 同值（冗余即噪声）。
 * 载入即校验；CLI 把它映射成退出码 2。
 */
export function validateCorpusClasses(classes) {
  const seen = new Set();
  for (const klass of classes) {
    if (!CLASS_IDS.includes(klass.id)) throw new CorpusDataError('未知类 id: ' + String(klass.id));
    if (!Array.isArray(klass.inputs) || klass.inputs.length === 0) throw new CorpusDataError('类 ' + klass.id + ' 没有 inputs');
    for (const item of klass.inputs) {
      if (typeof item.id !== 'string' || item.id === '') throw new CorpusDataError('类 ' + klass.id + ' 有空 id');
      if (seen.has(item.id)) throw new CorpusDataError('重复 id: ' + item.id);
      seen.add(item.id);
      if (!VALUE_KINDS.includes(item.valueKind)) throw new CorpusDataError(item.id + ' 的 valueKind 非法: ' + String(item.valueKind));
      if (!EXPECTS.includes(item.expect)) throw new CorpusDataError(item.id + ' 的 expect 非法: ' + String(item.expect));
      if (typeof item.why !== 'string' || item.why.length < 30) throw new CorpusDataError(item.id + ' 的 why 太短（要给两侧依据）');
      if (item.expectByField !== undefined) checkExpectByField(klass.id, item);
    }
  }
  const missing = CLASS_IDS.filter((id) => !classes.some((klass) => klass.id === id));
  if (missing.length > 0) throw new CorpusDataError('缺类: ' + missing.join(', '));
}

validateCorpusClasses(CLASSES);

/** 把 --class 的入参归一成「类 id 集合」，null = 不过滤。空值/未知 id 一律用法错误。 */
export function normalizeClasses(spec) {
  if (spec === undefined || spec === null) return null;
  const raw = Array.isArray(spec) ? spec : [spec];
  const wanted = new Set();
  for (const piece of raw) {
    for (const token of String(piece).split(',')) {
      const id = token.trim();
      if (id === '') throw new UsageError('--class 里出现了空的类 id（' + String(piece) + '）');
      if (!CLASS_IDS.includes(id)) {
        throw new UsageError('未知类 id: ' + id + '（可用: ' + CLASS_IDS.join(', ') + '）');
      }
      wanted.add(id);
    }
  }
  if (wanted.size === 0) throw new UsageError('--class 不能为空');
  return wanted;
}

/**
 * 生成语料文档。确定性契约：类按 CLASS_IDS 固定顺序、类内 input 按 id 码元序升序、
 * 每条 input 的字段顺序固定、不掺时间戳与绝对路径 —— 同一份源码两次调用逐字节相同。
 */
export function buildCorpus(options = {}) {
  const wanted = normalizeClasses(options.classes);
  const classes = CLASSES
    .filter((klass) => wanted === null || wanted.has(klass.id))
    .map((klass) => ({
      id: klass.id,
      title: klass.title,
      rationale: klass.rationale,
      inputs: [...klass.inputs].sort((a, b) => compareIds(a.id, b.id)),
    }));
  return { version: CORPUS_VERSION, classes };
}

/** 序列化：--json 与 --out 共用同一份字节（缩进 2、末尾换行）。 */
export function serializeCorpus(doc) {
  return JSON.stringify(doc, null, 2) + '\n';
}

/** 人读表格：固定宽度列 + 每条一行 why。宽度写死，保证跨终端确定。 */
export function renderHuman(doc) {
  const total = doc.classes.reduce((sum, klass) => sum + klass.inputs.length, 0);
  const decisions = doc.classes
    .flatMap((klass) => klass.inputs.map((item) => item.expect))
    .reduce((acc, expect) => { acc[expect] = (acc[expect] ?? 0) + 1; return acc; }, {});
  const lines = [];
  lines.push(TOOL + ' v' + doc.version + ' —— ' + total + ' 条 / ' + doc.classes.length + ' 类'
    + '（确定性语料：无时间戳、无绝对路径）');
  lines.push('类顺序固定: ' + doc.classes.map((klass) => klass.id).join(' → '));
  for (const klass of doc.classes) {
    lines.push('');
    lines.push('[' + klass.id + '] ' + klass.title + '（' + klass.inputs.length + ' 条）');
    lines.push('  口径: ' + klass.rationale.replace(/^口径：/, ''));
    for (const item of klass.inputs) {
      const value = JSON.stringify(item.value);
      const overrides = item.expectByField === undefined
        ? ''
        : '  [' + Object.keys(item.expectByField).sort().map((f) => f + ':' + item.expectByField[f]).join(', ') + ']';
      lines.push('  ' + item.id.padEnd(34) + item.valueKind.padEnd(14) + ('expect=' + item.expect).padEnd(13) + value + overrides);
      lines.push('      why: ' + item.why);
    }
  }
  lines.push('');
  lines.push('合计 ' + total + ' 条：diff ' + (decisions.diff ?? 0) + ' / same ' + (decisions.same ?? 0)
    + '（diff = 两侧必须不同，same = 必须逐字节相同）');
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { classes: [], json: false, out: null, help: false };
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
    if (name === '--class') options.classes.push(take());
    else if (name === '--json') options.json = true;
    else if (name === '--out') options.out = take();
    else if (name === '--help' || name === '-h') options.help = true;
    else throw new UsageError('未知参数: ' + arg);
  }
  return options;
}

/** CLI 入口：返回退出码（0 正常 / 1 落盘失败 / 2 用法错误由调用方映射）。 */
export function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const doc = buildCorpus({ classes: options.classes.length > 0 ? options.classes : undefined });
  const json = serializeCorpus(doc);
  if (options.out !== null) {
    const target = resolve(options.out);
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, json);
    } catch (error) {
      console.error('落盘失败: ' + target + ' —— ' + (error instanceof Error ? error.message : String(error)));
      return 1;
    }
    if (!options.json) {
      console.log(renderHuman(doc));
      const count = doc.classes.reduce((sum, klass) => sum + klass.inputs.length, 0);
      console.log('已写入 ' + options.out + '（' + Buffer.byteLength(json) + ' 字节，'
        + doc.classes.length + ' 类 / ' + count + ' 条）');
    }
  }
  if (options.json) process.stdout.write(json);
  else if (options.out === null) console.log(renderHuman(doc));
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(SELF).href) {
  // 用 exitCode 而不是 process.exit：管道上的 stdout 是异步写，强退可能截断大 JSON。
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof UsageError || error instanceof CorpusDataError) {
      console.error('');
      console.error(USAGE);
      process.exitCode = 2;
    } else {
      process.exitCode = 1;
    }
  }
}
