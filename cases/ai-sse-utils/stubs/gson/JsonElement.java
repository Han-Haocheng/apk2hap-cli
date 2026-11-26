package com.google.gson;

public class JsonElement {
    public boolean isJsonNull() { return false; }
    public boolean isJsonObject() { return false; }
    public boolean isJsonArray() { return false; }
    public boolean isJsonPrimitive() { return false; }
    public JsonObject getAsJsonObject() { throw new JsonSyntaxException("Not a JSON Object"); }
    public JsonArray getAsJsonArray() { throw new JsonSyntaxException("Not a JSON Array"); }
    public JsonPrimitive getAsJsonPrimitive() { throw new JsonSyntaxException("Not a JSON Primitive"); }
    public String getAsString() { throw new JsonSyntaxException("Not a JSON String"); }
}
