package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.intrinsics.COROUTINE_SUSPENDED
import kotlin.coroutines.intrinsics.startCoroutineUninterceptedOrReturn
import kotlin.coroutines.suspendCoroutine

interface CoroutineScope {
    val coroutineContext: CoroutineContext
}

class SimpleCoroutineScope(override val coroutineContext: CoroutineContext) : CoroutineScope

fun CoroutineScope(context: CoroutineContext = EmptyCoroutineContext): CoroutineScope =
    SimpleCoroutineScope(context)

object Dispatchers {
    val IO: CoroutineContext = EmptyCoroutineContext
    val Default: CoroutineContext = EmptyCoroutineContext
}

enum class CoroutineStart { DEFAULT, LAZY }

interface Job {
    val isActive: Boolean
    val isCompleted: Boolean
    val isCancelled: Boolean
    fun start(): Boolean
    fun cancel(cause: Throwable? = null): Boolean
}

interface Deferred<out T> : Job {
    suspend fun await(): T
}

internal object StubRuntime {
    var currentJob: StubJob? = null
}

class StubJob(
    private val owner: CoroutineScope,
    private val body: suspend CoroutineScope.() -> Unit,
) : Job {
    private var state: Int = 0
    private var started: Boolean = false
    private val waiters = ArrayList<Continuation<*>>()

    override val isActive: Boolean
        get() = state == 0 || state == 1
    override val isCompleted: Boolean
        get() = state == 2 || state == 3
    override val isCancelled: Boolean
        get() = state == 3

    override fun start(): Boolean {
        if (started) return false
        startInternal()
        return true
    }

    internal fun register(continuation: Continuation<*>) {
        if (state == 0 || state == 1) {
            waiters.add(continuation)
        }
    }

    internal fun startInternal() {
        if (started) return
        started = true
        state = 1
        val completion = object : Continuation<Unit> {
            override val context: CoroutineContext = EmptyCoroutineContext
            override fun resumeWith(result: Result<Unit>) {
                val error = result.exceptionOrNull()
                if (error is CancellationException) {
                    state = 3
                } else {
                    state = 2
                }
            }
        }
        val previous = StubRuntime.currentJob
        StubRuntime.currentJob = this
        try {
            val immediate = body.startCoroutineUninterceptedOrReturn(owner, completion)
            if (immediate !== COROUTINE_SUSPENDED) {
                state = 2
            }
        } catch (error: Throwable) {
            state = if (error is CancellationException) 3 else 2
        } finally {
            StubRuntime.currentJob = previous
        }
    }

    override fun cancel(cause: Throwable?): Boolean {
        if (state == 2 || state == 3) return false
        val error = cause as? CancellationException
            ?: CancellationException(cause?.message ?: "Job was cancelled")
        if (state == 0) {
            state = 3
            return true
        }
        state = 3
        val pending = ArrayList(waiters)
        waiters.clear()
        for (continuation in pending) {
            val previous = StubRuntime.currentJob
            StubRuntime.currentJob = this
            try {
                continuation.resumeWith(Result.failure(error))
            } finally {
                StubRuntime.currentJob = previous
            }
        }
        return true
    }
}

fun CoroutineScope.launch(
    context: CoroutineContext = EmptyCoroutineContext,
    start: CoroutineStart = CoroutineStart.DEFAULT,
    block: suspend CoroutineScope.() -> Unit,
): Job {
    val job = StubJob(this, block)
    if (start != CoroutineStart.LAZY) {
        job.start()
    }
    return job
}

private class OnceContinuation<T>(private val delegate: Continuation<T>) : Continuation<T> {
    private var resumed: Boolean = false
    override val context: CoroutineContext
        get() = delegate.context

    override fun resumeWith(result: Result<T>) {
        if (resumed) return
        resumed = true
        delegate.resumeWith(result)
    }
}

class CompletableDeferred<T> : Deferred<T> {
    private var state: Int = 0
    private var value: T? = null
    private var failure: Throwable? = null
    private val waiters = ArrayList<Pair<Continuation<T>, StubJob?>>()

    override val isActive: Boolean
        get() = state == 0
    override val isCompleted: Boolean
        get() = state != 0
    override val isCancelled: Boolean
        get() = state == 2

    fun complete(value: T): Boolean {
        if (state != 0) return false
        state = 1
        this.value = value
        drain()
        return true
    }

    fun completeExceptionally(error: Throwable): Boolean {
        if (state != 0) return false
        state = 2
        this.failure = error
        drain()
        return true
    }

    override fun start(): Boolean = false

    override fun cancel(cause: Throwable?): Boolean {
        if (state != 0) return false
        state = 2
        this.failure = cause as? CancellationException
            ?: CancellationException(cause?.message ?: "Deferred was cancelled")
        drain()
        return true
    }

    override suspend fun await(): T {
        if (state == 1) {
            @Suppress("UNCHECKED_CAST")
            return value as T
        }
        if (state == 2) {
            throw (failure ?: CancellationException("Deferred was cancelled"))
        }
        return suspendCoroutine { continuation ->
            val once = OnceContinuation(continuation)
            StubRuntime.currentJob?.register(once)
            waiters.add(once to StubRuntime.currentJob)
        }
    }

    private fun drain() {
        val pending = ArrayList(waiters)
        waiters.clear()
        for (pair in pending) {
            val previous = StubRuntime.currentJob
            StubRuntime.currentJob = pair.second
            try {
                if (state == 1) {
                    @Suppress("UNCHECKED_CAST")
                    pair.first.resumeWith(Result.success(value as T))
                } else {
                    pair.first.resumeWith(
                        Result.failure(failure ?: CancellationException("Deferred was cancelled"))
                    )
                }
            } finally {
                StubRuntime.currentJob = previous
            }
        }
    }
}

private class CompletionBox<T> : Continuation<T> {
    var value: T? = null
    override val context: CoroutineContext = EmptyCoroutineContext
    override fun resumeWith(result: Result<T>) {
        value = result.getOrThrow()
    }
}

@Suppress("UNCHECKED_CAST")
fun <T> runBlocking(block: suspend () -> T): T {
    val box = CompletionBox<T>()
    val immediate = block.startCoroutineUninterceptedOrReturn(box)
    if (immediate !== COROUTINE_SUSPENDED) {
        return immediate as T
    }
    return box.value as T
}
