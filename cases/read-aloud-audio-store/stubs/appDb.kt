package io.legado.app.data

import io.legado.app.data.entities.ReadAloudAudioDownload
import kotlinx.coroutines.flow.Flow

/** 边界替身：闭包只用这 7 个 DAO 方法（@Query/@Upsert 的 SQL 不进替身）。 */
interface ReadAloudAudioDownloadDao {
    suspend fun getForBook(bookUrl: String): List<ReadAloudAudioDownload>
    suspend fun getDownloadedChapters(bookUrl: String): List<Int>
    fun flowDownloadedChapters(bookUrl: String): Flow<List<Int>>
    suspend fun getOne(bookUrl: String, chapterIndex: Int): ReadAloudAudioDownload?
    suspend fun upsert(vararg item: ReadAloudAudioDownload)
    suspend fun delete(bookUrl: String, chapterIndex: Int)
    suspend fun deleteForBook(bookUrl: String)
}

class AppDatabase {
    private var dao: ReadAloudAudioDownloadDao? = null

    var readAloudAudioDownloadDao: ReadAloudAudioDownloadDao
        get() = dao ?: error("stub: readAloudAudioDownloadDao 未设置")
        set(value) {
            dao = value
        }
}

object AppDbHolder {
    var current: AppDatabase? = null
}

val appDb: AppDatabase
    get() = AppDbHolder.current ?: error("stub: appDb 未设置")
