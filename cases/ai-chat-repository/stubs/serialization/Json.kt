package kotlinx.serialization.json

import io.legado.app.domain.model.AiMessagePart
import io.legado.app.domain.model.AiToolApprovalState

// 最小替身：只实现 AiMessageParts 用到的 encode 路径（decode 直接抛，由上游 runCatching 兜住）
class Json internal constructor() {
    var ignoreUnknownKeys: Boolean = false
    var explicitNulls: Boolean = true
    var encodeDefaults: Boolean = false
    var classDiscriminator: String = "type"

    fun <T> encodeToString(value: T): String {
        if (value is List<*>) {
            return value.joinToString(separator = ",", prefix = "[", postfix = "]") { encodeElement(it) }
        }
        return encodeElement(value)
    }

    inline fun <reified T> decodeFromString(text: String): T {
        throw UnsupportedOperationException("stub json: decode unsupported")
    }

    private fun encodeElement(element: Any?): String {
        return when (element) {
            is AiMessagePart.Text -> part("text", "\"text\":" + quote(element.text))
            is AiMessagePart.Reasoning -> part("reasoning", "\"text\":" + quote(element.text))
            is AiMessagePart.Tool -> part(
                "tool",
                "\"toolCallId\":" + quote(element.toolCallId) +
                    ",\"toolName\":" + quote(element.toolName) +
                    ",\"input\":" + quote(element.input) +
                    ",\"output\":" + quote(element.output) +
                    ",\"approvalState\":" + quote(approval(element.approvalState)) +
                    ",\"rawType\":" + quote(element.rawType) +
                    ",\"metadata\":" + (element.metadata?.let { quote(it) } ?: "null")
            )
            is AiMessagePart.BookResult -> part(
                "book_result",
                "\"bookUrl\":" + quote(element.bookUrl) +
                    ",\"name\":" + quote(element.name) +
                    ",\"author\":" + quote(element.author) +
                    ",\"origin\":" + (element.origin?.let { quote(it) } ?: "null")
            )
            is AiMessagePart.ToolCall -> part(
                "tool_call",
                "\"id\":" + quote(element.id) +
                    ",\"name\":" + quote(element.name) +
                    ",\"arguments\":" + quote(element.arguments)
            )
            is AiMessagePart.ToolResult -> part(
                "tool_result",
                "\"callId\":" + quote(element.callId) +
                    ",\"name\":" + quote(element.name) +
                    ",\"content\":" + quote(element.content)
            )
            else -> "null"
        }
    }

    private fun part(type: String, body: String): String = "{\"type\":" + quote(type) + "," + body + "}"

    private fun approval(state: AiToolApprovalState): String = when (state) {
        AiToolApprovalState.AUTO -> "auto"
        AiToolApprovalState.PENDING -> "pending"
        AiToolApprovalState.APPROVED -> "approved"
        AiToolApprovalState.DENIED -> "denied"
        AiToolApprovalState.ANSWERED -> "answered"
    }

    private fun quote(value: String): String {
        val b = StringBuilder()
        b.append('"')
        for (c in value) {
            when (c) {
                '"' -> b.append('\\').append('"')
                '\\' -> b.append('\\').append('\\')
                '\n' -> b.append('\\').append('n')
                '\r' -> b.append('\\').append('r')
                '\t' -> b.append('\\').append('t')
                else -> b.append(c)
            }
        }
        b.append('"')
        return b.toString()
    }
}

fun Json(builder: Json.() -> Unit): Json {
    val json = Json()
    json.builder()
    return json
}
