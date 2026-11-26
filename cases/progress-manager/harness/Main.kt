package io.legado.app.help.glide.progress

/**
 * 闭包内 harness：驱动 ProgressManager（object 单例）跑 11 个确定性场景，
 * 输出 [{scenario, pages:[{text}]}]。stub 只经 --manual-extractions 内联，不预置进闭包。
 *
 * 每个场景开头都 reset(urls)：注销相关 key 的监听器、清空事件缓冲、清空回调日志，
 * 保证场景之间不互相污染（ProgressManager 是进程级单例，没有 clear 接口）。
 */
object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()
    private val log = ArrayList<String>()

    // 监听器必须是稳定实例：removeListener(url, listener) 按引用比较，每次新建 lambda 删不掉。
    private val l1: OnProgressListener = { c, p, b, t ->
        log.add("L1:" + c + "/" + p + "/" + b + "/" + t)
    }
    private val l2: OnProgressListener = { c, p, b, t ->
        log.add("L2:" + c + "/" + p + "/" + b + "/" + t)
    }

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

    private fun reset(vararg urls: String) {
        for (u in urls) ProgressManager.removeListener(u)
        ProgressManager.progress.drain()
        log.clear()
    }

    private fun takeLog(): String {
        if (log.isEmpty()) return "-"
        val out = log.joinToString(";")
        log.clear()
        return out
    }

    private fun brief(p: DownloadProgress): String =
        "url=" + p.url + "|pct=" + p.percentage + "|read=" + p.bytesRead +
            "|total=" + p.totalBytes + "|done=" + p.isComplete

    private fun drainAll(): String {
        val rows = ProgressManager.progress.drain()
        if (rows.isEmpty()) return "-"
        return rows.joinToString(";") { brief(it) }
    }

    private fun hasListener(url: String): Boolean = ProgressManager.getProgressListener(url) != null

    @JvmStatic
    fun main(args: Array<String>) {
        val base = "https://img.example.com/a.jpg"
        val opt = base + ",{\"headers\":{\"Referer\":\"x\"}}"

        // s1 addListener：key 规范化 + 注册后立即回调 (false,1,0,0)
        reset(base, opt)
        ProgressManager.addListener(opt, l1)
        rec("s1_add_listener", "callbacks=" + takeLog())
        rec(
            "s1_add_listener",
            "byRaw=" + hasListener(base) + "|byOpt=" + hasListener(opt) +
                "|unknown=" + hasListener("https://img.example.com/none.jpg"),
        )
        rec("s1_add_listener", "emitted=" + drainAll())

        // s2 无消费者：hasConsumer=false，不回调不发射
        reset(base, opt)
        ProgressManager.LISTENER.onProgress(base, 10L, 100L)
        rec("s2_no_consumer", "callbacks=" + takeLog())
        rec("s2_no_consumer", "emitted=" + drainAll())

        // s3 totalBytes<=0：有监听器也直接返回（不算百分比、不判完成）
        reset(base, opt)
        ProgressManager.addListener(base, l1)
        log.clear()
        ProgressManager.LISTENER.onProgress(base, 50L, 0L)
        rec("s3_no_content_length", "callbacks=" + takeLog())
        rec("s3_no_content_length", "emitted=" + drainAll())

        // s4 百分比取整：33/66/12/87
        reset(base, opt)
        ProgressManager.addListener(base, l1)
        log.clear()
        ProgressManager.LISTENER.onProgress(base, 1L, 3L)
        ProgressManager.LISTENER.onProgress(base, 2L, 3L)
        ProgressManager.LISTENER.onProgress(base, 1L, 8L)
        ProgressManager.LISTENER.onProgress(base, 7L, 8L)
        rec("s4_percentage", "callbacks=" + takeLog())
        rec("s4_percentage", "emitted=" + drainAll())

        // s5 clamp 到 100 + 完成即注销；负读数 clamp 到 0
        reset(base, opt)
        ProgressManager.addListener(base, l1)
        log.clear()
        ProgressManager.LISTENER.onProgress(base, 150L, 100L)
        rec("s5_clamp", "callbacks=" + takeLog())
        rec("s5_clamp", "afterComplete_hasListener=" + hasListener(base))
        rec("s5_clamp", "emitted=" + drainAll())
        ProgressManager.addListener(base, l1)
        log.clear()
        ProgressManager.LISTENER.onProgress(base, -5L, 100L)
        rec("s5_clamp", "negCallbacks=" + takeLog())

        // s6 两个监听器：逐个移除，空了就删 key
        reset(base, opt)
        ProgressManager.addListener(base, l1)
        ProgressManager.addListener(base, l2)
        log.clear()
        ProgressManager.LISTENER.onProgress(base, 25L, 100L)
        rec("s6_two_listeners", "both=" + takeLog())
        ProgressManager.removeListener(base, l1)
        rec("s6_two_listeners", "afterRemoveL1_has=" + hasListener(base))
        ProgressManager.LISTENER.onProgress(base, 50L, 100L)
        rec("s6_two_listeners", "onlyL2=" + takeLog())
        ProgressManager.removeListener(base, l2)
        rec("s6_two_listeners", "afterRemoveL2_has=" + hasListener(base))

        // s7 重复注册同一监听器：先 remove 再 add，只留一份
        reset(base, opt)
        ProgressManager.addListener(base, l1)
        ProgressManager.addListener(base, l1)
        rec("s7_duplicate_add", "onAdd=" + takeLog())
        ProgressManager.LISTENER.onProgress(base, 10L, 100L)
        rec("s7_duplicate_add", "onProgress=" + takeLog())

        // s8 只有 Flow 订阅者（无监听器）：仍发射，payload 保留原始 url（含选项）
        reset(base, opt)
        ProgressManager.progress.subscriptionCount.increment()
        ProgressManager.LISTENER.onProgress(opt, 30L, 120L)
        rec("s8_flow_only", "callbacks=" + takeLog())
        rec("s8_flow_only", "emitted=" + drainAll())
        rec("s8_flow_only", "subscribers=" + ProgressManager.progress.subscriptionCount.value)
        ProgressManager.progress.subscriptionCount.decrement()

        // s9 回调用规范化 key，事件用原始 url（带选项）
        reset(base, opt)
        ProgressManager.addListener(base, l1)
        log.clear()
        ProgressManager.LISTENER.onProgress(opt, 40L, 80L)
        rec("s9_raw_url_event", "callbacks=" + takeLog())
        rec("s9_raw_url_event", "emitted=" + drainAll())

        // s10 removeListener(url)：整条 key 全清
        reset(base, opt)
        ProgressManager.addListener(base, l1)
        log.clear()
        ProgressManager.removeListener(base)
        rec("s10_remove_all", "has=" + hasListener(base))
        ProgressManager.LISTENER.onProgress(base, 10L, 100L)
        rec("s10_remove_all", "callbacks=" + takeLog())
        rec("s10_remove_all", "emitted=" + drainAll())

        // s11 getUrlNoOption 边界：逗号后无花括号不切；有空格仍切
        val noBrace = "https://img.example.com/p,1.jpg"
        val spaced = "https://img.example.com/b.jpg , {\"a\":1}"
        reset(noBrace, spaced)
        ProgressManager.addListener(noBrace, l1)
        ProgressManager.addListener(spaced, l1)
        log.clear()
        rec("s11_url_key_edges", "noBrace_has=" + hasListener(noBrace))
        rec("s11_url_key_edges", "noBrace_stripped_has=" + hasListener("https://img.example.com/p"))
        rec("s11_url_key_edges", "spaced_stripped_has=" + hasListener("https://img.example.com/b.jpg"))
        rec("s11_url_key_edges", "spaced_trailing_has=" + hasListener("https://img.example.com/b.jpg "))
        rec("s11_url_key_edges", "emitted=" + drainAll())

        println(render())
    }
}
