package com.google.gson;

public class JsonPrimitive extends JsonElement {
    private final Object value;

    public JsonPrimitive(Object value) { this.value = value; }

    @Override public boolean isJsonPrimitive() { return true; }
    @Override public JsonPrimitive getAsJsonPrimitive() { return this; }

    public boolean isString() { return value instanceof String; }
    public boolean isBoolean() { return value instanceof Boolean; }
    public boolean isNumber() { return value instanceof Number; }
    @Override public String getAsString() { return value == null ? "null" : String.valueOf(value); }
    public Number getAsNumber() { return value instanceof Number ? (Number) value : Double.valueOf(getAsString()); }

    public boolean getAsBoolean() {
        if (value instanceof Boolean) return ((Boolean) value).booleanValue();
        return Boolean.parseBoolean(String.valueOf(value));
    }

    @Override public String toString() {
        return value instanceof String ? "\"" + value + "\"" : String.valueOf(value);
    }
}
