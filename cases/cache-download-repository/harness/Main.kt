package io.legado.app.model.cache

import io.legado.app.data.BookChapterDao
import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.entities.BookSource
import io.legado.app.help.book.BookHelp
import io.legado.app.help.coroutine.Coroutine
import io.legado.app.model.webBook.WebBook
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.sync.Semaphore
import kotlin.coroutines.EmptyCoroutineContext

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

    private val repo = CacheDownloadRepository()
    private val scope: CoroutineScope = object : CoroutineScope {}
    private val semaphore = Semaphore(2)
    private val book = Book("书A", "bookA")
    private val chapter = BookChapter("第1章", 0, "chUrl")
    private val source = BookSource("srcX", "源X")

    private fun reset() {
        BookChapterDao.reset()
        BookHelp.reset()
        WebBook.reset()
        Coroutine.reset()
    }

    private fun failureText(t: Throwable?): String =
        if (t == null) "none" else t.javaClass.simpleName + ":" + (t.message ?: "")

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 章节查询：参数原样下传 dao
        reset()
        BookChapterDao.chapters["u1#3"] = BookChapter("第3章", 3, "u3")
        val got = repo.getChapter("u1", 3)
        rec("s1_get_chapter", "title=" + (got?.title ?: "null") + "|urlArg=" + BookChapterDao.lastBookUrl + "|indexArg=" + BookChapterDao.lastIndex)

        // s2 图片内容判定：显式下载走 hasExplicitImageContent，否则 hasImageContent
        reset()
        BookHelp.imageContentValue = false
        BookHelp.explicitImageContentValue = true
        val normal = repo.hasImageContent(book, chapter, false)
        val explicit = repo.hasImageContent(book, chapter, true)
        rec("s2_has_image_content", "normal=" + normal + "|explicit=" + explicit + "|calls=" + BookHelp.calls.joinToString(","))

        // s3 正文判定透传
        reset()
        BookHelp.hasContentValue = true
        rec("s3_has_content", "value=" + repo.hasContent(book, chapter) + "|calls=" + BookHelp.calls.joinToString(","))

        // s4 图片缓存任务：LAZY 不执行，startNow 后按 getContent→saveImages→isComplete 顺序跑完
        reset()
        BookHelp.contentValue = "正文A"
        BookHelp.cacheCompleteValue = true
        val task = repo.saveCachedImagesTask(scope, EmptyCoroutineContext, source, book, chapter, CoroutineStart.LAZY)
        val lazyBefore = task.executed
        task.startNow()
        rec(
            "s4_save_images_task",
            "lazyBefore=" + lazyBefore + "|executed=" + task.executed + "|failure=" + failureText(task.failure) +
                "|calls=" + BookHelp.calls.joinToString(",") + "|created=" + Coroutine.created.size
        )

        // s5 图片缓存：缺正文直接抛 NoStackTraceException（不调用 saveImages）
        reset()
        BookHelp.contentValue = null
        val missing = Coroutine.async(scope, EmptyCoroutineContext, CoroutineStart.DEFAULT, EmptyCoroutineContext) {
            repo.saveCachedImagesAwait(source, book, chapter)
        }
        rec("s5_missing_content", "failure=" + failureText(missing.failure) + "|calls=" + BookHelp.calls.joinToString(","))

        // s6 图片缓存：saveImages 完成后完整性判定失败也算失败
        reset()
        BookHelp.contentValue = "正文B"
        BookHelp.cacheCompleteValue = false
        BookHelp.saveImagesFailures = 2
        val incomplete = Coroutine.async(scope, EmptyCoroutineContext, CoroutineStart.DEFAULT, EmptyCoroutineContext) {
            repo.saveCachedImagesAwait(source, book, chapter, explicitDownload = true)
        }
        rec("s6_incomplete_cache", "failure=" + failureText(incomplete.failure) + "|calls=" + BookHelp.calls.joinToString(","))

        // s7 正文下载任务：DEFAULT 立即执行并透传 semaphore
        reset()
        WebBook.contentAwaitValue = "正文X"
        val download = repo.downloadContentTask(
            scope = scope,
            bookSource = source,
            book = book,
            chapter = chapter,
            context = EmptyCoroutineContext,
            semaphore = semaphore,
        )
        val downloadDeferred = !download.executed
        val argsBeforeRun = WebBook.lastGetContentArgs
        download.startNow()
        rec(
            "s7_download_content_task",
            "args=" + argsBeforeRun + "|deferred=" + downloadDeferred + "|executed=" + download.executed +
                "|result=" + (download.result ?: "null") + "|awaitBook=" + WebBook.lastAwaitBookUrl + "|awaitIndex=" + WebBook.lastAwaitIndex
        )

        // s8 缓存任务：Coroutine.async 包装 getContentAwait
        reset()
        WebBook.contentAwaitValue = "正文C"
        val cache = repo.cacheContentTask(scope = scope, bookSource = source, book = book, chapter = chapter, context = EmptyCoroutineContext)
        val cacheDeferred = !cache.executed
        cache.startNow()
        rec(
            "s8_cache_content_task",
            "deferred=" + cacheDeferred + "|executed=" + cache.executed + "|result=" + (cache.result ?: "null") +
                "|awaitBook=" + WebBook.lastAwaitBookUrl + "|awaitIndex=" + WebBook.lastAwaitIndex
        )

        // s9 正文直取：返回值与参数下传
        reset()
        WebBook.contentAwaitValue = "正文D"
        val awaited = Coroutine.async(scope, EmptyCoroutineContext, CoroutineStart.DEFAULT, EmptyCoroutineContext) {
            repo.downloadContentAwait(source, book, chapter)
        }
        rec(
            "s9_download_content_await",
            "result=" + (awaited.result ?: "null") + "|awaitBook=" + WebBook.lastAwaitBookUrl + "|awaitIndex=" + WebBook.lastAwaitIndex
        )

        println(render())
    }
}
