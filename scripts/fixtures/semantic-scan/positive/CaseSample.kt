package demo

import java.util.Locale

fun sameName(a: String, b: String): Boolean = a.equalsIgnoreCase(b)

fun lower(s: String): String = s.lowercase()

fun upper(s: String): String = s.uppercase()

fun javaLower(s: String): String = s.toLowerCase(Locale.ROOT)

fun javaDefault(s: String): String = s.toLowerCase()

fun title(s: String): String = s.replaceFirstChar { it.capitalize() }

fun isTurkish(): Boolean = Locale.getDefault().language == "tr"

fun kotlinLower(s: String): String = s.lowercase(Locale.ROOT)

fun kotlinUpper(s: String): String = s.uppercase(Locale.US)
