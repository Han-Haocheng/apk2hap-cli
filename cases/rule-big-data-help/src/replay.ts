import { createHash } from "node:crypto";
import { RuleBigDataHelpStore, type Dao, type Fs, type Hasher } from "./store.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];

/** 与 Kotlin 的 rec() 等价：同名场景追加 page，不新建条目（首次出现决定顺序）。 */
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

type Node = { kind: "dir" } | { kind: "file"; text: string };

/** 内存文件系统：按 FileUtils 的真实语义建模 getPath/createXxx/delete(deleteRootDir)。 */
class MemFs implements Fs {
  readonly sep = "/";
  private readonly nodes = new Map<string, Node>();
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
    this.mkdirs(root);
  }

  filesDir(): string {
    return this.getPath(this.root, "files");
  }

  externalFiles(): string {
    return this.getPath(this.root, "external");
  }

  getPath(root: string, ...names: string[]): string {
    let path = root;
    for (const name of names) {
      if (name === "") {
        continue;
      }
      path = path + this.sep + name;
    }
    return path;
  }

  private parentOf(path: string): string {
    const index = path.lastIndexOf(this.sep);
    return index <= 0 ? this.sep : path.substring(0, index);
  }

  mkdirs(path: string): void {
    const parts = path.split(this.sep).filter((part) => part !== "");
    let current = "";
    for (const part of parts) {
      current = current + this.sep + part;
      if (!this.nodes.has(current)) {
        this.nodes.set(current, { kind: "dir" });
      }
    }
  }

  createFolderIfNotExist(path: string): string {
    if (!this.nodes.has(path)) {
      this.mkdirs(path);
    }
    return path;
  }

  createFileIfNotExist(path: string): string {
    if (!this.nodes.has(path)) {
      this.mkdirs(this.parentOf(path));
      this.nodes.set(path, { kind: "file", text: "" });
    }
    return path;
  }

  exists(path: string): boolean {
    return this.nodes.has(path);
  }

  isFile(path: string): boolean {
    const node = this.nodes.get(path);
    return node !== undefined && node.kind === "file";
  }

  list(path: string): string[] {
    const prefix = path.endsWith(this.sep) ? path : path + this.sep;
    const out: string[] = [];
    for (const key of this.nodes.keys()) {
      if (key === path || !key.startsWith(prefix)) {
        continue;
      }
      const rest = key.substring(prefix.length);
      if (rest !== "" && !rest.includes(this.sep)) {
        out.push(key);
      }
    }
    return out.sort();
  }

  readText(path: string): string {
    const node = this.nodes.get(path);
    if (node === undefined || node.kind !== "file") {
      return "";
    }
    return node.text;
  }

  writeText(path: string, text: string): void {
    this.createFileIfNotExist(path);
    this.nodes.set(path, { kind: "file", text });
  }

  deletePath(path: string, deleteRootDir: boolean): boolean {
    const node = this.nodes.get(path);
    if (node === undefined) {
      return false;
    }
    if (node.kind === "file") {
      this.nodes.delete(path);
      return true;
    }
    let result = false;
    for (const child of this.list(path)) {
      this.deletePath(child, deleteRootDir);
      result = this.nodes.delete(child);
    }
    if (deleteRootDir) {
      result = this.nodes.delete(path);
    }
    return result;
  }
}

const fs = new MemFs("/mem");
const hasher: Hasher = {
  md5Encode: (text: string | null) => createHash("md5").update(text === null ? "" : text, "utf8").digest("hex"),
};
const dao: Dao = {
  bookDaoHas: () => false,
  rssSourceDaoHas: () => false,
};
const store = new RuleBigDataHelpStore({ fs, dao, hasher });

function md5(text: string): string {
  return hasher.md5Encode(text);
}

function bookData(): string {
  return fs.getPath(fs.externalFiles(), "ruleData", "book");
}

function rssData(): string {
  return fs.getPath(fs.externalFiles(), "ruleData", "rss");
}

function bookUrlFile(bookUrl: string): string {
  return fs.getPath(bookData(), md5(bookUrl), "bookUrl.txt");
}

// s1 书籍变量落盘/读取 + bookUrl.txt
store.putBookVariable("book://b1", "k1", "v1");
push("s1_book_roundtrip", [
  "get=" + String(store.getBookVariable("book://b1", "k1")),
  "has=" + String(store.hasBookVariable("book://b1", "k1")),
  "bookUrlTxt=" + fs.readText(bookUrlFile("book://b1")),
]);

// s2 value=null：删值文件，bookUrl.txt 保留
store.putBookVariable("book://b1", "k1", null);
push("s2_book_null_deletes", [
  "get=" + String(store.getBookVariable("book://b1", "k1")),
  "has=" + String(store.hasBookVariable("book://b1", "k1")),
  "bookUrlTxtExists=" + String(fs.exists(bookUrlFile("book://b1"))),
]);

// s3 可空 key
store.putBookVariable("book://b2", "", "empty-key-value");
push("s3_null_key", [
  "getByNull=" + String(store.getBookVariable("book://b2", null)),
  "hasByEmpty=" + String(store.hasBookVariable("book://b2", "")),
]);

// s4 has 前后
push("s4_has_flags", ["before=" + String(store.hasBookVariable("book://b9", "nope"))]);
store.putBookVariable("book://b9", "yes", "1");
push("s4_has_flags", ["after=" + String(store.hasBookVariable("book://b9", "yes"))]);

// s5 章节变量
store.putChapterVariable("book://b3", "chapter://c1", "k", "v");
push("s5_chapter_roundtrip", [
  "get=" + String(store.getChapterVariable("book://b3", "chapter://c1", "k")),
  "missing=" + String(store.getChapterVariable("book://b3", "chapter://c1", "nope")),
  "bookUrlTxt=" + fs.readText(bookUrlFile("book://b3")),
]);

// s6 章节变量 value=null
store.putChapterVariable("book://b3", "chapter://c1", "k", null);
push("s6_chapter_null_deletes", ["get=" + String(store.getChapterVariable("book://b3", "chapter://c1", "k"))]);

// s7 RSS 变量
store.putRssVariable("rss://o1", "rss://l1", "k", "v");
const rssOrigin = fs.getPath(rssData(), md5("rss://o1"), "origin.txt");
const rssLinkOrigin = fs.getPath(rssData(), md5("rss://o1"), md5("rss://l1"), "origin.txt");
push("s7_rss_roundtrip", [
  "get=" + String(store.getRssVariable("rss://o1", "rss://l1", "k")),
  "originTxt=" + fs.readText(rssOrigin),
  "linkOriginTxt=" + fs.readText(rssLinkOrigin),
]);

// s8 RSS value=null
store.putRssVariable("rss://o1", "rss://l1", "k", null);
push("s8_rss_null_deletes", [
  "get=" + String(store.getRssVariable("rss://o1", "rss://l1", "k")),
  "originKept=" + String(fs.exists(rssOrigin)) + "|linkOriginKept=" + String(fs.exists(rssLinkOrigin)),
]);

// s9 三个 getter 的缺失分支
push("s9_missing", [
  "book=" + String(store.getBookVariable("book://none", "k")),
  "chapter=" + String(store.getChapterVariable("book://none", "c", "k")),
  "rss=" + String(store.getRssVariable("rss://none", "rss://l", "k")),
]);

// s10 clearInvalid(book)
const bd = bookData();
const keep = fs.getPath(bd, md5("book://keep"));
fs.mkdirs(keep);
fs.writeText(fs.getPath(keep, "bookUrl.txt"), "book://keep");
fs.writeText(fs.getPath(keep, "value.txt"), "v");
const drop = fs.getPath(bd, md5("book://drop"));
fs.mkdirs(drop);
fs.writeText(fs.getPath(drop, "bookUrl.txt"), "book://drop");
fs.writeText(fs.getPath(drop, "value.txt"), "v");
const noUrl = fs.getPath(bd, md5("book://nourl"));
fs.mkdirs(noUrl);
fs.writeText(fs.getPath(noUrl, "value.txt"), "v");
fs.writeText(fs.getPath(bd, "stray.txt"), "x");
const bookKnown = new Set<string>(["book://keep"]);
const dao2: Dao = {
  bookDaoHas: (bookUrl: string) => bookKnown.has(bookUrl),
  rssSourceDaoHas: () => false,
};
const store2 = new RuleBigDataHelpStore({ fs, dao: dao2, hasher });
store2.clearInvalid();
push("s10_clear_invalid_book", [
  "keepValue=" + String(fs.exists(fs.getPath(keep, "value.txt"))) +
    "|keepUrl=" + String(fs.exists(fs.getPath(keep, "bookUrl.txt"))),
  "dropDir=" + String(fs.exists(drop)) + "|dropChildren=" + String(fs.list(drop).length),
  "noUrlDir=" + String(fs.exists(noUrl)) + "|noUrlChildren=" + String(fs.list(noUrl).length),
  "stray=" + String(fs.exists(fs.getPath(bd, "stray.txt"))),
]);

// s11 clearInvalid(rss)
const rd = rssData();
const rKeep = fs.getPath(rd, md5("rss://keep"));
fs.mkdirs(rKeep);
fs.writeText(fs.getPath(rKeep, "origin.txt"), "rss://keep");
fs.writeText(fs.getPath(rKeep, "value.txt"), "v");
const rDrop = fs.getPath(rd, md5("rss://drop"));
fs.mkdirs(rDrop);
fs.writeText(fs.getPath(rDrop, "origin.txt"), "rss://drop");
const rNoUrl = fs.getPath(rd, md5("rss://nourl"));
fs.mkdirs(rNoUrl);
fs.writeText(fs.getPath(rNoUrl, "value.txt"), "v");
const rssKnown = new Set<string>(["rss://keep"]);
const dao3: Dao = {
  bookDaoHas: () => false,
  rssSourceDaoHas: (key: string) => rssKnown.has(key),
};
const store3 = new RuleBigDataHelpStore({ fs, dao: dao3, hasher });
store3.clearInvalid();
push("s11_clear_invalid_rss", [
  "keepValue=" + String(fs.exists(fs.getPath(rKeep, "value.txt"))) +
    "|keepOrigin=" + String(fs.exists(fs.getPath(rKeep, "origin.txt"))),
  "dropDir=" + String(fs.exists(rDrop)) + "|dropChildren=" + String(fs.list(rDrop).length),
  "noUrlDir=" + String(fs.exists(rNoUrl)) + "|noUrlChildren=" + String(fs.list(rNoUrl).length),
]);

// s12 空串值 ≠ null
store.putBookVariable("book://b4", "k", "");
push("s12_empty_value", [
  "get='" + String(store.getBookVariable("book://b4", "k")) + "'",
  "has=" + String(store.hasBookVariable("book://b4", "k")),
]);

console.log(JSON.stringify(scenarios));
