package io.legado.app.data.repository

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.entities.TranslationCache
import io.legado.app.data.entities.TranslationCache.Companion.STATUS_PENDING
import io.legado.app.data.entities.TranslationCache.Companion.STATUS_SUCCESS
import io.legado.app.help.book.BookHelp
import java.io.File
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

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

    private val cacheRoot = File(System.getProperty("java.io.tmpdir"), "b2-translation-cache-harness")

    private fun resetRoot() {
        cacheRoot.deleteRecursively()
        cacheRoot.mkdirs()
    }

    private fun runSuspend(block: suspend () -> Unit): Throwable? {
        var failure: Throwable? = null
        val body: suspend () -> Unit = {
            try {
                block()
            } catch (t: Throwable) {
                failure = t
            }
        }
        body.startCoroutine(object : Continuation<Unit> {
            override val context = EmptyCoroutineContext
            override fun resumeWith(result: Result<Unit>) {
                result.exceptionOrNull()?.let { failure = it }
            }
        })
        return failure
    }

    private fun names(dir: File?, filter: (String) -> Boolean): String {
        if (dir == null || !dir.isDirectory) return "[]"
        val list = dir.listFiles()?.filter { filter(it.name) }?.map { it.name }?.sorted() ?: emptyList()
        return "[" + list.joinToString(",") + "]"
    }

    private fun countChunks(dir: File?): Int {
        if (dir == null || !dir.isDirectory) return 0
        return dir.listFiles()?.count { it.name.endsWith(".chunks.jsonl") } ?: 0
    }

    @JvmStatic
    fun main(args: Array<String>) {
        resetRoot()
        BookHelp.cachePath = cacheRoot.absolutePath
        val repo = TranslationCacheRepositoryImpl()
        val book = Book("测试书", "bookUrl1", "作者")
        val chapter = BookChapter(7, "第七章", "ch1")
        val chapter2 = BookChapter(12, "第十二章", "ch2")
        val bookFolder = File(cacheRoot, book.getFolderName())

        // s1 缓存文件命名：{index}-{titleMD5}.{lang}.nb（chapter.getFileName 的 .nb 被剥掉再加语言）
        resetRoot()
        val cacheFile = repo.getCacheFile(book, chapter, "en")
        rec("s1_cache_file_name", "name=" + cacheFile.name + "|folder=" + cacheFile.parentFile?.name)

        // s2 正文读写往返 + 空内容视为未缓存
        resetRoot()
        runSuspend { repo.writeTranslation(book, chapter, "en", "hello") }
        val read1 = runSuspend2 { repo.readTranslation(book, chapter, "en") }
        runSuspend { repo.writeTranslation(book, chapter, "en", "") }
        val read2 = runSuspend2 { repo.readTranslation(book, chapter, "en") }
        rec("s2_write_read", "first=" + read1 + "|emptyAsNull=" + (read2 == null))

        // s3 未写入的语言返回 null
        val read3 = runSuspend2 { repo.readTranslation(book, chapter, "ja") }
        rec("s3_read_missing", "missing=" + (read3 == null))

        // s4 分块落盘 + 按 contentHash/成功态过滤 + chunkIndex 排序
        resetRoot()
        runSuspend {
            repo.saveChunk(book, chapter, "en", 0, "orig0", repo.computeContentHash("orig0"), "p1", STATUS_SUCCESS, "译0", null)
            repo.saveChunk(book, chapter, "en", 1, "orig1", repo.computeContentHash("orig0"), "p1", STATUS_PENDING, null, null)
            repo.saveChunk(book, chapter, "en", 2, "orig2", repo.computeContentHash("orig2"), "p2", STATUS_SUCCESS, "译2", null)
        }
        val byHash0 = runSuspend2 { repo.getCachedChunks(book, chapter, "en", repo.computeContentHash("orig0")) }
        val byHash2 = runSuspend2 { repo.getCachedChunks(book, chapter, "en", repo.computeContentHash("orig2")) }
        rec("s4_chunks_by_hash", "hash0=" + byHash0.map { it.chunkIndex } + "|hash2=" + byHash2.map { it.chunkIndex })

        // s5 单块读取：带译文/状态/provider；越界返回 null
        val chunk2 = runSuspend2 { repo.getCachedChunk(book, chapter, "en", 2) }
        val chunk9 = runSuspend2 { repo.getCachedChunk(book, chapter, "en", 9) }
        rec(
            "s5_chunk_by_index",
            "translated=" + chunk2?.translatedChunkContent + "|status=" + chunk2?.status + "|provider=" + chunk2?.provider + "|missing=" + (chunk9 == null)
        )

        // s6 内容 hash 与缓存 key 的确定性
        rec("s6_hash_and_key", "md5abc=" + repo.computeContentHash("abc") + "|key=" + repo.computeCacheKey("u1", 3, 5, "en"))

        // s7 缓存体积：只统计 .nb 文件；chunk 文件不计入
        runSuspend { repo.writeTranslation(book, chapter, "en", "abc") }
        runSuspend { repo.writeTranslation(book, chapter, "ja", "hello") }
        runSuspend { repo.writeTranslation(book, chapter2, "en", "unused") }
        val size = repo.getTranslationCacheSize()
        val withChunks = size + countChunks(bookFolder)
        rec("s7_cache_size", "size=" + size + "|chunkFilesExcluded=" + countChunks(bookFolder) + "|totalIfCounted=" + withChunks)

        // s8 删除单章译文：缓存文件与 chunk 文件同时清理
        runSuspend { repo.writeTranslation(book, chapter, "de", "德语") }
        runSuspend { repo.saveChunk(book, chapter, "de", 0, "o", repo.computeContentHash("o"), "p", STATUS_SUCCESS, "t", null) }
        val beforeExists = File(bookFolder, chapter.getFileName().removeSuffix(".nb") + ".de.nb").exists()
        runSuspend { repo.deleteTranslation(book, chapter, "de") }
        val afterExists = File(bookFolder, chapter.getFileName().removeSuffix(".nb") + ".de.nb").exists()
        val afterChunks = runSuspend2 { repo.getCachedChunks(book, chapter, "de", repo.computeContentHash("o")) }
        rec("s8_delete_translation", "before=" + beforeExists + "|after=" + afterExists + "|chunksAfter=" + afterChunks.size)

        // s9 按书删除指定语言：只清目标语言的 .nb 与 .chunks.jsonl
        resetRoot()
        runSuspend { repo.writeTranslation(book, chapter2, "en", "en2") }
        runSuspend { repo.writeTranslation(book, chapter2, "ja", "ja2") }
        runSuspend { repo.deleteTranslationForBook(book, "en") }
        rec("s9_delete_for_book", "nb=" + names(bookFolder) { it.endsWith(".nb") } + "|chunks=" + countChunks(bookFolder) + "|exists=" + bookFolder.exists())

        // s10 清全部 chunk 缓存
        runSuspend { repo.saveChunk(book, chapter, "en", 0, "a", "h", "p", STATUS_SUCCESS, "t", null) }
        runSuspend { repo.saveChunk(book, chapter2, "ja", 0, "b", "h", "p", STATUS_SUCCESS, "t", null) }
        runSuspend { repo.clearAllChunkCache() }
        rec("s10_clear_all_chunks", "chunks=" + countChunks(bookFolder) + "|dirExists=" + bookFolder.exists())

        println(render())
    }

    private fun <T> runSuspend2(block: suspend () -> T): T {
        var value: T? = null
        var failure: Throwable? = null
        val body: suspend () -> Unit = {
            try {
                value = block()
            } catch (t: Throwable) {
                failure = t
            }
        }
        body.startCoroutine(object : Continuation<Unit> {
            override val context = EmptyCoroutineContext
            override fun resumeWith(result: Result<Unit>) {
                result.exceptionOrNull()?.let { failure = it }
            }
        })
        failure?.let { throw it }
        @Suppress("UNCHECKED_CAST")
        return value as T
    }
}
