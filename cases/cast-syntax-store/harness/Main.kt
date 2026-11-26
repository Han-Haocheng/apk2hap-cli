package io.legado.app.help.readaloud.cast

import android.content.Context
import android.content.MemorySharedPreferences
import io.legado.app.feature.reader.core.cast.CastSyntaxHolder
import org.koin.core.context.GlobalContext
import org.koin.core.context.Koin

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append('\\').append('"')
                '\\' -> b.append('\\').append('\\')
                '\n' -> b.append('\\').append('n')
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

    private fun prefs(ctx: Context): MemorySharedPreferences =
        ctx.getSharedPreferences("cast_prefs", Context.MODE_PRIVATE) as MemorySharedPreferences

    @JvmStatic
    fun main(args: Array<String>) {
        val ctx = Context()
        GlobalContext.install(Koin().declare(Context::class.java, ctx))

        // s1 首次 current()：prefs 全空 → 默认符号，并推送到 holder
        val first = CastSyntaxStore.current()
        rec(
            "s1_defaults",
            "mark=" + first.markStart + "|" + first.markEnd + "|pool=" + first.poolStart + "|" + first.poolEnd +
                "|holderSame=" + (CastSyntaxHolder.current === first) + "|prefsCount=" + ctx.prefsCount()
        )

        // s2 config() 与 current() 一致
        val config = CastSyntaxStore.config()
        rec("s2_config", "config=" + config.markStart + config.markEnd + config.poolStart + config.poolEnd)

        // s3 缓存语义：绕过 Store 直接改 prefs 不生效；save() 后缓存失效并重读
        prefs(ctx).edit().putString("castMarkStart", "[[").putString("castMarkEnd", "]]").apply()
        val afterDirectWrite = CastSyntaxStore.current()
        val saved = CastSyntaxStore.save(
            CastSyntaxStore.Config(markStart = "[[", markEnd = "]]", poolStart = "{{", poolEnd = "}}")
        )
        val afterSave = CastSyntaxStore.current()
        rec(
            "s3_cache_and_save",
            "afterDirectMark=" + afterDirectWrite.markStart + "|save=" + saved +
                "|afterSave=" + afterSave.markStart + afterSave.markEnd + afterSave.poolStart + afterSave.poolEnd +
                "|holderPushed=" + (CastSyntaxHolder.current.markStart == "[[")
        )

        // s4 校验四类结果
        val d = CastSyntaxStore.Config()
        rec(
            "s4_validate",
            "empty=" + CastSyntaxStore.validate(d.copy(markStart = " ")) +
                "|tooLong=" + CastSyntaxStore.validate(d.copy(markStart = "[[[[[")) +
                "|dupPool=" + CastSyntaxStore.validate(d.copy(poolStart = d.markStart)) +
                "|dupPair=" + CastSyntaxStore.validate(d.copy(poolEnd = d.markStart)) +
                "|ok=" + CastSyntaxStore.validate(d)
        )

        // s5 preview：默认与自定义符号
        rec(
            "s5_preview",
            "default=" + CastSyntaxStore.preview(CastSyntaxStore.Config()) +
                "|custom=" + CastSyntaxStore.preview(
                    CastSyntaxStore.Config(markStart = "【", markEnd = "】", poolStart = "(", poolEnd = ")")
                )
        )

        // s6 标记生成与解析往返（真实正则）
        val syntax = CastSyntaxStore.current()
        val marker = syntax.markerText("张三", "男青年")
        val altMarker = syntax.markerText("李四", "")
        val parsed = syntax.parse(marker ?: "")
        val parsedAlt = io.legado.app.feature.reader.core.cast.CastSyntax().parse("<<王五.男青年>>")
        rec(
            "s6_mark_and_parse",
            "marker=" + marker + "|altMarker=" + altMarker +
                "|parsed=" + (parsed?.first ?: "null") + "/" + (parsed?.second ?: "null") +
                "|parsedAlt=" + (parsedAlt?.first ?: "null") + "/" + (parsedAlt?.second ?: "null") +
                "|invalidName=" + syntax.markerText("张三\"", "池")
        )

        // s7 保存非法配置：返回错误码且不落库
        val beforeKeys = prefs(ctx).getAll().keys.toList().sorted()
        val rejected = CastSyntaxStore.save(CastSyntaxStore.Config(markStart = "[[[[["))
        val afterKeys = prefs(ctx).getAll().keys.toList().sorted()
        rec("s7_save_rejected", "result=" + rejected + "|keysSame=" + (beforeKeys == afterKeys) + "|keys=" + afterKeys.joinToString(","))

        // s8 保存合法配置：落库 + 缓存失效 + holder 更新
        val accepted = CastSyntaxStore.save(
            CastSyntaxStore.Config(markStart = "「", markEnd = "」", poolStart = "〔", poolEnd = "〕")
        )
        val reloaded = CastSyntaxStore.current()
        val parsedNew = reloaded.parse("「赵六〔老年〕」")
        rec(
            "s8_save_accepted",
            "result=" + accepted + "|current=" + reloaded.markStart + reloaded.markEnd + reloaded.poolStart + reloaded.poolEnd +
                "|holder=" + CastSyntaxHolder.current.markStart +
                "|parsedNew=" + (parsedNew?.first ?: "null") + "/" + (parsedNew?.second ?: "null")
        )

        // s9 换一个空 Context 后 current() 仍返回缓存值（证明缓存优先于 prefs）
        val ctx2 = Context()
        GlobalContext.install(Koin().declare(Context::class.java, ctx2))
        val cachedStill = CastSyntaxStore.current()
        rec("s9_new_context_cache", "mark=" + cachedStill.markStart + "|newCtxPrefs=" + (prefs(ctx2).getAll().size))

        println(render())
    }
}
