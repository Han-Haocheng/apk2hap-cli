package io.legado.app.model.cache

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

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

    private fun CacheDownloadState.brief(): String =
        "run=" + isRunning + "|w=" + totalWaiting + "|r=" + totalRunning + "|p=" + totalPaused +
            "|f=" + totalFailure + "|s=" + totalSuccess + "|books=" + books.size

    @JvmStatic
    fun main(args: Array<String>) {
        val store = CacheDownloadStateStore()

        // s1 入队：waiting/running 汇总 + 清空 failureMessage
        store.updateBookQueue("b1", waitingCount = 2, runningIndices = setOf(1))
        rec("s1_enqueue", store.state.brief())
        rec("s1_enqueue", "b1=" + store.bookState("b1")!!.waitingCount + "/" + store.bookState("b1")!!.runningIndices)

        // s2 成功：running 清零、success+1
        store.markSuccess("b1", 1)
        val b1AfterOk = store.bookState("b1")!!
        rec("s2_success", "run=" + b1AfterOk.runningIndices + "|ok=" + b1AfterOk.successCount + "|total=" + store.state.totalSuccess)

        // s3 失败：failedIndices 入集、总数 +1
        store.markFailed("b1", 2)
        rec("s3_failed", "failed=" + store.bookState("b1")!!.failedIndices + "|totalFailure=" + store.state.totalFailure)

        // s4 markBookFailed 后，空队列更新不覆盖 failureMessage
        store.markBookFailed("b1", "boom")
        store.updateBookQueue("b1", waitingCount = 0, runningIndices = emptySet(), pausedIndices = emptySet())
        rec("s4_message_kept", "msg=" + store.bookState("b1")!!.failureMessage + "|totalFailure=" + store.state.totalFailure)

        // s5 clearFailure：failedIndices 移除
        store.clearFailure("b1", 2)
        rec("s5_clear_failure", "failed=" + store.bookState("b1")!!.failedIndices + "|totalFailure=" + store.state.totalFailure)

        // s6 章节进度：fraction 与 progress 表
        store.updateChapterProgress("b1", 0, CacheChapterProgress(CacheChapterProgressPhase.CONTENT, 1, 4))
        val prog = store.bookState("b1")!!.chapterProgress[0]!!
        rec("s6_progress", "phase=" + prog.phase + "|fraction=" + prog.fraction + "|size=" + store.bookState("b1")!!.chapterProgress.size)

        // s7 第二本书：跨书汇总
        store.updateBookQueue("b2", waitingCount = 3, runningIndices = setOf(5, 6))
        rec("s7_two_books", store.state.brief())

        // s8 clearRuntimeState：只保留有 paused/failed/message 的书
        store.markBookFailed("b1", "kept")
        store.clearRuntimeState()
        rec("s8_clear_runtime", "books=" + store.state.books.keys + "|" + store.state.brief())

        // s9 removeBook：移除后重算
        store.removeBook("b1")
        rec("s9_remove_book", "books=" + store.state.books.keys + "|" + store.state.brief())

        // s10 clear：空状态
        store.clear()
        rec("s10_clear", store.state.brief())

        println(render())
    }
}
