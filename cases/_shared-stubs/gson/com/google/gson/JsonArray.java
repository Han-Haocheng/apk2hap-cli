package com.google.gson;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * apk2hap 共享 stub：JsonArray。
 * 支持：add/get/size/迭代，顺序 = 插入序。
 * 不支持：Gson 的 deepCopy()。
 */
public final class JsonArray extends JsonElement implements Iterable<JsonElement> {

    private final List<JsonElement> elements = new ArrayList<JsonElement>();

    @Override
    public boolean isJsonArray() {
        return true;
    }

    @Override
    public JsonArray getAsJsonArray() {
        return this;
    }

    public void add(JsonElement element) {
        elements.add(element == null ? JsonNull.INSTANCE : element);
    }

    public void add(Boolean value) {
        elements.add(value == null ? JsonNull.INSTANCE : new JsonPrimitive(value));
    }

    public void add(Number value) {
        elements.add(value == null ? JsonNull.INSTANCE : new JsonPrimitive(value));
    }

    public void add(String value) {
        elements.add(value == null ? JsonNull.INSTANCE : new JsonPrimitive(value));
    }

    public JsonElement get(int index) {
        return elements.get(index);
    }

    public int size() {
        return elements.size();
    }

    @Override
    public Iterator<JsonElement> iterator() {
        return elements.iterator();
    }
}
