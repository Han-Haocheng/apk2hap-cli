package io.legado.app.utils

import android.content.Context

// 最小替身：EncoderUtils/NetworkUtils/splitNotBlank/toastOnUi 的用面子集
object EncoderUtils {
    fun base64Decode(text: String): String = "decoded:" + text
}

object NetworkUtils {
    var baseUrl: String? = null

    fun getBaseUrl(url: String?): String? = baseUrl
}

fun String.splitNotBlank(regex: Regex, limit: Int = 0): Array<String> =
    split(regex, limit).map { it.trim() }.filterNot { it.isBlank() }.toTypedArray()

fun String.splitNotBlank(vararg delimiter: String, limit: Int = 0): Array<String> =
    split(*delimiter, limit = limit).map { it.trim() }.filterNot { it.isBlank() }.toTypedArray()

fun Context.toastOnUi(message: CharSequence?) {
    ToastLog.messages.add(message?.toString() ?: "null")
}

fun Context.toastOnUi(message: Int) {
    ToastLog.messages.add("res:" + message)
}

object ToastLog {
    val messages: MutableList<String> = mutableListOf()
}
