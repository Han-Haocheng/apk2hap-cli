import { CacheDownloadStateStore, fraction, type State } from "./cacheDownloadStateStore.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

function brief(s: State): string {
  return "run=" + String(s.isRunning) + "|w=" + String(s.totalWaiting) + "|r=" + String(s.totalRunning) +
    "|p=" + String(s.totalPaused) + "|f=" + String(s.totalFailure) + "|s=" + String(s.totalSuccess) +
    "|books=" + String(s.books.size);
}

const store = new CacheDownloadStateStore();

store.updateBookQueue("b1", 2, new Set<number>([1]));
const b1 = store.bookState("b1")!;
push("s1_enqueue", [brief(store.state()), "b1=" + String(b1.waitingCount) + "/[" + Array.from(b1.runningIndices).join(", ") + "]"]);

store.markSuccess("b1", 1);
const afterOk = store.bookState("b1")!;
push("s2_success", ["run=[" + Array.from(afterOk.runningIndices).join(", ") + "]|ok=" + String(afterOk.successCount) + "|total=" + String(store.state().totalSuccess)]);

store.markFailed("b1", 2);
const afterFail = store.bookState("b1")!;
push("s3_failed", ["failed=[" + Array.from(afterFail.failedIndices).join(", ") + "]|totalFailure=" + String(store.state().totalFailure)]);

store.markBookFailed("b1", "boom");
store.updateBookQueue("b1", 0, new Set<number>(), new Set<number>());
push("s4_message_kept", ["msg=" + String(store.bookState("b1")!.failureMessage) + "|totalFailure=" + String(store.state().totalFailure)]);

store.clearFailure("b1", 2);
push("s5_clear_failure", ["failed=[" + Array.from(store.bookState("b1")!.failedIndices).join(", ") + "]|totalFailure=" + String(store.state().totalFailure)]);

store.updateChapterProgress("b1", 0, { phase: "CONTENT", completed: 1, total: 4 });
const prog = store.bookState("b1")!.chapterProgress.get(0)!;
push("s6_progress", ["phase=" + prog.phase + "|fraction=" + String(fraction(prog)) + "|size=" + String(store.bookState("b1")!.chapterProgress.size)]);

store.updateBookQueue("b2", 3, new Set<number>([5, 6]));
push("s7_two_books", [brief(store.state())]);

store.markBookFailed("b1", "kept");
store.clearRuntimeState();
push("s8_clear_runtime", ["books=[" + Array.from(store.state().books.keys()).join(", ") + "]|" + brief(store.state())]);

store.removeBook("b1");
push("s9_remove_book", ["books=[" + Array.from(store.state().books.keys()).join(", ") + "]|" + brief(store.state())]);

store.clear();
push("s10_clear", [brief(store.state())]);

process.stdout.write(JSON.stringify(scenarios));
