package io.legado.app.data.dao

import io.legado.app.data.entities.AiChatConversation
import io.legado.app.data.entities.AiChatMessage
import kotlinx.coroutines.flow.Flow

data class BranchCount(
    val parentMessageId: String,
    val cnt: Int
)

// 最小替身：真实 AiChatDao 是 Room @Dao 接口；签名与上游逐字对齐（含命名参数）
interface AiChatDao {
    fun observeConversations(): Flow<List<AiChatConversation>>
    fun observeMessages(conversationId: String): Flow<List<AiChatMessage>>
    fun observeSelectedMessages(conversationId: String): Flow<List<AiChatMessage>>
    suspend fun getConversation(id: String): AiChatConversation?
    suspend fun getMessage(id: String): AiChatMessage?
    suspend fun insertConversation(conversation: AiChatConversation)
    suspend fun insertMessage(message: AiChatMessage)
    suspend fun touchConversation(conversationId: String, updatedAt: Long)
    suspend fun countBranches(parentMessageId: String): Int
    suspend fun getBranches(parentMessageId: String): List<AiChatMessage>
    suspend fun getBranchCounts(conversationId: String): List<BranchCount>
    suspend fun selectBranch(messageId: String)
    suspend fun updateConversationTitle(conversationId: String, title: String, updatedAt: Long)
    suspend fun updateConversationReasoningLevel(conversationId: String, reasoningLevel: String, updatedAt: Long)
    suspend fun deleteMessagesByConversation(conversationId: String)
    suspend fun deleteConversation(conversationId: String)
}

// 可观测替身：记录调用序 + 返回可配置数据
object AiChatDaoStub : AiChatDao {
    val calls: MutableList<String> = mutableListOf()
    val conversations: MutableList<AiChatConversation> = mutableListOf()
    val messages: MutableList<AiChatMessage> = mutableListOf()
    var conversationById: AiChatConversation? = null
    var messageById: AiChatMessage? = null
    var branches: List<AiChatMessage> = emptyList()
    var branchCounts: List<BranchCount> = emptyList()
    var branchCountValue: Int = 0
    var conversationsFlow: Flow<List<AiChatConversation>> = EmptyFlow()
    var messagesFlow: Flow<List<AiChatMessage>> = EmptyFlow()

    fun reset() {
        calls.clear()
        conversations.clear()
        messages.clear()
        conversationById = null
        messageById = null
        branches = emptyList()
        branchCounts = emptyList()
        branchCountValue = 0
        conversationsFlow = EmptyFlow()
        messagesFlow = EmptyFlow()
    }

    override fun observeConversations(): Flow<List<AiChatConversation>> {
        calls.add("observeConversations")
        return conversationsFlow
    }

    override fun observeMessages(conversationId: String): Flow<List<AiChatMessage>> {
        calls.add("observeMessages:" + conversationId)
        return messagesFlow
    }

    override fun observeSelectedMessages(conversationId: String): Flow<List<AiChatMessage>> {
        calls.add("observeSelectedMessages:" + conversationId)
        return messagesFlow
    }

    override suspend fun getConversation(id: String): AiChatConversation? {
        calls.add("getConversation:" + id)
        return conversationById
    }

    override suspend fun getMessage(id: String): AiChatMessage? {
        calls.add("getMessage:" + id)
        return messageById
    }

    override suspend fun insertConversation(conversation: AiChatConversation) {
        calls.add("insertConversation:" + conversation.id + ":" + conversation.title)
        conversations.add(conversation)
    }

    override suspend fun insertMessage(message: AiChatMessage) {
        calls.add("insertMessage:" + message.id + ":" + message.isSelected + ":" + message.branchIndex)
        messages.removeAll { it.id == message.id }
        messages.add(message)
    }

    override suspend fun touchConversation(conversationId: String, updatedAt: Long) {
        calls.add("touchConversation:" + conversationId)
    }

    override suspend fun countBranches(parentMessageId: String): Int {
        calls.add("countBranches:" + parentMessageId)
        return branchCountValue
    }

    override suspend fun getBranches(parentMessageId: String): List<AiChatMessage> {
        calls.add("getBranches:" + parentMessageId)
        return branches
    }

    override suspend fun getBranchCounts(conversationId: String): List<BranchCount> {
        calls.add("getBranchCounts:" + conversationId)
        return branchCounts
    }

    override suspend fun selectBranch(messageId: String) {
        calls.add("selectBranch:" + messageId)
    }

    override suspend fun updateConversationTitle(conversationId: String, title: String, updatedAt: Long) {
        calls.add("updateTitle:" + conversationId + ":" + title + ":" + (updatedAt > 0))
    }

    override suspend fun updateConversationReasoningLevel(conversationId: String, reasoningLevel: String, updatedAt: Long) {
        calls.add("updateReasoning:" + conversationId + ":" + reasoningLevel + ":" + (updatedAt > 0))
    }

    override suspend fun deleteMessagesByConversation(conversationId: String) {
        calls.add("deleteMessages:" + conversationId)
    }

    override suspend fun deleteConversation(conversationId: String) {
        calls.add("deleteConversation:" + conversationId)
    }

    private class EmptyFlow<T> : Flow<T>
}
