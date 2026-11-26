package io.legado.app.data.entities

/** 最小替身：只保留 ReadRecordAliasDelegate 读取的字段（真实 Book 是 515 行 Room 实体）。 */
data class Book(
    val name: String = "",
    val author: String = "",
    val bookUrl: String = "",
)
