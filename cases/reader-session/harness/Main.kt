package io.legado.app.model

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookProgress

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

    private fun brief(s: LegacyReaderSnapshot): String =
        "bookUrl=" + s.bookUrl + "|bookName=" + s.bookName + "|ch=" + s.chapterIndex + "|pos=" + s.chapterPos +
            "|count=" + s.chapterCount + "|sim=" + s.simulatedChapterCount + "|local=" + s.isLocalBook

    private fun tag(e: ReaderSessionEvent): String = when (e) {
        ReaderSessionEvent.StateInvalidated -> "invalidated"
        ReaderSessionEvent.BookChanged -> "bookChanged"
        is ReaderSessionEvent.ChapterListRequested -> "chapterList:" + e.book.name + "/" + e.book.bookUrl
        is ReaderSessionEvent.NewProgressAvailable ->
            "newProgress:" + e.progress.name + ":" + e.progress.durChapterIndex + ":" + e.progress.durChapterTitle
    }

    private fun tags(queue: List<ReaderSessionEvent>): String {
        val sb = StringBuilder("[")
        queue.forEachIndexed { i, e ->
            if (i > 0) sb.append(',')
            sb.append(tag(e))
        }
        sb.append(']')
        return sb.toString()
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val book1 = Book(
            bookUrl = "u1",
            name = "书名一",
            author = "作者甲",
            durChapterTime = 1000L,
            durChapterTitle = "第一章",
        )
        ReadBook.resetForTest(book1, 5)

        val session1 = LegacyReaderSession()
        rec("s1_initial_state", brief(session1.state.value))

        // s2 订阅前的 tryEmit 被丢弃（订阅必须早于 attach）
        session1.attach()
        ReadBook.callBack!!.upMenuView()
        val queue1 = session1.events.subscribe()
        rec("s2_emit_before_subscribe", "subs=" + queue1.size + "|dropped=" + session1.events.droppedCount())

        // s3 业务事件一一映射
        ReadBook.callBack!!.upMenuView()
        ReadBook.callBack!!.notifyBookChanged()
        rec("s3_two_events", "q=" + tags(queue1))

        // s4 loadChapterList(book) 携带 Book
        val book2 = Book(bookUrl = "u2", name = "书名二", author = "作者乙")
        ReadBook.callBack!!.loadChapterList(book2)
        rec("s4_chapter_list", "q=" + tags(queue1))

        // s5 sureNewProgress(progress) 携带 BookProgress（含 Book 次构造）
        ReadBook.callBack!!.sureNewProgress(BookProgress(book1))
        rec("s5_new_progress", "q=" + tags(queue1))

        // s6 第二个会话 attach 时，旧持有者收到 notifyBookChanged
        val session2 = LegacyReaderSession()
        val queue2 = session2.events.subscribe()
        session2.attach()
        rec("s6_second_attach", "q1=" + tags(queue1) + "|q2=" + tags(queue2))

        // s7 detach 后不再接收事件
        session1.detach()
        val detachedSize = queue1.size
        ReadBook.callBack!!.upMenuView()
        rec("s7_detached", "frozen=" + detachedSize + "|q1=" + queue1.size + "|q2=" + tags(queue2))

        // s8 委托跳章与章内位置 → 快照投影
        session2.moveToChapter(3)
        rec("s8_move_and_viewport", brief(session2.state.value))
        session2.updateViewport(42)
        rec("s8_move_and_viewport", brief(session2.state.value))

        // s9 末章边界：下一章失败后不发布；上一章成功
        session2.nextChapter()
        val atLast = brief(session2.state.value)
        session2.nextChapter()
        rec("s9_next_prev", atLast + "|afterFail=" + brief(session2.state.value))
        session2.previousChapter()
        rec("s9_next_prev", "prev=" + brief(session2.state.value) + "|q2=" + tags(queue2))

        // s10 isCurrentBook 委托
        rec("s10_is_current", "u1=" + session2.isCurrentBook("u1") + "|u2=" + session2.isCurrentBook("u2"))

        // s11 空会话快照
        ReadBook.resetForTest(null, 0)
        rec("s11_empty_state", brief(session2.state.value))

        print(render())
    }
}
