package kotlinx.coroutines

import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 最小替身：协程调度折叠成同步执行（launch 立刻跑完再返回已完成的 Job）。
 * 语义约定：`launch` 阻塞式执行 block；`runBlocking` 直接以 startCoroutine 同步跑完 suspend 块。
 */
interface CoroutineDispatcher {
    val name: String
}

private object DefaultDispatcher : CoroutineDispatcher {
    override val name: String = "Default"
}

object Dispatchers {
    val Default: CoroutineDispatcher = DefaultDispatcher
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

fun <T> runBlocking(block: suspend CoroutineScope.() -> T): T {
    var outcome: Any? = null
    var failure: Throwable? = null
    block.startCoroutine(CoroutineScope(Dispatchers.Default), Continuation(EmptyCoroutineContext) { result ->
        result.onSuccess { outcome = it }
        result.onFailure { failure = it }
    })
    failure?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return outcome as T
}
