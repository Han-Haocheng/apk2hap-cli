package io.legado.app.data.entities

data class RegexCastRule(
    var id: Long = 0L,
    var name: String = "",
    var pattern: String = "",
    var useRegex: Boolean = true,
    var poolKind: String = POOL_ROLE,
    var poolId: String = "",
    var itemId: String = "",
    var voiceEffect: String = "",
    var groupId: String = "",
    var order: Int = 0,
    var enabled: Boolean = true,
    var updatedAt: Long = 0L,
) {
    companion object {
        const val POOL_ROLE = "role"
        const val POOL_BGM = "bgm"
    }
}

data class RegexCastGroup(
    var id: String = "",
    var name: String = "",
    var parentId: String = "",
    var order: Int = 0,
    var enabled: Boolean = true,
    var updatedAt: Long = 0L,
)

data class VoicePool(var id: String = "", var name: String = "")
data class BgmPool(var id: String = "", var name: String = "")
data class ReadAloudVoice(var id: String = "", var displayName: String = "", var enabled: Boolean = true)
data class PoolMember(var enabled: Boolean = true, var trackId: String = "", var voiceId: String = "")
data class PoolTrack(var id: String = "", var path: String = "", var name: String = "", var enabled: Boolean = true)
data class Book(var name: String = "", var origin: String = "")
