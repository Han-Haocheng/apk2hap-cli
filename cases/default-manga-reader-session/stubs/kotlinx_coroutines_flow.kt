package kotlinx.coroutines.flow

interface Flow<out T> {
    suspend fun collect(collector: suspend (T) -> Unit)
}

interface SharedFlow<out T> : Flow<T>

interface StateFlow<out T> {
    val value: T
}

class MutableStateFlow<T>(initial: T) : StateFlow<T> {
    override var value: T = initial
}

fun <T> MutableStateFlow<T>.asStateFlow(): StateFlow<T> = this

class MutableSharedFlow<T>(val extraBufferCapacity: Int = 0) : SharedFlow<T> {
    val emitted: MutableList<T> = mutableListOf()

    fun tryEmit(value: T): Boolean {
        emitted.add(value)
        return true
    }

    override suspend fun collect(collector: suspend (T) -> Unit) {
        emitted.forEach { collector(it) }
    }
}

fun <T> MutableSharedFlow<T>.asSharedFlow(): SharedFlow<T> = this

fun <T> listFlow(values: List<T>): Flow<T> = object : Flow<T> {
    override suspend fun collect(collector: suspend (T) -> Unit) {
        values.forEach { collector(it) }
    }
}
