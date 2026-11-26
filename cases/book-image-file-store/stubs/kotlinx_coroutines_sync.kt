package kotlinx.coroutines.sync

import java.util.concurrent.locks.ReentrantLock

/**
 * apk2hap 边界替身：只提供 BookImageFileStore 用到的 `Mutex` 与 `withLock`。
 * 语义边界：真实 kotlinx Mutex 是挂起式互斥；这里用同线程可重入锁，只保证「同一时刻只有
 * 一个持有者、释放后条目可回收」，不承诺协程挂起/恢复与公平性。
 */
public class Mutex {
    private val lock = ReentrantLock()

    public fun lock() {
        lock.lock()
    }

    public fun unlock() {
        lock.unlock()
    }

    public val isLocked: Boolean
        get() = lock.isLocked
}

public suspend fun <T> Mutex.withLock(owner: Any? = null, action: suspend () -> T): T {
    lock()
    try {
        return action()
    } finally {
        unlock()
    }
}
