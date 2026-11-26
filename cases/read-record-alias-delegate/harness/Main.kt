package io.legado.app.ui.book.read

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.readRecord.ReadRecord
import io.legado.app.data.entities.readRecord.ReadRecordAliasAction
import io.legado.app.data.entities.readRecord.ReadRecordAliasDecision
import io.legado.app.data.entities.readRecord.ReadRecordIdentity
import io.legado.app.data.local.preferences.LocalPreferencesKeys
import io.legado.app.data.repository.ReadRecordRepository
import io.legado.app.data.repository.SettingsRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking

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

    private fun record(deviceId: String, name: String, author: String, readTime: Long): ReadRecord =
        ReadRecord(deviceId, name, author, readTime)

    private class Harness {
        val repo = ReadRecordRepository()
        val prefs = SettingsRepository()
        var activeDialog = false
        val conflicts = ArrayList<String>()
        var dismissCount = 0
        val delegate = ReadRecordAliasDelegate(
            scope = CoroutineScope(Dispatchers.Default),
            localPreferencesRepository = prefs,
            readRecordRepository = repo,
            hasActiveDialog = { activeDialog },
            showConflict = { book, readTime ->
                conflicts.add(book.name + "/" + book.author + "/" + readTime)
            },
            dismissDialog = { dismissCount++ },
        )

        fun merges(): String {
            if (repo.mergeCalls.isEmpty()) return "[]"
            val parts = ArrayList<String>()
            for (call in repo.mergeCalls) {
                parts.add(
                    call.target.deviceId + ":" + call.target.bookName + "/" + call.target.bookAuthor +
                        "x" + call.sources.size + "[" + call.sources.joinToString(",") { it.deviceId } + "]"
                )
            }
            return "[" + parts.joinToString(";") + "]"
        }

        fun lastWrite(): String = prefs.writes.lastOrNull()?.second ?: "<none>"

        fun writes(): Int = prefs.writes.size
    }

    private val book = Book(name = "书名甲", author = "作者甲")
    private val bookKey = ReadRecordIdentity.key(book.name, book.author)
    private val prefKey = LocalPreferencesKeys.READ_RECORD_ALIAS_DECISIONS.name

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 已有对话框时直接返回
        val h1 = Harness()
        h1.activeDialog = true
        h1.repo.unknownAuthorRecords = listOf(record("d1", book.name, "", 10L))
        runBlocking { h1.delegate.check(book) }
        rec("s1_dialog_active", "queries=" + h1.repo.unknownAuthorQueries.size +
            "|conflicts=" + h1.conflicts.size + "|merges=" + h1.merges())

        // s2 作者规范化后为空 → 视为未知作者，跳过
        val h2 = Harness()
        h2.repo.unknownAuthorRecords = listOf(record("d1", "书名甲", "", 10L))
        runBlocking { h2.delegate.check(Book(name = "书名甲", author = "　")) }
        rec("s2_author_blank", "authorNorm=[" + ReadRecordIdentity.author("　") + "]|queries=" +
            h2.repo.unknownAuthorQueries.size + "|conflicts=" + h2.conflicts.size)

        // s3 没有未知作者记录
        val h3 = Harness()
        runBlocking { h3.delegate.check(book) }
        rec("s3_no_sources", "queries=" + h3.repo.unknownAuthorQueries.size +
            "|copiesQueries=" + h3.repo.countShelfCopiesQueries.size +
            "|conflicts=" + h3.conflicts.size)

        // s4 已有 merge 决定且副本唯一 → 自动合并
        val h4 = Harness()
        h4.repo.unknownAuthorRecords = listOf(
            record("d1", "书名甲", "", 10L),
            record("d1", "书名甲", "", 20L),
            record("d2", "书名甲", "", 30L),
        )
        h4.prefs.strings[prefKey] = ReadRecordAliasDecision.encode(bookKey, ReadRecordAliasAction.MERGE)
        h4.repo.shelfCopies = 1
        runBlocking { h4.delegate.check(book) }
        rec("s4_auto_merge", "conflicts=" + h4.conflicts.size + "|dismissed=" + h4.dismissCount +
            "|merges=" + h4.merges())

        // s5 同书名副本 >1 → 历史决定不可沿用，重新确认
        val h5 = Harness()
        h5.repo.unknownAuthorRecords = listOf(
            record("d1", "书名甲", "", 10L),
            record("d2", "书名甲", "", 32L),
        )
        h5.prefs.strings[prefKey] = ReadRecordAliasDecision.encode(bookKey, ReadRecordAliasAction.MERGE)
        h5.repo.shelfCopies = 2
        runBlocking { h5.delegate.check(book) }
        rec("s5_ambiguous", "conflicts=" + h5.conflicts.joinToString(";") + "|merges=" + h5.merges())

        // s6 resolve(merge=true, remember=true)：写决定 + 合并
        runBlocking { h5.delegate.resolve(true, true) }
        rec("s6_resolve_merge_remember", "dismissed=" + h5.dismissCount + "|writes=" + h5.writes() +
            "|value=[" + h5.lastWrite() + "]|merges=" + h5.merges())
        runBlocking { h5.delegate.resolve(true, true) }
        rec("s6_resolve_merge_remember", "secondCall=dismissed:" + h5.dismissCount + ",writes:" + h5.writes() +
            ",merges:" + h5.repo.mergeCalls.size)

        // s7 resolve(merge=false, remember=true)：写 keep
        val h7 = Harness()
        h7.repo.unknownAuthorRecords = listOf(record("d1", "书名甲", "", 5L))
        runBlocking { h7.delegate.check(book) }
        runBlocking { h7.delegate.resolve(false, true) }
        rec("s7_resolve_keep", "writes=" + h7.writes() + "|value=[" + h7.lastWrite() + "]|merges=" + h7.merges())

        // s8 resolve(merge=true, remember=false)：不写决定，仍合并
        val h8 = Harness()
        h8.repo.unknownAuthorRecords = listOf(record("d1", "书名甲", "", 5L))
        runBlocking { h8.delegate.check(book) }
        h8.delegate.resolve(true, false)
        rec("s8_resolve_no_remember", "writes=" + h8.writes() + "|value=[" + h8.lastWrite() + "]" +
            "|merges=" + h8.merges())

        // s9 记住决定时替换同键旧值、保留其它键
        val otherBook = Book(name = "另一本", author = "另一作者")
        val otherKey = ReadRecordIdentity.key(otherBook.name, otherBook.author)
        val h9 = Harness()
        h9.repo.unknownAuthorRecords = listOf(record("d1", "书名甲", "", 5L))
        h9.prefs.strings[prefKey] = listOf(
            ReadRecordAliasDecision.encode(otherKey, ReadRecordAliasAction.KEEP),
            ReadRecordAliasDecision.encode(bookKey, ReadRecordAliasAction.MERGE),
            "",
        ).joinToString("\n")
        h9.repo.shelfCopies = 2
        runBlocking { h9.delegate.check(book) }
        runBlocking { h9.delegate.resolve(false, true) }
        rec("s9_replace_old", "writes=" + h9.writes() + "|value=[" + h9.lastWrite() + "]")

        // s10 清除所有决定
        val h10 = Harness()
        h10.prefs.strings[prefKey] = ReadRecordAliasDecision.encode(bookKey, ReadRecordAliasAction.MERGE)
        h10.delegate.clearDecisions()
        rec("s10_clear", "writes=" + h10.writes() + "|value=[" + h10.lastWrite() + "]")

        // s11 没有待处理项时 resolve 只关框
        val h11 = Harness()
        h11.delegate.resolve(true, true)
        rec("s11_resolve_without_pending", "dismissed=" + h11.dismissCount + "|writes=" + h11.writes() +
            "|merges=" + h11.merges())

        // s12 身份规范化与决定编码/解析
        rec("s12_identity_codec", "name=[" + ReadRecordIdentity.bookName("　书名 \n 甲　") + "]|" +
            "author=[" + ReadRecordIdentity.author(" 作者　甲 ") + "]|key=[" +
            ReadRecordIdentity.key("书名 \u3000 甲", "作者 甲") + "]")
        val encoded = ReadRecordAliasDecision.encode(bookKey, ReadRecordAliasAction.KEEP)
        rec("s12_identity_codec", "encoded=[" + encoded + "]|" +
            "roundtrip=" + ReadRecordAliasDecision.decode(encoded, bookKey) +
            "|wrongKey=" + ReadRecordAliasDecision.decode(encoded, otherKey) +
            "|junk=" + ReadRecordAliasDecision.decode("junk line", bookKey))
        rec("s12_identity_codec", "removed=[" + ReadRecordAliasDecision.removeForKey(
            listOf(encoded, ReadRecordAliasDecision.encode(otherKey, ReadRecordAliasAction.MERGE), "  ").joinToString("\n"),
            bookKey,
        ) + "]")

        print(render())
    }
}
