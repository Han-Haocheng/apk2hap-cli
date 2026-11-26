package io.legado.app.help.book

import io.legado.app.data.entities.ReplaceRule

/** 边界替身：只保留 get(name, origin) 与 getTitleReplaceRules（真实实现依赖偏好与规则库）。 */
class ContentProcessor {
    fun getTitleReplaceRules(): List<ReplaceRule> = emptyList()

    companion object {
        fun get(bookName: String, bookOrigin: String): ContentProcessor = ContentProcessor()
    }
}
