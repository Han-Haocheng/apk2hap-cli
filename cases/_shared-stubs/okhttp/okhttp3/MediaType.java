package okhttp3;

/**
 * apk2hap 共享 stub：MediaType。
 * 支持：get/parse（type/subtype 与 charset 参数），toString 归一化重建。
 * 不支持：真实 OkHttp 的参数校验细节与 quoted-string 解析。
 */
public final class MediaType {

    private final String type;
    private final String subtype;
    private final String charset;

    private MediaType(String type, String subtype, String charset) {
        this.type = type;
        this.subtype = subtype;
        this.charset = charset;
    }

    public static MediaType get(String value) {
        MediaType parsed = parse(value);
        if (parsed == null) throw new IllegalArgumentException("Invalid media type: " + value);
        return parsed;
    }

    public static MediaType parse(String value) {
        if (value == null) return null;
        String[] parts = value.split(";");
        String base = parts[0].trim();
        int slash = base.indexOf('/');
        if (slash <= 0 || slash == base.length() - 1) return null;
        String type = base.substring(0, slash).trim();
        String subtype = base.substring(slash + 1).trim();
        String charset = null;
        for (int i = 1; i < parts.length; i++) {
            String parameter = parts[i].trim();
            int equals = parameter.indexOf('=');
            if (equals <= 0) continue;
            if ("charset".equalsIgnoreCase(parameter.substring(0, equals).trim())) {
                charset = parameter.substring(equals + 1).trim();
            }
        }
        return new MediaType(type, subtype, charset);
    }

    public String type() {
        return type;
    }

    public String subtype() {
        return subtype;
    }

    public String charset() {
        return charset;
    }

    @Override
    public String toString() {
        return charset == null ? type + "/" + subtype : type + "/" + subtype + "; charset=" + charset;
    }
}
