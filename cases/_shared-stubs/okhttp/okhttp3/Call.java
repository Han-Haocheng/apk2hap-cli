package okhttp3;

import java.io.IOException;

/**
 * apk2hap 共享 stub：Call（同步 execute）。
 * 支持：execute()、cancel()（cancel 后可观察：execute 抛 IOException("Canceled")）、isCanceled/isExecuted。
 * 不支持：enqueue/Callback 异步、超时、重试、拦截器链。
 */
public final class Call {

    private final OkHttpClient client;
    private final Request originalRequest;
    private boolean executed;
    private boolean canceled;

    Call(OkHttpClient client, Request request) {
        this.client = client;
        this.originalRequest = request;
    }

    public Request request() {
        return originalRequest;
    }

    public OkHttpClient client() {
        return client;
    }

    public Response execute() throws IOException {
        if (canceled) throw new IOException("Canceled");
        if (executed) throw new IllegalStateException("Already Executed");
        executed = true;
        Response scripted = FakeNetwork.take(originalRequest);
        return scripted.newBuilder().request(originalRequest).build();
    }

    public void cancel() {
        canceled = true;
    }

    public boolean isCanceled() {
        return canceled;
    }

    public boolean isExecuted() {
        return executed;
    }
}
