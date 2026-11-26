package io.legado.app.help.coroutine

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.StubLoop
import kotlinx.coroutines.advanceTimeBy
import kotlinx.coroutines.drain
import kotlinx.coroutines.sync.Semaphore

/**
 * 确定性场景夹具：12 个场景，只依赖闭包源码 + 边界替身（stubs/），
 * 不读时间戳/随机数/绝对路径。每个场景走一次"建链 → drain → 记录"。
 */
object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()
    private val trace = ArrayList<String>()

    private fun rec(scenario: String, text: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(text)
    }

    private fun mark(text: String) {
        trace.add(text)
    }

    private fun traceText(): String = trace.joinToString(",")

    private fun text(value: Any?): String = if (value == null) "null" else value.toString()

    private fun queued(): Int = StubLoop.pending()

    private fun kindOf(error: Throwable?): String = when {
        error == null -> "none"
        error is ActivelyCancelException -> "actively"
        error is CancellationException -> "cancelled"
        else -> "error:" + text(error.message)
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
        for ((name, rows) in scenarios) {
            if (!first) builder.append(',')
            first = false
            builder.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { index, row ->
                if (index > 0) builder.append(',')
                builder.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            builder.append("]}")
        }
        builder.append(']')
        return builder.toString()
    }

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 正常链：start → body → success → finally
        val c1 = Coroutine.async<Int> {
            mark("body")
            21 * 2
        }.onStart { mark("start") }
            .onSuccess { value -> mark("success:" + text(value)) }
            .onError { error -> mark("error:" + text(error.message)) }
            .onFinally { mark("finally") }
        drain()
        rec("s1_success_chain", "trace=" + traceText())
        rec("s1_success_chain", "active=" + c1.isActive + "|completed=" + c1.isCompleted + "|cancelled=" + c1.isCancelled)
        trace.clear()

        // s2 异常链：body 抛出 → error → finally，success 不执行
        val c2 = Coroutine.async<Int> {
            mark("body")
            throw IllegalStateException("boom")
        }.onSuccess { _ -> mark("success") }
            .onError { error -> mark("error:" + text(error.message)) }
            .onFinally { mark("finally") }
        drain()
        rec("s2_error_chain", "trace=" + traceText())
        rec("s2_error_chain", "completed=" + c2.isCompleted + "|cancelled=" + c2.isCancelled + "|active=" + c2.isActive)
        trace.clear()

        // s3 onErrorReturn(值)：成功回调拿返回值，错误回调被吞掉
        Coroutine.async<Int> {
            mark("body")
            throw IllegalStateException("boom")
        }.onErrorReturn { 7 }
            .onSuccess { value -> mark("success:" + text(value)) }
            .onError { error -> mark("error:" + text(error.message)) }
            .onFinally { mark("finally") }
        drain()
        rec("s3_error_return_value", "trace=" + traceText())
        trace.clear()

        // s4 onErrorReturn(null)：值判定为 null 时不算消费，错误回调照常执行
        val nullValue: Int? = null
        Coroutine.async<Int> {
            mark("body")
            throw IllegalStateException("boom")
        }.onErrorReturn(nullValue)
            .onSuccess { value -> mark("success:" + text(value)) }
            .onError { error -> mark("error:" + text(error.message)) }
            .onFinally { mark("finally") }
        drain()
        rec("s4_error_return_null", "trace=" + traceText())
        trace.clear()

        // s5 timeout 命中：虚拟时钟越过截止点，从挂起点抛超时
        var error5: Throwable? = null
        Coroutine.async<Int> {
            mark("body")
            advanceTimeBy(500)
            1
        }.timeout(300)
            .onSuccess { value -> mark("success:" + text(value)) }
            .onError { error -> error5 = error; mark("error:" + text(error.message)) }
            .onFinally { mark("finally") }
        drain()
        rec("s5_timeout_hit", "trace=" + traceText())
        rec("s5_timeout_hit", "kind=" + kindOf(error5))
        trace.clear()

        // s6 timeout 未命中：正常成功
        Coroutine.async<Int> {
            mark("body")
            advanceTimeBy(200)
            5
        }.timeout(1000)
            .onSuccess { value -> mark("success:" + text(value)) }
            .onFinally { mark("finally") }
        drain()
        rec("s6_timeout_ok", "trace=" + traceText())
        trace.clear()

        // s7 信号量 1 许可：第二个协程等第一个释放
        val semaphore = Semaphore(1)
        Coroutine.async<Int>(semaphore = semaphore) {
            mark("a.in")
            advanceTimeBy(5)
            mark("a.out")
            1
        }.onSuccess { _ -> mark("a.done") }
        Coroutine.async<Int>(semaphore = semaphore) {
            mark("b.in")
            2
        }.onSuccess { _ -> mark("b.done") }
        drain()
        rec("s7_semaphore_serial", "trace=" + traceText())
        trace.clear()

        // s8 父作用域取消：子协程以普通 CancellationException 结束 → onCancel 走 invokeOnCompletion 分支
        val parentJob = Job()
        val parentScope = CoroutineScope(parentJob)
        val c8 = Coroutine.async<Int>(scope = parentScope) {
            mark("body")
            advanceTimeBy(10)
            1
        }.onCancel { mark("cancel") }
            .onFinally { mark("finally") }
            .onError { error -> mark("error:" + text(error.message)) }
        var cause8 = "none"
        c8.invokeOnCompletion { cause -> cause8 = kindOf(cause) }
        drain(1)
        rec("s8_parent_cancel", "before=" + traceText() + "|queued=" + queued())
        parentJob.cancel()
        drain()
        rec(
            "s8_parent_cancel",
            "trace=" + traceText() + "|cause=" + cause8 + "|cancelled=" + c8.isCancelled + "|completed=" + c8.isCompleted
        )
        trace.clear()

        // s9 主动取消：ActivelyCancelException 被 invokeOnCompletion 分支过滤，只有直派的分支执行
        val c9 = Coroutine.async<Int> {
            mark("body")
            advanceTimeBy(10)
            1
        }.onCancel { mark("cancel") }
            .onFinally { mark("finally") }
            .onError { error -> mark("error:" + text(error.message)) }
        var cause9 = "none"
        c9.invokeOnCompletion { cause -> cause9 = kindOf(cause) }
        drain(1)
        c9.cancel()
        drain()
        rec(
            "s9_actively_cancel",
            "trace=" + traceText() + "|cause=" + cause9 + "|cancelled=" + c9.isCancelled + "|completed=" + c9.isCompleted
        )
        trace.clear()

        // s10 LAZY 启动状态：未 start 前 active=true/completed=false，start 后入队再推进
        val c10 = Coroutine.async<Int>(start = CoroutineStart.LAZY) {
            mark("body")
            9
        }.onSuccess { value -> mark("success:" + text(value)) }
        rec(
            "s10_lazy_start",
            "before=active:" + c10.isActive + "|completed:" + c10.isCompleted +
                "|cancelled:" + c10.isCancelled + "|queued:" + queued()
        )
        c10.start()
        rec("s10_lazy_start", "afterStart=queued:" + queued())
        drain()
        rec("s10_lazy_start", "trace=" + traceText() + "|completed:" + c10.isCompleted + "|active:" + c10.isActive)
        trace.clear()

        // s11 未启动即取消：协程体不执行，onFinally 不执行，onCancel 直派执行
        val c11 = Coroutine.async<Int>(start = CoroutineStart.LAZY) {
            mark("body")
            1
        }.onCancel { mark("cancel") }
            .onFinally { mark("finally") }
        c11.cancel()
        drain()
        rec(
            "s11_cancel_before_start",
            "trace=" + traceText() + "|cancelled=" + c11.isCancelled + "|completed=" + c11.isCompleted
        )
        trace.clear()

        // s12 回调带上下文：dispatch 走 withContext 分支；链式方法返回同一实例
        val c12 = Coroutine.async<Int> { 3 }
        val chained = c12.timeout(50L)
            .onSuccess(Dispatchers.IO) { value -> mark("success:" + text(value)) }
            .onError { error -> mark("error:" + text(error.message)) }
            .onFinally(Dispatchers.IO) { mark("finally") }
        drain()
        rec("s12_callback_context", "trace=" + traceText() + "|same=" + (chained === c12))
        trace.clear()

        println(render())
    }
}
