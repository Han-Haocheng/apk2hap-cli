// BookImageFileStore 的 TS 转写主体（L2c 产物）。
// 语义边界：File/InputStream/原子移动/java.util.Properties 全部由调用方注入
// （FileSystem / ByteSource），本文件只保留发布边界、租约登记、在线标记与下载索引编排、
// 预算淘汰与写入协议本身。平台侧的真实文件系统、fd.sync 落盘与并发语义不在本文件承诺内。

export const ONLINE_MARKER_DIRECTORY: string = ".online";
export const DOWNLOAD_INDEX_DIRECTORY: string = ".downloads";
export const DOWNLOAD_INDEX_VERSION: string = "1";
export const EXPICIT_CHAPTER_MARK: string = "explicit";
export const PATH_SEPARATOR: string = "/";
export const WRITE_BUFFER_SIZE: number = 16 * 1024;

// Kotlin 侧直接操作 java.io.File；TS 侧把「路径 + 文件系统操作」抽成注入端口。
export type FileSystem = {
  absolute(path: string): string;
  parent(path: string): string;
  name(path: string): string;
  child(directory: string, name: string): string;
  isFile(path: string): boolean;
  isDirectory(path: string): boolean;
  exists(path: string): boolean;
  mkdirs(path: string): boolean;
  createFile(path: string): boolean;
  delete(path: string): boolean;
  length(path: string): number;
  setLastModified(path: string, time: number): boolean;
  readText(path: string): string;
  writeText(path: string, text: string): void;
  writeBytes(path: string, data: Uint8Array): void;
  sync(path: string): void;
  createTempFile(directory: string, prefix: string, suffix: string): string;
  moveAtomic(source: string, target: string): void;
  walk(root: string): string[];
};

// Kotlin 的 InputStream 端口：返回 -1 表示流结束。
export type ByteSource = {
  read(target: Uint8Array, offset: number, length: number): number;
};

export type FileLease = {
  close(): void;
};

class Entry {
  users: number = 0;
}

class OnlineCandidate {
  readonly file: string;
  readonly marker: string;
  readonly accessTime: number;
  readonly size: number;

  constructor(file: string, marker: string, accessTime: number, size: number) {
    this.file = file;
    this.marker = marker;
    this.accessTime = accessTime;
    this.size = size;
  }
}

function separatorIndex(line: string): number {
  const equals: number = line.indexOf("=");
  const colon: number = line.indexOf(":");
  if (equals < 0) return colon;
  if (colon < 0) return equals;
  return equals < colon ? equals : colon;
}

// java.util.Properties.load 的简化投影：注释/空行跳过，首个 = 或 : 之前是键。
export function parseProperties(text: string): Map<string, string> {
  const result: Map<string, string> = new Map<string, string>();
  const lines: string[] = text.split("\n");
  for (const rawLine of lines) {
    const line: string = rawLine.split("\r").join("").trim();
    if (line.length === 0) continue;
    const first: string = line.charAt(0);
    if (first === "#" || first === "!") continue;
    const separator: number = separatorIndex(line);
    if (separator < 0) {
      result.set(line, "");
    } else {
      result.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    }
  }
  return result;
}

// java.util.Properties.store 的简化投影（键排序，保证输出稳定）。
export function formatProperties(properties: Map<string, string>): string {
  const keys: string[] = [];
  properties.forEach((value: string, key: string): void => {
    keys.push(key);
  });
  keys.sort();
  let text: string = "";
  for (const key of keys) {
    const value: string | undefined = properties.get(key);
    text += key + "=" + (value === undefined ? "" : value) + "\n";
  }
  return text;
}

export class BookImageFileStore {
  private readonly fs: FileSystem;
  private readonly readAccessTime: (path: string) => number;
  private readonly validate: (path: string) => boolean;
  private readonly entries: Map<string, Entry> = new Map<string, Entry>();

  constructor(fs: FileSystem, readAccessTime: (path: string) => number, validate: (path: string) => boolean) {
    this.fs = fs;
    this.readAccessTime = readAccessTime;
    this.validate = validate;
  }

  private register(key: string): Entry {
    let entry: Entry | undefined = this.entries.get(key);
    if (entry === undefined) {
      entry = new Entry();
      this.entries.set(key, entry);
    }
    entry.users += 1;
    return entry;
  }

  private release(key: string, entry: Entry): void {
    entry.users -= 1;
    if (entry.users === 0) this.entries.delete(key);
  }

  // Kotlin: Closeable { if (closed.compareAndSet(false, true)) ... } —— 关闭幂等。
  pin(file: string): FileLease {
    const key: string = this.fs.absolute(file);
    const entry: Entry = this.register(key);
    let closed: boolean = false;
    const lease: FileLease = {
      close: (): void => {
        if (closed) return;
        closed = true;
        this.release(key, entry);
      },
    };
    return lease;
  }

  private onlineMarker(file: string): string {
    return this.fs.child(this.fs.child(this.fs.parent(file), ONLINE_MARKER_DIRECTORY), this.fs.name(file));
  }

  isOnline(file: string): boolean {
    return this.fs.isFile(this.onlineMarker(file));
  }

  private downloadIndex(file: string): string {
    return this.fs.child(this.fs.child(this.fs.parent(file), DOWNLOAD_INDEX_DIRECTORY), this.fs.name(file));
  }

  isExplicitDownload(file: string): boolean {
    return this.fs.isFile(this.downloadIndex(file));
  }

  hasDownloadChapter(file: string, chapterKey: string): boolean {
    try {
      const properties: Map<string, string> = parseProperties(this.fs.readText(this.downloadIndex(file)));
      const version: string | undefined = properties.get("version");
      const chapter: string | undefined = properties.get("chapter." + chapterKey);
      return version === DOWNLOAD_INDEX_VERSION && chapter === EXPICIT_CHAPTER_MARK;
    } catch (error) {
      return false;
    }
  }

  // 每张原图记录引用它的显式下载章节；损坏的索引仍然保护原图，本次下载重写索引。
  retainDownload(file: string, chapterKey: string): void {
    const index: string = this.downloadIndex(file);
    const properties: Map<string, string> = new Map<string, string>();
    if (this.fs.isFile(index)) {
      try {
        const loaded: Map<string, string> = parseProperties(this.fs.readText(index));
        loaded.forEach((value: string, key: string): void => {
          properties.set(key, value);
        });
      } catch (error) {
        // 损坏索引仍保护原图，本次显式下载恢复可验证的引用。
      }
    }
    properties.set("version", DOWNLOAD_INDEX_VERSION);
    properties.set("chapter." + chapterKey, EXPICIT_CHAPTER_MARK);
    const parent: string = this.fs.parent(index);
    if (parent.length === 0) throw new Error("无法创建下载用途索引");
    if (!this.fs.isDirectory(parent) && !this.fs.mkdirs(parent)) throw new Error("无法创建下载用途索引");
    const temp: string = this.fs.createTempFile(parent, this.fs.name(file) + ".", ".tmp");
    try {
      this.fs.writeText(temp, formatProperties(properties));
      this.fs.sync(temp);
      this.fs.moveAtomic(temp, index);
      this.setOnline(file, false);
    } finally {
      this.fs.delete(temp);
    }
  }

  // 未分类的历史文件不自动纳入预算；现有章节下载可将在线文件升级为保留文件。
  setOnline(file: string, online: boolean): void {
    if (online && this.isExplicitDownload(file)) return;
    const marker: string = this.onlineMarker(file);
    if (online) {
      this.fs.mkdirs(this.fs.parent(marker));
      if (!this.fs.exists(marker) && !this.fs.createFile(marker)) throw new Error("无法登记在线图片");
      this.fs.setLastModified(marker, Date.now());
    } else if (this.fs.exists(marker) && !this.fs.delete(marker)) {
      throw new Error("无法保留图片缓存");
    }
  }

  touch(file: string): void {
    const marker: string = this.onlineMarker(file);
    if (this.fs.isFile(marker)) this.fs.setLastModified(marker, Date.now());
  }

  // 只淘汰明确登记的在线文件；活动读取/写入可暂时超过预算，释放后再次整理。
  trimOnlineCache(root: string, maxBytes: number): void {
    if (!(maxBytes >= 0)) throw new RangeError("Failed requirement.");
    const candidates: OnlineCandidate[] = [];
    for (const marker of this.fs.walk(root)) {
      if (!this.fs.isFile(marker)) continue;
      if (this.fs.name(this.fs.parent(marker)) !== ONLINE_MARKER_DIRECTORY) continue;
      const file: string = this.fs.child(this.fs.parent(this.fs.parent(marker)), this.fs.name(marker));
      const candidate: OnlineCandidate = new OnlineCandidate(file, marker, this.readAccessTime(marker), this.fs.length(file));
      if (this.isExplicitDownload(file)) continue;
      candidates.push(candidate);
    }
    candidates.sort((left: OnlineCandidate, right: OnlineCandidate): number => left.accessTime - right.accessTime);
    let total: number = 0;
    for (const candidate of candidates) {
      total += candidate.size;
    }
    for (const candidate of candidates) {
      if (!this.fs.isFile(candidate.marker) || this.isExplicitDownload(candidate.file)) {
        total -= candidate.size;
        continue;
      }
      if (total <= maxBytes && this.fs.exists(candidate.file)) continue;
      const deleted: boolean = this.deleteIfIdle(candidate.file, (): boolean => {
        // 下载可能已在枚举之后升级保留用途，必须在删除前复核。
        if (!this.fs.isFile(candidate.marker) || this.isExplicitDownload(candidate.file)) return false;
        if (!this.fs.exists(candidate.file) || this.fs.delete(candidate.file)) {
          this.fs.delete(candidate.marker);
          return true;
        }
        return false;
      });
      if (deleted) total -= candidate.size;
    }
  }

  // 与获取写入锁原子协调；目录包含正在写入或等待写入的文件时整次清理跳过。
  deleteIfIdle(file: string, deleteFile?: (path: string) => boolean): boolean {
    const path: string = this.fs.absolute(file);
    const prefix: string = path + PATH_SEPARATOR;
    let busy: boolean = false;
    this.entries.forEach((entry: Entry, key: string): void => {
      if (key === path || key.startsWith(prefix)) busy = true;
    });
    if (busy) return false;
    if (deleteFile === undefined) return this.fs.delete(file);
    return deleteFile(file);
  }

  // 同时保护迁移的源和目标，不能移动瓦片仍通过路径打开的目录。
  moveIfIdle(source: string, target: string, move: (source: string, target: string) => boolean): boolean {
    return this.deleteIfIdle(source, (): boolean => this.deleteIfIdle(target, (): boolean => move(source, target)));
  }

  // Kotlin 的 suspend + Mutex.withLock：TS 侧同步执行注入的 block，租约生命周期语义一致。
  withFileLock<T>(file: string, block: () => T): T {
    const key: string = this.fs.absolute(file);
    const entry: Entry = this.register(key);
    try {
      return block();
    } finally {
      this.release(key, entry);
    }
  }

  isValid(file: string): boolean {
    try {
      return this.fs.isFile(file) && this.fs.length(file) > 0 && this.validate(file);
    } catch (error) {
      return false;
    }
  }

  // 输入流由调用方关闭；失败保留原来的有效文件，不降级为直接复制到目标。
  write(file: string, input: ByteSource, ensureActive?: () => void): void {
    const key: string = this.fs.absolute(file);
    const entry: Entry = this.register(key);
    const active: () => void = ensureActive === undefined ? (): void => {} : ensureActive;
    try {
      this.writeToTemporaryFile(file, input, active);
    } finally {
      this.release(key, entry);
    }
  }

  private writeToTemporaryFile(file: string, input: ByteSource, ensureActive: () => void): void {
    const parent: string = this.fs.parent(this.fs.absolute(file));
    if (parent.length === 0) throw new Error("图片目录不存在");
    if (!this.fs.isDirectory(parent) && !this.fs.mkdirs(parent)) throw new Error("无法创建图片目录: " + parent);
    const temp: string = this.fs.createTempFile(parent, this.fs.name(file) + ".", ".tmp");
    try {
      const buffer: Uint8Array = new Uint8Array(WRITE_BUFFER_SIZE);
      const chunks: Uint8Array[] = [];
      let size: number = 0;
      while (true) {
        ensureActive();
        const count: number = input.read(buffer, 0, buffer.length);
        if (count === -1) break;
        if (count > 0) {
          const chunk: Uint8Array = new Uint8Array(count);
          for (let i = 0; i < count; i += 1) chunk[i] = buffer[i];
          chunks.push(chunk);
          size += count;
        }
      }
      const written: Uint8Array = new Uint8Array(size);
      let offset: number = 0;
      for (const chunk of chunks) {
        written.set(chunk, offset);
        offset += chunk.length;
      }
      this.fs.writeBytes(temp, written);
      this.fs.sync(temp);
      ensureActive();
      if (!this.isValid(temp)) throw new Error("图片数据无效");
      ensureActive();
      // 同目录原子替换：不支持时由 FileSystem 报错，不暴露复制中的半文件。
      this.fs.moveAtomic(temp, file);
    } finally {
      this.fs.delete(temp);
    }
  }
}
