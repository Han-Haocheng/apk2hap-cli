package io.legado.app.data.entities

/** 最小替身：去掉 Room/Parcelable 注解（真实声明见 Bookmark.kt，29 行）。 */
data class Bookmark(
    val time: Long = 0L,
    val bookName: String = "",
    val bookAuthor: String = "",
    val bookUrl: String = "",
    var chapterIndex: Int = 0,
    var chapterPos: Int = 0,
    var chapterName: String = "",
    var bookText: String = "",
    var content: String = "",
)
