// 由 CacheDownloadRepository.kt 逐分支转写：全部方法都是「参数下传 + 两处缓存失败抛错 + 三处 Coroutine 包装」
// 委托目标（BookHelp / WebBook / dao）在本切片是边界替身，TS 侧用同形的可观测替身镜像

export class NoStackTraceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoStackTraceException";
  }
}

export class Book {
  readonly name: string;
  readonly bookUrl: string;

  constructor(name: string, bookUrl: string) {
    this.name = name;
    this.bookUrl = bookUrl;
  }
}

export class BookChapter {
  readonly title: string;
  readonly index: number;
  readonly url: string;

  constructor(title: string, index: number, url: string) {
    this.title = title;
    this.index = index;
    this.url = url;
  }
}

export class BookSource {
  readonly bookSourceUrl: string;
  readonly bookSourceName: string;

  constructor(bookSourceUrl: string, bookSourceName: string) {
    this.bookSourceUrl = bookSourceUrl;
    this.bookSourceName = bookSourceName;
  }
}

export interface CoroutineScopeLike {
  readonly scopeName: string;
}

export interface CoroutineContextLike {
  readonly contextName: string;
}

export const EMPTY_SCOPE: CoroutineScopeLike = { scopeName: "scope" };
export const EMPTY_CONTEXT: CoroutineContextLike = { contextName: "empty" };

export type CoroutineStartType = "DEFAULT" | "LAZY" | "ATOMIC" | "UNDISPATCHED";

export interface SemaphoreLike {
  readonly permits: number;
}

export type ProgressCallback = (completed: number, total: number) => void | Promise<void>;

// 真实 Coroutine 是链式回调的协程包装；替身只保留「创建即挂起/LAZY 待触发 + 结果与失败」三件事
export class Deferred<T> {
  readonly startType: CoroutineStartType;
  readonly scope: CoroutineScopeLike;
  readonly context: CoroutineContextLike;
  readonly executeContext: CoroutineContextLike;
  readonly semaphore: SemaphoreLike | null;
  executed = false;
  result: T | null = null;
  failure: Error | null = null;
  private readonly block: () => Promise<T>;
  private pending: Promise<void> | null = null;

  constructor(
    scope: CoroutineScopeLike,
    context: CoroutineContextLike,
    startType: CoroutineStartType,
    executeContext: CoroutineContextLike,
    semaphore: SemaphoreLike | null,
    block: () => Promise<T>,
  ) {
    this.scope = scope;
    this.context = context;
    this.startType = startType;
    this.executeContext = executeContext;
    this.semaphore = semaphore;
    this.block = block;
  }

  startNow(): Promise<void> {
    if (this.executed) {
      return this.pending === null ? Promise.resolve() : this.pending;
    }
    this.executed = true;
    this.pending = this.block().then(
      (value: T): void => {
        this.result = value;
      },
      (error: Error): void => {
        this.failure = error;
      },
    );
    return this.pending;
  }
}

const createdDeferreds: Deferred<string | void>[] = [];

export function resetDeferreds(): void {
  createdDeferreds.length = 0;
}

export function createdDeferredCount(): number {
  return createdDeferreds.length;
}

function createDeferred<T>(
  scope: CoroutineScopeLike,
  context: CoroutineContextLike,
  startType: CoroutineStartType,
  executeContext: CoroutineContextLike,
  semaphore: SemaphoreLike | null,
  block: () => Promise<T>,
): Deferred<T> {
  const deferred = new Deferred<T>(scope, context, startType, executeContext, semaphore, block);
  createdDeferreds.push(deferred);
  if (startType !== "LAZY") {
    void deferred.startNow();
  }
  return deferred;
}

// appDb.bookChapterDao 的替身：记录最后一次查询参数
export class ChapterDaoStub {
  readonly chapters: Map<string, BookChapter> = new Map<string, BookChapter>();
  lastBookUrl: string | null = null;
  lastIndex = -1;

  getChapter(bookUrl: string, index: number): BookChapter | null {
    this.lastBookUrl = bookUrl;
    this.lastIndex = index;
    const found = this.chapters.get(bookUrl + "#" + String(index));
    return found === undefined ? null : found;
  }

  reset(): void {
    this.chapters.clear();
    this.lastBookUrl = null;
    this.lastIndex = -1;
  }
}

export const chapterDao: ChapterDaoStub = new ChapterDaoStub();

// BookHelp 的替身：可配置返回值 + 调用序
export class BookHelpStub {
  contentValue: string | null = null;
  imageContentValue = false;
  explicitImageContentValue = false;
  hasContentValue = false;
  saveImagesFailures = 0;
  cacheCompleteValue = true;
  readonly calls: string[] = [];

  reset(): void {
    this.contentValue = null;
    this.imageContentValue = false;
    this.explicitImageContentValue = false;
    this.hasContentValue = false;
    this.saveImagesFailures = 0;
    this.cacheCompleteValue = true;
    this.calls.length = 0;
  }

  hasExplicitImageContent(book: Book, chapter: BookChapter): boolean {
    this.calls.push("hasExplicitImageContent:" + book.name + "/" + chapter.title);
    return this.explicitImageContentValue;
  }

  hasImageContent(book: Book, bookChapter: BookChapter): boolean {
    this.calls.push("hasImageContent:" + book.name + "/" + bookChapter.title);
    return this.imageContentValue;
  }

  hasContent(book: Book, bookChapter: BookChapter): boolean {
    this.calls.push("hasContent:" + book.name + "/" + bookChapter.title);
    return this.hasContentValue;
  }

  getContent(book: Book, bookChapter: BookChapter): string | null {
    this.calls.push("getContent:" + book.name + "/" + bookChapter.title);
    return this.contentValue;
  }

  async saveImages(
    bookSource: BookSource,
    book: Book,
    bookChapter: BookChapter,
    content: string,
    concurrency = 1,
    onProgress: ProgressCallback | null = null,
    explicitDownload = false,
  ): Promise<number> {
    this.calls.push("saveImages:" + content + ":" + String(concurrency) + ":" + String(explicitDownload));
    if (onProgress !== null) {
      await onProgress(1, 1);
    }
    return this.saveImagesFailures;
  }

  isChapterImageCacheComplete(book: Book, bookChapter: BookChapter, failures: number): boolean {
    this.calls.push("isComplete:" + String(failures));
    return this.cacheCompleteValue;
  }
}

export const bookHelp: BookHelpStub = new BookHelpStub();

// WebBook 的替身：记录 getContent 入参与 getContentAwait 的最后一次调用
export class WebBookStub {
  contentAwaitValue = "";
  lastAwaitBookUrl: string | null = null;
  lastAwaitIndex = -1;
  lastGetContentArgs = "";

  reset(): void {
    this.contentAwaitValue = "";
    this.lastAwaitBookUrl = null;
    this.lastAwaitIndex = -1;
    this.lastGetContentArgs = "";
  }

  getContent(
    scope: CoroutineScopeLike,
    bookSource: BookSource,
    book: Book,
    bookChapter: BookChapter,
    context: CoroutineContextLike,
    startType: CoroutineStartType = "DEFAULT",
    executeContext: CoroutineContextLike = context,
    semaphore: SemaphoreLike | null = null,
  ): Deferred<string> {
    this.lastGetContentArgs =
      "source=" + bookSource.bookSourceUrl + "|book=" + book.name + "|chapter=" + bookChapter.title +
      "|sem=" + String(semaphore !== null) + "|lazy=" + String(startType === "LAZY");
    return createDeferred<string>(scope, context, startType, executeContext, semaphore, async (): Promise<string> => {
      return this.getContentAwait(bookSource, book, bookChapter);
    });
  }

  async getContentAwait(bookSource: BookSource, book: Book, bookChapter: BookChapter): Promise<string> {
    this.lastAwaitBookUrl = book.bookUrl;
    this.lastAwaitIndex = bookChapter.index;
    return this.contentAwaitValue;
  }
}

export const webBook: WebBookStub = new WebBookStub();

export class CacheDownloadRepository {
  getChapter(bookUrl: string, index: number): BookChapter | null {
    return chapterDao.getChapter(bookUrl, index);
  }

  hasImageContent(book: Book, chapter: BookChapter, explicitDownload = false): boolean {
    return explicitDownload ? bookHelp.hasExplicitImageContent(book, chapter) : bookHelp.hasImageContent(book, chapter);
  }

  hasContent(book: Book, chapter: BookChapter): boolean {
    return bookHelp.hasContent(book, chapter);
  }

  saveCachedImagesTask(
    scope: CoroutineScopeLike,
    context: CoroutineContextLike,
    bookSource: BookSource,
    book: Book,
    chapter: BookChapter,
    startType: CoroutineStartType = "LAZY",
    onProgress: ProgressCallback | null = null,
    explicitDownload = false,
  ): Deferred<void> {
    return createDeferred<void>(scope, context, startType, context, null, async (): Promise<void> => {
      await this.saveCachedImagesAwait(bookSource, book, chapter, onProgress, explicitDownload);
    });
  }

  async saveCachedImagesAwait(
    bookSource: BookSource,
    book: Book,
    chapter: BookChapter,
    onProgress: ProgressCallback | null = null,
    explicitDownload = false,
  ): Promise<void> {
    const content = bookHelp.getContent(book, chapter);
    if (content === null) {
      throw new NoStackTraceError(book.name + " " + chapter.title + " 图片缓存未完成：缺少正文");
    }
    const failures = await bookHelp.saveImages(bookSource, book, chapter, content, 1, onProgress, explicitDownload);
    if (!bookHelp.isChapterImageCacheComplete(book, chapter, failures)) {
      throw new NoStackTraceError(book.name + " " + chapter.title + " 图片缓存未完成");
    }
  }

  downloadContentTask(
    scope: CoroutineScopeLike,
    bookSource: BookSource,
    book: Book,
    chapter: BookChapter,
    context: CoroutineContextLike,
    startType: CoroutineStartType = "LAZY",
    executeContext: CoroutineContextLike = context,
    semaphore: SemaphoreLike | null = null,
  ): Deferred<string> {
    return webBook.getContent(scope, bookSource, book, chapter, context, startType, executeContext, semaphore);
  }

  cacheContentTask(
    scope: CoroutineScopeLike,
    bookSource: BookSource,
    book: Book,
    chapter: BookChapter,
    context: CoroutineContextLike,
    startType: CoroutineStartType = "LAZY",
    executeContext: CoroutineContextLike = context,
  ): Deferred<string> {
    return createDeferred<string>(scope, context, startType, executeContext, null, async (): Promise<string> => {
      return webBook.getContentAwait(bookSource, book, chapter);
    });
  }

  async downloadContentAwait(bookSource: BookSource, book: Book, chapter: BookChapter): Promise<string> {
    return webBook.getContentAwait(bookSource, book, chapter);
  }
}
