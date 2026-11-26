package android.content

// 语义替身：真实 SharedPreferences 落 XML；这里是进程内真存储（apply/commit 同步生效），
// 保证「读-改-写-再读」语义可被 golden 观测
interface SharedPreferences {
    fun getString(key: String, defValue: String?): String?
    fun getBoolean(key: String, defValue: Boolean): Boolean
    fun getInt(key: String, defValue: Int): Int
    fun contains(key: String): Boolean
    fun getAll(): Map<String, Any?>
    fun edit(): Editor

    interface Editor {
        fun putString(key: String, value: String?): Editor
        fun putBoolean(key: String, value: Boolean): Editor
        fun putInt(key: String, value: Int): Editor
        fun remove(key: String): Editor
        fun clear(): Editor
        fun apply()
        fun commit(): Boolean
    }
}

class MemorySharedPreferences : SharedPreferences {
    private val values: LinkedHashMap<String, Any?> = LinkedHashMap()

    var applyCount: Int = 0
        private set

    override fun getString(key: String, defValue: String?): String? {
        val value = values[key]
        return if (value is String) value else defValue
    }

    override fun getBoolean(key: String, defValue: Boolean): Boolean {
        val value = values[key]
        return if (value is Boolean) value else defValue
    }

    override fun getInt(key: String, defValue: Int): Int {
        val value = values[key]
        return if (value is Int) value else defValue
    }

    override fun contains(key: String): Boolean = values.containsKey(key)

    override fun getAll(): Map<String, Any?> = LinkedHashMap(values)

    override fun edit(): SharedPreferences.Editor = EditorImpl(this, values)

    internal fun applyOps(ops: List<Pair<String, Any?>>, removals: List<String>, clearAll: Boolean) {
        if (clearAll) values.clear()
        removals.forEach { values.remove(it) }
        ops.forEach { values[it.first] = it.second }
        applyCount = applyCount + 1
    }

    private class EditorImpl(
        private val owner: MemorySharedPreferences,
        private val source: LinkedHashMap<String, Any?>,
    ) : SharedPreferences.Editor {
        private val ops: MutableList<Pair<String, Any?>> = mutableListOf()
        private val removals: MutableList<String> = mutableListOf()
        private var clearAll = false

        override fun putString(key: String, value: String?): SharedPreferences.Editor {
            ops.add(key to value)
            return this
        }

        override fun putBoolean(key: String, value: Boolean): SharedPreferences.Editor {
            ops.add(key to value)
            return this
        }

        override fun putInt(key: String, value: Int): SharedPreferences.Editor {
            ops.add(key to value)
            return this
        }

        override fun remove(key: String): SharedPreferences.Editor {
            removals.add(key)
            return this
        }

        override fun clear(): SharedPreferences.Editor {
            clearAll = true
            return this
        }

        override fun apply() {
            owner.applyOps(ops.toList(), removals.toList(), clearAll)
        }

        override fun commit(): Boolean {
            apply()
            return true
        }
    }
}

open class Context {
    private val prefsByName: LinkedHashMap<String, MemorySharedPreferences> = LinkedHashMap()

    fun getSharedPreferences(name: String, mode: Int): SharedPreferences {
        val existing = prefsByName[name]
        if (existing != null) return existing
        val created = MemorySharedPreferences()
        prefsByName[name] = created
        return created
    }

    fun prefsCount(): Int = prefsByName.size

    companion object {
        const val MODE_PRIVATE: Int = 0
    }
}
