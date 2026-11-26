package io.legado.app.domain.usecase

import io.legado.app.data.entities.AiArtifact
import io.legado.app.domain.gateway.AiArtifactGateway
import kotlinx.coroutines.CancellationException

/**
 * AiTaskManager 的确定性 harness：10 个场景覆盖正常 / 失败 / 取消 / 重试 / 观察端口选择 / 多任务聚合 / 边界。
 * 输出单个 JSON 数组 [{scenario, pages:[{text}]}]；不打印时间戳、随机数、绝对路径。
 */
object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, text: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(text)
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

    private fun q(v: String?): String = if (v == null) "<null>" else "\"" + v + "\""

    private fun snap(s: AiTaskSnapshot?): String {
        if (s == null) return "<null>"
        val chapter = s.chapterIndex?.toString() ?: "<null>"
        return "id=" + s.id + "|type=" + s.taskType + "|book=" + s.bookUrl + "|ch=" + chapter +
            "|st=" + s.status + "|out=" + q(s.output) + "|err=" + q(s.errorMessage) +
            "|r=" + q(s.reasoning) + "|tools=" + s.toolNames
    }

    private fun artifact(
        id: String,
        bookUrl: String,
        taskType: String,
        chapterIndex: Int? = null,
        status: Int = AiArtifact.STATUS_PENDING,
        output: String? = null,
        errorMessage: String? = null,
    ): AiArtifact = AiArtifact(
        id = id,
        taskType = taskType,
        bookUrl = bookUrl,
        chapterIndex = chapterIndex,
        contentHash = "c-" + id,
        promptHash = "p",
        modelProfileId = "m",
        status = status,
        output = output,
        errorMessage = errorMessage,
    )

    private class FakeGateway : AiArtifactGateway {
        val upserts: MutableList<String> = mutableListOf()
        override suspend fun upsertArtifact(artifact: AiArtifact) {
            upserts.add("st=" + artifact.status + ",out=" + q(artifact.output) + ",err=" + q(artifact.errorMessage))
        }
        fun dump(): String = upserts.joinToString("; ")
    }

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 空状态：两个观察端口都返回 null
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            rec("s1_initial", "task=" + snap(mgr.observeTask("t1").read()))
            rec("s1_initial", "book=" + snap(mgr.observeBookTask(bookUrl = "b1", taskType = "summarize").read()))
            rec("s1_initial", "book-ch=" + snap(mgr.observeBookTask("b1", "summarize", 0).read()))
            rec("s1_initial", "gw=" + gw.dump())
        }

        // s2 正常路径：running 快照 → 报告员累积（content 拼在旧 output 后 / reasoning 累积 / tool 去重）→ 终态用 work 返回值
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            var mid = ""
            val id = mgr.submit(artifact("t1", "b1", "summarize", chapterIndex = 3, output = "pre")) {
                appendContent("A")
                appendContent("B")
                appendReasoning("think")
                reportToolCall("search")
                reportToolCall("search")
                reportToolCall("extract")
                mid = snap(mgr.observeTask("t1").read())
                "final"
            }
            rec("s2_success", "id=" + id + "|mid[" + mid + "]")
            rec("s2_success", "final[" + snap(mgr.observeTask("t1").read()) + "]")
            rec("s2_success", "gw=" + gw.dump())
        }

        // s3 失败：errorMessage 取 localizedMessage；withProgress 保留 reason/tool
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            mgr.submit(artifact("t2", "b2", "summarize")) {
                appendContent("partial")
                appendReasoning("r1")
                reportToolCall("t")
                throw IllegalStateException("boom")
            }
            rec("s3_failure", "final[" + snap(mgr.observeTask("t2").read()) + "]")
            rec("s3_failure", "gw=" + gw.dump())
        }

        // s4 失败但 Throwable 无 localizedMessage：回退到 simpleName
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            mgr.submit(artifact("t3", "b3", "translate")) { throw RuntimeException() }
            rec("s4_no_message", "final[" + snap(mgr.observeTask("t3").read()) + "]")
            rec("s4_no_message", "gw=" + gw.dump())
        }

        // s5 observeBookTask：lastOrNull 按插入序；更新既有 key 不改变位置；chapterIndex 过滤
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            mgr.submit(artifact("a1", "b1", "summarize", chapterIndex = 1)) { "one" }
            mgr.submit(artifact("a2", "b1", "summarize", chapterIndex = 2)) { "two" }
            rec("s5_book_selector", "any=" + snap(mgr.observeBookTask("b1", "summarize").read()))
            rec("s5_book_selector", "ch1=" + snap(mgr.observeBookTask("b1", "summarize", 1).read()))
            rec("s5_book_selector", "ch5=" + snap(mgr.observeBookTask("b1", "summarize", 5).read()))
            rec("s5_book_selector", "other-type=" + snap(mgr.observeBookTask("b1", "translate").read()))
            mgr.submit(artifact("a1", "b1", "summarize", chapterIndex = 1)) { "one-again" }
            rec("s5_book_selector", "after-rerun=" + snap(mgr.observeBookTask("b1", "summarize").read()))
        }

        // s6 重试已失败工件：running 快照带旧 errorMessage，成功终态把它清空
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            var mid = ""
            val stale = artifact("t9", "b9", "summarize", status = AiArtifact.STATUS_FAILED, errorMessage = "old-error")
            mgr.submit(stale) {
                mid = snap(mgr.observeTask("t9").read())
                "ok"
            }
            rec("s6_retry_stale", "mid[" + mid + "]")
            rec("s6_retry_stale", "final[" + snap(mgr.observeTask("t9").read()) + "]")
            rec("s6_retry_stale", "gw=" + gw.dump())
        }

        // s7 同一 id 完成后再提交：状态全部重置（reason/tools 归零），工具名去重保持首次出现顺序
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            mgr.submit(artifact("t7", "b7", "summarize")) {
                reportToolCall("a")
                reportToolCall("b")
                reportToolCall("a")
                appendReasoning("1")
                appendReasoning("2")
                "r1"
            }
            rec("s7_reset", "first[" + snap(mgr.observeTask("t7").read()) + "]")
            mgr.submit(artifact("t7", "b7", "summarize")) { "r2" }
            rec("s7_reset", "second[" + snap(mgr.observeTask("t7").read()) + "]")
            rec("s7_reset", "upserts=" + gw.upserts.size)
        }

        // s8 多任务聚合：三个任务互不串味，未知 id 返回 null
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            mgr.submit(artifact("p1", "b1", "summarize", chapterIndex = 0)) { "o1" }
            mgr.submit(artifact("p2", "b1", "translate", chapterIndex = 0)) { "o2" }
            mgr.submit(artifact("p3", "b2", "summarize")) { "o3" }
            rec("s8_aggregate", "p1=" + snap(mgr.observeTask("p1").read()))
            rec("s8_aggregate", "p2=" + snap(mgr.observeTask("p2").read()))
            rec("s8_aggregate", "b2=" + snap(mgr.observeBookTask("b2", "summarize").read()))
            rec("s8_aggregate", "unknown=" + snap(mgr.observeTask("nope").read()))
            rec("s8_aggregate", "upserts=" + gw.upserts.size)
        }

        // s9 取消：CancellationException 不再落库、快照停在 running（含取消前已追加的 reasoning）
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            mgr.submit(artifact("t8", "b8", "summarize", output = "seed")) {
                appendReasoning("pre")
                throw CancellationException("stop")
            }
            rec("s9_cancellation", "final[" + snap(mgr.observeTask("t8").read()) + "]")
            rec("s9_cancellation", "gw=" + gw.dump())
        }

        // s10 边界：空串 output 与空串 message 都不等于 null
        run {
            val gw = FakeGateway()
            val mgr = AiTaskManager(gw)
            mgr.submit(artifact("e1", "", "", output = "")) { "" }
            rec("s10_boundary", "empty[" + snap(mgr.observeTask("e1").read()) + "]")
            rec("s10_boundary", "book=" + snap(mgr.observeBookTask("", "").read()))
            mgr.submit(artifact("e2", "b1", "summarize")) { throw IllegalStateException("") }
            rec("s10_boundary", "empty-msg[" + snap(mgr.observeTask("e2").read()) + "]")
        }

        println(render())
    }
}
