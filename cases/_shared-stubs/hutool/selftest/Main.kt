import cn.hutool.core.codec.Base64

/**
 * hutool Base64 共享 stub 自测（4 个断言 / 4 个场景）。
 * 只输出解码文本/编码文本/异常种类。
 */
object Main {
    private val rows = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, text: String) {
        rows.getOrPut(scenario) { mutableListOf() }.add(text)
    }

    private fun esc(value: String): String {
        val builder = StringBuilder()
        for (c in value) {
            when (c) {
                '"' -> builder.append("\\\"")
                '\\' -> builder.append("\\\\")
                '\n' -> builder.append("\\n")
                else -> if (c.code < 0x20) builder.append("\\u%04x".format(c.code)) else builder.append(c)
            }
        }
        return builder.toString()
    }

    private fun render(): String {
        val builder = StringBuilder("[")
        var first = true
        for ((name, list) in rows) {
            if (!first) builder.append(',')
            first = false
            builder.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            list.forEachIndexed { index, text ->
                if (index > 0) builder.append(',')
                builder.append("{\"text\":\"").append(esc(text)).append("\"}")
            }
            builder.append("]}")
        }
        builder.append(']')
        return builder.toString()
    }

    @JvmStatic
    fun main(args: Array<String>) {
        rec("b1_lenient", "missing_padding=" + String(Base64.decode("aGk")))
        rec(
            "b2_std",
            "std=" + String(Base64.decode("aGVsbG8=")) + "|roundtrip=" + Base64.encode("hello".toByteArray(Charsets.UTF_8))
        )
        rec("b3_urlsafe", "urlsafe=" + Base64.encode(Base64.decode("-_8", true)))
        rec(
            "b4_invalid",
            "short=" + try { "ok:" + Base64.decode("a").size } catch (error: Exception) { "threw:" + error.javaClass.simpleName } +
                "|char=" + try { "ok:" + Base64.decode("a.b").size } catch (error: Exception) { "threw:" + error.javaClass.simpleName }
        )

        println(render())
    }
}
