package io.legado.app.model.webBook

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.repository.BookSource

/** 边界替身：网络抓取换成 harness 注入的函数；不建模 JS 规则与请求。 */
object WebBook {
    var bookInfoCalls: Int = 0
    var chapterListCalls: Int = 0
    var bookInfo: (BookSource, Book) -> Result<Book> = { _, book -> Result.success(book) }
    var chapterList: (BookSource, Book) -> Result<List<BookChapter>> = { _, _ -> Result.success(emptyList()) }

    suspend fun getBookInfoAwait(bookSource: BookSource, book: Book, canReName: Boolean = true): Book {
        bookInfoCalls += 1
        return bookInfo(bookSource, book).getOrThrow()
    }

    suspend fun getChapterListAwait(
        bookSource: BookSource,
        book: Book,
        runPerJs: Boolean = false,
    ): Result<List<BookChapter>> {
        chapterListCalls += 1
        return chapterList(bookSource, book)
    }
}
