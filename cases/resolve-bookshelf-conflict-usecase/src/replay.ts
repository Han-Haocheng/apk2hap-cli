import {
  BookTocUnavailableException,
  BookType,
  ResolveBookshelfConflictUseCaseStore,
  defaultMigrationOptions,
  emptyBook,
  type AppLogLike,
  type Book,
  type BookChapter,
  type BookRepository,
  type BookSource,
  type BookSourceRepository,
  type ChangeBookSourceUseCaseLike,
  type ChangeSourceMigrationOptions,
  type ExecResult,
  type WebBookLike,
} from "./store.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];

/** 与 Kotlin 的 rec() 等价：同名场景追加 page，不新建条目。 */
function push(name: string, rows: string[]): void {
  let entry = scenarios.find((s) => s.scenario === name);
  if (entry === undefined) {
    entry = { scenario: name, pages: [] };
    scenarios.push(entry);
  }
  for (const text of rows) {
    entry.pages.push({ text });
  }
}

class FakeRepo implements BookRepository {
  readonly books = new Map<string, Book>();
  minOrder = 0;
  readonly inserted: Book[] = [];
  readonly insertedChapters: BookChapter[] = [];

  getBook(bookUrl: string): Book | null {
    return this.books.get(bookUrl) ?? null;
  }

  getMinOrder(): number {
    return this.minOrder;
  }

  insert(book: Book): void {
    this.inserted.push(book);
  }

  insertChapters(chapters: BookChapter[]): void {
    this.insertedChapters.push(...chapters);
  }
}

class FakeSources implements BookSourceRepository {
  readonly sources = new Map<string, BookSource>();

  getBookSource(sourceUrl: string): BookSource | null {
    return this.sources.get(sourceUrl) ?? null;
  }
}

class FakeChange implements ChangeBookSourceUseCaseLike {
  changeToCalls = 0;
  lastOldBook: Book | null = null;
  lastChapters: BookChapter[] = [];

  changeTo(oldBook: Book, _newBook: Book, chapters: BookChapter[], _options: ChangeSourceMigrationOptions): void {
    this.changeToCalls += 1;
    this.lastOldBook = oldBook;
    this.lastChapters = chapters;
  }
}

class FakeWebBook implements WebBookLike {
  bookInfoCalls = 0;
  chapterListCalls = 0;
  bookInfo: (source: BookSource, book: Book) => Book = (_source, book) => book;
  chapterList: (source: BookSource, book: Book) => ExecResult<BookChapter[]> = () => ({ ok: true, value: [] });

  getBookInfoAwait(source: BookSource, book: Book): Book {
    this.bookInfoCalls += 1;
    return this.bookInfo(source, book);
  }

  getChapterListAwait(source: BookSource, book: Book): ExecResult<BookChapter[]> {
    this.chapterListCalls += 1;
    return this.chapterList(source, book);
  }
}

class FakeLog implements AppLogLike {
  readonly entries: string[] = [];

  put(message: string, _error: Error | null, toast: boolean): void {
    this.entries.push(message + "|toast=" + String(toast));
  }
}

class Rig {
  readonly repo = new FakeRepo();
  readonly sources = new FakeSources();
  readonly change = new FakeChange();
  readonly web = new FakeWebBook();
  readonly log = new FakeLog();
  readonly store = new ResolveBookshelfConflictUseCaseStore({
    bookRepository: this.repo,
    bookSourceRepository: this.sources,
    changeBookSourceUseCase: this.change,
    webBook: this.web,
    appLog: this.log,
  });
}

function book(url: string, name: string, tocUrl = "https://toc"): Book {
  const b = emptyBook();
  b.bookUrl = url;
  b.name = name;
  b.origin = "src://a";
  b.tocUrl = tocUrl;
  return b;
}

function ch(index: number): BookChapter {
  return { bookUrl: "", url: "u" + String(index), index, title: "第" + String(index) + "章" };
}

function fields(b: Book): string {
  return "group=" + String(b.group) + "|tag=" + b.customTag + "|author=" + b.author +
    "|dur=" + String(b.durChapterIndex) + "|cfg=" + String(b.readConfig) + "|wc=" + String(b.wordCount);
}

// s1 无旧书：插入新书 + 清掉 notShelf 位
const rig1 = new Rig();
const nb1 = book("book://new1", "新书");
nb1.type = BookType.text | BookType.notShelf;
const r1 = rig1.store.coexist("book://none", nb1, defaultMigrationOptions(), [ch(1), ch(2)]);
push("s1_coexist_insert_new", [
  "same=" + String(r1 === nb1) + "|type=" + String(nb1.type) + "|inserted=" +
    String(rig1.repo.inserted.length) + "|chapters=" + String(rig1.repo.insertedChapters.length),
]);

// s2 有旧书：全量复制，旧书不被改
const rig2 = new Rig();
const old2 = book("book://old", "旧书");
old2.group = 42;
old2.customTag = "玄幻";
old2.customIntro = "简介";
old2.remark = "备注";
old2.author = "作者A";
old2.readConfig = "cfg";
old2.wordCount = "10万字";
old2.customCoverUrl = "cover://old";
old2.durChapterIndex = 3;
old2.durChapterTitle = "第三章";
old2.durChapterPos = 7;
old2.durChapterTime = 999;
rig2.repo.books.set("book://old", old2);
const nb2 = book("book://new2", "新书2");
rig2.store.coexist("book://old", nb2, defaultMigrationOptions(), [ch(1)]);
push("s2_coexist_copy_fields", [fields(nb2) + "|cover=" + nb2.customCoverUrl]);
push("s2_coexist_copy_fields", [
  "oldIntact=" + String(old2.group === 42) + "|inserted=" + String(rig2.repo.inserted.length),
]);

// s3 选项全关：只有 wordCount 回填仍生效
const rig3 = new Rig();
rig3.repo.books.set("book://old3", old2);
const optsOff: ChangeSourceMigrationOptions = {
  migrateChapters: true,
  migrateReadingProgress: false,
  migrateGroup: false,
  migrateCover: false,
  migrateCategory: false,
  migrateRemark: false,
  migrateAuthor: false,
  migrateReadConfig: false,
  deleteDownloadedChapters: false,
};
const nb3 = book("book://new3", "新书3");
rig3.store.coexist("book://old3", nb3, optsOff, [ch(1)]);
push("s3_options_off", [fields(nb3) + "|cover=" + nb3.customCoverUrl]);

// s4 chapters=null：tocUrl 为空 → 先拉详情再拉目录
const rig4 = new Rig();
rig4.sources.sources.set("src://a", { bookSourceUrl: "src://a", bookSourceName: "源A" });
rig4.web.bookInfo = (_source, b) => {
  b.tocUrl = "https://toc-loaded";
  return b;
};
rig4.web.chapterList = () => ({ ok: true, value: [ch(1), ch(2)] });
const nb4 = book("book://new4", "新书4", "");
rig4.store.coexist("book://none", nb4, defaultMigrationOptions(), null);
push("s4_null_chapters_load", [
  "bookInfo=" + String(rig4.web.bookInfoCalls) + "|chapters=" + String(rig4.repo.insertedChapters.length) +
    "|toc=" + nb4.tocUrl,
]);

// s5 目录拉取失败：共存降级继续
const rig5 = new Rig();
rig5.sources.sources.set("src://a", { bookSourceUrl: "src://a", bookSourceName: "源A" });
rig5.web.chapterList = () => ({ ok: false, error: new Error("net down") });
const nb5 = book("book://new5", "新书5");
const r5 = rig5.store.coexist("book://none", nb5, defaultMigrationOptions(), null);
push("s5_load_failure_degrades", [
  "returned=" + String(r5 === nb5) + "|chapters=" + String(rig5.repo.insertedChapters.length) +
    "|logs=" + rig5.log.entries.join(";"),
]);

// s6 migrate + 显式空目录
const rig6 = new Rig();
let ex6: BookTocUnavailableException | null = null;
try {
  rig6.store.migrate("book://none", book("book://new6", "新书6"), defaultMigrationOptions(), []);
} catch (error) {
  if (error instanceof BookTocUnavailableException) {
    ex6 = error;
  }
}
push("s6_migrate_empty_throws", [
  "msg=" + String(ex6?.message) + "|bookName=" + String(ex6?.bookName) +
    "|cause=" + String(ex6?.causeError !== null && ex6?.causeError !== undefined) +
    "|inserted=" + String(rig6.repo.inserted.length),
]);

// s7 migrate + chapters=null 且拉取失败
const rig7 = new Rig();
rig7.sources.sources.set("src://a", { bookSourceUrl: "src://a", bookSourceName: "源A" });
rig7.web.chapterList = () => ({ ok: false, error: new Error("boom") });
let ex7: BookTocUnavailableException | null = null;
try {
  rig7.store.migrate("book://none", book("book://new7", "新书7"), defaultMigrationOptions(), null);
} catch (error) {
  if (error instanceof BookTocUnavailableException) {
    ex7 = error;
  }
}
push("s7_migrate_load_failure", [
  "msg=" + String(ex7?.message) + "|cause=" + String(ex7?.causeError?.message) +
    "|logs=" + rig7.log.entries.join(";") + "|changeTo=" + String(rig7.change.changeToCalls),
]);

// s8 migrate + 有旧书：委托 changeTo
const rig8 = new Rig();
rig8.repo.books.set("book://old8", book("book://old8", "旧书8"));
const nb8 = book("book://new8", "新书8");
rig8.store.migrate("book://old8", nb8, defaultMigrationOptions(), [ch(1), ch(2)]);
push("s8_migrate_change_to", [
  "calls=" + String(rig8.change.changeToCalls) + "|old=" + String(rig8.change.lastOldBook?.bookUrl) +
    "|chapters=" + String(rig8.change.lastChapters.length) + "|inserted=" + String(rig8.repo.inserted.length),
]);

// s9 migrate + 无旧书
const rig9 = new Rig();
rig9.store.migrate("book://none", book("book://new9", "新书9"), defaultMigrationOptions(), [ch(1)]);
push("s9_migrate_insert", [
  "inserted=" + String(rig9.repo.inserted.length) + "|chapters=" + String(rig9.repo.insertedChapters.length) +
    "|changeTo=" + String(rig9.change.changeToCalls),
]);

// s10 本地书（无书源）
const rig10 = new Rig();
rig10.store.coexist("book://none", book("book://new10", "新书10"), defaultMigrationOptions(), null);
push("s10_no_source", [
  "coexistChapters=" + String(rig10.repo.insertedChapters.length) + "|bookInfo=" + String(rig10.web.bookInfoCalls),
]);
let ex10: BookTocUnavailableException | null = null;
try {
  rig10.store.migrate("book://none", book("book://new10b", "新书10b"), defaultMigrationOptions(), null);
} catch (error) {
  if (error instanceof BookTocUnavailableException) {
    ex10 = error;
  }
}
push("s10_no_source", [
  "migrateThrows=" + String(ex10 !== null) + "|msg=" + String(ex10?.message),
]);

// s11 tocUrl 非空：跳过详情抓取
const rig11 = new Rig();
rig11.sources.sources.set("src://a", { bookSourceUrl: "src://a", bookSourceName: "源A" });
rig11.web.chapterList = () => ({ ok: true, value: [ch(1)] });
const nb11 = book("book://new11", "新书11", "https://toc-ready");
rig11.store.coexist("book://none", nb11, defaultMigrationOptions(), null);
push("s11_toc_skips_bookinfo", [
  "bookInfo=" + String(rig11.web.bookInfoCalls) + "|chapterList=" + String(rig11.web.chapterListCalls) +
    "|chapters=" + String(rig11.repo.insertedChapters.length),
]);

// s12 order=0 才补位
const rig12 = new Rig();
rig12.repo.minOrder = 5;
const nb12 = book("book://new12", "新书12");
nb12.order = 0;
rig12.store.coexist("book://none", nb12, defaultMigrationOptions(), []);
const nb12b = book("book://new12b", "新书12b");
nb12b.order = 7;
rig12.store.coexist("book://none", nb12b, defaultMigrationOptions(), []);
push("s12_order_min", ["zero=" + String(nb12.order) + "|nonzero=" + String(nb12b.order)]);

console.log(JSON.stringify(scenarios));
