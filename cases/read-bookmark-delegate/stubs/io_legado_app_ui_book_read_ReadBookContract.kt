package io.legado.app.ui.book.read

import io.legado.app.data.entities.Bookmark as BookmarkEntity

/** 替身：真实 ReadBookContract.kt（2,112 行）里书签域用到的两个变体。 */
sealed interface ReadBookEffect {
    data object UpBookmarkBadge : ReadBookEffect

    data class ShowToast(val message: String) : ReadBookEffect
}

sealed interface ReadBookSheet {
    data class Bookmark(val bookmark: BookmarkEntity) : ReadBookSheet
}
