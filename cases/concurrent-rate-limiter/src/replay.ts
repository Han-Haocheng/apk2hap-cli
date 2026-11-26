import {
  ConcurrentRateLimiter,
  ConcurrentException,
  setDelayImpl,
  sleepBlocking,
  type ConcurrentRecord,
  type SourceLike,
} from "./concurrentRateLimiter.ts";

class VirtualDelay extends Error {
  readonly ms: number;

  constructor(ms: number) {
    super("virtual delay " + String(ms));
    this.name = "VirtualDelay";
    this.ms = ms;
  }
}

class FakeSource implements SourceLike {
  concurrentRate: string | null;
  private readonly id: string;

  constructor(concurrentRate: string | null, id: string) {
    this.concurrentRate = concurrentRate;
    this.id = id;
  }

  getKey(): string {
    return this.id;
  }
}

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

function recordOf(key: string): ConcurrentRecord | undefined {
  return ConcurrentRateLimiter.concurrentRecordMap.get(key);
}

async function main(): Promise<void> {
  const map = ConcurrentRateLimiter.concurrentRecordMap;
  map.clear();

  // s1 解析 次数/间隔
  ConcurrentRateLimiter.updateConcurrentRate("a", "3/5000");
  const a = recordOf("a")!;
  push("s1_parse_slash", ["a=" + String(a.accessLimit) + "/" + String(a.interval) + "|freq=" + String(a.frequency)]);

  // s2 解析单值 1/N
  ConcurrentRateLimiter.updateConcurrentRate("b", "2500");
  const b = recordOf("b")!;
  push("s2_parse_single", ["b=" + String(b.accessLimit) + "/" + String(b.interval) + "|freq=" + String(b.frequency)]);

  // s3 非法值不建记录
  const badRates: string[] = ["0/5", "5/0", "abc", "7/", "/8"];
  badRates.forEach((value, index) => {
    ConcurrentRateLimiter.updateConcurrentRate("z" + String(index), value);
  });
  let present = 0;
  badRates.forEach((_value, index) => {
    if (recordOf("z" + String(index)) !== undefined) {
      present = present + 1;
    }
  });
  push("s3_parse_invalid_absent", ["present=" + String(present) + "/5"]);

  // s4 非法值保留既有记录
  const timeBefore = recordOf("a")!.time;
  ConcurrentRateLimiter.updateConcurrentRate("a", "abc");
  ConcurrentRateLimiter.updateConcurrentRate("a", "0/9");
  const a2 = recordOf("a")!;
  push("s4_invalid_keeps", ["a=" + String(a2.accessLimit) + "/" + String(a2.interval) + "|timeSame=" + String(a2.time === timeBefore)]);

  // s5 首次访问：新建记录 frequency=1
  const l5 = new ConcurrentRateLimiter(new FakeSource("2/600000", "k5"));
  const r5 = l5.getConcurrentRecordBlocking()!;
  push("s5_first_fetch", ["limit=" + String(r5.accessLimit) + "/" + String(r5.interval) + "|freq=" + String(r5.frequency)]);

  // s6 限额内再次访问：frequency 自增、对象同一
  const r6 = l5.getConcurrentRecordBlocking()!;
  push("s6_fetch_within_limit", ["freq=" + String(r6.frequency) + "|same=" + String(r6 === r5)]);

  // s7 超出限额：抛 ConcurrentException 并按 waitTime 延迟
  const l7 = new ConcurrentRateLimiter(new FakeSource("1/600000", "k7"));
  l7.getConcurrentRecordBlocking();
  setDelayImpl((ms: number): Promise<void> => {
    throw new VirtualDelay(ms);
  });
  let delayedMs = -1;
  let suspended: ConcurrentRecord | null = null;
  try {
    suspended = await l7.getConcurrentRecord();
  } catch (error) {
    if (error instanceof VirtualDelay) {
      delayedMs = error.ms;
    } else {
      throw error;
    }
  }
  push("s7_exceed_delays", ["delayed=" + String(delayedMs > 0) + "|record=" + String(suspended !== null)]);

  // s8 间隔已过：重置开始时间并重新计数
  const l8 = new ConcurrentRateLimiter(new FakeSource("1/5", "k8"));
  l8.getConcurrentRecordBlocking();
  const t0 = recordOf("k8")!.time;
  sleepBlocking(20);
  const r8 = l8.getConcurrentRecordBlocking();
  push("s8_reset_after_interval", ["returned=" + String(r8 !== null) + "|freq=" + String(r8 === null ? -1 : r8.frequency) + "|timeAdvanced=" + String(recordOf("k8")!.time > t0)]);

  // s9 限速关闭：null / 空串 / "0" / source 为空
  const l9a = new ConcurrentRateLimiter(new FakeSource(null, "k9"));
  const l9b = new ConcurrentRateLimiter(new FakeSource("", "k9"));
  const l9c = new ConcurrentRateLimiter(new FakeSource("0", "k9"));
  const l9d = new ConcurrentRateLimiter(null);
  push("s9_rate_disabled", ["null=" + String(l9a.getConcurrentRecordBlocking() === null) + "|empty=" + String(l9b.getConcurrentRecordBlocking() === null) + "|zero=" + String(l9c.getConcurrentRecordBlocking() === null) + "|nosource=" + String(l9d.getConcurrentRecordBlocking() === null)]);

  // s10 fetch 内解析失败回退默认值
  const r10 = new ConcurrentRateLimiter(new FakeSource("abc/900", "k10")).getConcurrentRecordBlocking()!;
  const r10b = new ConcurrentRateLimiter(new FakeSource("abc", "k10b")).getConcurrentRecordBlocking()!;
  push("s10_fetch_fallback", ["a=" + String(r10.accessLimit) + "/" + String(r10.interval) + "|b=" + String(r10b.accessLimit) + "/" + String(r10b.interval)]);

  // s11 更新限速保留 time 与 frequency
  const l11 = new ConcurrentRateLimiter(new FakeSource("2/600000", "k11"));
  l11.getConcurrentRecordBlocking();
  l11.getConcurrentRecordBlocking();
  const t11 = recordOf("k11")!.time;
  ConcurrentRateLimiter.updateConcurrentRate("k11", "9/9000");
  const r11 = recordOf("k11")!;
  push("s11_update_preserves", ["limit=" + String(r11.accessLimit) + "/" + String(r11.interval) + "|freq=" + String(r11.frequency) + "|timeSame=" + String(r11.time === t11)]);

  // s12 withLimit 阻塞与挂起两种入口
  const l12 = new ConcurrentRateLimiter(null);
  const v12a = l12.withLimitBlocking((): string => "blocking");
  const v12b = await l12.withLimit((): string => "limited");
  push("s12_with_limit", ["a=" + v12a + "|b=" + v12b]);

  // s13 companion map 跨实例共享计数
  const l13a = new ConcurrentRateLimiter(new FakeSource("5/600000", "k13"));
  l13a.getConcurrentRecordBlocking();
  const l13b = new ConcurrentRateLimiter(new FakeSource("5/600000", "k13"));
  const r13 = l13b.getConcurrentRecordBlocking();
  push("s13_shared_map", ["freq=" + String(r13 === null ? -1 : r13.frequency)]);

  process.stdout.write(JSON.stringify(scenarios));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
