package demo

fun normalize(raw: String): String {
    if (raw.isBlank()) return ""
    val trimmed = raw.trim()
    val parts = trimmed.split(" ")
    return trimmed.replace(" ", "") + parts.size
}

fun hasSpace(c: Char): Boolean = c.isWhitespace()

fun label(s: String): String {
    if (s.isEmpty()) return "empty"
    return if (s.isBlank()) "blank" else s
}
