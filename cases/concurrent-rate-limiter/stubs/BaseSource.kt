package io.legado.app.data.entities

// 最小替身：只保留 ConcurrentRateLimiter 用到的两个成员（真实 BaseSource 352 行，Android 平台耦合）
interface BaseSource {
    var concurrentRate: String?
    fun getKey(): String
}
