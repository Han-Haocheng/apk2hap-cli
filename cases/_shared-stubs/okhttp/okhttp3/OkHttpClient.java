package okhttp3;

import java.util.concurrent.TimeUnit;

/**
 * apk2hap 共享 stub：OkHttpClient（只发请求到 FakeNetwork，不建连接）。
 * 支持：newCall、Builder（超时/重定向等开关仅记录，不生效）。
 * 不支持：真实 TCP/TLS、连接池、拦截器、Dispatcher 异步。
 */
public final class OkHttpClient {

    private final long connectTimeoutMs;
    private final long readTimeoutMs;
    private final boolean followRedirects;

    public OkHttpClient() {
        this(new Builder());
    }

    private OkHttpClient(Builder builder) {
        this.connectTimeoutMs = builder.connectTimeoutMs;
        this.readTimeoutMs = builder.readTimeoutMs;
        this.followRedirects = builder.followRedirects;
    }

    public Call newCall(Request request) {
        if (request == null) throw new NullPointerException("request == null");
        return new Call(this, request);
    }

    public long connectTimeoutMs() {
        return connectTimeoutMs;
    }

    public long readTimeoutMs() {
        return readTimeoutMs;
    }

    public boolean followRedirects() {
        return followRedirects;
    }

    public Builder newBuilder() {
        return new Builder(this);
    }

    public static final class Builder {

        private long connectTimeoutMs = 10000L;
        private long readTimeoutMs = 10000L;
        private boolean followRedirects = true;

        public Builder() {
        }

        Builder(OkHttpClient client) {
            this.connectTimeoutMs = client.connectTimeoutMs;
            this.readTimeoutMs = client.readTimeoutMs;
            this.followRedirects = client.followRedirects;
        }

        public Builder connectTimeout(long timeout, TimeUnit unit) {
            this.connectTimeoutMs = unit.toMillis(timeout);
            return this;
        }

        public Builder readTimeout(long timeout, TimeUnit unit) {
            this.readTimeoutMs = unit.toMillis(timeout);
            return this;
        }

        public Builder writeTimeout(long timeout, TimeUnit unit) {
            return this;
        }

        public Builder retryOnConnectionFailure(boolean retryOnConnectionFailure) {
            return this;
        }

        public Builder followRedirects(boolean followRedirects) {
            this.followRedirects = followRedirects;
            return this;
        }

        public OkHttpClient build() {
            return new OkHttpClient(this);
        }
    }
}
