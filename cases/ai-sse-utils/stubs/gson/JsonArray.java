package com.google.gson;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

public class JsonArray extends JsonElement implements Iterable<JsonElement> {
    private final List<JsonElement> items = new ArrayList<JsonElement>();

    @Override public boolean isJsonArray() { return true; }
    @Override public JsonArray getAsJsonArray() { return this; }

    public JsonArray add(JsonElement element) {
        items.add(element);
        return this;
    }

    public int size() { return items.size(); }
    public JsonElement get(int index) { return items.get(index); }
    @Override public Iterator<JsonElement> iterator() { return items.iterator(); }

    @Override public String toString() {
        StringBuilder b = new StringBuilder("[");
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) b.append(',');
            b.append(items.get(i));
        }
        return b.append(']').toString();
    }
}
