package io.legado.app.data

import io.legado.app.data.dao.BookSourceDao
import io.legado.app.data.dao.BookSourceDaoStub
import io.legado.app.data.dao.CacheDao
import io.legado.app.data.dao.CacheDaoStub
import io.legado.app.data.dao.RssArticleDao
import io.legado.app.data.dao.RssArticleDaoStub
import io.legado.app.data.dao.RssSourceDao
import io.legado.app.data.dao.RssSourceDaoStub

// 最小替身：真实 appDb 是 Room 单例；runInTransaction 直接执行
class AppDatabase {
    val rssSourceDao: RssSourceDao = RssSourceDaoStub()
    val bookSourceDao: BookSourceDao = BookSourceDaoStub()
    val rssArticleDao: RssArticleDao = RssArticleDaoStub()
    val cacheDao: CacheDao = CacheDaoStub()

    fun <T> runInTransaction(block: () -> T): T = block()
}

val appDb: AppDatabase by lazy { AppDatabase() }
