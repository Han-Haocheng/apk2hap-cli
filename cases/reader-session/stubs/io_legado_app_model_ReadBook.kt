package io.legado.app.model

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookProgress
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * 最小替身：保留 ReaderSession 委托到的受控 mutator 与它们的可观察副作用。
 *
 * 语义对齐上游 ReadBook（ReadBook.kt）：
 * - register：先对旧持有者 callBack?.notifyBookChanged()，再替换槽位（2106-2109）；
 * - next/prev 成功：先 callBack?.upMenuView() 再 publishSnapshot()（1135-1153 / 1189-1220）；
 * - openChapter：index 越界静默忽略（1253+ 的 index < chapterCount 守卫）；
 * - updateReadingPosition(position, publish)：写字段，publish=true 时发布快照（320-323）；
 * - isCurrentBook：book?.bookUrl 相等判定（287）。
 */
object ReadBook {
    var book: Book? = null
    var callBack: CallBack? = null
    var chapterSize = 0
    var simulatedChapterSize = 0
    var isLocalBook = true
    var durChapterIndex = 0
    var durChapterPos = 0

    private val _snapshot = MutableStateFlow(LegacyReaderSnapshot())
    val snapshot: StateFlow<LegacyReaderSnapshot> = _snapshot

    private fun buildSnapshot() = LegacyReaderSnapshot(
        bookUrl = book?.bookUrl,
        bookName = book?.name,
        chapterIndex = durChapterIndex,
        chapterPos = durChapterPos,
        chapterCount = chapterSize,
        simulatedChapterCount = simulatedChapterSize,
        isLocalBook = isLocalBook,
    )

    private fun publishSnapshot() {
        _snapshot.set(buildSnapshot())
    }

    /** 测试夹具入口：上游由 resetData(book) 完成同等初始化。 */
    fun resetForTest(book: Book?, chapterCount: Int, index: Int = 0, position: Int = 0) {
        this.book = book
        this.chapterSize = chapterCount
        this.simulatedChapterSize = chapterCount
        this.durChapterIndex = index
        this.durChapterPos = position
        publishSnapshot()
    }

    fun register(cb: CallBack) {
        callBack?.notifyBookChanged()
        callBack = cb
    }

    fun unregister(cb: CallBack) {
        if (callBack === cb) callBack = null
    }

    fun isCurrentBook(bookUrl: String): Boolean = book?.bookUrl == bookUrl

    fun openChapter(index: Int, durChapterPos: Int = 0) {
        if (index < chapterSize) {
            durChapterIndex = index
            this.durChapterPos = durChapterPos
            publishSnapshot()
        }
    }

    fun moveToNextChapter(upContent: Boolean, upContentInPlace: Boolean = true): Boolean {
        if (durChapterIndex < simulatedChapterSize - 1) {
            durChapterIndex += 1
            durChapterPos = 0
            callBack?.upMenuView()
            publishSnapshot()
            return true
        }
        return false
    }

    fun moveToPrevChapter(
        upContent: Boolean,
        toLast: Boolean = true,
        upContentInPlace: Boolean = true,
    ): Boolean {
        if (durChapterIndex > 0) {
            durChapterIndex -= 1
            durChapterPos = 0
            callBack?.upMenuView()
            publishSnapshot()
            return true
        }
        return false
    }

    fun updateReadingPosition(position: Int, publish: Boolean = true) {
        durChapterPos = position
        if (publish) publishSnapshot()
    }

    interface CallBack {
        fun upMenuView()

        fun loadChapterList(book: Book)

        fun notifyBookChanged()

        fun sureNewProgress(progress: BookProgress)
    }
}
