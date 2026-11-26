package kotlinx.coroutines.channels

import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

class Channel<E>(val capacity: Int = 0) {
    companion object {
        const val UNLIMITED: Int = Int.MAX_VALUE
    }

    private val queue = mutableListOf<E>()
    private var closed = false
    private var waiter: Continuation<Boolean>? = null

    fun trySend(element: E): Boolean {
        if (closed) return false
        queue.add(element)
        resumeWaiter()
        return true
    }

    suspend fun send(element: E) {
        if (closed) throw IllegalStateException("channel closed")
        queue.add(element)
        resumeWaiter()
    }

    fun close() {
        closed = true
        val pending = waiter
        waiter = null
        pending?.resume(false)
    }

    private fun resumeWaiter() {
        val pending = waiter ?: return
        waiter = null
        pending.resume(true)
    }

    operator fun iterator(): ChannelIterator<E> = IteratorImpl()

    inner class IteratorImpl : ChannelIterator<E> {
        override suspend operator fun hasNext(): Boolean {
            if (queue.isNotEmpty()) return true
            if (closed) return false
            return suspendCoroutine { continuation -> waiter = continuation }
        }

        override suspend operator fun next(): E {
            if (queue.isEmpty()) throw IllegalStateException("channel empty")
            return queue.removeAt(0)
        }
    }
}

interface ChannelIterator<E> {
    suspend operator fun hasNext(): Boolean
    suspend operator fun next(): E
}
