package com.google.gson;

/**
 * apk2hap 共享 stub：JsonElement（JSON 树基类）。
 * 支持：类型判定、getAsXxx、toString() 压平序列化（键序 = 插入序）。
 * 不支持：deepCopy/流式引用、JsonReader 绑定；也不含 Gson 的懒解析缓存。
 */
public abstract class JsonElement {

    public boolean isJsonArray() {
        return false;
    }

    public boolean isJsonObject() {
        return false;
    }

    public boolean isJsonPrimitive() {
        return false;
    }

    public boolean isJsonNull() {
        return false;
    }

    public JsonArray getAsJsonArray() {
        throw new IllegalStateException("Not a JSON Array: " + this);
    }

    public JsonObject getAsJsonObject() {
        throw new IllegalStateException("Not a JSON Object: " + this);
    }

    public JsonPrimitive getAsJsonPrimitive() {
        throw new IllegalStateException("Not a JSON Primitive: " + this);
    }

    public String getAsString() {
        throw new UnsupportedOperationException(getClass().getSimpleName());
    }

    public Number getAsNumber() {
        throw new UnsupportedOperationException(getClass().getSimpleName());
    }

    public boolean getAsBoolean() {
        throw new UnsupportedOperationException(getClass().getSimpleName());
    }

    public int getAsInt() {
        return getAsNumber().intValue();
    }

    public long getAsLong() {
        return getAsNumber().longValue();
    }

    public double getAsDouble() {
        return getAsNumber().doubleValue();
    }

    public float getAsFloat() {
        return getAsNumber().floatValue();
    }

    /** Gson 语义：toString() 永远输出压平 JSON，与因此与 prettyPrinting 无关。 */
    @Override
    public String toString() {
        return JsonCodec.writeCompact(this);
    }
}
