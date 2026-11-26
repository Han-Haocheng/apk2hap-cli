package io.legado.app.help.config

// 最小替身：只保留 removeSource，并记录被删的 key
object SourceConfig {
    val removed: MutableList<String> = mutableListOf()

    fun removeSource(key: String) {
        removed.add(key)
    }
}
