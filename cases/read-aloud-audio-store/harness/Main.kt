package io.legado.app.help.readaloud.playback

import io.legado.app.data.AppDatabase
import io.legado.app.data.AppDbHolder
import io.legado.app.data.ReadAloudAudioDownloadDao
import io.legado.app.data.entities.ReadAloudAudioDownload
import io.legado.app.utils.MD5Utils
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import splitties.init.appCtx
import java.io.File
import java.nio.file.Files
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * 闭包内 harness：驱动 ReadAloudAudioStore（object 单例）跑 12 个确定性场景。
 * 依赖全部替换为替身：appCtx.filesDir 指向临时目录（不打印路径）、appDb 换成内存 DAO。
 * 音频管线未建模：只有真实文件字节数与内容，没有解码/播放/时间轴。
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

    private fun fmtF(f: Float): String = "%.4f".format(f)

    private fun pBrief(p: ReadAloudAudioStore.Progress): String =
        "run=" + p.running + "|book=" + p.bookUrl + "|ch=" + p.chapterDone + "/" + p.chapterTotal +
            "|cur=" + p.currentChapter + "|se=" + p.sentenceDone + "/" + p.sentenceTotal +
            "|failed=" + p.failed

    private class FakeDao : ReadAloudAudioDownloadDao {
        private val rows = ArrayList<ReadAloudAudioDownload>()

        private fun idx(bookUrl: String, chapterIndex: Int): Int =
            rows.indexOfFirst { it.bookUrl == bookUrl && it.chapterIndex == chapterIndex }

        override suspend fun getForBook(bookUrl: String): List<ReadAloudAudioDownload> =
            rows.filter { it.bookUrl == bookUrl }.sortedBy { it.chapterIndex }

        override suspend fun getDownloadedChapters(bookUrl: String): List<Int> =
            rows.filter { it.bookUrl == bookUrl }.map { it.chapterIndex }.sorted()

        override fun flowDownloadedChapters(bookUrl: String): Flow<List<Int>> =
            flowOf { rows.filter { it.bookUrl == bookUrl }.map { it.chapterIndex }.sorted() }

        override suspend fun getOne(bookUrl: String, chapterIndex: Int): ReadAloudAudioDownload? {
            val i = idx(bookUrl, chapterIndex)
            return if (i >= 0) rows[i] else null
        }

        override suspend fun upsert(vararg item: ReadAloudAudioDownload) {
            for (x in item) {
                val i = idx(x.bookUrl, x.chapterIndex)
                if (i >= 0) rows[i] = x else rows.add(x)
            }
        }

        override suspend fun delete(bookUrl: String, chapterIndex: Int) {
            val i = idx(bookUrl, chapterIndex)
            if (i >= 0) rows.removeAt(i)
        }

        override suspend fun deleteForBook(bookUrl: String) {
            rows.removeAll { it.bookUrl == bookUrl }
        }
    }

    private lateinit var root: File

    private fun dirOf(bookUrl: String): File =
        File(root, "readAloudAudio" + File.separator + MD5Utils.md5Encode16(bookUrl))

    private fun fileOf(bookUrl: String, name: String): File = File(dirOf(bookUrl), name + ".mp3")

    private fun putFile(bookUrl: String, name: String, bytes: Int, fill: Int = 0): File {
        val f = fileOf(bookUrl, name)
        f.parentFile.mkdirs()
        f.writeBytes(ByteArray(bytes) { fill.toByte() })
        return f
    }

    private fun srcFile(name: String, text: String): File {
        val f = File(root, "src-" + name)
        f.writeText(text)
        return f
    }

    private fun exists(bookUrl: String, name: String): Boolean = fileOf(bookUrl, name).exists()

    @JvmStatic
    fun main(args: Array<String>) {
        root = Files.createTempDirectory("arkts-ra-").toFile()
        appCtx.filesDir = root
        val dao = FakeDao()
        val db = AppDatabase()
        db.readAloudAudioDownloadDao = dao
        AppDbHolder.current = db

        val b1 = "book://ra-one"

        // s1 无声占位判定
        val silent = putFile(b1, "silent", 2160)
        val normal = putFile(b1, "normal", 100, 7)
        val zero = putFile(b1, "zero", 0)
        rec("s1_silent_placeholder", "null=" + ReadAloudAudioStore.isSilentPlaceholder(null))
        rec("s1_silent_placeholder", "2160=" + ReadAloudAudioStore.isSilentPlaceholder(silent))
        rec("s1_silent_placeholder", "100=" + ReadAloudAudioStore.isSilentPlaceholder(normal))
        rec("s1_silent_placeholder", "0=" + ReadAloudAudioStore.isSilentPlaceholder(zero))

        // s2 downloadedFile 的五种 null 来源
        rec("s2_downloaded_file", "nullUrl=" + (ReadAloudAudioStore.downloadedFile(null, "normal") == null))
        rec("s2_downloaded_file", "emptyUrl=" + (ReadAloudAudioStore.downloadedFile("", "normal") == null))
        rec("s2_downloaded_file", "missing=" + (ReadAloudAudioStore.downloadedFile(b1, "nope") == null))
        rec("s2_downloaded_file", "ok=" + (ReadAloudAudioStore.downloadedFile(b1, "normal") != null))
        rec("s2_downloaded_file", "zeroFile=" + (ReadAloudAudioStore.downloadedFile(b1, "zero") == null))
        rec("s2_downloaded_file", "silent=" + (ReadAloudAudioStore.downloadedFile(b1, "silent") == null))

        // s3 saveFrom：源缺失/源空/正常复制/已存在不覆盖/覆盖无声占位
        val src1 = srcFile("one", "AUDIO-1")
        val srcEmpty = srcFile("empty", "")
        rec("s3_save_from", "missingSrc=" + (ReadAloudAudioStore.saveFrom(b1, "k1", File(root, "nope")) == null))
        rec("s3_save_from", "emptySrc=" + (ReadAloudAudioStore.saveFrom(b1, "k1", srcEmpty) == null))
        val saved = ReadAloudAudioStore.saveFrom(b1, "k1", src1)
        rec("s3_save_from", "saved=" + (saved != null) + "|len=" + (saved?.length() ?: -1L) + "|exists=" + exists(b1, "k1"))
        val src2 = srcFile("two", "AUDIO-2-LONGER")
        val again = ReadAloudAudioStore.saveFrom(b1, "k1", src2)
        rec("s3_save_from", "reuse=" + (again != null) + "|len=" + (again?.length() ?: -1L))
        putFile(b1, "k2", 2160)
        val over = ReadAloudAudioStore.saveFrom(b1, "k2", src2)
        rec("s3_save_from", "overSilent=" + (over != null) + "|len=" + (over?.length() ?: -1L))

        // s4 进度分数：Float 取值只挑 float32 可精确表示的（0/0.25/0.5/0.75/1）
        ReadAloudAudioStore.beginDownload(b1, 4)
        rec("s4_fractions", "init=" + pBrief(ReadAloudAudioStore.progress.value))
        rec("s4_fractions", "ch0=" + fmtF(ReadAloudAudioStore.progress.value.chapterFraction))
        ReadAloudAudioStore.updateProgress { it.copy(chapterDone = 1, sentenceTotal = 8, sentenceDone = 3) }
        rec(
            "s4_fractions",
            "ch1=" + fmtF(ReadAloudAudioStore.progress.value.chapterFraction) +
                "|se3=" + fmtF(ReadAloudAudioStore.progress.value.sentenceFraction),
        )
        ReadAloudAudioStore.updateProgress { it.copy(chapterDone = 2) }
        rec("s4_fractions", "ch2=" + fmtF(ReadAloudAudioStore.progress.value.chapterFraction))
        ReadAloudAudioStore.updateProgress { it.copy(chapterDone = 4) }
        rec("s4_fractions", "ch4=" + fmtF(ReadAloudAudioStore.progress.value.chapterFraction))
        ReadAloudAudioStore.beginDownload(b1, 0)
        rec(
            "s4_fractions",
            "zeroTotal=" + fmtF(ReadAloudAudioStore.progress.value.chapterFraction) +
                "|coerced=" + ReadAloudAudioStore.progress.value.chapterTotal,
        )

        // s5 beginDownload 重置全部字段
        ReadAloudAudioStore.updateProgress { it.copy(failed = 3, currentChapter = "old", sentenceTotal = 9, sentenceDone = 9) }
        ReadAloudAudioStore.beginDownload("book://ra-two", 3)
        rec("s5_begin_resets", pBrief(ReadAloudAudioStore.progress.value))

        // s6 原子更新 + 收尾
        ReadAloudAudioStore.updateProgress { it.copy(failed = 2, currentChapter = "第1章") }
        rec("s6_update_finish", "updated=" + pBrief(ReadAloudAudioStore.progress.value))
        ReadAloudAudioStore.finishProgress()
        rec("s6_update_finish", "finished=" + pBrief(ReadAloudAudioStore.progress.value))

        // s7 record + list + 订阅
        runBlockingStub { ReadAloudAudioStore.record(b1, 1, "第一章", listOf("a", "b", "c")) }
        val rows7 = runBlockingStub { ReadAloudAudioStore.list(b1) }
        rec(
            "s7_record_list",
            "size=" + rows7.size + "|files=" + rows7[0].files + "|count=" + rows7[0].sentenceCount +
                "|title=" + rows7[0].title,
        )
        rec("s7_record_list", "chapters=" + runBlockingStub { ReadAloudAudioStore.downloadedChapters(b1) })
        rec("s7_record_list", "flow=" + ReadAloudAudioStore.flowDownloadedChapters(b1).last())

        // s8 多章 + 空文件清单
        runBlockingStub { ReadAloudAudioStore.record(b1, 2, "第二章", listOf("d")) }
        runBlockingStub { ReadAloudAudioStore.record(b1, 3, "", emptyList()) }
        val rows8 = runBlockingStub { ReadAloudAudioStore.list(b1) }
        rec("s8_multi_record", "size=" + rows8.size + "|c3count=" + rows8[2].sentenceCount + "|c3names=" + rows8[2].fileNames)
        rec("s8_multi_record", "chapters=" + runBlockingStub { ReadAloudAudioStore.downloadedChapters(b1) })

        // s9 删单章：返回句子数 + 文件真的删掉
        val sa = srcFile("a", "AAAA")
        ReadAloudAudioStore.saveFrom(b1, "a", sa)
        ReadAloudAudioStore.saveFrom(b1, "b", sa)
        rec("s9_delete_one", "beforeA=" + exists(b1, "a") + "|beforeB=" + exists(b1, "b"))
        rec("s9_delete_one", "removed=" + runBlockingStub { ReadAloudAudioStore.delete(b1, 1) })
        rec("s9_delete_one", "afterA=" + exists(b1, "a") + "|afterB=" + exists(b1, "b"))
        rec("s9_delete_one", "missing=" + runBlockingStub { ReadAloudAudioStore.delete(b1, 99) })

        // s10 批量删章
        rec(
            "s10_delete_chapters",
            "removed=" + runBlockingStub { ReadAloudAudioStore.deleteChapters(b1, listOf(2, 3)) } +
                "|left=" + runBlockingStub { ReadAloudAudioStore.list(b1) }.size,
        )

        // s11 整本删
        runBlockingStub { ReadAloudAudioStore.record(b1, 5, "第五章", listOf("e", "f")) }
        rec(
            "s11_delete_book",
            "removed=" + runBlockingStub { ReadAloudAudioStore.deleteBook(b1) } +
                "|left=" + runBlockingStub { ReadAloudAudioStore.list(b1) }.size,
        )
        rec("s11_delete_book", "unknown=" + runBlockingStub { ReadAloudAudioStore.deleteBook("book://none") })

        // s12 落盘后再取回
        val rt = srcFile("rt", "ROUND-TRIP")
        val saved12 = ReadAloudAudioStore.saveFrom(b1, "rt", rt)
        val got12 = ReadAloudAudioStore.downloadedFile(b1, "rt")
        rec(
            "s12_roundtrip",
            "saved=" + (saved12 != null) + "|found=" + (got12 != null) + "|len=" + (got12?.length() ?: -1L),
        )

        println(render())
    }
}
