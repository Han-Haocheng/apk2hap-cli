package kotlinx.coroutines.sync

import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.VirtualScheduler

/**
 * 语义替身：单线程互斥量。等待者按 FIFO 排队，unlock 直接把锁交给队列头（不会出现惊群）。
 * 需要 drain() 才会推进等待者。
 */
class Mutex {
    private var locked = false
    private val waiters: ArrayDeque<Continuation<Unit>> = ArrayDeque()

    val isLocked: Boolean get() = locked
    val waiterCount: Int get() = waiters.size

    suspend fun lock() {
        if (!locked) {
            locked = true
            return
        }
        suspendCoroutine<Unit> { continuation ->
            waiters.addLast(continuation)
        }
    }

    fun unlock() {
        if (waiters.isNotEmpty()) {
            val next = waiters.removeFirst()
            VirtualScheduler.enqueue(Runnable { next.resume(Unit) })
        } else {
            locked = false
        }
    }
}

suspend fun <T> Mutex.withLock(block: () -> T): T {
    lock()
    try {
        return block()
    } finally {
        unlock()
    }
}
