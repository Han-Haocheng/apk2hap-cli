import { createHash } from "node:crypto";
import {
  FlowValue,
  ReadAloudAudioStore,
  chapterFraction,
  sentenceFraction,
  sentenceCountOf,
  type Fs,
  type Hasher,
  type Progress,
  type ReadAloudAudioDownload,
  type ReadAloudAudioDownloadDao,
  type FlowLike,
} from "./store.ts";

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

function fmtF(value: number): string {
  return value.toFixed(4);
}

function fmtArr(values: number[]): string {
  return "[" + values.join(", ") + "]";
}

function fmtSet(values: Set<number>): string {
  return "[" + Array.from(values).join(", ") + "]";
}

function fmtNames(values: string[]): string {
  return "[" + values.join(", ") + "]";
}

function pBrief(p: Progress): string {
  return "run=" + String(p.running) + "|book=" + p.bookUrl + "|ch=" + String(p.chapterDone) + "/" +
    String(p.chapterTotal) + "|cur=" + p.currentChapter + "|se=" + String(p.sentenceDone) + "/" +
    String(p.sentenceTotal) + "|failed=" + String(p.failed);
}

class MemFs implements Fs {
  private readonly files = new Map<string, Uint8Array>();

  filesDir(): string {
    return "/mem";
  }

  join(left: string, right: string): string {
    return left + "/" + right;
  }

  exists(path: string): boolean {
    return this.files.has(path);
  }

  isFile(path: string): boolean {
    return this.files.has(path);
  }

  length(path: string): number {
    const bytes = this.files.get(path);
    return bytes === undefined ? 0 : bytes.length;
  }

  mkdirs(_path: string): void {}

  copy(from: string, to: string, _overwrite: boolean): void {
    const bytes = this.files.get(from);
    if (bytes === undefined) {
      throw new Error("copy: 源不存在");
    }
    this.files.set(to, bytes);
  }

  delete(path: string): boolean {
    return this.files.delete(path);
  }

  writeBytes(path: string, bytes: Uint8Array): void {
    this.files.set(path, bytes);
  }
}

class FakeDao implements ReadAloudAudioDownloadDao {
  private readonly rows: ReadAloudAudioDownload[] = [];

  private idx(bookUrl: string, chapterIndex: number): number {
    return this.rows.findIndex((r) => r.bookUrl === bookUrl && r.chapterIndex === chapterIndex);
  }

  getForBook(bookUrl: string): ReadAloudAudioDownload[] {
    return this.rows.filter((r) => r.bookUrl === bookUrl).sort((a, b) => a.chapterIndex - b.chapterIndex);
  }

  getDownloadedChapters(bookUrl: string): number[] {
    return this.rows.filter((r) => r.bookUrl === bookUrl).map((r) => r.chapterIndex).sort((a, b) => a - b);
  }

  flowDownloadedChapters(bookUrl: string): FlowLike<number[]> {
    return new FlowValue(() =>
      this.rows.filter((r) => r.bookUrl === bookUrl).map((r) => r.chapterIndex).sort((a, b) => a - b)
    );
  }

  getOne(bookUrl: string, chapterIndex: number): ReadAloudAudioDownload | null {
    const i = this.idx(bookUrl, chapterIndex);
    return i >= 0 ? this.rows[i] : null;
  }

  upsert(item: ReadAloudAudioDownload): void {
    const i = this.idx(item.bookUrl, item.chapterIndex);
    if (i >= 0) {
      this.rows[i] = item;
    } else {
      this.rows.push(item);
    }
  }

  delete(bookUrl: string, chapterIndex: number): void {
    const i = this.idx(bookUrl, chapterIndex);
    if (i >= 0) {
      this.rows.splice(i, 1);
    }
  }

  deleteForBook(bookUrl: string): void {
    for (let i = this.rows.length - 1; i >= 0; i--) {
      if (this.rows[i].bookUrl === bookUrl) {
        this.rows.splice(i, 1);
      }
    }
  }
}

const fs = new MemFs();
const dao = new FakeDao();
const hasher: Hasher = {
  md5Encode16: (text: string) => createHash("md5").update(text, "utf8").digest("hex").substring(8, 24),
};
const store = new ReadAloudAudioStore({ fs, dao, hasher, now: () => 1700000000000 });

const b1 = "book://ra-one";

function dirOf(bookUrl: string): string {
  return fs.join(fs.filesDir(), fs.join("readAloudAudio", hasher.md5Encode16(bookUrl)));
}

function fileOf(bookUrl: string, name: string): string {
  return fs.join(dirOf(bookUrl), name + ".mp3");
}

function putFile(bookUrl: string, name: string, bytes: number, fill: number): void {
  fs.writeBytes(fileOf(bookUrl, name), new Uint8Array(bytes).fill(fill));
}

function srcFile(name: string, text: string): string {
  const path = fs.join(fs.filesDir(), "src-" + name);
  fs.writeBytes(path, new TextEncoder().encode(text));
  return path;
}

function exists(bookUrl: string, name: string): boolean {
  return fs.exists(fileOf(bookUrl, name));
}

// s1 无声占位判定
putFile(b1, "silent", 2160, 0);
putFile(b1, "normal", 100, 7);
putFile(b1, "zero", 0, 0);
push("s1_silent_placeholder", [
  "null=" + String(store.isSilentPlaceholder(null)),
  "2160=" + String(store.isSilentPlaceholder(fileOf(b1, "silent"))),
  "100=" + String(store.isSilentPlaceholder(fileOf(b1, "normal"))),
  "0=" + String(store.isSilentPlaceholder(fileOf(b1, "zero"))),
]);

// s2 downloadedFile
push("s2_downloaded_file", [
  "nullUrl=" + String(store.downloadedFile(null, "normal") === null),
  "emptyUrl=" + String(store.downloadedFile("", "normal") === null),
  "missing=" + String(store.downloadedFile(b1, "nope") === null),
  "ok=" + String(store.downloadedFile(b1, "normal") !== null),
  "zeroFile=" + String(store.downloadedFile(b1, "zero") === null),
  "silent=" + String(store.downloadedFile(b1, "silent") === null),
]);

// s3 saveFrom
const src1 = srcFile("one", "AUDIO-1");
const srcEmpty = srcFile("empty", "");
push("s3_save_from", [
  "missingSrc=" + String(store.saveFrom(b1, "k1", fs.join(fs.filesDir(), "nope")) === null),
  "emptySrc=" + String(store.saveFrom(b1, "k1", srcEmpty) === null),
]);
const saved = store.saveFrom(b1, "k1", src1);
push("s3_save_from", [
  "saved=" + String(saved !== null) + "|len=" + String(saved === null ? -1 : fs.length(saved)) +
    "|exists=" + String(exists(b1, "k1")),
]);
const src2 = srcFile("two", "AUDIO-2-LONGER");
const again = store.saveFrom(b1, "k1", src2);
push("s3_save_from", [
  "reuse=" + String(again !== null) + "|len=" + String(again === null ? -1 : fs.length(again)),
]);
putFile(b1, "k2", 2160, 0);
const over = store.saveFrom(b1, "k2", src2);
push("s3_save_from", [
  "overSilent=" + String(over !== null) + "|len=" + String(over === null ? -1 : fs.length(over)),
]);

// s4 进度分数
store.beginDownload(b1, 4);
push("s4_fractions", ["init=" + pBrief(store.progress())]);
push("s4_fractions", ["ch0=" + fmtF(chapterFraction(store.progress()))]);
store.updateProgress((p) => ({ ...p, chapterDone: 1, sentenceTotal: 8, sentenceDone: 3 }));
push("s4_fractions", [
  "ch1=" + fmtF(chapterFraction(store.progress())) + "|se3=" + fmtF(sentenceFraction(store.progress())),
]);
store.updateProgress((p) => ({ ...p, chapterDone: 2 }));
push("s4_fractions", ["ch2=" + fmtF(chapterFraction(store.progress()))]);
store.updateProgress((p) => ({ ...p, chapterDone: 4 }));
push("s4_fractions", ["ch4=" + fmtF(chapterFraction(store.progress()))]);
store.beginDownload(b1, 0);
push("s4_fractions", [
  "zeroTotal=" + fmtF(chapterFraction(store.progress())) + "|coerced=" + String(store.progress().chapterTotal),
]);

// s5 beginDownload 重置
store.updateProgress((p) => ({ ...p, failed: 3, currentChapter: "old", sentenceTotal: 9, sentenceDone: 9 }));
store.beginDownload("book://ra-two", 3);
push("s5_begin_resets", [pBrief(store.progress())]);

// s6 原子更新 + 收尾
store.updateProgress((p) => ({ ...p, failed: 2, currentChapter: "第1章" }));
push("s6_update_finish", ["updated=" + pBrief(store.progress())]);
store.finishProgress();
push("s6_update_finish", ["finished=" + pBrief(store.progress())]);

// s7 record + list + 订阅
store.record(b1, 1, "第一章", ["a", "b", "c"]);
const rows7 = store.list(b1);
push("s7_record_list", [
  "size=" + String(rows7.length) + "|files=" + rows7[0].files + "|count=" +
    String(sentenceCountOf(rows7[0])) + "|title=" + rows7[0].title,
]);
push("s7_record_list", ["chapters=" + fmtArr(Array.from(store.downloadedChapters(b1)))]);
push("s7_record_list", ["flow=" + fmtSet(store.flowDownloadedChapters(b1).last())]);

// s8 多章 + 空清单
store.record(b1, 2, "第二章", ["d"]);
store.record(b1, 3, "", []);
const rows8 = store.list(b1);
push("s8_multi_record", [
  "size=" + String(rows8.length) + "|c3count=" + String(sentenceCountOf(rows8[2])) +
    "|c3names=" + fmtNames(rows8[2].files.split(",").filter((n) => n.trim() !== "")),
]);
push("s8_multi_record", ["chapters=" + fmtArr(Array.from(store.downloadedChapters(b1)))]);

// s9 删单章
const sa = srcFile("a", "AAAA");
store.saveFrom(b1, "a", sa);
store.saveFrom(b1, "b", sa);
push("s9_delete_one", ["beforeA=" + String(exists(b1, "a")) + "|beforeB=" + String(exists(b1, "b"))]);
push("s9_delete_one", ["removed=" + String(store.delete(b1, 1))]);
push("s9_delete_one", ["afterA=" + String(exists(b1, "a")) + "|afterB=" + String(exists(b1, "b"))]);
push("s9_delete_one", ["missing=" + String(store.delete(b1, 99))]);

// s10 批量删章
push("s10_delete_chapters", [
  "removed=" + String(store.deleteChapters(b1, [2, 3])) + "|left=" + String(store.list(b1).length),
]);

// s11 整本删
store.record(b1, 5, "第五章", ["e", "f"]);
push("s11_delete_book", [
  "removed=" + String(store.deleteBook(b1)) + "|left=" + String(store.list(b1).length),
]);
push("s11_delete_book", ["unknown=" + String(store.deleteBook("book://none"))]);

// s12 落盘后再取回
const rt = srcFile("rt", "ROUND-TRIP");
const saved12 = store.saveFrom(b1, "rt", rt);
const got12 = store.downloadedFile(b1, "rt");
push("s12_roundtrip", [
  "saved=" + String(saved12 !== null) + "|found=" + String(got12 !== null) +
    "|len=" + String(got12 === null ? -1 : fs.length(got12)),
]);

console.log(JSON.stringify(scenarios));
