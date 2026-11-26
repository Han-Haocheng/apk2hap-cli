package io.legado.app.model

import io.legado.app.data.entities.BookSource

// 最小替身：SourceHelp.getSource 先看正在阅读/播放的源
object ReadBook {
    var bookSource: BookSource? = null
}

object AudioPlay {
    var bookSource: BookSource? = null
}
