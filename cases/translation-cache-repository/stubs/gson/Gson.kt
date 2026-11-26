package com.google.gson

import io.legado.app.data.entities.TranslationCache

// 最小替身：真实 gson 走反射做通用序列化；这里只支持 TranslationCache 的单行 JSON（本切片唯一的读写形态）
class Gson {

    fun toJson(src: Any?): String {
        if (src !is TranslationCache) return "null"
        return "{" +
            "\"chunkIndex\":" + src.chunkIndex + "," +
            "\"originalChunkContent\":" + quote(src.originalChunkContent) + "," +
            "\"translatedChunkContent\":" + quoteOrNull(src.translatedChunkContent) + "," +
            "\"status\":" + src.status + "," +
            "\"errorMessage\":" + quoteOrNull(src.errorMessage) + "," +
            "\"originalContentHash\":" + quote(src.originalContentHash) + "," +
            "\"provider\":" + quote(src.provider) +
            "}"
    }

    // 真实 gson 的 fromJson 返回 Java 平台类型 T!（可空性由调用方决定）；替身用非空返回 + 抛错保持可赋值的调用形态
    fun <T> fromJson(json: String, classOfT: Class<T>): T {
        if (classOfT.name != TranslationCache::class.java.name) {
            throw IllegalStateException("stub gson: unsupported class " + classOfT.name)
        }
        val fields = parseFlatObject(json) ?: throw IllegalStateException("stub gson: malformed line")
        val chunk = TranslationCache(
            chunkIndex = fields["chunkIndex"]?.toIntOrNull() ?: 0,
            originalChunkContent = fields["originalChunkContent"] ?: "",
            translatedChunkContent = fields["translatedChunkContent"],
            status = fields["status"]?.toIntOrNull() ?: 0,
            errorMessage = fields["errorMessage"],
            originalContentHash = fields["originalContentHash"] ?: "",
            provider = fields["provider"] ?: "",
        )
        return classOfT.cast(chunk)
    }

    private fun quote(value: String): String {
        val b = StringBuilder("\"")
        for (c in value) {
            when (c) {
                '"' -> b.append("\\\"")
                '\\' -> b.append("\\\\")
                '\n' -> b.append("\\n")
                '\r' -> b.append("\\r")
                '\t' -> b.append("\\t")
                else -> b.append(c)
            }
        }
        return b.append('"').toString()
    }

    private fun quoteOrNull(value: String?): String = if (value == null) "null" else quote(value)

    // 只解析扁平对象：字符串/数字/布尔/null，不支持嵌套（本切片的 jsonl 行就是扁平对象）
    private fun parseFlatObject(json: String): MutableMap<String, String?>? {
        val text = json.trim()
        if (text.length < 2 || text[0] != '{' || text[text.length - 1] != '}') return null
        val result = LinkedHashMap<String, String?>()
        var pos = 1
        val end = text.length - 1
        while (pos < end) {
            while (pos < end && (text[pos] == ',' || text[pos].isWhitespace())) pos++
            if (pos >= end) break
            if (text[pos] != '"') return null
            val keyBuilder = StringBuilder()
            pos++
            while (pos < end && text[pos] != '"') {
                val c = text[pos]
                if (c == '\\' && pos + 1 < end) {
                    val next = text[pos + 1]
                    keyBuilder.append(if (next == 'n') '\n' else if (next == 't') '\t' else next)
                    pos += 2
                } else {
                    keyBuilder.append(c)
                    pos++
                }
            }
            pos++
            if (pos >= end || text[pos] != ':') return null
            pos++
            while (pos < end && text[pos].isWhitespace()) pos++
            if (pos >= end) return null
            val c = text[pos]
            if (c == '"') {
                val valueBuilder = StringBuilder()
                pos++
                while (pos < end && text[pos] != '"') {
                    val ch = text[pos]
                    if (ch == '\\' && pos + 1 < end) {
                        val next = text[pos + 1]
                        when (next) {
                            'n' -> valueBuilder.append('\n')
                            'r' -> valueBuilder.append('\r')
                            't' -> valueBuilder.append('\t')
                            '"' -> valueBuilder.append('"')
                            '\\' -> valueBuilder.append('\\')
                            else -> valueBuilder.append(next)
                        }
                        pos += 2
                    } else {
                        valueBuilder.append(ch)
                        pos++
                    }
                }
                pos++
                result[keyBuilder.toString()] = valueBuilder.toString()
            } else {
                val start = pos
                while (pos < end && text[pos] != ',') pos++
                val raw = text.substring(start, pos).trim()
                result[keyBuilder.toString()] = if (raw == "null") null else raw
            }
        }
        return result
    }
}
