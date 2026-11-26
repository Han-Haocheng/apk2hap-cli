package io.legado.app.constant

/** 边界替身：闭包只调 AppLog.put(message, throwable, toast)。 */
object AppLog {
    val entries: MutableList<String> = ArrayList()

    fun put(message: String?, throwable: Throwable? = null, toast: Boolean = false) {
        entries.add((message ?: "null") + "|toast=" + toast)
    }
}
