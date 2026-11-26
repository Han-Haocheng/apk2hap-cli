package com.google.gson;

import java.lang.reflect.Type;

/** apk2hap 共享 stub：JsonSerializationContext。 */
public interface JsonSerializationContext {

    JsonElement serialize(Object src);

    JsonElement serialize(Object src, Type typeOfSrc);
}
