package kotlinx.coroutines.flow

import kotlinx.coroutines.channels.BufferOverflow

/**
 * 边界替身（boundary stub）：只保留闭包用到的三个成员——
 * subscriptionCount（hasConsumer 判据）、tryEmit、asSharedFlow。
 * 另外暴露 drain()/SubscriptionCounter.increment() 供 harness 观察发射与模拟订阅者，
 * 这两项是替身专属测试钩子，真实 kotlinx 没有。
 */
class SubscriptionCounter {
    var value: Int = 0
        private set

    fun increment() {
        value += 1
    }

    fun decrement() {
        value -= 1
    }
}

interface SharedFlow<T> {
    val subscriptionCount: SubscriptionCounter
    fun tryEmit(value: T): Boolean
    fun drain(): List<T>
}

class MutableSharedFlow<T>(
    replay: Int = 0,
    extraBufferCapacity: Int = 0,
    onBufferOverflow: BufferOverflow = BufferOverflow.SUSPEND,
) : SharedFlow<T> {
    override val subscriptionCount = SubscriptionCounter()
    private val buffer = ArrayList<T>()

    override fun tryEmit(value: T): Boolean {
        buffer.add(value)
        return true
    }

    override fun drain(): List<T> {
        val copy = buffer.toList()
        buffer.clear()
        return copy
    }
}

fun <T> MutableSharedFlow<T>.asSharedFlow(): SharedFlow<T> = this
