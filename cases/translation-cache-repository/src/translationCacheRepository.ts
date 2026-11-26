// 由 TranslationCacheRepositoryImpl.kt 逐分支转写。
// 平台边界：JVM 的 java.io.File 换成 FileSystem 抽象（ArkTS 侧用 @ohos.file.fs 注入），
// gson 换成 TranslationCache 专用的单行 JSON 编解码（与 stub 同格式）。

export const STATUS_PENDING = 0;
export const STATUS_TRANSLATING = 1;
export const STATUS_SUCCESS = 2;
export const STATUS_FAILED = 3;

export interface TranslationCacheRecord {
  chunkIndex: number;
  originalChunkContent: string;
  translatedChunkContent: string | null;
  status: number;
  errorMessage: string | null;
  originalContentHash: string;
  provider: string;
}

export function isSuccess(record: TranslationCacheRecord): boolean {
  return record.status === STATUS_SUCCESS;
}

// ---------- MD5（md5Encode / md5Encode16） ----------
function utf8Bytes(value: string): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < value.length) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
      i = i + 1;
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6));
      out.push(0x80 | (code & 0x3f));
      i = i + 1;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const low = value.charCodeAt(i + 1);
      const point = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
      out.push(0xf0 | (point >> 18));
      out.push(0x80 | ((point >> 12) & 0x3f));
      out.push(0x80 | ((point >> 6) & 0x3f));
      out.push(0x80 | (point & 0x3f));
      i = i + 2;
    } else {
      out.push(0xe0 | (code >> 12));
      out.push(0x80 | ((code >> 6) & 0x3f));
      out.push(0x80 | (code & 0x3f));
      i = i + 1;
    }
  }
  return out;
}

const MD5_SHIFT: number[] = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

function md5Table(): number[] {
  const table: number[] = [];
  for (let i = 0; i < 64; i = i + 1) {
    table.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));
  }
  return table;
}

const MD5_K = md5Table();

function toHex32(value: number): string {
  let out = "";
  for (let i = 0; i < 4; i = i + 1) {
    const byte = (value >> (i * 8)) & 0xff;
    out = out + (byte < 16 ? "0" : "") + byte.toString(16);
  }
  return out;
}

export function md5Encode(value: string): string {
  const bytes = utf8Bytes(value);
  const bitLength = bytes.length * 8;
  const padded = bytes.slice();
  padded.push(0x80);
  while (padded.length % 64 !== 56) {
    padded.push(0);
  }
  for (let i = 0; i < 8; i = i + 1) {
    padded.push(Math.floor(bitLength / Math.pow(2, i * 8)) & 0xff);
  }
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  for (let offset = 0; offset < padded.length; offset = offset + 64) {
    const m: number[] = [];
    for (let i = 0; i < 16; i = i + 1) {
      const base = offset + i * 4;
      m.push(padded[base] | (padded[base + 1] << 8) | (padded[base + 2] << 16) | (padded[base + 3] << 24));
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i = i + 1) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + MD5_K[i] + m[g]) | 0;
      const shift = MD5_SHIFT[i];
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }
  return toHex32(a0) + toHex32(b0) + toHex32(c0) + toHex32(d0);
}

export function md5Encode16(value: string): string {
  return md5Encode(value).substring(8, 24);
}

// ---------- 文件系统边界 ----------
export interface FileSystem {
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  mkdirs(path: string): void;
  readText(path: string): string;
  writeText(path: string, content: string): void;
  appendText(path: string, content: string): void;
  delete(path: string): boolean;
  length(path: string): number;
  listNames(path: string): string[];
  readLines(path: string): string[];
  deleteRecursively(path: string): void;
}

export function joinPath(parent: string, child: string): string {
  if (parent.length === 0) return child;
  return parent.endsWith("/") ? parent + child : parent + "/" + child;
}

export function nameOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? path : path.substring(index + 1);
}

export function parentOf(path: string): string | null {
  const index = path.lastIndexOf("/");
  if (index < 0) return null;
  if (index === 0) return "/";
  return path.substring(0, index);
}

export function removeSuffix(value: string, suffix: string): string {
  return value.endsWith(suffix) ? value.substring(0, value.length - suffix.length) : value;
}

// 内存文件系统：与 replay 共用，保证确定性；ArkTS 侧换成 @ohos.file.fs 实现同一接口
export class MemFileSystem implements FileSystem {
  private readonly files: Map<string, string> = new Map<string, string>();
  private readonly dirs: Set<string> = new Set<string>();

  exists(path: string): boolean {
    return this.files.has(path) || this.dirs.has(path);
  }

  isDirectory(path: string): boolean {
    return this.dirs.has(path);
  }

  mkdirs(path: string): void {
    const absolute = path.startsWith("/");
    const parts = path.split("/");
    let current = "";
    for (const part of parts) {
      if (part.length === 0) continue;
      current = current.length === 0 ? (absolute ? "/" + part : part) : current + "/" + part;
      this.dirs.add(current);
    }
  }

  readText(path: string): string {
    const found = this.files.get(path);
    if (found === undefined) {
      throw new Error("file not found: " + path);
    }
    return found;
  }

  writeText(path: string, content: string): void {
    const parent = parentOf(path);
    if (parent !== null) this.mkdirs(parent);
    this.files.set(path, content);
  }

  appendText(path: string, content: string): void {
    const previous = this.files.get(path);
    this.writeText(path, previous === undefined ? content : previous + content);
  }

  delete(path: string): boolean {
    if (this.files.delete(path)) return true;
    if (this.dirs.delete(path)) return true;
    return false;
  }

  length(path: string): number {
    const found = this.files.get(path);
    return found === undefined ? 0 : found.length;
  }

  listNames(path: string): string[] {
    if (!this.dirs.has(path)) return [];
    const prefix = path.endsWith("/") ? path : path + "/";
    const names: string[] = [];
    const seen: Set<string> = new Set<string>();
    for (const key of this.files.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.substring(prefix.length);
      const name = rest.split("/")[0];
      if (name.length > 0 && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
    for (const key of this.dirs.keys()) {
      if (!key.startsWith(prefix) || key === path) continue;
      const rest = key.substring(prefix.length);
      const name = rest.split("/")[0];
      if (name.length > 0 && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
    return names;
  }

  readLines(path: string): string[] {
    const text = this.readText(path);
    if (text.length === 0) return [];
    const lines = text.split("\n");
    if (lines.length > 0 && lines[lines.length - 1].length === 0) {
      lines.pop();
    }
    return lines;
  }

  deleteRecursively(path: string): void {
    const prefix = path.endsWith("/") ? path : path + "/";
    for (const key of Array.from(this.files.keys())) {
      if (key === path || key.startsWith(prefix)) this.files.delete(key);
    }
    for (const key of Array.from(this.dirs.keys())) {
      if (key === path || key.startsWith(prefix)) this.dirs.delete(key);
    }
  }
}

// ---------- 实体 ----------
export class Book {
  readonly name: string;
  readonly bookUrl: string;
  readonly author: string;

  constructor(name: string, bookUrl: string, author: string) {
    this.name = name;
    this.bookUrl = bookUrl;
    this.author = author;
  }

  getFolderName(): string {
    const cleaned = this.name.replace(/[\\/:*?"<>|.]/g, "");
    const head = cleaned.length > 9 ? cleaned.substring(0, 9) : cleaned;
    return head + md5Encode16(this.bookUrl);
  }
}

export class BookChapter {
  readonly index: number;
  readonly title: string;
  readonly url: string;

  constructor(index: number, title: string, url: string) {
    this.index = index;
    this.title = title;
    this.url = url;
  }

  getFileName(suffix = "nb"): string {
    const titleMD5 = md5Encode16(this.title);
    const indexText = ("00000" + String(this.index)).slice(-5);
    return indexText + "-" + titleMD5 + "." + suffix;
  }
}

// ---------- 单行 JSON 编解码（与 gson 替身同格式） ----------
function quoteJson(value: string): string {
  let out = "\"";
  for (let i = 0; i < value.length; i = i + 1) {
    const c = value.charAt(i);
    if (c === "\"") out = out + "\\\"";
    else if (c === "\\") out = out + "\\\\";
    else if (c === "\n") out = out + "\\n";
    else if (c === "\r") out = out + "\\r";
    else if (c === "\t") out = out + "\\t";
    else out = out + c;
  }
  return out + "\"";
}

function quoteJsonOrNull(value: string | null): string {
  return value === null ? "null" : quoteJson(value);
}

export function chunkToJson(record: TranslationCacheRecord): string {
  return "{" +
    "\"chunkIndex\":" + String(record.chunkIndex) + "," +
    "\"originalChunkContent\":" + quoteJson(record.originalChunkContent) + "," +
    "\"translatedChunkContent\":" + quoteJsonOrNull(record.translatedChunkContent) + "," +
    "\"status\":" + String(record.status) + "," +
    "\"errorMessage\":" + quoteJsonOrNull(record.errorMessage) + "," +
    "\"originalContentHash\":" + quoteJson(record.originalContentHash) + "," +
    "\"provider\":" + quoteJson(record.provider) +
    "}";
}

export function chunkFromJson(line: string): TranslationCacheRecord {
  const text = line.trim();
  if (text.length < 2 || text.charAt(0) !== "{" || text.charAt(text.length - 1) !== "}") {
    throw new Error("malformed json line");
  }
  const fields: Map<string, string | null> = new Map<string, string | null>();
  let pos = 1;
  const end = text.length - 1;
  while (pos < end) {
    while (pos < end && (text.charAt(pos) === "," || text.charAt(pos) === " ")) pos = pos + 1;
    if (pos >= end) break;
    if (text.charAt(pos) !== "\"") throw new Error("malformed key");
    pos = pos + 1;
    let key = "";
    while (pos < end && text.charAt(pos) !== "\"") {
      const c = text.charAt(pos);
      if (c === "\\" && pos + 1 < end) {
        const next = text.charAt(pos + 1);
        key = key + (next === "n" ? "\n" : next === "t" ? "\t" : next);
        pos = pos + 2;
      } else {
        key = key + c;
        pos = pos + 1;
      }
    }
    pos = pos + 1;
    if (pos >= end || text.charAt(pos) !== ":") throw new Error("malformed separator");
    pos = pos + 1;
    while (pos < end && text.charAt(pos) === " ") pos = pos + 1;
    if (pos >= end) throw new Error("malformed value");
    if (text.charAt(pos) === "\"") {
      pos = pos + 1;
      let value = "";
      while (pos < end && text.charAt(pos) !== "\"") {
        const ch = text.charAt(pos);
        if (ch === "\\" && pos + 1 < end) {
          const next = text.charAt(pos + 1);
          if (next === "n") value = value + "\n";
          else if (next === "r") value = value + "\r";
          else if (next === "t") value = value + "\t";
          else value = value + next;
          pos = pos + 2;
        } else {
          value = value + ch;
          pos = pos + 1;
        }
      }
      pos = pos + 1;
      fields.set(key, value);
    } else {
      const start = pos;
      while (pos < end && text.charAt(pos) !== ",") pos = pos + 1;
      const raw = text.substring(start, pos).trim();
      fields.set(key, raw === "null" ? null : raw);
    }
  }
  const chunkIndexText = fields.get("chunkIndex");
  const statusText = fields.get("status");
  const original = fields.get("originalChunkContent");
  const hash = fields.get("originalContentHash");
  const provider = fields.get("provider");
  return {
    chunkIndex: chunkIndexText === undefined || chunkIndexText === null ? 0 : Number(chunkIndexText),
    originalChunkContent: original === undefined || original === null ? "" : original,
    translatedChunkContent: fields.get("translatedChunkContent") ?? null,
    status: statusText === undefined || statusText === null ? 0 : Number(statusText),
    errorMessage: fields.get("errorMessage") ?? null,
    originalContentHash: hash === undefined || hash === null ? "" : hash,
    provider: provider === undefined || provider === null ? "" : provider,
  };
}

// ---------- Gateway + 实现 ----------
export interface TranslationCacheGateway {
  getCacheFile(book: Book, bookChapter: BookChapter, targetLanguage: string): string;
  readTranslation(book: Book, bookChapter: BookChapter, targetLanguage: string): Promise<string | null>;
  writeTranslation(book: Book, bookChapter: BookChapter, targetLanguage: string, content: string): Promise<void>;
  deleteTranslation(book: Book, bookChapter: BookChapter, targetLanguage: string): Promise<void>;
  deleteTranslationForBook(book: Book, targetLanguage: string): Promise<void>;
  deleteAllTranslation(): Promise<void>;
  getTranslationCacheSize(): number;
  computeContentHash(content: string): string;
  computeCacheKey(bookUrl: string, chapterIndex: number, chunkIndex: number, targetLanguage: string): string;
  getCachedChunks(book: Book, bookChapter: BookChapter, targetLanguage: string, contentHash: string): Promise<TranslationCacheRecord[]>;
  getCachedChunk(book: Book, bookChapter: BookChapter, targetLanguage: string, chunkIndex: number): Promise<TranslationCacheRecord | null>;
  saveChunk(book: Book, bookChapter: BookChapter, targetLanguage: string, chunkIndex: number, originalChunkContent: string, originalContentHash: string, provider: string, status: number, translatedContent: string | null, errorMessage: string | null): Promise<void>;
  clearChunkCacheForChapter(book: Book, bookChapter: BookChapter, targetLanguage: string): Promise<void>;
  clearChunkCacheForBook(book: Book, targetLanguage: string): Promise<void>;
  clearAllChunkCache(): Promise<void>;
}

export class TranslationCacheRepositoryImpl implements TranslationCacheGateway {
  private readonly fs: FileSystem;
  private readonly cacheDir: string;

  constructor(fs: FileSystem, cachePath: string) {
    this.fs = fs;
    this.cacheDir = cachePath;
  }

  getCacheFile(book: Book, bookChapter: BookChapter, targetLanguage: string): string {
    const bookFolder = joinPath(this.cacheDir, book.getFolderName());
    const chapterFileName = removeSuffix(bookChapter.getFileName(), ".nb");
    return joinPath(bookFolder, chapterFileName + "." + targetLanguage + ".nb");
  }

  private getChunkFile(book: Book, bookChapter: BookChapter, targetLanguage: string): string {
    const bookFolder = joinPath(this.cacheDir, book.getFolderName());
    const chapterFileName = removeSuffix(bookChapter.getFileName(), ".nb");
    return joinPath(bookFolder, chapterFileName + "." + targetLanguage + ".chunks.jsonl");
  }

  async readTranslation(book: Book, bookChapter: BookChapter, targetLanguage: string): Promise<string | null> {
    const cacheFile = this.getCacheFile(book, bookChapter, targetLanguage);
    if (!this.fs.exists(cacheFile)) return null;
    const content = this.fs.readText(cacheFile);
    return content.length === 0 ? null : content;
  }

  async writeTranslation(book: Book, bookChapter: BookChapter, targetLanguage: string, content: string): Promise<void> {
    const cacheFile = this.getCacheFile(book, bookChapter, targetLanguage);
    const parent = parentOf(cacheFile);
    if (parent !== null) this.fs.mkdirs(parent);
    this.fs.writeText(cacheFile, content);
  }

  async deleteTranslation(book: Book, bookChapter: BookChapter, targetLanguage: string): Promise<void> {
    this.fs.delete(this.getCacheFile(book, bookChapter, targetLanguage));
    await this.clearChunkCacheForChapter(book, bookChapter, targetLanguage);
  }

  async deleteTranslationForBook(book: Book, targetLanguage: string): Promise<void> {
    const bookFolder = joinPath(this.cacheDir, book.getFolderName());
    if (this.fs.exists(bookFolder)) {
      for (const name of this.fs.listNames(bookFolder)) {
        if (name.endsWith("." + targetLanguage + ".nb")) {
          this.fs.delete(joinPath(bookFolder, name));
        }
      }
    }
    await this.clearChunkCacheForBook(book, targetLanguage);
  }

  async deleteAllTranslation(): Promise<void> {
    await this.clearAllChunkCache();
  }

  getTranslationCacheSize(): number {
    let totalSize = 0;
    for (const bookFolderName of this.fs.listNames(this.cacheDir)) {
      const bookFolder = joinPath(this.cacheDir, bookFolderName);
      for (const name of this.fs.listNames(bookFolder)) {
        if (name.endsWith(".nb") && name.indexOf(".") >= 0) {
          totalSize = totalSize + this.fs.length(joinPath(bookFolder, name));
        }
      }
    }
    return totalSize;
  }

  computeContentHash(content: string): string {
    return md5Encode(content);
  }

  computeCacheKey(bookUrl: string, chapterIndex: number, chunkIndex: number, targetLanguage: string): string {
    return bookUrl + "_" + String(chapterIndex) + "_" + String(chunkIndex) + "_" + targetLanguage;
  }

  private async readAllChunks(book: Book, bookChapter: BookChapter, targetLanguage: string): Promise<Map<number, TranslationCacheRecord>> {
    const result: Map<number, TranslationCacheRecord> = new Map<number, TranslationCacheRecord>();
    const chunkFile = this.getChunkFile(book, bookChapter, targetLanguage);
    if (!this.fs.exists(chunkFile)) return result;
    for (const line of this.fs.readLines(chunkFile)) {
      try {
        const chunk = chunkFromJson(line);
        result.set(chunk.chunkIndex, chunk);
      } catch (error) {
        // 与上游一致：跳过坏行
      }
    }
    return result;
  }

  async getCachedChunks(book: Book, bookChapter: BookChapter, targetLanguage: string, contentHash: string): Promise<TranslationCacheRecord[]> {
    const allChunks = await this.readAllChunks(book, bookChapter, targetLanguage);
    const filtered: TranslationCacheRecord[] = [];
    for (const chunk of allChunks.values()) {
      if (chunk.originalContentHash === contentHash && isSuccess(chunk)) {
        filtered.push(chunk);
      }
    }
    filtered.sort((left: TranslationCacheRecord, right: TranslationCacheRecord): number => left.chunkIndex - right.chunkIndex);
    return filtered;
  }

  async getCachedChunk(book: Book, bookChapter: BookChapter, targetLanguage: string, chunkIndex: number): Promise<TranslationCacheRecord | null> {
    const allChunks = await this.readAllChunks(book, bookChapter, targetLanguage);
    const found = allChunks.get(chunkIndex);
    return found === undefined ? null : found;
  }

  async saveChunk(book: Book, bookChapter: BookChapter, targetLanguage: string, chunkIndex: number, originalChunkContent: string, originalContentHash: string, provider: string, status: number, translatedContent: string | null, errorMessage: string | null): Promise<void> {
    const chunk: TranslationCacheRecord = {
      chunkIndex: chunkIndex,
      originalChunkContent: originalChunkContent,
      translatedChunkContent: translatedContent,
      status: status,
      errorMessage: errorMessage,
      originalContentHash: originalContentHash,
      provider: provider,
    };
    const chunkFile = this.getChunkFile(book, bookChapter, targetLanguage);
    const parent = parentOf(chunkFile);
    if (parent !== null) this.fs.mkdirs(parent);
    this.fs.appendText(chunkFile, chunkToJson(chunk) + "\n");
  }

  async clearChunkCacheForChapter(book: Book, bookChapter: BookChapter, targetLanguage: string): Promise<void> {
    this.fs.delete(this.getChunkFile(book, bookChapter, targetLanguage));
  }

  async clearChunkCacheForBook(book: Book, targetLanguage: string): Promise<void> {
    const bookFolder = joinPath(this.cacheDir, book.getFolderName());
    if (this.fs.exists(bookFolder)) {
      for (const name of this.fs.listNames(bookFolder)) {
        if (name.endsWith("." + targetLanguage + ".chunks.jsonl")) {
          this.fs.delete(joinPath(bookFolder, name));
        }
      }
    }
  }

  async clearAllChunkCache(): Promise<void> {
    for (const bookFolderName of this.fs.listNames(this.cacheDir)) {
      const bookFolder = joinPath(this.cacheDir, bookFolderName);
      for (const name of this.fs.listNames(bookFolder)) {
        if (name.endsWith(".chunks.jsonl")) {
          this.fs.delete(joinPath(bookFolder, name));
        }
      }
    }
  }
}
