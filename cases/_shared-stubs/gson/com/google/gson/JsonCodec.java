package com.google.gson;

import com.google.gson.internal.LazilyParsedNumber;
import java.util.regex.Pattern;

/**
 * apk2hap 共享 stub：JSON 词法/语法层（包内可见）。
 * 支持：对象/数组/字符串/布尔/null 解析；STRICT / LEGACY_STRICT / LENIENT 三档可观察行为；
 *       压平序列化（键序 = 插入序，数字保留原始词法）。
 * 不支持：带位置的错误行列（只给字符下标）、注释保留、unicode 代理对校验。
 */
final class JsonCodec {

    private static final Pattern STRICT_NUMBER =
            Pattern.compile("^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$");
    private static final Pattern LENIENT_NUMBER =
            Pattern.compile("^[-+]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][-+]?[0-9]+)?$");

    private final String text;
    private final Strictness strictness;
    private int pos;

    private JsonCodec(String text, Strictness strictness) {
        this.text = text;
        this.strictness = strictness;
    }

    static JsonElement parse(String text, Strictness strictness) {
        if (text == null) throw new JsonSyntaxException("JSON 文本为 null");
        JsonCodec codec = new JsonCodec(text, strictness);
        codec.skipIgnorable();
        JsonElement element = codec.readValue();
        codec.skipIgnorable();
        if (codec.pos < text.length()) {
            throw new JsonSyntaxException("Malformed JSON: unexpected token at " + codec.pos);
        }
        return element;
    }

    private JsonElement readValue() {
        if (pos >= text.length()) throw new JsonSyntaxException("End of input");
        char c = text.charAt(pos);
        if (c == '{') return readObject();
        if (c == '[') return readArray();
        if (c == '"') return new JsonPrimitive(readQuoted('"'));
        if (c == '\'') {
            if (strictness != Strictness.LENIENT) throw new JsonSyntaxException("Single quotes not allowed at " + pos);
            return new JsonPrimitive(readQuoted('\''));
        }
        return readLiteral();
    }

    private JsonObject readObject() {
        JsonObject object = new JsonObject();
        pos++;
        skipIgnorable();
        if (peek() == '}') {
            pos++;
            return object;
        }
        while (true) {
            skipIgnorable();
            String name = readName();
            skipIgnorable();
            if (peek() != ':') throw new JsonSyntaxException("Expected ':' at " + pos);
            pos++;
            skipIgnorable();
            object.add(name, readValue());
            skipIgnorable();
            char next = peek();
            if (next == '}') {
                pos++;
                return object;
            }
            if (next != ',') throw new JsonSyntaxException("Expected ',' or '}' at " + pos);
            pos++;
            skipIgnorable();
            if (peek() == '}') {
                if (strictness != Strictness.LENIENT) throw new JsonSyntaxException("Trailing ',' not allowed at " + pos);
                pos++;
                return object;
            }
        }
    }

    private JsonArray readArray() {
        JsonArray array = new JsonArray();
        pos++;
        skipIgnorable();
        if (peek() == ']') {
            pos++;
            return array;
        }
        while (true) {
            skipIgnorable();
            array.add(readValue());
            skipIgnorable();
            char next = peek();
            if (next == ']') {
                pos++;
                return array;
            }
            if (next != ',') throw new JsonSyntaxException("Expected ',' or ']' at " + pos);
            pos++;
            skipIgnorable();
            if (peek() == ']') {
                if (strictness != Strictness.LENIENT) throw new JsonSyntaxException("Trailing ',' not allowed at " + pos);
                pos++;
                return array;
            }
        }
    }

    private String readName() {
        char c = peek();
        if (c == '"') return readQuoted('"');
        if (c == '\'') {
            if (strictness != Strictness.LENIENT) throw new JsonSyntaxException("Single quoted names not allowed at " + pos);
            return readQuoted('\'');
        }
        if (strictness != Strictness.LENIENT) throw new JsonSyntaxException("Names must be quoted at " + pos);
        int start = pos;
        while (pos < text.length() && text.charAt(pos) != ':') pos++;
        String name = text.substring(start, pos).trim();
        if (name.isEmpty()) throw new JsonSyntaxException("Empty name at " + start);
        return name;
    }

    private String readQuoted(char quote) {
        int start = ++pos;
        StringBuilder builder = new StringBuilder();
        while (true) {
            if (pos >= text.length()) throw new JsonSyntaxException("Unterminated string at " + start);
            char c = text.charAt(pos++);
            if (c == quote) return builder.toString();
            if (c != '\\') {
                if (c < 0x20 && strictness != Strictness.LENIENT) {
                    throw new JsonSyntaxException("Unescaped control character at " + (pos - 1));
                }
                builder.append(c);
                continue;
            }
            if (pos >= text.length()) throw new JsonSyntaxException("Unterminated escape at " + pos);
            char esc = text.charAt(pos++);
            switch (esc) {
                case '"': builder.append('"'); break;
                case '\'': builder.append('\''); break;
                case '\\': builder.append('\\'); break;
                case '/': builder.append('/'); break;
                case 'b': builder.append('\b'); break;
                case 'f': builder.append('\f'); break;
                case 'n': builder.append('\n'); break;
                case 'r': builder.append('\r'); break;
                case 't': builder.append('\t'); break;
                case 'u':
                    if (pos + 4 > text.length()) throw new JsonSyntaxException("Truncated unicode escape at " + pos);
                    builder.append((char) Integer.parseInt(text.substring(pos, pos + 4), 16));
                    pos += 4;
                    break;
                default:
                    throw new JsonSyntaxException("Invalid escape '\\" + esc + "' at " + (pos - 2));
            }
        }
    }

    private JsonElement readLiteral() {
        int start = pos;
        while (pos < text.length()) {
            char c = text.charAt(pos);
            if (c == ',' || c == '}' || c == ']' || Character.isWhitespace(c) || c == '/' || c == ':') break;
            pos++;
        }
        String token = text.substring(start, pos);
        if (token.isEmpty()) throw new JsonSyntaxException("Unexpected token at " + start);
        if ("true".equals(token)) return new JsonPrimitive(Boolean.TRUE);
        if ("false".equals(token)) return new JsonPrimitive(Boolean.FALSE);
        if ("null".equals(token)) return JsonNull.INSTANCE;
        boolean nanLike = "NaN".equals(token) || "Infinity".equals(token) || "-Infinity".equals(token);
        if (nanLike) {
            if (strictness == Strictness.STRICT) {
                throw new JsonSyntaxException("NaN/Infinity not allowed in strict mode at " + start);
            }
            return new JsonPrimitive(new LazilyParsedNumber(token));
        }
        Pattern pattern = strictness == Strictness.LENIENT ? LENIENT_NUMBER : STRICT_NUMBER;
        if (!pattern.matcher(token).matches()) throw new JsonSyntaxException("Malformed number '" + token + "' at " + start);
        return new JsonPrimitive(new LazilyParsedNumber(token));
    }

    private char peek() {
        return pos < text.length() ? text.charAt(pos) : '\0';
    }

    private void skipIgnorable() {
        while (pos < text.length()) {
            char c = text.charAt(pos);
            if (Character.isWhitespace(c)) {
                pos++;
                continue;
            }
            if (strictness == Strictness.LENIENT && c == '/') {
                if (pos + 1 < text.length() && text.charAt(pos + 1) == '/') {
                    pos += 2;
                    while (pos < text.length() && text.charAt(pos) != '\n') pos++;
                    continue;
                }
                if (pos + 1 < text.length() && text.charAt(pos + 1) == '*') {
                    pos += 2;
                    while (pos + 1 < text.length() && !(text.charAt(pos) == '*' && text.charAt(pos + 1) == '/')) pos++;
                    pos = Math.min(text.length(), pos + 2);
                    continue;
                }
            }
            return;
        }
    }

    // ---------------------------------------------------------------- 序列化

    static String writeCompact(JsonElement element) {
        StringBuilder builder = new StringBuilder();
        writeElement(element, builder);
        return builder.toString();
    }

    private static void writeElement(JsonElement element, StringBuilder builder) {
        if (element == null || element.isJsonNull()) {
            builder.append("null");
            return;
        }
        if (element.isJsonObject()) {
            JsonObject object = element.getAsJsonObject();
            builder.append('{');
            boolean first = true;
            for (java.util.Map.Entry<String, JsonElement> entry : object.entrySet()) {
                if (!first) builder.append(',');
                first = false;
                writeString(entry.getKey(), builder);
                builder.append(':');
                writeElement(entry.getValue(), builder);
            }
            builder.append('}');
            return;
        }
        if (element.isJsonArray()) {
            JsonArray array = element.getAsJsonArray();
            builder.append('[');
            for (int i = 0; i < array.size(); i++) {
                if (i > 0) builder.append(',');
                writeElement(array.get(i), builder);
            }
            builder.append(']');
            return;
        }
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        if (primitive.isString()) {
            writeString(primitive.getAsString(), builder);
        } else if (primitive.isBoolean()) {
            builder.append(primitive.getAsBoolean() ? "true" : "false");
        } else {
            builder.append(primitive.getAsString());
        }
    }

    static String quoteString(String value) {
        StringBuilder builder = new StringBuilder();
        writeString(value, builder);
        return builder.toString();
    }

    static void writeString(String value, StringBuilder builder) {
        builder.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"': builder.append("\\\""); break;
                case '\\': builder.append("\\\\"); break;
                case '\t': builder.append("\\t"); break;
                case '\b': builder.append("\\b"); break;
                case '\n': builder.append("\\n"); break;
                case '\r': builder.append("\\r"); break;
                case '\f': builder.append("\\f"); break;
                case '<': builder.append("\\u003c"); break;
                case '>': builder.append("\\u003e"); break;
                case '&': builder.append("\\u0026"); break;
                case '=': builder.append("\\u003d"); break;
                case '\'': builder.append("\\u0027"); break;
                default:
                    if (c < 0x20 || c == 0x2028 || c == 0x2029) {
                        builder.append(String.format("\\u%04x", Integer.valueOf(c)));
                    } else {
                        builder.append(c);
                    }
            }
        }
        builder.append('"');
    }
}
