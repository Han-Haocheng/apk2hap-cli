package io.legado.app.data.repository.manga

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.startCoroutine
import kotlinx.coroutines.CancellationHook

/**
 * golden harness for MangaExportWriter。
 * 输出单个 JSON 数组 [{scenario, pages:[{text}]}]；不含时间戳/随机/绝对路径。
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

    // suspend 调用在 harness 内不会真的挂起（stub 的 currentCoroutineContext 非 suspend），
    // 因此用 startCoroutine 即可同步取回结果。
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
        if (!done) throw IllegalStateException("harness coroutine suspended unexpectedly")
        val thrown = failure
        if (thrown != null) throw thrown
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    private fun bytes(vararg values: Int): ByteArray = ByteArray(values.size) { values[it].toByte() }

    private fun text(value: String): ByteArray = value.toByteArray(Charsets.UTF_8)

    // 每种格式只保留足够触发 magic 判断的头部字节，尾部填充 0x41 使长度可区分。
    private fun sample(kind: String): ByteArray = when (kind) {
        "jpg" -> bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x41, 0x42)
        "png" -> bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01)
        "gif" -> bytes('G'.code, 'I'.code, 'F'.code, '8'.code, '9'.code, 'a'.code, 0x01)
        "webp" -> bytes(
            'R'.code, 'I'.code, 'F'.code, 'F'.code, 0x24, 0x00, 0x00, 0x00,
            'W'.code, 'E'.code, 'B'.code, 'P'.code, 0x56, 0x50,
        )
        "bmp" -> bytes('B'.code, 'M'.code, 0x36, 0x00, 0x00, 0x00)
        "avif" -> bytes(
            0x00, 0x00, 0x00, 0x1c, 'f'.code, 't'.code, 'y'.code, 'p'.code,
            'a'.code, 'v'.code, 'i'.code, 'f'.code, 0x00, 0x00, 0x00, 0x00,
            'a'.code, 'v'.code, 'i'.code, 'f'.code,
        )
        "txt" -> text("plain text")
        else -> throw IllegalArgumentException("unknown sample " + kind)
    }

    private fun page(chapter: Int, title: String, pageNumber: Int, kind: String): MangaExportPage =
        MangaExportPage(chapter, title, pageNumber) { ByteArrayInputStream(sample(kind)) }

    private class ZeroStream : InputStream() {
        override fun read(): Int = 0
        override fun read(b: ByteArray, off: Int, len: Int): Int = 0
    }

    private class Sink {
        val entries = LinkedHashMap<String, ByteArray>()

        fun open(path: String): OutputStream = object : ByteArrayOutputStream() {
            override fun close() {
                entries[path] = toByteArray()
            }
        }
    }

    private fun countHeaders(zip: ByteArray): Int {
        var count = 0
        var i = 0
        while (i + 3 < zip.size) {
            val isHeader = zip[i] == 0x50.toByte() && zip[i + 1] == 0x4b.toByte() &&
                zip[i + 2] == 0x03.toByte() && zip[i + 3] == 0x04.toByte()
            if (isHeader) {
                count++
                i += 4
            } else {
                i++
            }
        }
        return count
    }

    // 本地文件头 offset 8..9 是压缩方法（0=STORED，8=DEFLATED）。
    private fun zipMethod(zip: ByteArray): Int {
        if (zip.size < 10) return -1
        return (zip[8].toInt() and 0xff) or ((zip[9].toInt() and 0xff) shl 8)
    }

    private fun containsName(zip: ByteArray, name: String): Boolean {
        val target = name.toByteArray(Charsets.UTF_8)
        if (target.isEmpty() || zip.size < target.size) return false
        outer@ for (i in 0..zip.size - target.size) {
            for (j in target.indices) {
                if (zip[i + j] != target[j]) continue@outer
            }
            return true
        }
        return false
    }

    private fun reason(error: Throwable): String {
        val cause = error.cause
        return if (cause == null) "none" else cause.message ?: "none"
    }

    private fun preparedPages(chapter: Int, title: String, kinds: List<String>): List<PreparedMangaExportPage> =
        runBlocking {
            MangaExportWriter.prepare(kinds.mapIndexed { i, kind -> page(chapter, title, i + 1, kind) })
        }

    private fun basic(): Unit {
        val prepared = preparedPages(1, "Chapter 1", listOf("jpg", "png"))
        rec("s1_prepare_basic", "count=" + prepared.size)
        for (p in prepared) rec("s1_prepare_basic", p.path)

        val wide = runBlocking {
            MangaExportWriter.prepare(
                listOf(
                    page(12345, "Wide", 7, "jpg"),
                    page(3, "Wide", 123456, "png"),
                ),
            )
        }
        rec("s2_prepare_width", "count=" + wide.size)
        for (p in wide) rec("s2_prepare_width", p.path)

        val none = runBlocking { MangaExportWriter.prepare(emptyList()) }
        rec("s3_prepare_empty", "count=" + none.size)

        rec("s4_safe_name", "empty=" + MangaExportWriter.safeName(""))
        rec("s4_safe_name", "control=" + MangaExportWriter.safeName("a\u0001b"))
        rec("s4_safe_name", "reserved=" + MangaExportWriter.safeName("a/b:c*d?e|f"))
        rec("s4_safe_name", "blank=" + MangaExportWriter.safeName("   "))
        rec("s4_safe_name", "dots=" + MangaExportWriter.safeName("..."))
        rec("s4_safe_name", "trail=" + MangaExportWriter.safeName("name. . ."))
        rec("s4_safe_name", "long=" + MangaExportWriter.safeName("x".repeat(120)).length)
        rec("s4_safe_name", "unicode=" + MangaExportWriter.safeName("第1话 <序>"))

        rec("s5_unique_name", "free=" + MangaExportWriter.uniqueName("a", ".cbz", emptySet()))
        rec("s5_unique_name", "case=" + MangaExportWriter.uniqueName("a", ".cbz", setOf("A.CBZ")))
        rec("s5_unique_name", "chain=" + MangaExportWriter.uniqueName("a", ".cbz", linkedSetOf("a.cbz", "a (1).cbz", "A (2).CBZ")))
        rec("s5_unique_name", "suffix=" + MangaExportWriter.uniqueName("b", ".zip", setOf("b.cbz")))
    }

    private fun folder(): Unit {
        val source = listOf(sample("jpg"), sample("png"), sample("gif"))
        val prepared = runBlocking {
            MangaExportWriter.prepare(
                listOf(
                    page(1, "Folder", 1, "jpg"),
                    page(1, "Folder", 2, "png"),
                    page(2, "Folder", 3, "gif"),
                ),
            )
        }
        val sink = Sink()
        val progress = mutableListOf<String>()
        runBlocking {
            MangaExportWriter.writeFolder(
                prepared,
                { path -> sink.open(path) },
                { done, total -> progress.add(done.toString() + "/" + total.toString()) },
            )
        }
        rec("s6_write_folder", "prog=" + progress.joinToString(","))
        for (index in prepared.indices) {
            val path = prepared[index].path
            val written = sink.entries[path]
            val length = if (written == null) -1 else written.size
            val match = written != null && written.contentEquals(source[index])
            rec("s6_write_folder", path + "|len=" + length + "|match=" + match)
        }
    }

    private fun cbz(): Unit {
        val prepared = preparedPages(3, "Cbz", listOf("jpg", "png"))
        val buffer = ByteArrayOutputStream()
        val progress = mutableListOf<String>()
        runBlocking {
            MangaExportWriter.writeCbz(
                prepared,
                buffer,
                { done, total -> progress.add(done.toString() + "/" + total.toString()) },
            )
        }
        val zip = buffer.toByteArray()
        rec("s7_write_cbz", "prog=" + progress.joinToString(","))
        rec("s7_write_cbz", "headers=" + countHeaders(zip))
        rec("s7_write_cbz", "method=" + zipMethod(zip))
        rec("s7_write_cbz", "names=" + prepared.joinToString(",") { if (containsName(zip, it.path)) "1" else "0" })
    }

    private fun failures(): Unit {
        val bad = listOf(MangaExportPage(2, "Bad", 5) { ByteArrayInputStream(text("plain text")) })
        try {
            runBlocking { MangaExportWriter.prepare(bad) }
            rec("s8_unsupported", "no-error")
        } catch (error: MangaExportPageException) {
            rec(
                "s8_unsupported",
                "page=" + error.page.chapterNumber + "_" + error.page.pageNumber + "|cause=" + reason(error),
            )
        }

        var calls = 0
        val switching = MangaExportPage(7, "Switch", 3) {
            calls += 1
            ByteArrayInputStream(if (calls == 1) sample("jpg") else sample("png"))
        }
        val prepared = runBlocking { MangaExportWriter.prepare(listOf(switching)) }
        rec("s9_format_changed", "path=" + prepared[0].path)
        val sink = Sink()
        try {
            runBlocking {
                MangaExportWriter.writeFolder(prepared, { path -> sink.open(path) }, { _, _ -> })
            }
            rec("s9_format_changed", "no-error")
        } catch (error: MangaExportPageException) {
            rec("s9_format_changed", "page=" + error.page.pageNumber + "|cause=" + reason(error) + "|written=" + sink.entries.size)
        }

        val zero = listOf(MangaExportPage(3, "Zero", 1) { ZeroStream() })
        try {
            runBlocking { MangaExportWriter.prepare(zero) }
            rec("s10_no_progress", "no-error")
        } catch (error: MangaExportPageException) {
            rec("s10_no_progress", "cause=" + reason(error))
        }
    }

    private fun cancellation(): Unit {
        val prepared = preparedPages(4, "Cancel", listOf("jpg"))
        CancellationHook.cancelled = true
        try {
            runBlocking {
                MangaExportWriter.writeFolder(prepared, { path -> Sink().open(path) }, { _, _ -> })
            }
            rec("s11_cancellation", "no-error")
        } catch (error: CancellationException) {
            rec("s11_cancellation", "type=" + error.javaClass.simpleName + "|msg=" + (error.message ?: "none"))
        } finally {
            CancellationHook.cancelled = false
        }

        // 取消发生在 try 内部：catch 后重新 ensureActive，必须抛取消而不是包装成 MangaExportPageException。
        val cancelledInside = listOf(
            MangaExportPage(5, "CancelInside", 2) {
                CancellationHook.cancelled = true
                throw IOException("boom")
            },
        )
        try {
            runBlocking { MangaExportWriter.prepare(cancelledInside) }
            rec("s12_cancel_in_catch", "no-error")
        } catch (error: CancellationException) {
            rec("s12_cancel_in_catch", "type=" + error.javaClass.simpleName)
        } catch (error: MangaExportPageException) {
            rec("s12_cancel_in_catch", "wrapped=" + reason(error))
        } finally {
            CancellationHook.cancelled = false
        }
    }

    @JvmStatic
    fun main(args: Array<String>) {
        basic()
        folder()
        cbz()
        failures()
        cancellation()
        println(render())
    }
}
