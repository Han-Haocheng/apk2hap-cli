import { ProgressManagerStore, type DownloadProgress, type ProgressListener } from "./store.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];

function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

const store = new ProgressManagerStore();
const log: string[] = [];

const l1: ProgressListener = (c, p, b, t) => {
  log.push("L1:" + String(c) + "/" + String(p) + "/" + String(b) + "/" + String(t));
};
const l2: ProgressListener = (c, p, b, t) => {
  log.push("L2:" + String(c) + "/" + String(p) + "/" + String(b) + "/" + String(t));
};

function reset(urls: string[]): void {
  for (const u of urls) {
    store.removeListener(u);
  }
  store.drain();
  log.length = 0;
}

function takeLog(): string {
  if (log.length === 0) {
    return "-";
  }
  const out = log.join(";");
  log.length = 0;
  return out;
}

function brief(p: DownloadProgress): string {
  return "url=" + p.url + "|pct=" + String(p.percentage) + "|read=" + String(p.bytesRead) +
    "|total=" + String(p.totalBytes) + "|done=" + String(p.isComplete);
}

function drainAll(): string {
  const rows = store.drain();
  if (rows.length === 0) {
    return "-";
  }
  return rows.map(brief).join(";");
}

function hasListener(url: string): boolean {
  return store.getProgressListener(url) !== null;
}

const base = "https://img.example.com/a.jpg";
const opt = base + ",{\"headers\":{\"Referer\":\"x\"}}";

// s1 addListener：key 规范化 + 注册后立即回调 (false,1,0,0)
reset([base, opt]);
store.addListener(opt, l1);
push("s1_add_listener", [
  "callbacks=" + takeLog(),
  "byRaw=" + String(hasListener(base)) + "|byOpt=" + String(hasListener(opt)) +
    "|unknown=" + String(hasListener("https://img.example.com/none.jpg")),
  "emitted=" + drainAll(),
]);

// s2 无消费者：hasConsumer=false，不回调不发射
reset([base, opt]);
store.onProgress(base, 10, 100);
push("s2_no_consumer", ["callbacks=" + takeLog(), "emitted=" + drainAll()]);

// s3 totalBytes<=0：有监听器也直接返回
reset([base, opt]);
store.addListener(base, l1);
log.length = 0;
store.onProgress(base, 50, 0);
push("s3_no_content_length", ["callbacks=" + takeLog(), "emitted=" + drainAll()]);

// s4 百分比取整：33/66/12/87
reset([base, opt]);
store.addListener(base, l1);
log.length = 0;
store.onProgress(base, 1, 3);
store.onProgress(base, 2, 3);
store.onProgress(base, 1, 8);
store.onProgress(base, 7, 8);
push("s4_percentage", ["callbacks=" + takeLog(), "emitted=" + drainAll()]);

// s5 clamp 到 100 + 完成即注销；负读数 clamp 到 0
reset([base, opt]);
store.addListener(base, l1);
log.length = 0;
store.onProgress(base, 150, 100);
const s5rows = [
  "callbacks=" + takeLog(),
  "afterComplete_hasListener=" + String(hasListener(base)),
  "emitted=" + drainAll(),
];
store.addListener(base, l1);
log.length = 0;
store.onProgress(base, -5, 100);
s5rows.push("negCallbacks=" + takeLog());
push("s5_clamp", s5rows);

// s6 两个监听器：逐个移除，空了就删 key
reset([base, opt]);
store.addListener(base, l1);
store.addListener(base, l2);
log.length = 0;
store.onProgress(base, 25, 100);
const s6rows = ["both=" + takeLog()];
store.removeOneListener(base, l1);
s6rows.push("afterRemoveL1_has=" + String(hasListener(base)));
store.onProgress(base, 50, 100);
s6rows.push("onlyL2=" + takeLog());
store.removeOneListener(base, l2);
s6rows.push("afterRemoveL2_has=" + String(hasListener(base)));
push("s6_two_listeners", s6rows);

// s7 重复注册同一监听器：先 remove 再 add，只留一份
reset([base, opt]);
store.addListener(base, l1);
store.addListener(base, l1);
const s7rows = ["onAdd=" + takeLog()];
store.onProgress(base, 10, 100);
s7rows.push("onProgress=" + takeLog());
push("s7_duplicate_add", s7rows);

// s8 只有 Flow 订阅者（无监听器）：仍发射，payload 保留原始 url（含选项）
reset([base, opt]);
store.subscribe();
store.onProgress(opt, 30, 120);
const s8rows = [
  "callbacks=" + takeLog(),
  "emitted=" + drainAll(),
  "subscribers=" + String(store.subscriptionCount.value),
];
store.unsubscribe();
push("s8_flow_only", s8rows);

// s9 回调用规范化 key，事件用原始 url（带选项）
reset([base, opt]);
store.addListener(base, l1);
log.length = 0;
store.onProgress(opt, 40, 80);
push("s9_raw_url_event", ["callbacks=" + takeLog(), "emitted=" + drainAll()]);

// s10 removeListener(url)：整条 key 全清
reset([base, opt]);
store.addListener(base, l1);
log.length = 0;
store.removeListener(base);
const s10rows = ["has=" + String(hasListener(base))];
store.onProgress(base, 10, 100);
s10rows.push("callbacks=" + takeLog());
s10rows.push("emitted=" + drainAll());
push("s10_remove_all", s10rows);

// s11 getUrlNoOption 边界：逗号后无花括号不切；有空格仍切
const noBrace = "https://img.example.com/p,1.jpg";
const spaced = "https://img.example.com/b.jpg , {\"a\":1}";
reset([noBrace, spaced]);
store.addListener(noBrace, l1);
store.addListener(spaced, l1);
log.length = 0;
push("s11_url_key_edges", [
  "noBrace_has=" + String(hasListener(noBrace)),
  "noBrace_stripped_has=" + String(hasListener("https://img.example.com/p")),
  "spaced_stripped_has=" + String(hasListener("https://img.example.com/b.jpg")),
  "spaced_trailing_has=" + String(hasListener("https://img.example.com/b.jpg ")),
  "emitted=" + drainAll(),
]);

console.log(JSON.stringify(scenarios));
