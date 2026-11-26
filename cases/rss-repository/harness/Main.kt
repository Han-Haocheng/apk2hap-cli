package io.legado.app.data.repository

import io.legado.app.data.appDb
import io.legado.app.data.dao.BookSourceDaoStub
import io.legado.app.data.dao.CacheDaoStub
import io.legado.app.data.dao.RssArticleDaoStub
import io.legado.app.data.dao.RssSourceDaoStub
import io.legado.app.data.entities.RssSource
import io.legado.app.help.AppCacheManager
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append('\\').append('"')
                '\\' -> b.append('\\').append('\\')
                '\n' -> b.append('\\').append('n')
                else -> if (c.code < 0x20) b.append("\\u%04x".format(c.code)) else b.append(c)
            }
        }
        return b.toString()
    }

    private fun render(): String {
        val sb = StringBuilder("[")
        var first = true
        for ((name, rows) in scenarios) {
            if (!first) sb.append(',')
            first = false
            sb.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { i, row ->
                if (i > 0) sb.append(',')
                sb.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            sb.append("]}")
        }
        sb.append(']')
        return sb.toString()
    }

    private fun <T> runSuspend(block: suspend () -> T): T {
        var value: T? = null
        var failure: Throwable? = null
        val body: suspend () -> Unit = {
            try {
                value = block()
            } catch (t: Throwable) {
                failure = t
            }
        }
        body.startCoroutine(object : Continuation<Unit> {
            override val context = EmptyCoroutineContext
            override fun resumeWith(result: Result<Unit>) {
                result.exceptionOrNull()?.let { failure = it }
            }
        })
        failure?.let { throw it }
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    private val dao = RssSourceDaoStub()
    private val repo = RssRepository(dao)

    private fun calls(): String = dao.calls.joinToString(",")

    private fun source(url: String, order: Int, group: String? = null, enabled: Boolean = true): RssSource =
        RssSource(sourceUrl = url, sourceName = "源" + url, sourceGroup = group, enabled = enabled, customOrder = order)

    private fun resetAll() {
        dao.reset()
        AppCacheManager.calls.clear()
        (appDb.rssSourceDao as RssSourceDaoStub).reset()
        (appDb.rssArticleDao as RssArticleDaoStub).calls.clear()
        (appDb.cacheDao as CacheDaoStub).calls.clear()
    }

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 getEnabledSources 四个入口与分支选择
        resetAll()
        repo.getEnabledSources()
        repo.getEnabledSources("关键词")
        repo.getEnabledSourcesByGroup("组A")
        repo.getEnabledSources("关键词", "组A")
        repo.getEnabledSources("", "组A")
        repo.getEnabledSources("", "")
        rec("s1_enabled_sources", "calls=" + calls())

        // s2 三条 flow 透传
        resetAll()
        repo.flowAll()
        repo.flowGroups()
        repo.getEnabledGroups()
        rec("s2_flow_passthrough", "calls=" + calls())

        // s3 getByKey
        resetAll()
        dao.byKey = source("u1", 3)
        val found = runSuspend { repo.getByKey("u1") }
        rec("s3_get_by_key", "name=" + found?.sourceName + "|calls=" + calls())

        // s4 insertSources
        resetAll()
        runSuspend { repo.insertSources(source("u1", 1), source("u2", 2)) }
        rec("s4_insert", "calls=" + calls())

        // s5 updateSources
        resetAll()
        runSuspend { repo.updateSources(source("u1", 5, "g1", false)) }
        rec("s5_update", "calls=" + calls())

        // s6 updateRedirectPolicy
        resetAll()
        runSuspend { repo.updateRedirectPolicy("u1", "followRedirects") }
        rec("s6_redirect", "calls=" + calls())

        // s7 topSources：minOrder-1 起倒序减
        resetAll()
        dao.minOrderValue = 10
        runSuspend { repo.topSources(source("u5", 5), source("u3", 3)) }
        rec("s7_top", "calls=" + calls())

        // s8 bottomSources：maxOrder+1 起正序加
        resetAll()
        dao.maxOrderValue = 20
        runSuspend { repo.bottomSources(source("u5", 5), source("u3", 3)) }
        rec("s8_bottom", "calls=" + calls())

        // s9 disableSource
        resetAll()
        runSuspend { repo.disableSource(source("u1", 1, "g1", true)) }
        rec("s9_disable", "calls=" + calls())

        // s10 deleteSources：走 SourceHelp，三个 dao + 缓存清理
        resetAll()
        runSuspend { repo.deleteSources(listOf(source("u1", 1), source("u2", 2))) }
        rec(
            "s10_delete_sources",
            "repoDao=" + calls() + "|rss=" + (appDb.rssSourceDao as RssSourceDaoStub).calls.joinToString(",") +
                "|article=" + (appDb.rssArticleDao as RssArticleDaoStub).calls.joinToString(",") +
                "|cache=" + (appDb.cacheDao as CacheDaoStub).calls.joinToString(",") +
                "|appCache=" + AppCacheManager.calls.joinToString(",")
        )

        // s11 deleteByIds：空集合提前返回；非空先取再删
        resetAll()
        runSuspend { repo.deleteByIds(emptySet()) }
        val emptyCalls = calls()
        resetAll()
        dao.byIds = listOf(source("u9", 9))
        runSuspend { repo.deleteByIds(setOf("u9")) }
        rec(
            "s11_delete_by_ids",
            "empty=" + emptyCalls + "|nonEmpty=" + calls() +
                "|rssDeleted=" + (appDb.rssSourceDao as RssSourceDaoStub).calls.joinToString(",")
        )

        // s12 saveOrder：index+1
        resetAll()
        runSuspend { repo.saveOrder(listOf(source("u1", 7), source("u2", 8))) }
        rec("s12_save_order", "calls=" + calls())

        // s13 normalizeOrder：按 dao.all 顺序 index+1
        resetAll()
        dao.allValue = listOf(source("u1", 30), source("u2", 10), source("u3", 20))
        runSuspend { repo.normalizeOrder() }
        rec("s13_normalize", "calls=" + calls())

        // s14 setEnabled：空集合提前返回
        resetAll()
        runSuspend { repo.setEnabled(emptySet(), true) }
        val emptyDisabled = calls()
        resetAll()
        dao.byIds = listOf(source("u1", 1, null, true), source("u2", 2, null, true))
        runSuspend { repo.setEnabled(setOf("u1", "u2"), false) }
        rec("s14_set_enabled", "empty=" + emptyDisabled + "|nonEmpty=" + calls())

        // s15 addGroup / removeGroup：copy().addGroup 走实体的 splitNotBlank 语义
        resetAll()
        dao.byIds = listOf(source("u1", 1, "a,b"))
        runSuspend { repo.addGroup(setOf("u1"), "c") }
        val addCalls = calls()
        resetAll()
        dao.byIds = listOf(source("u1", 1, "a,b,c"))
        runSuspend { repo.removeGroup(setOf("u1"), "a") }
        val removeCalls = calls()
        resetAll()
        dao.byIds = listOf(source("u1", 1, null))
        runSuspend { repo.addGroup(setOf("u1"), "x,y") }
        rec("s15_group_add_remove", "add=" + addCalls + "|remove=" + removeCalls + "|fromNull=" + calls())

        // s16 renameGroup：删旧组、加新组（新组为空则只删）
        resetAll()
        dao.byGroup = listOf(source("u1", 1, "a,b"))
        runSuspend { repo.renameGroup("a", "c") }
        val renameCalls = calls()
        resetAll()
        dao.byGroup = listOf(source("u1", 1, "a,b"))
        runSuspend { repo.renameGroup("a", "") }
        rec("s16_rename_group", "withNew=" + renameCalls + "|withoutNew=" + calls())

        // s17 deleteGroup：一次删多个组
        resetAll()
        dao.byGroup = listOf(source("u1", 1, "a,b"))
        runSuspend { repo.deleteGroup("a") }
        rec("s17_delete_group", "calls=" + calls())

        // s18 极值读取
        resetAll()
        dao.minOrderValue = -3
        dao.maxOrderValue = 42
        rec("s18_orders", "min=" + repo.getMinOrder() + "|max=" + repo.getMaxOrder() + "|calls=" + calls())

        println(render())
    }
}
