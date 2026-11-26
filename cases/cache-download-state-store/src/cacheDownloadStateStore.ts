export type ProgressPhase = "CONTENT" | "IMAGES";

export type ChapterProgress = { phase: ProgressPhase; completed: number; total: number };

export function fraction(p: ChapterProgress): number {
  return p.total <= 0 ? 0 : p.completed / p.total;
}

export type BookState = {
  bookUrl: string;
  waitingCount: number;
  runningIndices: Set<number>;
  pausedIndices: Set<number>;
  failedIndices: Set<number>;
  successCount: number;
  failureMessage: string | null;
  chapterProgress: Map<number, ChapterProgress>;
};

export type State = {
  isRunning: boolean;
  totalWaiting: number;
  totalRunning: number;
  totalPaused: number;
  totalSuccess: number;
  totalFailure: number;
  books: Map<string, BookState>;
};

export function emptyState(): State {
  return {
    isRunning: false, totalWaiting: 0, totalRunning: 0, totalPaused: 0,
    totalSuccess: 0, totalFailure: 0, books: new Map<string, BookState>(),
  };
}

function emptyBook(bookUrl: string): BookState {
  return {
    bookUrl, waitingCount: 0,
    runningIndices: new Set<number>(), pausedIndices: new Set<number>(), failedIndices: new Set<number>(),
    successCount: 0, failureMessage: null, chapterProgress: new Map<number, ChapterProgress>(),
  };
}

function recalculate(state: State): State {
  let totalWaiting = 0;
  let totalRunning = 0;
  let totalPaused = 0;
  let totalFailure = 0;
  let totalSuccess = 0;
  for (const book of state.books.values()) {
    totalWaiting += book.waitingCount;
    totalRunning += book.runningIndices.size;
    totalPaused += book.pausedIndices.size;
    totalFailure += book.failedIndices.size;
    if (book.failureMessage !== null) totalFailure += 1;
    totalSuccess += book.successCount;
  }
  return {
    isRunning: totalWaiting > totalPaused || totalRunning > 0,
    totalWaiting, totalRunning, totalPaused, totalFailure, totalSuccess,
    books: state.books,
  };
}

export class CacheDownloadStateStore {
  private current: State = emptyState();

  state(): State { return this.current; }

  bookState(bookUrl: string): BookState | undefined { return this.current.books.get(bookUrl); }

  private updateBook(bookUrl: string, transform: (current: BookState) => BookState): void {
    const current = this.current.books.get(bookUrl) ?? emptyBook(bookUrl);
    const books = new Map(this.current.books);
    books.set(bookUrl, transform(current));
    this.current = recalculate({ ...this.current, books });
  }

  updateBookQueue(bookUrl: string, waitingCount: number, runningIndices: Set<number>, pausedIndices: Set<number> = new Set<number>()): void {
    this.updateBook(bookUrl, (current) => ({
      ...current,
      waitingCount,
      runningIndices,
      pausedIndices,
      failureMessage: (waitingCount > 0 || runningIndices.size > 0 || pausedIndices.size > 0) ? null : current.failureMessage,
    }));
  }

  markSuccess(bookUrl: string, chapterIndex: number): void {
    this.updateBook(bookUrl, (current) => {
      const running = new Set(current.runningIndices); running.delete(chapterIndex);
      const paused = new Set(current.pausedIndices); paused.delete(chapterIndex);
      const failed = new Set(current.failedIndices); failed.delete(chapterIndex);
      const progress = new Map(current.chapterProgress); progress.delete(chapterIndex);
      return { ...current, runningIndices: running, pausedIndices: paused, failedIndices: failed, successCount: current.successCount + 1, failureMessage: null, chapterProgress: progress };
    });
  }

  markFailed(bookUrl: string, chapterIndex: number): void {
    this.updateBook(bookUrl, (current) => {
      const running = new Set(current.runningIndices); running.delete(chapterIndex);
      const paused = new Set(current.pausedIndices); paused.delete(chapterIndex);
      const failed = new Set(current.failedIndices); failed.add(chapterIndex);
      const progress = new Map(current.chapterProgress); progress.delete(chapterIndex);
      return { ...current, runningIndices: running, pausedIndices: paused, failedIndices: failed, chapterProgress: progress };
    });
  }

  updateChapterProgress(bookUrl: string, chapterIndex: number, progress: ChapterProgress): void {
    this.updateBook(bookUrl, (current) => {
      const map = new Map(current.chapterProgress);
      map.set(chapterIndex, progress);
      return { ...current, chapterProgress: map };
    });
  }

  clearChapterProgress(bookUrl: string, chapterIndex: number): void {
    this.updateBook(bookUrl, (current) => {
      const map = new Map(current.chapterProgress);
      map.delete(chapterIndex);
      return { ...current, chapterProgress: map };
    });
  }

  markBookFailed(bookUrl: string, message: string): void {
    this.updateBook(bookUrl, (current) => ({
      ...current, waitingCount: 0,
      runningIndices: new Set<number>(), pausedIndices: new Set<number>(), failedIndices: new Set<number>(),
      failureMessage: message,
    }));
  }

  clearFailure(bookUrl: string, chapterIndex: number): void {
    this.updateBook(bookUrl, (current) => {
      const failed = new Set(current.failedIndices); failed.delete(chapterIndex);
      return { ...current, failedIndices: failed };
    });
  }

  removeBook(bookUrl: string): void {
    const books = new Map(this.current.books);
    books.delete(bookUrl);
    this.current = recalculate({ ...this.current, books });
  }

  clear(): void { this.current = emptyState(); }

  clearRuntimeState(): void {
    for (const [url, book] of this.current.books) {
      const keep = book.pausedIndices.size > 0 || book.failedIndices.size > 0 || book.failureMessage !== null;
      if (!keep) {
        this.current.books.delete(url);
        continue;
      }
      this.current.books.set(url, {
        ...book, waitingCount: 0,
        runningIndices: new Set<number>(), successCount: 0,
        chapterProgress: new Map<number, ChapterProgress>(),
      });
    }
    this.current = recalculate(this.current);
  }
}
