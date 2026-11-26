package kotlinx.coroutines.flow

/** 替身：把 first() 折叠成同步取值；真实 Flow 没有 current()。 */
interface Flow<T> {
    fun current(): T
}

class ValueFlow<T>(private val reader: () -> T) : Flow<T> {
    override fun current(): T = reader()
}

suspend fun <T> Flow<T>.first(): T = current()
