package org.koin.core.component

/**
 * 边界替身：闭包用 KoinComponent + by inject()。
 * 替身改成「按类型全名注册/解析」，由 harness 显式 register；不建模 Koin 容器与作用域。
 */
interface KoinComponent

object KoinStub {
    private val registry = HashMap<String, Any>()

    fun register(key: String, value: Any) {
        registry[key] = value
    }

    fun resolve(key: String): Any? = registry[key]

    fun clear() {
        registry.clear()
    }
}

inline fun <reified T : Any> KoinComponent.inject(): Lazy<T> = lazy {
    val key = T::class.qualifiedName ?: ""
    (KoinStub.resolve(key) as? T) ?: error("koin stub: 未注册 " + key)
}
