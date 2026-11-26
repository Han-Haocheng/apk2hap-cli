package io.legado.app.model.webBook

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.entities.BookSource
import io.legado.app.help.coroutine.Coroutine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.sync.Semaphore
import kotlin.coroutines.CoroutineContext

// 最小替身：真实 WebBook 509 行（网络/书源规则）；这里只保留 getContent / getContentAwait
object WebBook {
    var contentAwaitValue: String = ""
    var lastAwaitBookUrl: String? = null
    var lastAwaitIndex: Int = -1
    var lastGetContentArgs: String = ""

    fun reset() {
        contentAwaitValue = ""
        lastAwaitBookUrl = null
        lastAwaitIndex = -1
        lastGetContentArgs = ""
    }

    fun getContent(
        scope: CoroutineScope,
        bookSource: BookSource,
        book: Book,
        bookChapter: BookChapter,
        context: CoroutineContext,
        start: CoroutineStart = CoroutineStart.DEFAULT,
        executeContext: CoroutineContext = context,
        semaphore: Semaphore? = null,
    ): Coroutine<String> {
        lastGetContentArgs = "source=" + bookSource.bookSourceUrl + "|book=" + book.name +
            "|chapter=" + bookChapter.title + "|sem=" + (semaphore != null) + "|lazy=" + (start == CoroutineStart.LAZY)
        return Coroutine.async(scope, context, start = start, executeContext = executeContext, semaphore = semaphore) {
            getContentAwait(bookSource, book, bookChapter)
        }
    }

    suspend fun getContentAwait(
        bookSource: BookSource,
        book: Book,
        bookChapter: BookChapter,
    ): String {
        lastAwaitBookUrl = book.bookUrl
        lastAwaitIndex = bookChapter.index
        return contentAwaitValue
    }
}
