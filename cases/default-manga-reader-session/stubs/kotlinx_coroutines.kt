package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.startCoroutine
import kotlin.coroutines.suspendCoroutine

typealias CancellationException = kotlin.coroutines.cancellation.CancellationException

/**
 * 最小协程替身：launch 同步执行（stub 内不会真挂起），Channel 用悬挂式 iterator 驱动命令循环。
 * 边界：ensureActive() 空实现（取消由 Job.isActive + token/revision 守卫表达），delay() 立即返回。
 */
open class Job(val parent: Job? = null) : CoroutineContext.Element {
    companion object Key : CoroutineContext.Key<Job>

    override val key: CoroutineContext.Key<*> get() = Job

    var isActive: Boolean = parent?.isActive ?: true

    fun cancel() {
        isActive = false
    }
}

fun SupervisorJob(parent: Job? = null): Job = Job(parent)

interface CoroutineDispatcher : CoroutineContext.Element {
    companion object Key : CoroutineContext.Key<CoroutineDispatcher>

    override val key: CoroutineContext.Key<*> get() = CoroutineDispatcher
}

class TestDispatcher(private val label: String) : CoroutineDispatcher {
    override fun toString(): String = label
}

interface CoroutineScope {
    val coroutineContext: CoroutineContext
}

fun CoroutineScope(context: CoroutineContext): CoroutineScope = object : CoroutineScope {
    override val coroutineContext: CoroutineContext = context
}

fun CoroutineScope.launch(block: suspend CoroutineScope.() -> Unit): Job {
    val job = coroutineContext[Job] ?: Job()
    if (!job.isActive) return job
    block.startCoroutine(this, Continuation(EmptyCoroutineContext) { })
    return job
}

fun CoroutineScope.cancel() {
    coroutineContext[Job]?.cancel()
}

suspend fun <T> withContext(context: CoroutineDispatcher, block: suspend () -> T): T = block()

suspend fun delay(millis: Long): Unit = Unit

fun currentCoroutineContext(): CoroutineContext = EmptyCoroutineContext

fun CoroutineContext.ensureActive(): Unit = Unit
