package okio

interface BufferedSource {
    fun exhausted(): Boolean
    fun readUtf8Line(): String?
    fun close()
}
