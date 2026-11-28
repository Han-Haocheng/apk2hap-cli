package demo

fun ordered(values: MutableList<String>): List<String> = values.sorted()

fun byLength(values: List<String>): List<String> = values.sortedBy({ it.length })

fun custom(values: List<String>): List<String> = values.sortedWith(Comparator { a, b -> a.compareTo(b) })

fun uniq(values: List<String>): List<String> = values.distinct()

fun grouped(values: List<String>): Map<Int, List<String>> = values.groupBy({ it.length })

class Key(val id: Int) {
    override fun equals(other: Any?): Boolean = other is Key && id == other.id

    override fun hashCode(): Int = id
}

fun firstSeen(values: List<String>): String {
    val seen = hashSetOf<String>()
    for (v in values) {
        seen.add(v)
    }
    return seen.first()
}
