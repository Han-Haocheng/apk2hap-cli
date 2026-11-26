package kotlinx.coroutines

interface CoroutineScope

private object EagerScope : CoroutineScope

suspend fun <T> coroutineScope(block: suspend CoroutineScope.() -> T): T = block(EagerScope)

suspend fun CoroutineScope.launch(block: suspend CoroutineScope.() -> Unit) {
    block(EagerScope)
}
