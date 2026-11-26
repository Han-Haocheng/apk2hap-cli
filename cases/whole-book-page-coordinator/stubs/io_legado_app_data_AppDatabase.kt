package io.legado.app.data

import io.legado.app.data.entities.ExactChapterPageCountEntity

/** 替身 DAO：只保留 ExactChapterPageCountStore 用到的三个方法。 */
interface ExactChapterPageCountDao {
    suspend fun getByLayout(
        bookId: String,
        layoutSignature: Long,
        engineVersion: Int,
    ): List<ExactChapterPageCountEntity>

    suspend fun upsert(entity: ExactChapterPageCountEntity)

    suspend fun deleteChapter(bookId: String, chapterId: String)
}

class InMemoryExactChapterPageCountDao : ExactChapterPageCountDao {
    val rows = ArrayList<ExactChapterPageCountEntity>()
    val deletedChapterIds = ArrayList<String>()

    override suspend fun getByLayout(
        bookId: String,
        layoutSignature: Long,
        engineVersion: Int,
    ): List<ExactChapterPageCountEntity> = rows.filter {
        it.bookId == bookId && it.layoutSignature == layoutSignature && it.engineVersion == engineVersion
    }

    override suspend fun upsert(entity: ExactChapterPageCountEntity) {
        rows.removeAll {
            it.bookId == entity.bookId &&
                it.chapterId == entity.chapterId &&
                it.layoutSignature == entity.layoutSignature
        }
        rows.add(entity)
    }

    override suspend fun deleteChapter(bookId: String, chapterId: String) {
        deletedChapterIds.add(chapterId)
        rows.removeAll { it.bookId == bookId && it.chapterId == chapterId }
    }
}

/** 替身：上游 AppDatabase（489 行、Room 数据库）只暴露 exactChapterPageCountDao。 */
object appDb {
    var exactChapterPageCountDao: ExactChapterPageCountDao = InMemoryExactChapterPageCountDao()
}
