package com.google.gson;

import com.google.gson.internal.LinkedTreeMap;
import java.util.Map;
import java.util.Set;

/**
 * apk2hap 共享 stub：JsonObject。
 * 支持：add/addProperty/get/has/remove/entrySet/keySet/size，键序 = 插入序（LinkedTreeMap）。
 * 不支持：Gson 的 JsonObject.deepCopy()、asMap() 视图。
 */
public final class JsonObject extends JsonElement implements Iterable<Map.Entry<String, JsonElement>> {

    private final LinkedTreeMap<String, JsonElement> members = new LinkedTreeMap<String, JsonElement>();

    @Override
    public boolean isJsonObject() {
        return true;
    }

    @Override
    public JsonObject getAsJsonObject() {
        return this;
    }

    public void add(String property, JsonElement value) {
        members.put(property, value == null ? JsonNull.INSTANCE : value);
    }

    public void addProperty(String property, String value) {
        add(property, value == null ? JsonNull.INSTANCE : new JsonPrimitive(value));
    }

    public void addProperty(String property, Number value) {
        add(property, value == null ? JsonNull.INSTANCE : new JsonPrimitive(value));
    }

    public void addProperty(String property, Boolean value) {
        add(property, value == null ? JsonNull.INSTANCE : new JsonPrimitive(value));
    }

    public JsonElement get(String memberName) {
        return members.get(memberName);
    }

    public JsonElement remove(String property) {
        return members.remove(property);
    }

    public boolean has(String memberName) {
        return members.containsKey(memberName);
    }

    public Set<Map.Entry<String, JsonElement>> entrySet() {
        return members.entrySet();
    }

    public Set<String> keySet() {
        return members.keySet();
    }

    public int size() {
        return members.size();
    }

    @Override
    public java.util.Iterator<Map.Entry<String, JsonElement>> iterator() {
        return members.entrySet().iterator();
    }
}
