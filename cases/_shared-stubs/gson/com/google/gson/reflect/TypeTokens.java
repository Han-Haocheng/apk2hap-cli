package com.google.gson.reflect;

import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;
import java.lang.reflect.WildcardType;

/** apk2hap 共享 stub：Type 的原始类型投影（TypeToken/反射绑定共用）。 */
public final class TypeTokens {

    private TypeTokens() {
    }

    public static Class<?> rawType(Type type) {
        if (type instanceof Class) return (Class<?>) type;
        if (type instanceof ParameterizedType) return rawType(((ParameterizedType) type).getRawType());
        if (type instanceof WildcardType) return rawType(((WildcardType) type).getUpperBounds()[0]);
        throw new IllegalArgumentException("无法解析的 Type: " + type);
    }
}
