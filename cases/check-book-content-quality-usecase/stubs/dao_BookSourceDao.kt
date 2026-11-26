package io.legado.app.data.dao

import io.legado.app.data.entities.BookSource

interface BookSourceDao {
    suspend fun getBookSource(origin: String): BookSource?
}

// GetChapterContentUseCase 只把 BookChapterDao 作为构造参数持有，不调用其成员。
interface BookChapterDao
