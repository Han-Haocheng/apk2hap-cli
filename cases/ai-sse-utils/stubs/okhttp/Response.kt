package okhttp3

import okio.BufferedSource

class ResponseBody(private val inner: BufferedSource) {
    fun source(): BufferedSource = inner

    fun close() {
        inner.close()
    }
}

class Response(val body: ResponseBody) {
    fun close() {
        body.close()
    }
}
