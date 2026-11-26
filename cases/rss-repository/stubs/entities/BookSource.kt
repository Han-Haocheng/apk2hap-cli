package io.legado.app.data.entities

// 最小替身：SourceHelp 只读 bookSourceUrl / bookSourceName 与排序字段
data class BookSource(
    var bookSourceUrl: String = "",
    var bookSourceName: String = "",
    var customOrder: Int = 0,
) : BaseSource {
    override fun getKey(): String = bookSourceUrl
}
