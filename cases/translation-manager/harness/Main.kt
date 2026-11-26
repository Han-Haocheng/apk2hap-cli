package io.legado.app.model.translation

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.entities.TranslationCache
import io.legado.app.domain.gateway.TranslationCacheGateway
import io.legado.app.domain.gateway.TranslationSettingsGateway
import io.legado.app.domain.model.settings.TranslationSettings
import io.legado.app.domain.usecase.TranslateChapterUseCase
import io.legado.app.help.book.BookHelp
import io.legado.app.help.coroutine.Coroutine
import org.koin.core.component.KoinStub
import java.io.File
import java.nio.file.Files
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 闭包内 harness：驱动 TranslationManager（Koin 单例 object）跑 14 个确定性场景。
 * 三个注入依赖由替身提供：TranslationCacheGateway（真文件缓存）、TranslationSettingsGateway、
 * TranslateChapterUseCase（行为由 script 注入）。Coroutine.async 的块由 Coroutine.drain() 同步执行。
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

    private fun brief(s: TranslationChapterState): String =
        "status=" + s.status + "|chunk=" + s.currentChunk + "/" + s.totalChunks +
            "|mixed=" + s.mixedContent + "|translated=" + s.translatedContent + "|err=" + s.errorMessage

    private fun runSuspend(block: suspend () -> Unit) {
        var done = false
        block.startCoroutine(Continuation<Unit>(EmptyCoroutineContext) { done = true })
        check(done) { "harness: suspend 块未同步完成" }
    }

    private class FakeCacheGateway : TranslationCacheGateway {
        private val root: File = Files.createTempDirectory("arkts-tm-").toFile()

        private fun fileOf(book: Book, chapter: BookChapter, lang: String): File =
            File(root, book.bookUrl.hashCode().toString() + "_" + chapter.index + "_" + lang)

        fun seed(book: Book, chapter: BookChapter, lang: String, text: String) {
            fileOf(book, chapter, lang).writeText(text)
        }

        override fun getCacheFile(book: Book, bookChapter: BookChapter, targetLanguage: String): File =
            fileOf(book, bookChapter, targetLanguage)

        override suspend fun readTranslation(
            book: Book,
            bookChapter: BookChapter,
            targetLanguage: String,
        ): String? {
            val f = fileOf(book, bookChapter, targetLanguage)
            return if (f.exists()) f.readText() else null
        }

        override suspend fun writeTranslation(
            book: Book,
            bookChapter: BookChapter,
            targetLanguage: String,
            content: String,
        ) {
            fileOf(book, bookChapter, targetLanguage).writeText(content)
        }

        override suspend fun deleteTranslation(book: Book, bookChapter: BookChapter, targetLanguage: String) {
            fileOf(book, bookChapter, targetLanguage).delete()
        }

        override suspend fun deleteTranslationForBook(book: Book, targetLanguage: String) {}

        override suspend fun deleteAllTranslation() {}

        override fun getTranslationCacheSize(): Long = 0L

        override fun computeContentHash(content: String): String = content.hashCode().toString()

        override fun computeCacheKey(
            bookUrl: String,
            chapterIndex: Int,
            chunkIndex: Int,
            targetLanguage: String,
        ): String = bookUrl + "#" + chapterIndex + "#" + chunkIndex + "#" + targetLanguage

        override suspend fun getCachedChunks(
            book: Book,
            bookChapter: BookChapter,
            targetLanguage: String,
            contentHash: String,
        ): List<TranslationCache> = emptyList()

        override suspend fun getCachedChunk(
            book: Book,
            bookChapter: BookChapter,
            targetLanguage: String,
            chunkIndex: Int,
        ): TranslationCache? = null

        override suspend fun saveChunk(
            book: Book,
            bookChapter: BookChapter,
            targetLanguage: String,
            chunkIndex: Int,
            originalChunkContent: String,
            originalContentHash: String,
            provider: String,
            status: Int,
            translatedContent: String?,
            errorMessage: String?,
        ) {}

        override suspend fun clearChunkCacheForChapter(
            book: Book,
            bookChapter: BookChapter,
            targetLanguage: String,
        ) {}

        override suspend fun clearChunkCacheForBook(book: Book, targetLanguage: String) {}

        override suspend fun clearAllChunkCache() {}
    }

    private class FakeSettingsGateway : TranslationSettingsGateway {
        var lang: String = "zh"

        override val currentSettings: TranslationSettings
            get() = TranslationSettings(targetLanguage = lang)
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val cache = FakeCacheGateway()
        val settings = FakeSettingsGateway()
        val useCase = TranslateChapterUseCase()
        KoinStub.register("io.legado.app.domain.gateway.TranslationCacheGateway", cache)
        KoinStub.register("io.legado.app.domain.gateway.TranslationSettingsGateway", settings)
        KoinStub.register("io.legado.app.domain.usecase.TranslateChapterUseCase", useCase)

        var startedCount = 0
        val book1 = Book("book://one")
        val c1 = BookChapter(1)

        // s1 无缓存：exists=false、读不到内容
        rec("s1_no_cache", "has=" + TranslationManager.hasTranslatedCache(book1, c1))
        rec("s1_no_cache", "cached=" + TranslationManager.getCachedTranslation(book1, c1))

        // s2 有缓存：exists=true、读出正文
        cache.seed(book1, c1, "zh", "已翻译正文")
        rec("s2_has_cache", "has=" + TranslationManager.hasTranslatedCache(book1, c1))
        rec("s2_has_cache", "cached=" + TranslationManager.getCachedTranslation(book1, c1))

        // s3 原文不存在：startTranslation 返回 null，不排协程
        val book2 = Book("book://two")
        val c2 = BookChapter(1)
        BookHelp.contentProvider = { _, _ -> null }
        val r3 = TranslationManager.startTranslation(book2, c2) { startedCount += 1 }
        rec("s3_no_content", "flowIsNull=" + (r3 == null))
        rec("s3_no_content", "lookupNull=" + (TranslationManager.getChapterTaskStateFlow(book2.bookUrl, c2.index) == null))
        rec("s3_no_content", "asyncCalls=" + Coroutine.asyncCalls)

        // s4 缓存已存在：即使原文存在也不启动
        BookHelp.contentProvider = { _, _ -> "原文内容" }
        val r4 = TranslationManager.startTranslation(book1, c1) { startedCount += 1 }
        rec("s4_cache_blocks_start", "flowIsNull=" + (r4 == null) + "|asyncCalls=" + Coroutine.asyncCalls)

        // s5 正常启动：返回 Translating 的 flow，注册可查，排了 1 个协程
        val book3 = Book("book://three")
        val c3 = BookChapter(1)
        useCase.script = { _, _, _, onStarted, _ ->
            onStarted()
            Result.success("译好")
        }
        val flow5 = TranslationManager.startTranslation(book3, c3) { startedCount += 1 }
        rec("s5_start_ok", "null=" + (flow5 == null))
        rec("s5_start_ok", "state=" + brief(flow5!!.value))
        rec("s5_start_ok", "lookup=" + (TranslationManager.getChapterTaskStateFlow(book3.bookUrl, c3.index) != null))
        rec("s5_start_ok", "asyncCalls=" + Coroutine.asyncCalls + "|started=" + startedCount)

        // s6 重复启动：返回同一个 flow 实例，不再排队
        val flow6 = TranslationManager.startTranslation(book3, c3) { startedCount += 1 }
        rec("s6_dedup", "sameInstance=" + (flow6 === flow5) + "|asyncCalls=" + Coroutine.asyncCalls)

        // s7 onProgress 透传：回调期间 flow 已更新 chunk/mixed；drain 后状态终态
        var inCallback = ""
        useCase.script = { _, _, onProgress, onStarted, _ ->
            onStarted()
            onProgress(TranslateChapterUseCase.TranslationProgress(2, 5, "混合正文"))
            inCallback = brief(TranslationManager.getChapterTaskStateFlow(book3.bookUrl, c3.index)!!.value)
            Result.success("完整译文")
        }
        rec("s7_progress", "drained=" + Coroutine.drain())
        rec("s7_progress", "inCallback=" + inCallback)
        rec("s7_progress", "startedAfterDrain=" + startedCount)
        rec("s7_progress", "after=" + brief(flow5.value))
        rec("s7_progress", "lookupAfter=" + (TranslationManager.getChapterTaskStateFlow(book3.bookUrl, c3.index) == null))

        // s8 onThinkingChanged：true→Thinking、false→Translating（状态 active 时）
        val book4 = Book("book://four")
        val c4 = BookChapter(1)
        val seen = ArrayList<String>()
        useCase.script = { _, _, _, _, onThinking ->
            onThinking(true)
            seen.add(brief(TranslationManager.getChapterTaskStateFlow(book4.bookUrl, c4.index)!!.value))
            onThinking(false)
            seen.add(brief(TranslationManager.getChapterTaskStateFlow(book4.bookUrl, c4.index)!!.value))
            Result.success("ok")
        }
        val flow8 = TranslationManager.startTranslation(book4, c4) { startedCount += 1 }
        Coroutine.drain()
        rec("s8_thinking", "onTrue=" + seen[0])
        rec("s8_thinking", "onFalse=" + seen[1])
        rec("s8_thinking", "final=" + brief(flow8!!.value))

        // s9 失败：Failed + 异常 message，key 被移除
        val book5 = Book("book://five")
        val c5 = BookChapter(2)
        useCase.script = { _, _, _, _, _ -> Result.failure(Exception("boom")) }
        val flow9 = TranslationManager.startTranslation(book5, c5) { startedCount += 1 }
        Coroutine.drain()
        rec("s9_failure", "state=" + brief(flow9!!.value))
        rec("s9_failure", "lookupAfter=" + (TranslationManager.getChapterTaskStateFlow(book5.bookUrl, c5.index) == null))

        // s10 失败但 message 为空：回落默认文案
        val book5b = Book("book://five-b")
        useCase.script = { _, _, _, _, _ -> Result.failure(Exception()) }
        val flow10 = TranslationManager.startTranslation(book5b, BookChapter(1)) { startedCount += 1 }
        Coroutine.drain()
        rec("s10_empty_message", "state=" + brief(flow10!!.value))

        // s11 deleteTranslationCache：删当前 targetLanguage 的缓存 + 清状态
        val book6 = Book("book://six")
        val c6 = BookChapter(1)
        cache.seed(book6, c6, "zh", "旧译文")
        rec("s11_delete_cache", "before=" + TranslationManager.hasTranslatedCache(book6, c6))
        runSuspend { TranslationManager.deleteTranslationCache(book6, c6) }
        rec("s11_delete_cache", "after=" + TranslationManager.hasTranslatedCache(book6, c6))

        // s12 clearChapterState：清掉后 async 找不到 flow，直接 return（状态不变）
        val book7 = Book("book://seven")
        val c7 = BookChapter(1)
        useCase.script = { _, _, _, _, _ -> Result.success("x") }
        val flow12 = TranslationManager.startTranslation(book7, c7) { startedCount += 1 }
        rec("s12_clear_state", "before=" + (TranslationManager.getChapterTaskStateFlow(book7.bookUrl, c7.index) != null))
        TranslationManager.clearChapterState(book7.bookUrl, c7.index)
        rec("s12_clear_state", "after=" + (TranslationManager.getChapterTaskStateFlow(book7.bookUrl, c7.index) == null))
        rec("s12_clear_state", "drained=" + Coroutine.drain())
        rec("s12_clear_state", "stateUnchanged=" + brief(flow12!!.value))

        // s13 clearAllChapterStates：两条在途任务一起清
        val flowA = TranslationManager.startTranslation(Book("book://a"), BookChapter(1)) { startedCount += 1 }
        val flowB = TranslationManager.startTranslation(Book("book://b"), BookChapter(1)) { startedCount += 1 }
        rec(
            "s13_clear_all",
            "before=" + (TranslationManager.getChapterTaskStateFlow("book://a", 1) != null) +
                "/" + (TranslationManager.getChapterTaskStateFlow("book://b", 1) != null),
        )
        TranslationManager.clearAllChapterStates()
        rec(
            "s13_clear_all",
            "after=" + (TranslationManager.getChapterTaskStateFlow("book://a", 1) != null) +
                "/" + (TranslationManager.getChapterTaskStateFlow("book://b", 1) != null),
        )
        rec("s13_clear_all", "drained=" + Coroutine.drain() + "|totalAsync=" + Coroutine.asyncCalls)

        // s14 targetLanguage 透传：settings 改 en 后命中 en 缓存，改回 zh 就命中不到
        settings.lang = "en"
        val book8 = Book("book://eight")
        val c8 = BookChapter(1)
        cache.seed(book8, c8, "en", "english text")
        rec("s14_target_language", "enHas=" + TranslationManager.hasTranslatedCache(book8, c8))
        rec("s14_target_language", "enCached=" + TranslationManager.getCachedTranslation(book8, c8))
        settings.lang = "zh"
        rec("s14_target_language", "zhHas=" + TranslationManager.hasTranslatedCache(book8, c8))

        println(render())
    }
}
