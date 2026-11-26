package io.legado.app.help.book

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter

/** 边界替身：闭包只调 getContent(book, chapter)；内容由 harness 注入。 */
object BookHelp {
    var contentProvider: (Book, BookChapter) -> String? = { _, _ -> null }

    fun getContent(book: Book, bookChapter: BookChapter): String? = contentProvider(book, bookChapter)
}
