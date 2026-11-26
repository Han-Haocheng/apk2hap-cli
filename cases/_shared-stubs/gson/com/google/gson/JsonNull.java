package com.google.gson;

/** apk2hap 共享 stub：JsonNull（单例）。 */
public final class JsonNull extends JsonElement {

    public static final JsonNull INSTANCE = new JsonNull();

    @Override
    public boolean isJsonNull() {
        return true;
    }

    @Override
    public String getAsString() {
        return "null";
    }

    @Override
    public boolean getAsBoolean() {
        return false;
    }

    @Override
    public boolean equals(Object other) {
        return this == other || other instanceof JsonNull;
    }

    @Override
    public int hashCode() {
        return JsonNull.class.hashCode();
    }
}
