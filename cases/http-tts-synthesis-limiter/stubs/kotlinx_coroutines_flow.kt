package kotlinx.coroutines.flow

import java.util.ArrayDeque
import kotlin.coroutines.Continuation
import kotlin.coroutines.intrinsics.COROUTINE_SUSPENDED
import kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * apk2hap 边界替身：只提供 HttpTtsSynthesisLimiter 用到的 MutableStateFlow.value 与 first{}。
 *
 * 语义边界：
 *  - 真实 StateFlow 是"当前值 + 并发唤醒"，没有公平性，且唤醒由调度器决定；
 *    这里换成**单线程 FIFO 手动泵**：值变化不主动唤醒，改由 harness 调 FlowScheduler.pump()
 *    按注册顺序逐个恢复，因此可复现、可断言。
 *  - 真实协程取消由 coroutineScope 传播；这里用 FlowScheduler.cancelPending() 显式模拟，
 *    以 CancellationSignalException 恢复挂起的 continuation。
 */
class MutableStateFlow<T>(initial: T) {
    private var current: T = initial

    var value: T
        get() = current
        set(newValue) {
            current = newValue
        }
}

class CancellationSignalException : RuntimeException("synthesis limiter waiter cancelled")

object FlowScheduler {
    private class Waiter(
        val matches: () -> Boolean,
        val resolve: () -> Any?,
        val continuation: Continuation<Any?>,
    )

    private val waiters = mutableListOf<Waiter>()

    fun <T> register(owner: MutableStateFlow<T>, predicate: (T) -> Boolean, continuation: Continuation<T>) {
        waiters.add(
            Waiter(
                matches = { predicate(owner.value) },
                resolve = { owner.value },
                continuation = continuation as Continuation<Any?>,
            ),
        )
    }

    /** 当前仍挂起的 waiter 数（harness 断言用）。 */
    fun pendingWaiterCount(): Int = waiters.size

    /** 按注册顺序恢复所有"条件已满足"的 waiter，返回恢复次数。恢复是同步的，可嵌套注册。 */
    fun pump(): Int {
        var resumed = 0
        while (true) {
            var picked = -1
            for (index in waiters.indices) {
                if (waiters[index].matches()) {
                    picked = index
                    break
                }
            }
            if (picked < 0) break
            val waiter = waiters.removeAt(picked)
            resumed++
            waiter.continuation.resume(waiter.resolve())
        }
        return resumed
    }

    /** 模拟协程取消：把全部挂起 waiter 以 CancellationSignalException 恢复，返回次数。 */
    fun cancelPending(): Int {
        val snapshot = waiters.toList()
        waiters.clear()
        for (waiter in snapshot) {
            waiter.continuation.resumeWithException(CancellationSignalException())
        }
        return snapshot.size
    }

    /** harness 隔离用：丢弃全部挂起 waiter（不恢复）。 */
    fun reset() {
        waiters.clear()
    }
}

suspend fun <T> MutableStateFlow<T>.first(predicate: (T) -> Boolean): T {
    if (predicate(value)) return value
    return suspendCoroutineUninterceptedOrReturn { continuation ->
        FlowScheduler.register(this, predicate, continuation)
        COROUTINE_SUSPENDED
    }
}
