package kotlinx.coroutines

// 最小替身：只保留切片用到的协程基础类型
interface CoroutineScope

enum class CoroutineStart { DEFAULT, LAZY, ATOMIC, UNDISPATCHED }
