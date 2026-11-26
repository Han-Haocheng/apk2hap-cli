export type DownloadProgress = {
  url: string;
  percentage: number;
  bytesRead: number;
  totalBytes: number;
  isComplete: boolean;
};

export type ProgressListener = (
  isComplete: boolean,
  percentage: number,
  bytesRead: number,
  totalBytes: number,
) => void;

/**
 * Kotlin: AnalyzeUrl.paramPattern = Regex("\\s*,\\s*(?=\\{)")
 * Java 的 \\s 是 [ \\t\\n\\x0B\\f\\r]（不含 Unicode 空格），这里按同一字符集写死，
 * 避免 JS \\s 的 Unicode 空格差异。
 */
const PARAM_PATTERN = /[ \t\n\u000B\f\r]*,[ \t\n\u000B\f\r]*(?=\{)/;

/** Kotlin: url.take(urlMatch.range.first) */
export function urlNoOption(url: string): string {
  const m = PARAM_PATTERN.exec(url);
  if (m === null) {
    return url;
  }
  return url.substring(0, m.index);
}

/**
 * ProgressManager 的 TS 转写：监听器表 + 事件流。
 * 与 Kotlin 一致的三点：key 走 urlNoOption；事件 payload 用原始 url；完成即注销该 key。
 */
export class ProgressManagerStore {
  private readonly listenersMap = new Map<string, ProgressListener[]>();
  private readonly emitted: DownloadProgress[] = [];
  readonly subscriptionCount = { value: 0 };

  hasConsumer(): boolean {
    return this.subscriptionCount.value > 0 || this.listenersMap.size > 0;
  }

  addListener(url: string, listener: ProgressListener): void {
    if (url.length === 0) {
      return;
    }
    const key = urlNoOption(url);
    let list = this.listenersMap.get(key);
    if (list === undefined) {
      list = [];
      this.listenersMap.set(key, list);
    }
    const at = list.indexOf(listener);
    if (at >= 0) {
      list.splice(at, 1);
    }
    list.push(listener);
    listener(false, 1, 0, 0);
  }

  removeListener(url: string): void {
    if (url.length === 0) {
      return;
    }
    this.listenersMap.delete(urlNoOption(url));
  }

  removeOneListener(url: string, listener: ProgressListener): void {
    if (url.length === 0) {
      return;
    }
    const key = urlNoOption(url);
    const list = this.listenersMap.get(key);
    if (list === undefined) {
      return;
    }
    const at = list.indexOf(listener);
    if (at >= 0) {
      list.splice(at, 1);
    }
    if (list.length === 0) {
      this.listenersMap.delete(key);
    }
  }

  getProgressListener(url: string): ProgressListener | null {
    if (url.length === 0 || this.listenersMap.size === 0) {
      return null;
    }
    const list = this.listenersMap.get(urlNoOption(url));
    if (list === undefined || list.length === 0) {
      return null;
    }
    return list[0];
  }

  onProgress(url: string, bytesRead: number, totalBytes: number): void {
    if (!this.hasConsumer()) {
      return;
    }
    if (totalBytes <= 0) {
      return;
    }
    const key = urlNoOption(url);
    const list = this.listenersMap.get(key);
    // F32: Kotlin 是 (bytesRead * 100f / totalBytes).toInt()，Float 运算，逐点用 Math.fround 对齐
    const scaled = Math.fround(Math.fround(bytesRead * 100) / totalBytes);
    const percentage = Math.min(100, Math.max(0, Math.trunc(scaled)));
    const isComplete = bytesRead >= totalBytes;
    if (list !== undefined) {
      for (const listener of list) {
        listener(isComplete, percentage, bytesRead, totalBytes);
      }
    }
    this.emitted.push({ url, percentage, bytesRead, totalBytes, isComplete });
    if (isComplete) {
      this.removeListener(url);
    }
  }

  drain(): DownloadProgress[] {
    const out = this.emitted.slice();
    this.emitted.length = 0;
    return out;
  }

  subscribe(): void {
    this.subscriptionCount.value += 1;
  }

  unsubscribe(): void {
    this.subscriptionCount.value -= 1;
  }
}
