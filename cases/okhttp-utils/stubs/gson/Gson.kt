package com.google.gson

import java.io.Reader
import java.lang.reflect.Type

// 最小替身：只实现 AiSseUtils/GsonExtensions 用到的 JsonObject/JsonElement 解析面
object JsonNull : JsonElement() {
    override fun isJsonNull(): Boolean = true
    override fun toString(): String = "null"
}

enum class Strictness { LEGACY_STRICT, STRICT, LENIENT }

enum class ToNumberPolicy { DOUBLE, LAZY_PARSING, LONG_OR_DOUBLE, BIG_DECIMAL }

class Gson internal constructor() {
    fun <T> fromJson(json: String, classOfT: Class<T>): T? {
        val element = parseJsonText(json)
        if (classOfT.name == JsonObject::class.java.name) {
            return if (element is JsonObject) element as T else null
        }
        if (classOfT.name == JsonElement::class.java.name) {
            return element as T
        }
        throw JsonSyntaxException("stub: unsupported class " + classOfT.name)
    }

    fun <T> fromJson(json: String, typeOfT: Type): T {
        throw JsonSyntaxException("stub: unsupported Type target")
    }

    fun <T> fromJson(reader: Reader, typeOfT: Type): T {
        throw JsonSyntaxException("stub: unsupported Type target")
    }

    fun toJson(src: Any?, typeOfSrc: Type, writer: com.google.gson.stream.JsonWriter) {
        writer.value(src.toString())
    }

    // 单参重载：OkHttpUtils.postMultipart 的兜底分支用 GSON.toJson(file)
    fun toJson(src: Any?): String {
        if (src == null) return "null"
        return "\"" + src.toString() + "\""
    }

    fun newBuilder(): GsonBuilder = GsonBuilder(this)
}

class GsonBuilder internal constructor(private val base: Gson?) {
    constructor() : this(null)

    fun registerTypeAdapter(type: Type, typeAdapter: Any): GsonBuilder = this

    fun setObjectToNumberStrategy(policy: ToNumberPolicy): GsonBuilder = this

    fun disableHtmlEscaping(): GsonBuilder = this

    fun setPrettyPrinting(): GsonBuilder = this

    fun setStrictness(strictness: Strictness): GsonBuilder = this

    fun create(): Gson = base ?: Gson()
}

private fun parseJsonText(text: String): JsonElement {
    val parser = JsonTextParser(text)
    val value = parser.parseValue()
    parser.skipWhitespace()
    if (!parser.atEnd()) throw JsonSyntaxException("trailing content")
    return value
}

private class JsonTextParser(private val text: String) {
    private var pos = 0

    fun atEnd(): Boolean = pos >= text.length

    fun skipWhitespace() {
        while (pos < text.length && text[pos].isWhitespace()) pos++
    }

    fun parseValue(): JsonElement {
        skipWhitespace()
        if (pos >= text.length) throw JsonSyntaxException("end of input")
        val c = text[pos]
        return when {
            c == '{' -> parseObject()
            c == '[' -> parseArray()
            c == '"' -> JsonPrimitive(parseString())
            c == 't' -> {
                expect("true")
                JsonPrimitive(true)
            }
            c == 'f' -> {
                expect("false")
                JsonPrimitive(false)
            }
            c == 'n' -> {
                expect("null")
                JsonNull
            }
            c == '-' || c.isDigit() -> JsonPrimitive(parseNumber())
            else -> throw JsonSyntaxException("unexpected char " + c)
        }
    }

    private fun expect(word: String) {
        if (!text.startsWith(word, pos)) throw JsonSyntaxException("expected " + word)
        pos += word.length
    }

    private fun parseObject(): JsonObject {
        val obj = JsonObject()
        pos++
        skipWhitespace()
        if (pos < text.length && text[pos] == '}') {
            pos++
            return obj
        }
        while (true) {
            skipWhitespace()
            val name = parseString()
            skipWhitespace()
            if (pos >= text.length || text[pos] != ':') throw JsonSyntaxException("expected :")
            pos++
            obj.add(name, parseValue())
            skipWhitespace()
            if (pos >= text.length) throw JsonSyntaxException("unterminated object")
            val c = text[pos]
            pos++
            if (c == '}') return obj
            if (c != ',') throw JsonSyntaxException("expected , or }")
        }
    }

    private fun parseArray(): JsonArray {
        val arr = JsonArray()
        pos++
        skipWhitespace()
        if (pos < text.length && text[pos] == ']') {
            pos++
            return arr
        }
        while (true) {
            arr.add(parseValue())
            skipWhitespace()
            if (pos >= text.length) throw JsonSyntaxException("unterminated array")
            val c = text[pos]
            pos++
            if (c == ']') return arr
            if (c != ',') throw JsonSyntaxException("expected , or ]")
        }
    }

    private fun parseString(): String {
        if (pos >= text.length || text[pos] != '"') throw JsonSyntaxException("expected string")
        pos++
        val sb = StringBuilder()
        while (pos < text.length) {
            val c = text[pos]
            pos++
            when {
                c == '"' -> return sb.toString()
                c == '\\' -> {
                    if (pos >= text.length) throw JsonSyntaxException("bad escape")
                    val e = text[pos]
                    pos++
                    when (e) {
                        '"' -> sb.append('"')
                        '\\' -> sb.append('\\')
                        '/' -> sb.append('/')
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000C')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            if (pos + 4 > text.length) throw JsonSyntaxException("bad unicode escape")
                            sb.append(text.substring(pos, pos + 4).toInt(16).toChar())
                            pos += 4
                        }
                        else -> throw JsonSyntaxException("bad escape " + e)
                    }
                }
                else -> sb.append(c)
            }
        }
        throw JsonSyntaxException("unterminated string")
    }

    private fun parseNumber(): Number {
        val start = pos
        if (pos < text.length && text[pos] == '-') pos++
        while (pos < text.length && (text[pos].isDigit() || text[pos] == '.' || text[pos] == 'e' || text[pos] == 'E' || text[pos] == '+' || text[pos] == '-')) pos++
        val raw = text.substring(start, pos)
        if (raw.isEmpty()) throw JsonSyntaxException("bad number")
        return if (raw.contains('.') || raw.contains('e') || raw.contains('E')) raw.toDouble() else raw.toLong()
    }
}
