package okhttp3;

import java.io.Closeable;
import java.io.UnsupportedEncodingException;

/**
 * apk2hap 共享 stub：ResponseBody（内存字节，无流式读）。
 * 支持：create(MediaType, String|byte[])、string/bytes/contentType/contentLength/close。
 * 不支持：source()/byteStream() 的流式重复读、gzip 透明解压。
 */
public class ResponseBody implements Closeable {

    private final MediaType contentType;
    private final byte[] bytes;
    private boolean closed;

    protected ResponseBody(MediaType contentType, byte[] bytes) {
        this.contentType = contentType;
        this.bytes = bytes;
    }

    public static ResponseBody create(MediaType contentType, String content) {
        try {
            return new ResponseBody(contentType, content == null ? new byte[0] : content.getBytes("UTF-8"));
        } catch (UnsupportedEncodingException error) {
            throw new IllegalStateException(error);
        }
    }

    public static ResponseBody create(MediaType contentType, byte[] content) {
        return new ResponseBody(contentType, content == null ? new byte[0] : content.clone());
    }

    public MediaType contentType() {
        return contentType;
    }

    public long contentLength() {
        return bytes.length;
    }

    public String string() {
        try {
            return new String(bytes, "UTF-8");
        } catch (UnsupportedEncodingException error) {
            throw new IllegalStateException(error);
        }
    }

    public byte[] bytes() {
        return bytes.clone();
    }

    @Override
    public void close() {
        closed = true;
    }

    public boolean isClosed() {
        return closed;
    }
}
