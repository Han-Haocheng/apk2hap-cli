import {
  Headers,
  MediaType,
  OkHttpClient,
  PROTOCOL_HTTP_1_1,
  RequestBuilder,
  Response,
  ResponseBody,
  ResponseBuilder,
  StrResponse,
  addHeaders,
  decompressedBody,
  encodingDetect,
  getWithEncodedQuery,
  getWithQueryMap,
  newCallResponse,
  newCallResponseBody,
  postFormMap,
  postFormString,
  postJson,
  postMultipart,
  responseBodyText,
  setZipReader,
  utf8Bytes,
} from "./okHttpUtils.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

// ---- stored（不压缩）zip 夹具 + 读取器：真实 deflate 解压由 JVM 侧 ZipInputStream 证明 ----
function le16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function le32(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
}

function storedZip(name: string, payload: Uint8Array): Uint8Array {
  const nameBytes = utf8Bytes(name);
  const out = new Uint8Array(30 + nameBytes.length + payload.length);
  out[0] = 0x50;
  out[1] = 0x4b;
  out[2] = 0x03;
  out[3] = 0x04;
  out[4] = 20;
  out[26] = nameBytes.length;
  out[27] = 0;
  out[28] = 0;
  out[29] = 0;
  out[18] = payload.length & 0xff;
  out[19] = (payload.length >> 8) & 0xff;
  out[20] = (payload.length >> 16) & 0xff;
  out[21] = (payload.length >> 24) & 0xff;
  out[22] = payload.length & 0xff;
  out[23] = (payload.length >> 8) & 0xff;
  out[24] = (payload.length >> 16) & 0xff;
  out[25] = (payload.length >> 24) & 0xff;
  out.set(nameBytes, 30);
  out.set(payload, 30 + nameBytes.length);
  return out;
}

function readStoredZip(bytes: Uint8Array): Uint8Array {
  const size = le32(bytes, 18);
  const nameLen = le16(bytes, 26);
  const extraLen = le16(bytes, 28);
  const start = 30 + nameLen + extraLen;
  return bytes.slice(start, start + size);
}

setZipReader(readStoredZip);

// 预编码的 GBK 字节（"中文正文" / "中文检测"）：TS/Node 只有 UTF-8 编码器，解码交给 TextDecoder
const GBK_ZHONGWEN_ZHENGWEN = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xd5, 0xfd, 0xce, 0xc4]);
const GBK_ZHONGWEN_JIANCE = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xbc, 0xec, 0xb2, 0xe2]);

function bodyOf(text: string, type: string | null): ResponseBody {
  return new ResponseBody(utf8Bytes(text), type === null ? null : new MediaType(type));
}

function bodyOfBytes(bytes: Uint8Array, type: string | null): ResponseBody {
  return new ResponseBody(bytes, type === null ? null : new MediaType(type));
}

function responseOf(code: number, text: string, type = "text/plain"): Response {
  return new ResponseBuilder()
    .code(code)
    .message(code >= 200 && code <= 299 ? "OK" : "ERR")
    .protocol(PROTOCOL_HTTP_1_1)
    .request(new RequestBuilder().urlString("http://example.com/api").build())
    .headers(Headers.of([["X-Test", "h1"]]))
    .body(new ResponseBody(utf8Bytes(text), new MediaType(type)))
    .build();
}

function buildRequest(block: (builder: RequestBuilder) => void): RequestBuilder {
  const builder = new RequestBuilder();
  block(builder);
  return builder;
}

async function main(): Promise<void> {
  // s1
  encodingDetect.detectedEncode = "UTF-8";
  push("s1_text_explicit", ["value=" + responseBodyText(bodyOf("中文正文", "text/html"), "UTF-8")]);

  // s2
  push("s2_text_content_type", ["value=" + responseBodyText(bodyOfBytes(GBK_ZHONGWEN_ZHENGWEN, "text/html; charset=GBK"), null)]);

  // s3
  const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf]);
  const withBom = new Uint8Array(3 + "hello".length);
  withBom.set(bomBytes, 0);
  withBom.set(utf8Bytes("hello"), 3);
  push("s3_text_bom", ["value=" + responseBodyText(new ResponseBody(withBom, null), null)]);

  // s4
  encodingDetect.detectedEncode = "GBK";
  push("s4_text_detected", ["value=" + responseBodyText(bodyOfBytes(GBK_ZHONGWEN_JIANCE, null), null)]);

  // s5
  const zipBody = new ResponseBody(storedZip("a.txt", utf8Bytes("zip-payload")), new MediaType("application/zip"));
  const unzipped = decompressedBody(zipBody);
  push("s5_decompress_zip", ["content=" + new TextDecoder("utf-8").decode(unzipped.bytes()) + "|same=" + String(unzipped === zipBody)]);

  // s6
  const plain = bodyOf("plain", "text/plain");
  const notUnzipped = decompressedBody(plain);
  push("s6_decompress_plain", ["same=" + String(notUnzipped === plain)]);

  // s7
  const headersRequest = buildRequest((builder: RequestBuilder): void => {
    builder.urlString("http://a/b");
    addHeaders(builder, new Map<string, string>([["X-1", "v1"], ["X-2", "v2"]]));
  }).build();
  push("s7_add_headers", ["headers=" + headersRequest.headers.toString()]);

  // s8
  const q1 = buildRequest((builder: RequestBuilder): void => {
    getWithQueryMap(builder, "http://a/b", new Map<string, string>([["q", "1"], ["r", "2"]]), false);
  }).build();
  const q2 = buildRequest((builder: RequestBuilder): void => {
    getWithQueryMap(builder, "http://a/b", new Map<string, string>([["q", "1"]]), true);
  }).build();
  push("s8_get_query", ["plain=" + q1.url.toString() + "|encoded=" + q2.url.toString()]);

  // s9
  const q3 = buildRequest((builder: RequestBuilder): void => {
    getWithEncodedQuery(builder, "http://a/b", "x=1&y=2");
  }).build();
  push("s9_get_encoded_query", ["url=" + q3.url.toString()]);

  // s10
  const f1 = buildRequest((builder: RequestBuilder): void => {
    postFormString(builder, "a=1&b=2");
  }).build();
  push("s10_post_form_string", ["body=" + (f1.body === null ? "null" : f1.body.describe())]);

  // s11
  const f2 = buildRequest((builder: RequestBuilder): void => {
    postFormMap(builder, new Map<string, string>([["k", "v"], ["k2", "v2"]]), false);
  }).build();
  push("s11_post_form_map", ["body=" + (f2.body === null ? "null" : f2.body.describe())]);

  // s12
  const multipartForm = new Map<string, Map<string, string> | string>();
  multipartForm.set("name", "value");
  multipartForm.set("file", new Map<string, string>([["fileName", "f.txt"], ["file", "file-content"], ["contentType", "text/plain"]]));
  const mp = buildRequest((builder: RequestBuilder): void => {
    postMultipart(builder, "multipart/form-data", multipartForm);
  }).build();
  push("s12_post_multipart", ["body=" + (mp.body === null ? "null" : mp.body.describe())]);

  // s13
  const jsonRequest = buildRequest((builder: RequestBuilder): void => {
    postJson(builder, "{\"a\":1}");
  }).build();
  push("s13_post_json", ["body=" + (jsonRequest.body === null ? "null" : jsonRequest.body.describe())]);

  // s14
  const client = new OkHttpClient();
  const first = responseOf(500, "first");
  const second = responseOf(200, "second");
  client.enqueueResponse(first);
  client.enqueueResponse(second);
  let callbacks = 0;
  const retried = await newCallResponse(client, 1, (_call): void => {
    callbacks = callbacks + 1;
  }, (builder: RequestBuilder): void => {
    builder.urlString("http://example.com/retry");
  });
  push("s14_retry", [
    "code=" + String(retried.code) + "|body=" + retried.body.string() + "|firstClosed=" + String(first.closedCount) +
      "|secondClosed=" + String(second.closedCount) + "|callbacks=" + String(callbacks) + "|calls=" + String(client.enqueuedCalls.length),
  ]);

  // s15
  const client2 = new OkHttpClient();
  client2.enqueueResponse(responseOf(503, "err"));
  const failed = await newCallResponse(client2, 0, null, (builder: RequestBuilder): void => {
    builder.urlString("http://example.com/fail");
  });
  push("s15_all_failed", ["code=" + String(failed.code) + "|successful=" + String(failed.isSuccessful)]);

  // s16
  const client3 = new OkHttpClient();
  client3.failWith = new Error("boom");
  let message = "none";
  try {
    await newCallResponse(client3, 0, null, (builder: RequestBuilder): void => {
      builder.urlString("http://example.com/io");
    });
  } catch (error) {
    message = error instanceof Error ? (error.message === "" ? "null" : error.message) : "non-error";
  }
  push("s16_await_failure", ["message=" + message + "|calls=" + String(client3.enqueuedCalls.length)]);

  // s17
  const client4 = new OkHttpClient();
  client4.enqueueResponse(responseOf(200, "payload-body"));
  const bodyText = (await newCallResponseBody(client4, 0, (builder: RequestBuilder): void => {
    builder.urlString("http://example.com/body");
  })).string();
  const client5 = new OkHttpClient();
  client5.enqueueResponse(responseOf(201, "str-body"));
  const strResponse = StrResponse.fromResponse(
    await newCallResponse(client5, 0, null, (builder: RequestBuilder): void => {
      builder.urlString("http://example.com/str");
    }),
    "str-body",
  );
  push("s17_response_body_and_str", [
    "body=" + bodyText + "|strBody=" + (strResponse.body === null ? "null" : strResponse.body) +
      "|strCode=" + String(strResponse.code()) + "|strUrl=" + strResponse.url() + "|successful=" + String(strResponse.isSuccessful()),
  ]);

  // s18
  const local = StrResponse.fromUrl("http://local/x", "local-body");
  push("s18_str_response_local", [
    "url=" + local.url() + "|body=" + (local.body === null ? "null" : local.body) + "|code=" + String(local.code()) +
      "|message=" + local.message() + "|headers=" + String(local.headers().size()) + "|successful=" + String(local.isSuccessful()),
  ]);

  process.stdout.write(JSON.stringify(scenarios));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
