package okhttp3;

/**
 * apk2hap 共享 stub：Response。
 * 支持：Builder（request/protocol/code/message/header/addHeader/headers/body）、code/message/protocol/
 *       headers/body/request/isSuccessful/newBuilder。
 * 不支持：cacheResponse/networkResponse/priorResponse/handshake/timestamps、body 只能读一次的限制。
 */
public final class Response {

    private final Request request;
    private final Protocol protocol;
    private final int code;
    private final String message;
    private final Headers headers;
    private final ResponseBody body;

    private Response(Builder builder) {
        this.request = builder.request;
        this.protocol = builder.protocol;
        this.code = builder.code;
        this.message = builder.message;
        this.headers = builder.headers.build();
        this.body = builder.body;
    }

    public Request request() {
        return request;
    }

    public Protocol protocol() {
        return protocol;
    }

    public int code() {
        return code;
    }

    public String message() {
        return message;
    }

    public Headers headers() {
        return headers;
    }

    public String header(String name) {
        return headers.get(name);
    }

    public ResponseBody body() {
        return body;
    }

    public boolean isSuccessful() {
        return code >= 200 && code < 300;
    }

    public Builder newBuilder() {
        Builder builder = new Builder();
        builder.request = request;
        builder.protocol = protocol;
        builder.code = code;
        builder.message = message;
        builder.headers = headers.newBuilder();
        builder.body = body;
        return builder;
    }

    @Override
    public String toString() {
        return "Response{protocol=" + protocol + ", code=" + code + ", message=" + message + ", url="
                + (request == null ? "null" : request.url()) + "}";
    }

    public static final class Builder {

        private Request request;
        private Protocol protocol;
        private int code = -1;
        private String message;
        private Headers.Builder headers = new Headers.Builder();
        private ResponseBody body;

        public Builder request(Request request) {
            this.request = request;
            return this;
        }

        public Builder protocol(Protocol protocol) {
            this.protocol = protocol;
            return this;
        }

        public Builder code(int code) {
            this.code = code;
            return this;
        }

        public Builder message(String message) {
            this.message = message;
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

        public Builder headers(Headers headers) {
            this.headers = headers.newBuilder();
            return this;
        }

        public Builder body(ResponseBody body) {
            this.body = body;
            return this;
        }

        public Response build() {
            if (code < 0) throw new IllegalStateException("code < 0: " + code);
            return new Response(this);
        }
    }
}
