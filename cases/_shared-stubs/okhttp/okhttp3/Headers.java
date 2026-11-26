package okhttp3;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * apk2hap 共享 stub：Headers。
 * 支持：of(String...)、Builder、大小写不敏感 get/values、names、size/name/value、toMultimap。
 * 不支持：真实 OkHttp 的 addLenient 与 HTTP/2 伪头校验。
 */
public final class Headers {

    private final List<String> names;
    private final List<String> values;

    private Headers(List<String> names, List<String> values) {
        this.names = names;
        this.values = values;
    }

    public static Headers of(String... namesAndValues) {
        if (namesAndValues == null) throw new NullPointerException("namesAndValues == null");
        if (namesAndValues.length % 2 != 0) throw new IllegalArgumentException("Expected alternating names/values");
        List<String> names = new ArrayList<String>();
        List<String> values = new ArrayList<String>();
        for (int i = 0; i < namesAndValues.length; i += 2) {
            if (namesAndValues[i] == null) throw new NullPointerException("name == null");
            names.add(namesAndValues[i]);
            values.add(namesAndValues[i + 1] == null ? "" : namesAndValues[i + 1]);
        }
        return new Headers(names, values);
    }

    public String get(String name) {
        for (int i = names.size() - 1; i >= 0; i--) {
            if (names.get(i).equalsIgnoreCase(name)) return values.get(i);
        }
        return null;
    }

    public List<String> values(String name) {
        List<String> result = new ArrayList<String>();
        for (int i = 0; i < names.size(); i++) {
            if (names.get(i).equalsIgnoreCase(name)) result.add(values.get(i));
        }
        return result;
    }

    public Set<String> names() {
        Set<String> result = new LinkedHashSet<String>();
        for (String name : names) result.add(name);
        return result;
    }

    public int size() {
        return names.size();
    }

    public String name(int index) {
        return names.get(index);
    }

    public String value(int index) {
        return values.get(index);
    }

    public Map<String, List<String>> toMultimap() {
        Map<String, List<String>> result = new LinkedHashMap<String, List<String>>();
        for (int i = 0; i < names.size(); i++) {
            String key = names.get(i).toLowerCase();
            List<String> list = result.get(key);
            if (list == null) {
                list = new ArrayList<String>();
                result.put(key, list);
            }
            list.add(values.get(i));
        }
        return result;
    }

    public Builder newBuilder() {
        Builder builder = new Builder();
        builder.names.addAll(names);
        builder.values.addAll(values);
        return builder;
    }

    @Override
    public String toString() {
        StringBuilder builder = new StringBuilder();
        for (int i = 0; i < names.size(); i++) {
            builder.append(names.get(i)).append(": ").append(values.get(i)).append('\n');
        }
        return builder.toString();
    }

    public static final class Builder {

        private final List<String> names = new ArrayList<String>();
        private final List<String> values = new ArrayList<String>();

        public Builder add(String name, String value) {
            if (name == null) throw new NullPointerException("name == null");
            names.add(name);
            values.add(value == null ? "" : value);
            return this;
        }

        public Builder set(String name, String value) {
            removeAll(name);
            return add(name, value);
        }

        public Builder removeAll(String name) {
            for (int i = names.size() - 1; i >= 0; i--) {
                if (names.get(i).equalsIgnoreCase(name)) {
                    names.remove(i);
                    values.remove(i);
                }
            }
            return this;
        }

        public Headers build() {
            return new Headers(new ArrayList<String>(names), new ArrayList<String>(values));
        }
    }
}
