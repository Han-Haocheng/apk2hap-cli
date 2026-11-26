// 转写自 .refs/b2/reader-session/closure-min 的 ReaderSession.kt（138 行）+ BookProgress.kt（21 行），
// 边界替身语义见 stubs/（ReadBook / LegacyReaderSnapshot / Book / kotlinx.coroutines.flow）。

export class Book {
  readonly bookUrl: string;
  readonly name: string;
  readonly author: string;
  readonly durChapterIndex: number;
  readonly durChapterPos: number;
  readonly durChapterTime: number;
  readonly durChapterTitle: string | null;

  constructor(
    bookUrl: string,
    name: string,
    author: string,
    durChapterIndex: number = 0,
    durChapterPos: number = 0,
    durChapterTime: number = 0,
    durChapterTitle: string | null = null,
  ) {
    this.bookUrl = bookUrl;
    this.name = name;
    this.author = author;
    this.durChapterIndex = durChapterIndex;
    this.durChapterPos = durChapterPos;
    this.durChapterTime = durChapterTime;
    this.durChapterTitle = durChapterTitle;
  }
}

export class BookProgress {
  readonly name: string;
  readonly author: string;
  readonly durChapterIndex: number;
  readonly durChapterPos: number;
  readonly durChapterTime: number;
  readonly durChapterTitle: string | null;

  constructor(
    name: string,
    author: string,
    durChapterIndex: number,
    durChapterPos: number,
    durChapterTime: number,
    durChapterTitle: string | null,
  ) {
    this.name = name;
    this.author = author;
    this.durChapterIndex = durChapterIndex;
    this.durChapterPos = durChapterPos;
    this.durChapterTime = durChapterTime;
    this.durChapterTitle = durChapterTitle;
  }

  /** 对应 Kotlin 次构造 BookProgress(book)。 */
  static fromBook(book: Book): BookProgress {
    return new BookProgress(
      book.name,
      book.author,
      book.durChapterIndex,
      book.durChapterPos,
      book.durChapterTime,
      book.durChapterTitle,
    );
  }
}

export class LegacyReaderSnapshot {
  readonly bookUrl: string | null;
  readonly bookName: string | null;
  readonly chapterIndex: number;
  readonly chapterPos: number;
  readonly chapterCount: number;
  readonly simulatedChapterCount: number;
  readonly isLocalBook: boolean;

  constructor(
    bookUrl: string | null = null,
    bookName: string | null = null,
    chapterIndex: number = 0,
    chapterPos: number = 0,
    chapterCount: number = 0,
    simulatedChapterCount: number = 0,
    isLocalBook: boolean = true,
  ) {
    this.bookUrl = bookUrl;
    this.bookName = bookName;
    this.chapterIndex = chapterIndex;
    this.chapterPos = chapterPos;
    this.chapterCount = chapterCount;
    this.simulatedChapterCount = simulatedChapterCount;
    this.isLocalBook = isLocalBook;
  }
}

/** 替身语义：无订阅者时 tryEmit 丢弃（replay=0）；有订阅者时按订阅顺序入队。 */
export class MutableSharedFlow<T> {
  readonly extraBufferCapacity: number;
  private readonly subscribers: T[][] = [];
  private dropped: number = 0;

  constructor(extraBufferCapacity: number = 0) {
    this.extraBufferCapacity = extraBufferCapacity;
  }

  tryEmit(value: T): boolean {
    if (this.subscribers.length === 0) {
      this.dropped += 1;
      return true;
    }
    for (const queue of this.subscribers) {
      queue.push(value);
    }
    return true;
  }

  subscribe(): T[] {
    const queue: T[] = [];
    this.subscribers.push(queue);
    return queue;
  }

  droppedCount(): number {
    return this.dropped;
  }
}

export type SharedFlow<T> = MutableSharedFlow<T>;

export class StateFlow<T> {
  private current: T;

  constructor(initial: T) {
    this.current = initial;
  }

  get value(): T {
    return this.current;
  }

  set(value: T): void {
    this.current = value;
  }
}

export type MutableStateFlow<T> = StateFlow<T>;

export type SessionEvent =
  | { kind: "stateInvalidated" }
  | { kind: "chapterListRequested"; book: Book }
  | { kind: "bookChanged" }
  | { kind: "newProgressAvailable"; progress: BookProgress };

export interface CallBack {
  upMenuView(): void;
  loadChapterList(book: Book): void;
  notifyBookChanged(): void;
  sureNewProgress(progress: BookProgress): void;
}

/** 替身：对应上游 ReadBook（ReadBook.kt:131 的 object）。 */
export class ReadBook {
  book: Book | null = null;
  callBack: CallBack | null = null;
  chapterSize: number = 0;
  simulatedChapterSize: number = 0;
  isLocalBook: boolean = true;
  durChapterIndex: number = 0;
  durChapterPos: number = 0;

  readonly snapshot: MutableStateFlow<LegacyReaderSnapshot> = new StateFlow<LegacyReaderSnapshot>(
    new LegacyReaderSnapshot(),
  );

  private buildSnapshot(): LegacyReaderSnapshot {
    const current = this.book;
    return new LegacyReaderSnapshot(
      current === null ? null : current.bookUrl,
      current === null ? null : current.name,
      this.durChapterIndex,
      this.durChapterPos,
      this.chapterSize,
      this.simulatedChapterSize,
      this.isLocalBook,
    );
  }

  private publishSnapshot(): void {
    this.snapshot.set(this.buildSnapshot());
  }

  resetForTest(book: Book | null, chapterCount: number, index: number = 0, position: number = 0): void {
    this.book = book;
    this.chapterSize = chapterCount;
    this.simulatedChapterSize = chapterCount;
    this.durChapterIndex = index;
    this.durChapterPos = position;
    this.publishSnapshot();
  }

  register(cb: CallBack): void {
    const previous = this.callBack;
    if (previous !== null) previous.notifyBookChanged();
    this.callBack = cb;
  }

  unregister(cb: CallBack): void {
    if (this.callBack === cb) this.callBack = null;
  }

  isCurrentBook(bookUrl: string): boolean {
    const current = this.book;
    return current !== null && current.bookUrl === bookUrl;
  }

  openChapter(index: number, position: number = 0): void {
    if (index < this.chapterSize) {
      this.durChapterIndex = index;
      this.durChapterPos = position;
      this.publishSnapshot();
    }
  }

  moveToNextChapter(upContent: boolean, upContentInPlace: boolean = true): boolean {
    if (this.durChapterIndex < this.simulatedChapterSize - 1) {
      this.durChapterIndex += 1;
      this.durChapterPos = 0;
      const cb = this.callBack;
      if (cb !== null) cb.upMenuView();
      this.publishSnapshot();
      return true;
    }
    return false;
  }

  moveToPrevChapter(upContent: boolean, toLast: boolean = true, upContentInPlace: boolean = true): boolean {
    if (this.durChapterIndex > 0) {
      this.durChapterIndex -= 1;
      this.durChapterPos = 0;
      const cb = this.callBack;
      if (cb !== null) cb.upMenuView();
      this.publishSnapshot();
      return true;
    }
    return false;
  }

  updateReadingPosition(position: number, publish: boolean = true): void {
    this.durChapterPos = position;
    if (publish) this.publishSnapshot();
  }
}

export const readBook: ReadBook = new ReadBook();

export interface ReaderSession {
  readonly state: StateFlow<LegacyReaderSnapshot>;
  readonly events: SharedFlow<SessionEvent>;
  attach(): void;
  detach(): void;
  isCurrentBook(bookUrl: string): boolean;
  moveToChapter(index: number, position?: number): void;
  nextChapter(): void;
  previousChapter(): void;
  updateViewport(position: number): void;
}

/** 对应上游 LegacyReaderSession（ReaderSession.kt:86）。 */
export class LegacyReaderSession implements ReaderSession, CallBack {
  private readonly _events: MutableSharedFlow<SessionEvent> = new MutableSharedFlow<SessionEvent>(16);

  readonly events: SharedFlow<SessionEvent> = this._events;

  get state(): StateFlow<LegacyReaderSnapshot> {
    return readBook.snapshot;
  }

  attach(): void {
    readBook.register(this);
  }

  detach(): void {
    readBook.unregister(this);
  }

  isCurrentBook(bookUrl: string): boolean {
    return readBook.isCurrentBook(bookUrl);
  }

  moveToChapter(index: number, position: number = 0): void {
    readBook.openChapter(index, position);
  }

  nextChapter(): void {
    readBook.moveToNextChapter(true);
  }

  previousChapter(): void {
    readBook.moveToPrevChapter(true);
  }

  updateViewport(position: number): void {
    readBook.updateReadingPosition(position);
  }

  upMenuView(): void {
    this._events.tryEmit({ kind: "stateInvalidated" });
  }

  loadChapterList(book: Book): void {
    this._events.tryEmit({ kind: "chapterListRequested", book: book });
  }

  notifyBookChanged(): void {
    this._events.tryEmit({ kind: "bookChanged" });
  }

  sureNewProgress(progress: BookProgress): void {
    this._events.tryEmit({ kind: "newProgressAvailable", progress: progress });
  }
}
