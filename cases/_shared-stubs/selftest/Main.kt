package io.legado.app.stubtest

import io.legado.app.stub.room.MemoryTable
import io.legado.app.stub.room.StubRoomDatabase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.VirtualScheduler
import kotlinx.coroutines.WithContextMode
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlockingStub
import kotlinx.coroutines.stubCoroutines
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append('\\').append('"')
                '\\' -> b.append('\\').append('\\')
                '\n' -> b.append('\\').append('n')
                else -> if (c.code < 0x20) b.append("\\u%04x".format(c.code)) else b.append(c)
            }
        }
        return b.toString()
    }

    private fun render(): String {
        val sb = StringBuilder("[")
        var first = true
        for ((name, rows) in scenarios) {
            if (!first) sb.append(',')
            first = false
            sb.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { i, row ->
                if (i > 0) sb.append(',')
                sb.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            sb.append("]}")
        }
        sb.append(']')
        return sb.toString()
    }

    private val root: CoroutineScope = CoroutineScope(Dispatchers.Default)

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 launch 顺序由虚拟时钟决定
        stubCoroutines.reset()
        val order = mutableListOf<String>()
        root.launch { delay(10); order.add("A10") }
        root.launch { delay(5); order.add("B5") }
        val steps1 = VirtualScheduler.drain()
        rec("s1_launch_order", "order=" + order.joinToString(",") + "|now=" + VirtualScheduler.now + "|steps=" + (steps1 > 0))

        // s2 async + await：await 在 drain 期间完成
        stubCoroutines.reset()
        val deferred = root.async { delay(3); 42 }
        var awaited = -1
        awaitAndDrain { deferred.await() }.let { awaited = it }
        rec("s2_async_await", "value=" + awaited + "|now=" + VirtualScheduler.now)

        // s3 withContext 两档：直通 / 真切换
        stubCoroutines.reset()
        stubCoroutines.withContextMode = WithContextMode.PASSTHROUGH
        val passthrough = runBlockingStub { withContext(Dispatchers.IO) { "pt" } }
        stubCoroutines.withContextMode = WithContextMode.SWITCH
        val switched = runBlockingStub { withContext(Dispatchers.IO) { "sw" } }
        rec(
            "s3_with_context",
            "passthrough=" + passthrough + "|switched=" + switched +
                "|log=" + stubCoroutines.log.joinToString(",") +
                "|ioDispatches=" + Dispatchers.IO.dispatches
        )

        // s4 取消：delay 挂起时 cancel，恢复时抛 CancellationException
        stubCoroutines.reset()
        var errorName = "none"
        val job = root.launch {
            try {
                delay(100)
            } catch (t: Throwable) {
                errorName = t.javaClass.simpleName
                throw t
            }
        }
        job.cancel()
        VirtualScheduler.drain()
        rec("s4_cancel", "cancelled=" + job.isCancelled + "|completed=" + job.isCompleted + "|error=" + errorName + "|now=" + VirtualScheduler.now)

        // s5 join：等待被 join 的任务到完成
        stubCoroutines.reset()
        val joined = root.launch { delay(7) }
        var joinedNow = -1L
        runBlockingStub {
            joined.join()
            joinedNow = VirtualScheduler.now
        }
        rec("s5_join", "completed=" + joined.isCompleted + "|now=" + joinedNow + "|hasFailure=" + (joined.failure != null))

        // s6 Mutex：两个任务串行进入临界区
        stubCoroutines.reset()
        val mutex = Mutex()
        val trace = mutableListOf<String>()
        root.launch {
            mutex.lock()
            trace.add("t1-enter")
            delay(5)
            trace.add("t1-exit")
            mutex.unlock()
        }
        root.launch {
            delay(1)
            mutex.lock()
            trace.add("t2-enter")
            trace.add("t2-exit")
            mutex.unlock()
        }
        VirtualScheduler.drain()
        val quick = runBlockingStub { mutex.withLock { "quick-ok" } }
        rec(
            "s6_mutex",
            "trace=" + trace.joinToString(",") + "|locked=" + mutex.isLocked + "|waiters=" + mutex.waiterCount + "|withLock=" + quick
        )

        // s7 Flow：update / map / first
        stubCoroutines.reset()
        val state = MutableStateFlow(1)
        state.update { it + 1 }
        val mapped = runBlockingStub { state.map { it * 10 }.first() }
        val plain = runBlockingStub { state.first() }
        rec("s7_flow", "value=" + state.value + "|mapped=" + mapped + "|first=" + plain)

        // s8 Room：插入与查询真执行
        val db = StubRoomDatabase("stub")
        val table: MemoryTable<Row> = db.table("rows") { it.id }
        table.insert(Row("a", 1))
        table.insert(Row("b", 2))
        table.upsert(Row("a", 9))
        val found = table.find { it.value > 5 }
        rec(
            "s8_room_insert_query",
            "size=" + table.size() + "|all=" + table.all().joinToString(",") { it.id + ":" + it.value } +
                "|find=" + found.joinToString(",") { it.id } + "|one=" + (table.findOne { it.id == "b" }?.value ?: -1)
        )

        // s9 Room 事务回滚：异常后快照恢复
        db.resetStats()
        table.clear()
        table.insert(Row("keep", 1))
        var caught = "none"
        try {
            db.runInTransaction {
                table.insert(Row("rollback", 2))
                table.insert(Row("rollback2", 3))
                throw IllegalStateException("boom-in-tx")
            }
        } catch (e: IllegalStateException) {
            caught = e.message ?: "null"
        }
        rec(
            "s9_room_rollback",
            "size=" + table.size() + "|ids=" + table.all().joinToString(",") { it.id } + "|caught=" + caught +
                "|transactions=" + db.transactions + "|rollbacks=" + db.rollbacks
        )

        // s10 Room 事务提交：成功路径保留数据
        db.resetStats()
        val committed = db.runInTransaction {
            table.insert(Row("c1", 10))
            table.insert(Row("c2", 20))
            table.size()
        }
        rec(
            "s10_room_commit",
            "returned=" + committed + "|size=" + table.size() + "|ids=" + table.all().joinToString(",") { it.id } +
                "|transactions=" + db.transactions + "|rollbacks=" + db.rollbacks
        )

        println(render())
    }

    private fun <T> awaitAndDrain(block: suspend () -> T): T {
        var value: T? = null
        runBlockingStub {
            value = block()
        }
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    data class Row(val id: String, val value: Int)
}
