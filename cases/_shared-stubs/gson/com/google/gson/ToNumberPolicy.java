package com.google.gson;

/**
 * apk2hap 共享 stub：ToNumberPolicy（数字策略，只作用于 Object/Map 反序列化）。
 * 注意：JsonElement 树里的数字永远是 LazilyParsedNumber（与真实 Gson 一致）。
 */
public enum ToNumberPolicy {
    BIG_DECIMAL,
    LAZILY_PARSED_NUMBER,
    DOUBLE,
    LONG_OR_DOUBLE
}
