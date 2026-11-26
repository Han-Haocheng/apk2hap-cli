package kotlinx.coroutines.flow

/** 边界替身：只保留闭包用到的 value / update；不建模订阅、背压与并发。 */
interface StateFlow<T> {
    val value: T
}

class MutableStateFlow<T>(initial: T) : StateFlow<T> {
    override var value: T = initial
}

fun <T> MutableStateFlow<T>.update(transform: (T) -> T) {
    value = transform(value)
}
