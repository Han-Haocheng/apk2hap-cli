package kotlinx.coroutines.flow

/**
 * 最小替身：只承载 ReaderSession 用到的接口面（构造 / 订阅 / tryEmit / 快照读取）。
 *
 * 语义约定（与真实 SharedFlow(replay=0, extraBufferCapacity=16) 的可观察面一致）：
 * - 没有订阅者时 tryEmit 丢弃事件（返回 true），丢弃次数由 droppedCount 累计；
 * - 有订阅者时按订阅顺序把事件追加到每个订阅者的队列。
 */
interface SharedFlow<T> {
    fun subscribe(): MutableList<T>
    fun droppedCount(): Int
}

class MutableSharedFlow<T>(val extraBufferCapacity: Int = 0) : SharedFlow<T> {
    private val subscribers = ArrayList<MutableList<T>>()
    private var dropped = 0

    fun tryEmit(value: T): Boolean {
        if (subscribers.isEmpty()) {
            dropped++
            return true
        }
        for (subscriber in subscribers) subscriber.add(value)
        return true
    }

    override fun subscribe(): MutableList<T> = ArrayList<T>().also { subscribers.add(it) }

    override fun droppedCount(): Int = dropped
}

fun <T> MutableSharedFlow<T>.asSharedFlow(): SharedFlow<T> = this

interface StateFlow<T> {
    val value: T
}

class MutableStateFlow<T>(initial: T) : StateFlow<T> {
    private var current: T = initial
    override val value: T get() = current
    fun set(value: T) {
        current = value
    }
}

fun <T> MutableStateFlow<T>.asStateFlow(): StateFlow<T> = this
