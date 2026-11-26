package kotlinx.coroutines

interface CoroutineDispatcher

object Dispatchers {
    val IO: CoroutineDispatcher = object : CoroutineDispatcher {}
}

suspend fun <T> withContext(context: CoroutineDispatcher, block: suspend () -> T): T = block()
