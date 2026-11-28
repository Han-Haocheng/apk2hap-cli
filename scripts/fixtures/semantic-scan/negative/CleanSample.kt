package demo

fun join(parts: List<String>): String = parts.joinToString(",")

fun trimmedTail(raw: String): String = raw.trimEnd()

fun length(s: String): Int = s.length

fun cut(s: String): String = s.substring(0, 2)

fun index(s: String): Int = s.indexOf('a')

fun concat(a: String, b: String): String = a + b

fun size(values: List<String>): Int = values.size

fun positives(numbers: List<Int>): List<Int> = numbers.filter { it > 0 }

fun pick(m: Map<String, Int>, k: String): Int = m.getValue(k)

fun bucket(): MutableMap<String, Int> = HashMap()
