package okhttp3;

/** apk2hap 共享 stub：Protocol。 */
public enum Protocol {
    HTTP_1_0("http/1.0"),
    HTTP_1_1("http/1.1"),
    SPDY_3("spdy/3.1"),
    HTTP_2("h2"),
    QUIC("quic"),
    H2_PRIOR_KNOWLEDGE("h2_prior_knowledge");

    private final String protocol;

    Protocol(String protocol) {
        this.protocol = protocol;
    }

    @Override
    public String toString() {
        return protocol;
    }
}
