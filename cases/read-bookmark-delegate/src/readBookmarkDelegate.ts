// 转写自 .refs/b2/read-bookmark-delegate/closure-min 的**书签域**声明文件：
//   ReadBookmarkDelegate.kt（187）+ ReaderBookmarkState.kt（60）+ ReaderBookmarkBadge.kt（41）
//   + ReaderPageContext 声明（来自 ReaderPageNavigator.kt 第 21-29 行）
// 边界替身（与 stubs/ 一一对应）：kotlinx.coroutines(+sync/flow)、Bookmark、Book、BookmarkRepository、
//   ReadBook、ReadBookEffect/ReadBookSheet、io.legado.app.R、splitties.init.appCtx。
// 刻意不转写：ReaderPage.kt / ReaderPageNavigator.kt 其余部分 / ReaderSemanticLocation.kt /
//   ReaderEmphasisUnderlineRun.kt（分页与几何模型，与书签域无调用关系，见 README「转写面」）。

// ---------------------------------------------------------------------------
// 边界替身：kotlinx.coroutines
// ---------------------------------------------------------------------------

export class CoroutineDispatcher {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }
}

export class Dispatchers {
  static readonly IO: CoroutineDispatcher = new CoroutineDispatcher("IO");
  static readonly Main: CoroutineDispatcher = new CoroutineDispatcher("Main");
}

export class Job {
  isActive: boolean = true;

  cancel(): void {
    this.isActive = false;
  }
}

export class CoroutineScope {
  readonly coroutineContext: CoroutineDispatcher;

  constructor(coroutineContext: CoroutineDispatcher = Dispatchers.IO) {
    this.coroutineContext = coroutineContext;
  }

  launch(block: () => void): Job {
    const job = new Job();
    block();
    job.isActive = false;
    return job;
  }

  /** 对应 suspend withContext：同步替身直接执行。 */
  withContext(dispatcher: CoroutineDispatcher, block: () => void): void {
    block();
  }
}

// ---------------------------------------------------------------------------
// 边界替身：kotlinx.coroutines.flow（同步有限序列）
// ---------------------------------------------------------------------------

export interface Flow<T> {
  materialize(): T[];

  collect(collector: (value: T) => void): void;
}

export class ListFlow<T> implements Flow<T> {
  private readonly values: T[];

  constructor(values: T[]) {
    this.values = values;
  }

  materialize(): T[] {
    return this.values;
  }

  collect(collector: (value: T) => void): void {
    for (const value of this.values) collector(value);
  }
}

export function flowOf<T>(value: T): Flow<T> {
  return new ListFlow<T>([value]);
}

export function mapFlow<T, R>(flow: Flow<T>, transform: (value: T) => R): Flow<R> {
  return new ListFlow<R>(flow.materialize().map(transform));
}

function sameValue<T>(left: T, right: T): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  }
  return left === right;
}

export function distinctUntilChanged<T>(flow: Flow<T>): Flow<T> {
  const result: T[] = [];
  for (const value of flow.materialize()) {
    if (result.length === 0 || !sameValue(result[result.length - 1], value)) result.push(value);
  }
  return new ListFlow<T>(result);
}

export function flatMapLatest<T, R>(flow: Flow<T>, transform: (value: T) => Flow<R>): Flow<R> {
  const result: R[] = [];
  for (const value of flow.materialize()) {
    for (const inner of transform(value).materialize()) result.push(inner);
  }
  return new ListFlow<R>(result);
}

// ---------------------------------------------------------------------------
// 边界替身：kotlinx.coroutines.sync / splitties.init.appCtx / io.legado.app.R
// ---------------------------------------------------------------------------

export class Mutex {
  withLock<T>(action: () => T): T {
    return action();
  }
}

export class AppCtx {
  private readonly strings: Map<number, string> = new Map<number, string>();

  getString(resId: number): string {
    const stored = this.strings.get(resId);
    return stored === undefined ? "res#" + String(resId) : stored;
  }

  putString(resId: number, value: string): void {
    this.strings.set(resId, value);
  }
}

export const appCtx: AppCtx = new AppCtx();

export const R = {
  string: {
    bookmark_added: 0x7f0a0001,
    bookmark_removed: 0x7f0a0002,
  },
};

// ---------------------------------------------------------------------------
// 边界替身：实体与会话单例
// ---------------------------------------------------------------------------

export class Book {
  readonly bookUrl: string;
  readonly name: string;
  readonly author: string;

  constructor(bookUrl: string = "", name: string = "", author: string = "") {
    this.bookUrl = bookUrl;
    this.name = name;
    this.author = author;
  }
}

export class Bookmark {
  time: number;
  bookName: string;
  bookAuthor: string;
  bookUrl: string;
  chapterIndex: number;
  chapterPos: number;
  chapterName: string;
  bookText: string;
  content: string;

  constructor(
    time: number = 0,
    bookName: string = "",
    bookAuthor: string = "",
    bookUrl: string = "",
    chapterIndex: number = 0,
    chapterPos: number = 0,
    chapterName: string = "",
    bookText: string = "",
    content: string = "",
  ) {
    this.time = time;
    this.bookName = bookName;
    this.bookAuthor = bookAuthor;
    this.bookUrl = bookUrl;
    this.chapterIndex = chapterIndex;
    this.chapterPos = chapterPos;
    this.chapterName = chapterName;
    this.bookText = bookText;
    this.content = content;
  }
}

export class ReadBookState {
  book: Book | null = null;
  durChapterIndex: number = 0;
  durChapterPos: number = 0;
}

export const readBook: ReadBookState = new ReadBookState();

export class BookmarkRepository {
  private readonly byBook: Map<string, Bookmark[]> = new Map<string, Bookmark[]>();
  chapterRangeRecords: Bookmark[] = [];
  readonly rangeQueries: string[] = [];
  readonly saved: Bookmark[] = [];
  readonly deleted: Bookmark[] = [];

  private keyOf(bookName: string, bookAuthor: string): string {
    return bookName + "\u0000" + bookAuthor;
  }

  setByBook(bookName: string, bookAuthor: string, bookmarks: Bookmark[]): void {
    this.byBook.set(this.keyOf(bookName, bookAuthor), bookmarks);
  }

  flowByBook(bookName: string, bookAuthor: string): Flow<Bookmark[]> {
    const stored = this.byBook.get(this.keyOf(bookName, bookAuthor));
    return new ListFlow<Bookmark[]>([stored === undefined ? [] : stored]);
  }

  getByChapterRange(
    bookName: string,
    bookAuthor: string,
    chapterIndex: number,
    startPos: number,
    endPos: number,
  ): Bookmark[] {
    this.rangeQueries.push(
      bookName + "/" + bookAuthor + "#" + String(chapterIndex) + "[" + String(startPos) + "," + String(endPos) + ")",
    );
    return this.chapterRangeRecords;
  }

  save(bookmark: Bookmark): void {
    this.saved.push(bookmark);
  }

  delete(bookmark: Bookmark): void {
    this.deleted.push(bookmark);
  }
}

// ---------------------------------------------------------------------------
// ReadBookEffect / ReadBookSheet（ReadBookContract 替身）
// ---------------------------------------------------------------------------

export type ReadBookEffect = { kind: "upBookmarkBadge" } | { kind: "showToast"; message: string };

export type ReadBookSheet = { kind: "bookmark"; bookmark: Bookmark };

export type BookKey = [string, string];
export type BookKeyBookmarks = [BookKey | null, Bookmark[]];

// ---------------------------------------------------------------------------
// ReaderPageContext（ReaderPageNavigator.kt:21-29 的声明）
// ---------------------------------------------------------------------------

export class ReaderPageContext {
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly startPosition: number;
  readonly endPosition: number;
  readonly text: string;
  readonly contentStartPosition: number | null;
  readonly anchorText: string | null;

  constructor(
    chapterIndex: number,
    chapterTitle: string,
    startPosition: number,
    endPosition: number,
    text: string,
    contentStartPosition: number | null = null,
    anchorText: string | null = null,
  ) {
    this.chapterIndex = chapterIndex;
    this.chapterTitle = chapterTitle;
    this.startPosition = startPosition;
    this.endPosition = endPosition;
    this.text = text;
    this.contentStartPosition = contentStartPosition;
    this.anchorText = anchorText;
  }
}

// ---------------------------------------------------------------------------
// ReaderBookmarkState.kt
// ---------------------------------------------------------------------------

class BookmarkSnapshot {
  readonly bookName: string;
  readonly bookAuthor: string;
  readonly positionsByChapter: Map<number, number[]>;

  constructor(bookName: string, bookAuthor: string, positionsByChapter: Map<number, number[]>) {
    this.bookName = bookName;
    this.bookAuthor = bookAuthor;
    this.positionsByChapter = positionsByChapter;
  }
}

let bookmarkSnapshot: BookmarkSnapshot | null = null;

export class ReaderBookmarkState {
  static hasBookmarkInRange(
    bookName: string,
    bookAuthor: string,
    chapterIndex: number,
    startPos: number,
    endPos: number,
  ): boolean {
    const snap = bookmarkSnapshot;
    if (snap === null) return false;
    if (snap.bookName !== bookName || snap.bookAuthor !== bookAuthor) return false;
    const positions = snap.positionsByChapter.get(chapterIndex);
    if (positions === undefined) return false;
    for (const position of positions) {
      if (position >= startPos && position < endPos) return true;
    }
    return false;
  }

  static update(bookName: string, bookAuthor: string, bookmarks: Bookmark[]): void {
    const positionsByChapter = new Map<number, number[]>();
    for (const bookmark of bookmarks) {
      const existing = positionsByChapter.get(bookmark.chapterIndex);
      if (existing === undefined) positionsByChapter.set(bookmark.chapterIndex, [bookmark.chapterPos]);
      else existing.push(bookmark.chapterPos);
    }
    bookmarkSnapshot = new BookmarkSnapshot(bookName, bookAuthor, positionsByChapter);
  }

  static clear(): void {
    bookmarkSnapshot = null;
  }
}

// ---------------------------------------------------------------------------
// ReaderBookmarkBadge.kt
// ---------------------------------------------------------------------------

function f32(value: number): number {
  return Math.fround(value);
}

export class ReaderBookmarkBadge {
  readonly leftPx: number;
  readonly topPx: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly imageSource: string;
  readonly imageVersion: string;

  constructor(
    leftPx: number,
    topPx: number,
    widthPx: number,
    heightPx: number,
    imageSource: string = "",
    imageVersion: string = "",
  ) {
    this.leftPx = leftPx;
    this.topPx = topPx;
    this.widthPx = widthPx;
    this.heightPx = heightPx;
    this.imageSource = imageSource;
    this.imageVersion = imageVersion;
  }

  static create(
    hasBookmark: boolean,
    isScroll: boolean,
    pageWidthPx: number,
    contentTopPx: number,
    contentRightPaddingPx: number,
    density: number,
    sizeDp: number,
    imageSource: string = "",
    imageVersion: string = "",
  ): ReaderBookmarkBadge | null {
    if (!hasBookmark || isScroll || sizeDp <= 0) return null;
    const width = Math.max(1, Math.trunc(f32(sizeDp * density)));
    return new ReaderBookmarkBadge(
      f32(f32(pageWidthPx - contentRightPaddingPx) - f32(6 * density) - width),
      contentTopPx,
      width,
      width * 2,
      imageSource,
      imageVersion,
    );
  }
}

// ---------------------------------------------------------------------------
// ReadBookmarkDelegate.kt
// ---------------------------------------------------------------------------

export interface BookmarkHost {
  currentCanvasPage(): ReaderPageContext | null;

  setActiveSheet(sheet: ReadBookSheet | null): void;

  emitEffect(effect: ReadBookEffect): void;
}

const BOOK_TEXT_MARKS = /[袮꧁]/g;
const SEPARATOR_KEY = "\u0000";

export class ReadBookmarkDelegate {
  private readonly scope: CoroutineScope;
  private readonly host: BookmarkHost;
  private readonly bookmarkRepository: BookmarkRepository;
  private readonly bookKey: Flow<BookKey | null>;
  private readonly toggleMutex: Mutex = new Mutex();

  constructor(
    scope: CoroutineScope,
    host: BookmarkHost,
    bookmarkRepository: BookmarkRepository,
    bookKey: Flow<BookKey | null>,
  ) {
    this.scope = scope;
    this.host = host;
    this.bookmarkRepository = bookmarkRepository;
    this.bookKey = bookKey;
  }

  start(): void {
    this.scope.launch(() => {
      try {
        const mapped = flatMapLatest<BookKey | null, BookKeyBookmarks>(
          distinctUntilChanged(this.bookKey),
          (key) => {
            if (key === null) return flowOf<BookKeyBookmarks>([null, []]);
            return mapFlow<Bookmark[], BookKeyBookmarks>(
              this.bookmarkRepository.flowByBook(key[0], key[1]),
              (bookmarks) => [key, bookmarks],
            );
          },
        );
        mapped.collect((value) => {
          const key = value[0];
          const bookmarks = value[1];
          if (key === null) {
            ReaderBookmarkState.clear();
          } else {
            ReaderBookmarkState.update(key[0], key[1], bookmarks);
          }
          this.host.emitEffect({ kind: "upBookmarkBadge" });
        });
      } finally {
        ReaderBookmarkState.clear();
      }
    });
  }

  toggleForCurrentPage(): void {
    this.scope.launch(() => {
      this.toggleMutex.withLock(() => {
        const book = readBook.book;
        if (book === null) return;
        const page = this.currentPage();
        if (page === null) return;
        const existing = this.bookmarkRepository.getByChapterRange(
          book.name,
          book.author,
          page.chapterIndex,
          page.startPosition,
          page.endPosition,
        );
        if (existing.length === 0) {
          this.bookmarkRepository.save(new Bookmark(
            0,
            book.name,
            book.author,
            book.bookUrl,
            page.chapterIndex,
            readBook.durChapterPos,
            page.chapterTitle,
            page.text.replace(BOOK_TEXT_MARKS, "").trim(),
            "",
          ));
          this.host.emitEffect({ kind: "showToast", message: appCtx.getString(R.string.bookmark_added) });
        } else {
          let nearest: Bookmark | null = null;
          let best = 0;
          for (const candidate of existing) {
            const distance = Math.abs(candidate.chapterPos - readBook.durChapterPos);
            if (nearest === null || distance < best) {
              nearest = candidate;
              best = distance;
            }
          }
          if (nearest === null) return;
          this.bookmarkRepository.delete(nearest);
          this.host.emitEffect({ kind: "showToast", message: appCtx.getString(R.string.bookmark_removed) });
        }
      });
    });
  }

  addForCurrentPage(): void {
    this.scope.launch(() => {
      const book = readBook.book;
      if (book === null) return;
      const page = this.currentPage();
      if (page === null) return;
      const bookmark = new Bookmark(
        0,
        book.name,
        book.author,
        book.bookUrl,
        page.chapterIndex,
        readBook.durChapterPos,
        page.chapterTitle,
        page.text,
        "",
      );
      this.scope.withContext(Dispatchers.Main, () => {
        this.host.setActiveSheet({ kind: "bookmark", bookmark: bookmark });
      });
    });
  }

  openEditor(bookmark: Bookmark): void {
    this.host.setActiveSheet({ kind: "bookmark", bookmark: bookmark });
  }

  save(bookmark: Bookmark): void {
    this.scope.launch(() => {
      this.bookmarkRepository.save(bookmark);
      this.host.setActiveSheet(null);
    });
  }

  delete(bookmark: Bookmark): void {
    this.scope.launch(() => {
      this.bookmarkRepository.delete(bookmark);
      this.host.setActiveSheet(null);
    });
  }

  private currentPage(): ReaderPageContext | null {
    const page = this.host.currentCanvasPage();
    if (page === null) return null;
    return page.chapterIndex === readBook.durChapterIndex ? page : null;
  }
}

export { SEPARATOR_KEY };
