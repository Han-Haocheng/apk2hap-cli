package io.legado.app.help.book

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/**
 * BookImageFileStore 的确定性 harness（16 场景）。
 * 约定：只输出「相对于临时根目录」的事实（存在性 / 文件内容 / 目录内文件名 / 异常消息），
 * 不输出绝对路径、时间戳或随机值，保证 gen-golden 两次运行逐字节一致。
 */
object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, text: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(text)
    }

    private fun esc(value: String): String {
        val builder = StringBuilder()
        for (c in value) {
            when (c) {
                '"' -> builder.append("\\\"")
                '\\' -> builder.append("\\\\")
                '\n' -> builder.append("\\n")
                else -> if (c.code < 0x20) builder.append("\\u%04x".format(c.code)) else builder.append(c)
            }
        }
        return builder.toString()
    }

    private fun render(): String {
        val builder = StringBuilder("[")
        var first = true
        for ((name, rows) in scenarios) {
            if (!first) builder.append(',')
            first = false
            builder.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { index, row ->
                if (index > 0) builder.append(',')
                builder.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            builder.append("]}")
        }
        builder.append(']')
        return builder.toString()
    }

    private fun kv(vararg pairs: Pair<String, Any?>): String =
        pairs.joinToString("|") { it.first + "=" + it.second }

    private fun names(dir: File): String {
        val entries = dir.listFiles() ?: return "-"
        return entries.map { it.name }.sorted().joinToString(",")
    }

    private fun prep(root: File, path: String, content: String): File {
        val file = File(root, path)
        file.parentFile?.mkdirs()
        file.writeText(content)
        return file
    }

    private fun marker(file: File): File =
        File(File(file.parentFile, BookImageFileStore.ONLINE_MARKER_DIRECTORY), file.name)

    private fun index(file: File): File =
        File(File(file.parentFile, BookImageFileStore.DOWNLOAD_INDEX_DIRECTORY), file.name)

    private fun accessTimes(file: File): Long = when (file.name) {
        "a.jpg" -> 1L
        "b.jpg" -> 2L
        "c.jpg" -> 3L
        else -> 0L
    }

    private fun runSync(block: suspend () -> Unit) {
        var failure: Throwable? = null
        var completed = false
        block.startCoroutine(object : Continuation<Unit> {
            override val context: CoroutineContext = EmptyCoroutineContext

            override fun resumeWith(result: Result<Unit>) {
                completed = true
                failure = result.exceptionOrNull()
            }
        })
        if (!completed) throw IllegalStateException("suspend block did not complete synchronously")
        failure?.let { throw it }
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val roots = mutableListOf<File>()

        // s1: pin 只登记租约；带租约的文件不能被 deleteIfIdle 删除，close 幂等。
        val root1 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store1 = BookImageFileStore(validate = { it.length() > 0 })
        val a1 = prep(root1, "img/a.jpg", "abc")
        val lease1 = store1.pin(a1)
        rec("s1_pin_lease", kv("online" to store1.isOnline(a1), "download" to store1.isExplicitDownload(a1)))
        rec("s1_pin_lease", kv("leased_delete" to store1.deleteIfIdle(a1), "exists" to a1.exists()))
        lease1.close()
        rec("s1_pin_lease", kv("closed_delete" to store1.deleteIfIdle(a1), "exists" to a1.exists()))
        lease1.close()
        rec("s1_pin_lease", kv("double_close" to true, "exists" to a1.exists()))

        // s2: 在线标记的建立 / 重复建立 / 关闭 / 重复关闭 / touch 对不存在标记的空操作。
        val root2 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store2 = BookImageFileStore(validate = { it.length() > 0 })
        val b2 = prep(root2, "img/b.jpg", "abc")
        rec("s2_online_cycle", kv("initial_online" to store2.isOnline(b2), "initial_marker" to marker(b2).isFile))
        store2.setOnline(b2, true)
        rec("s2_online_cycle", kv("online" to store2.isOnline(b2), "marker" to marker(b2).isFile))
        store2.setOnline(b2, true)
        rec("s2_online_cycle", kv("repeat_online" to store2.isOnline(b2), "repeat_marker" to marker(b2).isFile))
        store2.touch(b2)
        rec("s2_online_cycle", kv("touch_marker" to marker(b2).isFile))
        store2.setOnline(b2, false)
        rec("s2_online_cycle", kv("offline" to store2.isOnline(b2), "offline_marker" to marker(b2).isFile))
        store2.touch(b2)
        store2.setOnline(b2, false)
        rec("s2_online_cycle", kv("repeat_offline" to store2.isOnline(b2), "repeat_offline_marker" to marker(b2).isFile))

        // s3: 显式下载文件拒绝被标记为在线；章节键按 index 精确匹配。
        val root3 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store3 = BookImageFileStore(validate = { it.length() > 0 })
        val c3 = prep(root3, "img/c.jpg", "abc")
        store3.retainDownload(c3, "c1")
        rec("s3_explicit_blocks_online", kv("download" to store3.isExplicitDownload(c3), "online" to store3.isOnline(c3), "idx" to index(c3).isFile))
        rec("s3_explicit_blocks_online", kv("c1" to store3.hasDownloadChapter(c3, "c1"), "c2" to store3.hasDownloadChapter(c3, "c2")))
        store3.setOnline(c3, true)
        rec("s3_explicit_blocks_online", kv("after_online" to store3.isOnline(c3), "after_marker" to marker(c3).isFile))

        // s4: 保留下载章节会清掉在线标记，并且多次保留累积章节键。
        val root4 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store4 = BookImageFileStore(validate = { it.length() > 0 })
        val d4 = prep(root4, "img/d.jpg", "abc")
        store4.setOnline(d4, true)
        rec("s4_retain_clears_online", kv("pre_online" to store4.isOnline(d4), "pre_marker" to marker(d4).isFile))
        store4.retainDownload(d4, "c1")
        store4.retainDownload(d4, "c2")
        rec("s4_retain_clears_online", kv("post_online" to store4.isOnline(d4), "c1" to store4.hasDownloadChapter(d4, "c1"), "c2" to store4.hasDownloadChapter(d4, "c2"), "idx" to index(d4).isFile))

        // s5: index 的版本号决定是否采信章节键。
        val root5 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store5 = BookImageFileStore(validate = { it.length() > 0 })
        val e5 = prep(root5, "img/e.jpg", "abc")
        index(e5).parentFile!!.mkdirs()
        index(e5).writeText("chapter.c1=explicit\n")
        rec("s5_index_schema", kv("missing_version" to store5.hasDownloadChapter(e5, "c1")))
        index(e5).writeText("version=2\nchapter.c1=explicit\n")
        rec("s5_index_schema", kv("version2" to store5.hasDownloadChapter(e5, "c1")))
        index(e5).writeText("version=1\nchapter.c1=explicit\n")
        rec("s5_index_schema", kv("version1" to store5.hasDownloadChapter(e5, "c1"), "other" to store5.hasDownloadChapter(e5, "c9")))

        // s6: 预算清理按访问时间从旧到新淘汰；降到预算内后停止。
        val root6 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store6 = BookImageFileStore(readAccessTime = { accessTimes(it) }, validate = { it.length() > 0 })
        val a6 = prep(root6, "img/a.jpg", "0123456789")
        val b6 = prep(root6, "img/b.jpg", "0123456789")
        val c6 = prep(root6, "img/c.jpg", "0123456789")
        store6.setOnline(a6, true)
        store6.setOnline(b6, true)
        store6.setOnline(c6, true)
        store6.trimOnlineCache(root6, 25)
        rec("s6_trim_evicts_oldest", kv("a" to a6.exists(), "b" to b6.exists(), "c" to c6.exists()))
        rec("s6_trim_evicts_oldest", kv("marker_a" to marker(a6).isFile, "marker_b" to marker(b6).isFile, "marker_c" to marker(c6).isFile))

        // s7: 显式下载文件不进候选；带租约的文件删不动，也不扣减总额。
        val root7 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store7 = BookImageFileStore(readAccessTime = { accessTimes(it) }, validate = { it.length() > 0 })
        val a7 = prep(root7, "img/a.jpg", "0123456789")
        val b7 = prep(root7, "img/b.jpg", "0123456789")
        val c7 = prep(root7, "img/c.jpg", "0123456789")
        store7.retainDownload(a7, "c1")
        store7.setOnline(b7, true)
        store7.setOnline(c7, true)
        val lease7 = store7.pin(b7)
        store7.trimOnlineCache(root7, 0)
        rec("s7_trim_skips_explicit_and_leased", kv("a" to a7.exists(), "b" to b7.exists(), "c" to c7.exists()))
        rec("s7_trim_skips_explicit_and_leased", kv("explicit" to store7.isExplicitDownload(a7), "chapter" to store7.hasDownloadChapter(a7, "c1"), "marker_b" to marker(b7).isFile))
        lease7.close()

        // s8: 子树里的租约同样阻止父目录清理。
        val root8 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store8 = BookImageFileStore(validate = { it.length() > 0 })
        val dir8 = File(root8, "tiles").also { it.mkdirs() }
        val child8 = prep(root8, "tiles/0.jpg", "abc")
        val childLease8 = store8.pin(child8)
        rec("s8_delete_if_idle_children", kv("child_leased" to store8.deleteIfIdle(dir8), "dir" to dir8.exists()))
        val dirLease8 = store8.pin(dir8)
        rec("s8_delete_if_idle_children", kv("both_leased" to store8.deleteIfIdle(dir8), "dir" to dir8.exists()))
        childLease8.close()
        rec("s8_delete_if_idle_children", kv("child_closed" to store8.deleteIfIdle(dir8), "dir" to dir8.exists()))
        dirLease8.close()
        rec("s8_delete_if_idle_children", kv("free" to store8.deleteIfIdle(dir8) { it.deleteRecursively() }, "dir" to dir8.exists(), "child" to child8.exists()))

        // s9: 迁移同时保护源与目标；任一有租约则整次不迁移。
        val root9 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store9 = BookImageFileStore(validate = { it.length() > 0 })
        val src9 = prep(root9, "a/tile.jpg", "xyz")
        File(root9, "b").mkdirs()
        val dst9 = File(root9, "b/tile.jpg")
        val srcLease9 = store9.pin(src9)
        rec("s9_move_if_idle", kv("src_leased" to store9.moveIfIdle(src9, dst9) { s, d -> s.renameTo(d) }, "src" to src9.exists(), "dst" to dst9.exists()))
        srcLease9.close()
        val dstLease9 = store9.pin(dst9)
        rec("s9_move_if_idle", kv("dst_leased" to store9.moveIfIdle(src9, dst9) { s, d -> s.renameTo(d) }, "src" to src9.exists(), "dst" to dst9.exists()))
        dstLease9.close()
        rec("s9_move_if_idle", kv("free" to store9.moveIfIdle(src9, dst9) { s, d -> s.renameTo(d) }, "src" to src9.exists(), "dst" to dst9.exists(), "content" to (if (dst9.exists()) dst9.readText() else "-")))

        // s10: withFileLock 期间条目在册（清理被拒），退出后条目回收（清理放行）。
        val root10 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store10 = BookImageFileStore(validate = { it.length() > 0 })
        val f10 = prep(root10, "w/a.jpg", "abc")
        var inside10 = true
        runSync { store10.withFileLock(f10) { inside10 = store10.deleteIfIdle(f10) { true } } }
        val after10 = store10.deleteIfIdle(f10) { true }
        rec("s10_with_file_lock", kv("inside" to inside10, "after" to after10, "exists" to f10.exists()))

        // s11: 有效性 = 存在文件 + 非空 + 校验器通过。
        val root11 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store11 = BookImageFileStore(validate = { file -> file.name != "bad.jpg" && file.readText().startsWith("a") })
        val empty11 = prep(root11, "v/empty.jpg", "")
        val ok11 = prep(root11, "v/ok.jpg", "abc")
        val bad11 = prep(root11, "v/bad.jpg", "abc")
        val missing11 = File(root11, "v/none.jpg")
        rec("s11_is_valid", kv("empty" to store11.isValid(empty11), "ok" to store11.isValid(ok11), "bad" to store11.isValid(bad11), "missing" to store11.isValid(missing11)))

        // s12: 写入走临时文件 + 同目录原子替换，结束后目录里只剩目标文件。
        val root12 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store12 = BookImageFileStore(validate = { it.length() > 0 })
        val f12 = prep(root12, "w/a.jpg", "old")
        store12.write(f12, ByteArrayInputStream("newdata".toByteArray()))
        rec("s12_write_replaces", kv("content" to f12.readText(), "len" to f12.length(), "files" to names(f12.parentFile!!)))

        // s13: 数据无效时抛异常，旧文件保持原样，临时文件不残留。
        val root13 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store13 = BookImageFileStore(validate = { it.readText().startsWith("ok:") })
        val f13 = prep(root13, "w/a.jpg", "ok:old")
        var error13 = "-"
        try {
            store13.write(f13, ByteArrayInputStream("bad".toByteArray()))
        } catch (e: IOException) {
            error13 = e.message ?: "-"
        }
        rec("s13_write_invalid_keeps_old", kv("error" to error13, "content" to f13.readText(), "files" to names(f13.parentFile!!)))

        // s14: ensureActive 抛错时中止写入，旧文件保持原样，临时文件不残留。
        val root14 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store14 = BookImageFileStore(validate = { it.readText().startsWith("ok:") })
        val f14 = prep(root14, "w/a.jpg", "ok:old")
        var calls14 = 0
        var error14 = "-"
        try {
            store14.write(f14, ByteArrayInputStream("ok:newdata".toByteArray())) {
                calls14 += 1
                if (calls14 > 1) throw IllegalStateException("cancelled")
            }
        } catch (e: IllegalStateException) {
            error14 = e.message ?: "-"
        }
        rec("s14_write_ensure_active", kv("error" to error14, "calls" to calls14, "content" to f14.readText(), "files" to names(f14.parentFile!!)))

        // s15: 目标父目录缺失时由写入路径创建。
        val root15 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store15 = BookImageFileStore(validate = { it.length() > 0 })
        val f15 = File(root15, "x/y/z/a.jpg")
        store15.write(f15, ByteArrayInputStream("ok:hello".toByteArray()))
        rec("s15_write_creates_parents", kv("exists" to f15.exists(), "content" to (if (f15.exists()) f15.readText() else "-"), "files" to names(f15.parentFile!!)))

        // s16: 负预算属于非法参数（require 前置断言）。
        val root16 = Files.createTempDirectory("bifs").toFile().also { roots.add(it) }
        val store16 = BookImageFileStore(validate = { it.length() > 0 })
        var error16 = "-"
        try {
            store16.trimOnlineCache(root16, -1)
        } catch (e: IllegalArgumentException) {
            error16 = e.message ?: "-"
        }
        rec("s16_trim_negative_budget", kv("error" to error16))

        println(render())
        roots.forEach { it.deleteRecursively() }
    }
}
