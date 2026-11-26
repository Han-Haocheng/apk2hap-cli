package kotlinx.coroutines

// 最小替身：把 delay(ms) 变成可观测的挂起信号，harness 用 startCoroutine 同步驱动
class VirtualDelay(val ms: Long) : RuntimeException("virtual delay " + ms)

suspend fun delay(ms: Long) {
    throw VirtualDelay(ms)
}
