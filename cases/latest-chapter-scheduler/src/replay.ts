// 重放：与 cases/latest-chapter-scheduler/harness/Main.kt 逐场景同构。
// 协程本体用 generator 驱动：block 里的 `yield gate` 等价 Kotlin 的 `gate.await()`；
// 取消时向 generator 注入 CancellationException（等价 await 处抛出）。
import { CancellationException, LatestChapterTaskScheduler } from "./store.ts";
import type { CoroutineRuntime, LaunchCompletion, SuspendedTask, SuspensionPoint, TaskDeferred, TaskJob } from "./store.ts";

type TaskScript = () => Generator<SuspensionPoint, void, void>;

class Gate implements SuspensionPoint {
  private state: number = 0;
  private waiters: SuspendedTask[] = [];

  register(waiter: SuspendedTask): void {
    if (this.state === 0) {
      this.waiters.push(waiter);
      return;
    }
    if (this.state === 1) {
      waiter.resume();
    } else {
      waiter.cancel(new CancellationException("Deferred was cancelled"));
    }
  }

  complete(): boolean {
    if (this.state !== 0) return false;
    this.state = 1;
    const pending = this.waiters;
    this.waiters = [];
    for (const waiter of pending) waiter.resume();
    return true;
  }
}

class Waiter implements SuspendedTask {
  private done: boolean = false;
  private readonly onResume: () => void;
  private readonly onCancel: (error: Error) => void;

  constructor(onResume: () => void, onCancel: (error: Error) => void) {
    this.onResume = onResume;
    this.onCancel = onCancel;
  }

  resume(): void {
    if (this.done) return;
    this.done = true;
    this.onResume();
  }

  cancel(error: Error): void {
    if (this.done) return;
    this.done = true;
    this.onCancel(error);
  }
}

class GeneratorJob implements TaskJob {
  private readonly gen: Generator<SuspensionPoint, void, void>;
  private readonly completion: LaunchCompletion;
  private started: boolean = false;
  private finished: boolean = false;
  private waiter: Waiter | null = null;

  constructor(gen: Generator<SuspensionPoint, void, void>, completion: LaunchCompletion) {
    this.gen = gen;
    this.completion = completion;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.advance();
  }

  cancel(cause: Error | null): void {
    if (this.finished) return;
    const error = cause !== null ? cause : new CancellationException("Job was cancelled");
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter === null) {
      this.finished = true;
      return;
    }
    waiter.cancel(error);
  }

  private advance(): void {
    let result: IteratorResult<SuspensionPoint, void>;
    try {
      result = this.gen.next();
    } catch (thrown) {
      const converted = thrown instanceof Error ? thrown : new Error(String(thrown));
      this.finish(converted);
      return;
    }
    this.step(result);
  }

  private step(result: IteratorResult<SuspensionPoint, void>): void {
    if (this.finished) return;
    if (result.done) {
      this.finish(null);
      return;
    }
    const gate = result.value;
    const waiter = new Waiter(
      (): void => {
        this.waiter = null;
        this.advance();
      },
      (error: Error): void => {
        this.waiter = null;
        this.throwInto(error);
      },
    );
    this.waiter = waiter;
    gate.register(waiter);
  }

  private throwInto(error: Error): void {
    let result: IteratorResult<SuspensionPoint, void>;
    try {
      result = this.gen.throw(error);
    } catch (thrown) {
      const converted = thrown instanceof Error ? thrown : new Error(String(thrown));
      this.finish(converted);
      return;
    }
    this.step(result);
  }

  private finish(error: Error | null): void {
    if (this.finished) return;
    this.finished = true;
    if (error === null) {
      this.completion.onSuccess();
    } else if (error instanceof CancellationException) {
      this.completion.onCancellation(error);
    } else {
      this.completion.onFailure(error);
    }
    this.completion.onFinished();
  }
}

class GeneratorRuntime implements CoroutineRuntime<TaskScript> {
  launch(body: TaskScript, completion: LaunchCompletion): TaskJob {
    return new GeneratorJob(body(), completion);
  }
}

class IllegalStateException extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IllegalStateException";
  }
}

class RuntimeException extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeException";
  }
}

const noopError = (_key: string, _error: Error): void => {};

const rowsByName: Map<string, string[]> = new Map<string, string[]>();
const scenarioOrder: string[] = [];

function rec(name: string, text: string): void {
  let rows = rowsByName.get(name);
  if (rows === undefined) {
    rows = [];
    rowsByName.set(name, rows);
    scenarioOrder.push(name);
  }
  rows.push(text);
}

function stateOf(sch: LatestChapterTaskScheduler<string, TaskScript>, key: string): string {
  const state = sch.stateOf(key);
  return "run=" + String(state.running) + "|pending=" + String(state.pending);
}

function flags(d: TaskDeferred): string {
  return "completed=" + String(d.isCompleted()) + "|cancelled=" + String(d.isCancelled());
}

function outcome(d: TaskDeferred): string {
  if (!d.isCompleted()) return "pending";
  const error = d.settledError();
  if (error === null) return "ok";
  if (error instanceof CancellationException) return "cancelled";
  return "error:" + error.name + ":" + String(error.message);
}

// s1: 空闲时提交，block 同步完成 → 状态回落、完成值 ok
const sch1 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), noopError);
let log1 = "";
const d1 = sch1.submit("a", function* (): Generator<SuspensionPoint, void, void> {
  log1 += "a";
});
rec("s1_sync_complete", "state=" + stateOf(sch1, "a") + "|" + flags(d1) + "|outcome=" + outcome(d1) + "|log=" + log1);

// s2: block 挂起 → running；完成 gate 后回落
const sch2 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), noopError);
const g2 = new Gate();
let log2 = "";
const d2 = sch2.submit("a", function* (): Generator<SuspensionPoint, void, void> {
  log2 += "a1";
  yield g2;
  log2 += "a1x";
});
rec("s2_running_suspended", "state=" + stateOf(sch2, "a") + "|" + flags(d2) + "|log=" + log2);
g2.complete();
rec("s2_running_suspended", "state=" + stateOf(sch2, "a") + "|outcome=" + outcome(d2) + "|log=" + log2);

// s3: 运行中再提交 → pending；重复提交替换 pending 并取消旧 deferred；gate 完成后自动接续
const sch3 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), noopError);
const g3 = new Gate();
let log3 = "";
const da = sch3.submit("k", function* (): Generator<SuspensionPoint, void, void> {
  log3 += "k1";
  yield g3;
});
const db = sch3.submit("k", function* (): Generator<SuspensionPoint, void, void> {
  log3 += "k2";
});
const dc = sch3.submit("k", function* (): Generator<SuspensionPoint, void, void> {
  log3 += "k3";
});
rec("s3_pending_replace", "state=" + stateOf(sch3, "k") + "|run=" + flags(da) + "|old=" + flags(db) + "|new=" + flags(dc) + "|log=" + log3);
g3.complete();
rec("s3_pending_replace", "state=" + stateOf(sch3, "k") + "|run=" + outcome(da) + "|old=" + outcome(db) + "|new=" + outcome(dc) + "|log=" + log3);

// s4: cancel(key) 移除条目、取消 pending 与 running；重复 cancel 幂等
const sch4 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), noopError);
const g4 = new Gate();
let log4 = "";
const dr = sch4.submit("c", function* (): Generator<SuspensionPoint, void, void> {
  log4 += "c1";
  yield g4;
  log4 += "c1x";
});
const dp = sch4.submit("c", function* (): Generator<SuspensionPoint, void, void> {
  log4 += "c2";
});
rec("s4_cancel_key", "before=" + stateOf(sch4, "c") + "|run=" + flags(dr) + "|pending=" + flags(dp));
sch4.cancel("c");
rec("s4_cancel_key", "after=" + stateOf(sch4, "c") + "|run=" + outcome(dr) + "|pending=" + outcome(dp) + "|log=" + log4);
sch4.cancel("missing");
rec("s4_cancel_key", "missing=" + stateOf(sch4, "missing") + "|again=" + stateOf(sch4, "c"));

// s5: cancelIf 只取消命中 key，其余继续运行
const sch5 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), noopError);
const g5a = new Gate();
const g5b = new Gate();
const g5c = new Gate();
let log5 = "";
const d5a = sch5.submit("a1", function* (): Generator<SuspensionPoint, void, void> {
  log5 += "a1;";
  yield g5a;
});
const d5b = sch5.submit("a2", function* (): Generator<SuspensionPoint, void, void> {
  log5 += "a2;";
  yield g5b;
});
const d5c = sch5.submit("b1", function* (): Generator<SuspensionPoint, void, void> {
  log5 += "b1;";
  yield g5c;
  log5 += "b1x;";
});
sch5.cancelIf((key: string): boolean => key.startsWith("a"));
rec("s5_cancelif", "a1=" + stateOf(sch5, "a1") + "|a2=" + stateOf(sch5, "a2") + "|b1=" + stateOf(sch5, "b1"));
g5c.complete();
rec("s5_cancelif", "a1=" + outcome(d5a) + "|a2=" + outcome(d5b) + "|b1=" + outcome(d5c) + "|b1state=" + stateOf(sch5, "b1") + "|log=" + log5);

// s6: 运行中抛异常 → completeExceptionally + onError，条目清理
let errors6 = "";
const errorHandler6 = (key: string, error: Error): void => {
  errors6 += key + ":" + (error.message ?? "");
};
const sch6 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), errorHandler6);
const d6 = sch6.submit("e", function* (): Generator<SuspensionPoint, void, void> {
  throw new IllegalStateException("boom");
});
rec("s6_error_sync", "state=" + stateOf(sch6, "e") + "|" + flags(d6) + "|outcome=" + outcome(d6) + "|errors=" + errors6);

// s7: pending 被提升后抛异常 → 第二次 onError
let errors7 = "";
const errorHandler7 = (key: string, error: Error): void => {
  errors7 += key + ":" + (error.message ?? "");
};
const sch7 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), errorHandler7);
const g7 = new Gate();
let log7 = "";
const d71 = sch7.submit("p", function* (): Generator<SuspensionPoint, void, void> {
  log7 += "p1";
  yield g7;
});
const d72 = sch7.submit("p", function* (): Generator<SuspensionPoint, void, void> {
  throw new RuntimeException("late");
});
g7.complete();
rec("s7_error_pending", "state=" + stateOf(sch7, "p") + "|first=" + outcome(d71) + "|second=" + outcome(d72) + "|errors=" + errors7 + "|log=" + log7);

// s8: 成功路径不触发 onError
let errors8 = "";
const errorHandler8 = (key: string, _error: Error): void => {
  errors8 += key;
};
const sch8 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), errorHandler8);
const d81 = sch8.submit("ok", function* (): Generator<SuspensionPoint, void, void> {});
const d82 = sch8.submit("ok", function* (): Generator<SuspensionPoint, void, void> {});
rec("s8_success_no_error", "e1=" + outcome(d81) + "|e2=" + outcome(d82) + "|errors=" + errors8 + "|state=" + stateOf(sch8, "ok"));

// s9: block 内重入 submit，内层任务独立完成
const sch9 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), noopError);
let log9 = "";
const d9 = sch9.submit("r", function* (): Generator<SuspensionPoint, void, void> {
  log9 += "r-start;";
  const inner = sch9.submit("x", function* (): Generator<SuspensionPoint, void, void> {
    log9 += "x-run;";
  });
  log9 += "inner=" + outcome(inner) + ";";
  log9 += "xstate=" + stateOf(sch9, "x") + ";";
});
rec("s9_reentrant", "state=" + stateOf(sch9, "r") + "|" + flags(d9) + "|outcome=" + outcome(d9) + "|log=" + log9);

// s10: cancelAll 清空所有 key；gate 完成不再恢复
const sch10 = new LatestChapterTaskScheduler<string, TaskScript>(new GeneratorRuntime(), noopError);
const g10a = new Gate();
const g10b = new Gate();
let log10 = "";
const d10a = sch10.submit("a", function* (): Generator<SuspensionPoint, void, void> {
  log10 += "a;";
  yield g10a;
});
const d10b = sch10.submit("b", function* (): Generator<SuspensionPoint, void, void> {
  log10 += "b;";
  yield g10b;
});
rec("s10_cancelall", "a=" + stateOf(sch10, "a") + "|b=" + stateOf(sch10, "b") + "|log=" + log10);
sch10.cancelAll();
rec("s10_cancelall", "a=" + outcome(d10a) + "|b=" + outcome(d10b) + "|aState=" + stateOf(sch10, "a") + "|bState=" + stateOf(sch10, "b") + "|log=" + log10);
g10a.complete();
rec("s10_cancelall", "afterGate=" + stateOf(sch10, "a") + "|log=" + log10);

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
for (const name of scenarioOrder) {
  const rows = rowsByName.get(name) ?? [];
  scenarios.push({ scenario: name, pages: rows.map((text: string) => ({ text })) });
}
process.stdout.write(JSON.stringify(scenarios));
