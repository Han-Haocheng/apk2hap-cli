package io.legado.app.data.entities

/** 最小替身：去掉 Room 注解（真实声明见 ExactChapterPageCountEntity.kt，31 行）。 */
data class ExactChapterPageCountEntity(
    val bookId: String,
    val chapterId: String,
    val chapterIndex: Int,
    val contentHash: Long,
    val layoutSignature: Long,
    val engineVersion: Int,
    val pageCount: Int,
    val updatedAt: Long,
)
