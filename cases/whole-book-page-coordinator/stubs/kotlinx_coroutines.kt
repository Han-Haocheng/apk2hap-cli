package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 最小替身：把协程调度折叠成**同步执行**，让 golden 可确定重放。
 *
 * 语义约定：
 * - `scope.launch(d) { ... }`：立刻在当前线程跑完 block 再返回已完成的 Job（不切线程、不排队）；
 * - `withContext(d) { ... }`：直接执行 block；
 * - `ensureActive()`：空实现（没有取消点）；
 * - `CompletableDeferred.await()`：只在已完成时返回，未完成直接抛错（fail-closed，不假装挂起）；
 * - `invokeOnCompletion`：Job 已完成则立刻回调，否则登记。
 */
interface CoroutineDispatcher {
    val name: String
}

private object DefaultDispatcher : CoroutineDispatcher {
    override val name: String = "Default"
}

private object IoDispatcher : CoroutineDispatcher {
    override val name: String = "IO"
}

private object MainDispatcher : CoroutineDispatcher {
    override val name: String = "Main"
}

object Dispatchers {
    val Default: CoroutineDispatcher = DefaultDispatcher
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

class CoroutineScope(val coroutineContext: CoroutineDispatcher = Dispatchers.Default)

fun CoroutineScope.launch(
    dispatcher: CoroutineDispatcher = Dispatchers.Default,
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

fun CoroutineScope.ensureActive() {
}

suspend fun <T> withContext(dispatcher: CoroutineDispatcher, block: suspend CoroutineScope.() -> T): T =
    CoroutineScope(dispatcher).block()

class CompletableDeferred<T> {
    private var completed = false
    private var stored: T? = null

    constructor()

    /** 对应上游工厂 `CompletableDeferred(value)`：以已完成态创建。 */
    constructor(value: T) {
        completed = true
        stored = value
    }

    fun complete(value: T): Boolean {
        if (completed) return false
        completed = true
        stored = value
        return true
    }

    @Suppress("UNCHECKED_CAST")
    suspend fun await(): T {
        check(completed) { "stub CompletableDeferred.await() called before complete()" }
        return stored as T
    }
}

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
