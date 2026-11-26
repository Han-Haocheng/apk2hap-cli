package io.legado.app.help

import io.legado.app.data.AppDatabase
import io.legado.app.data.AppDbHolder
import io.legado.app.data.BookDao
import io.legado.app.data.RssSourceDao
import io.legado.app.utils.FileUtils
import io.legado.app.utils.MD5Utils
import io.legado.app.utils.externalFiles
import io.legado.app.utils.getFile
import splitties.init.appCtx
import java.io.File
import java.nio.file.Files
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 闭包内 harness：驱动 RuleBigDataHelp（object 单例）跑 12 个确定性场景。
 * 全部落在临时目录（路径从不打印）；appDb 换成内存 DAO；协程同步执行。
 */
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

    private fun <T> runBlockingStub(block: suspend () -> T): T {
        var holder: Result<T>? = null
        block.startCoroutine(Continuation<T>(EmptyCoroutineContext) { holder = it })
        val got = holder ?: error("harness: suspend 块未同步完成")
        return got.getOrThrow()
    }

    private class FakeBookDao : BookDao {
        var known: Set<String> = emptySet()
        override suspend fun has(bookUrl: String): Boolean = known.contains(bookUrl)
    }

    private class FakeRssDao : RssSourceDao {
        var known: Set<String> = emptySet()
        override suspend fun has(key: String): Boolean = known.contains(key)
    }

    private fun bookData(): File = File(FileUtils.getPath(appCtx.externalFiles, "ruleData", "book"))

    private fun rssData(): File = File(FileUtils.getPath(appCtx.externalFiles, "ruleData", "rss"))

    private fun md5(text: String): String = MD5Utils.md5Encode(text)

    private fun bookUrlFile(bookUrl: String): File =
        File(FileUtils.getPath(bookData(), md5(bookUrl), "bookUrl.txt"))

    @JvmStatic
    fun main(args: Array<String>) {
        val root = Files.createTempDirectory("arkts-rb-").toFile()
        appCtx.filesDir = File(root, "files")
        appCtx.externalFilesDir = File(root, "external").also { it.mkdirs() }
        val bookDao = FakeBookDao()
        val rssDao = FakeRssDao()
        val db = AppDatabase()
        db.bookDao = bookDao
        db.rssSourceDao = rssDao
        AppDbHolder.current = db

        // s1 书籍变量落盘/读取 + bookUrl.txt
        RuleBigDataHelp.putBookVariable("book://b1", "k1", "v1")
        rec("s1_book_roundtrip", "get=" + RuleBigDataHelp.getBookVariable("book://b1", "k1"))
        rec("s1_book_roundtrip", "has=" + RuleBigDataHelp.hasBookVariable("book://b1", "k1"))
        rec("s1_book_roundtrip", "bookUrlTxt=" + bookUrlFile("book://b1").readText())

        // s2 value=null：删值文件，bookUrl.txt 保留
        RuleBigDataHelp.putBookVariable("book://b1", "k1", null)
        rec("s2_book_null_deletes", "get=" + RuleBigDataHelp.getBookVariable("book://b1", "k1"))
        rec("s2_book_null_deletes", "has=" + RuleBigDataHelp.hasBookVariable("book://b1", "k1"))
        rec("s2_book_null_deletes", "bookUrlTxtExists=" + bookUrlFile("book://b1").exists())

        // s3 可空 key：getBookVariable(key=null) 与 key="" 同一个 md5
        RuleBigDataHelp.putBookVariable("book://b2", "", "empty-key-value")
        rec("s3_null_key", "getByNull=" + RuleBigDataHelp.getBookVariable("book://b2", null))
        rec("s3_null_key", "hasByEmpty=" + RuleBigDataHelp.hasBookVariable("book://b2", ""))

        // s4 has 前后
        rec("s4_has_flags", "before=" + RuleBigDataHelp.hasBookVariable("book://b9", "nope"))
        RuleBigDataHelp.putBookVariable("book://b9", "yes", "1")
        rec("s4_has_flags", "after=" + RuleBigDataHelp.hasBookVariable("book://b9", "yes"))

        // s5 章节变量：两级 md5 目录 + 书级 bookUrl.txt
        RuleBigDataHelp.putChapterVariable("book://b3", "chapter://c1", "k", "v")
        rec("s5_chapter_roundtrip", "get=" + RuleBigDataHelp.getChapterVariable("book://b3", "chapter://c1", "k"))
        rec("s5_chapter_roundtrip", "missing=" + RuleBigDataHelp.getChapterVariable("book://b3", "chapter://c1", "nope"))
        rec("s5_chapter_roundtrip", "bookUrlTxt=" + bookUrlFile("book://b3").readText())

        // s6 章节变量 value=null
        RuleBigDataHelp.putChapterVariable("book://b3", "chapter://c1", "k", null)
        rec("s6_chapter_null_deletes", "get=" + RuleBigDataHelp.getChapterVariable("book://b3", "chapter://c1", "k"))

        // s7 RSS 变量：值 + 两个 origin.txt（源级与链接级）
        RuleBigDataHelp.putRssVariable("rss://o1", "rss://l1", "k", "v")
        val rssOrigin = File(FileUtils.getPath(rssData(), md5("rss://o1"), "origin.txt"))
        val rssLinkOrigin = File(FileUtils.getPath(rssData(), md5("rss://o1"), md5("rss://l1"), "origin.txt"))
        rec("s7_rss_roundtrip", "get=" + RuleBigDataHelp.getRssVariable("rss://o1", "rss://l1", "k"))
        rec("s7_rss_roundtrip", "originTxt=" + rssOrigin.readText())
        rec("s7_rss_roundtrip", "linkOriginTxt=" + rssLinkOrigin.readText())

        // s8 RSS value=null：只删值文件
        RuleBigDataHelp.putRssVariable("rss://o1", "rss://l1", "k", null)
        rec("s8_rss_null_deletes", "get=" + RuleBigDataHelp.getRssVariable("rss://o1", "rss://l1", "k"))
        rec(
            "s8_rss_null_deletes",
            "originKept=" + rssOrigin.exists() + "|linkOriginKept=" + rssLinkOrigin.exists(),
        )

        // s9 三个 getter 的缺失分支
        rec("s9_missing", "book=" + RuleBigDataHelp.getBookVariable("book://none", "k"))
        rec("s9_missing", "chapter=" + RuleBigDataHelp.getChapterVariable("book://none", "c", "k"))
        rec("s9_missing", "rss=" + RuleBigDataHelp.getRssVariable("rss://none", "rss://l", "k"))

        // s10 clearInvalid(book)：保留有效书、清空无效书目录（目录本身保留，因为 deleteRootDir=false）
        val bd = bookData()
        val keep = File(FileUtils.getPath(bd, md5("book://keep")))
        keep.mkdirs()
        File(keep, "bookUrl.txt").writeText("book://keep")
        File(keep, "value.txt").writeText("v")
        val drop = File(FileUtils.getPath(bd, md5("book://drop")))
        drop.mkdirs()
        File(drop, "bookUrl.txt").writeText("book://drop")
        File(drop, "value.txt").writeText("v")
        val noUrl = File(FileUtils.getPath(bd, md5("book://nourl")))
        noUrl.mkdirs()
        File(noUrl, "value.txt").writeText("v")
        File(bd, "stray.txt").writeText("x")
        bookDao.known = setOf("book://keep")
        runBlockingStub { RuleBigDataHelp.clearInvalid() }
        rec(
            "s10_clear_invalid_book",
            "keepValue=" + File(keep, "value.txt").exists() + "|keepUrl=" + File(keep, "bookUrl.txt").exists(),
        )
        rec("s10_clear_invalid_book", "dropDir=" + drop.exists() + "|dropChildren=" + (drop.listFiles()?.size ?: -1))
        rec("s10_clear_invalid_book", "noUrlDir=" + noUrl.exists() + "|noUrlChildren=" + (noUrl.listFiles()?.size ?: -1))
        rec("s10_clear_invalid_book", "stray=" + File(bd, "stray.txt").exists())

        // s11 clearInvalid(rss)：同形，源级 origin.txt 判定
        val rd = rssData()
        val rKeep = File(FileUtils.getPath(rd, md5("rss://keep")))
        rKeep.mkdirs()
        File(rKeep, "origin.txt").writeText("rss://keep")
        File(rKeep, "value.txt").writeText("v")
        val rDrop = File(FileUtils.getPath(rd, md5("rss://drop")))
        rDrop.mkdirs()
        File(rDrop, "origin.txt").writeText("rss://drop")
        val rNoUrl = File(FileUtils.getPath(rd, md5("rss://nourl")))
        rNoUrl.mkdirs()
        File(rNoUrl, "value.txt").writeText("v")
        rssDao.known = setOf("rss://keep")
        runBlockingStub { RuleBigDataHelp.clearInvalid() }
        rec(
            "s11_clear_invalid_rss",
            "keepValue=" + File(rKeep, "value.txt").exists() + "|keepOrigin=" + File(rKeep, "origin.txt").exists(),
        )
        rec("s11_clear_invalid_rss", "dropDir=" + rDrop.exists() + "|dropChildren=" + (rDrop.listFiles()?.size ?: -1))
        rec(
            "s11_clear_invalid_rss",
            "noUrlDir=" + rNoUrl.exists() + "|noUrlChildren=" + (rNoUrl.listFiles()?.size ?: -1),
        )

        // s12 空串值 ≠ null：文件存在且读出空串
        RuleBigDataHelp.putBookVariable("book://b4", "k", "")
        rec("s12_empty_value", "get='" + RuleBigDataHelp.getBookVariable("book://b4", "k") + "'")
        rec("s12_empty_value", "has=" + RuleBigDataHelp.hasBookVariable("book://b4", "k"))

        println(render())
    }
}
