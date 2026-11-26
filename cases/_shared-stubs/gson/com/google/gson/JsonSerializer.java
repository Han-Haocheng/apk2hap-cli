package com.google.gson;

import java.lang.reflect.Type;

/** apk2hap 共享 stub：JsonSerializer。 */
public interface JsonSerializer<T> {

    JsonElement serialize(T src, Type typeOfSrc, JsonSerializationContext context);
}
