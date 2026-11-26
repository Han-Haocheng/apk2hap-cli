package io.legado.app.data.repository

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter

/** 边界替身：闭包只用 getBook / getMinOrder / insert / insertChapters，状态由 harness 注入。 */
class BookRepository {
    val books: MutableMap<String, Book> = HashMap()
    var minOrder: Int = 0
    val inserted: MutableList<Book> = ArrayList()
    val insertedChapters: MutableList<BookChapter> = ArrayList()

    suspend fun getBook(bookUrl: String): Book? = books[bookUrl]

    suspend fun getMinOrder(): Int = minOrder

    suspend fun insert(book: Book) {
        inserted.add(book)
    }

    suspend fun insertChapters(vararg chapters: BookChapter) {
        insertedChapters.addAll(chapters)
    }
}
