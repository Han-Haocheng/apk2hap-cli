package kotlinx.coroutines.flow

/** 边界替身：只保留闭包用到的 value / update / map；不建模订阅、背压与并发。 */
interface StateFlow<T> {
    val value: T
}

class MutableStateFlow<T>(initial: T) : StateFlow<T> {
    override var value: T = initial
}

fun <T> MutableStateFlow<T>.update(transform: (T) -> T) {
    value = transform(value)
}

interface Flow<T> {
    /** 替身专属钩子：取当前值（真实 Flow 没有这个 API，仅用于 harness 观察）。 */
    fun last(): T
}

class MappedFlow<T>(private val producer: () -> T) : Flow<T> {
    override fun last(): T = producer()
}

/** 与真实 API 一致：map 是顶层扩展函数（闭包用 import kotlinx.coroutines.flow.map）。 */
fun <T, R> Flow<T>.map(transform: (T) -> R): Flow<R> = MappedFlow { transform(this.last()) }

fun <T> flowOf(producer: () -> T): Flow<T> = MappedFlow(producer)
