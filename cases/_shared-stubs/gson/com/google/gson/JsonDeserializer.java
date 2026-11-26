package com.google.gson;

import java.lang.reflect.Type;

/**
 * apk2hap 共享 stub：JsonDeserializer（Java 接口，参数为平台类型，允许 Kotlin 侧声明 Type/Type?）。
 */
public interface JsonDeserializer<T> {

    T deserialize(JsonElement json, Type typeOfT, JsonDeserializationContext context) throws JsonParseException;
}
