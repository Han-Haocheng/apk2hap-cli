package com.google.gson.stream;

import java.io.Closeable;
import java.io.Flushable;
import java.io.IOException;
import java.io.Writer;
import java.util.ArrayList;
import java.util.List;

/**
 * apk2hap 共享 stub：流式 JsonWriter。
 * 支持：begin/endObject、begin/endArray、name、value(String/Number/boolean)、nullValue、
 *       jsonValue、setIndent、setSerializeNulls、setHtmlSafe、close/flush。
 * 不支持：Gson 的 deferredName 严格校验细节、lenient 标志、writeDeferredName 的 HTML 安全矩阵。
 * 输出确定性：缩进固定为 setIndent 的字面值，对象内 ':' 后加一个空格（与 Gson setIndent 风格一致）。
 */
public class JsonWriter implements Closeable, Flushable {

    private final Writer out;
    private String indent;
    private boolean htmlSafe = true;
    private boolean serializeNulls = true;
    private final List<Character> kinds = new ArrayList<Character>();
    private final List<Boolean> firstFlags = new ArrayList<Boolean>();
    private boolean pendingName;
    private boolean closed;

    public JsonWriter(Writer out) {
        if (out == null) throw new NullPointerException("out == null");
        this.out = out;
    }

    public JsonWriter setIndent(String indent) {
        this.indent = indent == null || indent.isEmpty() ? null : indent;
        return this;
    }

    public JsonWriter setSerializeNulls(boolean value) {
        this.serializeNulls = value;
        return this;
    }

    public JsonWriter setHtmlSafe(boolean value) {
        this.htmlSafe = value;
        return this;
    }

    public JsonWriter beginObject() throws IOException {
        beforeValue();
        out.write('{');
        kinds.add(Character.valueOf('{'));
        firstFlags.add(Boolean.TRUE);
        return this;
    }

    public JsonWriter endObject() throws IOException {
        if (kinds.isEmpty() || kinds.get(kinds.size() - 1).charValue() != '{') {
            throw new IllegalStateException("Nesting problem: endObject");
        }
        boolean empty = firstFlags.get(firstFlags.size() - 1).booleanValue();
        kinds.remove(kinds.size() - 1);
        firstFlags.remove(firstFlags.size() - 1);
        if (!empty) newlineAndIndent();
        out.write('}');
        return this;
    }

    public JsonWriter beginArray() throws IOException {
        beforeValue();
        out.write('[');
        kinds.add(Character.valueOf('['));
        firstFlags.add(Boolean.TRUE);
        return this;
    }

    public JsonWriter endArray() throws IOException {
        if (kinds.isEmpty() || kinds.get(kinds.size() - 1).charValue() != '[') {
            throw new IllegalStateException("Nesting problem: endArray");
        }
        boolean empty = firstFlags.get(firstFlags.size() - 1).booleanValue();
        kinds.remove(kinds.size() - 1);
        firstFlags.remove(firstFlags.size() - 1);
        if (!empty) newlineAndIndent();
        out.write(']');
        return this;
    }

    public JsonWriter name(String name) throws IOException {
        if (name == null) throw new NullPointerException("name == null");
        if (kinds.isEmpty() || kinds.get(kinds.size() - 1).charValue() != '{') {
            throw new IllegalStateException("Please begin an object before writing a name.");
        }
        separator();
        out.write(quote(name));
        out.write(':');
        if (indent != null) out.write(' ');
        pendingName = true;
        return this;
    }

    public JsonWriter value(String value) throws IOException {
        if (value == null) return nullValue();
        beforeValue();
        out.write(quote(value));
        return this;
    }

    public JsonWriter value(boolean value) throws IOException {
        beforeValue();
        out.write(value ? "true" : "false");
        return this;
    }

    public JsonWriter value(Number value) throws IOException {
        if (value == null) return nullValue();
        beforeValue();
        out.write(value.toString());
        return this;
    }

    public JsonWriter nullValue() throws IOException {
        beforeValue();
        out.write("null");
        return this;
    }

    public JsonWriter jsonValue(String value) throws IOException {
        if (value == null) return nullValue();
        beforeValue();
        out.write(value);
        return this;
    }

    private void beforeValue() throws IOException {
        if (pendingName) {
            pendingName = false;
            return;
        }
        if (kinds.isEmpty()) return;
        separator();
    }

    private void separator() throws IOException {
        int index = kinds.size() - 1;
        if (!firstFlags.get(index).booleanValue()) {
            out.write(',');
        } else {
            firstFlags.set(index, Boolean.FALSE);
        }
        if (indent != null) newlineAndIndent();
    }

    private void newlineAndIndent() throws IOException {
        if (indent == null) return;
        out.write('\n');
        for (int i = 0; i < kinds.size(); i++) {
            out.write(indent);
        }
    }

    private String quote(String value) {
        StringBuilder builder = new StringBuilder();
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
                case '<': builder.append(htmlSafe ? "\\u003c" : "<"); break;
                case '>': builder.append(htmlSafe ? "\\u003e" : ">"); break;
                case '&': builder.append(htmlSafe ? "\\u0026" : "&"); break;
                case '=': builder.append(htmlSafe ? "\\u003d" : "="); break;
                case '\'': builder.append(htmlSafe ? "\\u0027" : "'"); break;
                default:
                    if (c < 0x20) {
                        builder.append(String.format("\\u%04x", Integer.valueOf(c)));
                    } else {
                        builder.append(c);
                    }
            }
        }
        return '"' + builder.toString() + '"';
    }

    @Override
    public void flush() throws IOException {
        out.flush();
    }

    @Override
    public void close() throws IOException {
        if (closed) return;
        if (!kinds.isEmpty()) throw new IOException("Incomplete document");
        closed = true;
        out.flush();
    }
}
