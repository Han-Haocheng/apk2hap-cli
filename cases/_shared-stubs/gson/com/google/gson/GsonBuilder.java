package com.google.gson;

import java.lang.reflect.Type;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * apk2hap 共享 stub：GsonBuilder。
 * 支持：registerTypeAdapter(Class|Type, Object)、setObjectToNumberStrategy、setStrictness、
 *       setPrettyPrinting、disableHtmlEscaping、create、从已有 Gson 复制 newBuilder。
 * 不支持：serializeNulls/disableInnerClassSerialization/excludeFields* 等 GsonBuilder 全量开关。
 */
public final class GsonBuilder {

    private final Map<Type, Object> typeAdapters = new LinkedHashMap<Type, Object>();
    private ToNumberPolicy numberPolicy = ToNumberPolicy.LAZILY_PARSED_NUMBER;
    private Strictness strictness = Strictness.LEGACY_STRICT;
    private boolean prettyPrinting;
    private boolean htmlEscaping = true;

    public GsonBuilder() {
    }

    GsonBuilder(Gson gson) {
        this.typeAdapters.putAll(gson.copyTypeAdapters());
        this.numberPolicy = gson.getNumberPolicy();
        this.strictness = gson.getStrictness();
        this.prettyPrinting = gson.isPrettyPrinting();
        this.htmlEscaping = gson.isHtmlEscaping();
    }

    public GsonBuilder registerTypeAdapter(Type type, Object typeAdapter) {
        if (type == null) throw new NullPointerException("type == null");
        if (!(typeAdapter instanceof JsonSerializer) && !(typeAdapter instanceof JsonDeserializer)) {
            throw new IllegalArgumentException("共享 stub 只接受 JsonSerializer/JsonDeserializer：" + typeAdapter);
        }
        typeAdapters.put(type, typeAdapter);
        return this;
    }

    public GsonBuilder registerTypeAdapter(Class<?> type, Object typeAdapter) {
        return registerTypeAdapter((Type) type, typeAdapter);
    }

    public GsonBuilder setObjectToNumberStrategy(ToNumberPolicy policy) {
        if (policy == null) throw new NullPointerException("number policy == null");
        this.numberPolicy = policy;
        return this;
    }

    public GsonBuilder setStrictness(Strictness strictness) {
        if (strictness == null) throw new NullPointerException("strictness == null");
        this.strictness = strictness;
        return this;
    }

    public GsonBuilder setPrettyPrinting() {
        this.prettyPrinting = true;
        return this;
    }

    public GsonBuilder disableHtmlEscaping() {
        this.htmlEscaping = false;
        return this;
    }

    public Gson create() {
        return new Gson(new LinkedHashMap<Type, Object>(typeAdapters), numberPolicy, strictness,
                prettyPrinting, htmlEscaping);
    }
}
