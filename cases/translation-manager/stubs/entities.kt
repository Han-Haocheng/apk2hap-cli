package io.legado.app.data.entities

/** 边界替身：闭包只读 book.bookUrl / chapter.index，其余字段不建模。 */
class Book(val bookUrl: String)

class BookChapter(val index: Int)
