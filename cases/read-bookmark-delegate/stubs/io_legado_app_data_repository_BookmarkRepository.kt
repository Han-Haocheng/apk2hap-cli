package io.legado.app.data.repository

import io.legado.app.data.entities.Bookmark
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.ListFlow

/**
 * 替身：真实 BookmarkRepository（53 行，Room DAO）只保留 delegate 用到的四个方法，
 * 并把调用序列暴露给 harness。
 */
class BookmarkRepository {
    var byBook: Map<Pair<String, String>, List<Bookmark>> = emptyMap()
    var chapterRangeRecords: List<Bookmark> = emptyList()
    val rangeQueries = ArrayList<String>()
    val saved = ArrayList<Bookmark>()
    val deleted = ArrayList<Bookmark>()

    fun flowByBook(bookName: String, bookAuthor: String): Flow<List<Bookmark>> =
        ListFlow(listOf(byBook[bookName to bookAuthor] ?: emptyList()))

    suspend fun getByChapterRange(
        bookName: String,
        bookAuthor: String,
        chapterIndex: Int,
        startPos: Int,
        endPos: Int,
    ): List<Bookmark> {
        rangeQueries.add(bookName + "/" + bookAuthor + "#" + chapterIndex + "[" + startPos + "," + endPos + ")")
        return chapterRangeRecords
    }

    suspend fun save(bookmark: Bookmark) {
        saved.add(bookmark)
    }

    suspend fun delete(bookmark: Bookmark) {
        deleted.add(bookmark)
    }
}
