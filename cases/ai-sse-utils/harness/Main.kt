package io.legado.app.data.repository.ai

import com.google.gson.JsonElement
import io.legado.app.domain.model.AiCapability
import io.legado.app.utils.GSON
import okhttp3.Response
import okhttp3.ResponseBody
import okio.BufferedSource
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append("\\\"")
                '\\' -> b.append("\\\\")
                '\n' -> b.append("\\n")
                else -> if (c.code < 0x20) b.append("\\u%04x".format(c.code)) else b.append(c)
            }
        }
        return b.toString()
    }

    private fun render(): String {
        val sb = StringBuilder("[")
        var first = true
        for ((name, rows) in scenarios) {
            if (!first) sb.append(',')
            first = false
            sb.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { i, row ->
                if (i > 0) sb.append(',')
                sb.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            sb.append("]}")
        }
        sb.append(']')
        return sb.toString()
    }

    private class FakeSource(private val lines: List<String>, private val failAt: Int) : BufferedSource {
        private var index = 0
        var closed = false

        override fun exhausted(): Boolean = index >= lines.size

        override fun readUtf8Line(): String? {
            if (failAt >= 0 && index == failAt) throw IllegalStateException("socket closed")
            if (index >= lines.size) return null
            val line = lines[index]
            index++
            return line
        }

        override fun close() {
            closed = true
        }
    }

    private class SseRun(val data: List<String>, val error: String?, val closed: Boolean) {
        fun brief(): String = "data=[" + data.joinToString(",") { it.replace("\n", "\\n") } + "]|err=" + (error ?: "none") + "|closed=" + closed
    }

    private fun runSse(lines: List<String>, failAt: Int): SseRun {
        val collected = mutableListOf<String>()
        var error: String? = null
        val source = FakeSource(lines, failAt)
        val response = Response(ResponseBody(source))
        val body: suspend () -> Unit = {
            try {
                response.readSseData { payload -> collected.add(payload) }
            } catch (t: Throwable) {
                error = t.javaClass.simpleName
            }
        }
        body.startCoroutine(object : Continuation<Unit> {
            override val context = EmptyCoroutineContext
            override fun resumeWith(result: Result<Unit>) {
                result.exceptionOrNull()?.let { error = it.javaClass.simpleName }
            }
        })
        return SseRun(collected, error, source.closed)
    }

    private fun jsonElement(text: String): JsonElement? = GSON.fromJson(text, JsonElement::class.java)

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 基础成帧：两条事件、空行分隔
        rec("s1_sse_basic", runSse(listOf("data: a", "", "data: b", ""), -1).brief())

        // s2 多行 data 折叠
        rec("s2_sse_multiline", runSse(listOf("data: l1", "data: l2", ""), -1).brief())

        // s3 [DONE] 终止，后续事件不再读
        rec("s3_sse_done", runSse(listOf("data: [DONE]", "", "data: after", ""), -1).brief())

        // s4 前缀后 trimStart + 整段 trim
        rec("s4_sse_trim", runSse(listOf("data:   spaced  ", ""), -1).brief())

        // s5 末尾无空行：流结束前冲刷残留
        rec("s5_sse_tail_flush", runSse(listOf("data: last"), -1).brief())

        // s6 非 data 行与连续空行被忽略
        rec("s6_sse_ignored", runSse(listOf("event: x", "data: v", "", ""), -1).brief())

        // s7 读中断：已发事件保留，异常上抛，响应仍被关闭
        rec("s7_sse_failure", runSse(listOf("data: ok", "", "data: next"), 2).brief())

        // s8 JsonObject 取值与类型守卫
        val obj = "{\"a\":\"1\",\"b\":null,\"c\":{\"x\":1},\"d\":[1,2]}".toJsonObject()
        val o = obj!!
        val c = o.get("c")
        val d = o.get("d")
        rec(
            "s8_json_object",
            "a=" + o.getString("a") + "|b=" + o.getString("b") + "|zz=" + o.getString("zz") +
                "|cObj=" + (c != null && c.asJsonObjectOrNull() != null) + "|dObj=" + (d != null && d.asJsonObjectOrNull() != null) +
                "|dArr=" + (d != null && d.asJsonArrayOrNull() != null) + "|cArr=" + (c != null && c.asJsonArrayOrNull() != null)
        )

        // s9 非法/非对象输入
        rec("s9_json_invalid", "bad=" + ("{oops".toJsonObject() == null) + "|empty=" + ("".toJsonObject() == null) + "|array=" + ("[]".toJsonObject() == null))

        // s10 错误消息提取优先级
        val m = "{\"error\":{\"message\":\"boom\"}}".toJsonObject()?.extractApiErrorMessage()
        val code = "{\"error\":{\"code\":\"E1\"}}".toJsonObject()?.extractApiErrorMessage()
        val empty = "{\"error\":{}}".toJsonObject()?.extractApiErrorMessage()
        val none = "{\"ok\":1}".toJsonObject()?.extractApiErrorMessage()
        rec("s10_api_error", "msg=" + m + "|code=" + code + "|default=" + empty + "|none=" + none)

        // s11 reasoning 能力判定
        rec(
            "s11_reasoning",
            "hit=" + hasReasoningCapability(setOf(AiCapability.REASONING)) +
                "|miss=" + hasReasoningCapability(setOf(AiCapability.VISION)) +
                "|empty=" + hasReasoningCapability(emptySet())
        )

        println(render())
    }
}
