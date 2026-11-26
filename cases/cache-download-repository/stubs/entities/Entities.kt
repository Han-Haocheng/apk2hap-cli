package io.legado.app.data.entities

// 最小替身：本切片只读 book.name / chapter.title（真实实体是 Room @Entity，数百行）
data class Book(val name: String = "", val bookUrl: String = "")

data class BookChapter(val title: String = "", val index: Int = 0, val url: String = "")

data class BookSource(val bookSourceUrl: String = "", val bookSourceName: String = "")
