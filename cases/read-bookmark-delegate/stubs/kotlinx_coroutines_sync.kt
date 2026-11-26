package kotlinx.coroutines.sync

/** 最小替身：单线程下 withLock 直接执行 action。 */
class Mutex

/** 与真实实现一致：inline，故 action 里可以调用 suspend 函数。 */
suspend inline fun <T> Mutex.withLock(action: () -> T): T = action()
