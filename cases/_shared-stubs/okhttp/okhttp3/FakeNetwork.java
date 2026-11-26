package okhttp3;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * apk2hap 共享 stub：可注入的假网络。
 * 用法：FakeNetwork.script(response) 预置响应 → client.newCall(request).execute() 弹出；
 * 未预置时 execute() 抛 IOException（显式失败，不做静默透传）。
 */
public final class FakeNetwork {

    private static final ArrayDeque<Response> SCRIPTED = new ArrayDeque<Response>();
    private static final List<Request> REQUESTS = new ArrayList<Request>();

    private FakeNetwork() {
    }

    public static void script(Response response) {
        if (response == null) throw new NullPointerException("response == null");
        SCRIPTED.addLast(response);
    }

    public static void reset() {
        SCRIPTED.clear();
        REQUESTS.clear();
    }

    public static int pending() {
        return SCRIPTED.size();
    }

    public static List<Request> requests() {
        return new ArrayList<Request>(REQUESTS);
    }

    static Response take(Request request) throws IOException {
        REQUESTS.add(request);
        Response response = SCRIPTED.pollFirst();
        if (response == null) {
            throw new IOException("fake network: no scripted response for " + request.url());
        }
        return response;
    }
}
