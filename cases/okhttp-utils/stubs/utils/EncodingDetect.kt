package io.legado.app.utils

// 最小替身：真实 EncodingDetect 98 行（jsoup + icu4j + TextUtils）；本切片只需要「探测出来的编码名」
object EncodingDetect {
    var detectedEncode: String = "UTF-8"

    fun getHtmlEncode(bytes: ByteArray): String = detectedEncode
}
