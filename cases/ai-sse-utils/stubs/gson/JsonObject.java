package com.google.gson;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

public class JsonObject extends JsonElement {
    private final Map<String, JsonElement> members = new LinkedHashMap<String, JsonElement>();

    @Override public boolean isJsonObject() { return true; }
    @Override public JsonObject getAsJsonObject() { return this; }

    public JsonObject add(String name, JsonElement value) {
        members.put(name, value);
        return this;
    }

    public JsonElement get(String name) { return members.get(name); }
    public boolean has(String name) { return members.containsKey(name); }
    public Set<Map.Entry<String, JsonElement>> entrySet() { return members.entrySet(); }
    public int size() { return members.size(); }

    @Override public String toString() {
        StringBuilder b = new StringBuilder("{");
        boolean first = true;
        for (Map.Entry<String, JsonElement> e : members.entrySet()) {
            if (!first) b.append(',');
            first = false;
            b.append('"').append(e.getKey()).append("\":").append(e.getValue());
        }
        return b.append('}').toString();
    }
}
