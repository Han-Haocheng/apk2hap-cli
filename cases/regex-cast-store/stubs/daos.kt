package io.legado.app.data.dao

import io.legado.app.data.entities.*

interface RegexCastRuleDao {
    suspend fun all(): List<RegexCastRule>
    suspend fun getById(id: Long): RegexCastRule?
    suspend fun insert(rule: RegexCastRule)
    suspend fun update(rule: RegexCastRule)
    suspend fun updateRules(rules: List<RegexCastRule>)
    suspend fun delete(rule: RegexCastRule)
    suspend fun setEnabled(id: Long, enabled: Boolean)
    suspend fun getGroups(): List<RegexCastGroup>
    suspend fun getGroup(id: String): RegexCastGroup?
    suspend fun getGroupByName(parentId: String, name: String): RegexCastGroup?
    suspend fun insertGroup(group: RegexCastGroup)
    suspend fun updateGroups(groups: List<RegexCastGroup>)
    suspend fun setGroupEnabled(id: String, enabled: Boolean)
    suspend fun moveRulesOutOfGroup(from: String, to: String)
    suspend fun moveChildGroupsOutOfGroup(from: String, to: String)
    suspend fun deleteGroupById(id: String)
    suspend fun findEnabledForBook(bookName: String, bookOrigin: String): List<RegexCastRule>
}

interface VoicePoolDao {
    suspend fun getAll(): List<VoicePool>
    suspend fun getMembers(poolId: String): List<PoolMember>
    suspend fun getTrack(trackId: String): PoolTrack?
}

interface BgmPoolDao {
    suspend fun getPools(): List<BgmPool>
    suspend fun getAll(): List<BgmPool>
    suspend fun getMembers(poolId: String): List<PoolMember>
    suspend fun getTrack(trackId: String): PoolTrack?
}

interface ReadAloudVoiceDao {
    suspend fun getVoices(): List<ReadAloudVoice>
}

interface BookDao {
    suspend fun getBook(bookUrl: String): Book?
}
