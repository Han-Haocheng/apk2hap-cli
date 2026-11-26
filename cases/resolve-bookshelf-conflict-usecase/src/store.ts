export const BookType = {
  video: 0b100,
  text: 0b1000,
  updateError: 0b10000,
  audio: 0b100000,
  image: 0b1000000,
  webFile: 0b10000000,
  local: 0b100000000,
  archive: 0b1000000000,
  notShelf: 0b10000000000,
};

export type ReadConfig = { fixedType: boolean };

export type Book = {
  bookUrl: string;
  name: string;
  author: string;
  origin: string;
  tocUrl: string;
  type: number;
  group: number;
  order: number;
  customCoverUrl: string;
  customTag: string;
  customIntro: string;
  remark: string;
  canUpdate: boolean;
  disableReadRecord: boolean;
  readConfig: string | null;
  wordCount: string | null;
  totalChapterNum: number;
  durChapterIndex: number;
  durChapterTitle: string | null;
  durChapterPos: number;
  durChapterTime: number;
  config: ReadConfig;
};

export function emptyBook(): Book {
  return {
    bookUrl: "",
    name: "",
    author: "",
    origin: "",
    tocUrl: "",
    type: 0,
    group: 0,
    order: 0,
    customCoverUrl: "",
    customTag: "",
    customIntro: "",
    remark: "",
    canUpdate: true,
    disableReadRecord: false,
    readConfig: null,
    wordCount: null,
    totalChapterNum: 0,
    durChapterIndex: 0,
    durChapterTitle: null,
    durChapterPos: 0,
    durChapterTime: 0,
    config: { fixedType: false },
  };
}

export type BookChapter = { bookUrl: string; url: string; index: number; title: string };

export type BookSource = { bookSourceUrl: string; bookSourceName: string };

export type ChangeSourceMigrationOptions = {
  migrateChapters: boolean;
  migrateReadingProgress: boolean;
  migrateGroup: boolean;
  migrateCover: boolean;
  migrateCategory: boolean;
  migrateRemark: boolean;
  migrateAuthor: boolean;
  migrateReadConfig: boolean;
  deleteDownloadedChapters: boolean;
};

export function defaultMigrationOptions(): ChangeSourceMigrationOptions {
  return {
    migrateChapters: true,
    migrateReadingProgress: true,
    migrateGroup: true,
    migrateCover: true,
    migrateCategory: true,
    migrateRemark: true,
    migrateAuthor: true,
    migrateReadConfig: true,
    deleteDownloadedChapters: false,
  };
}

/** Kotlin: Book.removeType(vararg types) —— 逐个 type 位取反清除。 */
export function removeType(book: Book, ...types: number[]): void {
  for (const type of types) {
    book.type = book.type & ~type;
  }
}

/** Kotlin: BookMigration.copyMigratableFieldsTo（共存方向，只从旧书往新书搬）。 */
export function copyMigratableFieldsTo(
  source: Book,
  target: Book,
  options: ChangeSourceMigrationOptions,
): void {
  if (options.migrateGroup) {
    target.group = source.group;
  }
  if (options.migrateCover) {
    target.customCoverUrl = source.customCoverUrl;
  }
  if (options.migrateCategory) {
    target.customTag = source.customTag;
  }
  if (options.migrateRemark) {
    target.customIntro = source.customIntro;
    target.remark = source.remark;
  }
  if (options.migrateAuthor) {
    target.author = source.author;
  }
  if (options.migrateReadConfig) {
    target.readConfig = source.readConfig;
  }
  if (options.migrateReadingProgress) {
    target.durChapterIndex = source.durChapterIndex;
    target.durChapterTitle = source.durChapterTitle;
    target.durChapterPos = source.durChapterPos;
    target.durChapterTime = source.durChapterTime;
  }
  if (target.wordCount === null || target.wordCount.trim() === "") {
    target.wordCount = source.wordCount;
  }
}

/**
 * Kotlin: BookMigration.migrateInto（换源/迁移方向）。
 * 注意：本 case 的 harness **不驱动** 这个函数（入口只在换源用例里调用它），
 * 其中 getDurChapter / getDisplayTitle / ContentProcessor 三处边界语义未建模（见 README 未验证）。
 */
export function migrateInto(
  source: Book,
  target: Book,
  chapters: BookChapter[],
  options: ChangeSourceMigrationOptions,
  defaultReplaceEnabled: boolean,
  chineseConverterType: number,
): void {
  target.totalChapterNum = chapters.length;
  if (options.migrateReadingProgress && chapters.length > 0) {
    const raw = source.durChapterIndex <= 0 || chapters.length === 0 ? 0 : source.durChapterIndex;
    target.durChapterIndex = Math.min(Math.max(raw, 0), chapters.length - 1);
    target.durChapterTitle = chapters[target.durChapterIndex].title;
    target.durChapterPos = source.durChapterPos;
    target.durChapterTime = source.durChapterTime;
  } else {
    target.durChapterIndex = 0;
    target.durChapterTitle = chapters.length > 0 ? chapters[0].title : null;
    target.durChapterPos = 0;
    target.durChapterTime = 0;
  }
  if (options.migrateGroup) {
    target.group = source.group;
    target.order = source.order;
  }
  if (options.migrateCover) {
    target.customCoverUrl = source.customCoverUrl;
  }
  if (options.migrateCategory) {
    target.customTag = source.customTag;
  }
  if (options.migrateRemark) {
    target.customIntro = source.customIntro;
    target.remark = source.remark;
  }
  if (options.migrateAuthor) {
    target.author = source.author;
  }
  target.canUpdate = source.canUpdate;
  target.disableReadRecord = source.disableReadRecord;
  if (source.config.fixedType) {
    target.type = source.type;
  }
  if (options.migrateReadConfig) {
    target.readConfig = source.readConfig;
  }
  if (target.wordCount === null || target.wordCount.trim() === "") {
    target.wordCount = source.wordCount;
  }
  removeType(target, BookType.updateError);
}

export type ExecResult<T> = { ok: true; value: T } | { ok: false; error: Error };

export type BookRepository = {
  getBook: (bookUrl: string) => Book | null;
  getMinOrder: () => number;
  insert: (book: Book) => void;
  insertChapters: (chapters: BookChapter[]) => void;
};

export type BookSourceRepository = {
  getBookSource: (sourceUrl: string) => BookSource | null;
};

export type WebBookLike = {
  getBookInfoAwait: (source: BookSource, book: Book) => Book;
  getChapterListAwait: (source: BookSource, book: Book) => ExecResult<BookChapter[]>;
};

export type ChangeBookSourceUseCaseLike = {
  changeTo: (
    oldBook: Book,
    newBook: Book,
    chapters: BookChapter[],
    options: ChangeSourceMigrationOptions,
  ) => void;
};

export type AppLogLike = {
  put: (message: string, error: Error | null, toast: boolean) => void;
};

export type StoreDeps = {
  bookRepository: BookRepository;
  bookSourceRepository: BookSourceRepository;
  changeBookSourceUseCase: ChangeBookSourceUseCaseLike;
  webBook: WebBookLike;
  appLog: AppLogLike;
};

/** Kotlin: class BookTocUnavailableException(bookName, cause) : IllegalStateException("获取目录失败：$bookName") */
export class BookTocUnavailableException extends Error {
  readonly bookName: string;
  readonly causeError: Error | null;

  constructor(bookName: string, cause: Error | null = null) {
    super("获取目录失败：" + bookName);
    this.bookName = bookName;
    this.causeError = cause;
  }
}

/**
 * ResolveBookshelfConflictUseCase 的 TS 转写。
 * 与 Kotlin 一致的四点：共存时目录拉取失败只降级、迁移时目录为空必须抛；共存只从旧书往新书搬
 * 勾选字段（不碰旧书、不搬阅读记录）；迁移有旧书时委托 changeTo、自己不再插书；order=0 才补位。
 */
export class ResolveBookshelfConflictUseCaseStore {
  private readonly deps: StoreDeps;

  constructor(deps: StoreDeps) {
    this.deps = deps;
  }

  coexist(
    existingBookUrl: string,
    newBook: Book,
    options: ChangeSourceMigrationOptions,
    chapters: BookChapter[] | null = null,
  ): Book {
    const existing = this.deps.bookRepository.getBook(existingBookUrl);
    let resolvedChapters: BookChapter[];
    if (chapters !== null) {
      resolvedChapters = chapters;
    } else {
      try {
        resolvedChapters = this.loadChapters(newBook);
      } catch (error) {
        this.deps.appLog.put("共存时获取目录失败，暂不写入目录", errorOf(error), true);
        resolvedChapters = [];
      }
    }
    this.prepareNewBook(newBook);
    if (existing === null) {
      this.insertBook(newBook, resolvedChapters);
      return newBook;
    }
    copyMigratableFieldsTo(existing, newBook, options);
    this.insertBook(newBook, resolvedChapters);
    return newBook;
  }

  migrate(
    existingBookUrl: string,
    newBook: Book,
    options: ChangeSourceMigrationOptions,
    chapters: BookChapter[] | null = null,
  ): Book {
    const existing = this.deps.bookRepository.getBook(existingBookUrl);
    const resolvedChapters = chapters !== null ? chapters : this.loadChapters(newBook);
    if (resolvedChapters.length === 0) {
      throw new BookTocUnavailableException(newBook.name);
    }
    this.prepareNewBook(newBook);
    if (existing === null) {
      this.insertBook(newBook, resolvedChapters);
      return newBook;
    }
    this.deps.changeBookSourceUseCase.changeTo(existing, newBook, resolvedChapters, options);
    return newBook;
  }

  private prepareNewBook(newBook: Book): void {
    removeType(newBook, BookType.notShelf);
  }

  private loadChapters(newBook: Book): BookChapter[] {
    const source = this.deps.bookSourceRepository.getBookSource(newBook.origin);
    if (source === null) {
      return [];
    }
    if (newBook.tocUrl.trim() === "") {
      try {
        this.deps.webBook.getBookInfoAwait(source, newBook);
      } catch (error) {
        const err = errorOf(error);
        this.deps.appLog.put("获取书籍详情出错\n" + err.message, err, true);
      }
    }
    const result = this.deps.webBook.getChapterListAwait(source, newBook);
    if (!result.ok) {
      this.deps.appLog.put("获取目录出错\n" + result.error.message, result.error, true);
      throw new BookTocUnavailableException(newBook.name, result.error);
    }
    return result.value;
  }

  private insertBook(newBook: Book, chapters: BookChapter[]): void {
    if (newBook.order === 0) {
      newBook.order = this.deps.bookRepository.getMinOrder() - 1;
    }
    this.deps.bookRepository.insert(newBook);
    if (chapters.length > 0) {
      this.deps.bookRepository.insertChapters(chapters);
    }
  }
}

function errorOf(error: Error | string): Error {
  if (typeof error === "string") {
    return new Error(error);
  }
  return error;
}
