package kotlinx.coroutines

import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext

// 最小替身：withContext 直接在当前线程执行（无真实调度/挂起），Dispatchers 只是占位
interface CoroutineScope

private object SyncScope : CoroutineScope

object Dispatchers {
    val IO: CoroutineContext = EmptyCoroutineContext
    val Default: CoroutineContext = EmptyCoroutineContext
    val Main: CoroutineContext = EmptyCoroutineContext
}

suspend fun <T> withContext(context: CoroutineContext, block: suspend CoroutineScope.() -> T): T =
    block(SyncScope)
