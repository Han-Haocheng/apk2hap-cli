package cn.hutool.core.codec

/** 边界替身：CryptoUtils.base64ToByteArray 调 cn.hutool.core.codec.Base64.decode（宽松解码）。 */
object Base64 {
    fun decode(text: String): ByteArray = java.util.Base64.getDecoder().decode(text)
}
