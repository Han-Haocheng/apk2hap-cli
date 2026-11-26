package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.startCoroutine
import kotlin.coroutines.suspendCoroutine

/**
 * 语义替身（非透传）：单线程 + 虚拟时钟的确定性调度器。
 * 规则：
 *  1. 只有 drain() 才会推进；drain 先跑「就绪队列」，就绪为空才推进时钟到下一个定时器。
 *  2. 时钟只由 delay() 推进，不依赖真实时间 → 同一调用序列必然得到同一执行序。
 *  3. 取消是「注入式」：Job.cancel() 只置位，delay 恢复时检查并抛 CancellationException。
 */
class CancellationException(message: String) : RuntimeException(message)

object VirtualScheduler {
    private val ready: ArrayDeque<Runnable> = ArrayDeque()
    private val timers: MutableList<Timer> = mutableListOf()

    var now: Long = 0L
        private set
    var steps: Int = 0
        private set

    class Timer(val time: Long, val task: Runnable)

    fun enqueue(task: Runnable) {
        ready.addLast(task)
    }

    fun scheduleAt(time: Long, task: Runnable) {
        timers.add(Timer(time, task))
        timers.sortBy { it.time }
    }

    fun pending(): Int = ready.size + timers.size

    fun drain(maxSteps: Int = 10000): Int {
        var ran = 0
        while (ran < maxSteps) {
            if (ready.isNotEmpty()) {
                ready.removeFirst().run()
                ran = ran + 1
                steps = steps + 1
                continue
            }
            if (timers.isEmpty()) break
            val next = timers.removeAt(0)
            now = if (next.time > now) next.time else now
            next.task.run()
            ran = ran + 1
            steps = steps + 1
        }
        return ran
    }

    fun reset() {
        ready.clear()
        timers.clear()
        now = 0L
        steps = 0
    }
}

enum class WithContextMode { PASSTHROUGH, SWITCH }

class StubCoroutinesConfig {
    var withContextMode: WithContextMode = WithContextMode.PASSTHROUGH
    val log: MutableList<String> = mutableListOf()

    fun reset() {
        withContextMode = WithContextMode.PASSTHROUGH
        log.clear()
        VirtualScheduler.reset()
    }
}

val stubCoroutines: StubCoroutinesConfig = StubCoroutinesConfig()

class StubDispatcher(val name: String) : CoroutineContext.Element {
    var dispatches: Int = 0

    override val key: CoroutineContext.Key<*> get() = Key

    companion object Key : CoroutineContext.Key<StubDispatcher>
}

object Dispatchers {
    val IO: StubDispatcher = StubDispatcher("IO")
    val Default: StubDispatcher = StubDispatcher("Default")
    val Main: StubDispatcher = StubDispatcher("Main")
    val Unconfined: StubDispatcher = StubDispatcher("Unconfined")
}

enum class CoroutineStart { DEFAULT, LAZY, ATOMIC, UNDISPATCHED }

interface CoroutineScope {
    val coroutineContext: CoroutineContext get() = EmptyCoroutineContext
}

fun CoroutineScope(context: CoroutineContext): CoroutineScope = object : CoroutineScope {
    override val coroutineContext: CoroutineContext = context
}

fun MainScope(): CoroutineScope = CoroutineScope(EmptyCoroutineContext)

internal object CurrentJob {
    var job: Job? = null
}

open class Job internal constructor() {
    internal var cancelled = false
    internal var completed = false
    internal var failure: Throwable? = null
    private val completionHandlers: MutableList<(Throwable?) -> Unit> = mutableListOf()

    val isActive: Boolean get() = !cancelled && !completed
    val isCancelled: Boolean get() = cancelled
    val isCompleted: Boolean get() = completed

    fun cancel() {
        if (completed) return
        cancelled = true
    }

    internal fun complete(cause: Throwable?) {
        if (completed) return
        completed = true
        failure = cause
        val handlers = completionHandlers.toList()
        completionHandlers.clear()
        handlers.forEach { it(cause) }
    }

    fun invokeOnCompletion(handler: (Throwable?) -> Unit) {
        if (completed) handler(failure) else completionHandlers.add(handler)
    }

    suspend fun join() {
        if (completed) return
        suspendCoroutine<Unit> { continuation ->
            invokeOnCompletion { continuation.resume(Unit) }
        }
    }
}

class Deferred<T> internal constructor() : Job() {
    internal var result: T? = null
    internal var hasResult: Boolean = false

    suspend fun await(): T {
        if (completed) {
            failure?.let { throw it }
            if (!hasResult) throw IllegalStateException("deferred completed without value")
            @Suppress("UNCHECKED_CAST")
            return result as T
        }
        return suspendCoroutine<T> { continuation ->
            invokeOnCompletion { cause ->
                if (cause != null) {
                    continuation.resumeWithException(cause)
                } else if (hasResult) {
                    @Suppress("UNCHECKED_CAST")
                    continuation.resume(result as T)
                } else {
                    continuation.resumeWithException(IllegalStateException("deferred completed without value"))
                }
            }
        }
    }
}

private fun <T> startTask(
    block: suspend CoroutineScope.() -> T,
    scope: CoroutineScope,
    job: Job,
    onDone: (Result<T>) -> Unit,
) {
    VirtualScheduler.enqueue(Runnable {
        val previous = CurrentJob.job
        CurrentJob.job = job
        val body: suspend () -> Unit = {
            try {
                onDone(Result.success(block(scope)))
            } catch (t: Throwable) {
                onDone(Result.failure(t))
            }
        }
        body.startCoroutine(object : Continuation<Unit> {
            override val context: CoroutineContext = EmptyCoroutineContext
            override fun resumeWith(result: Result<Unit>) {
                CurrentJob.job = previous
            }
        })
    })
}

fun CoroutineScope.launch(block: suspend CoroutineScope.() -> Unit): Job {
    val job = Job()
    val scope = this
    startTask({ block(scope) }, scope, job) { result ->
        job.complete(result.exceptionOrNull())
    }
    return job
}

fun <T> CoroutineScope.async(block: suspend CoroutineScope.() -> T): Deferred<T> {
    val deferred = Deferred<T>()
    val scope = this
    startTask({ block(scope) }, scope, deferred) { result ->
        result.onSuccess {
            deferred.result = it
            deferred.hasResult = true
        }
        deferred.complete(result.exceptionOrNull())
    }
    return deferred
}

suspend fun delay(ms: Long) {
    val job = CurrentJob.job
    suspendCoroutine<Unit> { continuation ->
        VirtualScheduler.scheduleAt(VirtualScheduler.now + ms, Runnable {
            if (job != null && job.isCancelled) {
                continuation.resumeWithException(CancellationException("job cancelled"))
            } else {
                continuation.resume(Unit)
            }
        })
    }
}

private object StubScope : CoroutineScope

suspend fun <T> withContext(context: CoroutineContext, block: suspend CoroutineScope.() -> T): T {
    val dispatcher = context[StubDispatcher]
    if (stubCoroutines.withContextMode == WithContextMode.PASSTHROUGH) {
        stubCoroutines.log.add("withContext:passthrough")
        return block(StubScope)
    }
    return suspendCoroutine<T> { continuation ->
        VirtualScheduler.enqueue(Runnable {
            val name = if (dispatcher == null) "none" else dispatcher.name
            if (dispatcher != null) dispatcher.dispatches = dispatcher.dispatches + 1
            stubCoroutines.log.add("dispatch:" + name)
            val body: suspend () -> Unit = {
                try {
                    continuation.resume(block(StubScope))
                } catch (t: Throwable) {
                    continuation.resumeWithException(t)
                }
            }
            body.startCoroutine(object : Continuation<Unit> {
                override val context: CoroutineContext = EmptyCoroutineContext
                override fun resumeWith(result: Result<Unit>) {
                    result.exceptionOrNull()?.let { }
                }
            })
        })
    }
}

/** 同步驱动器：启动协程并 drain 到完成（自测与 harness 用） */
fun <T> runBlockingStub(block: suspend () -> T): T {
    var outcome: Result<T>? = null
    val body: suspend () -> Unit = {
        outcome = try {
            Result.success(block())
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }
    body.startCoroutine(object : Continuation<Unit> {
        override val context: CoroutineContext = EmptyCoroutineContext
        override fun resumeWith(result: Result<Unit>) {
            result.exceptionOrNull()?.let { }
        }
    })
    var guard = 0
    while (outcome == null && guard < 10000) {
        val progressed = VirtualScheduler.drain(1)
        if (progressed == 0 && outcome == null) {
            throw IllegalStateException("runBlockingStub: 协程未完成且调度队列已空（可能缺少 drain 触发）")
        }
        guard = guard + 1
    }
    val settled = outcome ?: throw IllegalStateException("runBlockingStub: 超时未完成")
    settled.exceptionOrNull()?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return settled.getOrNull() as T
}
