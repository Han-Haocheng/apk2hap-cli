// 由 OkHttpUtils.kt/StrResponse.kt 逐分支转写；okhttp/okio/gson 均为边界替身的同形镜像
export function utf8Bytes(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i = i + 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6));
      out.push(0x80 | (code & 0x3f));
    } else {
      out.push(0xe0 | (code >> 12));
      out.push(0x80 | ((code >> 6) & 0x3f));
      out.push(0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

export function decodeBytes(bytes: Uint8Array, charsetName: string): string {
  return new TextDecoder(charsetName).decode(bytes);
}

export function removeUtf8Bom(bytes: Uint8Array): Uint8Array {
  const hasBom = bytes.length > 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if (!hasBom) return bytes;
  return bytes.slice(3);
}

// EncodingDetect 边界：真实实现（jsoup+icu4j）探测 HTML 编码，这里由调用方注入结果
export class EncodingDetectLike {
  detectedEncode = "UTF-8";

  getHtmlEncode(bytes: Uint8Array): string {
    return this.detectedEncode;
  }
}

export const encodingDetect: EncodingDetectLike = new EncodingDetectLike();

// 解压边界：真实实现在 JVM 侧用 ZipInputStream；ArkTS 侧应注入 @ohos.zlib
export type ZipReader = (bytes: Uint8Array) => Uint8Array;

let zipReader: ZipReader = (bytes: Uint8Array): Uint8Array => {
  throw new Error("zip reader not configured");
};

export function setZipReader(reader: ZipReader): void {
  zipReader = reader;
}

export class MediaType {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  charset(): string | null {
    const index = this.text.toLowerCase().indexOf("charset=");
    if (index < 0) return null;
    const raw = this.text.substring(index + "charset=".length);
    const name = raw.split(";")[0].trim().replace(/"/g, "");
    return name;
  }

  toString(): string {
    return this.text;
  }
}

export class Headers {
  readonly pairs: [string, string][];

  constructor(pairs: [string, string][]) {
    this.pairs = pairs;
  }

  static of(pairs: [string, string][]): Headers {
    return new Headers(pairs);
  }

  names(): string[] {
    const result: string[] = [];
    for (const pair of this.pairs) {
      if (result.indexOf(pair[0]) < 0) result.push(pair[0]);
    }
    return result;
  }

  get(name: string): string | null {
    for (const pair of this.pairs) {
      if (pair[0] === name) return pair[1];
    }
    return null;
  }

  size(): number {
    return this.pairs.length;
  }

  toString(): string {
    return this.pairs.map((pair: [string, string]): string => pair[0] + "=" + pair[1]).join(",");
  }
}

export class RequestBody {
  private readonly textValue: string | null;
  private readonly bytesValue: Uint8Array | null;
  private readonly fileValue: string | null;
  private readonly mediaTypeValue: MediaType | null;

  constructor(text: string | null, bytes: Uint8Array | null, file: string | null, mediaType: MediaType | null) {
    this.textValue = text;
    this.bytesValue = bytes;
    this.fileValue = file;
    this.mediaTypeValue = mediaType;
  }

  static fromText(text: string, mediaType: MediaType | null): RequestBody {
    return new RequestBody(text, null, null, mediaType);
  }

  static fromBytes(bytes: Uint8Array, mediaType: MediaType | null): RequestBody {
    return new RequestBody(null, bytes, null, mediaType);
  }

  static fromFile(file: string, mediaType: MediaType | null): RequestBody {
    return new RequestBody(null, null, file, mediaType);
  }

  contentType(): MediaType | null {
    return this.mediaTypeValue;
  }

  contentText(): string {
    if (this.textValue !== null) return this.textValue;
    if (this.bytesValue !== null) return decodeBytes(this.bytesValue, "utf-8");
    if (this.fileValue !== null) return this.fileValue;
    return "";
  }

  describe(): string {
    const type = this.mediaTypeValue === null ? "null" : this.mediaTypeValue.toString();
    return type + ":" + this.contentText();
  }
}

export class FormBody extends RequestBody {
  readonly encoded: boolean;

  constructor(encoded: boolean, pairs: [string, string][]) {
    super(
      pairs.map((pair: [string, string]): string => pair[0] + "=" + pair[1]).join("&"),
      null,
      null,
      new MediaType("application/x-www-form-urlencoded; charset=UTF-8"),
    );
    this.encoded = encoded;
  }
}

export class FormBodyBuilder {
  private readonly pairs: [string, string][] = [];
  private encoded = false;

  add(name: string, value: string): FormBodyBuilder {
    this.pairs.push([name, value]);
    return this;
  }

  addEncoded(name: string, value: string): FormBodyBuilder {
    this.encoded = true;
    this.pairs.push([name, value]);
    return this;
  }

  build(): FormBody {
    return new FormBody(this.encoded, this.pairs.slice());
  }
}

export type MultipartPart = { name: string; value: string; body: RequestBody | null };

export class MultipartBody extends RequestBody {
  readonly type: MediaType;
  readonly parts: MultipartPart[];

  constructor(type: MediaType, parts: MultipartPart[]) {
    super(renderMultipart(type, parts), null, null, type);
    this.type = type;
    this.parts = parts;
  }
}

function renderMultipart(type: MediaType, parts: MultipartPart[]): string {
  const bodyText = parts
    .map((part: MultipartPart): string => part.name + "/" + part.value + "/" + (part.body === null ? "text" : part.body.describe()))
    .join(";");
  return "type=" + type.toString() + ";" + bodyText;
}

export class MultipartBodyBuilder {
  private type: MediaType = new MediaType("multipart/form-data; charset=utf-8");
  private readonly parts: MultipartPart[] = [];

  setType(type: MediaType): MultipartBodyBuilder {
    this.type = type;
    return this;
  }

  addFormDataPart(name: string, value: string): MultipartBodyBuilder {
    this.parts.push({ name: name, value: value, body: null });
    return this;
  }

  addFormDataPartWithBody(name: string, fileName: string, body: RequestBody): MultipartBodyBuilder {
    this.parts.push({ name: name, value: fileName, body: body });
    return this;
  }

  build(): MultipartBody {
    return new MultipartBody(this.type, this.parts.slice());
  }
}

export class HttpUrl {
  readonly value: string;
  readonly queryPairs: [string, string][];

  constructor(value: string, queryPairs: [string, string][]) {
    this.value = value;
    this.queryPairs = queryPairs;
  }

  static fromString(value: string): HttpUrl {
    return new HttpUrl(value, []);
  }

  queryParameter(name: string): string | null {
    for (const pair of this.queryPairs) {
      if (pair[0] === name) return pair[1];
    }
    return null;
  }

  newBuilder(): HttpUrlBuilder {
    return new HttpUrlBuilder(this);
  }

  toString(): string {
    if (this.queryPairs.length === 0) return this.value;
    const query = this.queryPairs.map((pair: [string, string]): string => pair[0] + "=" + pair[1]).join("&");
    return this.value + "?" + query;
  }
}

export class HttpUrlBuilder {
  private readonly base: HttpUrl;
  private readonly pairs: [string, string][] = [];
  private explicitQuery: string | null = null;

  constructor(base: HttpUrl) {
    this.base = base;
  }

  addQueryParameter(name: string, value: string | null): HttpUrlBuilder {
    this.pairs.push([name, value === null ? "" : value]);
    return this;
  }

  addEncodedQueryParameter(name: string, value: string | null): HttpUrlBuilder {
    this.pairs.push([name, "enc:" + (value === null ? "" : value)]);
    return this;
  }

  encodedQuery(query: string | null): HttpUrlBuilder {
    this.explicitQuery = query;
    return this;
  }

  build(): HttpUrl {
    if (this.explicitQuery !== null) {
      return new HttpUrl(this.base.toString() + "?" + this.explicitQuery, []);
    }
    return new HttpUrl(this.base.toString(), this.pairs.slice());
  }
}

export class Request {
  readonly url: HttpUrl;
  readonly headers: Headers;
  readonly body: RequestBody | null;

  constructor(url: HttpUrl, headers: Headers, body: RequestBody | null) {
    this.url = url;
    this.headers = headers;
    this.body = body;
  }
}

export class RequestBuilder {
  private urlValue: HttpUrl | null = null;
  private readonly headerPairs: [string, string][] = [];
  private baseHeaders: Headers = new Headers([]);
  private bodyValue: RequestBody | null = null;

  url(url: HttpUrl): RequestBuilder {
    this.urlValue = url;
    return this;
  }

  urlString(url: string): RequestBuilder {
    this.urlValue = HttpUrl.fromString(url);
    return this;
  }

  addHeader(name: string, value: string): RequestBuilder {
    this.headerPairs.push([name, value]);
    return this;
  }

  headers(headers: Headers): RequestBuilder {
    this.baseHeaders = headers;
    return this;
  }

  post(body: RequestBody): RequestBuilder {
    this.bodyValue = body;
    return this;
  }

  build(): Request {
    const current = this.urlValue === null ? HttpUrl.fromString("http://localhost/") : this.urlValue;
    return new Request(current, new Headers(this.baseHeaders.pairs.concat(this.headerPairs)), this.bodyValue);
  }
}

export class ResponseBody {
  private readonly bytesValue: Uint8Array;
  private readonly typeValue: MediaType | null;

  constructor(bytes: Uint8Array, contentType: MediaType | null) {
    this.bytesValue = bytes;
    this.typeValue = contentType;
  }

  bytes(): Uint8Array {
    return this.bytesValue;
  }

  contentType(): MediaType | null {
    return this.typeValue;
  }

  string(): string {
    return decodeBytes(this.bytesValue, "utf-8");
  }

  close(): void {
  }
}

export const PROTOCOL_HTTP_1_1 = "HTTP_1_1";

export class Response {
  readonly request: Request;
  readonly protocol: string;
  readonly code: number;
  readonly message: string;
  readonly headers: Headers;
  readonly body: ResponseBody;
  private closed = 0;

  constructor(request: Request, protocol: string, code: number, message: string, headers: Headers, body: ResponseBody) {
    this.request = request;
    this.protocol = protocol;
    this.code = code;
    this.message = message;
    this.headers = headers;
    this.body = body;
  }

  get closedCount(): number {
    return this.closed;
  }

  get isSuccessful(): boolean {
    return this.code >= 200 && this.code <= 299;
  }

  close(): void {
    this.closed = this.closed + 1;
    this.body.close();
  }
}

export class ResponseBuilder {
  private requestValue: Request | null = null;
  private protocolValue = PROTOCOL_HTTP_1_1;
  private codeValue = 200;
  private messageValue = "";
  private headersValue: Headers = new Headers([]);
  private bodyValue: ResponseBody = new ResponseBody(new Uint8Array(0), null);

  code(code: number): ResponseBuilder {
    this.codeValue = code;
    return this;
  }

  message(message: string): ResponseBuilder {
    this.messageValue = message;
    return this;
  }

  protocol(protocol: string): ResponseBuilder {
    this.protocolValue = protocol;
    return this;
  }

  request(request: Request): ResponseBuilder {
    this.requestValue = request;
    return this;
  }

  headers(headers: Headers): ResponseBuilder {
    this.headersValue = headers;
    return this;
  }

  body(body: ResponseBody): ResponseBuilder {
    this.bodyValue = body;
    return this;
  }

  build(): Response {
    const current = this.requestValue === null ? new RequestBuilder().build() : this.requestValue;
    return new Response(current, this.protocolValue, this.codeValue, this.messageValue, this.headersValue, this.bodyValue);
  }
}

export interface CallCallback {
  onFailure(call: StubCall, error: Error): void;
  onResponse(call: StubCall, response: Response): void;
}

export class StubCall {
  readonly client: OkHttpClient;
  readonly request: Request;
  private cancelledFlag = false;

  constructor(client: OkHttpClient, request: Request) {
    this.client = client;
    this.request = request;
  }

  get cancelled(): boolean {
    return this.cancelledFlag;
  }

  enqueue(callback: CallCallback): void {
    const failure = this.client.failWith;
    if (failure !== null) {
      this.client.failWith = null;
      callback.onFailure(this, failure);
      return;
    }
    if (this.client.queuedResponses.length === 0) {
      callback.onFailure(this, new Error("stub: no queued response"));
      return;
    }
    const response = this.client.queuedResponses.shift();
    if (response === undefined) {
      callback.onFailure(this, new Error("stub: no queued response"));
      return;
    }
    callback.onResponse(this, response);
  }

  cancel(): void {
    this.cancelledFlag = true;
  }
}

export class OkHttpClient {
  readonly queuedResponses: Response[] = [];
  readonly enqueuedCalls: StubCall[] = [];
  failWith: Error | null = null;

  enqueueResponse(response: Response): void {
    this.queuedResponses.push(response);
  }

  newCall(request: Request): StubCall {
    const call = new StubCall(this, request);
    this.enqueuedCalls.push(call);
    return call;
  }
}

export function awaitResponse(call: StubCall): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    call.enqueue({
      onFailure: (_call: StubCall, error: Error): void => {
        reject(error);
      },
      onResponse: (_call: StubCall, response: Response): void => {
        resolve(response);
      },
    });
  });
}

export async function newCallResponse(
  client: OkHttpClient,
  retry: number,
  onCall: ((call: StubCall) => void) | null,
  builder: (builder: RequestBuilder) => void,
): Promise<Response> {
  const requestBuilder = new RequestBuilder();
  builder(requestBuilder);
  const request = requestBuilder.build();
  let response: Response | null = null;
  for (let i = 0; i <= retry; i = i + 1) {
    if (response !== null) response.close();
    const call = client.newCall(request);
    if (onCall !== null) onCall(call);
    response = await awaitResponse(call);
    if (response.isSuccessful) return response;
  }
  if (response === null) throw new Error("no response");
  return response;
}

export async function newCallResponseBody(
  client: OkHttpClient,
  retry: number,
  builder: (builder: RequestBuilder) => void,
): Promise<ResponseBody> {
  const response = await newCallResponse(client, retry, null, builder);
  return response.body;
}

export function responseBodyText(body: ResponseBody, encode: string | null = null): string {
  const responseBytes = removeUtf8Bom(body.bytes());
  if (encode !== null) {
    return decodeBytes(responseBytes, encode);
  }
  const contentType = body.contentType();
  if (contentType !== null) {
    const charset = contentType.charset();
    if (charset !== null) return decodeBytes(responseBytes, charset);
  }
  return decodeBytes(responseBytes, encodingDetect.getHtmlEncode(responseBytes));
}

export function decompressedBody(body: ResponseBody): ResponseBody {
  const contentType = body.contentType();
  const text = contentType === null ? null : contentType.toString();
  if (text !== "application/zip") return body;
  const payload = zipReader(body.bytes());
  return new ResponseBody(payload, new MediaType("application/zip"));
}

export function addHeaders(builder: RequestBuilder, headers: Map<string, string>): void {
  for (const entry of headers.entries()) {
    builder.addHeader(entry[0], entry[1]);
  }
}

export function getWithQueryMap(builder: RequestBuilder, url: string, queryMap: Map<string, string>, encoded = false): void {
  const httpBuilder = HttpUrl.fromString(url).newBuilder();
  for (const entry of queryMap.entries()) {
    if (encoded) {
      httpBuilder.addEncodedQueryParameter(entry[0], entry[1]);
    } else {
      httpBuilder.addQueryParameter(entry[0], entry[1]);
    }
  }
  builder.url(httpBuilder.build());
}

export function getWithEncodedQuery(builder: RequestBuilder, url: string, encodedQuery: string | null): void {
  const httpBuilder = HttpUrl.fromString(url).newBuilder();
  httpBuilder.encodedQuery(encodedQuery);
  builder.url(httpBuilder.build());
}

export function postFormString(builder: RequestBuilder, encodedForm: string): void {
  builder.post(RequestBody.fromText(encodedForm, new MediaType("application/x-www-form-urlencoded")));
}

export function postFormMap(builder: RequestBuilder, form: Map<string, string>, encoded = false): void {
  const formBody = new FormBodyBuilder();
  for (const entry of form.entries()) {
    if (encoded) {
      formBody.addEncoded(entry[0], entry[1]);
    } else {
      formBody.add(entry[0], entry[1]);
    }
  }
  builder.post(formBody.build());
}

export type MultipartValue = string | Map<string, string>;

export function postMultipart(builder: RequestBuilder, type: string | null, form: Map<string, MultipartValue>): void {
  const multipartBody = new MultipartBodyBuilder();
  if (type !== null) multipartBody.setType(new MediaType(type));
  for (const entry of form.entries()) {
    const value = entry[1];
    if (typeof value === "string") {
      multipartBody.addFormDataPart(entry[0], value);
      continue;
    }
    const fileName = value.get("fileName");
    const file = value.get("file");
    const contentType = value.get("contentType");
    const mediaType = contentType === undefined ? null : new MediaType(contentType);
    let requestBody: RequestBody;
    if (file === undefined) {
      requestBody = RequestBody.fromText("", mediaType);
    } else {
      requestBody = RequestBody.fromText(file, mediaType);
    }
    multipartBody.addFormDataPartWithBody(entry[0], fileName === undefined ? "" : fileName, requestBody);
  }
  builder.post(multipartBody.build());
}

export function postJson(builder: RequestBuilder, json: string | null): void {
  if (json === null) return;
  builder.post(RequestBody.fromText(json, new MediaType("application/json; charset=UTF-8")));
}

export class StrResponse {
  readonly raw: Response;
  readonly body: string | null;
  readonly errorBody: ResponseBody | null;
  callTime = 0;

  private constructor(raw: Response, body: string | null, errorBody: ResponseBody | null) {
    this.raw = raw;
    this.body = body;
    this.errorBody = errorBody;
  }

  static fromResponse(raw: Response, body: string | null): StrResponse {
    return new StrResponse(raw, body, null);
  }

  static fromUrl(url: string, body: string | null): StrResponse {
    const request = new RequestBuilder().urlString(url).build();
    const raw = new ResponseBuilder()
      .code(200)
      .message("OK")
      .protocol(PROTOCOL_HTTP_1_1)
      .request(request)
      .build();
    return new StrResponse(raw, body, null);
  }

  static fromErrorBody(raw: Response, errorBody: ResponseBody): StrResponse {
    return new StrResponse(raw, null, errorBody);
  }

  putCallTime(callTime: number): void {
    this.callTime = callTime;
  }

  url(): string {
    return this.raw.request.url.toString();
  }

  code(): number {
    return this.raw.code;
  }

  message(): string {
    return this.raw.message;
  }

  headers(): Headers {
    return this.raw.headers;
  }

  isSuccessful(): boolean {
    return this.raw.isSuccessful;
  }
}
