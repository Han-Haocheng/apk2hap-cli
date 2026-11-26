package io.legado.app.data

/** 边界替身：闭包只调 bookDao.has / rssSourceDao.has（clearInvalid 里判有效）。 */
interface BookDao {
    suspend fun has(bookUrl: String): Boolean
}

interface RssSourceDao {
    suspend fun has(key: String): Boolean
}

class AppDatabase {
    private var book: BookDao? = null
    private var rss: RssSourceDao? = null

    var bookDao: BookDao
        get() = book ?: error("stub: bookDao 未设置")
        set(value) {
            book = value
        }

    var rssSourceDao: RssSourceDao
        get() = rss ?: error("stub: rssSourceDao 未设置")
        set(value) {
            rss = value
        }
}

object AppDbHolder {
    var current: AppDatabase? = null
}

val appDb: AppDatabase
    get() = AppDbHolder.current ?: error("stub: appDb 未设置")
