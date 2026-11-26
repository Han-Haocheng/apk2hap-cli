package kotlinx.coroutines.flow

/**
 * 语义替身：只实现被用到的 Flow 子集。
 *  - StateFlow 是「当前值快照」：collect 立即发射当前值，first() 直接取当前值。
 *  - map 逐值变换；update 原子替换（单线程模型下天然原子）。
 *  - 不实现背压/取消/热流订阅：这些在 golden 里不可观测。
 */
interface FlowCollector<in T> {
    suspend fun emit(value: T)
}

interface Flow<out T> {
    suspend fun collect(collector: FlowCollector<T>)
}

interface StateFlow<out T> : Flow<T> {
    val value: T
}

class MutableStateFlow<T>(initialValue: T) : StateFlow<T> {
    override var value: T = initialValue

    override suspend fun collect(collector: FlowCollector<T>) {
        collector.emit(value)
    }
}

fun <T> MutableStateFlow<T>.update(transform: (T) -> T) {
    value = transform(value)
}

fun <T, R> Flow<T>.map(transform: suspend (T) -> R): Flow<R> = object : Flow<R> {
    override suspend fun collect(collector: FlowCollector<R>) {
        this@map.collect(object : FlowCollector<T> {
            override suspend fun emit(value: T) {
                collector.emit(transform(value))
            }
        })
    }
}

fun <T> Flow<T>.filter(predicate: suspend (T) -> Boolean): Flow<T> = object : Flow<T> {
    override suspend fun collect(collector: FlowCollector<T>) {
        this@filter.collect(object : FlowCollector<T> {
            override suspend fun emit(value: T) {
                if (predicate(value)) collector.emit(value)
            }
        })
    }
}

suspend fun <T> Flow<T>.first(): T {
    var captured: T? = null
    var found = false
    collect(object : FlowCollector<T> {
        override suspend fun emit(value: T) {
            if (!found) {
                captured = value
                found = true
            }
        }
    })
    if (!found) throw NoSuchElementException("Flow is empty")
    @Suppress("UNCHECKED_CAST")
    return captured as T
}

suspend fun <T> Flow<T>.first(predicate: suspend (T) -> Boolean): T {
    var captured: T? = null
    var found = false
    collect(object : FlowCollector<T> {
        override suspend fun emit(value: T) {
            if (!found && predicate(value)) {
                captured = value
                found = true
            }
        }
    })
    if (!found) throw NoSuchElementException("Flow has no element matching predicate")
    @Suppress("UNCHECKED_CAST")
    return captured as T
}

suspend fun <T> Flow<T>.toList(): List<T> {
    val result: MutableList<T> = mutableListOf()
    collect(object : FlowCollector<T> {
        override suspend fun emit(value: T) {
            result.add(value)
        }
    })
    return result
}
