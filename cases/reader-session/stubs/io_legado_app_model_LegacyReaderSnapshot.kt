package io.legado.app.model

/** 与上游 ReadBook.kt:112 的声明逐字段一致（纯标量 data class，无平台依赖）。 */
data class LegacyReaderSnapshot(
    val bookUrl: String? = null,
    val bookName: String? = null,
    val chapterIndex: Int = 0,
    val chapterPos: Int = 0,
    val chapterCount: Int = 0,
    val simulatedChapterCount: Int = 0,
    val isLocalBook: Boolean = true,
)
