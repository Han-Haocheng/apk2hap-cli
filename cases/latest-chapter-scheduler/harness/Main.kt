package io.legado.app.model

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.runBlocking
import kotlin.coroutines.cancellation.CancellationException

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, row: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(row)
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

    private fun stateOf(sch: LatestChapterTaskScheduler<String>, key: String): String {
        val s = sch.stateOf(key)
        return "run=" + s.running + "|pending=" + s.pending
    }

    private fun flags(d: Deferred<Unit>): String =
        "completed=" + d.isCompleted + "|cancelled=" + d.isCancelled

    private fun outcome(d: Deferred<Unit>): String {
        if (!d.isCompleted) return "pending"
        return try {
            runBlocking { d.await() }
            "ok"
        } catch (error: CancellationException) {
            "cancelled"
        } catch (error: Throwable) {
            "error:" + error::class.simpleName + ":" + (error.message ?: "")
        }
    }

    @JvmStatic
    fun main(args: Array<String>) {
        // s1: 空闲时提交，block 同步完成 → 状态回落、完成值 ok
        val sch1 = LatestChapterTaskScheduler<String>(CoroutineScope())
        var log1 = ""
        val d1 = sch1.submit("a") { log1 += "a" }
        rec("s1_sync_complete", "state=" + stateOf(sch1, "a") + "|" + flags(d1) + "|outcome=" + outcome(d1) + "|log=" + log1)

        // s2: block 挂起 → running；完成 gate 后回落
        val sch2 = LatestChapterTaskScheduler<String>(CoroutineScope())
        val g2 = CompletableDeferred<Unit>()
        var log2 = ""
        val d2 = sch2.submit("a") { log2 += "a1"; g2.await(); log2 += "a1x" }
        rec("s2_running_suspended", "state=" + stateOf(sch2, "a") + "|" + flags(d2) + "|log=" + log2)
        g2.complete(Unit)
        rec("s2_running_suspended", "state=" + stateOf(sch2, "a") + "|outcome=" + outcome(d2) + "|log=" + log2)

        // s3: 运行中再提交 → pending；重复提交替换 pending 并取消旧 deferred；gate 完成后自动接续
        val sch3 = LatestChapterTaskScheduler<String>(CoroutineScope())
        val g3 = CompletableDeferred<Unit>()
        var log3 = ""
        val da = sch3.submit("k") { log3 += "k1"; g3.await() }
        val db = sch3.submit("k") { log3 += "k2" }
        val dc = sch3.submit("k") { log3 += "k3" }
        rec("s3_pending_replace", "state=" + stateOf(sch3, "k") + "|run=" + flags(da) + "|old=" + flags(db) + "|new=" + flags(dc) + "|log=" + log3)
        g3.complete(Unit)
        rec("s3_pending_replace", "state=" + stateOf(sch3, "k") + "|run=" + outcome(da) + "|old=" + outcome(db) + "|new=" + outcome(dc) + "|log=" + log3)

        // s4: cancel(key) 移除条目、取消 pending 与 running；重复 cancel 幂等
        val sch4 = LatestChapterTaskScheduler<String>(CoroutineScope())
        val g4 = CompletableDeferred<Unit>()
        var log4 = ""
        val dr = sch4.submit("c") { log4 += "c1"; g4.await(); log4 += "c1x" }
        val dp = sch4.submit("c") { log4 += "c2" }
        rec("s4_cancel_key", "before=" + stateOf(sch4, "c") + "|run=" + flags(dr) + "|pending=" + flags(dp))
        sch4.cancel("c")
        rec("s4_cancel_key", "after=" + stateOf(sch4, "c") + "|run=" + outcome(dr) + "|pending=" + outcome(dp) + "|log=" + log4)
        sch4.cancel("missing")
        rec("s4_cancel_key", "missing=" + stateOf(sch4, "missing") + "|again=" + stateOf(sch4, "c"))

        // s5: cancelIf 只取消命中 key，其余继续运行
        val sch5 = LatestChapterTaskScheduler<String>(CoroutineScope())
        val g5a = CompletableDeferred<Unit>()
        val g5b = CompletableDeferred<Unit>()
        var log5 = ""
        val d5a = sch5.submit("a1") { log5 += "a1;"; g5a.await() }
        val d5b = sch5.submit("a2") { log5 += "a2;"; g5b.await() }
        val g5c = CompletableDeferred<Unit>()
        val d5c = sch5.submit("b1") { log5 += "b1;"; g5c.await(); log5 += "b1x;" }
        sch5.cancelIf { it.startsWith("a") }
        rec("s5_cancelif", "a1=" + stateOf(sch5, "a1") + "|a2=" + stateOf(sch5, "a2") + "|b1=" + stateOf(sch5, "b1"))
        g5c.complete(Unit)
        rec("s5_cancelif", "a1=" + outcome(d5a) + "|a2=" + outcome(d5b) + "|b1=" + outcome(d5c) + "|b1state=" + stateOf(sch5, "b1") + "|log=" + log5)

        // s6: 运行中抛异常 → completeExceptionally + onError，条目清理
        var errors6 = ""
        val sch6 = LatestChapterTaskScheduler<String>(
            scope = CoroutineScope(),
            onError = { key, error -> errors6 += key + ":" + (error.message ?: "") }
        )
        val d6 = sch6.submit("e") { throw IllegalStateException("boom") }
        rec("s6_error_sync", "state=" + stateOf(sch6, "e") + "|" + flags(d6) + "|outcome=" + outcome(d6) + "|errors=" + errors6)

        // s7: pending 被提升后抛异常 → 第二次 onError
        var errors7 = ""
        val sch7 = LatestChapterTaskScheduler<String>(
            scope = CoroutineScope(),
            onError = { key, error -> errors7 += key + ":" + (error.message ?: "") }
        )
        val g7 = CompletableDeferred<Unit>()
        var log7 = ""
        val d71 = sch7.submit("p") { log7 += "p1"; g7.await() }
        val d72 = sch7.submit("p") { throw RuntimeException("late") }
        g7.complete(Unit)
        rec("s7_error_pending", "state=" + stateOf(sch7, "p") + "|first=" + outcome(d71) + "|second=" + outcome(d72) + "|errors=" + errors7 + "|log=" + log7)

        // s8: 成功路径不触发 onError
        var errors8 = ""
        val sch8 = LatestChapterTaskScheduler<String>(
            scope = CoroutineScope(),
            onError = { key, _ -> errors8 += key }
        )
        val d81 = sch8.submit("ok") { }
        val d82 = sch8.submit("ok") { }
        rec("s8_success_no_error", "e1=" + outcome(d81) + "|e2=" + outcome(d82) + "|errors=" + errors8 + "|state=" + stateOf(sch8, "ok"))

        // s9: block 内重入 submit（同一把锁），内层任务独立完成
        val sch9 = LatestChapterTaskScheduler<String>(CoroutineScope())
        var log9 = ""
        val d9 = sch9.submit("r") {
            log9 += "r-start;"
            val inner = sch9.submit("x") { log9 += "x-run;" }
            log9 += "inner=" + outcome(inner) + ";"
            log9 += "xstate=" + stateOf(sch9, "x") + ";"
        }
        rec("s9_reentrant", "state=" + stateOf(sch9, "r") + "|" + flags(d9) + "|outcome=" + outcome(d9) + "|log=" + log9)

        // s10: cancelAll 清空所有 key；gate 完成不再恢复
        val sch10 = LatestChapterTaskScheduler<String>(CoroutineScope())
        val g10a = CompletableDeferred<Unit>()
        val g10b = CompletableDeferred<Unit>()
        var log10 = ""
        val d10a = sch10.submit("a") { log10 += "a;"; g10a.await() }
        val d10b = sch10.submit("b") { log10 += "b;"; g10b.await() }
        rec("s10_cancelall", "a=" + stateOf(sch10, "a") + "|b=" + stateOf(sch10, "b") + "|log=" + log10)
        sch10.cancelAll()
        rec("s10_cancelall", "a=" + outcome(d10a) + "|b=" + outcome(d10b) + "|aState=" + stateOf(sch10, "a") + "|bState=" + stateOf(sch10, "b") + "|log=" + log10)
        g10a.complete(Unit)
        rec("s10_cancelall", "afterGate=" + stateOf(sch10, "a") + "|log=" + log10)

        println(render())
    }
}
