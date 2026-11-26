package io.legado.app.help.book

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.entities.BookSource

// 最小替身：真实 BookHelp 1147 行（文件系统/图片缓存/平台 IO）；这里只保留被委托的 6 个入口
object BookHelp {
    var contentValue: String? = null
    var imageContentValue: Boolean = false
    var explicitImageContentValue: Boolean = false
    var hasContentValue: Boolean = false
    var saveImagesFailures: Int = 0
    var cacheCompleteValue: Boolean = true
    val calls: MutableList<String> = mutableListOf()

    fun reset() {
        contentValue = null
        imageContentValue = false
        explicitImageContentValue = false
        hasContentValue = false
        saveImagesFailures = 0
        cacheCompleteValue = true
        calls.clear()
    }

    fun hasExplicitImageContent(book: Book, chapter: BookChapter): Boolean {
        calls.add("hasExplicitImageContent:" + book.name + "/" + chapter.title)
        return explicitImageContentValue
    }

    fun hasImageContent(book: Book, bookChapter: BookChapter): Boolean {
        calls.add("hasImageContent:" + book.name + "/" + bookChapter.title)
        return imageContentValue
    }

    fun hasContent(book: Book, bookChapter: BookChapter): Boolean {
        calls.add("hasContent:" + book.name + "/" + bookChapter.title)
        return hasContentValue
    }

    fun getContent(book: Book, bookChapter: BookChapter): String? {
        calls.add("getContent:" + book.name + "/" + bookChapter.title)
        return contentValue
    }

    suspend fun saveImages(
        bookSource: BookSource,
        book: Book,
        bookChapter: BookChapter,
        content: String,
        concurrency: Int = 1,
        onProgress: (suspend (completed: Int, total: Int) -> Unit)? = null,
        explicitDownload: Boolean = false,
    ): Int {
        calls.add("saveImages:" + content + ":" + concurrency + ":" + explicitDownload)
        onProgress?.invoke(1, 1)
        return saveImagesFailures
    }

    fun isChapterImageCacheComplete(book: Book, bookChapter: BookChapter, failures: Int): Boolean {
        calls.add("isComplete:" + failures)
        return cacheCompleteValue
    }
}
