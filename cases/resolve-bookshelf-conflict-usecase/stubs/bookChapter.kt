package io.legado.app.data.entities

/** 边界替身：只保留闭包用到的字段与 getDisplayTitle（标题替换/简繁转换不进替身）。 */
class BookChapter {
    var bookUrl: String = ""
    var url: String = ""
    var index: Int = 0
    var title: String = ""

    fun getDisplayTitle(
        replaceRules: List<ReplaceRule>? = null,
        useReplace: Boolean = true,
        chineseConvert: Boolean = true,
        chineseConverterType: Int,
    ): String = title
}

class ReplaceRule {
    var pattern: String = ""
    var replacement: String = ""
}
