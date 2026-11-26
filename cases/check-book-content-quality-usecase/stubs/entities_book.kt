package io.legado.app.data.entities

data class BookSource(
    val bookSourceUrl: String = "",
    val bookSourceName: String = "",
)

data class Book(
    val bookUrl: String = "",
    val origin: String = "",
    val originName: String = "",
    val name: String = "",
    val author: String = "",
    val tocUrl: String = "",
)

data class BookChapter(
    val url: String = "",
    val title: String = "",
    val index: Int = 0,
)

data class SearchBook(
    val bookUrl: String = "",
    val origin: String = "",
    val originName: String = "",
    val name: String = "",
    val author: String = "",
    val tocUrl: String = "",
) {
    fun toBook(): Book = Book(
        bookUrl = bookUrl,
        origin = origin,
        originName = originName,
        name = name,
        author = author,
        tocUrl = tocUrl,
    )
}
