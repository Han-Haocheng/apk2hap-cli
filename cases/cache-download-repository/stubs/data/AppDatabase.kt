package io.legado.app.data

import io.legado.app.data.entities.BookChapter

// 最小替身：真实 appDb 是 Room 单例；这里只暴露 getChapter 并记录调用参数
object BookChapterDao {
    val chapters: MutableMap<String, BookChapter> = LinkedHashMap()
    var lastBookUrl: String? = null
    var lastIndex: Int = -1

    fun getChapter(bookUrl: String, index: Int): BookChapter? {
        lastBookUrl = bookUrl
        lastIndex = index
        return chapters[bookUrl + "#" + index]
    }

    fun reset() {
        chapters.clear()
        lastBookUrl = null
        lastIndex = -1
    }
}

class AppDatabase {
    val bookChapterDao: BookChapterDao get() = BookChapterDao
}

val appDb: AppDatabase by lazy { AppDatabase() }
