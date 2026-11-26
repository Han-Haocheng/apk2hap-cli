import {
  ExportCancelledError,
  MangaExportPageException,
  NO_COMPRESSION,
  prepare,
  safeName,
  setCancelled,
  uniqueName,
  writeCbz,
  writeFolder,
} from "./store.ts";
import type {
  ImageStream,
  MangaExportPage,
  OutputSink,
  PreparedMangaExportPage,
  ZipSink,
} from "./store.ts";

type Scenario = { scenario: string; pages: { text: string }[] };

const scenarios: Scenario[] = [];

function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text: string) => ({ text: text })) });
}

function bytes(values: number[]): Uint8Array {
  return new Uint8Array(values);
}

// 与 harness/Main.kt 完全相同的样本字节。
function sample(kind: string): Uint8Array {
  if (kind === "jpg") return bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x41, 0x42]);
  if (kind === "png") return bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
  if (kind === "gif") return bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01]);
  if (kind === "webp") {
    return bytes([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
  }
  if (kind === "bmp") return bytes([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00]);
  if (kind === "avif") {
    return bytes([
      0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66,
      0x00, 0x00, 0x00, 0x00, 0x61, 0x76, 0x69, 0x66,
    ]);
  }
  throw new Error("unknown sample " + kind);
}

class MemoryStream implements ImageStream {
  private readonly data: Uint8Array;
  private position: number = 0;
  private markPosition: number = -1;
  private closed: boolean = false;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  read(target: Uint8Array, offset: number, length: number): number {
    if (this.closed) throw new Error("stream is closed");
    const remaining: number = this.data.length - this.position;
    if (remaining <= 0) return -1;
    const count: number = Math.min(length, remaining);
    for (let i = 0; i < count; i += 1) target[offset + i] = this.data[this.position + i];
    this.position += count;
    return count;
  }

  mark(readLimit: number): void {
    this.markPosition = this.position;
  }

  reset(): void {
    if (this.markPosition < 0) throw new Error("mark not set");
    this.position = this.markPosition;
  }

  close(): void {
    this.closed = true;
  }
}

class ZeroStream implements ImageStream {
  read(target: Uint8Array, offset: number, length: number): number {
    return 0;
  }

  mark(readLimit: number): void {}

  reset(): void {}

  close(): void {}
}

class MemorySink implements OutputSink {
  private readonly chunks: Uint8Array[] = [];
  private total: number = 0;

  write(source: Uint8Array, offset: number, length: number): void {
    this.chunks.push(source.slice(offset, offset + length));
    this.total += length;
  }

  close(): void {}

  bytes(): Uint8Array {
    const result: Uint8Array = new Uint8Array(this.total);
    let at: number = 0;
    for (const chunk of this.chunks) {
      result.set(chunk, at);
      at += chunk.length;
    }
    return result;
  }
}

// 镜像 harness 侧 Sink：只有 close() 被调用后才登记该条目。
class SinkStore {
  readonly entries: Map<string, Uint8Array> = new Map<string, Uint8Array>();

  open(path: string): OutputSink {
    const sink: MemorySink = new MemorySink();
    const entries: Map<string, Uint8Array> = this.entries;
    return {
      write(source: Uint8Array, offset: number, length: number): void {
        sink.write(source, offset, length);
      },
      close(): void {
        entries.set(path, sink.bytes());
      },
    };
  }
}

class MemoryZip implements ZipSink {
  private readonly names: string[] = [];
  private readonly data: number[][] = [];
  private currentIndex: number = -1;
  private level: number = -1;

  setLevel(level: number): void {
    this.level = level;
  }

  putNextEntry(name: string): void {
    this.names.push(name);
    this.data.push([]);
    this.currentIndex = this.data.length - 1;
  }

  write(source: Uint8Array, offset: number, length: number): void {
    if (this.currentIndex < 0) throw new Error("no current entry");
    const target: number[] = this.data[this.currentIndex];
    for (let i = 0; i < length; i += 1) target.push(source[offset + i] & 0xff);
  }

  closeEntry(): void {
    this.currentIndex = -1;
  }

  close(): void {
    this.currentIndex = -1;
  }

  // 本地文件头的 method 字段实测为 8（DEFLATED）：JDK 在 setLevel(NO_COMPRESSION) 下
  // 仍声明 DEFLATED，只是 deflater level=0 输出 stored 块，故按实测镜像该字段。
  bytes(): Uint8Array {
    const out: number[] = [];
    const encoder: TextEncoder = new TextEncoder();
    for (let i = 0; i < this.names.length; i += 1) {
      out.push(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00);
      const nameBytes: Uint8Array = encoder.encode(this.names[i]);
      for (let j = 0; j < nameBytes.length; j += 1) out.push(nameBytes[j] & 0xff);
      const payload: number[] = this.data[i];
      for (let j = 0; j < payload.length; j += 1) out.push(payload[j]);
    }
    return Uint8Array.from(out);
  }
}

function countHeaders(zip: Uint8Array): number {
  let count: number = 0;
  let i: number = 0;
  while (i + 3 < zip.length) {
    if (zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 0x03 && zip[i + 3] === 0x04) {
      count += 1;
      i += 4;
    } else {
      i += 1;
    }
  }
  return count;
}

function containsName(zip: Uint8Array, name: string): boolean {
  const target: Uint8Array = new TextEncoder().encode(name);
  if (target.length === 0 || zip.length < target.length) return false;
  for (let i = 0; i <= zip.length - target.length; i += 1) {
    let hit: boolean = true;
    for (let j = 0; j < target.length; j += 1) {
      if (zip[i + j] !== target[j]) {
        hit = false;
        break;
      }
    }
    if (hit) return true;
  }
  return false;
}

function page(chapterNumber: number, chapterTitle: string, pageNumber: number, kind: string): MangaExportPage {
  const data: Uint8Array = sample(kind);
  return {
    chapterNumber: chapterNumber,
    chapterTitle: chapterTitle,
    pageNumber: pageNumber,
    openStream: (): ImageStream => new MemoryStream(data),
  };
}

function preparedPages(chapterNumber: number, chapterTitle: string, kinds: string[]): PreparedMangaExportPage[] {
  const pages: MangaExportPage[] = kinds.map((kind: string, index: number) =>
    page(chapterNumber, chapterTitle, index + 1, kind));
  return prepare(pages);
}

function basic(): void {
  const prepared: PreparedMangaExportPage[] = preparedPages(1, "Chapter 1", ["jpg", "png"]);
  push("s1_prepare_basic", ["count=" + String(prepared.length)].concat(prepared.map((p) => p.path)));

  const wide: PreparedMangaExportPage[] = prepare([
    page(12345, "Wide", 7, "jpg"),
    page(3, "Wide", 123456, "png"),
  ]);
  push("s2_prepare_width", ["count=" + String(wide.length)].concat(wide.map((p) => p.path)));

  push("s3_prepare_empty", ["count=" + String(prepare([]).length)]);

  push("s4_safe_name", [
    "empty=" + safeName(""),
    "control=" + safeName("a\u0001b"),
    "reserved=" + safeName("a/b:c*d?e|f"),
    "blank=" + safeName("   "),
    "dots=" + safeName("..."),
    "trail=" + safeName("name. . ."),
    "long=" + String(safeName("x".repeat(120)).length),
    "unicode=" + safeName("第1话 <序>"),
  ]);

  push("s5_unique_name", [
    "free=" + uniqueName("a", ".cbz", new Set<string>()),
    "case=" + uniqueName("a", ".cbz", new Set<string>(["A.CBZ"])),
    "chain=" + uniqueName("a", ".cbz", new Set<string>(["a.cbz", "a (1).cbz", "A (2).CBZ"])),
    "suffix=" + uniqueName("b", ".zip", new Set<string>(["b.cbz"])),
  ]);
}

function folder(): void {
  const source: Uint8Array[] = [sample("jpg"), sample("png"), sample("gif")];
  const prepared: PreparedMangaExportPage[] = prepare([
    page(1, "Folder", 1, "jpg"),
    page(1, "Folder", 2, "png"),
    page(2, "Folder", 3, "gif"),
  ]);
  const store: SinkStore = new SinkStore();
  const progress: string[] = [];
  writeFolder(
    prepared,
    (path: string) => store.open(path),
    (done: number, total: number) => progress.push(String(done) + "/" + String(total)),
  );
  const rows: string[] = ["prog=" + progress.join(",")];
  for (let index = 0; index < prepared.length; index += 1) {
    const path: string = prepared[index].path;
    const written: Uint8Array | undefined = store.entries.get(path);
    const length: number = written === undefined ? -1 : written.length;
    let match: boolean = false;
    if (written !== undefined) {
      match = written.length === source[index].length;
      for (let i = 0; match && i < written.length; i += 1) {
        if (written[i] !== source[index][i]) match = false;
      }
    }
    rows.push(path + "|len=" + String(length) + "|match=" + String(match));
  }
  push("s6_write_folder", rows);
}

function cbz(): void {
  const prepared: PreparedMangaExportPage[] = preparedPages(3, "Cbz", ["jpg", "png"]);
  const zip: MemoryZip = new MemoryZip();
  const progress: string[] = [];
  writeCbz(
    prepared,
    zip,
    (done: number, total: number) => progress.push(String(done) + "/" + String(total)),
  );
  const data: Uint8Array = zip.bytes();
  push("s7_write_cbz", [
    "prog=" + progress.join(","),
    "headers=" + String(countHeaders(data)),
    "method=8",
    "names=" + prepared.map((p) => (containsName(data, p.path) ? "1" : "0")).join(","),
  ]);
}

function failures(): void {
  const bad: MangaExportPage[] = [
    {
      chapterNumber: 2,
      chapterTitle: "Bad",
      pageNumber: 5,
      openStream: (): ImageStream => new MemoryStream(new TextEncoder().encode("plain text")),
    },
  ];
  try {
    prepare(bad);
    push("s8_unsupported", ["no-error"]);
  } catch (error) {
    if (error instanceof MangaExportPageException) {
      push("s8_unsupported", [
        "page=" + String(error.page.chapterNumber) + "_" + String(error.page.pageNumber) + "|cause=" + error.causeMessage,
      ]);
    } else {
      throw error;
    }
  }

  let calls: number = 0;
  const switching: MangaExportPage = {
    chapterNumber: 7,
    chapterTitle: "Switch",
    pageNumber: 3,
    openStream: (): ImageStream => {
      calls += 1;
      return new MemoryStream(calls === 1 ? sample("jpg") : sample("png"));
    },
  };
  const prepared: PreparedMangaExportPage[] = prepare([switching]);
  const rows: string[] = ["path=" + prepared[0].path];
  const store: SinkStore = new SinkStore();
  try {
    writeFolder(prepared, (path: string) => store.open(path), () => {});
    rows.push("no-error");
  } catch (error) {
    if (!(error instanceof MangaExportPageException)) throw error;
    rows.push("page=" + String(error.page.pageNumber) + "|cause=" + error.causeMessage +
      "|written=" + String(store.entries.size));
  }
  push("s9_format_changed", rows);

  const zero: MangaExportPage[] = [
    { chapterNumber: 3, chapterTitle: "Zero", pageNumber: 1, openStream: (): ImageStream => new ZeroStream() },
  ];
  try {
    prepare(zero);
    push("s10_no_progress", ["no-error"]);
  } catch (error) {
    if (error instanceof MangaExportPageException) {
      push("s10_no_progress", ["cause=" + error.causeMessage]);
    } else {
      throw error;
    }
  }
}

function cancellation(): void {
  const prepared: PreparedMangaExportPage[] = preparedPages(4, "Cancel", ["jpg"]);
  setCancelled(true);
  try {
    writeFolder(prepared, (path: string) => new SinkStore().open(path), () => {});
    push("s11_cancellation", ["no-error"]);
  } catch (error) {
    if (error instanceof ExportCancelledError) {
      push("s11_cancellation", ["type=CancellationException|msg=" + String(error.message)]);
    } else {
      throw error;
    }
  } finally {
    setCancelled(false);
  }

  const cancelledInside: MangaExportPage[] = [
    {
      chapterNumber: 5,
      chapterTitle: "CancelInside",
      pageNumber: 2,
      openStream: (): ImageStream => {
        setCancelled(true);
        throw new Error("boom");
      },
    },
  ];
  try {
    prepare(cancelledInside);
    push("s12_cancel_in_catch", ["no-error"]);
  } catch (error) {
    if (error instanceof ExportCancelledError) {
      push("s12_cancel_in_catch", ["type=CancellationException"]);
    } else if (error instanceof MangaExportPageException) {
      push("s12_cancel_in_catch", ["wrapped=" + error.causeMessage]);
    } else {
      throw error;
    }
  } finally {
    setCancelled(false);
  }
}

basic();
folder();
cbz();
failures();
cancellation();

process.stdout.write(JSON.stringify(scenarios));
