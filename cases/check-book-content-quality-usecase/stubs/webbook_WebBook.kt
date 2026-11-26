package io.legado.app.model.webBook

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.entities.BookSource

/**
 * 最小替身：把静态抓取入口换成可编程钩子，供 harness 与 TS 侧注入同样的输入。
 * 真实实现负责网络抓取、规则解析与缓存。
 */
object WebBook {
    var infoCalls: MutableList<String> = mutableListOf()
    var tocProvider: (Book) -> List<BookChapter> = { emptyList() }
    var tocFailure: Throwable? = null
    var contentProvider: (Book, BookChapter) -> String = { _, _ -> "" }
    var contentFailure: Throwable? = null

    suspend fun getBookInfoAwait(source: BookSource, book: Book): Book {
        infoCalls.add(book.bookUrl)
        return book
    }

    suspend fun getChapterListAwait(source: BookSource, book: Book): Result<List<BookChapter>> {
        val failure = tocFailure
        return if (failure != null) Result.failure(failure) else Result.success(tocProvider(book))
    }

    suspend fun getContentAwait(
        source: BookSource,
        book: Book,
        chapter: BookChapter,
        nextChapterUrl: String?,
        useCache: Boolean,
    ): String {
        val failure = contentFailure
        if (failure != null) throw failure
        return contentProvider(book, chapter)
    }
}
