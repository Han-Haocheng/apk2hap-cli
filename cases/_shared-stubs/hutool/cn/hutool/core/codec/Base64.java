package cn.hutool.core.codec;

/**
 * apk2hap 共享 stub：cn.hutool.core.codec.Base64。
 * 语义投影（hutool 5.8 的宽容解码）：
 *  - 忽略空白字符；
 *  - 缺省 '=' 填充可解码（长度 %4 == 2/3 自动补足，%4 == 1 视为非法）；
 *  - acceptUrlSafe=true 时接受 '-' 与 '_'（URL-safe 变体）；
 *  - 其它非法字符抛 IllegalArgumentException。
 * 不支持：MIME 分行、Base64Encoder/Base64Decoder 的回调式读写。
 */
public final class Base64 {

    private static final char[] TABLE =
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();
    private static final int[] LOOKUP = new int[256];

    static {
        for (int i = 0; i < LOOKUP.length; i++) LOOKUP[i] = -1;
        for (int i = 0; i < TABLE.length; i++) LOOKUP[TABLE[i]] = i;
    }

    private Base64() {
    }

    public static byte[] decode(CharSequence source) {
        return decode(source == null ? null : source.toString(), true);
    }

    public static byte[] decode(String source) {
        return decode(source, true);
    }

    public static byte[] decode(String source, boolean acceptUrlSafe) {
        if (source == null) return new byte[0];
        int[] symbols = new int[source.length()];
        int count = 0;
        boolean paddingSeen = false;
        for (int i = 0; i < source.length(); i++) {
            char c = source.charAt(i);
            if (Character.isWhitespace(c)) continue;
            if (c == '=') {
                paddingSeen = true;
                continue;
            }
            if (paddingSeen) throw new IllegalArgumentException("Illegal base64 padding at " + i);
            int value;
            if (c < 256) {
                value = LOOKUP[c];
            } else {
                value = -1;
            }
            if (value < 0 && acceptUrlSafe) {
                if (c == '-') value = 62;
                if (c == '_') value = 63;
            }
            if (value < 0) throw new IllegalArgumentException("Illegal base64 character: " + c);
            symbols[count++] = value;
        }
        int remainder = count % 4;
        if (remainder == 1) throw new IllegalArgumentException("Invalid base64 length: " + count);
        int byteCount = (count / 4) * 3 + (remainder == 0 ? 0 : remainder - 1);
        byte[] result = new byte[byteCount];
        int at = 0;
        for (int i = 0; i + 3 < count; i += 4) {
            int block = (symbols[i] << 18) | (symbols[i + 1] << 12) | (symbols[i + 2] << 6) | symbols[i + 3];
            result[at++] = (byte) ((block >> 16) & 0xFF);
            result[at++] = (byte) ((block >> 8) & 0xFF);
            result[at++] = (byte) (block & 0xFF);
        }
        int tail = count - (count / 4) * 4;
        if (tail >= 2) {
            int base = (count / 4) * 4;
            int block = (symbols[base] << 18) | (symbols[base + 1] << 12);
            if (tail == 3) block |= symbols[base + 2] << 6;
            result[at++] = (byte) ((block >> 16) & 0xFF);
            if (tail == 3) result[at++] = (byte) ((block >> 8) & 0xFF);
        }
        return result;
    }

    public static String encode(CharSequence source) {
        return source == null ? "" : encode(source.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    public static String encode(byte[] data) {
        if (data == null || data.length == 0) return "";
        StringBuilder builder = new StringBuilder(((data.length + 2) / 3) * 4);
        for (int i = 0; i < data.length; i += 3) {
            int remaining = data.length - i;
            int block = (data[i] & 0xFF) << 16;
            if (remaining > 1) block |= (data[i + 1] & 0xFF) << 8;
            if (remaining > 2) block |= data[i + 2] & 0xFF;
            builder.append(TABLE[(block >> 18) & 0x3F]);
            builder.append(TABLE[(block >> 12) & 0x3F]);
            builder.append(remaining > 1 ? TABLE[(block >> 6) & 0x3F] : '=');
            builder.append(remaining > 2 ? TABLE[block & 0x3F] : '=');
        }
        return builder.toString();
    }
}
