export type Fs = {
  sep: string;
  filesDir: () => string;
  externalFiles: () => string;
  getPath: (root: string, ...names: string[]) => string;
  createFolderIfNotExist: (path: string) => string;
  createFileIfNotExist: (path: string) => string;
  deletePath: (path: string, deleteRootDir: boolean) => boolean;
  exists: (path: string) => boolean;
  isFile: (path: string) => boolean;
  list: (path: string) => string[];
  readText: (path: string) => string;
  writeText: (path: string, text: string) => void;
};

export type Dao = {
  bookDaoHas: (bookUrl: string) => boolean;
  rssSourceDaoHas: (key: string) => boolean;
};

export type Hasher = {
  /** Kotlin MD5Utils.md5Encode(str: String?)：null 走 orEmpty()，即 md5("")。 */
  md5Encode: (text: string | null) => string;
};

export type StoreDeps = {
  fs: Fs;
  dao: Dao;
  hasher: Hasher;
};

/**
 * RuleBigDataHelp 的 TS 转写（书源/RSS 规则变量的文件型 KV 存储）。
 * 与 Kotlin 一致的五点：目录布局 ruleData/{book,rss}；键名走 MD5；bookUrl.txt / origin.txt
 * 只在缺失时写（不覆盖）；value=null 删值文件、value="" 落空文件；clearInvalid 删目录内容但
 * 保留目录本身（FileUtils.delete(File) 的 deleteRootDir 默认 false）。
 */
export class RuleBigDataHelpStore {
  private readonly ruleDataDir: string;
  private readonly bookData: string;
  private readonly rssData: string;
  private readonly deps: StoreDeps;

  constructor(deps: StoreDeps) {
    this.deps = deps;
    this.ruleDataDir = deps.fs.createFolderIfNotExist(deps.fs.getPath(deps.fs.externalFiles(), "ruleData"));
    this.bookData = deps.fs.createFolderIfNotExist(deps.fs.getPath(this.ruleDataDir, "book"));
    this.rssData = deps.fs.createFolderIfNotExist(deps.fs.getPath(this.ruleDataDir, "rss"));
  }

  private md5(text: string | null): string {
    return this.deps.hasher.md5Encode(text);
  }

  clearInvalid(): void {
    for (const child of this.deps.fs.list(this.bookData)) {
      if (this.deps.fs.isFile(child)) {
        this.deps.fs.deletePath(child, false);
      } else {
        const bookUrlFile = this.deps.fs.getPath(child, "bookUrl.txt");
        if (!this.deps.fs.exists(bookUrlFile)) {
          this.deps.fs.deletePath(child, false);
        } else {
          const bookUrl = this.deps.fs.readText(bookUrlFile);
          if (!this.deps.dao.bookDaoHas(bookUrl)) {
            this.deps.fs.deletePath(child, false);
          }
        }
      }
    }
    for (const child of this.deps.fs.list(this.rssData)) {
      if (this.deps.fs.isFile(child)) {
        this.deps.fs.deletePath(child, false);
      } else {
        const originFile = this.deps.fs.getPath(child, "origin.txt");
        if (!this.deps.fs.exists(originFile)) {
          this.deps.fs.deletePath(child, false);
        } else {
          const origin = this.deps.fs.readText(originFile);
          if (!this.deps.dao.rssSourceDaoHas(origin)) {
            this.deps.fs.deletePath(child, false);
          }
        }
      }
    }
  }

  putBookVariable(bookUrl: string, key: string, value: string | null): void {
    const md5BookUrl = this.md5(bookUrl);
    const md5Key = this.md5(key);
    const valuePath = this.deps.fs.getPath(this.bookData, md5BookUrl, md5Key + ".txt");
    if (value === null) {
      this.deps.fs.deletePath(valuePath, true);
    } else {
      const valueFile = this.deps.fs.createFileIfNotExist(valuePath);
      this.deps.fs.writeText(valueFile, value);
      const bookUrlFile = this.deps.fs.getPath(this.bookData, md5BookUrl, "bookUrl.txt");
      if (!this.deps.fs.exists(bookUrlFile)) {
        this.deps.fs.writeText(bookUrlFile, bookUrl);
      }
    }
  }

  getBookVariable(bookUrl: string, key: string | null): string | null {
    const md5BookUrl = this.md5(bookUrl);
    const md5Key = this.md5(key);
    const path = this.deps.fs.getPath(this.bookData, md5BookUrl, md5Key + ".txt");
    if (this.deps.fs.exists(path)) {
      return this.deps.fs.readText(path);
    }
    return null;
  }

  hasBookVariable(bookUrl: string, key: string): boolean {
    const md5BookUrl = this.md5(bookUrl);
    const md5Key = this.md5(key);
    return this.deps.fs.exists(this.deps.fs.getPath(this.bookData, md5BookUrl, md5Key + ".txt"));
  }

  putChapterVariable(bookUrl: string, chapterUrl: string, key: string, value: string | null): void {
    const md5BookUrl = this.md5(bookUrl);
    const md5ChapterUrl = this.md5(chapterUrl);
    const md5Key = this.md5(key);
    const valuePath = this.deps.fs.getPath(this.bookData, md5BookUrl, md5ChapterUrl, md5Key + ".txt");
    if (value === null) {
      this.deps.fs.deletePath(valuePath, true);
    } else {
      const valueFile = this.deps.fs.createFileIfNotExist(valuePath);
      this.deps.fs.writeText(valueFile, value);
      const bookUrlFile = this.deps.fs.getPath(this.bookData, md5BookUrl, "bookUrl.txt");
      if (!this.deps.fs.exists(bookUrlFile)) {
        this.deps.fs.writeText(bookUrlFile, bookUrl);
      }
    }
  }

  getChapterVariable(bookUrl: string, chapterUrl: string, key: string): string | null {
    const md5BookUrl = this.md5(bookUrl);
    const md5ChapterUrl = this.md5(chapterUrl);
    const md5Key = this.md5(key);
    const path = this.deps.fs.getPath(this.bookData, md5BookUrl, md5ChapterUrl, md5Key + ".txt");
    if (this.deps.fs.exists(path)) {
      return this.deps.fs.readText(path);
    }
    return null;
  }

  putRssVariable(origin: string, link: string, key: string, value: string | null): void {
    const md5Origin = this.md5(origin);
    const md5Link = this.md5(link);
    const md5Key = this.md5(key);
    const filePath = this.deps.fs.getPath(this.rssData, md5Origin, md5Link, md5Key + ".txt");
    if (value === null) {
      this.deps.fs.deletePath(filePath, true);
    } else {
      const valueFile = this.deps.fs.createFileIfNotExist(filePath);
      this.deps.fs.writeText(valueFile, value);
      const originFile = this.deps.fs.getPath(this.rssData, md5Origin, "origin.txt");
      if (!this.deps.fs.exists(originFile)) {
        this.deps.fs.writeText(originFile, origin);
      }
      const linkOriginFile = this.deps.fs.getPath(this.rssData, md5Origin, md5Link, "origin.txt");
      if (!this.deps.fs.exists(linkOriginFile)) {
        this.deps.fs.writeText(linkOriginFile, link);
      }
    }
  }

  getRssVariable(origin: string, link: string, key: string): string | null {
    const md5Origin = this.md5(origin);
    const md5Link = this.md5(link);
    const md5Key = this.md5(key);
    const path = this.deps.fs.getPath(this.rssData, md5Origin, md5Link, md5Key + ".txt");
    if (this.deps.fs.exists(path)) {
      return this.deps.fs.readText(path);
    }
    return null;
  }
}
