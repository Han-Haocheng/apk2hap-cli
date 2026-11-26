package io.legado.app.model

import io.legado.app.data.entities.Book

/** 最小替身：真实 ReadBook 是 2,196 行全局会话单例，这里只保留书签域读取的三个字段。 */
object ReadBook {
    var book: Book? = null
    var durChapterIndex: Int = 0
    var durChapterPos: Int = 0
}
