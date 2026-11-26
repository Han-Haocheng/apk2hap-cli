package com.google.gson;

import java.lang.reflect.Type;

/** apk2hap 共享 stub：JsonDeserializationContext。 */
public interface JsonDeserializationContext {

    <T> T deserialize(JsonElement json, Type typeOfT) throws JsonParseException;
}
