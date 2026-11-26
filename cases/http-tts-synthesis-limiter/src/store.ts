// HttpTtsSynthesisLimiter 的 TS 转写主体（L2c 产物）。
// 语义边界：MutableStateFlow + first{} 的挂起/唤醒由调用方的"手动泵"承担（与边界 stub 的
// FlowScheduler 对齐）；本文件只保留配额表、limit 钳制、租约幂等释放与"唤醒后重新检查"的循环。

export const MIN_LIMIT: number = 1;
export const MAX_LIMIT: number = 8;

export type Lease = {
  close(): void;
};

// acquire 的返回值：立即拿到租约，或挂起（稍后通过 ResumePort 回调）。
export type AcquireReturn = { kind: "lease"; lease: Lease } | { kind: "suspended" };

// 挂起后的一次唤醒结果：拿到租约，或被取消（对应真实实现的 CancellationException）。
export type AcquireResult = { kind: "lease"; lease: Lease } | { kind: "cancelled" };

export type ResumePort = (result: AcquireResult) => void;

class Quota {
  active: number = 0;
  version: number = 0;
}

class PendingWaiter {
  quota: Quota;
  limit: number;
  version: number;
  resume: ResumePort;

  constructor(quota: Quota, limit: number, version: number, resume: ResumePort) {
    this.quota = quota;
    this.limit = limit;
    this.version = version;
    this.resume = resume;
  }
}

// Kotlin: limit.coerceIn(1, 8)
export function clampLimit(limit: number): number {
  return Math.min(Math.max(limit, MIN_LIMIT), MAX_LIMIT);
}

// Kotlin: AtomicBoolean 守护的幂等 Closeable；close 时 active-- 且 changes.value++
function createLease(quota: Quota): Lease {
  let released: boolean = false;
  return {
    close: (): void => {
      if (released) return;
      released = true;
      quota.active -= 1;
      quota.version += 1;
    },
  };
}

export class HttpTtsSynthesisLimiter {
  private readonly quotas: Map<string, Quota> = new Map<string, Quota>();
  private readonly waiters: PendingWaiter[] = [];

  // Kotlin suspend acquire：额度够就立即返回租约，否则登记 waiter 并挂起。
  acquire(sourceId: string, limit: number, resume: ResumePort): AcquireReturn {
    const quota: Quota = this.quotaFor(sourceId);
    if (quota.active < clampLimit(limit)) {
      quota.active += 1;
      return { kind: "lease", lease: createLease(quota) };
    }
    this.waiters.push(new PendingWaiter(quota, limit, quota.version, resume));
    return { kind: "suspended" };
  }

  // 等价于 StateFlow 值变化后唤醒 waiter：按登记顺序逐个恢复，恢复后各自重新检查额度。
  pump(): number {
    let resumed: number = 0;
    while (true) {
      let picked: number = -1;
      for (let index = 0; index < this.waiters.length; index += 1) {
        if (this.waiters[index].quota.version !== this.waiters[index].version) {
          picked = index;
          break;
        }
      }
      if (picked < 0) break;
      const waiter: PendingWaiter = this.waiters.splice(picked, 1)[0];
      resumed += 1;
      const quota: Quota = waiter.quota;
      if (quota.active < clampLimit(waiter.limit)) {
        quota.active += 1;
        waiter.resume({ kind: "lease", lease: createLease(quota) });
      } else {
        // 重新检查仍不足：按当前 version 重新挂起（对应 first{} 重新收集）。
        waiter.version = quota.version;
        this.waiters.push(waiter);
      }
    }
    return resumed;
  }

  // 等价于协程取消：把挂起的 waiter 全部以取消结果恢复。
  cancelPending(): number {
    const count: number = this.waiters.length;
    const snapshot: PendingWaiter[] = this.waiters.slice();
    this.waiters.length = 0;
    for (const waiter of snapshot) {
      waiter.resume({ kind: "cancelled" });
    }
    return count;
  }

  pendingWaiterCount(): number {
    return this.waiters.length;
  }

  private quotaFor(sourceId: string): Quota {
    let quota: Quota | undefined = this.quotas.get(sourceId);
    if (quota === undefined) {
      quota = new Quota();
      this.quotas.set(sourceId, quota);
    }
    return quota;
  }
}
