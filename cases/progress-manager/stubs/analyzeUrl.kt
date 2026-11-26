package io.legado.app.model.analyzeRule

/**
 * 边界替身（boundary stub）：闭包只用 AnalyzeUrl.paramPattern 一处——
 * 切掉 URL 尾部的书源选项（`,` 后紧跟 `{` 的部分）。真实类 1073 行、含 android.util.Base64
 * 等平台 import，不进闭包。
 */
class AnalyzeUrl {
    companion object {
        val paramPattern: Regex = Regex("\\s*,\\s*(?=\\{)")
    }
}
