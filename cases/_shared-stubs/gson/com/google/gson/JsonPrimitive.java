package com.google.gson;

import com.google.gson.internal.LazilyParsedNumber;

/**
 * apk2hap 共享 stub：JsonPrimitive。
 * 支持：Boolean/String/Number 三类标量；数字保留原始词法（LazilyParsedNumber）。
 * 不支持：Character 的 Gson 特殊序列化（这里按 String 处理）。
 */
public final class JsonPrimitive extends JsonElement {

    private final Object value;

    public JsonPrimitive(Boolean value) {
        this.value = value;
    }

    public JsonPrimitive(Number value) {
        this.value = value;
    }

    public JsonPrimitive(String value) {
        this.value = value;
    }

    public JsonPrimitive(Character value) {
        this.value = String.valueOf(value);
    }

    public Object rawValue() {
        return value;
    }

    @Override
    public boolean isJsonPrimitive() {
        return true;
    }

    @Override
    public JsonPrimitive getAsJsonPrimitive() {
        return this;
    }

    public boolean isBoolean() {
        return value instanceof Boolean;
    }

    public boolean isNumber() {
        return value instanceof Number;
    }

    public boolean isString() {
        return value instanceof String;
    }

    @Override
    public String getAsString() {
        return value instanceof String ? (String) value : String.valueOf(value);
    }

    @Override
    public Number getAsNumber() {
        if (value instanceof Number) {
            return (Number) value;
        }
        return new LazilyParsedNumber(String.valueOf(value));
    }

    @Override
    public boolean getAsBoolean() {
        if (value instanceof Boolean) {
            return ((Boolean) value).booleanValue();
        }
        return Boolean.parseBoolean(String.valueOf(value));
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) return true;
        if (!(other instanceof JsonPrimitive)) return false;
        JsonPrimitive that = (JsonPrimitive) other;
        return value == null ? that.value == null : value.equals(that.value);
    }

    @Override
    public int hashCode() {
        return value == null ? 0 : value.hashCode();
    }
}
