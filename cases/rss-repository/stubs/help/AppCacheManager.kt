package io.legado.app.help

// 最小替身：只保留 clearSourceVariables，并记录调用
object AppCacheManager {
    val calls: MutableList<String> = mutableListOf()

    fun clearSourceVariables() {
        calls.add("clearSourceVariables")
    }
}
