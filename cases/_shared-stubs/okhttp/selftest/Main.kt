import okhttp3.FakeNetwork
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody

/**
 * okhttp 共享 stub 自测（5 个断言 / 5 个场景）。
 * 只输出结构事实（方法/URL/头/状态码/体/异常种类），不发真实网络。
 */
object Main {
    private val rows = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, text: String) {
        rows.getOrPut(scenario) { mutableListOf() }.add(text)
    }

    private fun esc(value: String): String {
        val builder = StringBuilder()
        for (c in value) {
            when (c) {
                '"' -> builder.append("\\\"")
                '\\' -> builder.append("\\\\")
                '\n' -> builder.append("\\n")
                else -> if (c.code < 0x20) builder.append("\\u%04x".format(c.code)) else builder.append(c)
            }
        }
        return builder.toString()
    }

    private fun render(): String {
        val builder = StringBuilder("[")
        var first = true
        for ((name, list) in rows) {
            if (!first) builder.append(',')
            first = false
            builder.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            list.forEachIndexed { index, text ->
                if (index > 0) builder.append(',')
                builder.append("{\"text\":\"").append(esc(text)).append("\"}")
            }
            builder.append("]}")
        }
        builder.append(']')
        return builder.toString()
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val request = Request.Builder()
            .url("https://example.test/x")
            .header("Accept", "text/plain")
            .get()
            .build()
        rec("k1_request", "method=" + request.method() + "|url=" + request.url() + "|accept=" + request.header("Accept"))

        val response = Response.Builder()
            .protocol(Protocol.HTTP_1_1)
            .code(200)
            .message("OK")
            .header("Content-Type", "text/plain")
            .body(ResponseBody.create(MediaType.parse("text/plain"), "ok-body"))
            .build()
        rec(
            "k2_response",
            "code=" + response.code() + "|message=" + response.message() + "|body=" + response.body()!!.string() +
                "|type=" + response.body()!!.contentType() + "|successful=" + response.isSuccessful()
        )

        FakeNetwork.reset()
        FakeNetwork.script(
            Response.Builder()
                .protocol(Protocol.HTTP_2)
                .code(201)
                .message("Created")
                .body(ResponseBody.create(MediaType.parse("application/json"), "{}"))
                .build()
        )
        val executed = OkHttpClient().newCall(request).execute()
        rec("k3_execute", "code=" + executed.code() + "|body=" + executed.body()!!.string() + "|url=" + executed.request().url() + "|protocol=" + executed.protocol())

        val canceled = OkHttpClient().newCall(request)
        canceled.cancel()
        rec(
            "k4_cancel",
            "error=" + try { "ok:" + canceled.execute().code() } catch (error: Exception) { "threw:" + error.javaClass.simpleName } +
                "|isCanceled=" + canceled.isCanceled()
        )

        FakeNetwork.reset()
        rec(
            "k5_no_script",
            "empty=" + try { "ok:" + OkHttpClient().newCall(request).execute().code() } catch (error: Exception) { "threw:" + error.javaClass.simpleName }
        )

        println(render())
    }
}
