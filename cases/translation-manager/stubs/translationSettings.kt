package io.legado.app.domain.model.settings

/** 边界替身：闭包只读 targetLanguage。 */
data class TranslationSettings(
    val targetLanguage: String = "zh",
)
