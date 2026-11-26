import {
  Book,
  BookProgress,
  LegacyReaderSession,
  readBook,
  type CallBack,
  type LegacyReaderSnapshot,
  type SessionEvent,
} from "./readerSessionStore.ts";

type Page = { text: string };
type Scenario = { scenario: string; pages: Page[] };

const scenarios: Scenario[] = [];

function rec(name: string, text: string): void {
  let current: Scenario | undefined = undefined;
  for (const item of scenarios) {
    if (item.scenario === name) current = item;
  }
  if (current === undefined) {
    current = { scenario: name, pages: [] };
    scenarios.push(current);
  }
  current.pages.push({ text: text });
}

function brief(s: LegacyReaderSnapshot): string {
  return "bookUrl=" + String(s.bookUrl) + "|bookName=" + String(s.bookName) +
    "|ch=" + String(s.chapterIndex) + "|pos=" + String(s.chapterPos) +
    "|count=" + String(s.chapterCount) + "|sim=" + String(s.simulatedChapterCount) +
    "|local=" + String(s.isLocalBook);
}

function tag(e: SessionEvent): string {
  if (e.kind === "stateInvalidated") return "invalidated";
  if (e.kind === "bookChanged") return "bookChanged";
  if (e.kind === "chapterListRequested") return "chapterList:" + e.book.name + "/" + e.book.bookUrl;
  return "newProgress:" + e.progress.name + ":" + String(e.progress.durChapterIndex) + ":" + String(e.progress.durChapterTitle);
}

function tags(queue: SessionEvent[]): string {
  const parts: string[] = [];
  for (const e of queue) parts.push(tag(e));
  return "[" + parts.join(",") + "]";
}

function callback(): CallBack {
  const cb = readBook.callBack;
  if (cb === null) throw new Error("ReadBook.callBack 为空");
  return cb;
}

const book1 = new Book("u1", "书名一", "作者甲", 0, 0, 1000, "第一章");
readBook.resetForTest(book1, 5);

const session1 = new LegacyReaderSession();
rec("s1_initial_state", brief(session1.state.value));

session1.attach();
callback().upMenuView();
const queue1 = session1.events.subscribe();
rec("s2_emit_before_subscribe", "subs=" + String(queue1.length) + "|dropped=" + String(session1.events.droppedCount()));

callback().upMenuView();
callback().notifyBookChanged();
rec("s3_two_events", "q=" + tags(queue1));

const book2 = new Book("u2", "书名二", "作者乙");
callback().loadChapterList(book2);
rec("s4_chapter_list", "q=" + tags(queue1));

callback().sureNewProgress(BookProgress.fromBook(book1));
rec("s5_new_progress", "q=" + tags(queue1));

const session2 = new LegacyReaderSession();
const queue2 = session2.events.subscribe();
session2.attach();
rec("s6_second_attach", "q1=" + tags(queue1) + "|q2=" + tags(queue2));

session1.detach();
const detachedSize = queue1.length;
callback().upMenuView();
rec("s7_detached", "frozen=" + String(detachedSize) + "|q1=" + String(queue1.length) + "|q2=" + tags(queue2));

session2.moveToChapter(3);
rec("s8_move_and_viewport", brief(session2.state.value));
session2.updateViewport(42);
rec("s8_move_and_viewport", brief(session2.state.value));

session2.nextChapter();
const atLast = brief(session2.state.value);
session2.nextChapter();
rec("s9_next_prev", atLast + "|afterFail=" + brief(session2.state.value));
session2.previousChapter();
rec("s9_next_prev", "prev=" + brief(session2.state.value) + "|q2=" + tags(queue2));

rec("s10_is_current", "u1=" + String(session2.isCurrentBook("u1")) + "|u2=" + String(session2.isCurrentBook("u2")));

readBook.resetForTest(null, 0);
rec("s11_empty_state", brief(session2.state.value));

process.stdout.write(JSON.stringify(scenarios));
