package io.legado.app.help.http

import io.legado.app.utils.EncodingDetect
import okhttp3.Headers
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.charset.Charset
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append('\\').append('"')
                '\\' -> b.append('\\').append('\\')
                '\n' -> b.append('\\').append('n')
                else -> if (c.code < 0x20) b.append("\\u%04x".format(c.code)) else b.append(c)
            }
        }
        return b.toString()
    }

    private fun render(): String {
        val sb = StringBuilder("[")
        var first = true
        for ((name, rows) in scenarios) {
            if (!first) sb.append(',')
            first = false
            sb.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { i, row ->
                if (i > 0) sb.append(',')
                sb.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            sb.append("]}")
        }
        sb.append(']')
        return sb.toString()
    }

    private fun <T> runSuspend(block: suspend () -> T): T {
        var value: T? = null
        var failure: Throwable? = null
        val body: suspend () -> Unit = {
            try {
                value = block()
            } catch (t: Throwable) {
                failure = t
            }
        }
        body.startCoroutine(object : Continuation<Unit> {
            override val context = EmptyCoroutineContext
            override fun resumeWith(result: Result<Unit>) {
                result.exceptionOrNull()?.let { failure = it }
            }
        })
        failure?.let { throw it }
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    private fun bodyOf(text: String, type: String?, charset: java.nio.charset.Charset = Charsets.UTF_8): ResponseBody =
        ResponseBody(text.toByteArray(charset), type?.let { MediaType(it) })

    private fun responseOf(code: Int, text: String, type: String = "text/plain"): Response =
        Response.Builder()
            .code(code)
            .message(if (code in 200..299) "OK" else "ERR")
            .protocol(okhttp3.Protocol.HTTP_1_1)
            .request(Request.Builder().url("http://example.com/api").build())
            .headers(Headers.of("X-Test" to "h1"))
            .body(ResponseBody(text.toByteArray(), MediaType(type)))
            .build()

    private fun buildRequest(block: Request.Builder.() -> Unit): Request = Request.Builder().apply(block).build()

    private fun zipBytes(payload: String): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            zip.putNextEntry(ZipEntry("a.txt"))
            zip.write(payload.toByteArray())
            zip.closeEntry()
        }
        return out.toByteArray()
    }

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 显式编码优先
        EncodingDetect.detectedEncode = "UTF-8"
        val s1 = bodyOf("中文正文", "text/html").text("UTF-8")
        rec("s1_text_explicit", "value=" + s1)

        // s2 用 content-type 的 charset
        val s2 = bodyOf("中文正文", "text/html; charset=GBK", charset = Charset.forName("GBK")).text()
        rec("s2_text_content_type", "value=" + s2)

        // s3 UTF-8 BOM 被剥掉
        val bom = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + "hello".toByteArray()
        val s3 = ResponseBody(bom, null).text()
        rec("s3_text_bom", "value=" + s3)

        // s4 无声明时走 EncodingDetect
        EncodingDetect.detectedEncode = "GBK"
        val s4 = bodyOf("中文检测", null, charset = Charset.forName("GBK")).text()
        rec("s4_text_detected", "value=" + s4)

        // s5 zip body 解压
        val zip = ResponseBody(zipBytes("zip-payload"), MediaType("application/zip"))
        val unzipped = zip.decompressed()
        rec("s5_decompress_zip", "content=" + String(unzipped.bytes()) + "|same=" + (unzipped === zip))

        // s6 非 zip 原样返回
        val plain = bodyOf("plain", "text/plain")
        val notUnzipped = plain.decompressed()
        rec("s6_decompress_plain", "same=" + (notUnzipped === plain))

        // s7 addHeaders
        val headersRequest = buildRequest {
            url("http://a/b")
            addHeaders(mapOf("X-1" to "v1", "X-2" to "v2"))
        }
        rec("s7_add_headers", "headers=" + headersRequest.headers.toString())

        // s8 get + queryMap（普通 / encoded 两种）
        val q1 = buildRequest { get("http://a/b", mapOf("q" to "1", "r" to "2")) }
        val q2 = buildRequest { get("http://a/b", mapOf("q" to "1"), encoded = true) }
        rec("s8_get_query", "plain=" + q1.url.toString() + "|encoded=" + q2.url.toString())

        // s9 get + encodedQuery 字符串
        val q3 = buildRequest { get("http://a/b", "x=1&y=2") }
        rec("s9_get_encoded_query", "url=" + q3.url.toString())

        // s10 postForm（已编码字符串）
        val f1 = buildRequest { postForm("a=1&b=2") }
        rec("s10_post_form_string", "body=" + (f1.body?.describe() ?: "null"))

        // s11 postForm（map）
        val f2 = buildRequest { postForm(mapOf("k" to "v", "k2" to "v2")) }
        rec("s11_post_form_map", "body=" + (f2.body?.describe() ?: "null"))

        // s12 postMultipart：普通值 + 字符串文件
        val mp = buildRequest {
            postMultipart(
                "multipart/form-data",
                mapOf(
                    "name" to "value",
                    "file" to mapOf("fileName" to "f.txt", "file" to "file-content", "contentType" to "text/plain")
                )
            )
        }
        rec("s12_post_multipart", "body=" + (mp.body?.describe() ?: "null"))

        // s13 postJson
        val json = buildRequest { postJson("{\"a\":1}") }
        rec("s13_post_json", "body=" + (json.body?.describe() ?: "null"))

        // s14 重试：首个 500 被关闭，第二个 200 返回
        val client = OkHttpClient()
        val first = responseOf(500, "first")
        val second = responseOf(200, "second")
        client.enqueueResponse(first)
        client.enqueueResponse(second)
        var callsSeen = 0
        val retried = runSuspend {
            client.newCallResponse(retry = 1, onCall = { callsSeen = callsSeen + 1 }) {
                url("http://example.com/retry")
            }
        }
        rec(
            "s14_retry",
            "code=" + retried.code + "|body=" + retried.body.string() + "|firstClosed=" + first.closedCount +
                "|secondClosed=" + second.closedCount + "|callbacks=" + callsSeen + "|calls=" + client.enqueuedCalls.size
        )

        // s15 全部失败：返回最后一个 response（不抛）
        val client2 = OkHttpClient()
        val onlyError = responseOf(503, "err")
        client2.enqueueResponse(onlyError)
        val failed = runSuspend { client2.newCallResponse(retry = 0) { url("http://example.com/fail") } }
        rec("s15_all_failed", "code=" + failed.code + "|successful=" + failed.isSuccessful)

        // s16 await 传播 IOException
        val client3 = OkHttpClient()
        client3.failWith = IOException("boom")
        var message = "none"
        try {
            runSuspend { client3.newCallResponse(retry = 0) { url("http://example.com/io") } }
        } catch (e: IOException) {
            message = e.message ?: "null"
        }
        rec("s16_await_failure", "message=" + message + "|calls=" + client3.enqueuedCalls.size)

        // s17 newCallResponseBody + newCallStrResponse
        val client4 = OkHttpClient()
        client4.enqueueResponse(responseOf(200, "payload-body"))
        val bodyText = runSuspend { client4.newCallResponseBody { url("http://example.com/body") }.string() }
        val client5 = OkHttpClient()
        client5.enqueueResponse(responseOf(201, "str-body"))
        val str = runSuspend { client5.newCallStrResponse { url("http://example.com/str") } }
        rec(
            "s17_response_body_and_str",
            "body=" + bodyText + "|strBody=" + str.body + "|strCode=" + str.code() + "|strUrl=" + str.url + "|successful=" + str.isSuccessful()
        )

        // s18 StrResponse 本地构造 + 字段
        val local = StrResponse("http://local/x", "local-body")
        rec(
            "s18_str_response_local",
            "url=" + local.url() + "|body=" + local.body() + "|code=" + local.code() + "|message=" + local.message() +
                "|headers=" + local.headers().size() + "|successful=" + local.isSuccessful()
        )

        println(render())
    }
}
