// CheckBookContentQualityUseCase 的 TS 转写主体（L2c 产物）。
// 语义边界：WebBook/DAO 由调用方注入（TS 侧是同步端口），ensureActive() 是空实现，
// 进度回调在 TS 侧是普通函数（Kotlin 侧是 suspend lambda）。

export type SearchBook = {
  bookUrl: string;
  origin: string;
  originName: string;
  name: string;
  author: string;
  tocUrl: string;
};

export type Book = {
  bookUrl: string;
  origin: string;
  originName: string;
  name: string;
  author: string;
  tocUrl: string;
};

export type BookChapter = {
  url: string;
  title: string;
  index: number;
};

export type BookSource = {
  bookSourceUrl: string;
  bookSourceName: string;
};

export function toBook(book: SearchBook): Book {
  return {
    bookUrl: book.bookUrl, origin: book.origin, originName: book.originName,
    name: book.name, author: book.author, tocUrl: book.tocUrl,
  };
}

export type ContentQualityConfig = {
  chapterSpec: string;
  keywords: string[];
  skipHeadChars: number;
};

export type ContentQualityStage = string;

export type ContentQualityProgress = {
  stage: ContentQualityStage;
  processedBooks: number;
  totalBooks: number;
  currentBookName: string;
};

export type ContentQualityResult = {
  bookKey: string;
  sourceName: string;
  sampledChapterCount: number;
  matchedChapterCount: number;
  keywordHits: number;
  excluded: boolean;
  errorMessage: string | null;
};

export type BookSourceDao = {
  getBookSource(origin: string): BookSource | null;
};

export type WebBookPort = {
  getBookInfo(book: Book): Book;
  getChapterList(book: Book): BookChapter[];
  getContent(book: Book, chapter: BookChapter, nextChapterUrl: string | null): string;
};

export type TocBundle = {
  toc: BookChapter[];
  source: BookSource;
};

export class NoStackTraceException extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoStackTraceException";
  }
}

export class GetChapterContentUseCase {
  private readonly bookSourceDao: BookSourceDao;
  private readonly webBook: WebBookPort;

  constructor(bookSourceDao: BookSourceDao, webBook: WebBookPort) {
    this.bookSourceDao = bookSourceDao;
    this.webBook = webBook;
  }

  getToc(book: Book): TocBundle {
    const source: BookSource | null = this.bookSourceDao.getBookSource(book.origin);
    if (source === null) throw new NoStackTraceException("书源不存在");
    if (book.tocUrl.length === 0) this.webBook.getBookInfo(book);
    const toc: BookChapter[] = this.webBook.getChapterList(book);
    return { toc: toc, source: source };
  }

  getContent(book: Book, chapter: BookChapter, nextChapterUrl: string | null): string {
    const source: BookSource | null = this.bookSourceDao.getBookSource(book.origin);
    if (source === null) throw new NoStackTraceException("书源不存在");
    return this.webBook.getContent(book, chapter, nextChapterUrl);
  }
}

export class CheckBookContentQualityUseCase {
  private readonly chapterContentUseCase: GetChapterContentUseCase;

  constructor(chapterContentUseCase: GetChapterContentUseCase) {
    this.chapterContentUseCase = chapterContentUseCase;
  }

  execute(
    books: SearchBook[],
    config: ContentQualityConfig,
    onProgress: (progress: ContentQualityProgress) => void,
  ): ContentQualityResult[] {
    const results: ContentQualityResult[] = [];
    for (let index = 0; index < books.length; index += 1) {
      const book: SearchBook = books[index];
      onProgress({
        stage: "ChapterCount", processedBooks: index, totalBooks: books.length,
        currentBookName: book.name,
      });
      results.push(this.checkBook(book, config, index, books.length, onProgress));
    }
    onProgress({
      stage: "Completed", processedBooks: books.length, totalBooks: books.length,
      currentBookName: "",
    });
    return results;
  }

  private checkBook(
    book: SearchBook,
    config: ContentQualityConfig,
    processedBooks: number,
    totalBooks: number,
    onProgress: (progress: ContentQualityProgress) => void,
  ): ContentQualityResult {
    const bookKey: string = book.origin + ":" + book.bookUrl;
    const sourceName: string = book.originName.trim().length > 0 ? book.originName : book.origin;
    try {
      const bundle: TocBundle = this.chapterContentUseCase.getToc(toBook(book));
      const toc: BookChapter[] = bundle.toc;
      let requestedMaximum: number | null = null;
      const digitPattern: RegExp = /\d+/g;
      let digitMatch: RegExpExecArray | null = digitPattern.exec(config.chapterSpec);
      while (digitMatch !== null) {
        const parsed: number = Number.parseInt(digitMatch[0], 10);
        if (!Number.isNaN(parsed)) {
          requestedMaximum = requestedMaximum === null ? parsed : Math.max(requestedMaximum, parsed);
        }
        digitMatch = digitPattern.exec(config.chapterSpec);
      }
      if (requestedMaximum !== null && requestedMaximum > toc.length) {
        return {
          bookKey: bookKey, sourceName: sourceName, sampledChapterCount: 0,
          matchedChapterCount: 0, keywordHits: 0, excluded: true, errorMessage: "章节数不足",
        };
      }
      const chapterIndices: number[] = CheckBookContentQualityUseCase.parseChapterIndices(
        config.chapterSpec, toc.length,
      );
      if (chapterIndices.length === 0) {
        return {
          bookKey: bookKey, sourceName: sourceName, sampledChapterCount: 0,
          matchedChapterCount: 0, keywordHits: 0, excluded: true, errorMessage: "没有可检测的章节",
        };
      }
      let sampledChapterCount: number = 0;
      let matchedChapterCount: number = 0;
      let keywordHits: number = 0;
      for (const chapterIndex of chapterIndices) {
        onProgress({
          stage: "ContentCleaning", processedBooks: processedBooks, totalBooks: totalBooks,
          currentBookName: book.name,
        });
        const chapter: BookChapter = toc[chapterIndex - 1];
        const nextChapterUrl: string | null = chapterIndex < toc.length ? toc[chapterIndex].url : null;
        let content: string | null = null;
        try {
          content = this.chapterContentUseCase.getContent(toBook(book), chapter, nextChapterUrl);
        } catch (error) {
          content = null;
        }
        if (content === null) continue;
        sampledChapterCount += 1;
        const cleaned: string = CheckBookContentQualityUseCase.cleanContent(content, config.skipHeadChars);
        onProgress({
          stage: "KeywordMatching", processedBooks: processedBooks, totalBooks: totalBooks,
          currentBookName: book.name,
        });
        let chapterHits: number = 0;
        for (const keyword of config.keywords) {
          chapterHits += CheckBookContentQualityUseCase.countOccurrences(cleaned, keyword);
        }
        keywordHits += chapterHits;
        if (chapterHits > 0) matchedChapterCount += 1;
      }
      const excluded: boolean = sampledChapterCount > 0 && keywordHits === 0;
      onProgress({
        stage: "Excluding", processedBooks: processedBooks, totalBooks: totalBooks,
        currentBookName: book.name,
      });
      return {
        bookKey: bookKey, sourceName: sourceName, sampledChapterCount: sampledChapterCount,
        matchedChapterCount: matchedChapterCount, keywordHits: keywordHits, excluded: excluded,
        errorMessage: null,
      };
    } catch (error) {
      const failure = error as Error;
      const message: string = failure.message === undefined || failure.message === null ? "" : failure.message;
      return {
        bookKey: bookKey, sourceName: sourceName, sampledChapterCount: 0, matchedChapterCount: 0,
        keywordHits: 0, excluded: false,
        errorMessage: message.trim().length > 0 ? message : failure.name,
      };
    }
  }

  static parseChapterIndices(spec: string, totalChapterCount: number): number[] {
    if (totalChapterCount <= 0) return [];
    const pattern: RegExp = /\d+(?:\s*[-~至到]\s*\d+)?/g;
    const collected: number[] = [];
    let match: RegExpExecArray | null = pattern.exec(spec);
    while (match !== null) {
      const parts: string[] = match[0].split(/\s*[-~至到]\s*/);
      const start: number = Number.parseInt(parts[0], 10);
      if (!Number.isNaN(start)) {
        const endRaw: string | undefined = parts.length > 1 ? parts[1] : undefined;
        const endParsed: number = endRaw === undefined ? Number.NaN : Number.parseInt(endRaw, 10);
        const end: number = Number.isNaN(endParsed) ? start : endParsed;
        const low: number = Math.min(start, end);
        const high: number = Math.max(start, end);
        for (let value = low; value <= high; value += 1) collected.push(value);
      }
      match = pattern.exec(spec);
    }
    const filtered: number[] = collected.filter((value: number) =>
      value >= 1 && value <= totalChapterCount);
    const seen: Set<number> = new Set<number>();
    const distinct: number[] = [];
    for (const value of filtered) {
      if (!seen.has(value)) {
        seen.add(value);
        distinct.push(value);
      }
    }
    return distinct;
  }

  static cleanContent(content: string, skipHeadChars: number): string {
    return content.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(Math.max(0, skipHeadChars));
  }

  static countOccurrences(content: string, keyword: string): number {
    if (keyword.trim().length === 0) return 0;
    const haystack: string = content.toLowerCase();
    const needle: string = keyword.toLowerCase();
    const step: number = Math.max(1, keyword.length);
    let count: number = 0;
    let start: number = 0;
    while (start < content.length) {
      const index: number = haystack.indexOf(needle, start);
      if (index < 0) break;
      count += 1;
      start = index + step;
    }
    return count;
  }
}
