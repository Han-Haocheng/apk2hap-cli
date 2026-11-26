package io.legado.app.utils

import java.io.File

/** 边界替身：闭包只用 FileUtils.delete(path)。 */
object FileUtils {
    fun delete(path: String): Boolean = File(path).delete()
}
