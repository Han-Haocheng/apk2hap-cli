package kotlinx.coroutines

import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.cancellation.CancellationException

/**
 * 最小替身：harness 手动翻转 cancellation 开关来模拟 Job 取消。
 * 真实 kotlinx.coroutines 的 ensureActive() 读的是 CoroutineContext 里的 Job 状态。
 */
object CancellationHook {
    var cancelled: Boolean = false
}

fun currentCoroutineContext(): CoroutineContext = EmptyCoroutineContext

fun CoroutineContext.ensureActive() {
    if (CancellationHook.cancelled) throw CancellationException("harness cancellation")
}
