package io.legado.app.domain.gateway

import io.legado.app.domain.model.settings.TranslationSettings

/** 边界替身：闭包只读 currentSettings.targetLanguage。 */
interface TranslationSettingsGateway {
    val currentSettings: TranslationSettings
}
