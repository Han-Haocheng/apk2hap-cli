package io.legado.app.domain.usecase

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter

/** 边界替身：只保留 changeTo 与选项类型；换源主体（迁移/缓存搬运）不进替身。 */
data class ChangeSourceMigrationOptions(
    val migrateChapters: Boolean = true,
    val migrateReadingProgress: Boolean = true,
    val migrateGroup: Boolean = true,
    val migrateCover: Boolean = true,
    val migrateCategory: Boolean = true,
    val migrateRemark: Boolean = true,
    val migrateAuthor: Boolean = true,
    val migrateReadConfig: Boolean = true,
    val deleteDownloadedChapters: Boolean = false,
)

data class ChangeBookSourceResult(
    val oldBookUrl: String,
    val book: Book,
)

class ChangeBookSourceUseCase {
    var changeToCalls: Int = 0
    var lastOldBook: Book? = null
    var lastNewBook: Book? = null
    var lastChapters: List<BookChapter> = emptyList()
    var lastOptions: ChangeSourceMigrationOptions? = null

    suspend fun changeTo(
        oldBook: Book,
        newBook: Book,
        chapters: List<BookChapter>,
        options: ChangeSourceMigrationOptions,
    ): ChangeBookSourceResult {
        changeToCalls += 1
        lastOldBook = oldBook
        lastNewBook = newBook
        lastChapters = chapters
        lastOptions = options
        return ChangeBookSourceResult(oldBook.bookUrl, newBook)
    }
}
