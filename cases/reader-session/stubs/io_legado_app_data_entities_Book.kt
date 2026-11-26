package io.legado.app.data.entities

/**
 * 最小替身：只保留 ReaderSession / BookProgress 读取的字段。
 * 真实 Book 是 Room 实体（515 行，带 Parcelable/Index）。
 */
data class Book(
    val bookUrl: String,
    val name: String,
    val author: String,
    val durChapterIndex: Int = 0,
    val durChapterPos: Int = 0,
    val durChapterTime: Long = 0L,
    val durChapterTitle: String? = null,
)
