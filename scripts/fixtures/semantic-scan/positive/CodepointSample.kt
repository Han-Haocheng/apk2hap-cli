package demo

private val ws = Regex("\\s+")
private val digits = "\\s".toRegex()

fun count(s: String): Int = s.count { it.isLetter() || it.isDigit() }

fun head(s: String): String {
    val points = s.codePointCount(0, s.length)
    return s.substring(0, points)
}
