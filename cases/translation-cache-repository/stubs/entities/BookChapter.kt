package io.legado.app.data.entities

import io.legado.app.utils.MD5Utils

// 最小替身：getFileName() 复刻 BookChapter.getFileName()（BookChapter.kt:168）的 %05d-titleMD5.suffix
class BookChapter(val index: Int = 0, val title: String = "", val url: String = "") {
    fun getFileName(suffix: String = "nb"): String {
        val titleMD5 = MD5Utils.md5Encode16(title)
        return String.format("%05d-%s.%s", index, titleMD5, suffix)
    }
}
