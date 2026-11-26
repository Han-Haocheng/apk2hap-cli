package io.legado.app.data.entities

// 最小替身：只保留 SourceHelp.getSource 需要的 getKey()
interface BaseSource {
    fun getKey(): String
}
