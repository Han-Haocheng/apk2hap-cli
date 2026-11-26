package kotlinx.coroutines.sync

import kotlin.coroutines.Continuation
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.Job
import kotlinx.coroutines.OnceContinuation
import kotlinx.coroutines.StubJob
import kotlinx.coroutines.StubLoop

/*
 * 边界替身（stub）：kotlinx.coroutines.sync.Semaphore 的最小确定性替身。
 * 语义约定：许可数用尽时 acquire() 挂起并把 continuation 交给释放方；
 * release() 若有等待者则入队唤醒（与真实库「唤醒发生在释放之后」一致）。
 */
class Semaphore(private val permits: Int) {
    private var available: Int = permits
    private val waiters = ArrayDeque<Continuation<Unit>>()

    suspend fun acquire() {
        if (available > 0) {
            available -= 1
            return
        }
        val job = coroutineContext[Job] as? StubJob
        suspendCoroutine<Unit> { raw ->
            val once = OnceContinuation(raw)
            waiters.addLast(once)
            job?.register(once)
        }
    }

    fun release() {
        if (waiters.isNotEmpty()) {
            val waiter = waiters.removeFirst()
            StubLoop.enqueue { waiter.resumeWith(Result.success(Unit)) }
        } else {
            available += 1
        }
    }
}
