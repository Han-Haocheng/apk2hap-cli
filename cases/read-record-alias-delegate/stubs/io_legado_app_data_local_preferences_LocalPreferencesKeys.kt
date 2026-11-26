package io.legado.app.data.local.preferences

/** 替身：DataStore 的 Preferences.Key 只被用到 .name。 */
class PreferenceKey<T>(val name: String)

object LocalPreferencesKeys {
    val READ_RECORD_ALIAS_DECISIONS: PreferenceKey<String> = PreferenceKey("readRecordAliasDecisions")
}
