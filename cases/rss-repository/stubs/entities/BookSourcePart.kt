package io.legado.app.data.entities

// 最小替身：adjustSortNumber 用 allPart + customOrder
data class BookSourcePart(
    var bookSourceUrl: String = "",
    var customOrder: Int = 0,
)
