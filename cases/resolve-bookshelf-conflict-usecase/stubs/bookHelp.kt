package io.legado.app.help.book

import io.legado.app.data.entities.BookChapter

/** 边界替身：只保留 migrateInto 用到的 getDurChapter 重载（章节名归一化不进替身）。 */
object BookHelp {
    fun getDurChapter(
        oldDurChapterIndex: Int,
        oldDurChapterName: String?,
        newChapterList: List<BookChapter>,
        oldChapterListSize: Int = 0,
    ): Int = if (oldDurChapterIndex <= 0 || newChapterList.isEmpty()) 0 else oldDurChapterIndex
}
