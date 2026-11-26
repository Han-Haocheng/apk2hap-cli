package io.legado.app.help.coroutine

// 最小替身：SourceHelp 只用到 Coroutine.async { ... }；这里同步执行
object Coroutine {
    fun <T> async(block: suspend () -> T): T? = null
}
