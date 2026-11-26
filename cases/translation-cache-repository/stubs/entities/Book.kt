package io.legado.app.data.entities

import io.legado.app.utils.MD5Utils

// 最小替身：getFolderName() 复刻 Book.getFolderNameNoCache()（BookExtensions.kt:609）的清洗+截断+hash
class Book(val name: String = "", val bookUrl: String = "", val author: String = "") {
    private val fileNameRegex = Regex("[\\\\/:*?\"<>|.]")

    fun getFolderName(): String {
        val cleaned = name.replace(fileNameRegex, "")
        return cleaned.substring(0, minOf(9, cleaned.length)) + MD5Utils.md5Encode16(bookUrl)
    }
}
