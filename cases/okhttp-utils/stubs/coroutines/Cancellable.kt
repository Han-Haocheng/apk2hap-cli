package kotlinx.coroutines

// 最小替身：同步 continuation。真实 suspendCancellableCoroutine 会真正挂起，
// 这里要求 block 同步回调 resume/resumeWithException（我们的 fake Call.enqueue 正好如此）
interface CancellableContinuation<T> {
    val isActive: Boolean
    fun resume(value: T)
    fun resumeWithException(exception: Throwable)
    fun invokeOnCancellation(handler: (Throwable?) -> Unit)
}

suspend fun <T> suspendCancellableCoroutine(block: (CancellableContinuation<T>) -> Unit): T {
    var value: T? = null
    var error: Throwable? = null
    var done = false
    val continuation = object : CancellableContinuation<T> {
        override val isActive: Boolean get() = !done

        override fun resume(valueIn: T) {
            value = valueIn
            done = true
        }

        override fun resumeWithException(exception: Throwable) {
            error = exception
            done = true
        }

        override fun invokeOnCancellation(handler: (Throwable?) -> Unit) {
        }
    }
    block(continuation)
    if (!done) throw IllegalStateException("stub coroutines: continuation not resumed synchronously")
    error?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return value as T
}
