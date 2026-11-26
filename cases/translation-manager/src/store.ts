export type TranslationChapterStatus = "Idle" | "Translating" | "Thinking" | "Translated" | "Failed";

export type TranslationChapterKey = { bookUrl: string; chapterIndex: number };

export type TranslationChapterState = {
  key: TranslationChapterKey;
  status: TranslationChapterStatus;
  currentChunk: number;
  totalChunks: number;
  mixedContent: string | null;
  translatedContent: string | null;
  errorMessage: string | null;
};

export type Book = { bookUrl: string };

export type BookChapter = { index: number };

export type TranslationProgress = {
  currentChunk: number;
  totalChunks: number;
  mixedContent: string | null;
};

export type ExecResult =
  | { ok: true; content: string }
  | { ok: false; message: string | null };

export type CacheFile = { exists: () => boolean; readText: () => string };

export type TranslationCacheGateway = {
  getCacheFile: (book: Book, chapter: BookChapter, targetLanguage: string) => CacheFile;
  deleteTranslation: (book: Book, chapter: BookChapter, targetLanguage: string) => void;
};

export type TranslationSettings = { targetLanguage: string };

export type TranslationSettingsGateway = {
  currentSettings: () => TranslationSettings;
};

export type BookHelpLike = {
  getContent: (book: Book, chapter: BookChapter) => string | null;
};

export type TranslateUseCaseLike = {
  execute: (
    book: Book,
    chapter: BookChapter,
    onProgress: (p: TranslationProgress) => void,
    onTranslateStarted: () => void,
    onThinkingChanged: (thinking: boolean) => void,
  ) => ExecResult;
};

/** 替身 Coroutine.async：只排队，drain() 在当前线程同步跑完（与 Kotlin 侧 stub 同构）。 */
export class CoroutineQueue {
  asyncCalls = 0;
  private readonly queue: (() => void)[] = [];

  async(block: () => void): void {
    this.asyncCalls += 1;
    this.queue.push(block);
  }

  drain(): number {
    let ran = 0;
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (next === undefined) {
        break;
      }
      next();
      ran += 1;
    }
    return ran;
  }

  reset(): void {
    this.queue.length = 0;
    this.asyncCalls = 0;
  }
}

export class MutableStateFlow<T> {
  value: T;

  constructor(initial: T) {
    this.value = initial;
  }

  update(transform: (current: T) => T): void {
    this.value = transform(this.value);
  }
}

function isActive(status: TranslationChapterStatus): boolean {
  return status === "Translating" || status === "Thinking";
}

export type TranslationManagerDeps = {
  cacheGateway: TranslationCacheGateway;
  settingsGateway: TranslationSettingsGateway;
  useCase: TranslateUseCaseLike;
  bookHelp: BookHelpLike;
  coroutine: CoroutineQueue;
};

/**
 * TranslationManager 的 TS 转写。
 * 与 Kotlin 一致的四点：按 bookUrl#chapterIndex 建 key；只在 active 时复用已有 flow；
 * 终态后 remove(key, flow)（只删仍指向该 flow 的映射）；targetLanguage 每次现取。
 */
export class TranslationManagerStore {
  private readonly taskStateFlows = new Map<string, MutableStateFlow<TranslationChapterState>>();
  private readonly deps: TranslationManagerDeps;

  constructor(deps: TranslationManagerDeps) {
    this.deps = deps;
  }

  private static key(bookUrl: string, chapterIndex: number): string {
    return bookUrl + "#" + String(chapterIndex);
  }

  getChapterTaskStateFlow(
    bookUrl: string,
    chapterIndex: number,
  ): MutableStateFlow<TranslationChapterState> | null {
    const flow = this.taskStateFlows.get(TranslationManagerStore.key(bookUrl, chapterIndex));
    if (flow === undefined) {
      return null;
    }
    if (!isActive(flow.value.status)) {
      return null;
    }
    return flow;
  }

  hasTranslatedCache(book: Book, chapter: BookChapter): boolean {
    const file = this.deps.cacheGateway.getCacheFile(book, chapter, this.currentTargetLanguage());
    return file.exists();
  }

  getCachedTranslation(book: Book, chapter: BookChapter): string | null {
    const file = this.deps.cacheGateway.getCacheFile(book, chapter, this.currentTargetLanguage());
    if (!file.exists()) {
      return null;
    }
    return file.readText();
  }

  startTranslation(
    book: Book,
    chapter: BookChapter,
    onTranslateStarted: () => void = () => {},
  ): MutableStateFlow<TranslationChapterState> | null {
    const key = TranslationManagerStore.key(book.bookUrl, chapter.index);
    const existing = this.taskStateFlows.get(key);
    if (existing !== undefined && isActive(existing.value.status)) {
      return existing;
    }
    if (this.hasTranslatedCache(book, chapter)) {
      return null;
    }
    if (this.deps.bookHelp.getContent(book, chapter) === null) {
      return null;
    }
    const flow = new MutableStateFlow<TranslationChapterState>({
      key: { bookUrl: book.bookUrl, chapterIndex: chapter.index },
      status: "Translating",
      currentChunk: 0,
      totalChunks: 0,
      mixedContent: null,
      translatedContent: null,
      errorMessage: null,
    });
    this.taskStateFlows.set(key, flow);
    this.deps.coroutine.async(() => {
      this.translateChapter(book, chapter, onTranslateStarted);
    });
    return flow;
  }

  private translateChapter(book: Book, chapter: BookChapter, onTranslateStarted: () => void): void {
    const key = TranslationManagerStore.key(book.bookUrl, chapter.index);
    const flow = this.taskStateFlows.get(key);
    if (flow === undefined) {
      return;
    }
    flow.update((current) => ({ ...current, status: "Translating" }));
    const result = this.deps.useCase.execute(
      book,
      chapter,
      (progress) => {
        flow.update((current) => ({
          ...current,
          currentChunk: progress.currentChunk,
          totalChunks: progress.totalChunks,
          mixedContent: progress.mixedContent,
        }));
      },
      onTranslateStarted,
      (thinking) => {
        flow.update((current) => {
          if (!isActive(current.status)) {
            return current;
          }
          return { ...current, status: thinking ? "Thinking" : "Translating" };
        });
      },
    );
    if (result.ok) {
      flow.update((current) => ({
        ...current,
        status: "Translated",
        translatedContent: result.content,
        mixedContent: null,
      }));
    } else {
      const message = result.message === null ? "Translation failed" : result.message;
      flow.update((current) => ({
        ...current,
        status: "Failed",
        errorMessage: message,
      }));
    }
    // Kotlin: _taskStateFlows.remove(key, taskFlow) —— 只删仍映射到该 flow 的 key
    if (this.taskStateFlows.get(key) === flow) {
      this.taskStateFlows.delete(key);
    }
  }

  clearChapterState(bookUrl: string, chapterIndex: number): void {
    this.taskStateFlows.delete(TranslationManagerStore.key(bookUrl, chapterIndex));
  }

  clearAllChapterStates(): void {
    this.taskStateFlows.clear();
  }

  deleteTranslationCache(book: Book, chapter: BookChapter): void {
    this.deps.cacheGateway.deleteTranslation(book, chapter, this.currentTargetLanguage());
    this.clearChapterState(book.bookUrl, chapter.index);
  }

  currentTargetLanguage(): string {
    return this.deps.settingsGateway.currentSettings().targetLanguage;
  }
}
