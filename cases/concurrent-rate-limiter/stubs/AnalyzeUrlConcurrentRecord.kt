package io.legado.app.model.analyzeRule

// 最小替身：AnalyzeUrl 内嵌 data class 的四字段，与上游 1054-1072 行一致
class AnalyzeUrl {
    data class ConcurrentRecord(
        var time: Long,
        var accessLimit: Int,
        var interval: Int,
        var frequency: Int,
    )
}
