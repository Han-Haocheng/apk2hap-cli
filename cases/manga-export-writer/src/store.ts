// MangaExportWriter 的 TS 转写主体（L2c 产物）。
// 语义边界：输入流/输出流/zip 由调用方注入，本文件只保留路径编排、magic 嗅探、字节搬运与错误包装。

export const DEFAULT_BUFFER_SIZE: number = 8192;
export const NO_COMPRESSION: number = 0;

export type ImageStream = {
  read(target: Uint8Array, offset: number, length: number): number;
  mark(readLimit: number): void;
  reset(): void;
  close(): void;
};

export type ByteWriter = {
  write(source: Uint8Array, offset: number, length: number): void;
};

export type OutputSink = ByteWriter & {
  close(): void;
};

export type ZipSink = ByteWriter & {
  setLevel(level: number): void;
  putNextEntry(name: string): void;
  closeEntry(): void;
  close(): void;
};

export type MangaExportPage = {
  chapterNumber: number;
  chapterTitle: string;
  pageNumber: number;
  openStream: () => ImageStream;
};

export type PreparedMangaExportPage = {
  page: MangaExportPage;
  path: string;
};

export class MangaExportPageException extends Error {
  readonly page: MangaExportPage;
  readonly causeMessage: string;

  constructor(page: MangaExportPage, causeMessage: string) {
    super(causeMessage);
    this.name = "MangaExportPageException";
    this.page = page;
    this.causeMessage = causeMessage;
  }
}

// Kotlin 的 CancellationException 在 TS 侧的对应物；由 ensureActive() 抛出。
export class ExportCancelledError extends Error {
  constructor() {
    super("harness cancellation");
    this.name = "ExportCancelledError";
  }
}

let cancelledFlag: boolean = false;

export function setCancelled(value: boolean): void {
  cancelledFlag = value;
}

export function ensureActive(): void {
  if (cancelledFlag) throw new ExportCancelledError();
}

function messageOf(error: Error): string {
  const text: string = error.message;
  return text === undefined || text === null || text.length === 0 ? "none" : text;
}

function padNumber(value: number, width: number): string {
  let text: string = String(value);
  while (text.length < width) text = "0" + text;
  return text;
}

// Kotlin: Regex("[\\p{Cntrl}<>:\"/\\\\|?*]") → 每个控制字符或保留字符替换成一个下划线。
const RESERVED_CHAR: RegExp = /\p{Cc}|[<>:"/\\|?*]/gu;

export function safeName(value: string): string {
  const replaced: string = value.replace(RESERVED_CHAR, "_");
  const limited: string = replaced.length > 100 ? replaced.slice(0, 100) : replaced;
  const trimmed: string = limited.trim();
  let end: number = trimmed.length;
  while (end > 0) {
    const last: string = trimmed.charAt(end - 1);
    if (last === "." || last === " ") {
      end -= 1;
    } else {
      break;
    }
  }
  const result: string = trimmed.slice(0, end);
  return result.trim().length === 0 ? "_" : result;
}

function equalsIgnoreCase(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function hasIgnoringCase(existing: Set<string>, name: string): boolean {
  let found: boolean = false;
  existing.forEach((item: string) => {
    if (equalsIgnoreCase(item, name)) found = true;
  });
  return found;
}

export function uniqueName(base: string, suffix: string, existing: Set<string>): string {
  let name: string = base + suffix;
  let number: number = 1;
  while (hasIgnoringCase(existing, name)) {
    name = base + " (" + String(number) + ")" + suffix;
    number += 1;
  }
  return name;
}

function pathExtension(path: string): string {
  const dot: number = path.lastIndexOf(".");
  return dot < 0 ? path : path.slice(dot + 1);
}

export function imageExtension(input: ImageStream): string {
  const bytes: Uint8Array = new Uint8Array(64);
  let size: number = 0;
  while (size < bytes.length) {
    const count: number = input.read(bytes, size, bytes.length - size);
    if (count < 0) break;
    if (count === 0) throw new Error("Image stream made no progress");
    size += count;
  }
  const matches = (offset: number, signature: number[]): boolean => {
    if (size < offset + signature.length) return false;
    for (let i = 0; i < signature.length; i += 1) {
      if ((bytes[offset + i] & 0xff) !== (signature[i] & 0xff)) return false;
    }
    return true;
  };
  const text = (offset: number, value: string): boolean => {
    const codes: number[] = [];
    for (let i = 0; i < value.length; i += 1) codes.push(value.charCodeAt(i));
    return matches(offset, codes);
  };
  if (matches(0, [0xff, 0xd8, 0xff])) return "jpg";
  if (matches(0, [137, 80, 78, 71, 13, 10, 26, 10])) return "png";
  if (text(0, "GIF87a") || text(0, "GIF89a")) return "gif";
  if (text(0, "RIFF") && text(8, "WEBP")) return "webp";
  if (text(0, "BM")) return "bmp";
  if (text(4, "ftyp")) {
    let avif: boolean = text(8, "avif") || text(8, "avis");
    if (!avif) {
      let offset: number = 16;
      while (offset <= size - 4) {
        if (text(offset, "avif") || text(offset, "avis")) {
          avif = true;
          break;
        }
        offset += 4;
      }
    }
    if (avif) return "avif";
  }
  throw new Error("Unsupported or invalid comic image");
}

function copyStream(input: ImageStream, output: ByteWriter): void {
  const buffer: Uint8Array = new Uint8Array(DEFAULT_BUFFER_SIZE);
  while (true) {
    ensureActive();
    const count: number = input.read(buffer, 0, buffer.length);
    if (count < 0) return;
    if (count > 0) output.write(buffer, 0, count);
  }
}

function copyPage(prepared: PreparedMangaExportPage, write: (input: ImageStream) => void): void {
  ensureActive();
  try {
    const input: ImageStream = prepared.page.openStream();
    try {
      input.mark(64);
      const actual: string = imageExtension(input);
      if (actual !== pathExtension(prepared.path)) {
        throw new Error("Image format changed during export");
      }
      input.reset();
      write(input);
    } finally {
      input.close();
    }
  } catch (error) {
    ensureActive();
    throw new MangaExportPageException(prepared.page, messageOf(error));
  }
}

export function prepare(pages: MangaExportPage[]): PreparedMangaExportPage[] {
  let maxChapter: number = 0;
  let maxPage: number = 0;
  for (const page of pages) {
    if (page.chapterNumber > maxChapter) maxChapter = page.chapterNumber;
    if (page.pageNumber > maxPage) maxPage = page.pageNumber;
  }
  const chapterWidth: number = Math.max(4, String(maxChapter).length);
  const pageWidth: number = Math.max(4, String(maxPage).length);
  const prepared: PreparedMangaExportPage[] = [];
  for (const page of pages) {
    ensureActive();
    try {
      const input: ImageStream = page.openStream();
      const extension: string = imageExtension(input);
      input.close();
      const path: string = padNumber(page.chapterNumber, chapterWidth) + "_" + safeName(page.chapterTitle) +
        "/" + padNumber(page.pageNumber, pageWidth) + "." + extension;
      prepared.push({ page: page, path: path });
    } catch (error) {
      ensureActive();
      throw new MangaExportPageException(page, messageOf(error));
    }
  }
  return prepared;
}

export function writeFolder(
  pages: PreparedMangaExportPage[],
  openOutput: (path: string) => OutputSink,
  onProgress: (done: number, total: number) => void,
): void {
  for (let index = 0; index < pages.length; index += 1) {
    const prepared: PreparedMangaExportPage = pages[index];
    copyPage(prepared, (input: ImageStream) => {
      const sink: OutputSink = openOutput(prepared.path);
      try {
        copyStream(input, sink);
      } finally {
        sink.close();
      }
    });
    onProgress(index + 1, pages.length);
  }
}

export function writeCbz(
  pages: PreparedMangaExportPage[],
  output: ZipSink,
  onProgress: (done: number, total: number) => void,
): void {
  try {
    output.setLevel(NO_COMPRESSION);
    for (let index = 0; index < pages.length; index += 1) {
      const prepared: PreparedMangaExportPage = pages[index];
      copyPage(prepared, (input: ImageStream) => {
        output.putNextEntry(prepared.path);
        copyStream(input, output);
        output.closeEntry();
      });
      onProgress(index + 1, pages.length);
    }
  } finally {
    output.close();
  }
}
