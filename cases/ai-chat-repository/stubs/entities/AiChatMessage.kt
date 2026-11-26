package io.legado.app.data.entities

// 最小替身：复刻真实 data class 的字段与默认值（去掉 Room 注解）
data class AiChatMessage(
    val id: String,
    val conversationId: String,
    val role: String,
    val partsJson: String,
    val createdAt: Long = System.currentTimeMillis(),
    val branchIndex: Int = 0,
    val isSelected: Boolean = true,
    val parentMessageId: String? = null,
    val thinkingDuration: Int = 0
)
