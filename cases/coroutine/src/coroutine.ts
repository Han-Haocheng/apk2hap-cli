// Coroutine.kt（254 行）+ ActivelyCancelException.kt（12 行）的 TS 转写。
// 调度语义来自边界替身（kotlinx.coroutines / sync.Semaphore / printOnDebug），
// 语义约定与证据边界见 cases/coroutine/README.md「语义要点」与「证据边界」。
// 类型规则：全部显式标注，不使用动态类型与断言式常量（约束见 README「证据边界」）。

export type Err = Error;

export class CancellationException extends Error {}

export class ActivelyCancelException extends CancellationException {}

export class TimeoutCancellationException extends CancellationException {}

/** 挂起点的统一形态：register 交给宿主（定时器/信号量/取消）决定何时恢复。 */
export interface Suspend {
  register: (resume: Resume) => void;
}

export interface Resume {
  ok: () => void;
  fail: (error: Err) => void;
}

/** Generator 与 Kotlin 的 suspend 一一对应：yield = 挂起点。 */
export type Gen<T> = Generator<Suspend, T, void>;

/** 作用域只携带 Job，等价于替身里的 CoroutineContext + Job 元素。 */
export interface Scope {
  readonly job: Job | null;
}

export type VoidCallback = (scope: Scope) => Gen<void>;

export type ValueCallback<T> = (scope: Scope, value: T) => Gen<void>;

/** 回调上下文标记：替身不切线程，只保留 Kotlin 侧的 withContext 分支形态。 */
export interface ContextToken {
  readonly label: string;
}

export const CONTEXT_IO: ContextToken = { label: "IO" };

function* emptyGenerator(): Gen<void> {
}

/** Job：状态位与完成处理器，对应替身 StubJob（父 Job 取消级联到子 Job）。 */
export class Job {
  private readonly parent: Job | null;
  private readonly children: Array<Job>;
  private readonly handlers: Array<(cause: Err | null) => void>;
  private pendingFail: ((error: Err) => void) | null;
  private completed: boolean;
  private cancelled: boolean;
  private began: boolean;
  private cause: Err | null;

  constructor(parent: Job | null) {
    this.parent = parent;
    this.children = [];
    this.handlers = [];
    this.pendingFail = null;
    this.completed = false;
    this.cancelled = false;
    this.began = false;
    this.cause = null;
    if (parent !== null) {
      parent.children.push(this);
    }
  }

  get isActive(): boolean {
    return !this.cancelled && !this.completed;
  }

  get isCompleted(): boolean {
    return this.completed;
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  get completionCause(): Err | null {
    return this.cause;
  }

  hasBegan(): boolean {
    return this.began;
  }

  markBegan(): void {
    this.began = true;
  }

  setPendingFail(hook: (error: Err) => void): void {
    this.pendingFail = hook;
  }

  clearPendingFail(): void {
    this.pendingFail = null;
  }

  invokeOnCompletion(handler: (cause: Err | null) => void): void {
    if (this.completed) {
      handler(this.cause);
      return;
    }
    this.handlers.push(handler);
  }

  cancel(cause: Err | null): boolean {
    if (this.completed) {
      return false;
    }
    const effective: Err = cause === null ? new CancellationException("Job was cancelled") : cause;
    this.cancelled = true;
    if (this.cause === null) {
      this.cause = effective;
    }
    for (const child of this.children.slice()) {
      child.cancel(effective);
    }
    const hook = this.pendingFail;
    this.pendingFail = null;
    if (hook !== null) {
      hook(effective);
    }
    if (!this.began) {
      this.began = true;
      this.finish(effective);
    }
    return true;
  }

  finish(error: Err | null): void {
    if (this.completed) {
      return;
    }
    this.completed = true;
    if (error !== null) {
      this.cause = error;
      if (error instanceof CancellationException) {
        this.cancelled = true;
      }
    }
    if (this.parent !== null) {
      const index = this.parent.children.indexOf(this);
      if (index >= 0) {
        this.parent.children.splice(index, 1);
      }
    }
    this.pendingFail = null;
    const snapshot = this.handlers.slice();
    this.handlers.length = 0;
    for (const handler of snapshot) {
      handler(this.cause);
    }
  }
}

export interface Deadline {
  at: number;
  label: number;
}

export interface ErrorReturnValue<T> {
  value: T | null;
}

/** 单线程 FIFO 事件循环：launch 只入队，drain 才推进（确定性来源）。 */
export class Loop {
  nowMillis: number;
  readonly deadlines: Array<Deadline>;
  currentJob: Job | null;
  private readonly queue: Array<() => void>;
  private pumping: boolean;

  constructor() {
    this.nowMillis = 0;
    this.deadlines = [];
    this.currentJob = null;
    this.queue = [];
    this.pumping = false;
  }

  enqueue(task: () => void): void {
    this.queue.push(task);
  }

  pending(): number {
    return this.queue.length;
  }

  advance(millis: number): void {
    this.nowMillis += millis;
  }

  drain(limit: number = -1): number {
    if (this.pumping) {
      return 0;
    }
    this.pumping = true;
    let ran = 0;
    try {
      while (this.queue.length > 0 && (limit < 0 || ran < limit)) {
        const task = this.queue.shift();
        if (task !== undefined) {
          task();
          ran += 1;
        }
      }
    } finally {
      this.pumping = false;
    }
    return ran;
  }
}

function step(loop: Loop, job: Job, gen: Gen<void>, thrown: Err | null): void {
  const previous = loop.currentJob;
  loop.currentJob = job;
  let result: IteratorResult<Suspend, void>;
  try {
    result = thrown === null ? gen.next() : gen.throw(thrown);
  } catch (error) {
    loop.currentJob = previous;
    job.finish(error as Err);
    return;
  }
  loop.currentJob = previous;
  if (result.done === true) {
    job.finish(null);
    return;
  }
  let settled = false;
  const resume: Resume = {
    ok: (): void => {
      if (settled) {
        return;
      }
      settled = true;
      job.clearPendingFail();
      step(loop, job, gen, null);
    },
    fail: (error: Err): void => {
      if (settled) {
        return;
      }
      settled = true;
      job.clearPendingFail();
      step(loop, job, gen, error);
    },
  };
  result.value.register(resume);
}

function runTask(loop: Loop, job: Job, body: () => Gen<void>): void {
  let gen: Gen<void>;
  try {
    gen = body();
  } catch (error) {
    job.finish(error as Err);
    return;
  }
  step(loop, job, gen, null);
}

function beginTask(loop: Loop, job: Job, body: () => Gen<void>): void {
  if (job.hasBegan() || job.isCompleted) {
    return;
  }
  job.markBegan();
  if (job.isCancelled) {
    job.finish(job.completionCause);
    return;
  }
  runTask(loop, job, body);
}

/** 虚拟时钟推进：越过最近截止点时从挂起点抛超时（对应替身 advanceTimeBy）。 */
export function advanceTimeBy(loop: Loop, millis: number): Gen<void> {
  return (function* (): Gen<void> {
    yield {
      register: (resume: Resume): void => {
        let consumed = false;
        const cancelHook = (error: Err): void => {
          if (consumed) {
            return;
          }
          consumed = true;
          resume.fail(error);
        };
        loop.enqueue((): void => {
          if (consumed) {
            return;
          }
          consumed = true;
          loop.advance(millis);
          const last = loop.deadlines.length > 0 ? loop.deadlines[loop.deadlines.length - 1] : null;
          if (last !== null && loop.nowMillis > last.at) {
            resume.fail(new TimeoutCancellationException("Timed out waiting for " + String(last.label) + " ms"));
          } else {
            resume.ok();
          }
        });
        const current = loop.currentJob;
        if (current !== null) {
          current.setPendingFail(cancelHook);
        }
      },
    };
  })();
}

/** 信号量：许可用尽时 acquire 挂起，release 时入队唤醒（对应替身 sync.Semaphore）。 */
export class Semaphore {
  private available: number;
  private readonly waiters: Array<Resume>;

  constructor(permits: number) {
    this.available = permits;
    this.waiters = [];
  }

  private tryAcquire(): boolean {
    if (this.available > 0) {
      this.available -= 1;
      return true;
    }
    return false;
  }

  acquire(loop: Loop): Gen<void> {
    if (this.tryAcquire()) {
      return emptyGenerator();
    }
    const semaphore = this;
    return (function* (): Gen<void> {
      yield {
        register: (resume: Resume): void => {
          let consumed = false;
          const waiter: Resume = {
            ok: (): void => {
              if (consumed) {
                return;
              }
              consumed = true;
              resume.ok();
            },
            fail: (error: Err): void => {
              if (consumed) {
                return;
              }
              consumed = true;
              resume.fail(error);
            },
          };
          semaphore.waiters.push(waiter);
          const current = loop.currentJob;
          if (current !== null) {
            current.setPendingFail(waiter.fail);
          }
        },
      };
    })();
  }

  release(loop: Loop): void {
    if (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter !== undefined) {
        loop.enqueue((): void => {
          waiter.ok();
        });
      }
      return;
    }
    this.available += 1;
  }
}

export interface AsyncOptions {
  scopeJob?: Job | null;
  semaphore?: Semaphore | null;
  lazyStart?: boolean;
}

/**
 * 链式协程：对应 Coroutine<T>。init 里即 launch，回调在构造后注册，
 * 因此真正执行发生在 Loop.drain（与替身「launch 只入队」一致）。
 */
export class Coroutine<T> {
  private readonly loop: Loop;
  private readonly job: Job;
  private readonly body: () => Gen<T>;
  private readonly semaphore: Semaphore | null;
  private startCallback: VoidCallback | null;
  private successCallback: ValueCallback<T> | null;
  private errorCallback: ValueCallback<Err> | null;
  private finallyCallback: VoidCallback | null;
  private cancelCallback: VoidCallback | null;
  private timeMillis: number | null;
  private errorReturn: ErrorReturnValue<T> | null;

  constructor(loop: Loop, scopeJob: Job | null, body: () => Gen<T>, semaphore: Semaphore | null, lazyStart: boolean) {
    this.loop = loop;
    this.body = body;
    this.semaphore = semaphore;
    this.startCallback = null;
    this.successCallback = null;
    this.errorCallback = null;
    this.finallyCallback = null;
    this.cancelCallback = null;
    this.timeMillis = null;
    this.errorReturn = null;
    this.job = new Job(scopeJob);
    if (!lazyStart) {
      this.startInternal();
    }
  }

  static async<T>(loop: Loop, body: () => Gen<T>, options: AsyncOptions = {}): Coroutine<T> {
    const scopeJob = options.scopeJob === undefined ? null : options.scopeJob;
    const semaphore = options.semaphore === undefined ? null : options.semaphore;
    const lazyStart = options.lazyStart === undefined ? false : options.lazyStart;
    return new Coroutine<T>(loop, scopeJob, body, semaphore, lazyStart);
  }

  get isActive(): boolean {
    return this.job.isActive;
  }

  get isCompleted(): boolean {
    return this.job.isCompleted;
  }

  get isCancelled(): boolean {
    return this.job.isCancelled;
  }

  timeout(timeMillis: number): Coroutine<T> {
    this.timeMillis = timeMillis;
    return this;
  }

  onErrorReturn(value: T | null): Coroutine<T> {
    this.errorReturn = { value };
    return this;
  }

  onStart(block: VoidCallback): Coroutine<T> {
    this.startCallback = block;
    return this;
  }

  onSuccess(block: ValueCallback<T>, context: ContextToken | null = null): Coroutine<T> {
    // context 只记录调用形态：替身不切线程，dispatch 分支与无 context 一致。
    this.successCallback = block;
    return this;
  }

  onError(block: ValueCallback<Err>, context: ContextToken | null = null): Coroutine<T> {
    this.errorCallback = block;
    return this;
  }

  onFinally(block: VoidCallback, context: ContextToken | null = null): Coroutine<T> {
    this.finallyCallback = block;
    return this;
  }

  onCancel(block: VoidCallback, context: ContextToken | null = null): Coroutine<T> {
    this.cancelCallback = block;
    const job = this.job;
    const self = this;
    job.invokeOnCompletion((cause: Err | null): void => {
      // 主动取消（ActivelyCancelException）不走这条：与上游判断一致。
      if (cause instanceof CancellationException && !(cause instanceof ActivelyCancelException)) {
        if (self.cancelCallback !== null) {
          self.dispatchCancelCallback();
        }
      }
    });
    return this;
  }

  invokeOnCompletion(handler: (cause: Err | null) => void): void {
    this.job.invokeOnCompletion(handler);
  }

  start(): void {
    this.startInternal();
  }

  cancel(cause: Err | null = null): void {
    if (!this.job.isCancelled) {
      this.job.cancel(cause === null ? new ActivelyCancelException("Coroutine was cancelled") : cause);
    }
    if (this.cancelCallback !== null) {
      // 对应 cancel 方法里的 DEFAULT.launch(executeContext) { ... } 直派。
      this.dispatchCancelCallback();
    }
  }

  private startInternal(): void {
    const loop = this.loop;
    const job = this.job;
    const self = this;
    loop.enqueue((): void => {
      beginTask(loop, job, (): Gen<void> => self.run());
    });
  }

  private dispatchCancelCallback(): void {
    const callback = this.cancelCallback;
    if (callback === null) {
      return;
    }
    const loop = this.loop;
    loop.enqueue((): void => {
      const detached = new Job(null);
      runTask(loop, detached, (): Gen<void> => callback({ job: detached }));
    });
  }

  private *dispatchVoid(scope: Scope, callback: VoidCallback): Gen<void> {
    // 上游 dispatchVoidCallback 没有 isActive 守卫：取消后 onFinally 仍会执行。
    yield* callback(scope);
  }

  private *dispatchValue<V>(scope: Scope, value: V, callback: ValueCallback<V>): Gen<void> {
    // 上游 dispatchCallback 先判 scope.isActive：取消后 onSuccess/onError 都不执行。
    if (scope.job !== null && !scope.job.isActive) {
      return;
    }
    yield* callback(scope, value);
  }

  private *withTimeout(millis: number, block: () => Gen<T>): Gen<T> {
    this.loop.deadlines.push({ at: this.loop.nowMillis + millis, label: millis });
    try {
      return yield* block();
    } finally {
      this.loop.deadlines.pop();
    }
  }

  private *executeBlock(block: () => Gen<T>): Gen<T> {
    if (this.timeMillis !== null && this.timeMillis > 0) {
      return yield* this.withTimeout(this.timeMillis, block);
    }
    return yield* block();
  }

  private ensureActive(): void {
    if (!this.job.isActive) {
      throw new CancellationException("Job is not active");
    }
  }

  /** 对应 executeInternal 里的 launch 体。 */
  private *run(): Gen<void> {
    const scope: Scope = { job: this.job };
    if (this.semaphore !== null) {
      yield* this.semaphore.acquire(this.loop);
    }
    let failure: Err | null = null;
    try {
      if (this.startCallback !== null) {
        yield* this.dispatchVoid(scope, this.startCallback);
      }
      this.ensureActive();
      const value: T = yield* this.executeBlock(this.body);
      this.ensureActive();
      if (this.successCallback !== null) {
        yield* this.dispatchValue<T>(scope, value, this.successCallback);
      }
    } catch (error) {
      failure = error as Err;
    }
    try {
      if (failure !== null) {
        // 对应 e.printOnDebug()：日志替身，无输出。
        let consume = false;
        if (this.errorReturn !== null) {
          const fallback: T | null = this.errorReturn.value;
          if (fallback !== null) {
            if (this.successCallback !== null) {
              yield* this.dispatchValue<T>(scope, fallback, this.successCallback);
            }
            consume = true;
          }
        }
        if (!consume && this.errorCallback !== null) {
          yield* this.dispatchValue<Err>(scope, failure, this.errorCallback);
        }
      }
    } finally {
      try {
        if (this.finallyCallback !== null) {
          yield* this.dispatchVoid(scope, this.finallyCallback);
        }
      } finally {
        if (this.semaphore !== null) {
          this.semaphore.release(this.loop);
        }
      }
    }
  }
}
