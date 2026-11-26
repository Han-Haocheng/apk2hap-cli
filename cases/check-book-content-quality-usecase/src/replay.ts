import {
  CheckBookContentQualityUseCase,
  GetChapterContentUseCase,
  toBook,
  type Book,
  type BookChapter,
  type BookSource,
  type BookSourceDao,
  type ContentQualityConfig,
  type ContentQualityProgress,
  type ContentQualityResult,
  type SearchBook,
  type WebBookPort,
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

class FakeWebBook implements WebBookPort {
  infoCalls: string[] = [];
  tocProvider: (book: Book) => BookChapter[] = () => [];
  tocFailure: Error | null = null;
  contentProvider: (book: Book, chapter: BookChapter) => string = () => "";
  contentFailure: Error | null = null;

  getBookInfo(book: Book): Book {
    this.infoCalls.push(book.bookUrl);
    return book;
  }

  getChapterList(book: Book): BookChapter[] {
    if (this.tocFailure !== null) throw this.tocFailure;
    return this.tocProvider(book);
  }

  getContent(book: Book, chapter: BookChapter, nextChapterUrl: string | null): string {
    if (this.contentFailure !== null) throw this.contentFailure;
    return this.contentProvider(book, chapter);
  }

  reset(): void {
    this.infoCalls = [];
    this.tocProvider = () => [];
    this.tocFailure = null;
    this.contentProvider = () => "";
    this.contentFailure = null;
  }
}

class SourceDao implements BookSourceDao {
  readonly origins: string[] = [];
  private readonly source: BookSource | null;

  constructor(source: BookSource | null) {
    this.source = source;
  }

  getBookSource(origin: string): BookSource | null {
    this.origins.push(origin);
    return this.source;
  }
}

const webBook = new FakeWebBook();

function toc(size: number): BookChapter[] {
  const list: BookChapter[] = [];
  for (let index = 1; index <= size; index += 1) {
    list.push({ url: "u" + String(index), title: "Chapter " + String(index), index: index });
  }
  return list;
}

function book(url: string, origin: string, originName: string, name: string, tocUrl: string): SearchBook {
  return { bookUrl: url, origin: origin, originName: originName, name: name, author: "Author", tocUrl: tocUrl };
}

function useCase(source: BookSource | null): { useCase: CheckBookContentQualityUseCase; dao: SourceDao } {
  const dao = new SourceDao(source);
  return {
    useCase: new CheckBookContentQualityUseCase(new GetChapterContentUseCase(dao, webBook)),
    dao: dao,
  };
}

function resultLine(result: ContentQualityResult): string {
  return "result=" + result.bookKey + "|src=" + result.sourceName +
    "|s=" + String(result.sampledChapterCount) + "|m=" + String(result.matchedChapterCount) +
    "|h=" + String(result.keywordHits) + "|x=" + String(result.excluded) +
    "|err=" + (result.errorMessage === null ? "none" : result.errorMessage);
}

// Kotlin 的 List.toString() 是 "[a, b]"；TS 侧显式对齐该格式。
function listText(values: number[]): string {
  return "[" + values.join(", ") + "]";
}

function progressLine(progress: ContentQualityProgress): string {
  return "stage=" + progress.stage + "/" + String(progress.processedBooks) + "/" +
    String(progress.totalBooks) + "/" + progress.currentBookName;
}

const defaultSource: BookSource = { bookSourceUrl: "s1", bookSourceName: "Source 1" };
const config: ContentQualityConfig = { chapterSpec: "1-2", keywords: ["sword"], skipHeadChars: 0 };

// s1
{
  webBook.reset();
  webBook.tocProvider = () => toc(3);
  webBook.contentProvider = (b: Book, chapter: BookChapter) =>
    chapter.index === 1 ? "<p>a Sword appeared</p>" : "nothing here";
  const pair = useCase(defaultSource);
  const progress: string[] = [];
  const results: ContentQualityResult[] = pair.useCase.execute(
    [book("b1", "s1", "Source 1", "Book One", "toc")], config,
    (p: ContentQualityProgress) => progress.push(progressLine(p)),
  );
  push("s1_basic_hits", [resultLine(results[0]), "progress=" + progress.join(","),
    "tocInfo=" + String(webBook.infoCalls.length)]);
}

// s2
{
  webBook.reset();
  webBook.tocProvider = () => toc(2);
  const pair = useCase(defaultSource);
  const results = pair.useCase.execute(
    [book("b1", "s1", "Source 1", "Book One", "toc")],
    { chapterSpec: "1-5", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s2_toc_too_small", [resultLine(results[0])]);
}

// s3
{
  webBook.reset();
  webBook.tocProvider = () => toc(3);
  const pair = useCase(defaultSource);
  const results = pair.useCase.execute(
    [book("b1", "s1", "Source 1", "Book One", "toc")],
    { chapterSpec: "abc", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s3_empty_indices", [resultLine(results[0])]);
}

// s4
{
  webBook.reset();
  webBook.tocProvider = () => toc(2);
  webBook.contentFailure = new Error("network down");
  const pair = useCase(defaultSource);
  const results = pair.useCase.execute(
    [book("b1", "s1", "Source 1", "Book One", "toc")],
    { chapterSpec: "1-2", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s4_content_failure", [resultLine(results[0])]);
}

// s5
{
  webBook.reset();
  webBook.tocFailure = new Error("toc boom");
  const pair = useCase(defaultSource);
  const results = pair.useCase.execute(
    [book("b1", "s1", "Source 1", "Book One", "toc")],
    { chapterSpec: "1-2", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s5_toc_failure", [resultLine(results[0])]);
}

// s6
{
  webBook.reset();
  webBook.tocProvider = () => toc(3);
  const pair = useCase(null);
  const results = pair.useCase.execute(
    [book("b1", "s1", "Source 1", "Book One", "toc")],
    { chapterSpec: "1-2", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s6_missing_source", [resultLine(results[0]), "origins=" + pair.dao.origins.join(",")]);
}

// s7
push("s7_clean_content", [
  "plain=" + CheckBookContentQualityUseCase.cleanContent("<p>Hello   <b>World</b></p>", 0),
  "skip3=" + CheckBookContentQualityUseCase.cleanContent("<p>Hello   <b>World</b></p>", 3),
  "negative=" + CheckBookContentQualityUseCase.cleanContent("  abc  ", -5),
  "empty=" + CheckBookContentQualityUseCase.cleanContent("", 0),
]);

// s8
push("s8_parse_indices", [
  "range=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("1-3,5", 10)),
  "wave=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("1~2", 5)),
  "cn=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("3至4", 5)),
  "reverse=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("4-2", 5)),
  "oob=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("9-12", 3)),
  "dedupe=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("1-2,2-3", 5)),
  "none=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("abc", 5)),
  "zero=" + listText(CheckBookContentQualityUseCase.parseChapterIndices("1-2", 0)),
]);

// s9
push("s9_count", [
  "mixed=" + String(CheckBookContentQualityUseCase.countOccurrences("Sword sword SWORD", "sword")),
  "blank=" + String(CheckBookContentQualityUseCase.countOccurrences("sword", "   ")),
  "empty=" + String(CheckBookContentQualityUseCase.countOccurrences("", "sword")),
  "overlap=" + String(CheckBookContentQualityUseCase.countOccurrences("aaaa", "aa")),
]);

// s10
{
  webBook.reset();
  webBook.tocProvider = () => toc(3);
  const pair = useCase(defaultSource);
  const blank = pair.useCase.execute(
    [book("b1", "s1", "", "Book One", "toc")],
    { chapterSpec: "1-1", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s10_source_name", ["blank=" + resultLine(blank[0])]);
  const named = pair.useCase.execute(
    [book("b1", "s1", "Named", "Book One", "toc")],
    { chapterSpec: "1-1", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s10_source_name", ["named=" + resultLine(named[0])]);
}

// s11
{
  webBook.reset();
  webBook.tocProvider = () => toc(2);
  webBook.contentProvider = () => "sword";
  const pair = useCase(defaultSource);
  const stages: string[] = [];
  pair.useCase.execute(
    [book("b1", "s1", "Source 1", "Book One", "toc")],
    { chapterSpec: "1-1", keywords: ["sword"], skipHeadChars: 0 },
    (p: ContentQualityProgress) => stages.push(p.stage));
  push("s11_progress_stages", ["stages=" + stages.join(",")]);
}

// s12
{
  webBook.reset();
  webBook.tocProvider = () => toc(3);
  webBook.contentProvider = (b: Book) => (b.bookUrl === "b2" ? "sword" : "none");
  const pair = useCase(defaultSource);
  const progress: string[] = [];
  const results = pair.useCase.execute(
    [book("b1", "s1", "Source 1", "First", "toc"), book("b2", "s1", "Source 1", "Second", "toc")],
    { chapterSpec: "1-1", keywords: ["sword"], skipHeadChars: 0 },
    (p: ContentQualityProgress) => progress.push(String(p.processedBooks) + "/" + String(p.totalBooks)),
  );
  push("s12_multi_books", ["count=" + String(results.length), resultLine(results[0]),
    resultLine(results[1]), "progress=" + progress.join(",")]);
}

// s13
{
  webBook.reset();
  webBook.tocProvider = () => toc(2);
  const pair = useCase(defaultSource);
  pair.useCase.execute([book("b1", "s1", "Source 1", "Book One", "")],
    { chapterSpec: "1-1", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s13_toc_url_empty", ["emptyTocUrl=" + webBook.infoCalls.join(",")]);
  webBook.infoCalls = [];
  pair.useCase.execute([book("b1", "s1", "Source 1", "Book One", "toc")],
    { chapterSpec: "1-1", keywords: ["sword"], skipHeadChars: 0 }, () => {});
  push("s13_toc_url_empty", ["withTocUrl=" + String(webBook.infoCalls.length)]);
}

process.stdout.write(JSON.stringify(scenarios));
