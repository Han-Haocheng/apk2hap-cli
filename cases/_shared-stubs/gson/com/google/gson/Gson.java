package com.google.gson;

import com.google.gson.internal.LazilyParsedNumber;
import com.google.gson.internal.LinkedTreeMap;
import com.google.gson.reflect.TypeToken;
import com.google.gson.reflect.TypeTokens;
import com.google.gson.stream.JsonWriter;
import java.io.IOException;
import java.io.Reader;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * apk2hap 共享 stub：Gson。
 *
 * 支持：toJson/fromJson（String / Reader / JsonElement / Type / Class / Appendable / JsonWriter）、
 *       registerTypeAdapter 注册的 JsonSerializer / JsonDeserializer（按 Type 精确命中）、
 *       setObjectToNumberStrategy 的四种策略（只作用于 Object/Map 反序列化）、
 *       setStrictness 三档、setPrettyPrinting、disableHtmlEscaping、@SerializedName、POJO 反射绑定、
 *       List/Map/Enum/基础类型。
 * 不支持：泛型 TypeVariable 绑定、@JsonAdapter、@Expose、Serialization/DeserializationExclusionStrategy、
 *       字段级 TypeAdapter 注解、真实 Gson 的 adapter 工厂链与缓存。反射绑定要求 POJO 有无参构造器。
 */
public final class Gson {

    private final Map<Type, Object> typeAdapters;
    private final ToNumberPolicy numberPolicy;
    private final Strictness strictness;
    private final boolean prettyPrinting;
    private final boolean htmlEscaping;

    public Gson() {
        this(new LinkedHashMap<Type, Object>(), ToNumberPolicy.LAZILY_PARSED_NUMBER,
                Strictness.LEGACY_STRICT, false, true);
    }

    Gson(Map<Type, Object> typeAdapters, ToNumberPolicy numberPolicy, Strictness strictness,
         boolean prettyPrinting, boolean htmlEscaping) {
        this.typeAdapters = typeAdapters;
        this.numberPolicy = numberPolicy;
        this.strictness = strictness;
        this.prettyPrinting = prettyPrinting;
        this.htmlEscaping = htmlEscaping;
    }

    Map<Type, Object> copyTypeAdapters() {
        return new LinkedHashMap<Type, Object>(typeAdapters);
    }

    ToNumberPolicy getNumberPolicy() {
        return numberPolicy;
    }

    Strictness getStrictness() {
        return strictness;
    }

    boolean isPrettyPrinting() {
        return prettyPrinting;
    }

    boolean isHtmlEscaping() {
        return htmlEscaping;
    }

    public GsonBuilder newBuilder() {
        return new GsonBuilder(this);
    }

    // ------------------------------------------------------------------ 序列化

    public JsonElement toJsonTree(Object src) {
        return serialize(src, src == null ? Object.class : src.getClass());
    }

    public JsonElement toJsonTree(Object src, Type typeOfSrc) {
        return serialize(src, typeOfSrc);
    }

    public String toJson(Object src) {
        return toJson(src, src == null ? Object.class : src.getClass());
    }

    public String toJson(Object src, Type typeOfSrc) {
        JsonElement element = serialize(src, typeOfSrc);
        return prettyPrinting ? prettyPrint(element) : JsonCodec.writeCompact(element);
    }

    public String toJson(JsonElement jsonElement) {
        return JsonCodec.writeCompact(jsonElement);
    }

    public void toJson(Object src, Appendable writer) throws IOException {
        writer.append(toJson(src));
    }

    public void toJson(Object src, Type typeOfSrc, JsonWriter writer) throws IOException {
        emit(serialize(src, typeOfSrc), writer);
    }

    private JsonElement serialize(Object src, Type typeOfSrc) {
        if (src == null) return JsonNull.INSTANCE;
        if (src instanceof JsonElement) return (JsonElement) src;
        Object adapter = typeAdapters.get(typeOfSrc);
        if (adapter instanceof JsonSerializer) {
            @SuppressWarnings("unchecked")
            JsonSerializer<Object> serializer = (JsonSerializer<Object>) adapter;
            return serializer.serialize(src, typeOfSrc, new ContextSerialization(this));
        }
        if (src instanceof String || src instanceof Character) {
            return new JsonPrimitive(String.valueOf(src));
        }
        if (src instanceof Boolean) return new JsonPrimitive((Boolean) src);
        if (src instanceof Number) return new JsonPrimitive((Number) src);
        if (src instanceof Enum) return new JsonPrimitive(((Enum<?>) src).name());
        if (src instanceof Collection) {
            JsonArray array = new JsonArray();
            for (Object item : (Collection<?>) src) {
                array.add(serialize(item, item == null ? Object.class : item.getClass()));
            }
            return array;
        }
        if (src instanceof Map) {
            JsonObject object = new JsonObject();
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) src).entrySet()) {
                Object value = entry.getValue();
                object.add(String.valueOf(entry.getKey()), serialize(value, value == null ? Object.class : value.getClass()));
            }
            return object;
        }
        return serializePojo(src);
    }

    private JsonElement serializePojo(Object src) {
        JsonObject object = new JsonObject();
        for (Field field : bindableFields(src.getClass())) {
            Object value;
            try {
                value = field.get(src);
            } catch (IllegalAccessException error) {
                throw new JsonIOException("无法读取字段 " + field.getName(), error);
            }
            object.add(fieldName(field), serialize(value, field.getGenericType()));
        }
        return object;
    }

    private void emit(JsonElement element, JsonWriter writer) throws IOException {
        if (element == null || element.isJsonNull()) {
            writer.nullValue();
            return;
        }
        if (element.isJsonObject()) {
            writer.beginObject();
            for (Map.Entry<String, JsonElement> entry : element.getAsJsonObject().entrySet()) {
                writer.name(entry.getKey());
                emit(entry.getValue(), writer);
            }
            writer.endObject();
            return;
        }
        if (element.isJsonArray()) {
            writer.beginArray();
            JsonArray array = element.getAsJsonArray();
            for (int i = 0; i < array.size(); i++) {
                emit(array.get(i), writer);
            }
            writer.endArray();
            return;
        }
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        if (primitive.isString()) {
            writer.value(primitive.getAsString());
        } else if (primitive.isBoolean()) {
            writer.value(primitive.getAsBoolean());
        } else {
            writer.value(primitive.getAsNumber());
        }
    }

    static String prettyPrint(JsonElement element) {
        StringBuilder builder = new StringBuilder();
        writePretty(element, builder, 0);
        return builder.toString();
    }

    private static void writePretty(JsonElement element, StringBuilder builder, int depth) {
        if (element == null || element.isJsonNull()) {
            builder.append("null");
            return;
        }
        if (element.isJsonObject()) {
            JsonObject object = element.getAsJsonObject();
            if (object.size() == 0) {
                builder.append("{}");
                return;
            }
            builder.append('{');
            boolean first = true;
            for (Map.Entry<String, JsonElement> entry : object.entrySet()) {
                if (!first) builder.append(',');
                first = false;
                builder.append('\n');
                indent(builder, depth + 1);
                JsonCodec.writeString(entry.getKey(), builder);
                builder.append(": ");
                writePretty(entry.getValue(), builder, depth + 1);
            }
            builder.append('\n');
            indent(builder, depth);
            builder.append('}');
            return;
        }
        if (element.isJsonArray()) {
            JsonArray array = element.getAsJsonArray();
            if (array.size() == 0) {
                builder.append("[]");
                return;
            }
            builder.append('[');
            for (int i = 0; i < array.size(); i++) {
                if (i > 0) builder.append(',');
                builder.append('\n');
                indent(builder, depth + 1);
                writePretty(array.get(i), builder, depth + 1);
            }
            builder.append('\n');
            indent(builder, depth);
            builder.append(']');
            return;
        }
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        if (primitive.isString()) {
            JsonCodec.writeString(primitive.getAsString(), builder);
        } else {
            builder.append(primitive.getAsString());
        }
    }

    private static void indent(StringBuilder builder, int depth) {
        for (int i = 0; i < depth; i++) builder.append("  ");
    }

    // ------------------------------------------------------------------ 反序列化

    public <T> T fromJson(String json, Class<T> classOfT) {
        return fromJson(json, (Type) classOfT);
    }

    public <T> T fromJson(String json, Type typeOfT) {
        return deserialize(JsonCodec.parse(json, strictness), typeOfT);
    }

    public <T> T fromJson(Reader json, Type typeOfT) throws IOException {
        StringBuilder builder = new StringBuilder();
        char[] buffer = new char[4096];
        while (true) {
            int count = json.read(buffer, 0, buffer.length);
            if (count < 0) break;
            builder.append(buffer, 0, count);
        }
        return fromJson(builder.toString(), typeOfT);
    }

    public <T> T fromJson(JsonElement json, Class<T> classOfT) {
        return deserialize(json, (Type) classOfT);
    }

    public <T> T fromJson(JsonElement json, Type typeOfT) {
        return deserialize(json, typeOfT);
    }

    @SuppressWarnings("unchecked")
    <T> T deserialize(JsonElement element, Type typeOfT) {
        if (typeOfT == JsonElement.class) return (T) element;
        Object adapter = typeAdapters.get(typeOfT);
        if (adapter instanceof JsonDeserializer) {
            JsonDeserializer<Object> deserializer = (JsonDeserializer<Object>) adapter;
            return (T) deserializer.deserialize(element, typeOfT, new ContextDeserialization(this));
        }
        Class<?> raw = TypeTokens.rawType(typeOfT);
        if (element == null || element.isJsonNull()) {
            if (raw.isPrimitive()) throw new JsonParseException("null 不能赋给原始类型 " + raw.getName());
            return null;
        }
        if (raw == Object.class) return (T) convertWithPolicy(element);
        if (raw == String.class) {
            return (T) (element.isJsonPrimitive() ? element.getAsString() : element.toString());
        }
        if (raw == Boolean.class || raw == boolean.class) return (T) Boolean.valueOf(element.getAsBoolean());
        if (raw == Integer.class || raw == int.class) return (T) Integer.valueOf(element.getAsInt());
        if (raw == Long.class || raw == long.class) return (T) Long.valueOf(element.getAsLong());
        if (raw == Double.class || raw == double.class) return (T) Double.valueOf(element.getAsDouble());
        if (raw == Float.class || raw == float.class) return (T) Float.valueOf(element.getAsFloat());
        if (raw == Short.class || raw == short.class) return (T) Short.valueOf((short) element.getAsInt());
        if (raw == Byte.class || raw == byte.class) return (T) Byte.valueOf((byte) element.getAsInt());
        if (raw == Character.class || raw == char.class) {
            String text = element.getAsString();
            return (T) Character.valueOf(text.isEmpty() ? '\0' : text.charAt(0));
        }
        if (Number.class.isAssignableFrom(raw)) return (T) numberWithPolicy(element);
        if (raw.isEnum()) {
            String name = element.getAsString();
            return (T) Enum.valueOf((Class<Enum>) raw.asSubclass(Enum.class), name);
        }
        if (raw == JsonObject.class) return (T) element.getAsJsonObject();
        if (raw == JsonArray.class) return (T) element.getAsJsonArray();
        if (Collection.class.isAssignableFrom(raw)) {
            Type itemType = Object.class;
            if (typeOfT instanceof ParameterizedType) {
                itemType = ((ParameterizedType) typeOfT).getActualTypeArguments()[0];
            }
            List<Object> list = new ArrayList<Object>();
            JsonArray array = element.getAsJsonArray();
            for (int i = 0; i < array.size(); i++) {
                list.add(deserialize(array.get(i), itemType));
            }
            return (T) list;
        }
        if (Map.class.isAssignableFrom(raw)) {
            Type valueType = Object.class;
            if (typeOfT instanceof ParameterizedType) {
                Type[] arguments = ((ParameterizedType) typeOfT).getActualTypeArguments();
                if (arguments.length == 2) valueType = arguments[1];
            }
            Map<Object, Object> map = new LinkedTreeMap<Object, Object>();
            for (Map.Entry<String, JsonElement> entry : element.getAsJsonObject().entrySet()) {
                map.put(entry.getKey(), deserialize(entry.getValue(), valueType));
            }
            return (T) map;
        }
        return (T) deserializePojo(element, raw);
    }

    private Object deserializePojo(JsonElement element, Class<?> raw) {
        if (!element.isJsonObject()) throw new JsonParseException("期望 JSON 对象，实际 " + element);
        JsonObject object = element.getAsJsonObject();
        Object instance = instantiate(raw);
        for (Field field : bindableFields(raw)) {
            JsonElement value = object.get(fieldName(field));
            if (value == null) continue;
            try {
                field.set(instance, deserialize(value, field.getGenericType()));
            } catch (IllegalAccessException error) {
                throw new JsonIOException("无法写入字段 " + field.getName(), error);
            }
        }
        return instance;
    }

    private Object instantiate(Class<?> raw) {
        try {
            Constructor<?> constructor = raw.getDeclaredConstructor();
            constructor.setAccessible(true);
            return constructor.newInstance();
        } catch (NoSuchMethodException error) {
            throw new JsonParseException("共享 stub 要求 POJO 有无参构造器（或改用 registerTypeAdapter）：" + raw.getName());
        } catch (Exception error) {
            throw new JsonParseException("实例化失败：" + raw.getName(), error);
        }
    }

    private Object convertWithPolicy(JsonElement element) {
        if (element.isJsonNull()) return null;
        if (element.isJsonArray()) {
            JsonArray array = element.getAsJsonArray();
            List<Object> list = new ArrayList<Object>();
            for (int i = 0; i < array.size(); i++) list.add(convertWithPolicy(array.get(i)));
            return list;
        }
        if (element.isJsonObject()) {
            JsonObject object = element.getAsJsonObject();
            Map<String, Object> map = new LinkedTreeMap<String, Object>();
            for (Map.Entry<String, JsonElement> entry : object.entrySet()) {
                map.put(entry.getKey(), convertWithPolicy(entry.getValue()));
            }
            return map;
        }
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        if (primitive.isNumber()) return numberWithPolicy(primitive);
        if (primitive.isBoolean()) return Boolean.valueOf(primitive.getAsBoolean());
        return primitive.getAsString();
    }

    private Number numberWithPolicy(JsonElement element) {
        if (!element.isJsonPrimitive()) throw new JsonParseException("期望数字，实际 " + element);
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        String text = primitive.getAsString();
        if (numberPolicy == ToNumberPolicy.DOUBLE) return Double.valueOf(text);
        if (numberPolicy == ToNumberPolicy.BIG_DECIMAL) return new BigDecimal(text);
        if (numberPolicy == ToNumberPolicy.LAZILY_PARSED_NUMBER) return new LazilyParsedNumber(text);
        boolean integral = text.indexOf('.') < 0 && text.indexOf('e') < 0 && text.indexOf('E') < 0;
        if (!integral) return Double.valueOf(text);
        if ("NaN".equals(text) || "Infinity".equals(text) || "-Infinity".equals(text)) return Double.valueOf(text);
        return Long.valueOf(text);
    }

    private static String fieldName(Field field) {
        SerializedName annotation = field.getAnnotation(SerializedName.class);
        return annotation == null ? field.getName() : annotation.value();
    }

    private static List<Field> bindableFields(Class<?> type) {
        List<Field> fields = new ArrayList<Field>();
        for (Class<?> current = type; current != null && current != Object.class; current = current.getSuperclass()) {
            Field[] declared = current.getDeclaredFields();
            for (Field field : declared) {
                int modifiers = field.getModifiers();
                if (Modifier.isStatic(modifiers) || Modifier.isTransient(modifiers) || field.isSynthetic()) continue;
                if (field.getName().startsWith("$")) continue;
                field.setAccessible(true);
                fields.add(field);
            }
        }
        return fields;
    }

    private static final class ContextSerialization implements JsonSerializationContext {

        private final Gson gson;

        ContextSerialization(Gson gson) {
            this.gson = gson;
        }

        @Override
        public JsonElement serialize(Object src) {
            return gson.serialize(src, src == null ? Object.class : src.getClass());
        }

        @Override
        public JsonElement serialize(Object src, Type typeOfSrc) {
            return gson.serialize(src, typeOfSrc);
        }
    }

    private static final class ContextDeserialization implements JsonDeserializationContext {

        private final Gson gson;

        ContextDeserialization(Gson gson) {
            this.gson = gson;
        }

        @Override
        public <T> T deserialize(JsonElement json, Type typeOfT) throws JsonParseException {
            return gson.deserialize(json, typeOfT);
        }
    }
}
