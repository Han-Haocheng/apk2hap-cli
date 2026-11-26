package io.legado.app.help.book

import io.legado.app.data.entities.BookChapter

// 纯 FQN 引用（io.legado.app.help.book.BookHelp）不会被 extract-closure 展开，作为边界 stub 提供。
object BookHelp {
    var durChapterIndex: Int = 0

    fun getDurChapter(
        chapterIndex: Int,
        chapterTitle: String,
        toc: List<BookChapter>,
        totalChapterNum: Int = 0,
    ): Int = durChapterIndex
}
