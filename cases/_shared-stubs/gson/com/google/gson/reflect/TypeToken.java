package com.google.gson.reflect;

import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;
import java.util.Arrays;

/**
 * apk2hap 共享 stub：TypeToken。
 * 支持：匿名子类取泛型实参、get(Type)、get(Class)、getParameterized(raw, args...)。
 * 不支持：通配符/类型变量的解析与校验、canonicalize 的完整规则。
 */
public abstract class TypeToken<T> {

    private final Type type;

    protected TypeToken() {
        Type superType = getClass().getGenericSuperclass();
        if (!(superType instanceof ParameterizedType)) {
            throw new IllegalStateException("TypeToken 必须用带泛型实参的匿名子类创建");
        }
        this.type = ((ParameterizedType) superType).getActualTypeArguments()[0];
    }

    private TypeToken(Type type) {
        this.type = type;
    }

    public final Type getType() {
        return type;
    }

    @SuppressWarnings("unchecked")
    public final Class<? super T> getRawType() {
        return (Class<? super T>) TypeTokens.rawType(type);
    }

    public static TypeToken<?> get(Type type) {
        return new SimpleTypeToken<Object>(type);
    }

    public static TypeToken<?> get(Class<?> type) {
        return new SimpleTypeToken<Object>(type);
    }

    public static TypeToken<?> getParameterized(Type rawType, Type... typeArguments) {
        if (rawType == null) throw new NullPointerException("rawType == null");
        return new SimpleTypeToken<Object>(new ParameterizedTypeImpl(rawType, typeArguments.clone(), null));
    }

    @Override
    public final boolean equals(Object other) {
        return other instanceof TypeToken && type.equals(((TypeToken<?>) other).type);
    }

    @Override
    public final int hashCode() {
        return type.hashCode();
    }

    @Override
    public final String toString() {
        return type.toString();
    }

    private static final class SimpleTypeToken<T> extends TypeToken<T> {
        private SimpleTypeToken(Type type) {
            super(type);
        }
    }

    static final class ParameterizedTypeImpl implements ParameterizedType {

        private final Type rawType;
        private final Type[] typeArguments;
        private final Type ownerType;

        ParameterizedTypeImpl(Type rawType, Type[] typeArguments, Type ownerType) {
            this.rawType = rawType;
            this.typeArguments = typeArguments;
            this.ownerType = ownerType;
        }

        @Override
        public Type[] getActualTypeArguments() {
            return typeArguments.clone();
        }

        @Override
        public Type getRawType() {
            return rawType;
        }

        @Override
        public Type getOwnerType() {
            return ownerType;
        }

        @Override
        public boolean equals(Object other) {
            if (!(other instanceof ParameterizedType)) return false;
            ParameterizedType that = (ParameterizedType) other;
            return rawType.equals(that.getRawType())
                    && Arrays.equals(typeArguments, that.getActualTypeArguments())
                    && (ownerType == null ? that.getOwnerType() == null : ownerType.equals(that.getOwnerType()));
        }

        @Override
        public int hashCode() {
            return Arrays.hashCode(typeArguments) ^ rawType.hashCode() ^ (ownerType == null ? 0 : ownerType.hashCode());
        }

        @Override
        public String toString() {
            StringBuilder builder = new StringBuilder(rawType.getTypeName()).append('<');
            for (int i = 0; i < typeArguments.length; i++) {
                if (i > 0) builder.append(", ");
                builder.append(typeArguments[i].getTypeName());
            }
            return builder.append('>').toString();
        }
    }
}
