// 转写主体：app/src/main/java/io/legado/app/model/LatestChapterTaskScheduler.kt（126 行）
// 平台边界：协程调度器（CoroutineScope / launch / Job / CompletableDeferred）不在本文件实现，
// 由调用方注入 CoroutineRuntime<B> 承担「启动 / 挂起 / 恢复 / 取消」；本文件只转写调度表语义。
// 语义映射：
//   scope.launch(context, CoroutineStart.LAZY) { ... } → runtime.launch(body, completion) + job.start()
//   try { block } catch (CancellationException) { result.cancel } catch (Throwable) { result.completeExceptionally + onError }
//   finally { onTaskFinished } → LaunchCompletion.onSuccess / onCancellation / onFailure / onFinished（runtime 保证顺序）
//   CompletableDeferred<Unit> → TaskDeferred；Job → TaskJob；synchronized(lock) 由 JS 单线程串行执行等价替代。

export class CancellationException extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CancellationException";
  }
}

export class TaskDeferred {
  private state: number = 0;
  private failure: Error | null = null;

  isActive(): boolean {
    return this.state === 0;
  }

  isCompleted(): boolean {
    return this.state !== 0;
  }

  isCancelled(): boolean {
    return this.state === 2;
  }

  complete(): boolean {
    if (this.state !== 0) return false;
    this.state = 1;
    return true;
  }

  completeExceptionally(error: Error): boolean {
    if (this.state !== 0) return false;
    this.state = 2;
    this.failure = error;
    return true;
  }

  cancel(cause: Error | null): boolean {
    if (this.state !== 0) return false;
    this.state = 2;
    this.failure = cause !== null ? cause : new CancellationException("Deferred was cancelled");
    return true;
  }

  settledError(): Error | null {
    return this.failure;
  }
}

export interface TaskJob {
  start(): void;
  cancel(cause: Error | null): void;
}

export interface LaunchCompletion {
  onSuccess(): void;
  onCancellation(error: Error): void;
  onFailure(error: Error): void;
  onFinished(): void;
}

export interface CoroutineRuntime<B> {
  launch(body: B, completion: LaunchCompletion): TaskJob;
}

export interface SuspendedTask {
  resume(): void;
  cancel(error: Error): void;
}

export interface SuspensionPoint {
  register(waiter: SuspendedTask): void;
}

export class TaskState {
  readonly running: boolean;
  readonly pending: boolean;

  constructor(running: boolean = false, pending: boolean = false) {
    this.running = running;
    this.pending = pending;
  }
}

class TaskToken {}

class TaskRunning {
  readonly token: TaskToken;
  readonly job: TaskJob;

  constructor(token: TaskToken, job: TaskJob) {
    this.token = token;
    this.job = job;
  }
}

class TaskRequest<B> {
  readonly body: B;
  readonly result: TaskDeferred;

  constructor(body: B) {
    this.body = body;
    this.result = new TaskDeferred();
  }
}

class TaskEntry<B> {
  running: TaskRunning | null = null;
  pending: TaskRequest<B> | null = null;
}

export class LatestChapterTaskScheduler<K, B> {
  private readonly runtime: CoroutineRuntime<B>;
  private readonly onError: (key: K, error: Error) => void;
  private readonly entries: Map<K, TaskEntry<B>> = new Map<K, TaskEntry<B>>();

  constructor(runtime: CoroutineRuntime<B>, onError: (key: K, error: Error) => void) {
    this.runtime = runtime;
    this.onError = onError;
  }

  submit(key: K, body: B): TaskDeferred {
    const request = new TaskRequest<B>(body);
    let entry = this.entries.get(key);
    if (entry === undefined) {
      entry = new TaskEntry<B>();
      this.entries.set(key, entry);
    }
    if (entry.running === null) {
      this.startLocked(key, entry, request);
    } else {
      const previous = entry.pending;
      if (previous !== null) {
        previous.result.cancel(new CancellationException("Replaced by a newer chapter task"));
      }
      entry.pending = request;
    }
    return request.result;
  }

  cancel(key: K): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    if (entry.pending !== null) entry.pending.result.cancel(null);
    const running = entry.running;
    if (running !== null) running.job.cancel(null);
  }

  cancelAll(): void {
    this.cancelIf((): boolean => true);
  }

  cancelIf(predicate: (key: K) => boolean): void {
    const jobs: TaskJob[] = [];
    const keys: K[] = [];
    for (const key of this.entries.keys()) keys.push(key);
    for (const key of keys) {
      if (!predicate(key)) continue;
      const entry = this.entries.get(key);
      if (entry === undefined) continue;
      this.entries.delete(key);
      if (entry.pending !== null) entry.pending.result.cancel(null);
      if (entry.running !== null) jobs.push(entry.running.job);
    }
    for (const job of jobs) job.cancel(null);
  }

  stateOf(key: K): TaskState {
    const entry = this.entries.get(key);
    if (entry === undefined) return new TaskState();
    return new TaskState(entry.running !== null, entry.pending !== null);
  }

  private startLocked(key: K, entry: TaskEntry<B>, request: TaskRequest<B>): void {
    const token = new TaskToken();
    const result = request.result;
    const completion: LaunchCompletion = {
      onSuccess: (): void => {
        result.complete();
      },
      onCancellation: (error: Error): void => {
        result.cancel(error);
      },
      onFailure: (error: Error): void => {
        result.completeExceptionally(error);
        this.onError(key, error);
      },
      onFinished: (): void => {
        this.onTaskFinished(key, token);
      },
    };
    const job = this.runtime.launch(request.body, completion);
    entry.running = new TaskRunning(token, job);
    job.start();
  }

  private onTaskFinished(key: K, token: TaskToken): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    const running = entry.running;
    if (running === null || running.token !== token) return;
    entry.running = null;
    const next = entry.pending;
    entry.pending = null;
    if (next === null) {
      this.entries.delete(key);
    } else {
      this.startLocked(key, entry, next);
    }
  }
}
