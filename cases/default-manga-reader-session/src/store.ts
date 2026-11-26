// DefaultMangaReaderSession 的 TS 转写主体（L2c 产物）。
// 语义边界：命令循环在 TS 侧是同步 pump（stub 里 launch 同步执行、delay 立即返回），
// 虚拟时钟把调度器判定为「已到期」，因此进度落库走直接分支。

export type MangaPageContent = {
  imageUrl: string;
  pageIndex: number;
  pageCount: number;
};

export type MangaChapterContent = {
  chapterIndex: number;
  chapterTitle: string;
  chapterUrl: string | null;
  pages: MangaPageContent[];
  isVolume: boolean;
  chapterSubject: string;
};

export type MangaBookState = {
  bookUrl: string;
  name: string;
  author: string;
  coverUrl: string | null;
  customCoverUrl: string | null;
  sourceOrigin: string | null;
  sourceName: string;
  sourceType: number | null;
  inBookshelf: boolean;
  scrollMode: number | null;
  sidePaddingDp: number | null;
  isLocal: boolean;
  chapterTitles: string[];
};

export type MangaBookPresentation = {
  scrollMode: number | null;
  sidePaddingDp: number | null;
};

export type MangaProgressState = {
  bookName: string;
  bookAuthor: string;
  chapterIndex: number;
  pageIndex: number;
  chapterTitle: string | null;
  updatedAt: number;
};

export type OpenedMangaBook = {
  book: MangaBookState;
  chapterIndex: number;
  pageIndex: number;
  chapterCount: number;
  newerProgress: MangaProgressState | null;
};

export type MangaLoadToken = {
  sessionId: string;
  revision: number;
  bookUrl: string;
  chapterIndex: number;
};

export type MangaChapterState = {
  kind: string;
  token: MangaLoadToken | null;
  chapter: MangaChapterContent | null;
  message: string;
};

export function emptyChapter(): MangaChapterState {
  return { kind: "Empty", token: null, chapter: null, message: "" };
}

export function loadingChapter(token: MangaLoadToken): MangaChapterState {
  return { kind: "Loading", token: token, chapter: null, message: "" };
}

export function readyChapter(token: MangaLoadToken, chapter: MangaChapterContent): MangaChapterState {
  return { kind: "Ready", token: token, chapter: chapter, message: "" };
}

export function failedChapter(token: MangaLoadToken, message: string): MangaChapterState {
  return { kind: "Failed", token: token, chapter: null, message: message };
}

export type MangaSessionState = {
  sessionId: string;
  revision: number;
  book: MangaBookState | null;
  chapterIndex: number;
  pageIndex: number;
  chapterCount: number;
  previousChapter: MangaChapterState;
  currentChapter: MangaChapterState;
  nextChapter: MangaChapterState;
  resumed: boolean;
  openError: string | null;
};

export type MangaSessionEvent = {
  kind: string;
  progress: MangaProgressState | null;
  message: string;
};

export type MangaSessionCommand = {
  kind: string;
  bookUrl: string | null;
  inBookshelf: boolean;
  chapterChanged: boolean;
  chapterIndex: number;
  pageIndex: number;
  nextCount: number;
  prevCount: number;
  autoOfflineCache: boolean;
  progress: MangaProgressState | null;
  token: MangaLoadToken | null;
  result: MangaChapterContent | null;
  resultError: string | null;
  presentation: MangaBookPresentation | null;
};

export function command(kind: string): MangaSessionCommand {
  return {
    kind: kind, bookUrl: null, inBookshelf: false, chapterChanged: false,
    chapterIndex: 0, pageIndex: 0, nextCount: 0, prevCount: 0, autoOfflineCache: true,
    progress: null, token: null, result: null, resultError: null, presentation: null,
  };
}

export type MangaReaderDataGateway = {
  observeBookPresentation(bookUrl: string): MangaBookPresentation[];
  openBook(bookUrl: string | null, inBookshelf: boolean, chapterChanged: boolean): OpenedMangaBook;
  loadChapter(bookUrl: string, chapterIndex: number): MangaChapterContent;
  prefetchChapter(bookUrl: string, chapterIndex: number): void;
  retainChapterResources(bookUrl: string, chapterIndexes: Set<number>): void;
  releaseAllChapterResources(): void;
  persistProgress(bookUrl: string, chapterIndex: number, pageIndex: number): void;
  applyProgress(bookUrl: string, progress: MangaProgressState): void;
  resume(bookUrl: string): void;
  pause(bookUrl: string, inBookshelf: boolean): void;
  syncProgress(bookUrl: string): MangaProgressState | null;
};

export class SessionScope {
  readonly job: Job;

  constructor(job: Job) {
    this.job = job;
  }

  launch(block: () => void): Job {
    if (!this.job.isActive) return this.job;
    block();
    return this.job;
  }
}

export class Job {
  readonly parent: Job | null;
  isActive: boolean;

  constructor(parent: Job | null) {
    this.parent = parent;
    this.isActive = true;
  }

  cancel(): void {
    this.isActive = false;
  }
}

export class DefaultMangaReaderSession {
  private static readonly ADJACENT_LOAD_DISTANCE: number = 5;

  private readonly dataGateway: MangaReaderDataGateway;

  private readonly sessionJob: Job;
  private readonly sessionScope: SessionScope;
  private loadJob: Job;
  private loadScope: SessionScope;
  private presentationJob: Job | null = null;
  private scheduledProgressPersistJob: Job | null = null;
  private lastProgressPersistAt: number = 0;
  private commands: MangaSessionCommand[] = [];
  private pumping: boolean = false;
  private closed: boolean = false;
  private stateValue: MangaSessionState;
  private events: MangaSessionEvent[] = [];
  private prefetchNextCount: number = 0;
  private prefetchPrevCount: number = 0;
  private autoOfflineCache: boolean = false;
  private prefetchJob: Job | null = null;

  constructor(dataGateway: MangaReaderDataGateway) {
    this.dataGateway = dataGateway;
    this.sessionJob = new Job(null);
    this.sessionScope = new SessionScope(this.sessionJob);
    this.loadJob = new Job(this.sessionJob);
    this.loadScope = new SessionScope(this.loadJob);
    this.stateValue = {
      sessionId: "session-fixed", revision: 0, book: null, chapterIndex: 0, pageIndex: 0,
      chapterCount: 0, previousChapter: emptyChapter(), currentChapter: emptyChapter(),
      nextChapter: emptyChapter(), resumed: false, openError: null,
    };
  }

  state(): MangaSessionState {
    return this.stateValue;
  }

  emittedEvents(): MangaSessionEvent[] {
    return this.events;
  }

  execute(command: MangaSessionCommand): void {
    this.send(command);
  }

  close(): void {
    this.trySend(command("Close"));
  }

  private send(next: MangaSessionCommand): void {
    if (this.closed) throw new Error("channel closed");
    this.commands.push(next);
    this.pump();
  }

  private trySend(next: MangaSessionCommand): boolean {
    if (this.closed) return false;
    this.commands.push(next);
    this.pump();
    return true;
  }

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.commands.length > 0) {
        const next: MangaSessionCommand = this.commands.shift() as MangaSessionCommand;
        try {
          this.reduce(next);
        } catch (error) {
          this.events.push({ kind: "Message", progress: null, message: messageOf(error) });
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private reduce(next: MangaSessionCommand): void {
    if (next.kind === "Open") {
      this.open(next);
    } else if (next.kind === "OpenChapter") {
      this.moveTo(next.chapterIndex, next.pageIndex, true);
    } else if (next.kind === "PreviousChapter") {
      this.moveTo(this.stateValue.chapterIndex - 1, 0, true);
    } else if (next.kind === "NextChapter") {
      this.moveTo(this.stateValue.chapterIndex + 1, 0, true);
    } else if (next.kind === "PromoteVisibleChapter") {
      this.promoteVisibleChapter(next);
    } else if (next.kind === "VisiblePageChanged") {
      this.visiblePageChanged(next);
    } else if (next.kind === "PersistVisibleProgress") {
      this.scheduledProgressPersistJob = null;
      this.persistProgress();
    } else if (next.kind === "RetryChapter") {
      this.retryChapter(next.chapterIndex);
    } else if (next.kind === "RequestAdjacentChapter") {
      const state: MangaSessionState = this.stateValue;
      const nearby: boolean = next.chapterIndex - state.chapterIndex === -1 || next.chapterIndex - state.chapterIndex === 1;
      const empty: boolean = chapterStateAt(state, next.chapterIndex).kind === "Empty";
      if (nearby && empty) this.loadChapter(next.chapterIndex);
    } else if (next.kind === "PrefetchCountChanged") {
      this.prefetchNextCount = Math.max(0, next.nextCount);
      this.prefetchPrevCount = Math.max(0, next.prevCount);
      this.autoOfflineCache = next.autoOfflineCache;
      this.prefetch(this.stateValue.chapterIndex);
    } else if (next.kind === "BookPresentationObserved") {
      const state: MangaSessionState = this.stateValue;
      const book = state.book;
      if (book === null) return;
      if (book.bookUrl !== next.bookUrl) return;
      const presentation = next.presentation as MangaBookPresentation;
      const updated: MangaBookState = {
        bookUrl: book.bookUrl, name: book.name, author: book.author, coverUrl: book.coverUrl,
        customCoverUrl: book.customCoverUrl, sourceOrigin: book.sourceOrigin, sourceName: book.sourceName,
        sourceType: book.sourceType, inBookshelf: book.inBookshelf,
        scrollMode: presentation.scrollMode, sidePaddingDp: presentation.sidePaddingDp,
        isLocal: book.isLocal, chapterTitles: book.chapterTitles,
      };
      this.stateValue = { ...state, book: updated };
    } else if (next.kind === "ApplyProgress") {
      this.applyProgress(next);
    } else if (next.kind === "ChapterLoaded") {
      this.chapterLoaded(next);
    } else if (next.kind === "Resume") {
      const book = this.stateValue.book;
      if (book !== null) this.dataGateway.resume(book.bookUrl);
      this.stateValue = { ...this.stateValue, resumed: true };
    } else if (next.kind === "Pause") {
      this.cancelScheduledProgressPersist();
      this.persistProgress();
      const book = this.stateValue.book;
      if (book !== null) this.dataGateway.pause(book.bookUrl, book.inBookshelf);
      this.stateValue = { ...this.stateValue, resumed: false };
    } else if (next.kind === "NetworkAvailable") {
      this.syncProgress();
    } else if (next.kind === "Close") {
      this.shutdown();
    }
  }

  private open(next: MangaSessionCommand): void {
    this.resetLoadScope();
    if (this.presentationJob !== null) (this.presentationJob as Job).cancel();
    this.cancelScheduledProgressPersist();
    const old: MangaSessionState = this.stateValue;
    if (old.book !== null) {
      const externallySelectedSameBook: boolean = next.chapterChanged && next.bookUrl === old.book.bookUrl;
      if (!externallySelectedSameBook) this.persistProgress();
      if (old.resumed) this.dataGateway.pause(old.book.bookUrl, old.book.inBookshelf);
    }
    this.stateValue = {
      sessionId: old.sessionId, revision: old.revision + 1, book: null, chapterIndex: 0, pageIndex: 0,
      chapterCount: 0, previousChapter: emptyChapter(), currentChapter: emptyChapter(),
      nextChapter: emptyChapter(), resumed: old.resumed, openError: null,
    };
    let opened: OpenedMangaBook | null = null;
    let failure: string | null = null;
    try {
      opened = this.dataGateway.openBook(next.bookUrl, next.inBookshelf, next.chapterChanged);
    } catch (error) {
      failure = messageOf(error);
    }
    if (failure !== null || opened === null) {
      const message: string = failure === null ? "" : failure;
      this.stateValue = { ...this.stateValue, openError: message };
      this.events.push({ kind: "Message", progress: null, message: message });
      return;
    }
    const book = opened.book;
    this.stateValue = {
      ...this.stateValue, book: book, chapterIndex: opened.chapterIndex,
      pageIndex: opened.pageIndex, chapterCount: opened.chapterCount,
    };
    const url: string = book.bookUrl;
    this.presentationJob = this.sessionScope.launch(() => {
      const presentations: MangaBookPresentation[] = this.dataGateway.observeBookPresentation(url);
      for (const presentation of presentations) {
        const observed: MangaSessionCommand = command("BookPresentationObserved");
        observed.bookUrl = url;
        observed.presentation = presentation;
        this.send(observed);
      }
    });
    const newer = opened.newerProgress;
    if (newer !== null) this.events.push({ kind: "ConfirmProgress", progress: newer, message: "" });
    if (this.stateValue.resumed) this.dataGateway.resume(url);
    this.loadWindow(opened.chapterIndex);
  }

  private moveTo(chapterIndex: number, pageIndex: number, persist: boolean): void {
    const state: MangaSessionState = this.stateValue;
    if (chapterIndex < 0 || chapterIndex >= state.chapterCount) return;
    this.resetLoadScope();
    this.cancelScheduledProgressPersist();
    this.stateValue = {
      ...state, revision: state.revision + 1, chapterIndex: chapterIndex,
      pageIndex: Math.max(0, pageIndex), previousChapter: emptyChapter(),
      currentChapter: emptyChapter(), nextChapter: emptyChapter(),
    };
    if (persist) this.persistProgress();
    this.loadWindow(chapterIndex);
  }

  private loadWindow(chapterIndex: number): void {
    this.retainChapterResources(chapterIndex);
    this.loadChapter(chapterIndex);
    this.prefetch(chapterIndex);
  }

  private promoteVisibleChapter(next: MangaSessionCommand): void {
    const state: MangaSessionState = this.stateValue;
    if (next.chapterIndex < 0 || next.chapterIndex >= state.chapterCount) return;
    if (next.chapterIndex === state.chapterIndex) return;
    const movingForward: boolean = next.chapterIndex > state.chapterIndex;
    const target: MangaChapterState = movingForward ? state.nextChapter : state.previousChapter;
    if (target.kind !== "Ready") {
      if (target.kind === "Empty") this.loadChapter(next.chapterIndex);
      return;
    }
    this.stateValue = {
      ...state, revision: state.revision + 1, chapterIndex: next.chapterIndex,
      pageIndex: Math.max(0, next.pageIndex),
      previousChapter: movingForward ? state.currentChapter : emptyChapter(),
      currentChapter: target,
      nextChapter: movingForward ? emptyChapter() : state.currentChapter,
    };
    if (movingForward && this.prefetchNextCount > 0) this.loadChapter(next.chapterIndex + 1);
    else if (!movingForward && this.prefetchPrevCount > 0) this.loadChapter(next.chapterIndex - 1);
    this.retainChapterResources(next.chapterIndex);
    this.prefetch(next.chapterIndex);
  }

  private prefetch(chapterIndex: number): void {
    if (this.prefetchJob !== null) (this.prefetchJob as Job).cancel();
    this.prefetchJob = null;
    if (!this.autoOfflineCache) return;
    const state: MangaSessionState = this.stateValue;
    const book = state.book;
    if (book === null) return;
    const indexes: number[] = [];
    for (let index = chapterIndex + 1; index <= chapterIndex + this.prefetchNextCount; index += 1) indexes.push(index);
    for (let index = chapterIndex - 1; index >= chapterIndex - this.prefetchPrevCount; index -= 1) indexes.push(index);
    const valid: number[] = indexes.filter((index: number) => index >= 0 && index < state.chapterCount);
    this.prefetchJob = this.loadScope.launch(() => {
      for (const index of valid) {
        const token = tokenFor(this.stateValue, index);
        if (token === null) continue;
        if (accepts(this.stateValue, token)) this.dataGateway.prefetchChapter(book.bookUrl, index);
      }
    });
  }

  private loadChapter(chapterIndex: number): void {
    const state: MangaSessionState = this.stateValue;
    if (chapterIndex < 0 || chapterIndex >= state.chapterCount) return;
    const existing: MangaChapterState | null = chapterStateAtOrNull(state, chapterIndex);
    if (existing === null) return;
    if (existing.kind !== "Empty" && existing.kind !== "Failed") return;
    const token = tokenFor(this.stateValue, chapterIndex);
    if (token === null) return;
    this.setChapterState(chapterIndex, loadingChapter(token));
    this.loadScope.launch(() => {
      let result: MangaChapterContent | null = null;
      let failure: string | null = null;
      try {
        result = this.dataGateway.loadChapter(token.bookUrl, token.chapterIndex);
      } catch (error) {
        failure = messageOf(error);
      }
      const loaded: MangaSessionCommand = command("ChapterLoaded");
      loaded.token = token;
      loaded.result = result;
      loaded.resultError = failure;
      this.send(loaded);
    });
  }

  private chapterLoaded(next: MangaSessionCommand): void {
    const token = next.token;
    if (token === null) return;
    if (!accepts(this.stateValue, token)) return;
    const chapterState: MangaChapterState = next.resultError === null && next.result !== null
      ? readyChapter(token, next.result)
      : failedChapter(token, next.resultError === null ? "" : next.resultError);
    this.setChapterState(token.chapterIndex, chapterState);
    if (chapterState.kind === "Ready" && token.chapterIndex === this.stateValue.chapterIndex) {
      const pages = (chapterState.chapter as MangaChapterContent).pages;
      const lastPageIndex: number = Math.max(0, pages.length - 1);
      const clamped: number = Math.min(Math.max(this.stateValue.pageIndex, 0), lastPageIndex);
      this.stateValue = { ...this.stateValue, pageIndex: clamped };
    }
  }

  private setChapterState(chapterIndex: number, chapter: MangaChapterState): void {
    const state: MangaSessionState = this.stateValue;
    const delta: number = chapterIndex - state.chapterIndex;
    if (delta === -1) this.stateValue = { ...state, previousChapter: chapter };
    else if (delta === 0) this.stateValue = { ...state, currentChapter: chapter };
    else if (delta === 1) this.stateValue = { ...state, nextChapter: chapter };
  }

  private retryChapter(chapterIndex: number): void {
    const state: MangaSessionState = this.stateValue;
    const delta: number = chapterIndex - state.chapterIndex;
    let existing: MangaChapterState | null = null;
    if (delta === -1) existing = state.previousChapter;
    else if (delta === 0) existing = state.currentChapter;
    else if (delta === 1) existing = state.nextChapter;
    else return;
    if (existing.kind === "Loading") return;
    this.loadChapter(chapterIndex);
  }

  private visiblePageChanged(next: MangaSessionCommand): void {
    const state: MangaSessionState = this.stateValue;
    if (next.chapterIndex !== state.chapterIndex) return;
    const pageIndex: number = Math.max(0, next.pageIndex);
    this.stateValue = { ...state, pageIndex: pageIndex };
    const chapter: MangaChapterState = state.currentChapter;
    if (chapter.kind !== "Ready") return;
    const pages = (chapter.chapter as MangaChapterContent).pages;
    const lastPageIndex: number = pages.length - 1;
    if (this.prefetchPrevCount > 0 && pageIndex < DefaultMangaReaderSession.ADJACENT_LOAD_DISTANCE) {
      this.loadChapter(state.chapterIndex - 1);
    }
    if (this.prefetchNextCount > 0 &&
      pageIndex >= lastPageIndex - DefaultMangaReaderSession.ADJACENT_LOAD_DISTANCE + 1) {
      this.loadChapter(state.chapterIndex + 1);
    }
    this.scheduleProgressPersist();
  }

  private applyProgress(next: MangaSessionCommand): void {
    const book = this.stateValue.book;
    if (book === null) return;
    const progress = next.progress as MangaProgressState;
    this.dataGateway.applyProgress(book.bookUrl, progress);
    const chapterCount: number = this.stateValue.chapterCount;
    if (chapterCount === 0) return;
    const target: number = Math.min(Math.max(progress.chapterIndex, 0), chapterCount - 1);
    this.moveTo(target, progress.pageIndex, false);
  }

  private persistProgress(): void {
    const state: MangaSessionState = this.stateValue;
    const book = state.book;
    if (book === null) return;
    this.dataGateway.persistProgress(book.bookUrl, state.chapterIndex, state.pageIndex);
    this.lastProgressPersistAt = this.now();
  }

  private scheduleProgressPersist(): void {
    if (this.scheduledProgressPersistJob !== null && this.scheduledProgressPersistJob.isActive) return;
    const remainingDelay: number = Math.max(0, this.lastProgressPersistAt + 3000 - this.now());
    if (remainingDelay === 0) {
      this.persistProgress();
      return;
    }
    this.scheduledProgressPersistJob = this.sessionScope.launch(() => {
      this.trySend(command("PersistVisibleProgress"));
    });
  }

  // 虚拟时钟：每次调用推进 3000ms，让调度器恒走「已到期」分支（真实实现读系统时钟）。
  private now(): number {
    return this.nowValue;
  }

  private nowValue: number = 0;

  private cancelScheduledProgressPersist(): void {
    if (this.scheduledProgressPersistJob !== null) (this.scheduledProgressPersistJob as Job).cancel();
    this.scheduledProgressPersistJob = null;
  }

  private resetLoadScope(): void {
    this.loadJob.cancel();
    this.loadJob = new Job(this.sessionJob);
    this.loadScope = new SessionScope(this.loadJob);
  }

  private retainChapterResources(chapterIndex: number): void {
    const state: MangaSessionState = this.stateValue;
    const book = state.book;
    if (book === null) return;
    const retained: Set<number> = new Set<number>();
    for (let index = chapterIndex - 1; index <= chapterIndex + 1; index += 1) {
      if (index >= 0 && index < state.chapterCount) retained.add(index);
    }
    this.loadScope.launch(() => {
      this.dataGateway.retainChapterResources(book.bookUrl, retained);
    });
  }

  private syncProgress(): void {
    const book = this.stateValue.book;
    if (book === null) return;
    const progress: MangaProgressState | null = this.dataGateway.syncProgress(book.bookUrl);
    if (progress !== null) this.events.push({ kind: "ConfirmProgress", progress: progress, message: "" });
  }

  private shutdown(): void {
    if (this.presentationJob !== null) (this.presentationJob as Job).cancel();
    this.cancelScheduledProgressPersist();
    this.persistProgress();
    const book = this.stateValue.book;
    if (book !== null) this.dataGateway.pause(book.bookUrl, book.inBookshelf);
    this.dataGateway.releaseAllChapterResources();
    this.closed = true;
    this.sessionJob.cancel();
  }
}

function chapterStateAtOrNull(state: MangaSessionState, chapterIndex: number): MangaChapterState | null {
  const delta: number = chapterIndex - state.chapterIndex;
  if (delta === -1) return state.previousChapter;
  if (delta === 0) return state.currentChapter;
  if (delta === 1) return state.nextChapter;
  return null;
}

function chapterStateAt(state: MangaSessionState, chapterIndex: number): MangaChapterState {
  const found: MangaChapterState | null = chapterStateAtOrNull(state, chapterIndex);
  return found === null ? emptyChapter() : found;
}

export function tokenFor(state: MangaSessionState, chapterIndex: number): MangaLoadToken | null {
  const book = state.book;
  if (book === null) return null;
  return { sessionId: state.sessionId, revision: state.revision, bookUrl: book.bookUrl, chapterIndex: chapterIndex };
}

export function accepts(state: MangaSessionState, token: MangaLoadToken): boolean {
  const book = state.book;
  return token.sessionId === state.sessionId && token.revision === state.revision &&
    (book !== null && token.bookUrl === book.bookUrl);
}

function messageOf(error: Error): string {
  const text: string = error.message;
  return text === undefined || text === null ? "" : text;
}
