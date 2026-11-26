package io.legado.app.help.coroutine

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.sync.Semaphore
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine
import kotlin.coroutines.CoroutineContext

// 最小替身：真实 Coroutine 是带链式回调的协程包装；这里把 block 存起来，
// startNow() 同步执行一次（DEFAULT 创建时立即执行，LAZY 留给调用方触发）
class Coroutine<T>(
    val scope: CoroutineScope,
    val context: CoroutineContext,
    val startOption: CoroutineStart,
    val executeContext: CoroutineContext,
    val semaphore: Semaphore?,
    private val block: suspend CoroutineScope.() -> T,
) {
    var result: T? = null
    var failure: Throwable? = null
    var executed: Boolean = false

    fun startNow() {
        if (executed) return
        executed = true
        val body: suspend () -> Unit = {
            try {
                result = block(scope)
            } catch (t: Throwable) {
                failure = t
            }
        }
        body.startCoroutine(object : Continuation<Unit> {
            override val context: CoroutineContext = EmptyCoroutineContext
            override fun resumeWith(res: Result<Unit>) {
                res.exceptionOrNull()?.let { failure = it }
            }
        })
    }

    companion object {
        val created: MutableList<Coroutine<*>> = mutableListOf()

        fun reset() {
            created.clear()
        }

        fun <T> async(
            scope: CoroutineScope,
            context: CoroutineContext,
            start: CoroutineStart,
            executeContext: CoroutineContext,
            semaphore: Semaphore? = null,
            block: suspend CoroutineScope.() -> T,
        ): Coroutine<T> {
            val coroutine = Coroutine(scope, context, start, executeContext, semaphore, block)
            created.add(coroutine)
            if (start != CoroutineStart.LAZY) coroutine.startNow()
            return coroutine
        }
    }
}
