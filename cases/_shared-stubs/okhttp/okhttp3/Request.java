package okhttp3;

/**
 * apk2hap 共享 stub：Request。
 * 支持：url(String|java.net.URL)、method、get/post/put/delete/patch/head、header/addHeader/removeHeader、
 *       headers()、body()、tag()。
 * 不支持：HttpUrl 类型（url() 返回 String）、CacheControl、表单 body 构造器。
 */
public final class Request {

    private final String url;
    private final String method;
    private final Headers headers;
    private final RequestBody body;
    private final Object tag;

    private Request(Builder builder) {
        this.url = builder.url;
        this.method = builder.method;
        this.headers = builder.headers.build();
        this.body = builder.body;
        this.tag = builder.tag;
    }

    public String url() {
        return url;
    }

    public String method() {
        return method;
    }

    public Headers headers() {
        return headers;
    }

    public String header(String name) {
        return headers.get(name);
    }

    public RequestBody body() {
        return body;
    }

    public Object tag() {
        return tag;
    }

    public Builder newBuilder() {
        Builder builder = new Builder();
        builder.url = url;
        builder.method = method;
        builder.headers = headers.newBuilder();
        builder.body = body;
        builder.tag = tag;
        return builder;
    }

    @Override
    public String toString() {
        return "Request{method=" + method + ", url=" + url + "}";
    }

    public static final class Builder {

        private String url;
        private String method = "GET";
        private Headers.Builder headers = new Headers.Builder();
        private RequestBody body;
        private Object tag;

        public Builder url(String url) {
            if (url == null) throw new NullPointerException("url == null");
            this.url = url;
            return this;
        }

        public Builder url(java.net.URL url) {
            if (url == null) throw new NullPointerException("url == null");
            this.url = url.toString();
            return this;
        }

        public Builder get() {
            return method("GET", null);
        }

        public Builder head() {
            return method("HEAD", null);
        }

        public Builder post(RequestBody body) {
            return method("POST", body);
        }

        public Builder put(RequestBody body) {
            return method("PUT", body);
        }

        public Builder patch(RequestBody body) {
            return method("PATCH", body);
        }

        public Builder delete() {
            return method("DELETE", null);
        }

        public Builder delete(RequestBody body) {
            return method("DELETE", body);
        }

        public Builder method(String method, RequestBody body) {
            if (method == null) throw new NullPointerException("method == null");
            if (method.isEmpty()) throw new IllegalArgumentException("method is empty");
            this.method = method;
            this.body = body;
            return this;
        }

        public Builder header(String name, String value) {
            headers.set(name, value);
            return this;
        }

        public Builder addHeader(String name, String value) {
            headers.add(name, value);
            return this;
        }

        public Builder removeHeader(String name) {
            headers.removeAll(name);
            return this;
        }

        public Builder headers(Headers headers) {
            this.headers = headers.newBuilder();
            return this;
        }

        public Builder tag(Object tag) {
            this.tag = tag;
            return this;
        }

        public Request build() {
            if (url == null) throw new IllegalStateException("url == null");
            return new Request(this);
        }
    }
}
