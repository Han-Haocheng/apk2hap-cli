import {
  DefaultMangaReaderSession,
  command,
  emptyChapter,
  type MangaBookPresentation,
  type MangaBookState,
  type MangaChapterContent,
  type MangaChapterState,
  type MangaLoadToken,
  type MangaPageContent,
  type MangaProgressState,
  type MangaReaderDataGateway,
  type MangaSessionCommand,
  type MangaSessionEvent,
  type MangaSessionState,
  type OpenedMangaBook,
} from "./store.ts";

type Scenario = { scenario: string; pages: { text: string }[] };

const scenarios: Scenario[] = [];

function push(name: string, rows: string[]): void {
  const existing: Scenario | undefined = scenarios.find((item: Scenario) => item.scenario === name);
  if (existing !== undefined) {
    for (const text of rows) existing.pages.push({ text: text });
    return;
  }
  scenarios.push({ scenario: name, pages: rows.map((text: string) => ({ text: text })) });
}

function book(url: string, titles: string[]): MangaBookState {
  return {
    bookUrl: url, name: "Book " + url, author: "Author", coverUrl: null, customCoverUrl: null,
    sourceOrigin: null, sourceName: "src", sourceType: null, inBookshelf: true,
    scrollMode: 0, sidePaddingDp: 8, isLocal: false, chapterTitles: titles,
  };
}

function chapter(index: number, pages: number): MangaChapterContent {
  const list: MangaPageContent[] = [];
  for (let i = 0; i < pages; i += 1) list.push({ imageUrl: "img/" + index + "/" + i, pageIndex: i, pageCount: pages });
  return {
    chapterIndex: index, chapterTitle: "Chapter " + index, chapterUrl: null,
    pages: list, isVolume: false, chapterSubject: "c" + index,
  };
}

class FakeGateway implements MangaReaderDataGateway {
  readonly log: string[] = [];
  opened: OpenedMangaBook | null = null;
  openFailure: Error | null = null;
  presentations: MangaBookPresentation[] = [];
  chapterFailures: Map<number, Error> = new Map<number, Error>();
  pages: number = 4;
  persistFailure: Error | null = null;
  syncResult: MangaProgressState | null = null;

  observeBookPresentation(bookUrl: string): MangaBookPresentation[] {
    return this.presentations;
  }

  openBook(bookUrl: string | null, inBookshelf: boolean, chapterChanged: boolean): OpenedMangaBook {
    this.log.push("open=" + String(bookUrl) + "/" + String(inBookshelf) + "/" + String(chapterChanged));
    if (this.openFailure !== null) throw this.openFailure;
    if (this.opened === null) throw new Error("opened not scripted");
    return this.opened;
  }

  loadChapter(bookUrl: string, chapterIndex: number): MangaChapterContent {
    this.log.push("load=" + String(chapterIndex));
    const failure = this.chapterFailures.get(chapterIndex);
    if (failure !== undefined) throw failure;
    return chapter(chapterIndex, this.pages);
  }

  prefetchChapter(bookUrl: string, chapterIndex: number): void {
    this.log.push("prefetch=" + String(chapterIndex));
  }

  retainChapterResources(bookUrl: string, chapterIndexes: Set<number>): void {
    const sorted: number[] = Array.from(chapterIndexes).sort((a: number, b: number) => a - b);
    this.log.push("retain=" + sorted.join("|"));
  }

  releaseAllChapterResources(): void {
    this.log.push("releaseAll");
  }

  persistProgress(bookUrl: string, chapterIndex: number, pageIndex: number): void {
    this.log.push("persist=" + String(chapterIndex) + "/" + String(pageIndex));
    if (this.persistFailure !== null) throw this.persistFailure;
  }

  applyProgress(bookUrl: string, progress: MangaProgressState): void {
    this.log.push("apply=" + String(progress.chapterIndex) + "/" + String(progress.pageIndex));
  }

  resume(bookUrl: string): void {
    this.log.push("resume");
  }

  pause(bookUrl: string, inBookshelf: boolean): void {
    this.log.push("pause");
  }

  syncProgress(bookUrl: string): MangaProgressState | null {
    this.log.push("sync");
    return this.syncResult;
  }
}

function chapterBrief(state: MangaChapterState): string {
  if (state.kind === "Empty") return "Empty";
  if (state.kind === "Loading") return "Loading";
  if (state.kind === "Ready") return "Ready" + String((state.chapter as MangaChapterContent).pages.length);
  return "Failed(" + state.message + ")";
}

function brief(state: MangaSessionState): string {
  return "rev=" + String(state.revision) + "|ch=" + String(state.chapterIndex) +
    "|page=" + String(state.pageIndex) + "|count=" + String(state.chapterCount) +
    "|prev=" + chapterBrief(state.previousChapter) + "|cur=" + chapterBrief(state.currentChapter) +
    "|next=" + chapterBrief(state.nextChapter) + "|resumed=" + String(state.resumed) +
    "|err=" + (state.openError === null ? "none" : state.openError) +
    "|book=" + (state.book === null ? "none" : state.book.bookUrl);
}

function eventBrief(event: MangaSessionEvent): string {
  if (event.kind === "ConfirmProgress") {
    const progress = event.progress as MangaProgressState;
    return "confirm=" + String(progress.chapterIndex) + "/" + String(progress.pageIndex);
  }
  if (event.kind === "Message") return "message=" + event.message;
  return "payment";
}

function execute(session: DefaultMangaReaderSession, next: MangaSessionCommand): void {
  session.execute(next);
}

function openedFor(): OpenedMangaBook {
  const titles: string[] = [];
  for (let i = 0; i < 10; i += 1) titles.push("Chapter " + i);
  return { book: book("m1", titles), chapterIndex: 2, pageIndex: 3, chapterCount: 10, newerProgress: null };
}

function opens(): void {
  // s1
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    push("s1_open_ok", [brief(session.state()), "calls=" + gateway.log.join(",")]);
  }
  // s2
  {
    const gateway = new FakeGateway();
    gateway.openFailure = new Error("book missing");
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = false; open.chapterChanged = false;
    execute(session, open);
    push("s2_open_failure", [brief(session.state()),
      "events=" + session.emittedEvents().map((event: MangaSessionEvent) => eventBrief(event)).join(",")]);
  }
  // s3
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const first = command("Open");
    first.bookUrl = "m1"; first.inBookshelf = true; first.chapterChanged = false;
    execute(session, first);
    const before: number = gateway.log.length;
    const second = command("Open");
    second.bookUrl = "m1"; second.inBookshelf = true; second.chapterChanged = true;
    execute(session, second);
    push("s3_external_selection", ["newCalls=" + gateway.log.slice(before).join(","), brief(session.state())]);
  }
  // s4
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    const move = command("OpenChapter");
    move.chapterIndex = 5; move.pageIndex = 7;
    execute(session, move);
    push("s4_move_to", [brief(session.state())]);
    const outOfBounds = command("OpenChapter");
    outOfBounds.chapterIndex = 99; outOfBounds.pageIndex = 0;
    execute(session, outOfBounds);
    push("s4_move_to", ["afterOob=" + brief(session.state())]);
    execute(session, command("NextChapter"));
    push("s4_move_to", ["afterNext=" + brief(session.state())]);
    execute(session, command("PreviousChapter"));
    push("s4_move_to", ["afterPrev=" + brief(session.state())]);
  }
  // s5
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    gateway.chapterFailures.set(4, new Error("chapter boom"));
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    const move = command("OpenChapter");
    move.chapterIndex = 4; move.pageIndex = 0;
    execute(session, move);
    push("s5_fail_retry", [brief(session.state())]);
    gateway.chapterFailures.delete(4);
    const retry = command("RetryChapter");
    retry.chapterIndex = 4;
    execute(session, retry);
    push("s5_fail_retry", ["afterRetry=" + brief(session.state())]);
  }
  // s6
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    const state: MangaSessionState = session.state();
    const stale: MangaLoadToken = {
      sessionId: state.sessionId, revision: state.revision - 1, bookUrl: "m1", chapterIndex: 3,
    };
    const move = command("OpenChapter");
    move.chapterIndex = 6; move.pageIndex = 0;
    execute(session, move);
    const loaded = command("ChapterLoaded");
    loaded.token = stale;
    loaded.result = chapter(3, 9);
    execute(session, loaded);
    push("s6_stale_token", [brief(session.state())]);
  }
  // s7
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    const promote = command("PromoteVisibleChapter");
    promote.chapterIndex = 3; promote.pageIndex = 2;
    execute(session, promote);
    push("s7_promote", [brief(session.state())]);
    execute(session, promote);
    push("s7_promote", ["again=" + brief(session.state())]);
    push("s7_promote", ["calls=" + gateway.log.filter((entry: string) =>
      entry.indexOf("load=") === 0 || entry.indexOf("retain=") === 0).join(",")]);
  }
  // s8
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    const counts = command("PrefetchCountChanged");
    counts.nextCount = 2; counts.prevCount = 1; counts.autoOfflineCache = true;
    execute(session, counts);
    push("s8_prefetch", ["calls=" + gateway.log.filter((entry: string) => entry.indexOf("prefetch=") === 0).join(",")]);
    const clamped = command("PrefetchCountChanged");
    clamped.nextCount = -1; clamped.prevCount = 0; clamped.autoOfflineCache = true;
    execute(session, clamped);
    push("s8_prefetch", ["clamped=" + gateway.log.filter((entry: string) => entry.indexOf("prefetch=") === 0).join(",")]);
  }
  // s9
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    const counts = command("PrefetchCountChanged");
    counts.nextCount = 1; counts.prevCount = 1; counts.autoOfflineCache = false;
    execute(session, counts);
    const visible = command("VisiblePageChanged");
    visible.chapterIndex = 2; visible.pageIndex = 0;
    execute(session, visible);
    push("s9_visible_page", [brief(session.state()),
      "calls=" + gateway.log.filter((entry: string) =>
        entry.indexOf("load=") === 0 || entry.indexOf("persist=") === 0).join(",")]);
  }
  // s10
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    const apply = command("ApplyProgress");
    apply.progress = {
      bookName: "Book m1", bookAuthor: "Author", chapterIndex: 99, pageIndex: 2,
      chapterTitle: "Chapter 7", updatedAt: 7,
    };
    execute(session, apply);
    push("s10_apply_progress", [brief(session.state()),
      "calls=" + gateway.log.filter((entry: string) =>
        entry.indexOf("apply=") === 0 || entry.indexOf("persist=") === 0).join(",")]);
  }
  // s11
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    execute(session, command("Resume"));
    push("s11_resume_pause_close", ["resumed=" + String(session.state().resumed)]);
    execute(session, command("Pause"));
    push("s11_resume_pause_close", ["paused=" + String(session.state().resumed)]);
    execute(session, command("Close"));
    push("s11_resume_pause_close", ["tail=" + gateway.log.slice(gateway.log.length - 4).join(",")]);
  }
  // s12
  {
    const gateway = new FakeGateway();
    gateway.opened = openedFor();
    gateway.persistFailure = new Error("persist down");
    const session = new DefaultMangaReaderSession(gateway);
    const open = command("Open");
    open.bookUrl = "m1"; open.inBookshelf = true; open.chapterChanged = false;
    execute(session, open);
    execute(session, command("PersistVisibleProgress"));
    push("s12_command_error", ["events=" + session.emittedEvents().map((event: MangaSessionEvent) => eventBrief(event)).join(",")]);
    execute(session, command("NetworkAvailable"));
    push("s12_command_error", ["tail=" + gateway.log.slice(gateway.log.length - 2).join(",")]);
  }
}

opens();
process.stdout.write(JSON.stringify(scenarios));
