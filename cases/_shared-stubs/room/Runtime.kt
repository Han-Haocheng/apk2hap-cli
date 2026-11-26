package io.legado.app.stub.room

/**
 * 语义替身：真实 Room 的内存表 + 事务。不是透传假实现：
 *  - 表是真实 LinkedHashMap（保序），insert/upsert/update/delete/find 都真改数据；
 *  - runInTransaction 在进入时对所有已注册表做快照，异常时逐表恢复 → 可观测回滚；
 *  - @Query 字符串不会被解析：DAO 实现由 case 侧自己写（见 README「如何注册 DAO 实现」）。
 */
interface StubTable {
    fun snapshotRows(): Map<String, Any?>
    fun restoreRows(rows: Map<String, Any?>)
}

class MemoryTable<T>(val name: String, private val idOf: (T) -> String) : StubTable {
    private val rows: LinkedHashMap<String, T> = LinkedHashMap()

    fun insert(row: T) {
        rows[idOf(row)] = row
    }

    fun upsert(row: T) {
        rows[idOf(row)] = row
    }

    fun insertAll(values: List<T>) {
        values.forEach { rows[idOf(it)] = it }
    }

    fun update(row: T) {
        rows[idOf(row)] = row
    }

    fun delete(row: T) {
        rows.remove(idOf(row))
    }

    fun deleteById(id: String) {
        rows.remove(id)
    }

    fun deleteWhere(predicate: (T) -> Boolean) {
        val iterator = rows.entries.iterator()
        while (iterator.hasNext()) {
            if (predicate(iterator.next().value)) iterator.remove()
        }
    }

    fun all(): List<T> = rows.values.toList()

    fun size(): Int = rows.size

    fun find(predicate: (T) -> Boolean): List<T> = rows.values.filter(predicate)

    fun findOne(predicate: (T) -> Boolean): T? = rows.values.firstOrNull(predicate)

    fun clear() {
        rows.clear()
    }

    override fun snapshotRows(): Map<String, Any?> {
        val copy: LinkedHashMap<String, Any?> = LinkedHashMap()
        rows.forEach { copy[it.key] = it.value }
        return copy
    }

    override fun restoreRows(rowsIn: Map<String, Any?>) {
        rows.clear()
        rowsIn.forEach { entry ->
            @Suppress("UNCHECKED_CAST")
            rows[entry.key] = entry.value as T
        }
    }
}

class StubRoomDatabase(val name: String = "stub-db") {
    private val tables: MutableList<MemoryTable<*>> = mutableListOf()

    var transactions: Int = 0
        private set
    var rollbacks: Int = 0
        private set

    fun <T> table(name: String, idOf: (T) -> String): MemoryTable<T> {
        val created = MemoryTable(name, idOf)
        tables.add(created)
        return created
    }

    fun <T> runInTransaction(block: () -> T): T {
        transactions = transactions + 1
        val snapshots: List<Pair<MemoryTable<*>, Map<String, Any?>>> = tables.map { it to it.snapshotRows() }
        try {
            val result = block()
            snapshots.forEach { }
            return result
        } catch (t: Throwable) {
            rollbacks = rollbacks + 1
            snapshots.forEach { (table, rows) -> table.restoreRows(rows) }
            throw t
        }
    }

    fun resetStats() {
        transactions = 0
        rollbacks = 0
    }
}

fun <T> StubRoomDatabase.transaction(block: () -> T): T = runInTransaction(block)
