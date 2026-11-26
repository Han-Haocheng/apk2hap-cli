package kotlinx.coroutines.flow

/**
 * 边界替身：Flow 退化为"按需读取当前值"。
 * 真实 Flow 是冷流、需要 collect；本切片只用到"读一次当前快照"的能力，因此 read() 即取当前值。
 */
interface Flow<out T> {
    fun read(): T
}

class MutableStateFlow<T>(initial: T) : Flow<T> {
    var value: T = initial
    override fun read(): T = value
}

class MappedFlow<T>(private val readValue: () -> T) : Flow<T> {
    override fun read(): T = readValue()
}

fun <T, R> Flow<T>.map(transform: (T) -> R): Flow<R> = MappedFlow { transform(read()) }

fun <T> MutableStateFlow<T>.update(transform: (T) -> T) {
    value = transform(value)
}
