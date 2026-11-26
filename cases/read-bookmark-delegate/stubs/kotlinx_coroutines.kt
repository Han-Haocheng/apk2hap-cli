package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/** 最小替身：调度折叠成同步执行。 */
@RequiresOptIn(level = RequiresOptIn.Level.WARNING)
annotation class ExperimentalCoroutinesApi

interface CoroutineDispatcher {
    val name: String
}

private object IoDispatcher : CoroutineDispatcher {
    override val name: String = "IO"
}

private object MainDispatcher : CoroutineDispatcher {
    override val name: String = "Main"
}

object Dispatchers {
    val IO: CoroutineDispatcher = IoDispatcher
    val Main: CoroutineDispatcher = MainDispatcher
}

class Job {
    var isActive: Boolean = true
        private set

    private var completed = false
    private var onCompletion: (() -> Unit)? = null

    fun cancel() {
        completed = true
        isActive = false
        onCompletion = null
    }

    fun invokeOnCompletion(handler: () -> Unit) {
        if (completed) handler() else onCompletion = handler
    }

    internal fun complete() {
        if (completed) return
        completed = true
        isActive = false
        val handler = onCompletion
        onCompletion = null
        handler?.invoke()
    }
}

class CoroutineScope(val coroutineContext: CoroutineDispatcher = Dispatchers.IO)

fun CoroutineScope.launch(
    dispatcher: CoroutineDispatcher = coroutineContext,
    block: suspend CoroutineScope.() -> Unit,
): Job {
    val job = Job()
    var failure: Throwable? = null
    block.startCoroutine(this, Continuation(EmptyCoroutineContext) { result ->
        failure = result.exceptionOrNull()
    })
    job.complete()
    failure?.let { throw it }
    return job
}

suspend fun <T> withContext(dispatcher: CoroutineDispatcher, block: suspend CoroutineScope.() -> T): T =
    CoroutineScope(dispatcher).block()

fun <T> runBlocking(block: suspend CoroutineScope.() -> T): T {
    var outcome: Any? = null
    var failure: Throwable? = null
    block.startCoroutine(CoroutineScope(Dispatchers.Main), Continuation(EmptyCoroutineContext) { result ->
        result.onSuccess { outcome = it }
        result.onFailure { failure = it }
    })
    failure?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return outcome as T
}
