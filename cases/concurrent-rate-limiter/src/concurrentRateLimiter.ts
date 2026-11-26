// 由 ConcurrentRateLimiter.kt 逐分支转写；同步语义在 ArkTS/TS 侧为单线程（见 README 证据边界）
export interface ConcurrentRecord {
  time: number;
  accessLimit: number;
  interval: number;
  frequency: number;
}

export interface SourceLike {
  concurrentRate: string | null;
  getKey(): string;
}

export class ConcurrentException extends Error {
  readonly waitTime: number;

  constructor(message: string, waitTime: number) {
    super(message);
    this.name = "ConcurrentException";
    this.waitTime = waitTime;
  }
}

class NumberFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NumberFormatException";
  }
}

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

// Kotlin String.toInt()/toIntOrNull()：只接受可选符号 + 十进制数字，溢出抛 NumberFormatException
function parseIntStrict(text: string): number {
  if (!/^[+-]?\d+$/.test(text)) {
    throw new NumberFormatError("For input string: \"" + text + "\"");
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < INT_MIN || value > INT_MAX) {
    throw new NumberFormatError("out of Int range: " + text);
  }
  return value;
}

function parseIntOr(text: string, fallback: number): number {
  try {
    return parseIntStrict(text);
  } catch (error) {
    if (error instanceof NumberFormatError) {
      return fallback;
    }
    throw error;
  }
}

export type DelayImpl = (ms: number) => Promise<void>;

function realDelay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

let delayImpl: DelayImpl = realDelay;

export function setDelayImpl(impl: DelayImpl): void {
  delayImpl = impl;
}

export function resetDelayImpl(): void {
  delayImpl = realDelay;
}

// ArkTS 没有同步 sleep：阻塞入口用忙等保持与 Thread.sleep 相同的先后顺序
export function sleepBlocking(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy wait
  }
}

export class ConcurrentRateLimiter {
  static readonly concurrentRecordMap: Map<string, ConcurrentRecord> = new Map<string, ConcurrentRecord>();

  private readonly concurrentRate: string | null;
  private readonly key: string | null;

  constructor(source: SourceLike | null) {
    this.concurrentRate = source === null ? null : source.concurrentRate;
    this.key = source === null ? null : source.getKey();
  }

  // companion object updateConcurrentRate：解析失败时保留原记录；无记录时保持无记录
  static updateConcurrentRate(key: string, concurrentRate: string): void {
    const existing: ConcurrentRecord | null = ConcurrentRateLimiter.concurrentRecordMap.get(key) ?? null;
    let next: ConcurrentRecord | null = existing;
    try {
      const rateIndex = concurrentRate.indexOf("/");
      if (rateIndex > 0) {
        const accessLimit = parseIntStrict(concurrentRate.slice(0, rateIndex));
        const interval = parseIntStrict(concurrentRate.slice(rateIndex + 1));
        if (accessLimit <= 0 || interval <= 0) {
          throw new NumberFormatError("accessLimit/interval must be positive");
        }
        next = {
          time: existing === null ? Date.now() : existing.time,
          accessLimit: accessLimit,
          interval: interval,
          frequency: existing === null ? 0 : existing.frequency,
        };
      } else if (parseIntStrict(concurrentRate) > 0) {
        const interval = parseIntStrict(concurrentRate);
        next = {
          time: existing === null ? Date.now() : existing.time,
          accessLimit: 1,
          interval: interval,
          frequency: existing === null ? 0 : existing.frequency,
        };
      } else {
        next = existing;
      }
    } catch (error) {
      if (!(error instanceof NumberFormatError)) {
        throw error;
      }
      next = existing;
    }
    if (next === null) {
      ConcurrentRateLimiter.concurrentRecordMap.delete(key);
    } else {
      ConcurrentRateLimiter.concurrentRecordMap.set(key, next);
    }
  }

  private fetchStart(): ConcurrentRecord | null {
    const rate = this.concurrentRate;
    if (rate === null || rate.length === 0 || rate === "0") {
      return null;
    }
    const key = this.key;
    if (key === null) {
      return null;
    }
    const map = ConcurrentRateLimiter.concurrentRecordMap;
    const existing = map.get(key);
    if (existing === undefined) {
      const rateIndex = rate.indexOf("/");
      let created: ConcurrentRecord;
      if (rateIndex > 0) {
        created = {
          time: Date.now(),
          accessLimit: parseIntOr(rate.slice(0, rateIndex), 1),
          interval: parseIntOr(rate.slice(rateIndex + 1), 0),
          frequency: 1,
        };
      } else {
        created = {
          time: Date.now(),
          accessLimit: 1,
          interval: parseIntOr(rate, 0),
          frequency: 1,
        };
      }
      map.set(key, created);
      return created;
    }
    const waitTime = ConcurrentRateLimiter.advance(existing);
    if (waitTime > 0) {
      throw new ConcurrentException("根据并发率还需等待" + String(waitTime) + "毫秒才可以访问", waitTime);
    }
    return existing;
  }

  // synchronized(fetchRecord) 的函数体（单线程等价；跨线程需外部互斥）
  private static advance(record: ConcurrentRecord): number {
    const nextTime = record.time + record.interval;
    const nowTime = Date.now();
    if (nowTime >= nextTime) {
      record.time = nowTime;
      record.frequency = 1;
      return 0;
    }
    if (record.frequency < record.accessLimit) {
      record.frequency = record.frequency + 1;
      return 0;
    }
    return nextTime - nowTime;
  }

  async getConcurrentRecord(): Promise<ConcurrentRecord | null> {
    for (;;) {
      try {
        return this.fetchStart();
      } catch (error) {
        if (error instanceof ConcurrentException) {
          await delayImpl(error.waitTime);
        } else {
          throw error;
        }
      }
    }
  }

  getConcurrentRecordBlocking(): ConcurrentRecord | null {
    for (;;) {
      try {
        return this.fetchStart();
      } catch (error) {
        if (error instanceof ConcurrentException) {
          sleepBlocking(error.waitTime);
        } else {
          throw error;
        }
      }
    }
  }

  async withLimit<T>(block: () => T): Promise<T> {
    await this.getConcurrentRecord();
    return block();
  }

  withLimitBlocking<T>(block: () => T): T {
    this.getConcurrentRecordBlocking();
    return block();
  }
}
