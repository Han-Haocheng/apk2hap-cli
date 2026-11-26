package okio

import java.io.InputStream

// 最小替身：只保留 OkHttpUtils 用到的 source()/buffer()/readByteArray() 三件套
class Buffer {
    var bytes: ByteArray = ByteArray(0)
}

interface Source {
    fun readAll(): ByteArray
    fun close()
}

interface BufferedSource : Source {
    fun readByteArray(): ByteArray
}

private class InputStreamSource(private val input: InputStream) : Source {
    override fun readAll(): ByteArray = input.readBytes()

    override fun close() {
        input.close()
    }
}

private class BufferedSourceImpl(private val inner: Source) : BufferedSource {
    override fun readAll(): ByteArray = inner.readAll()

    override fun readByteArray(): ByteArray = inner.readAll()

    override fun close() {
        inner.close()
    }
}

fun InputStream.source(): Source = InputStreamSource(this)

fun Source.buffer(): BufferedSource = BufferedSourceImpl(this)
