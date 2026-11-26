// 最小通用 Kotlin golden 骨架（模板，不是示例业务代码）。
// 用法：gen-golden 缺 --main 时会把本文件复制到 <out>/Main.kt，补完 TODO 后重跑。
//   kotlinc Main.kt -d classes && kotlin -cp classes Main <scenarios.txt>
// 契约：stdout 只输出一个 JSON 数组 [{scenario, pages:[{text}]}]；禁止时间戳/随机数/绝对路径。

import java.io.File

object Main {
    @JvmStatic
    fun main(args: Array<String>) {
        val scenarioFile = args.firstOrNull() ?: "scenarios.txt"
        // TODO: 按被测模块替换场景来源；这里只是「每行一个场景 ID」的最小占位。
        val scenarios = File(scenarioFile).readLines().map { it.trim() }.filter { it.isNotEmpty() }
        val out = ArrayList<String>()
        for (scenario in scenarios) {
            // TODO: 调用被测纯函数，返回这一场景的每页文本（顺序固定）。
            val pages = runScenario(scenario)
            out.add("{\"scenario\":" + quote(scenario) + ",\"pages\":[" +
                pages.joinToString(",") { "{\"text\":" + quote(it) + "}" } + "]}")
        }
        println("[" + out.joinToString(",") + "]")
    }

    /** TODO: 接被测模块；当前返回占位页，替换后才是真值。 */
    private fun runScenario(scenario: String): List<String> = listOf("TODO:" + scenario)

    private fun quote(value: String): String {
        val sb = StringBuilder("\"")
        for (c in value) {
            when (c) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> if (c.code < 0x20) sb.append("\\u%04x".format(c.code)) else sb.append(c)
            }
        }
        return sb.append('"').toString()
    }
}
