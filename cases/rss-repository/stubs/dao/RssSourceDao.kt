package io.legado.app.data.dao

import io.legado.app.data.entities.RssSource
import kotlinx.coroutines.flow.Flow

// 最小替身：真实 @Dao 160 行；签名按 RssRepository/SourceHelp 的用面子集（非挂起方法按上游保持非挂起）
interface RssSourceDao {
    val all: List<RssSource>
    val minOrder: Int
    val maxOrder: Int

    fun flowEnabled(): Flow<List<RssSource>>
    fun flowEnabled(searchKey: String): Flow<List<RssSource>>
    fun flowEnabledByGroup(group: String): Flow<List<RssSource>>
    fun flowEnabledGroups(): Flow<List<String>>
    fun flowAll(): Flow<List<RssSource>>
    fun flowGroups(): Flow<List<String>>

    fun getByKey(key: String): RssSource?
    fun getRssSources(vararg sourceUrls: String): List<RssSource>
    fun getByGroup(group: String): List<RssSource>
    fun insert(vararg rssSource: RssSource)
    fun update(vararg rssSource: RssSource)
    suspend fun updateRedirectPolicy(sourceUrl: String, redirectPolicy: String)
    fun delete(sourceUrl: String)
    fun enable(sourceUrl: String, enable: Boolean)
}

class EmptyFlow<T> : Flow<T>

// 可观测替身：记录调用序与参数，数据由场景配置
class RssSourceDaoStub : RssSourceDao {
    val calls: MutableList<String> = mutableListOf()
    var allValue: List<RssSource> = emptyList()
    var minOrderValue: Int = 0
    var maxOrderValue: Int = 0
    var byKey: RssSource? = null
    var byIds: List<RssSource> = emptyList()
    var byGroup: List<RssSource> = emptyList()

    fun reset() {
        calls.clear()
        allValue = emptyList()
        minOrderValue = 0
        maxOrderValue = 0
        byKey = null
        byIds = emptyList()
        byGroup = emptyList()
    }

    override val all: List<RssSource> get() = allValue
    override val minOrder: Int get() = minOrderValue
    override val maxOrder: Int get() = maxOrderValue

    override fun flowEnabled(): Flow<List<RssSource>> {
        calls.add("flowEnabled")
        return EmptyFlow()
    }

    override fun flowEnabled(searchKey: String): Flow<List<RssSource>> {
        calls.add("flowEnabled:" + searchKey)
        return EmptyFlow()
    }

    override fun flowEnabledByGroup(group: String): Flow<List<RssSource>> {
        calls.add("flowEnabledByGroup:" + group)
        return EmptyFlow()
    }

    override fun flowEnabledGroups(): Flow<List<String>> {
        calls.add("flowEnabledGroups")
        return EmptyFlow()
    }

    override fun flowAll(): Flow<List<RssSource>> {
        calls.add("flowAll")
        return EmptyFlow()
    }

    override fun flowGroups(): Flow<List<String>> {
        calls.add("flowGroups")
        return EmptyFlow()
    }

    override fun getByKey(key: String): RssSource? {
        calls.add("getByKey:" + key)
        return byKey
    }

    override fun getRssSources(vararg sourceUrls: String): List<RssSource> {
        calls.add("getRssSources:" + sourceUrls.joinToString(","))
        return byIds
    }

    override fun getByGroup(group: String): List<RssSource> {
        calls.add("getByGroup:" + group)
        return byGroup
    }

    override fun insert(vararg rssSource: RssSource) {
        calls.add("insert:" + rssSource.joinToString(",") { it.sourceUrl })
    }

    override fun update(vararg rssSource: RssSource) {
        calls.add("update:" + rssSource.joinToString(",") { it.sourceUrl + "#" + it.customOrder + "#" + it.enabled + "#" + it.sourceGroup })
    }

    override suspend fun updateRedirectPolicy(sourceUrl: String, redirectPolicy: String) {
        calls.add("updateRedirectPolicy:" + sourceUrl + ":" + redirectPolicy)
    }

    override fun delete(sourceUrl: String) {
        calls.add("delete:" + sourceUrl)
    }

    override fun enable(sourceUrl: String, enable: Boolean) {
        calls.add("enable:" + sourceUrl + ":" + enable)
    }
}
