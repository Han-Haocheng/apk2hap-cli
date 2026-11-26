package io.legado.app.data.dao

import io.legado.app.data.entities.BookSource
import io.legado.app.data.entities.BookSourcePart

// 最小替身：SourceHelp 的 book/文章/缓存三个 dao 的用面子集（上游均非挂起）
interface BookSourceDao {
    val maxOrder: Int
    val minOrder: Int
    val hasDuplicateOrder: Boolean
    val allPart: List<BookSourcePart>
    fun getBookSource(key: String): BookSource?
    fun delete(key: String)
    fun enable(key: String, enable: Boolean)
    fun insert(vararg bookSource: BookSource)
    fun upOrder(sources: List<BookSourcePart>)
}

class BookSourceDaoStub : BookSourceDao {
    val calls: MutableList<String> = mutableListOf()
    var maxOrderValue = 0
    var minOrderValue = 0
    var duplicateOrder = false
    var allPartValue: List<BookSourcePart> = emptyList()
    var byKey: BookSource? = null

    override val maxOrder: Int get() = maxOrderValue
    override val minOrder: Int get() = minOrderValue
    override val hasDuplicateOrder: Boolean get() = duplicateOrder
    override val allPart: List<BookSourcePart> get() = allPartValue

    override fun getBookSource(key: String): BookSource? {
        calls.add("getBookSource:" + key)
        return byKey
    }

    override fun delete(key: String) {
        calls.add("delete:" + key)
    }

    override fun enable(key: String, enable: Boolean) {
        calls.add("enable:" + key + ":" + enable)
    }

    override fun insert(vararg bookSource: BookSource) {
        calls.add("insert:" + bookSource.joinToString(",") { it.bookSourceUrl })
    }

    override fun upOrder(sources: List<BookSourcePart>) {
        calls.add("upOrder:" + sources.joinToString(",") { it.bookSourceUrl + "#" + it.customOrder })
    }
}

interface RssArticleDao {
    fun delete(key: String)
}

class RssArticleDaoStub : RssArticleDao {
    val calls: MutableList<String> = mutableListOf()

    override fun delete(key: String) {
        calls.add("delete:" + key)
    }
}

interface CacheDao {
    fun deleteSourceVariables(key: String)
}

class CacheDaoStub : CacheDao {
    val calls: MutableList<String> = mutableListOf()

    override fun deleteSourceVariables(key: String) {
        calls.add("deleteSourceVariables:" + key)
    }
}
