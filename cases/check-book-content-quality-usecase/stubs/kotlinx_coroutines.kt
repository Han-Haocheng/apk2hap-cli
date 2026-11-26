package kotlinx.coroutines

import kotlin.coroutines.CoroutineContext

// 最小替身：取消检查为空实现（本切片的取消语义只出现在循环守卫上，不参与 golden 断言）。
fun CoroutineContext.ensureActive(): Unit = Unit
