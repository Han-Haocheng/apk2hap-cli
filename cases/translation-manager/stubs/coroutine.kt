package io.legado.app.help.coroutine

import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 边界替身：闭包只用 Coroutine.async { }。
 * 替身不建协程作用域，只把块排队；harness 用 drain() 在当前线程同步跑完（块内不真挂起）。
 */
object Coroutine {
    private val queue = ArrayList<suspend () -> Unit>()

    var asyncCalls: Int = 0
        private set

    fun async(block: suspend () -> Unit) {
        asyncCalls += 1
        queue.add(block)
    }

    fun drain(): Int {
        var ran = 0
        while (queue.isNotEmpty()) {
            val next = queue.removeAt(0)
            var done = false
            val completion = Continuation<Unit>(EmptyCoroutineContext) { done = true }
            next.startCoroutine(completion)
            ran += 1
            check(done) { "coroutine stub: 块在无调度器下挂起" }
        }
        return ran
    }

    fun reset() {
        queue.clear()
        asyncCalls = 0
    }
}
