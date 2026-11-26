package io.legado.app.ui.book.read

import io.legado.app.R
import io.legado.app.data.entities.Book
import io.legado.app.data.entities.Bookmark
import io.legado.app.data.repository.BookmarkRepository
import io.legado.app.feature.reader.core.model.ReaderBookmarkBadge
import io.legado.app.feature.reader.core.navigation.ReaderPageContext
import io.legado.app.model.ReadBook
import io.legado.app.model.ReaderBookmarkState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.ListFlow
import splitties.init.appCtx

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

    private fun ctx(
        chapterIndex: Int,
        title: String,
        start: Int,
        end: Int,
        text: String,
    ): ReaderPageContext = ReaderPageContext(
        chapterIndex = chapterIndex,
        chapterTitle = title,
        startPosition = start,
        endPosition = end,
        text = text,
        contentStartPosition = null,
        anchorText = null,
    )

    private fun bm(
        chapterIndex: Int,
        chapterPos: Int,
        time: Long,
        chapterName: String = "第" + chapterIndex + "章",
    ): Bookmark = Bookmark(
        time = time,
        bookName = "书名甲",
        bookAuthor = "作者甲",
        bookUrl = "u1",
        chapterIndex = chapterIndex,
        chapterPos = chapterPos,
        chapterName = chapterName,
        bookText = "旧正文",
        content = "",
    )

    private class HostImpl : ReadBookmarkDelegate.Host {
        var page: ReaderPageContext? = null
        val sheets = ArrayList<ReadBookSheet?>()
        val effects = ArrayList<ReadBookEffect>()
        var onEffect: (() -> Unit)? = null

        override val currentCanvasPage: ReaderPageContext?
            get() = page

        override fun setActiveSheet(sheet: ReadBookSheet?) {
            sheets.add(sheet)
        }

        override fun emitEffect(effect: ReadBookEffect) {
            effects.add(effect)
            onEffect?.invoke()
        }
    }

    private fun effectText(effect: ReadBookEffect): String = when (effect) {
        ReadBookEffect.UpBookmarkBadge -> "badge"
        is ReadBookEffect.ShowToast -> "toast:" + effect.message
    }

    private fun effectsText(host: HostImpl): String =
        "[" + host.effects.joinToString(",") { effectText(it) } + "]"

    private fun bookmarkText(bookmark: Bookmark): String =
        bookmark.bookName + "/" + bookmark.bookAuthor + "/" + bookmark.bookUrl +
            "#" + bookmark.chapterIndex + ":" + bookmark.chapterPos +
            "|" + bookmark.chapterName + "|" + bookmark.bookText + "|" + bookmark.content

    private fun draftText(sheet: ReadBookSheet?): String = when (sheet) {
        null -> "null"
        is ReadBookSheet.Bookmark -> "bookmark[" + bookmarkText(sheet.bookmark) + "]"
    }

    @JvmStatic
    fun main(args: Array<String>) {
        appCtx.strings[R.string.bookmark_added] = "已添加书签"
        appCtx.strings[R.string.bookmark_removed] = "已删除书签"

        // s1 书签流：null → 有书 → 快照更新
        val repo1 = BookmarkRepository()
        repo1.byBook = mapOf(("书名甲" to "作者甲") to listOf(bm(0, 10, 1L), bm(1, 20, 2L)))
        val host1 = HostImpl()
        val key1: Flow<Pair<String, String>?> = ListFlow(listOf(null, "书名甲" to "作者甲"))
        // 快照在收集期间有效，finally 清空 → 只能在 emitEffect 回调里采样
        val samples1 = ArrayList<String>()
        host1.onEffect = {
            samples1.add("has0=" + ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 5, 15) +
                "|has1=" + ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 1, 15, 25) +
                "|out=" + ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 11, 15) +
                "|other=" + ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者乙", 0, 5, 15))
        }
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host1, repo1, key1).start()
        rec("s1_start_flow", "effects=" + effectsText(host1) + "|samples=" + samples1.joinToString(";"))
        rec("s1_start_flow", "after_collect_cleared=" +
            (ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 5, 15) == false))

        // s2 只有 null：清空快照
        val repo2 = BookmarkRepository()
        val host2 = HostImpl()
        val key2: Flow<Pair<String, String>?> = ListFlow(listOf(null))
        val samples2 = ArrayList<String>()
        host2.onEffect = {
            samples2.add("has=" + ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 0, 100))
        }
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host2, repo2, key2).start()
        rec("s2_start_null", "effects=" + effectsText(host2) + "|samples=" + samples2.joinToString(";"))

        // s3 下滑手势：本页无书签 → 直接存
        val repo3 = BookmarkRepository()
        val host3 = HostImpl()
        val key3: Flow<Pair<String, String>?> = ListFlow(listOf())
        ReadBook.book = Book("u1", "书名甲", "作者甲")
        ReadBook.durChapterIndex = 2
        ReadBook.durChapterPos = 7
        host3.page = ctx(2, "第二章", 100, 140, " 正文袮文字꧁片段 ")
        val d3 = ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host3, repo3, key3)
        d3.toggleForCurrentPage()
        rec("s3_toggle_add", "saved=" + repo3.saved.size + "|" + (repo3.saved.firstOrNull()?.let(::bookmarkText) ?: "") +
            "|effects=" + effectsText(host3) + "|query=" + repo3.rangeQueries.joinToString(","))

        // s4 下滑手势：已有书签 → 删离 durChapterPos 最近的一条
        val repo4 = BookmarkRepository()
        val host4 = HostImpl()
        host4.page = ctx(2, "第二章", 100, 140, "正文")
        repo4.chapterRangeRecords = listOf(bm(2, 10, 1L), bm(2, 30, 2L), bm(2, 45, 3L))
        ReadBook.durChapterPos = 42
        val d4 = ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host4, repo4, ListFlow(listOf()))
        d4.toggleForCurrentPage()
        rec("s4_toggle_delete", "deleted=" + repo4.deleted.size + "|pos=" +
            (repo4.deleted.firstOrNull()?.chapterPos ?: -1) + "|saved=" + repo4.saved.size +
            "|effects=" + effectsText(host4))

        // s5 没开书 → 直接返回
        ReadBook.book = null
        val repo5 = BookmarkRepository()
        val host5 = HostImpl()
        host5.page = ctx(2, "第二章", 100, 140, "正文")
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host5, repo5, ListFlow(listOf())).toggleForCurrentPage()
        rec("s5_no_book", "queries=" + repo5.rangeQueries.size + "|saved=" + repo5.saved.size +
            "|effects=" + effectsText(host5))

        // s6 没有画布页 → 直接返回
        ReadBook.book = Book("u1", "书名甲", "作者甲")
        ReadBook.durChapterIndex = 2
        val repo6 = BookmarkRepository()
        val host6 = HostImpl()
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host6, repo6, ListFlow(listOf())).toggleForCurrentPage()
        rec("s6_no_page", "queries=" + repo6.rangeQueries.size + "|effects=" + effectsText(host6))

        // s7 画布页属于别的章 → 视为无当前页
        ReadBook.durChapterIndex = 2
        val repo7 = BookmarkRepository()
        val host7 = HostImpl()
        host7.page = ctx(1, "第一章", 0, 40, "正文")
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host7, repo7, ListFlow(listOf())).toggleForCurrentPage()
        rec("s7_other_chapter", "queries=" + repo7.rangeQueries.size + "|effects=" + effectsText(host7) +
            "|index=" + ReadBook.durChapterIndex)

        // s8 菜单加书签：草稿不剥占位符
        ReadBook.durChapterIndex = 2
        ReadBook.durChapterPos = 7
        val repo8 = BookmarkRepository()
        val host8 = HostImpl()
        host8.page = ctx(2, "第二章", 100, 140, "袮草稿꧁正文")
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host8, repo8, ListFlow(listOf())).addForCurrentPage()
        rec("s8_add_for_page", "sheets=" + host8.sheets.size + "|" + draftText(host8.sheets.lastOrNull()) +
            "|saved=" + repo8.saved.size)

        // s9 划词菜单：用调用方给的草稿
        val provided = bm(3, 55, 9L, chapterName = "第三章")
        val host9 = HostImpl()
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host9, BookmarkRepository(), ListFlow(listOf()))
            .openEditor(provided)
        rec("s9_open_editor", "sheets=" + host9.sheets.size + "|" + draftText(host9.sheets.lastOrNull()))

        // s10 保存与删除：写完关弹层
        val repo10 = BookmarkRepository()
        val host10 = HostImpl()
        val d10 = ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host10, repo10, ListFlow(listOf()))
        d10.save(provided)
        d10.delete(provided)
        rec("s10_save_delete", "saved=" + repo10.saved.size + "|deleted=" + repo10.deleted.size +
            "|sheets=" + host10.sheets.joinToString(",") { draftText(it) })

        // s11 占位符剥离：袮/꧁ 被剔除并 trim
        val repo11 = BookmarkRepository()
        val host11 = HostImpl()
        host11.page = ctx(2, "第二章", 0, 12, " 袮开头꧁中间袮结尾 ")
        ReadBook.durChapterPos = 3
        ReadBookmarkDelegate(CoroutineScope(Dispatchers.IO), host11, repo11, ListFlow(listOf())).toggleForCurrentPage()
        rec("s11_marks_stripped", "bookText=[" + (repo11.saved.firstOrNull()?.bookText ?: "<none>") +
            "]|raw=[" + host11.page?.text + "]")

        // s12 角标创建矩阵
        val hiddenNoBookmark = ReaderBookmarkBadge.create(false, false, 1000, 10f, 20, 2f, 8)
        val hiddenScroll = ReaderBookmarkBadge.create(true, true, 1000, 10f, 20, 2f, 8)
        val hiddenZero = ReaderBookmarkBadge.create(true, false, 1000, 10f, 20, 2f, 0)
        rec("s12_badge_create", "hidden=false:" + (hiddenNoBookmark == null) + ",scroll:" + (hiddenScroll == null) +
            ",zero:" + (hiddenZero == null))
        val badge = ReaderBookmarkBadge.create(true, false, 1000, 10f, 20, 2f, 8)
        rec("s12_badge_create", "badge=" + badge?.let {
            "left:" + it.leftPx + ",top:" + it.topPx + ",w:" + it.widthPx + ",h:" + it.heightPx +
                ",src:[" + it.imageSource + "],ver:[" + it.imageVersion + "]"
        })
        val fractional = ReaderBookmarkBadge.create(true, false, 500, 3.5f, 0, 1.5f, 7)
        rec("s12_badge_create", "fractional=w:" + fractional?.widthPx + ",h:" + fractional?.heightPx +
            ",left:" + fractional?.leftPx)

        print(render())
    }
}
