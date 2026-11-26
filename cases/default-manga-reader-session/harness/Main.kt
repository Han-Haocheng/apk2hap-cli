package io.legado.app.data.repository.manga

import io.legado.app.domain.gateway.MangaReaderDataGateway
import io.legado.app.domain.model.manga.MangaBookPresentation
import io.legado.app.domain.model.manga.MangaBookState
import io.legado.app.domain.model.manga.MangaChapterContent
import io.legado.app.domain.model.manga.MangaChapterState
import io.legado.app.domain.model.manga.MangaLoadToken
import io.legado.app.domain.model.manga.MangaPageContent
import io.legado.app.domain.model.manga.MangaProgressState
import io.legado.app.domain.model.manga.MangaSessionCommand
import io.legado.app.domain.model.manga.MangaSessionEvent
import io.legado.app.domain.model.manga.MangaSessionState
import io.legado.app.domain.model.manga.OpenedMangaBook
import kotlinx.coroutines.TestDispatcher
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.listFlow
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/** golden harness for DefaultMangaReaderSession（命令循环在 stub 里同步执行）。 */
object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append("\"")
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

    private fun book(url: String, titles: List<String>): MangaBookState = MangaBookState(
        bookUrl = url,
        name = "Book " + url,
        author = "Author",
        coverUrl = null,
        customCoverUrl = null,
        sourceOrigin = null,
        sourceName = "src",
        sourceType = null,
        inBookshelf = true,
        scrollMode = 0,
        sidePaddingDp = 8,
        isLocal = false,
        chapterTitles = titles,
    )

    private fun chapter(index: Int, pages: Int): MangaChapterContent = MangaChapterContent(
        chapterIndex = index,
        chapterTitle = "Chapter " + index,
        chapterUrl = null,
        pages = (0 until pages).map { MangaPageContent("img/" + index + "/" + it, it, pages) },
        isVolume = false,
        chapterSubject = "c" + index,
    )

    private class FakeGateway : MangaReaderDataGateway {
        val log = mutableListOf<String>()
        var opened: OpenedMangaBook? = null
        var openFailure: Throwable? = null
        var presentations: List<MangaBookPresentation> = emptyList()
        val chapterFailures = mutableMapOf<Int, Throwable>()
        var pages = 4
        var persistFailure: Throwable? = null
        var syncResult: MangaProgressState? = null

        override fun observeBookPresentation(bookUrl: String) = listFlow(presentations)

        override suspend fun openBook(bookUrl: String?, inBookshelf: Boolean, chapterChanged: Boolean): OpenedMangaBook {
            log.add("open=" + bookUrl + "/" + inBookshelf + "/" + chapterChanged)
            openFailure?.let { throw it }
            return opened ?: throw IllegalStateException("opened not scripted")
        }

        override suspend fun loadChapter(bookUrl: String, chapterIndex: Int): MangaChapterContent {
            log.add("load=" + chapterIndex)
            chapterFailures[chapterIndex]?.let { throw it }
            return chapter(chapterIndex, pages)
        }

        override suspend fun prefetchChapter(bookUrl: String, chapterIndex: Int) {
            log.add("prefetch=" + chapterIndex)
        }

        override suspend fun retainChapterResources(bookUrl: String, chapterIndexes: Set<Int>) {
            log.add("retain=" + chapterIndexes.toSortedSet().joinToString("|"))
        }

        override suspend fun releaseAllChapterResources() {
            log.add("releaseAll")
        }

        override suspend fun persistProgress(bookUrl: String, chapterIndex: Int, pageIndex: Int) {
            log.add("persist=" + chapterIndex + "/" + pageIndex)
            persistFailure?.let { throw it }
        }

        override suspend fun applyProgress(bookUrl: String, progress: MangaProgressState) {
            log.add("apply=" + progress.chapterIndex + "/" + progress.pageIndex)
        }

        override suspend fun resume(bookUrl: String) {
            log.add("resume")
        }

        override suspend fun pause(bookUrl: String, inBookshelf: Boolean) {
            log.add("pause")
        }

        override suspend fun syncProgress(bookUrl: String): MangaProgressState? {
            log.add("sync")
            return syncResult
        }
    }

    private fun chapterBrief(c: MangaChapterState): String = when (c) {
        is MangaChapterState.Empty -> "Empty"
        is MangaChapterState.Loading -> "Loading"
        is MangaChapterState.Ready -> "Ready" + c.chapter.pages.size
        is MangaChapterState.Failed -> "Failed(" + c.message + ")"
    }

    private fun MangaSessionState.brief(): String =
        "rev=" + revision + "|ch=" + chapterIndex + "|page=" + pageIndex + "|count=" + chapterCount +
            "|prev=" + chapterBrief(previousChapter) + "|cur=" + chapterBrief(currentChapter) +
            "|next=" + chapterBrief(nextChapter) + "|resumed=" + resumed +
            "|err=" + (openError ?: "none") + "|book=" + (book?.bookUrl ?: "none")

    private fun newSession(gateway: FakeGateway): DefaultMangaReaderSession =
        DefaultMangaReaderSession(gateway, TestDispatcher("state"), TestDispatcher("io"))

    private fun eventsOf(session: DefaultMangaReaderSession): MutableSharedFlow<MangaSessionEvent> {
        @Suppress("UNCHECKED_CAST")
        return session.events as MutableSharedFlow<MangaSessionEvent>
    }

    private fun eventBrief(e: MangaSessionEvent): String = when (e) {
        is MangaSessionEvent.ConfirmProgress -> "confirm=" + e.progress.chapterIndex + "/" + e.progress.pageIndex
        is MangaSessionEvent.Message -> "message=" + e.message
        is MangaSessionEvent.OpenPaymentUrl -> "payment"
    }

    private fun execute(session: DefaultMangaReaderSession, command: MangaSessionCommand) {
        runBlocking { session.execute(command) }
    }

    private fun opens(gateway: FakeGateway) {
        val opened = OpenedMangaBook(
            book = book("m1", (0 until 10).map { "Chapter " + it }),
            chapterIndex = 2,
            pageIndex = 3,
            chapterCount = 10,
        )

        // s1 打开成功：状态、章节窗口、资源保留
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            rec("s1_open_ok", session.state.value.brief())
            rec("s1_open_ok", "calls=" + gateway.log.joinToString(","))
        }

        // s2 打开失败：openError + Message 事件，命令循环仍存活
        run {
            val gateway = FakeGateway()
            gateway.openFailure = IllegalStateException("book missing")
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = false, chapterChanged = false))
            rec("s2_open_failure", session.state.value.brief())
            rec("s2_open_failure", "events=" + eventsOf(session).emitted.joinToString(",") { eventBrief(it) })
        }

        // s3 外部选章（同书 chapterChanged）：不把旧会话进度写回
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            val before = gateway.log.size
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = true))
            rec("s3_external_selection", "newCalls=" + gateway.log.drop(before).joinToString(","))
            rec("s3_external_selection", session.state.value.brief())
        }

        // s4 章节移动：合法/越界/前后章
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            execute(session, MangaSessionCommand.OpenChapter(5, 7))
            rec("s4_move_to", session.state.value.brief())
            execute(session, MangaSessionCommand.OpenChapter(99, 0))
            rec("s4_move_to", "afterOob=" + session.state.value.brief())
            execute(session, MangaSessionCommand.NextChapter)
            rec("s4_move_to", "afterNext=" + session.state.value.brief())
            execute(session, MangaSessionCommand.PreviousChapter)
            rec("s4_move_to", "afterPrev=" + session.state.value.brief())
        }

        // s5 章节加载失败与重试
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            gateway.chapterFailures[4] = IllegalStateException("chapter boom")
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            execute(session, MangaSessionCommand.OpenChapter(4, 0))
            rec("s5_fail_retry", session.state.value.brief())
            gateway.chapterFailures.remove(4)
            execute(session, MangaSessionCommand.RetryChapter(4))
            rec("s5_fail_retry", "afterRetry=" + session.state.value.brief())
        }

        // s6 旧 revision 的 ChapterLoaded 必须被丢弃
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            val state = session.state.value
            val stale = MangaLoadToken(state.sessionId, state.revision - 1, "m1", 3)
            execute(session, MangaSessionCommand.OpenChapter(6, 0))
            execute(session, MangaSessionCommand.ChapterLoaded(stale, Result.success(chapter(3, 9))))
            rec("s6_stale_token", session.state.value.brief())
        }

        // s7 提升可见相邻章：先按需补加载，再原地切换窗口
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            execute(session, MangaSessionCommand.PromoteVisibleChapter(3, 2))
            rec("s7_promote", session.state.value.brief())
            execute(session, MangaSessionCommand.PromoteVisibleChapter(3, 2))
            rec("s7_promote", "again=" + session.state.value.brief())
            rec("s7_promote", "calls=" + gateway.log.filter { it.startsWith("load=") || it.startsWith("retain=") }.joinToString(","))
        }

        // s8 预取计数与离线缓存开关
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            execute(session, MangaSessionCommand.PrefetchCountChanged(2, 1, autoOfflineCache = true))
            rec("s8_prefetch", "calls=" + gateway.log.filter { it.startsWith("prefetch=") }.joinToString(","))
            execute(session, MangaSessionCommand.PrefetchCountChanged(-1, 0, autoOfflineCache = true))
            rec("s8_prefetch", "clamped=" + gateway.log.filter { it.startsWith("prefetch=") }.joinToString(","))
        }

        // s9 可见页变化：相邻章按需加载 + 进度落库
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            execute(session, MangaSessionCommand.PrefetchCountChanged(1, 1, autoOfflineCache = false))
            execute(session, MangaSessionCommand.VisiblePageChanged(2, 0))
            rec("s9_visible_page", session.state.value.brief())
            rec("s9_visible_page", "calls=" + gateway.log.filter { it.startsWith("load=") || it.startsWith("persist=") }.joinToString(","))
        }

        // s10 ApplyProgress：先落库再移动（persist=false）
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            val progress = MangaProgressState("Book m1", "Author", 99, 2, "Chapter 7", 7L)
            execute(session, MangaSessionCommand.ApplyProgress(progress))
            rec("s10_apply_progress", session.state.value.brief())
            rec("s10_apply_progress", "calls=" + gateway.log.filter { it.startsWith("apply=") || it.startsWith("persist=") }.joinToString(","))
        }

        // s11 Resume/Pause 与 Close 收尾
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            execute(session, MangaSessionCommand.Resume)
            rec("s11_resume_pause_close", "resumed=" + session.state.value.resumed)
            execute(session, MangaSessionCommand.Pause)
            rec("s11_resume_pause_close", "paused=" + session.state.value.resumed)
            execute(session, MangaSessionCommand.Close)
            rec("s11_resume_pause_close", "tail=" + gateway.log.takeLast(4).joinToString(","))
        }

        // s12 单条命令失败不终止命令循环
        run {
            val gateway = FakeGateway()
            gateway.opened = opened
            gateway.persistFailure = IllegalStateException("persist down")
            val session = newSession(gateway)
            execute(session, MangaSessionCommand.Open("m1", inBookshelf = true, chapterChanged = false))
            execute(session, MangaSessionCommand.PersistVisibleProgress)
            rec("s12_command_error", "events=" + eventsOf(session).emitted.joinToString(",") { eventBrief(it) })
            execute(session, MangaSessionCommand.NetworkAvailable)
            rec("s12_command_error", "tail=" + gateway.log.takeLast(2).joinToString(","))
        }
    }

    @JvmStatic
    fun main(args: Array<String>) {
        opens(FakeGateway())
        println(render())
    }
}
