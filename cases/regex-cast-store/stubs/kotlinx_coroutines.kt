package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.intrinsics.COROUTINE_SUSPENDED
import kotlin.coroutines.intrinsics.startCoroutineUninterceptedOrReturn
import kotlin.coroutines.startCoroutine

object Dispatchers {
    val IO: Any = Any()
    val Default: Any = Any()
}

suspend fun <T> withContext(context: Any, block: suspend () -> T): T = block()

private class Done<T> : Continuation<T> {
    var value: T? = null
    override val context = EmptyCoroutineContext
    @Suppress("UNCHECKED_CAST")
    override fun resumeWith(result: Result<T>) { value = result.getOrThrow() }
}

@Suppress("UNCHECKED_CAST")
fun <T> runBlocking(block: suspend () -> T): T {
    val done = Done<T>()
    val immediate = block.startCoroutineUninterceptedOrReturn(done)
    if (immediate === COROUTINE_SUSPENDED) return done.value as T
    return immediate as T
}
