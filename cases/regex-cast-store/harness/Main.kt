package io.legado.app.help.readaloud.cast

import io.legado.app.data.appDb
import io.legado.app.data.dao.*
import io.legado.app.data.entities.*
import kotlinx.coroutines.runBlocking

private class FakeRuleDao(
    val rules: MutableList<RegexCastRule>,
    val groups: MutableList<RegexCastGroup>,
) : RegexCastRuleDao {
    override suspend fun all(): List<RegexCastRule> = rules.toList()
    override suspend fun getById(id: Long): RegexCastRule? = rules.firstOrNull { it.id == id }
    override suspend fun insert(rule: RegexCastRule) { rules += rule }
    override suspend fun update(rule: RegexCastRule) { rules.replaceAll { if (it.id == rule.id) rule else it } }
    override suspend fun updateRules(rules0: List<RegexCastRule>) {
        for (r in rules0) update(r)
    }
    override suspend fun delete(rule: RegexCastRule) { rules.removeAll { it.id == rule.id } }
    override suspend fun setEnabled(id: Long, enabled: Boolean) {
        rules.replaceAll { if (it.id == id) it.copy(enabled = enabled) else it }
    }
    override suspend fun getGroups(): List<RegexCastGroup> = groups.toList()
    override suspend fun getGroup(id: String): RegexCastGroup? = groups.firstOrNull { it.id == id }
    override suspend fun getGroupByName(parentId: String, name: String): RegexCastGroup? =
        groups.firstOrNull { it.parentId == parentId && it.name == name }
    override suspend fun insertGroup(group: RegexCastGroup) { groups += group }
    override suspend fun updateGroups(groups0: List<RegexCastGroup>) {
        for (g in groups0) groups.replaceAll { if (it.id == g.id) g else it }
    }
    override suspend fun setGroupEnabled(id: String, enabled: Boolean) {
        groups.replaceAll { if (it.id == id) it.copy(enabled = enabled) else it }
    }
    override suspend fun moveRulesOutOfGroup(from: String, to: String) {
        rules.replaceAll { if (it.groupId == from) it.copy(groupId = to) else it }
    }
    override suspend fun moveChildGroupsOutOfGroup(from: String, to: String) {
        groups.replaceAll { if (it.parentId == from) it.copy(parentId = to) else it }
    }
    override suspend fun deleteGroupById(id: String) { groups.removeAll { it.id == id } }
    override suspend fun findEnabledForBook(bookName: String, bookOrigin: String): List<RegexCastRule> =
        rules.filter { it.enabled }.sortedBy { it.order }
}

private class FakeVoicePoolDao(
    val pools: MutableList<VoicePool>,
    val members: MutableList<Pair<String, PoolMember>>,
    val voices: MutableList<ReadAloudVoice>,
) : VoicePoolDao {
    override suspend fun getAll(): List<VoicePool> = pools.toList()
    override suspend fun getMembers(poolId: String): List<PoolMember> = members.filter { it.first == poolId }.map { it.second }
    override suspend fun getTrack(trackId: String): PoolTrack? = null
}

private class FakeBgmPoolDao(
    val pools: MutableList<BgmPool>,
    val tracks: MutableList<PoolTrack>,
) : BgmPoolDao {
    override suspend fun getPools(): List<BgmPool> = pools.toList()
    override suspend fun getAll(): List<BgmPool> = pools.toList()
    override suspend fun getMembers(poolId: String): List<PoolMember> = emptyList()
    override suspend fun getTrack(trackId: String): PoolTrack? = tracks.firstOrNull { it.id == trackId }
}

private class FakeVoiceDao(val voices: MutableList<ReadAloudVoice>) : ReadAloudVoiceDao {
    override suspend fun getVoices(): List<ReadAloudVoice> = voices.toList()
}

private class FakeBookDao(val books: MutableList<Book>) : BookDao {
    override suspend fun getBook(bookUrl: String): Book? = books.firstOrNull { it.name == bookUrl }
}

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()
    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append("\\\"")
                '\\' -> b.append("\\\\")
                '\n' -> b.append("\\n")
                '\r' -> b.append("\\r")
                '\t' -> b.append("\\t")
                else -> if (c.code < 0x20) b.append("\\u%04x".format(c.code)) else b.append(c)
            }
        }
        return b.toString()
    }

    private fun render(): String {
        val sb = StringBuilder("[")
        var firstScenario = true
        for ((name, rows) in scenarios) {
            if (!firstScenario) sb.append(',')
            firstScenario = false
            sb.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { index, row ->
                if (index > 0) sb.append(',')
                sb.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            sb.append("]}")
        }
        sb.append(']')
        return sb.toString()
    }

    @JvmStatic
    fun main(args: Array<String>) = runBlocking {
        val ruleDao = FakeRuleDao(mutableListOf(), mutableListOf())
        val voiceDao = FakeVoicePoolDao(mutableListOf(), mutableListOf(), mutableListOf())
        val bgmDao = FakeBgmPoolDao(mutableListOf(), mutableListOf())
        val voiceItemDao = FakeVoiceDao(mutableListOf())
        val bookDao = FakeBookDao(mutableListOf())
        appDb.regexCastRuleDao = ruleDao
        appDb.voicePoolDao = voiceDao
        appDb.bgmPoolDao = bgmDao
        appDb.readAloudVoiceDao = voiceItemDao
        appDb.bookDao = bookDao

        // s1 分组树拉平：根 + 子 + 孙（孙自身启用，但父停用 -> usable=false 链）
        ruleDao.groups += RegexCastGroup(id = "g1", name = "根", parentId = "", order = 0, enabled = true)
        ruleDao.groups += RegexCastGroup(id = "g2", name = "子", parentId = "g1", order = 0, enabled = false)
        ruleDao.groups += RegexCastGroup(id = "g3", name = "孙", parentId = "g2", order = 0, enabled = true)
        for (row in RegexCastRuleStore.listGroups()) {
            rec("s1_groups", row.id + "|" + row.path + "|" + row.depth + "|" + row.usable)
        }

        // s2 孤儿组（父不存在）按根层处理
        ruleDao.groups += RegexCastGroup(id = "g4", name = "孤儿", parentId = "missing", order = 0, enabled = true)
        val orphan = RegexCastRuleStore.listGroups().first { it.id == "g4" }
        rec("s2_orphan", orphan.path + "|" + orphan.depth + "|" + orphan.usable)

        // s3 createGroup：trim 后去重，同名返回同一 id
        val a = RegexCastRuleStore.createGroup("  新组  ", "")
        val b = RegexCastRuleStore.createGroup("新组", "")
        rec("s3_create_group", (a != null).toString() + "|" + (a == b).toString())

        // s4 renameGroup：改成同级已存在的名字应拒绝
        ruleDao.groups += RegexCastGroup(id = "g5", name = "重名", parentId = "g2", order = 1, enabled = true)
        val renamed = RegexCastRuleStore.renameGroup("g3", "重名")
        rec("s4_rename_duplicate", renamed.toString())

        // s5 moveGroupToParent：拖进自己的子树应拒绝
        val moved = RegexCastRuleStore.moveGroupToParent("g2", "g3")
        rec("s5_move_cycle", moved.toString())

        // s6 deleteGroup：规则与子组回到父级，规则本身不删
        ruleDao.rules += RegexCastRule(id = 1L, name = "r1", pattern = "爆炸", groupId = "g3", order = 0)
        RegexCastRuleStore.deleteGroup("g3")
        val rest = ruleDao.rules.first { it.id == 1L }
        rec("s6_delete_group", rest.groupId + "|" + ruleDao.rules.size)

        // s7 names()：池名 + 条目名合并
        voiceDao.pools += VoicePool(id = "vp1", name = "角色池")
        bgmDao.pools += BgmPool(id = "bp1", name = "配乐池")
        voiceItemDao.voices += ReadAloudVoice(id = "v1", displayName = "女声", enabled = true)
        val names = RegexCastRuleStore.names()
        rec("s7_names", names.first.size.toString() + "|" + names.second.size.toString() + "|" + names.first["vp1"] + "|" + names.second["v1"])

        // s8 hasRulesFor：书存在 + 有启用规则 -> true
        bookDao.books += Book(name = "书A", origin = "src1")
        rec("s8_has_rules", RegexCastRuleStore.hasRulesFor("书A").toString() + "|" + RegexCastRuleStore.hasRulesFor("不存在的书").toString())

        // s9 effectsFor：角色池直接指定音色 + 变声器
        ruleDao.rules.clear()
        ruleDao.rules += RegexCastRule(id = 2L, name = "爆炸", pattern = "爆炸", poolKind = RegexCastRule.POOL_ROLE, itemId = "v1", voiceEffect = "金属", enabled = true, order = 0)
        val eff1 = RegexCastRuleStore.effectsFor(Book(name = "书A", origin = "src1"))
        rec("s9_effects_role", eff1.size.toString() + "|" + eff1.joinToString(",") { it.label + ":" + it.voiceId + ":" + it.voiceEffect })

        // s10 effectsFor：配乐池没有可用音轨 -> 该条被丢弃
        ruleDao.rules.clear()
        ruleDao.rules += RegexCastRule(id = 3L, name = "配乐", pattern = "配乐", poolKind = RegexCastRule.POOL_BGM, itemId = "t-missing", enabled = true, order = 0)
        rec("s10_effects_bgm_missing", RegexCastRuleStore.effectsFor(Book(name = "书A", origin = "src1")).size.toString())

        // s11 effectsFor：分组停用 -> 组内规则整体不生效
        ruleDao.rules.clear()
        ruleDao.rules += RegexCastRule(id = 4L, name = "停用组", pattern = "停", poolKind = RegexCastRule.POOL_ROLE, itemId = "v1", groupId = "g2", enabled = true, order = 0)
        rec("s11_effects_disabled_group", RegexCastRuleStore.effectsFor(Book(name = "书A", origin = "src1")).size.toString())

        println(render())
    }
}