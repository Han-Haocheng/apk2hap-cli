package io.legado.app.data.entities

// 最小替身：字段按上游 RssSource 的用面子集；addGroup/removeGroup 复刻上游实现
// （splitNotBlank(AppPattern.splitGroupRegex) + toHashSet + TextUtils.join(",")）
data class RssSource(
    var sourceUrl: String = "",
    var sourceName: String = "",
    var sourceGroup: String? = null,
    var sourceComment: String? = null,
    var enabled: Boolean = true,
    var customOrder: Int = 0,
) : BaseSource {

    override fun getKey(): String = sourceUrl

    fun addGroup(groups: String): RssSource {
        sourceGroup?.splitNotBlank(Regex("[,;，；]"))?.toHashSet()?.let { set ->
            set.addAll(groups.splitNotBlank(Regex("[,;，；]")))
            sourceGroup = set.joinToString(",")
        }
        if (sourceGroup.isNullOrBlank()) sourceGroup = groups
        return this
    }

    fun removeGroup(groups: String): RssSource {
        sourceGroup?.splitNotBlank(Regex("[,;，；]"))?.toHashSet()?.let { set ->
            set.removeAll(groups.splitNotBlank(Regex("[,;，；]")).toSet())
            sourceGroup = set.joinToString(",")
        }
        return this
    }
}

// 与上游 StringExtensions.splitNotBlank(regex) 等价
private fun String.splitNotBlank(regex: Regex): List<String> =
    split(regex).map { it.trim() }.filterNot { it.isBlank() }
