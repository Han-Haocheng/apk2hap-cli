package io.legado.app.domain.usecase

import io.legado.app.data.entities.Book
import io.legado.app.data.entities.BookChapter

/** 边界替身：闭包只调 execute(...)；行为由 harness 通过 script 注入。 */
class TranslateChapterUseCase {

    data class TranslationProgress(
        val currentChunk: Int,
        val totalChunks: Int,
        val mixedContent: String? = null,
        val translatedChunkIndices: Set<Int> = emptySet(),
    )

    var script: (
        Book,
        BookChapter,
        (TranslationProgress) -> Unit,
        () -> Unit,
        (Boolean) -> Unit,
    ) -> Result<String> = { _, _, _, _, _ -> Result.failure(Exception("stub: script 未设置")) }

    suspend fun execute(
        book: Book,
        bookChapter: BookChapter,
        onProgress: (TranslationProgress) -> Unit,
        onTranslateStarted: () -> Unit,
        onThinkingChanged: (Boolean) -> Unit = {},
    ): Result<String> = script(book, bookChapter, onProgress, onTranslateStarted, onThinkingChanged)
}
