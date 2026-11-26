package io.legado.app.utils

import splitties.init.StubContext
import java.io.File

/** 边界替身：对应 ContextExtensions.kt 的 val Context.externalFiles（getExternalFilesDir(null) ?: filesDir）。 */
val StubContext.externalFiles: File
    get() = externalFilesDir ?: filesDir

/** 边界替身：对应 FileExtensions.kt 的 fun File.getFile(vararg subDirFiles: String): File。 */
fun File.getFile(vararg subDirFiles: String): File = File(FileUtils.getPath(this, *subDirFiles))

/**
 * 边界替身：按 FileUtils.kt 的真实实现建模（getPath 纯拼接、createXxx 按需 mkdirs、
 * delete 的 deleteRootDir 语义）。未建模 deleteResolveEBUSY 的「先改名再删」workaround
 * ——那只是绕过 EBUSY 的手段，对可观察结果无影响。
 */
object FileUtils {

    fun getPath(rootPath: String, vararg subDirFiles: String): String {
        val path = StringBuilder(rootPath)
        subDirFiles.forEach {
            if (it.isNotEmpty()) {
                if (!path.endsWith(File.separator)) {
                    path.append(File.separator)
                }
                path.append(it)
            }
        }
        return path.toString()
    }

    fun getPath(root: File, vararg subDirFiles: String): String {
        val path = StringBuilder(root.absolutePath)
        subDirFiles.forEach {
            if (it.isNotEmpty()) {
                path.append(File.separator).append(it)
            }
        }
        return path.toString()
    }

    fun createFolderIfNotExist(root: File, vararg subDirs: String): File =
        createFolderIfNotExist(getPath(root, *subDirs))

    fun createFolderIfNotExist(filePath: String): File {
        val file = File(filePath)
        if (!file.exists()) {
            file.mkdirs()
        }
        return file
    }

    fun createFileIfNotExist(root: File, vararg subDirFiles: String): File =
        createFileIfNotExist(getPath(root, *subDirFiles))

    fun createFileIfNotExist(filePath: String): File {
        val file = File(filePath)
        if (!file.exists()) {
            file.parent?.let { createFolderIfNotExist(it) }
            file.createNewFile()
        }
        return file
    }

    fun delete(file: File, deleteRootDir: Boolean = false): Boolean {
        if (file.isFile) {
            return file.delete()
        }
        if (!file.isDirectory) {
            return false
        }
        val children = file.listFiles() ?: return false
        var result = false
        for (child in children) {
            delete(child, deleteRootDir)
            result = child.delete()
        }
        if (deleteRootDir) {
            result = file.delete()
        }
        return result
    }

    fun delete(path: String, deleteRootDir: Boolean = true): Boolean {
        val file = File(path)
        return if (file.exists()) delete(file, deleteRootDir) else false
    }
}
