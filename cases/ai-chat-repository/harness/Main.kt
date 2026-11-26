package io.legado.app.data.repository

import io.legado.app.data.dao.AiChatDaoStub
import io.legado.app.data.dao.BranchCount
import io.legado.app.data.entities.AiChatConversation
import io.legado.app.data.entities.AiChatMessage
import io.legado.app.domain.model.AiMessagePart
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    // Uuid.random() 是真实随机源：32 位小写十六进制统一抹掉，保证 golden 可复现
    private val id32Regex = Regex("[0-9a-f]{32}")

    private fun norm(s: String): String = id32Regex.replace(s, "<id32>")

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(norm(s))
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

    private val dao = AiChatDaoStub
    private val repo = AiChatRepository(dao)

    private fun callsText(): String = dao.calls.joinToString(",")

    private fun text(): AiMessagePart = AiMessagePart.Text("你好")
    private fun reasoning(): AiMessagePart = AiMessagePart.Reasoning("先想想")

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 observe 三个入口原样下传 dao 的 Flow
        dao.reset()
        val conversationsFlow = repo.observeConversations()
        val messagesFlow = repo.observeMessages("c1")
        val selectedFlow = repo.observeSelectedMessages("c1")
        rec(
            "s1_observe_forward",
            "convSame=" + (conversationsFlow === dao.conversationsFlow) +
                "|msgSame=" + (messagesFlow === dao.messagesFlow) +
                "|selSame=" + (selectedFlow === dao.messagesFlow) +
                "|calls=" + callsText()
        )

        // s2 getConversation 透传
        dao.reset()
        dao.conversationById = AiChatConversation(id = "c1", title = "标题A")
        val conversation = runSuspend { repo.getConversation("c1") }
        rec("s2_get_conversation", "title=" + conversation?.title + "|calls=" + callsText())

        // s3 createConversation：id 前缀 + 时间一致 + 落库
        dao.reset()
        val created = runSuspend { repo.createConversation("新会话") }
        rec(
            "s3_create_conversation",
            "id=" + created.id + "|title=" + created.title + "|timeSame=" + (created.createdAt == created.updatedAt) +
                "|calls=" + callsText()
        )

        // s4 saveMessage：字段 + partsJson 编码 + 两条 dao 调用顺序
        dao.reset()
        val saved = runSuspend { repo.saveMessage("c1", "user", listOf(text(), reasoning()), null, 120) }
        rec(
            "s4_save_message",
            "id=" + saved.id + "|role=" + saved.role + "|branch=" + saved.branchIndex + "|sel=" + saved.isSelected +
                "|parent=" + saved.parentMessageId + "|think=" + saved.thinkingDuration +
                "|parts=" + saved.partsJson + "|calls=" + callsText()
        )

        // s5 saveRegeneratedMessage：先取消同级分支，再插 branchIndex=count 的新分支
        dao.reset()
        dao.branchCountValue = 2
        dao.branches = listOf(
            AiChatMessage(id = "b0", conversationId = "c1", role = "assistant", partsJson = "[]", parentMessageId = "p1", branchIndex = 0),
            AiChatMessage(id = "b1", conversationId = "c1", role = "assistant", partsJson = "[]", parentMessageId = "p1", branchIndex = 1)
        )
        val regenerated = runSuspend { repo.saveRegeneratedMessage("c1", "assistant", listOf(text()), "p1", 55) }
        val deselected = dao.messages.filter { it.parentMessageId == "p1" && !it.isSelected }.map { it.id }.sorted()
        rec(
            "s5_save_regenerated",
            "branch=" + regenerated.branchIndex + "|sel=" + regenerated.isSelected + "|parent=" + regenerated.parentMessageId +
                "|deselected=" + deselected + "|calls=" + callsText()
        )

        // s6 selectBranch：先取消同级再选中
        dao.reset()
        dao.messageById = AiChatMessage(id = "m2", conversationId = "c1", role = "assistant", partsJson = "[]", parentMessageId = "p1", branchIndex = 1, isSelected = false)
        dao.branches = listOf(
            AiChatMessage(id = "m1", conversationId = "c1", role = "assistant", partsJson = "[]", parentMessageId = "p1", branchIndex = 0, isSelected = true),
            AiChatMessage(id = "m2", conversationId = "c1", role = "assistant", partsJson = "[]", parentMessageId = "p1", branchIndex = 1, isSelected = false)
        )
        runSuspend { repo.selectBranch("m2") }
        rec("s6_select_branch", "calls=" + callsText() + "|selected=" + dao.messages.filter { it.isSelected }.map { it.id }.sorted())

        // s7 selectBranch：消息不存在时提前返回
        dao.reset()
        dao.messageById = null
        runSuspend { repo.selectBranch("m9") }
        rec("s7_select_branch_missing", "calls=" + callsText())

        // s8 getBranches 透传
        dao.reset()
        dao.branches = listOf(
            AiChatMessage(id = "b0", conversationId = "c1", role = "assistant", partsJson = "[]", parentMessageId = "p1", branchIndex = 0),
            AiChatMessage(id = "b1", conversationId = "c1", role = "assistant", partsJson = "[]", parentMessageId = "p1", branchIndex = 1)
        )
        val branches = runSuspend { repo.getBranches("p1") }
        rec("s8_get_branches", "size=" + branches.size + "|ids=" + branches.map { it.id } + "|calls=" + callsText())

        // s9 getBranchCounts：List<BranchCount> → Map
        dao.reset()
        dao.branchCounts = listOf(BranchCount("p1", 2), BranchCount("p2", 3))
        val counts = runSuspend { repo.getBranchCounts("c1") }
        rec("s9_branch_counts", "map=" + counts.entries.sortedBy { it.key }.joinToString(",") { it.key + "=" + it.value } + "|calls=" + callsText())

        // s10 标题更新
        dao.reset()
        runSuspend { repo.updateConversationTitle("c1", "新标题") }
        rec("s10_update_title", "calls=" + callsText())

        // s11 推理等级更新（命名参数路径）
        dao.reset()
        runSuspend { repo.updateReasoningLevel("c1", "high") }
        rec("s11_update_reasoning", "calls=" + callsText())

        // s12 删除会话：先删消息再删会话
        dao.reset()
        runSuspend { repo.deleteConversation("c1") }
        rec("s12_delete_conversation", "calls=" + callsText())

        // s13 空 parts 编码
        dao.reset()
        val empty = runSuspend { repo.saveMessage("c1", "assistant", emptyList(), "p0", 0) }
        rec("s13_empty_parts", "parts=" + empty.partsJson + "|branch=" + empty.branchIndex + "|calls=" + callsText())

        println(render())
    }
}
