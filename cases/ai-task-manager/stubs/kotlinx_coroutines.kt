package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 边界替身：只覆盖 AiTaskManager 用到的成员（SupervisorJob/Dispatchers.IO/CoroutineScope/launch/Job）。
 * 语义约定（证据边界，见 README）：
 *  1) launch 同步执行块：真实实现异步调度，因此"提交后立刻读快照"看到的是终态；
 *  2) CancellationException 被吞掉（等同被取消的作业），其它异常抛给调用方；
 *  3) 块的 finally 在 launch 返回前执行，所以 jobs 表里残留已完成的 Job（以 isActive=false 判定）。
 *  4) Job + context 在真实库里是 CoroutineContext.plus 扩展；这里做成 Job 的成员算子，
 *     因为上游只 import 了具体符号（plus 不是可见扩展），成员化才能在不改上游 import 的前提下编译。
 */
class CancellationException(message: String? = null) : Exception(message)

interface Job {
    val isActive: Boolean
    fun cancel()
    operator fun plus(context: Any): Any
}

class SupervisorJob : Job {
    override val isActive: Boolean = true
    override fun cancel() {}
    override fun plus(context: Any): Any = this
}

interface CoroutineScope

object Dispatchers {
    val IO: Any = Any()
}

fun CoroutineScope(context: Any): CoroutineScope = object : CoroutineScope {}

private class SyncJob : Job {
    private var active: Boolean = true
    override val isActive: Boolean get() = active
    override fun cancel() {
        active = false
    }
    override fun plus(context: Any): Any = this
    fun complete() {
        active = false
    }
}

fun CoroutineScope.launch(block: suspend () -> Unit): Job {
    val job = SyncJob()
    var failure: Throwable? = null
    val completion = object : Continuation<Unit> {
        override val context = EmptyCoroutineContext
        override fun resumeWith(result: Result<Unit>) {
            failure = result.exceptionOrNull()
        }
    }
    block.startCoroutine(completion)
    job.complete()
    val thrown = failure
    if (thrown != null && thrown !is CancellationException) throw thrown
    return job
}
