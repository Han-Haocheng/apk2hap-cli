package io.legado.app.constant

object AppLog {
    val lines = mutableListOf<String>()
    fun put(msg: String) { lines += msg }
    fun e(tag: String, msg: String) { lines += msg }
    fun e(tag: String, msg: String, tr: Throwable) { lines += msg }
    fun i(tag: String, msg: String) { lines += msg }
}
