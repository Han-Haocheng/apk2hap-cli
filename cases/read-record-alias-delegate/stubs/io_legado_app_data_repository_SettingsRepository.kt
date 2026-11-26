package io.legado.app.data.repository

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.ValueFlow

/** 替身：真实 SettingsRepository 是 DataStore 封装；这里用进程内 Map，写入顺序全部暴露。 */
class SettingsRepository {
    val strings = HashMap<String, String>()
    val writes = ArrayList<Pair<String, String>>()

    fun getString(key: String, defaultValue: String = ""): Flow<String> =
        ValueFlow { strings[key] ?: defaultValue }

    suspend fun putString(key: String, value: String) {
        writes.add(key to value)
        strings[key] = value
    }
}
