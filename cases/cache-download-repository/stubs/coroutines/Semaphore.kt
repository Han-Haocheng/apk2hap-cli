package kotlinx.coroutines.sync

// 最小替身：并发闸门本身不在本切片内被调用，只作为参数透传
class Semaphore(val permits: Int = 1)
