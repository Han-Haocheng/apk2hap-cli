package kotlinx.coroutines

import kotlin.coroutines.CoroutineContext

/** 边界替身：闭包只用 Dispatchers.IO 与 withContext；替身直接在当前线程执行块（不建模调度/挂起）。 */
object Dispatchers {
    val IO: CoroutineContext = kotlin.coroutines.EmptyCoroutineContext
    val Default: CoroutineContext = kotlin.coroutines.EmptyCoroutineContext
    val Main: CoroutineContext = kotlin.coroutines.EmptyCoroutineContext
}

suspend fun <T> withContext(context: CoroutineContext, block: suspend () -> T): T = block()
