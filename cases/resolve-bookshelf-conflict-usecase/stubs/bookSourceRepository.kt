package io.legado.app.data.repository

/** 边界替身：闭包只用 getBookSource(sourceUrl)。 */
class BookSourceRepository {
    val sources: MutableMap<String, BookSource> = HashMap()

    suspend fun getBookSource(sourceUrl: String): BookSource? = sources[sourceUrl]
}

class BookSource {
    var bookSourceUrl: String = ""
    var bookSourceName: String = ""
}
