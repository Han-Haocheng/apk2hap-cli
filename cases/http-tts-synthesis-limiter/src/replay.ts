// HttpTtsSynthesisLimiter 的 TS 重放：与 harness/Main.kt 的 9 个场景逐项对应。
// acquire 的"挂起"由 resume 回调承接；每个场景用独立 limiter（等价于 harness 里 FlowScheduler.reset()）。

import { HttpTtsSynthesisLimiter } from "./store.ts";
import type { AcquireResult, Lease } from "./store.ts";

type Scenario = { scenario: string; pages: { text: string }[] };

const rows: Map<string, string[]> = new Map<string, string[]>();

function rec(scenario: string, text: string): void {
  const list: string[] | undefined = rows.get(scenario);
  if (list === undefined) {
    rows.set(scenario, [text]);
  } else {
    list.push(text);
  }
}

type Task = {
  lease: Lease | null;
  errorLabel: string | null;
  finished: boolean;
};

function spawn(limiter: HttpTtsSynthesisLimiter, sourceId: string, limit: number): Task {
  const task: Task = { lease: null, errorLabel: null, finished: false };
  const outcome = limiter.acquire(sourceId, limit, (result: AcquireResult): void => {
    if (result.kind === "lease") {
      task.lease = result.lease;
    } else {
      task.errorLabel = "CancellationSignalException";
    }
    task.finished = true;
  });
  if (outcome.kind === "lease") {
    task.lease = outcome.lease;
    task.finished = true;
  }
  return task;
}

function state(task: Task): string {
  if (!task.finished) return "pending";
  if (task.errorLabel !== null) return "threw:" + task.errorLabel;
  return "lease";
}

function states(tasks: Task[]): string {
  return tasks.map((task: Task): string => state(task)).join("|");
}

const scenarios: Scenario[] = [];

// s1：拿满配额 → 第三个挂起；释放一个后挂起的拿到配额；全部释放后新请求可立即拿到。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const a1 = spawn(limiter, "s", 2);
  const a2 = spawn(limiter, "s", 2);
  const a3 = spawn(limiter, "s", 2);
  rec("s1_take_and_release", "initial=" + states([a1, a2, a3]));
  if (a1.lease !== null) a1.lease.close();
  const resumed1 = limiter.pump();
  rec("s1_take_and_release", "after_release=" + states([a1, a2, a3]) + "|resumed=" + resumed1);
  if (a2.lease !== null) a2.lease.close();
  if (a3.lease !== null) a3.lease.close();
  limiter.pump();
  const a4 = spawn(limiter, "s", 2);
  rec("s1_take_and_release", "after_all_closed=" + states([a4]) + "|pending=" + limiter.pendingWaiterCount());
}

// s2：limit 下界钳制（0 与负数都当 1）。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const z1 = spawn(limiter, "zero", 0);
  const z2 = spawn(limiter, "zero", 0);
  const n1 = spawn(limiter, "negative", -5);
  const n2 = spawn(limiter, "negative", -5);
  rec("s2_clamp_low", "zero=" + states([z1, z2]) + "|negative=" + states([n1, n2]));
}

// s3：limit 上界钳制（99 当 8）。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const high: Task[] = [];
  for (let index = 1; index <= 9; index += 1) high.push(spawn(limiter, "high", 99));
  rec("s3_clamp_high", "first8=" + states(high.slice(0, 8)) + "|ninth=" + state(high[8]));
}

// s4：不同 sourceId 各算各的配额，互不阻塞。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const x1 = spawn(limiter, "x", 1);
  const y1 = spawn(limiter, "y", 1);
  const x2 = spawn(limiter, "x", 1);
  const y2 = spawn(limiter, "y", 1);
  rec("s4_sources_isolated", "x=" + states([x1, x2]) + "|y=" + states([y1, y2]));
}

// s5：窗口是"响应流被消费/关闭"才释放；释放后旧 waiter 先拿到，新请求仍要等。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const w1 = spawn(limiter, "w", 1);
  const w2 = spawn(limiter, "w", 1);
  const beforeWindow = limiter.pendingWaiterCount();
  if (w1.lease !== null) w1.lease.close();
  const resumed5 = limiter.pump();
  const w3 = spawn(limiter, "w", 1);
  rec("s5_window_after_release", "before=" + beforeWindow + "|after_release=" + states([w2, w3]) + "|resumed=" + resumed5);
}

// s6：Closeable 关闭幂等——重复 close 只释放一次配额。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const d1 = spawn(limiter, "d", 2);
  const d2 = spawn(limiter, "d", 2);
  const d3 = spawn(limiter, "d", 2);
  if (d1.lease !== null) {
    d1.lease.close();
    d1.lease.close();
  }
  const resumed6 = limiter.pump();
  const d4 = spawn(limiter, "d", 2);
  rec("s6_double_close", "d3=" + state(d3) + "|d4=" + state(d4) + "|resumed=" + resumed6);
}

// s7：一次释放只让一个 waiter 拿到配额（limit=2，三个等在门口）；唤醒次数来自状态机重检。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const h1 = spawn(limiter, "p", 2);
  const h2 = spawn(limiter, "p", 2);
  const p1 = spawn(limiter, "p", 2);
  const p2 = spawn(limiter, "p", 2);
  const p3 = spawn(limiter, "p", 2);
  if (h1.lease !== null) h1.lease.close();
  const resumed7a = limiter.pump();
  rec("s7_partial_release", "first_wake=" + states([p1, p2, p3]) + "|resumed=" + resumed7a);
  if (h2.lease !== null) h2.lease.close();
  const resumed7b = limiter.pump();
  rec("s7_partial_release", "second_wake=" + states([p1, p2, p3]) + "|resumed=" + resumed7b + "|pending=" + limiter.pendingWaiterCount());
}

// s8：取消路径——挂起中的 waiter 被取消，不影响已持有配额；释放后新请求正常。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const c1 = spawn(limiter, "c", 1);
  const c2 = spawn(limiter, "c", 1);
  const cancelled = limiter.cancelPending();
  if (c1.lease !== null) c1.lease.close();
  limiter.pump();
  const c3 = spawn(limiter, "c", 1);
  rec("s8_cancel_waiter", "c2=" + state(c2) + "|cancelled=" + cancelled + "|c3=" + state(c3) + "|pending=" + limiter.pendingWaiterCount());
}

// s9：异常/丢弃路径——调用方拿到配额后不关闭，配额不会自动回收（本实现无超时/无泄漏回收）。
{
  const limiter = new HttpTtsSynthesisLimiter();
  const e1 = spawn(limiter, "e", 1);
  const e2 = spawn(limiter, "e", 1);
  const other = spawn(limiter, "other", 1);
  rec("s9_dropped_lease", "dropped=" + states([e1, e2]) + "|other=" + state(other) + "|pending=" + limiter.pendingWaiterCount());
}

rows.forEach((list: string[], name: string): void => {
  scenarios.push({ scenario: name, pages: list.map((text: string): { text: string } => ({ text: text })) });
});
console.log(JSON.stringify(scenarios));
