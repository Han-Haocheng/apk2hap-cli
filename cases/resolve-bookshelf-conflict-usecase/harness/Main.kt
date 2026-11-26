package io.legado.app.domain.usecase

import io.legado.app.constant.AppLog
import io.legado.app.constant.BookType
import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.repository.BookRepository
import io.legado.app.data.repository.BookSource
import io.legado.app.data.repository.BookSourceRepository
import io.legado.app.model.webBook.WebBook
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 闭包内 harness：驱动 ResolveBookshelfConflictUseCase 跑 12 个确定性场景。
 * 依赖全部换成内存替身：仓库是 Map、换源用例只记调用、WebBook 抓取换成注入函数、withContext 直通。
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

    private class Rig {
        val repo = BookRepository()
        val sources = BookSourceRepository()
        val change = ChangeBookSourceUseCase()
        val useCase = ResolveBookshelfConflictUseCase(repo, sources, change)
    }

    private fun resetStubs() {
        WebBook.bookInfoCalls = 0
        WebBook.chapterListCalls = 0
        WebBook.bookInfo = { _, book -> Result.success(book) }
        WebBook.chapterList = { _, _ -> Result.success(emptyList()) }
        AppLog.entries.clear()
    }

    private fun book(url: String, name: String, tocUrl: String = "https://toc"): Book = Book().also {
        it.bookUrl = url
        it.name = name
        it.origin = "src://a"
        it.tocUrl = tocUrl
    }

    private fun ch(index: Int): BookChapter = BookChapter().also {
        it.index = index
        it.title = "第" + index + "章"
        it.url = "u" + index
    }

    private fun fields(b: Book): String =
        "group=" + b.group + "|tag=" + b.customTag + "|author=" + b.author +
            "|dur=" + b.durChapterIndex + "|cfg=" + b.readConfig + "|wc=" + b.wordCount

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 无旧书：插入新书 + 清掉 notShelf 位
        resetStubs()
        val rig1 = Rig()
        val nb1 = book("book://new1", "新书")
        nb1.type = BookType.text or BookType.notShelf
        val r1 = runBlockingStub {
            rig1.useCase.coexist("book://none", nb1, ChangeSourceMigrationOptions(), listOf(ch(1), ch(2)))
        }
        rec(
            "s1_coexist_insert_new",
            "same=" + (r1 === nb1) + "|type=" + nb1.type + "|inserted=" + rig1.repo.inserted.size +
                "|chapters=" + rig1.repo.insertedChapters.size,
        )

        // s2 有旧书：按默认选项全量复制，旧书不被改
        resetStubs()
        val rig2 = Rig()
        val old2 = book("book://old", "旧书")
        old2.group = 42L
        old2.customTag = "玄幻"
        old2.customIntro = "简介"
        old2.remark = "备注"
        old2.author = "作者A"
        old2.readConfig = "cfg"
        old2.wordCount = "10万字"
        old2.customCoverUrl = "cover://old"
        old2.durChapterIndex = 3
        old2.durChapterTitle = "第三章"
        old2.durChapterPos = 7
        old2.durChapterTime = 999L
        rig2.repo.books["book://old"] = old2
        val nb2 = book("book://new2", "新书2")
        runBlockingStub { rig2.useCase.coexist("book://old", nb2, ChangeSourceMigrationOptions(), listOf(ch(1))) }
        rec("s2_coexist_copy_fields", fields(nb2) + "|cover=" + nb2.customCoverUrl)
        rec("s2_coexist_copy_fields", "oldIntact=" + (old2.group == 42L) + "|inserted=" + rig2.repo.inserted.size)

        // s3 选项全关：只有 wordCount 的回填仍然生效（那是 target 侧判空，不受开关控制）
        resetStubs()
        val rig3 = Rig()
        rig3.repo.books["book://old3"] = old2
        val optsOff = ChangeSourceMigrationOptions(
            migrateReadingProgress = false,
            migrateGroup = false,
            migrateCover = false,
            migrateCategory = false,
            migrateRemark = false,
            migrateAuthor = false,
            migrateReadConfig = false,
        )
        val nb3 = book("book://new3", "新书3")
        runBlockingStub { rig3.useCase.coexist("book://old3", nb3, optsOff, listOf(ch(1))) }
        rec("s3_options_off", fields(nb3) + "|cover=" + nb3.customCoverUrl)

        // s4 chapters=null：tocUrl 为空 → 先拉详情再拉目录
        resetStubs()
        val rig4 = Rig()
        rig4.sources.sources["src://a"] = BookSource()
        WebBook.bookInfo = { _, b ->
            b.tocUrl = "https://toc-loaded"
            Result.success(b)
        }
        WebBook.chapterList = { _, _ -> Result.success(listOf(ch(1), ch(2))) }
        val nb4 = book("book://new4", "新书4", tocUrl = "")
        runBlockingStub { rig4.useCase.coexist("book://none", nb4, ChangeSourceMigrationOptions(), null) }
        rec(
            "s4_null_chapters_load",
            "bookInfo=" + WebBook.bookInfoCalls + "|chapters=" + rig4.repo.insertedChapters.size +
                "|toc=" + nb4.tocUrl,
        )

        // s5 目录拉取失败：共存降级继续（不抛、不写章节、记日志）
        resetStubs()
        val rig5 = Rig()
        rig5.sources.sources["src://a"] = BookSource()
        WebBook.chapterList = { _, _ -> Result.failure(Exception("net down")) }
        val nb5 = book("book://new5", "新书5")
        val r5 = runBlockingStub { rig5.useCase.coexist("book://none", nb5, ChangeSourceMigrationOptions(), null) }
        rec(
            "s5_load_failure_degrades",
            "returned=" + (r5 === nb5) + "|chapters=" + rig5.repo.insertedChapters.size +
                "|logs=" + AppLog.entries.joinToString(";"),
        )

        // s6 migrate + 显式空目录：抛 BookTocUnavailableException，不插书
        resetStubs()
        val rig6 = Rig()
        var ex6: BookTocUnavailableException? = null
        try {
            runBlockingStub {
                rig6.useCase.migrate("book://none", book("book://new6", "新书6"), ChangeSourceMigrationOptions(), emptyList())
            }
        } catch (e: BookTocUnavailableException) {
            ex6 = e
        }
        rec(
            "s6_migrate_empty_throws",
            "msg=" + ex6?.message + "|bookName=" + ex6?.bookName + "|cause=" + (ex6?.cause != null) +
                "|inserted=" + rig6.repo.inserted.size,
        )

        // s7 migrate + chapters=null 且拉取失败：loadChapters 抛，带 cause
        resetStubs()
        val rig7 = Rig()
        rig7.sources.sources["src://a"] = BookSource()
        WebBook.chapterList = { _, _ -> Result.failure(Exception("boom")) }
        var ex7: BookTocUnavailableException? = null
        try {
            runBlockingStub {
                rig7.useCase.migrate("book://none", book("book://new7", "新书7"), ChangeSourceMigrationOptions(), null)
            }
        } catch (e: BookTocUnavailableException) {
            ex7 = e
        }
        rec(
            "s7_migrate_load_failure",
            "msg=" + ex7?.message + "|cause=" + ex7?.cause?.message + "|logs=" + AppLog.entries.joinToString(";") +
                "|changeTo=" + rig7.change.changeToCalls,
        )

        // s8 migrate + 有旧书：委托 changeTo，自己不插书
        resetStubs()
        val rig8 = Rig()
        rig8.repo.books["book://old8"] = book("book://old8", "旧书8")
        val nb8 = book("book://new8", "新书8")
        runBlockingStub {
            rig8.useCase.migrate("book://old8", nb8, ChangeSourceMigrationOptions(), listOf(ch(1), ch(2)))
        }
        rec(
            "s8_migrate_change_to",
            "calls=" + rig8.change.changeToCalls + "|old=" + rig8.change.lastOldBook?.bookUrl +
                "|chapters=" + rig8.change.lastChapters.size + "|inserted=" + rig8.repo.inserted.size,
        )

        // s9 migrate + 无旧书：走插入分支
        resetStubs()
        val rig9 = Rig()
        runBlockingStub {
            rig9.useCase.migrate("book://none", book("book://new9", "新书9"), ChangeSourceMigrationOptions(), listOf(ch(1)))
        }
        rec(
            "s9_migrate_insert",
            "inserted=" + rig9.repo.inserted.size + "|chapters=" + rig9.repo.insertedChapters.size +
                "|changeTo=" + rig9.change.changeToCalls,
        )

        // s10 本地书（无书源）：共存降级插 0 章；迁移抛
        resetStubs()
        val rig10 = Rig()
        runBlockingStub {
            rig10.useCase.coexist("book://none", book("book://new10", "新书10"), ChangeSourceMigrationOptions(), null)
        }
        rec("s10_no_source", "coexistChapters=" + rig10.repo.insertedChapters.size + "|bookInfo=" + WebBook.bookInfoCalls)
        var ex10: BookTocUnavailableException? = null
        try {
            runBlockingStub {
                rig10.useCase.migrate("book://none", book("book://new10b", "新书10b"), ChangeSourceMigrationOptions(), null)
            }
        } catch (e: BookTocUnavailableException) {
            ex10 = e
        }
        rec("s10_no_source", "migrateThrows=" + (ex10 != null) + "|msg=" + ex10?.message)

        // s11 tocUrl 非空：跳过详情抓取，直接拉目录
        resetStubs()
        val rig11 = Rig()
        rig11.sources.sources["src://a"] = BookSource()
        WebBook.chapterList = { _, _ -> Result.success(listOf(ch(1))) }
        val nb11 = book("book://new11", "新书11", tocUrl = "https://toc-ready")
        runBlockingStub { rig11.useCase.coexist("book://none", nb11, ChangeSourceMigrationOptions(), null) }
        rec(
            "s11_toc_skips_bookinfo",
            "bookInfo=" + WebBook.bookInfoCalls + "|chapterList=" + WebBook.chapterListCalls +
                "|chapters=" + rig11.repo.insertedChapters.size,
        )

        // s12 order=0 才按 getMinOrder()-1 补位
        resetStubs()
        val rig12 = Rig()
        rig12.repo.minOrder = 5
        val nb12 = book("book://new12", "新书12")
        nb12.order = 0
        runBlockingStub { rig12.useCase.coexist("book://none", nb12, ChangeSourceMigrationOptions(), emptyList()) }
        val nb12b = book("book://new12b", "新书12b")
        nb12b.order = 7
        runBlockingStub { rig12.useCase.coexist("book://none", nb12b, ChangeSourceMigrationOptions(), emptyList()) }
        rec("s12_order_min", "zero=" + nb12.order + "|nonzero=" + nb12b.order)

        println(render())
    }
}
