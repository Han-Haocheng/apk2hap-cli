import {
  AiTaskManager,
  STATUS_FAILED,
  type AiArtifact,
  type AiTaskReporter,
  type AiTaskSnapshot,
  type Flow,
  type TaskFailure,
  type AiArtifactGateway,
} from "./aiTaskManager.ts";

type Scenario = { scenario: string; pages: { text: string }[] };
type Page = { text: string };

const order: string[] = [];
const rows: Map<string, string[]> = new Map<string, string[]>();

/** 与 harness/Main.kt 的 rec 同构：同一场景名累积多行，保持首次出现顺序。 */
function rec(name: string, text: string): void {
  const existing: string[] | undefined = rows.get(name);
  if (existing === undefined) {
    const list: string[] = [];
    list.push(text);
    rows.set(name, list);
    order.push(name);
    return;
  }
  existing.push(text);
}

function scenarioList(): Scenario[] {
  const out: Scenario[] = [];
  for (const name of order) {
    const texts: string[] | undefined = rows.get(name);
    const pages: Page[] = [];
    if (texts !== undefined) {
      for (const text of texts) {
        pages.push({ text: text });
      }
    }
    out.push({ scenario: name, pages: pages });
  }
  return out;
}

function q(v: string | null): string {
  return v === null ? "<null>" : "\"" + v + "\"";
}

function snap(s: AiTaskSnapshot | null): string {
  if (s === null) {
    return "<null>";
  }
  const chapter: string = s.chapterIndex === null ? "<null>" : String(s.chapterIndex);
  return "id=" + s.id + "|type=" + s.taskType + "|book=" + s.bookUrl + "|ch=" + chapter +
    "|st=" + String(s.status) + "|out=" + q(s.output) + "|err=" + q(s.errorMessage) +
    "|r=" + q(s.reasoning) + "|tools=[" + s.toolNames.join(", ") + "]";
}

type ArtifactSpec = {
  id: string;
  bookUrl: string;
  taskType: string;
  chapterIndex?: number | null;
  status?: number;
  output?: string | null;
  errorMessage?: string | null;
};

function artifact(spec: ArtifactSpec): AiArtifact {
  return {
    id: spec.id,
    taskType: spec.taskType,
    bookUrl: spec.bookUrl,
    chapterIndex: spec.chapterIndex === undefined ? null : spec.chapterIndex,
    status: spec.status === undefined ? 0 : spec.status,
    output: spec.output === undefined ? null : spec.output,
    errorMessage: spec.errorMessage === undefined ? null : spec.errorMessage,
    updatedAt: 0,
  };
}

function failure(name: string, message: string | null): TaskFailure {
  return { message: message, name: name };
}

class FakeGateway implements AiArtifactGateway {
  readonly upserts: string[] = [];
  upsertArtifact(artifact: AiArtifact): void {
    this.upserts.push("st=" + String(artifact.status) + ",out=" + q(artifact.output) + ",err=" + q(artifact.errorMessage));
  }
  dump(): string {
    return this.upserts.join("; ");
  }
}

// s1 空状态：两个观察端口都返回 null
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  rec("s1_initial", "task=" + snap(mgr.observeTask("t1").read()));
  rec("s1_initial", "book=" + snap(mgr.observeBookTask("b1", "summarize").read()));
  rec("s1_initial", "book-ch=" + snap(mgr.observeBookTask("b1", "summarize", 0).read()));
  rec("s1_initial", "gw=" + gw.dump());
}

// s2 正常路径：running 快照 → 报告员累积 → 终态用 work 返回值
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  let mid = "";
  const id: string = mgr.submit(artifact({ id: "t1", bookUrl: "b1", taskType: "summarize", chapterIndex: 3, output: "pre" }), (reporter: AiTaskReporter): string => {
    reporter.appendContent("A");
    reporter.appendContent("B");
    reporter.appendReasoning("think");
    reporter.reportToolCall("search");
    reporter.reportToolCall("search");
    reporter.reportToolCall("extract");
    mid = snap(mgr.observeTask("t1").read());
    return "final";
  });
  rec("s2_success", "id=" + id + "|mid[" + mid + "]");
  rec("s2_success", "final[" + snap(mgr.observeTask("t1").read()) + "]");
  rec("s2_success", "gw=" + gw.dump());
}

// s3 失败：errorMessage 取 localizedMessage；withProgress 保留 reason/tool
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  mgr.submit(artifact({ id: "t2", bookUrl: "b2", taskType: "summarize" }), (reporter: AiTaskReporter): string => {
    reporter.appendContent("partial");
    reporter.appendReasoning("r1");
    reporter.reportToolCall("t");
    throw failure("IllegalStateException", "boom");
  });
  rec("s3_failure", "final[" + snap(mgr.observeTask("t2").read()) + "]");
  rec("s3_failure", "gw=" + gw.dump());
}

// s4 失败但 Throwable 无 localizedMessage：回退到 simpleName
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  mgr.submit(artifact({ id: "t3", bookUrl: "b3", taskType: "translate" }), (): string => {
    throw failure("RuntimeException", null);
  });
  rec("s4_no_message", "final[" + snap(mgr.observeTask("t3").read()) + "]");
  rec("s4_no_message", "gw=" + gw.dump());
}

// s5 observeBookTask：lastOrNull 按插入序；更新既有 key 不改变位置；chapterIndex 过滤
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  mgr.submit(artifact({ id: "a1", bookUrl: "b1", taskType: "summarize", chapterIndex: 1 }), (): string => "one");
  mgr.submit(artifact({ id: "a2", bookUrl: "b1", taskType: "summarize", chapterIndex: 2 }), (): string => "two");
  const any: Flow<AiTaskSnapshot | null> = mgr.observeBookTask("b1", "summarize");
  rec("s5_book_selector", "any=" + snap(any.read()));
  rec("s5_book_selector", "ch1=" + snap(mgr.observeBookTask("b1", "summarize", 1).read()));
  rec("s5_book_selector", "ch5=" + snap(mgr.observeBookTask("b1", "summarize", 5).read()));
  rec("s5_book_selector", "other-type=" + snap(mgr.observeBookTask("b1", "translate").read()));
  mgr.submit(artifact({ id: "a1", bookUrl: "b1", taskType: "summarize", chapterIndex: 1 }), (): string => "one-again");
  rec("s5_book_selector", "after-rerun=" + snap(any.read()));
}

// s6 重试已失败工件：running 快照带旧 errorMessage，成功终态把它清空
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  let mid = "";
  const stale = artifact({ id: "t9", bookUrl: "b9", taskType: "summarize", status: STATUS_FAILED, errorMessage: "old-error" });
  mgr.submit(stale, (): string => {
    mid = snap(mgr.observeTask("t9").read());
    return "ok";
  });
  rec("s6_retry_stale", "mid[" + mid + "]");
  rec("s6_retry_stale", "final[" + snap(mgr.observeTask("t9").read()) + "]");
  rec("s6_retry_stale", "gw=" + gw.dump());
}

// s7 同一 id 完成后再提交：状态全部重置，工具名去重保持首次出现顺序
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  mgr.submit(artifact({ id: "t7", bookUrl: "b7", taskType: "summarize" }), (reporter: AiTaskReporter): string => {
    reporter.reportToolCall("a");
    reporter.reportToolCall("b");
    reporter.reportToolCall("a");
    reporter.appendReasoning("1");
    reporter.appendReasoning("2");
    return "r1";
  });
  rec("s7_reset", "first[" + snap(mgr.observeTask("t7").read()) + "]");
  mgr.submit(artifact({ id: "t7", bookUrl: "b7", taskType: "summarize" }), (): string => "r2");
  rec("s7_reset", "second[" + snap(mgr.observeTask("t7").read()) + "]");
  rec("s7_reset", "upserts=" + String(gw.upserts.length));
}

// s8 多任务聚合：三个任务互不串味，未知 id 返回 null
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  mgr.submit(artifact({ id: "p1", bookUrl: "b1", taskType: "summarize", chapterIndex: 0 }), (): string => "o1");
  mgr.submit(artifact({ id: "p2", bookUrl: "b1", taskType: "translate", chapterIndex: 0 }), (): string => "o2");
  mgr.submit(artifact({ id: "p3", bookUrl: "b2", taskType: "summarize" }), (): string => "o3");
  rec("s8_aggregate", "p1=" + snap(mgr.observeTask("p1").read()));
  rec("s8_aggregate", "p2=" + snap(mgr.observeTask("p2").read()));
  rec("s8_aggregate", "b2=" + snap(mgr.observeBookTask("b2", "summarize").read()));
  rec("s8_aggregate", "unknown=" + snap(mgr.observeTask("nope").read()));
  rec("s8_aggregate", "upserts=" + String(gw.upserts.length));
}

// s9 取消：CancellationException 不再落库、快照停在 running
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  mgr.submit(artifact({ id: "t8", bookUrl: "b8", taskType: "summarize", output: "seed" }), (reporter: AiTaskReporter): string => {
    reporter.appendReasoning("pre");
    throw failure("CancellationException", "stop");
  });
  rec("s9_cancellation", "final[" + snap(mgr.observeTask("t8").read()) + "]");
  rec("s9_cancellation", "gw=" + gw.dump());
}

// s10 边界：空串 output 与空串 message 都不等于 null
{
  const gw = new FakeGateway();
  const mgr = new AiTaskManager(gw);
  mgr.submit(artifact({ id: "e1", bookUrl: "", taskType: "", output: "" }), (): string => "");
  rec("s10_boundary", "empty[" + snap(mgr.observeTask("e1").read()) + "]");
  rec("s10_boundary", "book=" + snap(mgr.observeBookTask("", "").read()));
  mgr.submit(artifact({ id: "e2", bookUrl: "b1", taskType: "summarize" }), (): string => {
    throw failure("IllegalStateException", "");
  });
  rec("s10_boundary", "empty-msg[" + snap(mgr.observeTask("e2").read()) + "]");
}

process.stdout.write(JSON.stringify(scenarioList()));
