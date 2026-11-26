package kotlinx.coroutines

import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.intrinsics.COROUTINE_SUSPENDED
import kotlin.coroutines.intrinsics.startCoroutineUninterceptedOrReturn
import kotlin.coroutines.suspendCoroutine

/*
 * 边界替身（stub）：kotlinx-coroutines 的最小确定性替身，只覆盖 Coroutine.kt 用到的成员。
 * 语义约定（证据边界见 cases/coroutine/README.md）：
 *  1) 单线程 FIFO 事件循环：launch 只入队，协程体在 drain() 推进时才真正执行；
 *  2) 真实挂起/恢复：withContext / withTimeout / Semaphore.acquire / advanceTimeBy 都经
 *     suspendCoroutine 挂起，恢复由队列驱动，顺序完全确定；
 *  3) withTimeout 用虚拟时钟：advanceTimeBy 越过截止点后从挂起点抛 TimeoutCancellationException；
 *  4) Job 取消以 CancellationException 恢复挂起点；父 Job 取消级联到子 Job；
 *  5) 上下文（IO/Main/Default）只做标记，不切线程。
 */

typealias CancellationException = kotlin.coroutines.cancellation.CancellationException

typealias CompletionHandler = (cause: Throwable?) -> Unit

fun interface DisposableHandle {
    fun dispose()
}

interface Job : CoroutineContext.Element {
    override val key: CoroutineContext.Key<*> get() = Key
    val isActive: Boolean
    val isCompleted: Boolean
    val isCancelled: Boolean
    fun start(): Boolean
    fun cancel(cause: Throwable? = null): Boolean
    fun invokeOnCompletion(handler: CompletionHandler): DisposableHandle

    companion object Key : CoroutineContext.Key<Job>
}

interface CoroutineScope {
    val coroutineContext: CoroutineContext
}

class SimpleScope(override val coroutineContext: CoroutineContext) : CoroutineScope

fun CoroutineScope(context: CoroutineContext = EmptyCoroutineContext): CoroutineScope =
    SimpleScope(context)

fun MainScope(): CoroutineScope = SimpleScope(Dispatchers.Main)

fun CoroutineScope.plus(context: CoroutineContext): CoroutineScope =
    SimpleScope(this.coroutineContext + context)

class DispatcherElement(val label: String) : AbstractCoroutineContextElement(DispatcherElement) {
    companion object Key : CoroutineContext.Key<DispatcherElement>
}

object Dispatchers {
    val IO: CoroutineContext = DispatcherElement("IO")
    val Default: CoroutineContext = DispatcherElement("Default")
    val Main: CoroutineContext = DispatcherElement("Main")
}

enum class CoroutineStart { DEFAULT, LAZY, ATOMIC, UNDISPATCHED }

val CoroutineScope.isActive: Boolean
    get() = coroutineContext[Job]?.isActive ?: true

fun Job.ensureActive() {
    if (!isActive) throw CancellationException("Job is not active")
}

fun CoroutineScope.ensureActive() {
    coroutineContext[Job]?.ensureActive()
}

object StubLoop {
    private val queue = ArrayDeque<() -> Unit>()
    private var pumping = false

    var nowMillis: Long = 0L
        private set

    fun enqueue(task: () -> Unit) {
        queue.addLast(task)
    }

    fun pending(): Int = queue.size

    fun drain(limit: Int = -1): Int {
        if (pumping) return 0
        pumping = true
        var ran = 0
        try {
            while (queue.isNotEmpty() && (limit < 0 || ran < limit)) {
                queue.removeFirst().invoke()
                ran++
            }
        } finally {
            pumping = false
        }
        return ran
    }

    internal fun advance(millis: Long) {
        nowMillis += millis
    }
}

fun drain(limit: Int = -1): Int = StubLoop.drain(limit)

object StubTimeouts {
    internal val deadlines = ArrayList<Long>()
    internal val labels = ArrayList<Long>()
}

class TimeoutCancellationException(message: String) : CancellationException(message)

internal class OnceContinuation<T>(private val delegate: Continuation<T>) : Continuation<T> {
    private var resumed = false

    override val context: CoroutineContext get() = delegate.context
    internal val consumed: Boolean get() = resumed

    override fun resumeWith(result: Result<T>) {
        if (resumed) return
        resumed = true
        delegate.resumeWith(result)
    }
}

internal class StubDisposable : DisposableHandle {
    var disposed: Boolean = false
    override fun dispose() {
        disposed = true
    }
}

class StubJob(
    internal val parent: StubJob?,
    private val body: (suspend CoroutineScope.() -> Unit)?,
) : Job {
    internal var began = false
    private var completed = false
    private var cancelled = false
    private var completionCause: Throwable? = null
    internal val children = ArrayList<StubJob>()
    private val handlers = ArrayList<Pair<CompletionHandler, StubDisposable>>()
    private val waiters = ArrayList<Continuation<*>>()

    override val isActive: Boolean get() = !cancelled && !completed
    override val isCompleted: Boolean get() = completed
    override val isCancelled: Boolean get() = cancelled

    internal fun scope(): CoroutineScope = SimpleScope(this)

    internal fun register(continuation: Continuation<*>) {
        if (!completed && !cancelled) waiters.add(continuation)
    }

    override fun start(): Boolean {
        if (began) return false
        if (cancelled || completed) {
            if (!completed) finish(completionCause)
            return false
        }
        StubLoop.enqueue { begin() }
        return true
    }

    internal fun begin() {
        if (began || completed) return
        began = true
        if (cancelled) {
            finish(completionCause)
            return
        }
        val run = body
        if (run == null) return
        val jobContext: CoroutineContext = this
        val completion = object : Continuation<Unit> {
            override val context: CoroutineContext = jobContext
            override fun resumeWith(result: Result<Unit>) {
                finish(result.exceptionOrNull())
            }
        }
        try {
            val immediate = run.startCoroutineUninterceptedOrReturn(scope(), completion)
            if (immediate !== COROUTINE_SUSPENDED) finish(null)
        } catch (error: Throwable) {
            finish(error)
        }
    }

    private fun finish(error: Throwable?) {
        if (completed) return
        completed = true
        if (error != null) {
            completionCause = error
            if (error is CancellationException) cancelled = true
        }
        parent?.children?.remove(this)
        waiters.clear()
        val snapshot = ArrayList(handlers)
        handlers.clear()
        for (entry in snapshot) {
            entry.second.disposed = true
            entry.first(completionCause)
        }
    }

    override fun cancel(cause: Throwable?): Boolean {
        if (completed) return false
        val effective = cause ?: CancellationException("Job was cancelled")
        cancelled = true
        if (completionCause == null) completionCause = effective
        for (child in ArrayList(children)) child.cancel(effective)
        val pending = ArrayList(waiters)
        waiters.clear()
        for (continuation in pending) {
            @Suppress("UNCHECKED_CAST")
            (continuation as Continuation<Any?>).resumeWith(Result.failure(effective))
        }
        if (!began) {
            began = true
            finish(effective)
        }
        return true
    }

    override fun invokeOnCompletion(handler: CompletionHandler): DisposableHandle {
        val handle = StubDisposable()
        if (completed) {
            handler(completionCause)
            handle.disposed = true
            return handle
        }
        handlers.add(handler to handle)
        return handle
    }
}

fun Job(parent: Job? = null): Job = StubJob(parent as? StubJob, null)

fun CoroutineScope.launch(
    context: CoroutineContext = EmptyCoroutineContext,
    start: CoroutineStart = CoroutineStart.DEFAULT,
    block: suspend CoroutineScope.() -> Unit,
): Job {
    val parent = coroutineContext[Job] as? StubJob
    val job = StubJob(parent, block)
    parent?.children?.add(job)
    if (start != CoroutineStart.LAZY) job.start()
    return job
}

suspend fun <T> withContext(context: CoroutineContext, block: suspend CoroutineScope.() -> T): T {
    return block(SimpleScope(coroutineContext + context))
}

suspend fun <T> withTimeout(timeMillis: Long, block: suspend CoroutineScope.() -> T): T {
    val scope = SimpleScope(coroutineContext)
    StubTimeouts.deadlines.add(StubLoop.nowMillis + timeMillis)
    StubTimeouts.labels.add(timeMillis)
    try {
        return block(scope)
    } finally {
        StubTimeouts.deadlines.removeAt(StubTimeouts.deadlines.size - 1)
        StubTimeouts.labels.removeAt(StubTimeouts.labels.size - 1)
    }
}

suspend fun advanceTimeBy(millis: Long) {
    val job = coroutineContext[Job] as? StubJob
    suspendCoroutine<Unit> { raw ->
        val once = OnceContinuation(raw)
        job?.register(once)
        StubLoop.enqueue {
            if (once.consumed) return@enqueue
            StubLoop.advance(millis)
            val deadline = StubTimeouts.deadlines.lastOrNull()
            if (deadline != null && StubLoop.nowMillis > deadline) {
                val label = StubTimeouts.labels.last()
                once.resumeWith(
                    Result.failure(TimeoutCancellationException("Timed out waiting for " + label + " ms"))
                )
            } else {
                once.resumeWith(Result.success(Unit))
            }
        }
    }
}
