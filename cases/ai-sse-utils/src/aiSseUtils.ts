// 由 AiSseUtils.kt 逐分支转写：SSE 成帧 + JsonObject 取值助手
// 原实现在子协程里阻塞读、父协程从 Channel 消费；单线程模型下按「先蓄满 UNLIMITED 缓冲、再顺序消费」等价展开

export const AI_CAPABILITY_REASONING = "reasoning";

export class JsonSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsonSyntaxException";
  }
}

export class JsonElement {
  isJsonNull(): boolean {
    return false;
  }

  isJsonObject(): boolean {
    return false;
  }

  isJsonArray(): boolean {
    return false;
  }

  isJsonPrimitive(): boolean {
    return false;
  }

  asJsonObject(): JsonObject {
    throw new JsonSyntaxError("Not a JSON Object");
  }

  asJsonArray(): JsonArray {
    throw new JsonSyntaxError("Not a JSON Array");
  }

  asString(): string {
    throw new JsonSyntaxError("Not a JSON String");
  }
}

export class JsonNull extends JsonElement {
  isJsonNull(): boolean {
    return true;
  }
}

export class JsonPrimitive extends JsonElement {
  private readonly value: string | number | boolean | null;

  constructor(value: string | number | boolean | null) {
    super();
    this.value = value;
  }

  isJsonPrimitive(): boolean {
    return true;
  }

  asString(): string {
    return this.value === null ? "null" : String(this.value);
  }
}

export class JsonObject extends JsonElement {
  private readonly members: Map<string, JsonElement> = new Map<string, JsonElement>();

  isJsonObject(): boolean {
    return true;
  }

  asJsonObject(): JsonObject {
    return this;
  }

  add(name: string, value: JsonElement): JsonObject {
    this.members.set(name, value);
    return this;
  }

  get(name: string): JsonElement | null {
    const found = this.members.get(name);
    return found === undefined ? null : found;
  }

  has(name: string): boolean {
    return this.members.has(name);
  }

  size(): number {
    return this.members.size;
  }
}

export class JsonArray extends JsonElement {
  private readonly items: JsonElement[] = [];

  isJsonArray(): boolean {
    return true;
  }

  asJsonArray(): JsonArray {
    return this;
  }

  add(element: JsonElement): JsonArray {
    this.items.push(element);
    return this;
  }

  size(): number {
    return this.items.length;
  }

  at(index: number): JsonElement {
    return this.items[index];
  }
}

// 递归下降解析：与 gson 替身同形（对象/数组/字符串/数字/布尔/null）
export function parseJsonText(text: string): JsonElement {
  let pos = 0;

  const atEnd = (): boolean => pos >= text.length;

  const skipWhitespace = (): void => {
    while (pos < text.length && /\s/.test(text.charAt(pos))) {
      pos = pos + 1;
    }
  };

  const expect = (word: string): void => {
    if (!text.startsWith(word, pos)) {
      throw new JsonSyntaxError("expected " + word);
    }
    pos = pos + word.length;
  };

  const parseString = (): string => {
    if (pos >= text.length || text.charAt(pos) !== '"') {
      throw new JsonSyntaxError("expected string");
    }
    pos = pos + 1;
    let out = "";
    while (pos < text.length) {
      const c = text.charAt(pos);
      pos = pos + 1;
      if (c === '"') {
        return out;
      }
      if (c === "\\") {
        if (pos >= text.length) {
          throw new JsonSyntaxError("bad escape");
        }
        const e = text.charAt(pos);
        pos = pos + 1;
        if (e === '"') {
          out = out + '"';
        } else if (e === "\\") {
          out = out + "\\";
        } else if (e === "/") {
          out = out + "/";
        } else if (e === "b") {
          out = out + "\b";
        } else if (e === "f") {
          out = out + "\f";
        } else if (e === "n") {
          out = out + "\n";
        } else if (e === "r") {
          out = out + "\r";
        } else if (e === "t") {
          out = out + "\t";
        } else if (e === "u") {
          if (pos + 4 > text.length) {
            throw new JsonSyntaxError("bad unicode escape");
          }
          out = out + String.fromCharCode(parseInt(text.substring(pos, pos + 4), 16));
          pos = pos + 4;
        } else {
          throw new JsonSyntaxError("bad escape " + e);
        }
      } else {
        out = out + c;
      }
    }
    throw new JsonSyntaxError("unterminated string");
  };

  const parseNumber = (): number => {
    const start = pos;
    if (pos < text.length && text.charAt(pos) === "-") {
      pos = pos + 1;
    }
    while (pos < text.length) {
      const c = text.charAt(pos);
      if (c === "." || c === "e" || c === "E" || c === "+" || c === "-" || (c >= "0" && c <= "9")) {
        pos = pos + 1;
      } else {
        break;
      }
    }
    const raw = text.substring(start, pos);
    if (raw.length === 0) {
      throw new JsonSyntaxError("bad number");
    }
    return Number(raw);
  };

  const parseObject = (): JsonObject => {
    const obj = new JsonObject();
    pos = pos + 1;
    skipWhitespace();
    if (pos < text.length && text.charAt(pos) === "}") {
      pos = pos + 1;
      return obj;
    }
    for (;;) {
      skipWhitespace();
      const name = parseString();
      skipWhitespace();
      if (pos >= text.length || text.charAt(pos) !== ":") {
        throw new JsonSyntaxError("expected :");
      }
      pos = pos + 1;
      obj.add(name, parseValue());
      skipWhitespace();
      if (pos >= text.length) {
        throw new JsonSyntaxError("unterminated object");
      }
      const c = text.charAt(pos);
      pos = pos + 1;
      if (c === "}") {
        return obj;
      }
      if (c !== ",") {
        throw new JsonSyntaxError("expected , or }");
      }
    }
  };

  const parseArray = (): JsonArray => {
    const arr = new JsonArray();
    pos = pos + 1;
    skipWhitespace();
    if (pos < text.length && text.charAt(pos) === "]") {
      pos = pos + 1;
      return arr;
    }
    for (;;) {
      arr.add(parseValue());
      skipWhitespace();
      if (pos >= text.length) {
        throw new JsonSyntaxError("unterminated array");
      }
      const c = text.charAt(pos);
      pos = pos + 1;
      if (c === "]") {
        return arr;
      }
      if (c !== ",") {
        throw new JsonSyntaxError("expected , or ]");
      }
    }
  };

  const parseValue = (): JsonElement => {
    skipWhitespace();
    if (pos >= text.length) {
      throw new JsonSyntaxError("end of input");
    }
    const c = text.charAt(pos);
    if (c === "{") {
      return parseObject();
    }
    if (c === "[") {
      return parseArray();
    }
    if (c === '"') {
      return new JsonPrimitive(parseString());
    }
    if (c === "t") {
      expect("true");
      return new JsonPrimitive(true);
    }
    if (c === "f") {
      expect("false");
      return new JsonPrimitive(false);
    }
    if (c === "n") {
      expect("null");
      return new JsonNull();
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      return new JsonPrimitive(parseNumber());
    }
    throw new JsonSyntaxError("unexpected char " + c);
  };

  const value = parseValue();
  skipWhitespace();
  if (!atEnd()) {
    throw new JsonSyntaxError("trailing content");
  }
  return value;
}

export function toJsonObject(text: string): JsonObject | null {
  try {
    const element = parseJsonText(text);
    return element.isJsonObject() ? element.asJsonObject() : null;
  } catch (error) {
    if (error instanceof JsonSyntaxError) {
      return null;
    }
    throw error;
  }
}

export function getString(obj: JsonObject, name: string): string | null {
  const element = obj.get(name);
  if (element === null || element.isJsonNull()) {
    return null;
  }
  return element.asString();
}

export function extractApiErrorMessage(obj: JsonObject): string | null {
  const errorElement = obj.get("error");
  if (errorElement === null || !errorElement.isJsonObject()) {
    return null;
  }
  const error = errorElement.asJsonObject();
  const message = getString(error, "message");
  if (message !== null) {
    return message;
  }
  const code = getString(error, "code");
  if (code !== null) {
    return code;
  }
  return "AI provider returned an error";
}

export function asJsonObjectOrNull(element: JsonElement | null): JsonObject | null {
  if (element === null || !element.isJsonObject()) {
    return null;
  }
  return element.asJsonObject();
}

export function asJsonArrayOrNull(element: JsonElement | null): JsonArray | null {
  if (element === null || !element.isJsonArray()) {
    return null;
  }
  return element.asJsonArray();
}

export function hasReasoningCapability(capabilities: Set<string>): boolean {
  return capabilities.has(AI_CAPABILITY_REASONING);
}

export interface SseSource {
  exhausted(): boolean;
  readUtf8Line(): string | null;
  close(): void;
}

export interface SseResponseBody {
  source(): SseSource;
  close(): void;
}

export interface SseResponse {
  body: SseResponseBody;
  close(): void;
}

export type SseItem =
  | { kind: "data"; payload: string }
  | { kind: "failure"; error: Error }
  | { kind: "end" };

export const SSE_CHANNEL_UNLIMITED = -1;

export class SseChannel {
  readonly capacity: number;
  private readonly pending: SseItem[] = [];
  private closed = false;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  trySend(item: SseItem): boolean {
    if (this.closed) {
      return false;
    }
    this.pending.push(item);
    return true;
  }

  async receive(): Promise<SseItem> {
    const head = this.pending.shift();
    if (head === undefined) {
      throw new Error("channel closed for receive");
    }
    return head;
  }

  close(): void {
    this.closed = true;
  }
}

// 原始字节流按 SSE 协议成帧；正常读完返回（等价于 pumpSse 的 try/finally 关流）
export function pumpSse(source: SseSource, items: SseChannel): void {
  const dataLines: string[] = [];
  try {
    let stopped = false;
    while (!stopped && !source.exhausted()) {
      const line = source.readUtf8Line();
      if (line === null) {
        break;
      }
      if (line.length === 0) {
        if (dataLines.length > 0) {
          const data = dataLines.join("\n").trim();
          dataLines.length = 0;
          if (data === "[DONE]") {
            stopped = true;
          } else if (data.length > 0) {
            items.trySend({ kind: "data", payload: data });
          }
        }
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trimStart());
      }
    }
    if (dataLines.length > 0) {
      const data = dataLines.join("\n").trim();
      if (data !== "[DONE]" && data.length > 0) {
        items.trySend({ kind: "data", payload: data });
      }
    }
  } finally {
    source.close();
  }
}

export async function readSseData(
  response: SseResponse,
  onData: (payload: string) => void | Promise<void>,
): Promise<void> {
  const items = new SseChannel(SSE_CHANNEL_UNLIMITED);
  try {
    try {
      pumpSse(response.body.source(), items);
      items.trySend({ kind: "end" });
    } catch (error) {
      items.trySend({ kind: "failure", error: error instanceof Error ? error : new Error(String(error)) });
    }
    for (;;) {
      const item = await items.receive();
      if (item.kind === "data") {
        await onData(item.payload);
      } else if (item.kind === "failure") {
        throw item.error;
      } else {
        break;
      }
    }
  } finally {
    items.close();
    try {
      response.close();
    } catch (error) {
      // 与上游 runCatching { response.close() } 一致：关闭失败不影响主流程
    }
  }
}
