package okhttp3

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.charset.Charset
import okio.BufferedSource

// 最小替身：只保留 OkHttpUtils/StrResponse 用到的请求/响应模型 + 一个同步 fake client
class MediaType(val text: String) {
    fun charset(): Charset? {
        val index = text.indexOf("charset=", ignoreCase = true)
        if (index < 0) return null
        val raw = text.substring(index + "charset=".length).trim()
        val name = raw.substringBefore(';').trim().trim('"')
        return Charset.forName(name)
    }

    override fun toString(): String = text

    companion object {
        fun String.toMediaType(): MediaType = MediaType(this)
    }
}

class Headers(val pairs: List<Pair<String, String>>) {
    fun names(): Set<String> = pairs.map { it.first }.toSet()

    fun get(name: String): String? = pairs.firstOrNull { it.first == name }?.second

    fun values(name: String): List<String> = pairs.filter { it.first == name }.map { it.second }

    fun size(): Int = pairs.size

    override fun toString(): String = pairs.joinToString(",") { it.first + "=" + it.second }

    companion object {
        fun of(vararg pairsIn: Pair<String, String>): Headers = Headers(pairsIn.toList())
    }
}

enum class Protocol { HTTP_1_0, HTTP_1_1, HTTP_2, QUIC }

open class RequestBody(
    private val textValue: String?,
    private val bytesValue: ByteArray?,
    private val fileValue: File?,
    private val mediaTypeValue: MediaType?,
) {
    constructor(text: String, mediaType: MediaType?) : this(text, null, null, mediaType)
    constructor(bytes: ByteArray, mediaType: MediaType?) : this(null, bytes, null, mediaType)
    constructor(file: File, mediaType: MediaType?) : this(null, null, file, mediaType)

    fun contentType(): MediaType? = mediaTypeValue

    fun contentText(): String = when {
        textValue != null -> textValue
        bytesValue != null -> String(bytesValue)
        fileValue != null -> fileValue.toString()
        else -> ""
    }

    fun contentLength(): Long = contentText().toByteArray().size.toLong()

    fun describe(): String = (mediaTypeValue?.toString() ?: "null") + ":" + contentText()

    companion object {
        fun String.toRequestBody(mediaType: MediaType? = null): RequestBody = RequestBody(this, mediaType)

        fun ByteArray.toRequestBody(mediaType: MediaType? = null): RequestBody = RequestBody(this, mediaType)

        fun File.asRequestBody(mediaType: MediaType? = null): RequestBody = RequestBody(this, mediaType)
    }
}

class FormBody private constructor(val encoded: Boolean, val pairs: List<Pair<String, String>>) : RequestBody(
    pairs.joinToString("&") { it.first + "=" + it.second },
    null,
    null,
    MediaType("application/x-www-form-urlencoded; charset=UTF-8")
) {
    class Builder {
        private val pairs: MutableList<Pair<String, String>> = mutableListOf()
        private var encoded = false

        fun add(name: String, value: String): Builder {
            pairs.add(name to value)
            return this
        }

        fun addEncoded(name: String, value: String): Builder {
            encoded = true
            pairs.add(name to value)
            return this
        }

        fun build(): FormBody = FormBody(encoded, pairs.toList())
    }
}

class MultipartBody private constructor(
    val type: MediaType,
    val parts: List<Triple<String, String, RequestBody?>>,
) : RequestBody(render(type, parts), null, null, type) {
    class Builder {
        private var type: MediaType = MediaType("multipart/form-data; charset=utf-8")
        private val parts: MutableList<Triple<String, String, RequestBody?>> = mutableListOf()

        fun setType(type: MediaType): Builder {
            this.type = type
            return this
        }

        fun addFormDataPart(name: String, value: String): Builder {
            parts.add(Triple(name, value, null))
            return this
        }

        fun addFormDataPart(name: String, fileName: String, body: RequestBody): Builder {
            parts.add(Triple(name, fileName, body))
            return this
        }

        fun build(): MultipartBody = MultipartBody(type, parts.toList())
    }

    companion object {
        private fun render(type: MediaType, parts: List<Triple<String, String, RequestBody?>>): String =
            "type=" + type.toString() + ";" + parts.joinToString(";") {
                it.first + "/" + it.second + "/" + (it.third?.describe() ?: "text")
            }
    }
}

class HttpUrl private constructor(private val value: String, val queryPairs: List<Pair<String, String>>) {
    fun newBuilder(): Builder = Builder(this)

    fun queryParameter(name: String): String? = queryPairs.firstOrNull { it.first == name }?.second

    override fun toString(): String {
        if (queryPairs.isEmpty()) return value
        return value + "?" + queryPairs.joinToString("&") { it.first + "=" + it.second }
    }

    class Builder(private val base: HttpUrl) {
        private val pairs: MutableList<Pair<String, String>> = mutableListOf()
        private var explicitQuery: String? = null

        fun addQueryParameter(name: String, value: String?): Builder {
            pairs.add(name to (value ?: ""))
            return this
        }

        fun addEncodedQueryParameter(name: String, value: String?): Builder {
            pairs.add(name to ("enc:" + (value ?: "")))
            return this
        }

        fun encodedQuery(query: String?): Builder {
            explicitQuery = query
            return this
        }

        fun build(): HttpUrl {
            if (explicitQuery != null) {
                return HttpUrl(base.toString() + "?" + explicitQuery, emptyList())
            }
            return HttpUrl(base.toString(), pairs.toList())
        }
    }

    companion object {
        fun String.toHttpUrl(): HttpUrl = HttpUrl(this, emptyList())
    }
}

class Request private constructor(val url: HttpUrl, val headers: Headers, val body: RequestBody?) {
    fun newBuilder(): Builder = Builder(url, headers, body)

    override fun toString(): String = "Request(" + url.toString() + "|headers=" + headers.toString() + "|body=" + (body?.describe() ?: "null") + ")"

    class Builder(private var url: HttpUrl? = null) {
        private val headerPairs: MutableList<Pair<String, String>> = mutableListOf()
        private var body: RequestBody? = null
        private var baseHeaders: Headers = Headers(emptyList())

        constructor(url: HttpUrl, headers: Headers, body: RequestBody?) : this(url) {
            this.baseHeaders = headers
            this.body = body
        }

        fun url(urlIn: HttpUrl): Builder {
            url = urlIn
            return this
        }

        fun url(urlIn: String): Builder {
            url = HttpUrl.Companion.run { urlIn.toHttpUrl() }
            return this
        }

        fun addHeader(name: String, value: String): Builder {
            headerPairs.add(name to value)
            return this
        }

        fun headers(headersIn: Headers): Builder {
            baseHeaders = headersIn
            return this
        }

        fun post(bodyIn: RequestBody): Builder {
            body = bodyIn
            return this
        }

        fun build(): Request {
            val current = url ?: HttpUrl.Companion.run { "http://localhost/".toHttpUrl() }
            return Request(current, Headers(baseHeaders.pairs + headerPairs), body)
        }
    }
}

open class ResponseBody {
    private var bytesValue: ByteArray = ByteArray(0)
    private var typeValue: MediaType? = null

    constructor(bytes: ByteArray, contentType: MediaType?) {
        bytesValue = bytes
        typeValue = contentType
    }

    constructor(source: BufferedSource, contentType: MediaType?) {
        bytesValue = source.readByteArray()
        typeValue = contentType
    }

    fun bytes(): ByteArray = bytesValue

    fun byteStream(): InputStream = ByteArrayInputStream(bytesValue)

    fun contentType(): MediaType? = typeValue

    fun string(): String = String(bytesValue, Charsets.UTF_8)

    fun close() {
    }
}

class Response private constructor(
    val request: Request,
    val protocol: Protocol,
    val code: Int,
    val message: String,
    val headers: Headers,
    val body: ResponseBody,
    val networkResponse: Response?,
) {
    var closedCount = 0
        private set

    val isSuccessful: Boolean get() = code in 200..299

    fun close() {
        closedCount = closedCount + 1
        body.close()
    }

    override fun toString(): String = "Response(" + code + "|" + request.url.toString() + ")"

    class Builder {
        private var request: Request? = null
        private var protocol: Protocol = Protocol.HTTP_1_1
        private var code = 200
        private var message = ""
        private var headers: Headers = Headers(emptyList())
        private var body: ResponseBody = ResponseBody(ByteArray(0), null)
        private var networkResponse: Response? = null

        fun code(codeIn: Int): Builder {
            code = codeIn
            return this
        }

        fun message(messageIn: String): Builder {
            message = messageIn
            return this
        }

        fun protocol(protocolIn: Protocol): Builder {
            protocol = protocolIn
            return this
        }

        fun request(requestIn: Request): Builder {
            request = requestIn
            return this
        }

        fun headers(headersIn: Headers): Builder {
            headers = headersIn
            return this
        }

        fun body(bodyIn: ResponseBody): Builder {
            body = bodyIn
            return this
        }

        fun networkResponse(responseIn: Response?): Builder {
            networkResponse = responseIn
            return this
        }

        fun build(): Response {
            val current = request ?: Request.Builder().build()
            return Response(current, protocol, code, message, headers, body, networkResponse)
        }
    }
}

interface Callback {
    fun onFailure(call: Call, e: IOException)
    fun onResponse(call: Call, response: Response)
}

interface Call {
    fun enqueue(responseCallback: Callback)
    fun cancel()
}

// 同步 fake client：按队列立刻回调 onResponse / onFailure，供 await() 直接拿到结果
class OkHttpClient {
    val queuedResponses: MutableList<Response> = mutableListOf()
    val enqueuedCalls: MutableList<StubCall> = mutableListOf()
    var failWith: IOException? = null

    fun enqueueResponse(response: Response) {
        queuedResponses.add(response)
    }

    fun newCall(request: Request): Call {
        val call = StubCall(this, request)
        enqueuedCalls.add(call)
        return call
    }

    class StubCall(private val client: OkHttpClient, val request: Request) : Call {
        var cancelled = false
            private set

        override fun enqueue(responseCallback: Callback) {
            val failure = client.failWith
            if (failure != null) {
                client.failWith = null
                responseCallback.onFailure(this, failure)
                return
            }
            if (client.queuedResponses.isEmpty()) {
                responseCallback.onFailure(this, IOException("stub: no queued response"))
                return
            }
            responseCallback.onResponse(this, client.queuedResponses.removeAt(0))
        }

        override fun cancel() {
            cancelled = true
        }
    }
}
