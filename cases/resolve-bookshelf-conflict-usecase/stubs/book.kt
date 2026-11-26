package io.legado.app.data.entities

/** 边界替身：只保留闭包读写到的字段（真实 Book 是 Room 实体，字段远多于此处）。 */
class Book {
    var bookUrl: String = ""
    var name: String = ""
    var author: String = ""
    var origin: String = ""
    var tocUrl: String = ""
    var type: Int = 0
    var group: Long = 0
    var order: Int = 0
    var customCoverUrl: String = ""
    var customTag: String = ""
    var customIntro: String = ""
    var remark: String = ""
    var canUpdate: Boolean = true
    var disableReadRecord: Boolean = false
    var readConfig: String? = null
    var wordCount: String? = null
    var totalChapterNum: Int = 0
    var durChapterIndex: Int = 0
    var durChapterTitle: String? = null
    var durChapterPos: Int = 0
    var durChapterTime: Long = 0
    var config: ReadConfig = ReadConfig()

    fun getUseReplaceRule(defaultReplaceEnabled: Boolean): Boolean = defaultReplaceEnabled
}

class ReadConfig {
    var fixedType: Boolean = false
}
