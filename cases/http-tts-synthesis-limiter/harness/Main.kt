package io.legado.app.help.readaloud.playback

import java.io.Closeable
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine
import kotlinx.coroutines.flow.FlowScheduler

/**
 * HttpTtsSynthesisLimiter 的确定性 harness（9 个场景）。
 *
 * 约定：每个 acquire 是一条独立协程（startCoroutine），挂起后由 FlowScheduler.pump() 手动推进；
 * 只输出「任务结果 / 挂起数 / 恢复次数 / 异常种类」这类与实现无关的事实，
 * 不含时间戳、绝对路径或线程调度噪声。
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

    private class Task(val sourceId: String, val limit: Int) {
        var lease: Closeable? = null
        var error: Throwable? = null
        var finished = false
    }

    private fun spawn(limiter: HttpTtsSynthesisLimiter, sourceId: String, limit: Int): Task {
        val task = Task(sourceId, limit)
        val block: suspend () -> Unit = {
            task.lease = limiter.acquire(sourceId, limit)
        }
        block.startCoroutine(object : Continuation<Unit> {
            override val context = EmptyCoroutineContext

            override fun resumeWith(result: Result<Unit>) {
                task.error = result.exceptionOrNull()
                task.finished = true
            }
        })
        return task
    }

    private fun state(task: Task): String = when {
        !task.finished -> "pending"
        task.error != null -> "threw:" + task.error!!.javaClass.simpleName
        else -> "lease"
    }

    private fun states(vararg tasks: Task): String = tasks.joinToString("|") { state(it) }

    @JvmStatic
    fun main(args: Array<String>) {
        // s1：拿满配额 → 第三个挂起；释放一个后挂起的拿到配额；全部释放后新请求可立即拿到。
        val limiter1 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val a1 = spawn(limiter1, "s", 2)
        val a2 = spawn(limiter1, "s", 2)
        val a3 = spawn(limiter1, "s", 2)
        rec("s1_take_and_release", "initial=" + states(a1, a2, a3))
        a1.lease!!.close()
        val resumed1 = FlowScheduler.pump()
        rec("s1_take_and_release", "after_release=" + states(a1, a2, a3) + "|resumed=" + resumed1)
        a2.lease!!.close()
        a3.lease!!.close()
        FlowScheduler.pump()
        val a4 = spawn(limiter1, "s", 2)
        rec("s1_take_and_release", "after_all_closed=" + states(a4) + "|pending=" + FlowScheduler.pendingWaiterCount())

        // s2：limit 下界钳制（0 与负数都当 1）。
        val limiter2 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val z1 = spawn(limiter2, "zero", 0)
        val z2 = spawn(limiter2, "zero", 0)
        val n1 = spawn(limiter2, "negative", -5)
        val n2 = spawn(limiter2, "negative", -5)
        rec("s2_clamp_low", "zero=" + states(z1, z2) + "|negative=" + states(n1, n2))

        // s3：limit 上界钳制（99 当 8）。
        val limiter3 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val high = (1..9).map { spawn(limiter3, "high", 99) }
        rec("s3_clamp_high", "first8=" + states(*high.take(8).toTypedArray()) + "|ninth=" + state(high[8]))

        // s4：不同 sourceId 各算各的配额，互不阻塞。
        val limiter4 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val x1 = spawn(limiter4, "x", 1)
        val y1 = spawn(limiter4, "y", 1)
        val x2 = spawn(limiter4, "x", 1)
        val y2 = spawn(limiter4, "y", 1)
        rec("s4_sources_isolated", "x=" + states(x1, x2) + "|y=" + states(y1, y2))

        // s5：窗口是"响应流被消费/关闭"才释放；释放后旧 waiter 先拿到，新请求仍要等。
        val limiter5 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val w1 = spawn(limiter5, "w", 1)
        val w2 = spawn(limiter5, "w", 1)
        val beforeWindow = FlowScheduler.pendingWaiterCount()
        w1.lease!!.close()
        val resumed5 = FlowScheduler.pump()
        val w3 = spawn(limiter5, "w", 1)
        rec("s5_window_after_release", "before=" + beforeWindow + "|after_release=" + states(w2, w3) + "|resumed=" + resumed5)

        // s6：Closeable 关闭幂等——重复 close 只释放一次配额。
        val limiter6 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val d1 = spawn(limiter6, "d", 2)
        val d2 = spawn(limiter6, "d", 2)
        val d3 = spawn(limiter6, "d", 2)
        d1.lease!!.close()
        d1.lease!!.close()
        val resumed6 = FlowScheduler.pump()
        val d4 = spawn(limiter6, "d", 2)
        rec("s6_double_close", "d3=" + state(d3) + "|d4=" + state(d4) + "|resumed=" + resumed6)

        // s7：一次释放只让一个 waiter 拿到配额（limit=2，三个等在门口）。
        val limiter7 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val h1 = spawn(limiter7, "p", 2)
        val h2 = spawn(limiter7, "p", 2)
        val p1 = spawn(limiter7, "p", 2)
        val p2 = spawn(limiter7, "p", 2)
        val p3 = spawn(limiter7, "p", 2)
        h1.lease!!.close()
        val resumed7a = FlowScheduler.pump()
        rec("s7_partial_release", "first_wake=" + states(p1, p2, p3) + "|resumed=" + resumed7a)
        h2.lease!!.close()
        val resumed7b = FlowScheduler.pump()
        rec("s7_partial_release", "second_wake=" + states(p1, p2, p3) + "|resumed=" + resumed7b + "|pending=" + FlowScheduler.pendingWaiterCount())

        // s8：取消路径——挂起中的 waiter 被取消，不影响已持有配额；释放后新请求正常。
        val limiter8 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val c1 = spawn(limiter8, "c", 1)
        val c2 = spawn(limiter8, "c", 1)
        val cancelled = FlowScheduler.cancelPending()
        c1.lease!!.close()
        FlowScheduler.pump()
        val c3 = spawn(limiter8, "c", 1)
        rec("s8_cancel_waiter", "c2=" + state(c2) + "|cancelled=" + cancelled + "|c3=" + state(c3) + "|pending=" + FlowScheduler.pendingWaiterCount())

        // s9：异常/丢弃路径——调用方拿到配额后不关闭，配额不会自动回收（本实现无超时/无泄漏回收）。
        val limiter9 = HttpTtsSynthesisLimiter()
        FlowScheduler.reset()
        val e1 = spawn(limiter9, "e", 1)
        val e2 = spawn(limiter9, "e", 1)
        val other = spawn(limiter9, "other", 1)
        rec("s9_dropped_lease", "dropped=" + states(e1, e2) + "|other=" + state(other) + "|pending=" + FlowScheduler.pendingWaiterCount())

        println(render())
    }
}
