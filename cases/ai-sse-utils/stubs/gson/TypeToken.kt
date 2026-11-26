package com.google.gson.reflect

import java.lang.reflect.Type

open class TypeToken<T> protected constructor(private val rawType: Type?) {
    protected constructor() : this(null)

    val type: Type get() = rawType ?: Any::class.java

    companion object {
        @JvmStatic
        fun getParameterized(rawType: Type, vararg typeArguments: Type): TypeToken<*> = TypeToken<Any>(rawType)
    }
}
