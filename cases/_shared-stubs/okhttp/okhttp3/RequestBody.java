package okhttp3;

import java.io.IOException;
import java.io.UnsupportedEncodingException;

/**
 * apk2hap 共享 stub：RequestBody（只承载字节，不写 socket）。
 * 支持：create(MediaType, String|byte[])、contentType/contentLength、toString 摘要。
 * 不支持：create(MediaType, File)、writeTo(BufferedSink)、duplex/分块编码。
 */
public class RequestBody {

    private final MediaType contentType;
    private final byte[] bytes;

    protected RequestBody(MediaType contentType, byte[] bytes) {
        this.contentType = contentType;
        this.bytes = bytes;
    }

    public static RequestBody create(MediaType contentType, String content) {
        byte[] data;
        try {
            data = content == null ? new byte[0] : content.getBytes("UTF-8");
        } catch (UnsupportedEncodingException error) {
            throw new IllegalStateException(error);
        }
        return new RequestBody(contentType, data);
    }

    public static RequestBody create(MediaType contentType, byte[] content) {
        return new RequestBody(contentType, content == null ? new byte[0] : content.clone());
    }

    public MediaType contentType() {
        return contentType;
    }

    public long contentLength() {
        return bytes.length;
    }

    public byte[] bytes() {
        return bytes.clone();
    }

    public void writeTo(byte[] target, int offset) throws IOException {
        if (offset + bytes.length > target.length) throw new IOException("target too small");
        System.arraycopy(bytes, 0, target, offset, bytes.length);
    }

    @Override
    public String toString() {
        return "RequestBody{" + (contentType == null ? "null" : contentType.toString()) + ", " + bytes.length + " bytes}";
    }
}
