package cn.hutool.core.codec

// 最小替身：CryptoUtils.base64ToByteArray 需要 Hutool 的宽容解码；这里用 MIME 解码器近似（忽略非 base64 字符、容忍缺失填充）
object Base64 {
    @JvmStatic
    fun decode(source: CharSequence): ByteArray =
        java.util.Base64.getMimeDecoder().decode(source.toString())

    @JvmStatic
    fun encode(source: ByteArray): String =
        java.util.Base64.getEncoder().encodeToString(source)
}
