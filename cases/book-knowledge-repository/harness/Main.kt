package io.legado.app.data.repository

import io.legado.app.data.dao.BookKnowledgeDao
import io.legado.app.data.entities.BookCharacterEvent
import io.legado.app.data.entities.BookCharacterProfile
import io.legado.app.data.entities.BookCharacterRelation
import io.legado.app.data.entities.BookKnowledgeEntry
import io.legado.app.data.entities.BookOutlineNode
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/** golden harness for BookKnowledgeRepository（薄转发 + 参数夹取）。 */
object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append("\\\"")
                '\\' -> b.append("\\\\")
                '\n' -> b.append("\\n")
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

    private fun <T> runBlocking(block: suspend () -> T): T {
        var value: Any? = null
        var failure: Throwable? = null
        var done = false
        block.startCoroutine(
            Continuation(EmptyCoroutineContext) { result ->
                done = true
                if (result.isSuccess) value = result.getOrNull() else failure = result.exceptionOrNull()
            },
        )
        if (!done) throw IllegalStateException("suspended unexpectedly")
        val thrown = failure
        if (thrown != null) throw thrown
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    private fun value(v: Int?): String = if (v == null) "null" else v.toString()

    private fun value(v: String?): String = if (v == null) "null" else v

    private class FakeDao : BookKnowledgeDao {
        val log = mutableListOf<String>()

        override suspend fun searchCharacterProfiles(bookUrl: String, query: String, limit: Int): List<BookCharacterProfile> {
            log.add("searchProfiles(" + bookUrl + "|" + query + "|" + limit + ")")
            return listOf(BookCharacterProfile("p1", bookUrl, "Alice"))
        }

        override suspend fun getCharacterProfiles(bookUrl: String, limit: Int): List<BookCharacterProfile> {
            log.add("getProfiles(" + bookUrl + "|" + limit + ")")
            return listOf(BookCharacterProfile("p2", bookUrl, "Bob"))
        }

        override suspend fun getCharacterProfile(bookUrl: String, idOrName: String): BookCharacterProfile? {
            log.add("getProfile(" + bookUrl + "|" + idOrName + ")")
            return null
        }

        override suspend fun getCharacterEvents(
            bookUrl: String,
            characterId: String?,
            maxChapterIndex: Int?,
            limit: Int,
        ): List<BookCharacterEvent> {
            log.add("events(" + bookUrl + "|" + value(characterId) + "|" + value(maxChapterIndex) + "|" + limit + ")")
            return emptyList()
        }

        override suspend fun getCharacterRelations(bookUrl: String, characterId: String, limit: Int): List<BookCharacterRelation> {
            log.add("relations(" + bookUrl + "|" + characterId + "|" + limit + ")")
            return emptyList()
        }

        override suspend fun getBookCharacterRelations(bookUrl: String, limit: Int): List<BookCharacterRelation> {
            log.add("bookRelations(" + bookUrl + "|" + limit + ")")
            return emptyList()
        }

        override suspend fun searchKnowledgeEntries(
            bookUrl: String,
            query: String,
            type: String?,
            chapterIndex: Int?,
            limit: Int,
        ): List<BookKnowledgeEntry> {
            log.add("searchEntries(" + bookUrl + "|" + query + "|" + value(type) + "|" + value(chapterIndex) + "|" + limit + ")")
            return emptyList()
        }

        override suspend fun getOutlineNodes(
            bookUrl: String,
            chapterIndex: Int?,
            nodeType: String?,
            limit: Int,
        ): List<BookOutlineNode> {
            log.add("outline(" + bookUrl + "|" + value(chapterIndex) + "|" + value(nodeType) + "|" + limit + ")")
            return emptyList()
        }

        override suspend fun upsertCharacterProfile(profile: BookCharacterProfile) {
            log.add("upsertProfile=" + profile.id + "/" + profile.name)
        }

        override suspend fun upsertCharacterEvent(event: BookCharacterEvent) {
            log.add("upsertEvent=" + event.id + "/" + event.content)
        }

        override suspend fun upsertCharacterRelation(relation: BookCharacterRelation) {
            log.add("upsertRelation=" + relation.id + "/" + relation.relationType)
        }

        override suspend fun upsertKnowledgeEntry(entry: BookKnowledgeEntry) {
            log.add("upsertEntry=" + entry.id + "/" + entry.type)
        }

        override suspend fun upsertOutlineNode(node: BookOutlineNode) {
            log.add("upsertOutline=" + node.id + "/" + node.nodeType)
        }

        override suspend fun deleteCharacterProfile(bookUrl: String, characterId: String) {
            log.add("deleteProfile(" + bookUrl + "|" + characterId + ")")
        }

        override suspend fun deleteRelationsForCharacter(characterId: String) {
            log.add("deleteRelations(" + characterId + ")")
        }

        override suspend fun deleteEventsForCharacter(bookUrl: String, characterId: String) {
            log.add("deleteEvents(" + bookUrl + "|" + characterId + ")")
        }

        override suspend fun deleteCharacterRelation(relationId: String) {
            log.add("deleteRelation(" + relationId + ")")
        }

        override suspend fun deleteKnowledgeEntry(entryId: String) {
            log.add("deleteEntry(" + entryId + ")")
        }
    }

    private fun calls(name: String, log: MutableList<String>) {
        rec(name, "calls=" + log.joinToString(","))
        log.clear()
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val dao = FakeDao()
        val repo = BookKnowledgeRepository(dao)

        // s1 搜索人物：query 去空白 + limit 夹到 1..30
        runBlocking { repo.searchCharacterProfiles("m1", "  alice  ", 0) }
        runBlocking { repo.searchCharacterProfiles("m1", " bob ", 99) }
        runBlocking { repo.searchCharacterProfiles("m1", "carol", 5) }
        calls("s1_search_profiles", dao.log)

        // s2 人物列取：limit 夹到 1..MAX_CHARACTER_PROFILES(500)
        runBlocking { repo.getCharacterProfiles("m1", 0) }
        runBlocking { repo.getCharacterProfiles("m1", 100000) }
        runBlocking { repo.getCharacterProfiles("m1", 120) }
        rec("s2_get_profiles", "max=" + BookKnowledgeRepository.MAX_CHARACTER_PROFILES)
        calls("s2_get_profiles", dao.log)

        // s3 单个人物：idOrName 去空白
        runBlocking { repo.getCharacterProfile("m1", "  p1  ") }
        runBlocking { repo.getCharacterProfile("m1", "Alice") }
        calls("s3_get_profile", dao.log)

        // s4 事记：limit 夹到 1..80，可空参数原样传递
        runBlocking { repo.getCharacterEvents("m1", null, null, -5) }
        runBlocking { repo.getCharacterEvents("m1", "p1", 12, 1000) }
        calls("s4_events", dao.log)

        // s5 人物关系：limit 夹到 1..80
        runBlocking { repo.getCharacterRelations("m1", "p1", 0) }
        runBlocking { repo.getCharacterRelations("m1", "p1", 999) }
        calls("s5_relations", dao.log)

        // s6 全书关系：limit 夹到 1..200
        runBlocking { repo.getBookCharacterRelations("m1", 9999) }
        runBlocking { repo.getBookCharacterRelations("m1", 3) }
        calls("s6_book_relations", dao.log)

        // s7 知识检索：query 去空白、type 空白转 null、limit 夹到 1..80
        runBlocking { repo.searchKnowledgeEntries("m1", "  sword  ", "  ", null, 0) }
        runBlocking { repo.searchKnowledgeEntries("m1", "map", " rule ", 5, 999) }
        calls("s7_knowledge_search", dao.log)

        // s8 大纲：nodeType 空白转 null、limit 夹到 1..80
        runBlocking { repo.getOutlineNodes("m1", null, "   ", 999) }
        runBlocking { repo.getOutlineNodes("m1", 7, " arc ", 0) }
        calls("s8_outline", dao.log)

        // s9 五类 upsert 原样透传
        runBlocking { repo.upsertCharacterProfile(BookCharacterProfile("p9", "m1", "Nine")) }
        runBlocking { repo.upsertCharacterEvent(BookCharacterEvent("e9", "m1", "p9", content = "event")) }
        runBlocking { repo.upsertCharacterRelation(BookCharacterRelation("r9", "m1", "p9", "p8", "friend")) }
        runBlocking { repo.upsertKnowledgeEntry(BookKnowledgeEntry("k9", "m1", "location", "Keep", content = "text")) }
        runBlocking { repo.upsertOutlineNode(BookOutlineNode("o9", "m1", nodeType = "arc", title = "Arc", summary = "s")) }
        calls("s9_upserts", dao.log)

        // s10 删除人物：两个开关都开 → 档案 + 关系 + 事记
        runBlocking { repo.deleteCharacterProfile("m1", "p1", deleteRelations = true, deleteEvents = true) }
        calls("s10_delete_profile_both", dao.log)

        // s11 删除人物：两个开关都关 → 只删档案
        runBlocking { repo.deleteCharacterProfile("m1", "p1", deleteRelations = false, deleteEvents = false) }
        calls("s11_delete_profile_none", dao.log)

        // s12 单条删除
        runBlocking { repo.deleteCharacterRelation("r1") }
        runBlocking { repo.deleteKnowledgeEntry("k1") }
        calls("s12_delete_single", dao.log)

        println(render())
    }
}
