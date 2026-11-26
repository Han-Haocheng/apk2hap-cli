package kotlinx.coroutines.channels

// 最小替身：UNLIMITED 缓冲 + 同步 trySend/receive；launch 在本替身里是即时执行
class Channel<T>(val capacity: Int) {
    private val pending = ArrayDeque<T>()
    private var closed = false

    fun trySend(element: T): Boolean {
        if (closed) return false
        pending.addLast(element)
        return true
    }

    suspend fun receive(): T {
        if (pending.isEmpty()) throw IllegalStateException("channel closed for receive")
        return pending.removeFirst()
    }

    fun close() {
        closed = true
    }

    companion object {
        const val UNLIMITED = -1
    }
}
