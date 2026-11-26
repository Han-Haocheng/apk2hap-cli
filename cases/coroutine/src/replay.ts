// 与 harness/Main.kt 一一对应的 12 个场景（同一顺序、同一文本格式）。
import { ActivelyCancelException, CancellationException, CONTEXT_IO, Coroutine, Job, Loop, Semaphore, advanceTimeBy } from "./coroutine.ts";
import type { Err, Gen, Scope } from "./coroutine.ts";

const loop = new Loop();
const pages = new Map<string, Array<{ text: string }>>();
const trace: Array<string> = [];

function rec(scenario: string, line: string): void {
  const rows = pages.get(scenario);
  if (rows === undefined) {
    pages.set(scenario, [{ text: line }]);
    return;
  }
  rows.push({ text: line });
}

function mark(item: string): void {
  trace.push(item);
}

function traceText(): string {
  return trace.join(",");
}

function text(value: string | number | boolean | null): string {
  return value === null ? "null" : String(value);
}

function queued(): number {
  return loop.pending();
}

function kindOf(error: Err | null): string {
  if (error === null) {
    return "none";
  }
  if (error instanceof ActivelyCancelException) {
    return "actively";
  }
  if (error instanceof CancellationException) {
    return "cancelled";
  }
  return "error:" + text(error.message);
}

// s1 正常链：start → body → success → finally
const c1 = Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  return 21 * 2;
})
  .onStart(function* (): Gen<void> {
    mark("start");
  })
  .onSuccess(function* (_scope: Scope, value: number): Gen<void> {
    mark("success:" + text(value));
  })
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    mark("error:" + text(error.message));
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  });
loop.drain();
rec("s1_success_chain", "trace=" + traceText());
rec("s1_success_chain", "active=" + text(c1.isActive) + "|completed=" + text(c1.isCompleted) + "|cancelled=" + text(c1.isCancelled));
trace.length = 0;

// s2 异常链
const c2 = Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  throw new Error("boom");
})
  .onSuccess(function* (): Gen<void> {
    mark("success");
  })
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    mark("error:" + text(error.message));
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  });
loop.drain();
rec("s2_error_chain", "trace=" + traceText());
rec("s2_error_chain", "completed=" + text(c2.isCompleted) + "|cancelled=" + text(c2.isCancelled) + "|active=" + text(c2.isActive));
trace.length = 0;

// s3 onErrorReturn(值)
Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  throw new Error("boom");
})
  .onErrorReturn(7)
  .onSuccess(function* (_scope: Scope, value: number): Gen<void> {
    mark("success:" + text(value));
  })
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    mark("error:" + text(error.message));
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  });
loop.drain();
rec("s3_error_return_value", "trace=" + traceText());
trace.length = 0;

// s4 onErrorReturn(null)
Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  throw new Error("boom");
})
  .onErrorReturn(null)
  .onSuccess(function* (_scope: Scope, value: number): Gen<void> {
    mark("success:" + text(value));
  })
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    mark("error:" + text(error.message));
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  });
loop.drain();
rec("s4_error_return_null", "trace=" + traceText());
trace.length = 0;

// s5 timeout 命中
let error5: Err | null = null;
Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  yield* advanceTimeBy(loop, 500);
  return 1;
})
  .timeout(300)
  .onSuccess(function* (_scope: Scope, value: number): Gen<void> {
    mark("success:" + text(value));
  })
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    error5 = error;
    mark("error:" + text(error.message));
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  });
loop.drain();
rec("s5_timeout_hit", "trace=" + traceText());
rec("s5_timeout_hit", "kind=" + kindOf(error5));
trace.length = 0;

// s6 timeout 未命中
Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  yield* advanceTimeBy(loop, 200);
  return 5;
})
  .timeout(1000)
  .onSuccess(function* (_scope: Scope, value: number): Gen<void> {
    mark("success:" + text(value));
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  });
loop.drain();
rec("s6_timeout_ok", "trace=" + traceText());
trace.length = 0;

// s7 信号量 1 许可
const semaphore = new Semaphore(1);
Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("a.in");
  yield* advanceTimeBy(loop, 5);
  mark("a.out");
  return 1;
}, { semaphore })
  .onSuccess(function* (): Gen<void> {
    mark("a.done");
  });
Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("b.in");
  return 2;
}, { semaphore })
  .onSuccess(function* (): Gen<void> {
    mark("b.done");
  });
loop.drain();
rec("s7_semaphore_serial", "trace=" + traceText());
trace.length = 0;

// s8 父作用域取消
const parentJob = new Job(null);
const c8 = Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  yield* advanceTimeBy(loop, 10);
  return 1;
}, { scopeJob: parentJob })
  .onCancel(function* (): Gen<void> {
    mark("cancel");
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  })
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    mark("error:" + text(error.message));
  });
let cause8 = "none";
c8.invokeOnCompletion((cause: Err | null): void => {
  cause8 = kindOf(cause);
});
loop.drain(1);
rec("s8_parent_cancel", "before=" + traceText() + "|queued=" + text(queued()));
parentJob.cancel(null);
loop.drain();
rec("s8_parent_cancel", "trace=" + traceText() + "|cause=" + cause8 + "|cancelled=" + text(c8.isCancelled) + "|completed=" + text(c8.isCompleted));
trace.length = 0;

// s9 主动取消
const c9 = Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  yield* advanceTimeBy(loop, 10);
  return 1;
})
  .onCancel(function* (): Gen<void> {
    mark("cancel");
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  })
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    mark("error:" + text(error.message));
  });
let cause9 = "none";
c9.invokeOnCompletion((cause: Err | null): void => {
  cause9 = kindOf(cause);
});
loop.drain(1);
c9.cancel();
loop.drain();
rec("s9_actively_cancel", "trace=" + traceText() + "|cause=" + cause9 + "|cancelled=" + text(c9.isCancelled) + "|completed=" + text(c9.isCompleted));
trace.length = 0;

// s10 LAZY 启动状态
const c10 = Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  return 9;
}, { lazyStart: true })
  .onSuccess(function* (_scope: Scope, value: number): Gen<void> {
    mark("success:" + text(value));
  });
rec("s10_lazy_start", "before=active:" + text(c10.isActive) + "|completed:" + text(c10.isCompleted) +
  "|cancelled:" + text(c10.isCancelled) + "|queued:" + text(queued()));
c10.start();
rec("s10_lazy_start", "afterStart=queued:" + text(queued()));
loop.drain();
rec("s10_lazy_start", "trace=" + traceText() + "|completed:" + text(c10.isCompleted) + "|active:" + text(c10.isActive));
trace.length = 0;

// s11 未启动即取消
const c11 = Coroutine.async<number>(loop, function* (): Gen<number> {
  mark("body");
  return 1;
}, { lazyStart: true })
  .onCancel(function* (): Gen<void> {
    mark("cancel");
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  });
c11.cancel();
loop.drain();
rec("s11_cancel_before_start", "trace=" + traceText() + "|cancelled=" + text(c11.isCancelled) + "|completed=" + text(c11.isCompleted));
trace.length = 0;

// s12 回调带上下文 + 链式同一实例
const c12 = Coroutine.async<number>(loop, function* (): Gen<number> {
  return 3;
});
const chained = c12.timeout(50)
  .onSuccess(function* (_scope: Scope, value: number): Gen<void> {
    mark("success:" + text(value));
  }, CONTEXT_IO)
  .onError(function* (_scope: Scope, error: Err): Gen<void> {
    mark("error:" + text(error.message));
  })
  .onFinally(function* (): Gen<void> {
    mark("finally");
  }, CONTEXT_IO);
loop.drain();
rec("s12_callback_context", "trace=" + traceText() + "|same=" + text(chained === c12));

const scenarios = Array.from(pages.entries()).map((entry) => ({ scenario: entry[0], pages: entry[1] }));
process.stdout.write(JSON.stringify(scenarios));
