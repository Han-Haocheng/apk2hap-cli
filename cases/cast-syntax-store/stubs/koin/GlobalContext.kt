package org.koin.core.context

// 语义替身：真实 Koin 是 DI 容器 + 作用域；这里只保留 GlobalContext.get().get<T>() 这一条
class Koin {
    private val registry: LinkedHashMap<Class<*>, Any> = LinkedHashMap()

    fun <T : Any> declare(clazz: Class<T>, instance: T): Koin {
        registry[clazz] = instance
        return this
    }

    fun <T : Any> get(clazz: Class<T>): T {
        val found = registry[clazz] ?: throw IllegalStateException("koin stub: no definition for " + clazz.name)
        return clazz.cast(found)
    }

    inline fun <reified T : Any> get(): T = get(T::class.java)

    fun size(): Int = registry.size
}

object GlobalContext {
    private var installed: Koin = Koin()

    fun get(): Koin = installed

    fun install(koin: Koin) {
        installed = koin
    }

    fun reset() {
        installed = Koin()
    }
}
