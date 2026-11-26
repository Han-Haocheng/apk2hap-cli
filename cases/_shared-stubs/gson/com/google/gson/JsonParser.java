package com.google.gson;

import java.io.IOException;
import java.io.Reader;

/** apk2hap 共享 stub：JsonParser（默认 LEGACY_STRICT）。 */
public final class JsonParser {

    private JsonParser() {
    }

    public static JsonElement parseString(String json) throws JsonSyntaxException {
        return JsonCodec.parse(json, Strictness.LEGACY_STRICT);
    }

    public static JsonElement parseReader(Reader reader) throws JsonIOException, JsonSyntaxException {
        StringBuilder builder = new StringBuilder();
        char[] buffer = new char[4096];
        try {
            while (true) {
                int count = reader.read(buffer, 0, buffer.length);
                if (count < 0) break;
                builder.append(buffer, 0, count);
            }
        } catch (IOException error) {
            throw new JsonIOException("读取 JSON 失败", error);
        }
        return parseString(builder.toString());
    }
}
