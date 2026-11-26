package io.legado.app.help

import io.legado.app.data.entities.BaseSource
import io.legado.app.exception.ConcurrentException
import io.legado.app.model.analyzeRule.AnalyzeUrl.ConcurrentRecord
import kotlinx.coroutines.VirtualDelay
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

    private class FakeSource(override var concurrentRate: String?, private val id: String) : BaseSource {
        override fun getKey(): String = id
    }

    private class Probe(val record: ConcurrentRecord?, val delayedMs: Long, val failure: String?)

    private fun cont(): Continuation<Unit> = object : Continuation<Unit> {
        override val context = EmptyCoroutineContext
        override fun resumeWith(result: Result<Unit>) {
            // 完成回调：stub delay 直接抛出，正常路径不会走到这里
        }
    }

    private fun suspendGet(limiter: ConcurrentRateLimiter): Probe {
        var record: ConcurrentRecord? = null
        var delayed = -1L
        var failure: String? = null
        val body: suspend () -> Unit = {
            try {
                record = limiter.getConcurrentRecord()
            } catch (e: VirtualDelay) {
                delayed = e.ms
            } catch (e: ConcurrentException) {
                failure = "concurrent"
            }
        }
        body.startCoroutine(cont())
        return Probe(record, delayed, failure)
    }

    private fun suspendLimit(limiter: ConcurrentRateLimiter): String {
        var value = "<none>"
        val body: suspend () -> Unit = {
            value = limiter.withLimit { "limited" }
        }
        body.startCoroutine(cont())
        return value
    }

    private fun recordOf(key: String): ConcurrentRecord? = ConcurrentRateLimiter.concurrentRecordMap[key]

    @JvmStatic
    fun main(args: Array<String>) {
        val map = ConcurrentRateLimiter.concurrentRecordMap
        map.clear()

        // s1 解析 次数/间隔
        ConcurrentRateLimiter.updateConcurrentRate("a", "3/5000")
        val a = recordOf("a")!!
        rec("s1_parse_slash", "a=" + a.accessLimit + "/" + a.interval + "|freq=" + a.frequency)

        // s2 解析单值 1/N
        ConcurrentRateLimiter.updateConcurrentRate("b", "2500")
        val b = recordOf("b")!!
        rec("s2_parse_single", "b=" + b.accessLimit + "/" + b.interval + "|freq=" + b.frequency)

        // s3 非法值不建记录
        val badRates = listOf("0/5", "5/0", "abc", "7/", "/8")
        badRates.forEachIndexed { i, v -> ConcurrentRateLimiter.updateConcurrentRate("z" + i, v) }
        rec("s3_parse_invalid_absent", "present=" + badRates.indices.count { map["z" + it] != null } + "/5")

        // s4 非法值保留既有记录
        val timeBefore = recordOf("a")!!.time
        ConcurrentRateLimiter.updateConcurrentRate("a", "abc")
        ConcurrentRateLimiter.updateConcurrentRate("a", "0/9")
        val a2 = recordOf("a")!!
        rec("s4_invalid_keeps", "a=" + a2.accessLimit + "/" + a2.interval + "|timeSame=" + (a2.time == timeBefore))

        // s5 首次访问：新建记录 frequency=1
        val l5 = ConcurrentRateLimiter(FakeSource("2/600000", "k5"))
        val r5 = l5.getConcurrentRecordBlocking()!!
        rec("s5_first_fetch", "limit=" + r5.accessLimit + "/" + r5.interval + "|freq=" + r5.frequency)

        // s6 限额内再次访问：frequency 自增、对象同一
        val r6 = l5.getConcurrentRecordBlocking()!!
        rec("s6_fetch_within_limit", "freq=" + r6.frequency + "|same=" + (r6 === r5))

        // s7 超出限额：抛 ConcurrentException 并按 waitTime 延迟
        val l7 = ConcurrentRateLimiter(FakeSource("1/600000", "k7"))
        l7.getConcurrentRecordBlocking()
        val p7 = suspendGet(l7)
        rec("s7_exceed_delays", "delayed=" + (p7.delayedMs > 0) + "|record=" + (p7.record != null))

        // s8 间隔已过：重置开始时间并重新计数
        val l8 = ConcurrentRateLimiter(FakeSource("1/5", "k8"))
        l8.getConcurrentRecordBlocking()
        val t0 = recordOf("k8")!!.time
        Thread.sleep(20)
        val r8 = l8.getConcurrentRecordBlocking()
        rec("s8_reset_after_interval", "returned=" + (r8 != null) + "|freq=" + (r8?.frequency ?: -1) + "|timeAdvanced=" + (recordOf("k8")!!.time > t0))

        // s9 限速关闭：null / 空串 / "0" / source 为空
        val l9a = ConcurrentRateLimiter(FakeSource(null, "k9"))
        val l9b = ConcurrentRateLimiter(FakeSource("", "k9"))
        val l9c = ConcurrentRateLimiter(FakeSource("0", "k9"))
        val l9d = ConcurrentRateLimiter(null)
        rec("s9_rate_disabled", "null=" + (l9a.getConcurrentRecordBlocking() == null) + "|empty=" + (l9b.getConcurrentRecordBlocking() == null) + "|zero=" + (l9c.getConcurrentRecordBlocking() == null) + "|nosource=" + (l9d.getConcurrentRecordBlocking() == null))

        // s10 fetch 内解析失败回退默认值
        val l10 = ConcurrentRateLimiter(FakeSource("abc/900", "k10"))
        val r10 = l10.getConcurrentRecordBlocking()!!
        val l10b = ConcurrentRateLimiter(FakeSource("abc", "k10b"))
        val r10b = l10b.getConcurrentRecordBlocking()!!
        rec("s10_fetch_fallback", "a=" + r10.accessLimit + "/" + r10.interval + "|b=" + r10b.accessLimit + "/" + r10b.interval)

        // s11 更新限速保留 time 与 frequency
        val l11 = ConcurrentRateLimiter(FakeSource("2/600000", "k11"))
        l11.getConcurrentRecordBlocking()
        l11.getConcurrentRecordBlocking()
        val t11 = recordOf("k11")!!.time
        ConcurrentRateLimiter.updateConcurrentRate("k11", "9/9000")
        val r11 = recordOf("k11")!!
        rec("s11_update_preserves", "limit=" + r11.accessLimit + "/" + r11.interval + "|freq=" + r11.frequency + "|timeSame=" + (r11.time == t11))

        // s12 withLimit 阻塞与挂起两种入口
        val l12 = ConcurrentRateLimiter(null)
        val v12a = l12.withLimitBlocking { "blocking" }
        val v12b = suspendLimit(l12)
        rec("s12_with_limit", "a=" + v12a + "|b=" + v12b)

        // s13 companion map 跨实例共享计数
        val l13a = ConcurrentRateLimiter(FakeSource("5/600000", "k13"))
        l13a.getConcurrentRecordBlocking()
        val l13b = ConcurrentRateLimiter(FakeSource("5/600000", "k13"))
        val r13 = l13b.getConcurrentRecordBlocking()
        rec("s13_shared_map", "freq=" + (r13?.frequency ?: -1))

        println(render())
    }
}
