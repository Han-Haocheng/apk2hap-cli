/**
 * templates/kotlin-harness/whitespace/harness.kt —— whitespace 类：JVM（Kotlin）侧真值 harness。
 *
 * 契约:
 *   编译：kotlinc harness.kt -d <classes>              主类：HarnessKt（文件名 → 主类）
 *   运行：kotlin -cp <classes> HarnessKt [cases.json]   默认读当前目录的 cases.generated.json
 *   stdout：恰好一个 JSON 值 + 换行；两次运行必须逐字节相同（不打印时间戳/随机数/绝对路径）。
 *   编码：Int → JSON 数字；String/Boolean → JSON 原生；非 ASCII、控制字符、" 与 \ 一律写成小写 \uXXXX，
 *         因此输出纯 ASCII —— 不依赖 JVM 默认字符集，locale 变化也不改字节。
 *
 * 输入：cases.generated.json —— 由 scripts/semantic-diff.mjs 从 scripts/semantic-corpus.mjs 生成
 *   （语料是唯一真源，本文件不复制任何语料常量）。格式是本脚本与 TS 镜像共同约定的**行式 JSON 子集**：
 *   每个条目独占一行，字段顺序固定为 id / valueKind / inputEscaped，值内不含裸引号与裸反斜杠，
 *   因此本仓零依赖也能无歧义读取（不引入 JSON 库）。
 *
 * 口径（与语料 whitespace 类一致，见 scripts/semantic-corpus.mjs 的 rationale）：
 *   trimmed         原串.trim()（Kotlin：去掉 Char.isWhitespace || Character.isSpaceChar）
 *   trimmedLength   trimmed 的 UTF-16 单元数（String.length）
 *   isEmpty         原串.isEmpty()
 *   isBlank         原串.isBlank()
 *   splitSegments   原串.split(Regex("\\s+")).size（java.util.regex 默认 \s，未开 UNICODE_CHARACTER_CLASS）
 *
 * 退出码：0 = 正常输出；3 = 输入缺失/格式不可用（fail-closed，绝不输出半份结果）。
 */

import java.io.File
import kotlin.system.exitProcess

/** 确定性 ASCII JSON 编码（零依赖）。TS 镜像里有逐字对应的实现。 */
object AsciiJson {
    /** 只输出 ASCII：控制字符、\u007f 以上、" 和 \ 都写成小写 \uXXXX。 */
    fun quoted(value: String): String {
        val sb = StringBuilder(value.length + 2)
        sb.append('"')
        for (ch in value) {
            val code = ch.code
            if (code == 0x22 || code == 0x5c || code < 0x20 || code > 0x7e) {
                sb.append("\\u").append(code.toString(16).padStart(4, '0'))
            } else {
                sb.append(ch)
            }
        }
        sb.append('"')
        return sb.toString()
    }

    fun number(value: Int): String = value.toString()

    fun bool(value: Boolean): String = if (value) "true" else "false"
}

/** 一条语料的 JVM 侧五列结果。 */
data class WsFields(
    val trimmed: String,
    val trimmedLength: Int,
    val isEmpty: Boolean,
    val isBlank: Boolean,
    val splitSegments: Int,
)

/** 被测口径：全部走 Kotlin stdlib（上游是 Kotlin 源码，故不用 java.lang.String.trim()）。 */
fun measure(input: String): WsFields {
    val trimmed = input.trim()
    return WsFields(
        trimmed = trimmed,
        trimmedLength = trimmed.length,
        isEmpty = input.isEmpty(),
        isBlank = input.isBlank(),
        splitSegments = input.split(Regex("\\s+")).size,
    )
}

/** 固定键序编码：trimmed / trimmedLength / isEmpty / isBlank / splitSegments。 */
fun encodeFields(fields: WsFields): String {
    val out = StringBuilder()
    out.append("{\"trimmed\":").append(AsciiJson.quoted(fields.trimmed))
    out.append(",\"trimmedLength\":").append(AsciiJson.number(fields.trimmedLength))
    out.append(",\"isEmpty\":").append(AsciiJson.bool(fields.isEmpty))
    out.append(",\"isBlank\":").append(AsciiJson.bool(fields.isBlank))
    out.append(",\"splitSegments\":").append(AsciiJson.number(fields.splitSegments))
    out.append('}')
    return out.toString()
}

data class Case(val id: String, val valueKind: String, val inputEscaped: String)

/** 行式 JSON 子集的字段提取：值内不含裸引号（生成端保证），故 [^"]* 足够。 */
private fun fieldOf(line: String, key: String): String {
    val match = Regex("\"" + key + "\":\"([^\"]*)\"").find(line)
        ?: throw IllegalStateException("cases 行缺少字段 " + key + "：" + line)
    return match.groupValues[1]
}

fun parseCases(text: String): List<Case> {
    val cases = ArrayList<Case>()
    for (line in text.lineSequence()) {
        if (!line.contains("\"id\":\"")) continue
        cases.add(Case(fieldOf(line, "id"), fieldOf(line, "valueKind"), fieldOf(line, "inputEscaped")))
    }
    if (cases.isEmpty()) throw IllegalStateException("cases 里没有任何条目")
    return cases
}

/** 解码 \uXXXX（生成端只产出这一种转义）；其它反斜杠形式直接报错，不做猜测。 */
fun unescapeAscii(text: String): String {
    val sb = StringBuilder(text.length)
    var i = 0
    while (i < text.length) {
        val ch = text[i]
        if (ch == '\\' && i + 1 < text.length && text[i + 1] == 'u') {
            if (i + 6 > text.length) throw IllegalArgumentException("\\u 转义不完整：" + text)
            sb.append(text.substring(i + 2, i + 6).toInt(16).toChar())
            i += 6
            continue
        }
        sb.append(ch)
        i += 1
    }
    return sb.toString()
}

fun main(args: Array<String>) {
    val path = if (args.isNotEmpty()) args[0] else "cases.generated.json"
    val file = File(path)
    if (!file.isFile) {
        System.err.println("CASES_MISSING: " + path)
        exitProcess(3)
    }
    val cases = parseCases(file.readText(Charsets.UTF_8))
    val parts = ArrayList<String>(cases.size)
    for (case in cases) {
        if (case.valueKind != "stringEscaped") {
            System.err.println("VALUE_KIND_UNSUPPORTED: " + case.valueKind + "（条目 " + case.id + "）")
            exitProcess(3)
        }
        parts.add(AsciiJson.quoted(case.id) + ":" + encodeFields(measure(unescapeAscii(case.inputEscaped))))
    }
    println("{\"class\":\"whitespace\",\"entries\":{" + parts.joinToString(",") + "}}")
}
