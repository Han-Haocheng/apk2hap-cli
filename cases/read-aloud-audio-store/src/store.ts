export type Progress = {
  running: boolean;
  bookUrl: string;
  chapterTotal: number;
  chapterDone: number;
  currentChapter: string;
  sentenceTotal: number;
  sentenceDone: number;
  failed: number;
};

export function emptyProgress(): Progress {
  return {
    running: false,
    bookUrl: "",
    chapterTotal: 0,
    chapterDone: 0,
    currentChapter: "",
    sentenceTotal: 0,
    sentenceDone: 0,
    failed: 0,
  };
}

// F32: Kotlin 是 chapterDone.toFloat() / chapterTotal（Float 除法），用 Math.fround 对齐
export function chapterFraction(p: Progress): number {
  if (p.chapterTotal <= 0) {
    return 0;
  }
  return Math.fround(p.chapterDone / p.chapterTotal);
}

export function sentenceFraction(p: Progress): number {
  if (p.sentenceTotal <= 0) {
    return 0;
  }
  return Math.fround(p.sentenceDone / p.sentenceTotal);
}

export type ReadAloudAudioDownload = {
  bookUrl: string;
  chapterIndex: number;
  title: string;
  files: string;
  createTime: number;
};

/** Kotlin: if (files.isBlank()) 0 else files.split(',').size */
export function sentenceCountOf(row: ReadAloudAudioDownload): number {
  if (row.files.trim() === "") {
    return 0;
  }
  return row.files.split(",").length;
}

/** Kotlin: files.split(',').filter { it.isNotBlank() } */
export function fileNamesOf(row: ReadAloudAudioDownload): string[] {
  return row.files.split(",").filter((name) => name.trim() !== "");
}

export type FlowLike<T> = {
  map: <R>(transform: (value: T) => R) => FlowLike<R>;
  /** 替身专属钩子：取当前值（真实 Flow 没有这个 API，仅用于 harness 观察）。 */
  last: () => T;
};

export class FlowValue<T> implements FlowLike<T> {
  private readonly producer: () => T;

  constructor(producer: () => T) {
    this.producer = producer;
  }

  map<R>(transform: (value: T) => R): FlowLike<R> {
    return new FlowValue<R>(() => transform(this.producer()));
  }

  last(): T {
    return this.producer();
  }
}

export type ReadAloudAudioDownloadDao = {
  getForBook: (bookUrl: string) => ReadAloudAudioDownload[];
  getDownloadedChapters: (bookUrl: string) => number[];
  flowDownloadedChapters: (bookUrl: string) => FlowLike<number[]>;
  getOne: (bookUrl: string, chapterIndex: number) => ReadAloudAudioDownload | null;
  upsert: (item: ReadAloudAudioDownload) => void;
  delete: (bookUrl: string, chapterIndex: number) => void;
  deleteForBook: (bookUrl: string) => void;
};

/** 替身文件系统：闭包用到的 File 语义（exists/isFile/length/mkdirs/copyTo/delete）。 */
export type Fs = {
  filesDir: () => string;
  join: (left: string, right: string) => string;
  exists: (path: string) => boolean;
  isFile: (path: string) => boolean;
  /** Kotlin File.length() 对不存在的文件返回 0L。 */
  length: (path: string) => number;
  mkdirs: (path: string) => void;
  copy: (from: string, to: string, overwrite: boolean) => void;
  delete: (path: string) => boolean;
  writeBytes: (path: string, bytes: Uint8Array) => void;
};

export type Hasher = {
  md5Encode16: (text: string) => string;
};

export type StoreDeps = {
  fs: Fs;
  dao: ReadAloudAudioDownloadDao;
  hasher: Hasher;
  /** Kotlin 用 System.currentTimeMillis()；TS 侧注入时钟以保持重放确定性。 */
  now: () => number;
};

/** 无声占位音频的字节数（R.raw.silent_sound）。 */
const SILENT_SOUND_BYTES = 2160;

/**
 * ReadAloudAudioStore 的 TS 转写。
 * 与 Kotlin 一致的四点：文件名 = 句子内容 md5 + .mp3；无声占位（2160 字节）永远当「没有」；
 * saveFrom 对已存在的完整文件不覆盖、对占位壳先删再写；删除按 DAO 里的文件名清单精确到章。
 */
export class ReadAloudAudioStore {
  private current: Progress = emptyProgress();
  private readonly deps: StoreDeps;

  constructor(deps: StoreDeps) {
    this.deps = deps;
  }

  progress(): Progress {
    return this.current;
  }

  isSilentPlaceholder(path: string | null): boolean {
    return path !== null && this.deps.fs.length(path) === SILENT_SOUND_BYTES;
  }

  beginDownload(bookUrl: string, chapterTotal: number): void {
    this.current = {
      running: true,
      bookUrl,
      chapterTotal: Math.max(1, chapterTotal),
      chapterDone: 0,
      currentChapter: "",
      sentenceTotal: 0,
      sentenceDone: 0,
      failed: 0,
    };
  }

  updateProgress(transform: (current: Progress) => Progress): void {
    this.current = transform(this.current);
  }

  finishProgress(): void {
    this.current = { ...this.current, running: false };
  }

  private dirOf(bookUrl: string): string {
    return this.deps.fs.join(
      this.deps.fs.filesDir(),
      this.deps.fs.join("readAloudAudio", this.deps.hasher.md5Encode16(bookUrl)),
    );
  }

  private fileOf(bookUrl: string, fileName: string): string {
    return this.deps.fs.join(this.dirOf(bookUrl), fileName + ".mp3");
  }

  downloadedFile(bookUrl: string | null, fileName: string): string | null {
    if (bookUrl === null || bookUrl === "") {
      return null;
    }
    const file = this.fileOf(bookUrl, fileName);
    if (!this.deps.fs.isFile(file)) {
      return null;
    }
    if (this.deps.fs.length(file) <= 0) {
      return null;
    }
    if (this.isSilentPlaceholder(file)) {
      return null;
    }
    return file;
  }

  saveFrom(bookUrl: string, fileName: string, source: string): string | null {
    const dir = this.dirOf(bookUrl);
    this.deps.fs.mkdirs(dir);
    const target = this.fileOf(bookUrl, fileName);
    if (this.isSilentPlaceholder(target)) {
      // 下载失败留下的空壳：让新合成出来的那份覆盖它
      this.deps.fs.delete(target);
    } else if (this.deps.fs.isFile(target) && this.deps.fs.length(target) > 0) {
      // 合成缓存已清、下载区仍留有完整文件：视为命中，不重复合成
      return target;
    }
    if (!this.deps.fs.isFile(source) || this.deps.fs.length(source) <= 0) {
      return null;
    }
    try {
      this.deps.fs.copy(source, target, true);
      return target;
    } catch (error) {
      return null;
    }
  }

  list(bookUrl: string): ReadAloudAudioDownload[] {
    return this.deps.dao.getForBook(bookUrl);
  }

  downloadedChapters(bookUrl: string): Set<number> {
    return new Set<number>(this.deps.dao.getDownloadedChapters(bookUrl));
  }

  flowDownloadedChapters(bookUrl: string): FlowLike<Set<number>> {
    return this.deps.dao.flowDownloadedChapters(bookUrl).map((list) => new Set<number>(list));
  }

  record(bookUrl: string, chapterIndex: number, title: string, files: string[]): void {
    this.deps.dao.upsert({
      bookUrl,
      chapterIndex,
      title,
      files: files.join(","),
      createTime: this.deps.now(),
    });
  }

  delete(bookUrl: string, chapterIndex: number): number {
    const row = this.deps.dao.getOne(bookUrl, chapterIndex);
    if (row === null) {
      return 0;
    }
    const dir = this.dirOf(bookUrl);
    for (const name of fileNamesOf(row)) {
      this.deps.fs.delete(this.deps.fs.join(dir, name + ".mp3"));
    }
    this.deps.dao.delete(bookUrl, chapterIndex);
    return sentenceCountOf(row);
  }

  deleteChapters(bookUrl: string, chapterIndices: number[]): number {
    let total = 0;
    for (const index of chapterIndices) {
      total += this.delete(bookUrl, index);
    }
    return total;
  }

  deleteBook(bookUrl: string): number {
    const rows = this.deps.dao.getForBook(bookUrl);
    const dir = this.dirOf(bookUrl);
    for (const row of rows) {
      for (const name of fileNamesOf(row)) {
        this.deps.fs.delete(this.deps.fs.join(dir, name + ".mp3"));
      }
    }
    this.deps.dao.deleteForBook(bookUrl);
    let total = 0;
    for (const row of rows) {
      total += sentenceCountOf(row);
    }
    return total;
  }
}
