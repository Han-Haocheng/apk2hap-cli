import {
  asJsonArrayOrNull,
  asJsonObjectOrNull,
  AI_CAPABILITY_REASONING,
  extractApiErrorMessage,
  getString,
  hasReasoningCapability,
  readSseData,
  toJsonObject,
  type SseResponse,
  type SseResponseBody,
  type SseSource,
} from "./aiSseUtils.ts";

class FakeSource implements SseSource {
  private readonly lines: string[];
  private readonly failAt: number;
  private index = 0;
  closed = false;

  constructor(lines: string[], failAt: number) {
    this.lines = lines;
    this.failAt = failAt;
  }

  exhausted(): boolean {
    return this.index >= this.lines.length;
  }

  readUtf8Line(): string | null {
    if (this.failAt >= 0 && this.index === this.failAt) {
      const socketError = new Error("socket closed");
      socketError.name = "IllegalStateException";
      throw socketError;
    }
    if (this.index >= this.lines.length) {
      return null;
    }
    const line = this.lines[this.index];
    this.index = this.index + 1;
    return line;
  }

  close(): void {
    this.closed = true;
  }
}

class FakeBody implements SseResponseBody {
  private readonly inner: FakeSource;

  constructor(inner: FakeSource) {
    this.inner = inner;
  }

  source(): SseSource {
    return this.inner;
  }

  close(): void {
    this.inner.close();
  }
}

class FakeResponse implements SseResponse {
  readonly body: FakeBody;

  constructor(body: FakeBody) {
    this.body = body;
  }

  close(): void {
    this.body.close();
  }
}

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

async function runSse(lines: string[], failAt: number): Promise<string> {
  const collected: string[] = [];
  let error: string | null = null;
  const source = new FakeSource(lines, failAt);
  const response = new FakeResponse(new FakeBody(source));
  try {
    await readSseData(response, (payload: string): void => {
      collected.push(payload);
    });
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.name : "Error";
  }
  const data = collected.map((item) => item.split("\n").join("\\n")).join(",");
  return "data=[" + data + "]|err=" + (error === null ? "none" : error) + "|closed=" + String(source.closed);
}

async function main(): Promise<void> {
  push("s1_sse_basic", [await runSse(["data: a", "", "data: b", ""], -1)]);
  push("s2_sse_multiline", [await runSse(["data: l1", "data: l2", ""], -1)]);
  push("s3_sse_done", [await runSse(["data: [DONE]", "", "data: after", ""], -1)]);
  push("s4_sse_trim", [await runSse(["data:   spaced  ", ""], -1)]);
  push("s5_sse_tail_flush", [await runSse(["data: last"], -1)]);
  push("s6_sse_ignored", [await runSse(["event: x", "data: v", "", ""], -1)]);
  push("s7_sse_failure", [await runSse(["data: ok", "", "data: next"], 2)]);

  const obj = toJsonObject("{\"a\":\"1\",\"b\":null,\"c\":{\"x\":1},\"d\":[1,2]}")!;
  const c = obj.get("c");
  const d = obj.get("d");
  push("s8_json_object", [
    "a=" + String(getString(obj, "a")) +
    "|b=" + String(getString(obj, "b")) +
    "|zz=" + String(getString(obj, "zz")) +
    "|cObj=" + String(asJsonObjectOrNull(c) !== null) +
    "|dObj=" + String(asJsonObjectOrNull(d) !== null) +
    "|dArr=" + String(asJsonArrayOrNull(d) !== null) +
    "|cArr=" + String(asJsonArrayOrNull(c) !== null),
  ]);

  push("s9_json_invalid", [
    "bad=" + String(toJsonObject("{oops") === null) +
    "|empty=" + String(toJsonObject("") === null) +
    "|array=" + String(toJsonObject("[]") === null),
  ]);

  const m = toJsonObject("{\"error\":{\"message\":\"boom\"}}");
  const code = toJsonObject("{\"error\":{\"code\":\"E1\"}}");
  const empty = toJsonObject("{\"error\":{}}");
  const none = toJsonObject("{\"ok\":1}");
  push("s10_api_error", [
    "msg=" + String(m === null ? null : extractApiErrorMessage(m)) +
    "|code=" + String(code === null ? null : extractApiErrorMessage(code)) +
    "|default=" + String(empty === null ? null : extractApiErrorMessage(empty)) +
    "|none=" + String(none === null ? null : extractApiErrorMessage(none)),
  ]);

  push("s11_reasoning", [
    "hit=" + String(hasReasoningCapability(new Set<string>([AI_CAPABILITY_REASONING]))) +
    "|miss=" + String(hasReasoningCapability(new Set<string>(["vision"]))) +
    "|empty=" + String(hasReasoningCapability(new Set<string>())),
  ]);

  process.stdout.write(JSON.stringify(scenarios));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
