package kotlinx.coroutines.flow

/**
 * 替身：把 Flow 折叠成同步有限序列（materialize），操作符串行拼接。
 * 同步源下与真实语义一致：过滤相邻重复、每个外层值依次驱动内层流。
 */
fun interface FlowCollector<T> {
    suspend fun emit(value: T)
}

interface Flow<T> {
    fun materialize(): List<T>

    suspend fun collect(collector: FlowCollector<T>) {
        for (value in materialize()) collector.emit(value)
    }
}

class ListFlow<T>(private val values: List<T>) : Flow<T> {
    override fun materialize(): List<T> = values
}

fun <T> flowOf(value: T): Flow<T> = ListFlow(listOf(value))

fun <T, R> Flow<T>.map(transform: (T) -> R): Flow<R> = ListFlow(materialize().map(transform))

fun <T> Flow<T>.distinctUntilChanged(): Flow<T> {
    val result = ArrayList<T>()
    for (value in materialize()) {
        if (result.isEmpty() || result.last() != value) result.add(value)
    }
    return ListFlow(result)
}

fun <T, R> Flow<T>.flatMapLatest(transform: (T) -> Flow<R>): Flow<R> {
    val result = ArrayList<R>()
    for (value in materialize()) result.addAll(transform(value).materialize())
    return ListFlow(result)
}
