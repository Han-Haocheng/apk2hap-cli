// 转写自 .refs/b2/whole-book-page-coordinator/closure-min（7 文件 / 971 行）：
//   ChapterPageEstimator.kt、HeuristicPageEstimator.kt、PageEstimateConfig.kt、PageEstimateMetrics.kt、
//   WholeBookPageIndex.kt、ExactChapterPageCountStore.kt、WholeBookPageCoordinator.kt
// 边界替身（与 stubs/ 一一对应）：kotlinx.coroutines、appDb/DAO、ExactChapterPageCountEntity、
//   PageEstimateCalibration(Store)。替身语义见 README「证据边界」。
//
// 数值纪律：Kotlin Float 一律用 Math.fround 逐步折叠；Kotlin Long 用 bigint + BigInt.asIntN(64, …)。

function f32(value: number): number {
  return Math.fround(value);
}

// ---------------------------------------------------------------------------
// 替身：kotlinx.coroutines（同步执行，等价于 stubs/kotlinx_coroutines.kt）
// ---------------------------------------------------------------------------

export class CoroutineScope {
  readonly name: string;

  constructor(name: string = "Default") {
    this.name = name;
  }
}

export class Job {
  isActive: boolean = true;
  private completed: boolean = false;
  private handler: (() => void) | null = null;

  cancel(): void {
    this.completed = true;
    this.isActive = false;
    this.handler = null;
  }

  invokeOnCompletion(handler: () => void): void {
    if (this.completed) handler();
    else this.handler = handler;
  }

  complete(): void {
    if (this.completed) return;
    this.completed = true;
    this.isActive = false;
    const handler = this.handler;
    this.handler = null;
    if (handler !== null) handler();
  }
}

export function launch(block: () => void): Job {
  const job = new Job();
  block();
  job.complete();
  return job;
}

export class CompletableDeferred<T> {
  private completed: boolean = false;
  private stored: T | undefined = undefined;

  constructor(value?: T) {
    if (value !== undefined) {
      this.completed = true;
      this.stored = value;
    }
  }

  complete(value: T): boolean {
    if (this.completed) return false;
    this.completed = true;
    this.stored = value;
    return true;
  }

  isCompleted(): boolean {
    return this.completed;
  }

  await(): T {
    if (!this.completed) throw new Error("stub CompletableDeferred.await() called before complete()");
    return this.stored!;
  }
}

// ---------------------------------------------------------------------------
// ChapterPageEstimator / ChapterPageEstimateInput
// ---------------------------------------------------------------------------

export interface ChapterPageEstimateInput {
  readerType: number;
  titleLength: number;
  includeTitle: boolean;
  contentLength: number;
  textSizePx: number;
  textHeightPx: number;
  lineSpacingPx: number;
  paragraphSpacingPx: number;
  titleTextSizePx: number;
  titleTextHeightPx: number;
  titleLineSpacingPx: number;
  titleTopSpacingPx: number;
  titleBottomSpacingPx: number;
  endPaddingPx: number;
  contentWidthPx: number;
  contentHeightPx: number;
}

export interface ChapterPageEstimator {
  estimate(input: ChapterPageEstimateInput): number;
}

export class HeuristicPageEstimator implements ChapterPageEstimator {
  private readonly capacityScale: number;

  constructor(capacityScale: number = 0.82) {
    this.capacityScale = f32(capacityScale);
  }

  estimate(input: ChapterPageEstimateInput): number {
    const glyphWidth = f32(input.textSizePx * f32(0.95));
    const lineHeight = f32(input.textHeightPx + input.lineSpacingPx);
    const charsPerLine = f32(input.contentWidthPx / Math.max(glyphWidth, 1));
    const linesPerPage = f32(input.contentHeightPx / Math.max(lineHeight, 1));
    const capacity = f32(f32(f32(charsPerLine * linesPerPage) * this.capacityScale) * this.paragraphLoss(input));
    const bodyPageFraction = f32(Math.max(input.contentLength, 0) / Math.max(capacity, 1));
    const titlePageFraction = f32(this.titleHeight(input) / input.contentHeightPx);
    const endPaddingPageFraction = f32(input.endPaddingPx / input.contentHeightPx);
    return f32(f32(bodyPageFraction + titlePageFraction) + endPaddingPageFraction);
  }

  private titleHeight(input: ChapterPageEstimateInput): number {
    if (!input.includeTitle) return 0;
    const titleGlyphWidth = f32(input.titleTextSizePx * f32(0.95));
    const titleCharsPerLine = f32(input.contentWidthPx / Math.max(titleGlyphWidth, 1));
    const titleLineCount = Math.max(1, Math.ceil(f32(input.titleLength / Math.max(titleCharsPerLine, 1))));
    const titleLineHeight = f32(input.titleTextHeightPx + input.titleLineSpacingPx);
    return f32(f32(input.titleTopSpacingPx + f32(titleLineCount * Math.max(titleLineHeight, 1))) + input.titleBottomSpacingPx);
  }

  private paragraphLoss(input: ChapterPageEstimateInput): number {
    const ratio = f32(input.paragraphSpacingPx / Math.max(f32(input.textHeightPx + input.lineSpacingPx), 1));
    const loss = f32(1 - f32(ratio * f32(0.08)));
    return Math.min(Math.max(loss, 0.7), 1);
  }
}

// ---------------------------------------------------------------------------
// PageEstimateConfig.kt：稳定哈希 + 章节长度信息 + 内容哈希
// ---------------------------------------------------------------------------

const FNV_OFFSET_BASIS = -3750763034362895579n;
const FNV_PRIME = 1099511628211n;
const TEXT_ENGINE_VERSION = 15;
const PREFIX_LENGTH = 1024;

function floatToRawBits(value: number): number {
  const buffer = new ArrayBuffer(4);
  const view = new DataView(buffer);
  view.setFloat32(0, value, false);
  return view.getUint32(0, false) | 0;
}

function utf8Bytes(value: string): number[] {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index++) {
    let code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
}

export class StablePageHash {
  private current: bigint = FNV_OFFSET_BASIS;

  get value(): bigint {
    return this.current;
  }

  addBoolean(value: boolean): void {
    this.addInt(value ? 1 : 0);
  }

  addFloat(value: number): void {
    this.addInt(floatToRawBits(f32(value)));
  }

  addInt(value: number): void {
    const unsigned = BigInt(value >>> 0);
    for (let index = 0; index < 4; index++) {
      this.mix(Number((unsigned >> BigInt(index * 8)) & 0xffn));
    }
  }

  addLong(value: bigint): void {
    const unsigned = BigInt.asUintN(64, value);
    for (let index = 0; index < 8; index++) {
      this.mix(Number((unsigned >> BigInt(index * 8)) & 0xffn));
    }
  }

  addString(value: string): void {
    for (const byte of utf8Bytes(value)) this.mix(byte);
    this.mix(0xff);
  }

  private mix(byte: number): void {
    this.current = BigInt.asIntN(64, (this.current ^ BigInt(byte)) * FNV_PRIME);
  }
}

export interface PageEstimateConfigOptions {
  readerType: number;
  textSizePx: number;
  textHeightPx: number;
  lineSpacingPx: number;
  paragraphSpacingPx: number;
  titleTextSizePx: number;
  titleTextHeightPx: number;
  titleLineSpacingPx: number;
  titleTopSpacingPx: number;
  titleBottomSpacingPx: number;
  endPaddingPx: number;
  contentWidthPx: number;
  contentHeightPx: number;
  fontKey?: string;
  titleFontKey?: string;
  letterSpacing?: number;
  paragraphIndent?: string;
  titleMode?: number;
  doublePage?: boolean;
  useZhLayout?: boolean;
  textFullJustify?: boolean;
  imageLayoutKey?: string;
  contentKey?: string;
  textEngineVersion?: number;
  titleLayoutKey?: string;
  adaptSpecialStyle?: boolean;
}

export class PageEstimateConfig {
  readonly readerType: number;
  readonly textSizePx: number;
  readonly textHeightPx: number;
  readonly lineSpacingPx: number;
  readonly paragraphSpacingPx: number;
  readonly titleTextSizePx: number;
  readonly titleTextHeightPx: number;
  readonly titleLineSpacingPx: number;
  readonly titleTopSpacingPx: number;
  readonly titleBottomSpacingPx: number;
  readonly endPaddingPx: number;
  readonly contentWidthPx: number;
  readonly contentHeightPx: number;
  readonly fontKey: string;
  readonly titleFontKey: string;
  readonly letterSpacing: number;
  readonly paragraphIndent: string;
  readonly titleMode: number;
  readonly doublePage: boolean;
  readonly useZhLayout: boolean;
  readonly textFullJustify: boolean;
  readonly imageLayoutKey: string;
  readonly contentKey: string;
  readonly textEngineVersion: number;
  readonly titleLayoutKey: string;
  readonly adaptSpecialStyle: boolean;

  constructor(options: PageEstimateConfigOptions) {
    this.readerType = options.readerType;
    this.textSizePx = f32(options.textSizePx);
    this.textHeightPx = f32(options.textHeightPx);
    this.lineSpacingPx = f32(options.lineSpacingPx);
    this.paragraphSpacingPx = f32(options.paragraphSpacingPx);
    this.titleTextSizePx = f32(options.titleTextSizePx);
    this.titleTextHeightPx = f32(options.titleTextHeightPx);
    this.titleLineSpacingPx = f32(options.titleLineSpacingPx);
    this.titleTopSpacingPx = f32(options.titleTopSpacingPx);
    this.titleBottomSpacingPx = f32(options.titleBottomSpacingPx);
    this.endPaddingPx = f32(options.endPaddingPx);
    this.contentWidthPx = options.contentWidthPx;
    this.contentHeightPx = options.contentHeightPx;
    this.fontKey = options.fontKey === undefined ? "" : options.fontKey;
    this.titleFontKey = options.titleFontKey === undefined ? "" : options.titleFontKey;
    this.letterSpacing = f32(options.letterSpacing === undefined ? 0 : options.letterSpacing);
    this.paragraphIndent = options.paragraphIndent === undefined ? "" : options.paragraphIndent;
    this.titleMode = options.titleMode === undefined ? 0 : options.titleMode;
    this.doublePage = options.doublePage === undefined ? false : options.doublePage;
    this.useZhLayout = options.useZhLayout === undefined ? false : options.useZhLayout;
    this.textFullJustify = options.textFullJustify === undefined ? false : options.textFullJustify;
    this.imageLayoutKey = options.imageLayoutKey === undefined ? "" : options.imageLayoutKey;
    this.contentKey = options.contentKey === undefined ? "" : options.contentKey;
    this.textEngineVersion = options.textEngineVersion === undefined ? TEXT_ENGINE_VERSION : options.textEngineVersion;
    this.titleLayoutKey = options.titleLayoutKey === undefined ? "" : options.titleLayoutKey;
    this.adaptSpecialStyle = options.adaptSpecialStyle === undefined ? true : options.adaptSpecialStyle;
    if (!(this.contentWidthPx > 0)) throw new Error("require(contentWidthPx > 0)");
    if (!(this.contentHeightPx > 0)) throw new Error("require(contentHeightPx > 0)");
  }

  get layoutSignature(): bigint {
    return this.stableHash(true);
  }

  get calibrationBucket(): bigint {
    return this.stableHash(false);
  }

  private stableHash(includeContentKey: boolean): bigint {
    const hash = new StablePageHash();
    hash.addInt(this.readerType);
    hash.addFloat(this.textSizePx);
    hash.addFloat(this.textHeightPx);
    hash.addFloat(this.lineSpacingPx);
    hash.addFloat(this.paragraphSpacingPx);
    hash.addFloat(this.titleTextSizePx);
    hash.addFloat(this.titleTextHeightPx);
    hash.addFloat(this.titleLineSpacingPx);
    hash.addFloat(this.titleTopSpacingPx);
    hash.addFloat(this.titleBottomSpacingPx);
    hash.addFloat(this.endPaddingPx);
    hash.addInt(this.contentWidthPx);
    hash.addInt(this.contentHeightPx);
    hash.addString(this.fontKey);
    hash.addString(this.titleFontKey);
    hash.addFloat(this.letterSpacing);
    hash.addString(this.paragraphIndent);
    hash.addInt(this.titleMode);
    hash.addBoolean(this.doublePage);
    hash.addBoolean(this.useZhLayout);
    hash.addBoolean(this.textFullJustify);
    hash.addString(this.imageLayoutKey);
    hash.addInt(this.textEngineVersion);
    hash.addString(this.titleLayoutKey);
    hash.addBoolean(this.adaptSpecialStyle);
    if (includeContentKey) hash.addString(this.contentKey);
    return hash.value;
  }
}

export interface ChapterLengthInfoPatch {
  chapterIndex?: number;
  chapterId?: string;
  titleLength?: number;
  includeTitle?: boolean;
  contentLength?: number | null;
  contentHash?: bigint | null;
}

export class ChapterLengthInfo {
  readonly chapterIndex: number;
  readonly chapterId: string;
  readonly titleLength: number;
  readonly includeTitle: boolean;
  readonly contentLength: number | null;
  readonly contentHash: bigint | null;

  constructor(
    chapterIndex: number,
    chapterId: string,
    titleLength: number,
    includeTitle: boolean = true,
    contentLength: number | null = null,
    contentHash: bigint | null = null,
  ) {
    this.chapterIndex = chapterIndex;
    this.chapterId = chapterId;
    this.titleLength = titleLength;
    this.includeTitle = includeTitle;
    this.contentLength = contentLength;
    this.contentHash = contentHash;
  }

  copy(patch: ChapterLengthInfoPatch): ChapterLengthInfo {
    return new ChapterLengthInfo(
      patch.chapterIndex === undefined ? this.chapterIndex : patch.chapterIndex,
      patch.chapterId === undefined ? this.chapterId : patch.chapterId,
      patch.titleLength === undefined ? this.titleLength : patch.titleLength,
      patch.includeTitle === undefined ? this.includeTitle : patch.includeTitle,
      patch.contentLength === undefined ? this.contentLength : patch.contentLength,
      patch.contentHash === undefined ? this.contentHash : patch.contentHash,
    );
  }
}

export function toInput(
  chapter: ChapterLengthInfo,
  config: PageEstimateConfig,
  fallbackContentLength: number,
): ChapterPageEstimateInput {
  return {
    readerType: config.readerType,
    titleLength: chapter.titleLength,
    includeTitle: chapter.includeTitle,
    contentLength: chapter.contentLength === null ? fallbackContentLength : chapter.contentLength,
    textSizePx: config.textSizePx,
    textHeightPx: config.textHeightPx,
    lineSpacingPx: config.lineSpacingPx,
    paragraphSpacingPx: config.paragraphSpacingPx,
    titleTextSizePx: config.titleTextSizePx,
    titleTextHeightPx: config.titleTextHeightPx,
    titleLineSpacingPx: config.titleLineSpacingPx,
    titleTopSpacingPx: config.titleTopSpacingPx,
    titleBottomSpacingPx: config.titleBottomSpacingPx,
    endPaddingPx: config.endPaddingPx,
    contentWidthPx: config.contentWidthPx,
    contentHeightPx: config.contentHeightPx,
  };
}

export class ChapterContentHasher {
  static fromContent(content: string): bigint {
    return ChapterContentHasher.fromLengthAndPrefix(content.length, content.slice(0, PREFIX_LENGTH));
  }

  static fromLengthAndPrefix(contentLength: number, prefix: string): bigint {
    const hash = new StablePageHash();
    hash.addInt(contentLength);
    hash.addString(prefix.slice(0, PREFIX_LENGTH));
    return hash.value;
  }

  static fromLocalOffsets(start: bigint | null, end: bigint | null): bigint | null {
    if (start === null || end === null || end <= start) return null;
    const hash = new StablePageHash();
    hash.addLong(start);
    hash.addLong(end);
    return hash.value;
  }
}

// ---------------------------------------------------------------------------
// PageEstimateMetrics.kt
// ---------------------------------------------------------------------------

export interface PageEstimateMetric {
  readonly generation: bigint;
  readonly layoutSignature: bigint;
}

export class EstimateCompleted implements PageEstimateMetric {
  readonly generation: bigint;
  readonly layoutSignature: bigint;
  readonly calibration: PageEstimateCalibration;
  readonly chapterCount: number;
  readonly knownLengthCount: number;
  readonly totalPages: number;
  readonly durationMillis: number;

  constructor(
    generation: bigint,
    layoutSignature: bigint,
    calibration: PageEstimateCalibration,
    chapterCount: number,
    knownLengthCount: number,
    totalPages: number,
    durationMillis: number,
  ) {
    this.generation = generation;
    this.layoutSignature = layoutSignature;
    this.calibration = calibration;
    this.chapterCount = chapterCount;
    this.knownLengthCount = knownLengthCount;
    this.totalPages = totalPages;
    this.durationMillis = durationMillis;
  }
}

export class ChapterCorrected implements PageEstimateMetric {
  readonly generation: bigint;
  readonly layoutSignature: bigint;
  readonly chapterId: string;
  readonly chapterIndex: number;
  readonly contentLength: number;
  readonly rawEstimate: number;
  readonly estimatedPages: number;
  readonly realPages: number;
  readonly absoluteError: number;
  readonly relativeError: number;
  readonly calibrationBefore: PageEstimateCalibration;
  readonly calibrationAfter: PageEstimateCalibration;

  constructor(
    generation: bigint,
    layoutSignature: bigint,
    chapterId: string,
    chapterIndex: number,
    contentLength: number,
    rawEstimate: number,
    estimatedPages: number,
    realPages: number,
    absoluteError: number,
    relativeError: number,
    calibrationBefore: PageEstimateCalibration,
    calibrationAfter: PageEstimateCalibration,
  ) {
    this.generation = generation;
    this.layoutSignature = layoutSignature;
    this.chapterId = chapterId;
    this.chapterIndex = chapterIndex;
    this.contentLength = contentLength;
    this.rawEstimate = rawEstimate;
    this.estimatedPages = estimatedPages;
    this.realPages = realPages;
    this.absoluteError = absoluteError;
    this.relativeError = relativeError;
    this.calibrationBefore = calibrationBefore;
    this.calibrationAfter = calibrationAfter;
  }
}

export interface PageEstimateMetrics {
  record(metric: PageEstimateMetric): void;
}

export class NonePageEstimateMetrics implements PageEstimateMetrics {
  record(metric: PageEstimateMetric): void {
  }
}

class TimedPageEstimateMetric {
  readonly recordedAt: number;
  readonly metric: PageEstimateMetric;

  constructor(recordedAt: number, metric: PageEstimateMetric) {
    this.recordedAt = recordedAt;
    this.metric = metric;
  }
}

/** 诊断导出器：进程内最多 200 条，不落盘（导出文本格式未纳入 golden，见 README）。 */
export class LocalPageEstimateMetrics implements PageEstimateMetrics {
  private static readonly MAX_ENTRIES = 200;
  private static readonly entries: TimedPageEstimateMetric[] = [];

  record(metric: PageEstimateMetric): void {
    if (LocalPageEstimateMetrics.entries.length === LocalPageEstimateMetrics.MAX_ENTRIES) {
      LocalPageEstimateMetrics.entries.shift();
    }
    LocalPageEstimateMetrics.entries.push(new TimedPageEstimateMetric(0, metric));
  }

  size(): number {
    return LocalPageEstimateMetrics.entries.length;
  }

  clear(): void {
    LocalPageEstimateMetrics.entries.length = 0;
  }

  export(): string {
    const lines: string[] = [];
    lines.push("Legado whole-book page diagnostics");
    lines.push("localOnly=true\tentryCount=" + String(LocalPageEstimateMetrics.entries.length));
    lines.push("time\ttype\tgeneration\testimator\tlayoutSignature\tdetails");
    for (const entry of LocalPageEstimateMetrics.entries) {
      const metric = entry.metric;
      const kind = metric instanceof EstimateCompleted ? "estimate" : "correction";
      lines.push(
        String(entry.recordedAt) + "\t" + kind + "\t" + String(metric.generation) + "\t" +
          BigInt.asUintN(64, metric.layoutSignature).toString(16) + "\t" + details(metric),
      );
    }
    return lines.join("\n") + "\n";
  }
}

function details(metric: PageEstimateMetric): string {
  if (metric instanceof EstimateCompleted) {
    return "chapters=" + String(metric.chapterCount) +
      ",knownLengths=" + String(metric.knownLengthCount) +
      ",totalPages=" + String(metric.totalPages) +
      ",durationMs=" + String(metric.durationMillis) +
      ",slope=" + String(metric.calibration.slope) +
      ",intercept=" + String(metric.calibration.intercept) +
      ",samples=" + String(metric.calibration.sampleCount) +
      ",fitted=" + String(metric.calibration.fitted);
  }
  if (metric instanceof ChapterCorrected) {
    return "chapterIndex=" + String(metric.chapterIndex) +
      ",contentLength=" + String(metric.contentLength) +
      ",rawEstimate=" + String(metric.rawEstimate) +
      ",estimatedPages=" + String(metric.estimatedPages) +
      ",realPages=" + String(metric.realPages) +
      ",absoluteError=" + String(metric.absoluteError) +
      ",relativeError=" + String(metric.relativeError) +
      ",slopeBefore=" + String(metric.calibrationBefore.slope) +
      ",slopeAfter=" + String(metric.calibrationAfter.slope) +
      ",samplesAfter=" + String(metric.calibrationAfter.sampleCount);
  }
  return "";
}

// ---------------------------------------------------------------------------
// WholeBookPageIndex.kt
// ---------------------------------------------------------------------------

export class WholeBookPageState {
  readonly currentPage: number;
  readonly totalPages: number;
  readonly chapterPage: number;
  readonly chapterPageCount: number;
  readonly currentChapterExact: boolean;
  readonly allPreviousChaptersExact: boolean;
  readonly estimated: boolean;

  constructor(
    currentPage: number,
    totalPages: number,
    chapterPage: number,
    chapterPageCount: number,
    currentChapterExact: boolean,
    allPreviousChaptersExact: boolean,
    estimated: boolean,
  ) {
    this.currentPage = currentPage;
    this.totalPages = totalPages;
    this.chapterPage = chapterPage;
    this.chapterPageCount = chapterPageCount;
    this.currentChapterExact = currentChapterExact;
    this.allPreviousChaptersExact = allPreviousChaptersExact;
    this.estimated = estimated;
  }
}

export class WholeBookPageIndex {
  private readonly chapterCount: number;
  private cumulativePages: Int32Array | null = null;
  private readonly exactFlags: boolean[];
  private exactChapterCount: number = 0;
  private firstInexactIndex: number = 0;

  constructor(chapterCount: number) {
    this.chapterCount = chapterCount;
    this.exactFlags = new Array<boolean>(chapterCount).fill(false);
  }

  isInitialized(): boolean {
    return this.cumulativePages !== null;
  }

  initialize(pageCounts: Int32Array, exactChapters: Set<number> = new Set<number>()): void {
    if (pageCounts.length !== this.chapterCount) throw new Error("require(pageCounts.size == chapterCount)");
    let total = 0;
    const pages = new Int32Array(this.chapterCount);
    for (let index = 0; index < this.chapterCount; index++) {
      total += Math.max(1, pageCounts[index]);
      pages[index] = total;
    }
    this.cumulativePages = pages;
    this.exactFlags.fill(false);
    this.exactChapterCount = 0;
    for (const index of exactChapters) {
      if (index >= 0 && index < this.exactFlags.length && !this.exactFlags[index]) {
        this.exactFlags[index] = true;
        this.exactChapterCount += 1;
      }
    }
    this.firstInexactIndex = 0;
    this.advanceFirstInexactIndex();
  }

  correct(chapterIndex: number, realPageCount: number): boolean {
    const pages = this.cumulativePages;
    if (pages === null) return false;
    if (chapterIndex < 0 || chapterIndex >= pages.length) return false;

    const pageOffset = chapterIndex === 0 ? 0 : pages[chapterIndex - 1];
    const oldPageCount = pages[chapterIndex] - pageOffset;
    const correctedPageCount = Math.max(1, realPageCount);
    const delta = correctedPageCount - oldPageCount;
    const becameExact = !this.exactFlags[chapterIndex];
    if (becameExact) {
      this.exactFlags[chapterIndex] = true;
      this.exactChapterCount += 1;
      if (chapterIndex === this.firstInexactIndex) this.advanceFirstInexactIndex();
    }
    if (delta !== 0) {
      for (let index = chapterIndex; index < pages.length; index++) pages[index] += delta;
    }
    return becameExact || delta !== 0;
  }

  updateEstimatedPageCount(chapterIndex: number, estimatedPageCount: number): boolean {
    const pages = this.cumulativePages;
    if (pages === null) return false;
    if (chapterIndex < 0 || chapterIndex >= pages.length || this.exactFlags[chapterIndex]) return false;

    const pageOffset = chapterIndex === 0 ? 0 : pages[chapterIndex - 1];
    const oldPageCount = pages[chapterIndex] - pageOffset;
    const delta = Math.max(1, estimatedPageCount) - oldPageCount;
    if (delta === 0) return false;

    for (let index = chapterIndex; index < pages.length; index++) pages[index] += delta;
    return true;
  }

  invalidateExact(chapterIndex: number, estimatedPageCount: number): boolean {
    const pages = this.cumulativePages;
    if (pages === null) return false;
    if (chapterIndex < 0 || chapterIndex >= pages.length || !this.exactFlags[chapterIndex]) return false;

    this.exactFlags[chapterIndex] = false;
    this.exactChapterCount -= 1;
    this.firstInexactIndex = Math.min(this.firstInexactIndex, chapterIndex);

    const pageOffset = chapterIndex === 0 ? 0 : pages[chapterIndex - 1];
    const oldPageCount = pages[chapterIndex] - pageOffset;
    const delta = Math.max(1, estimatedPageCount) - oldPageCount;
    if (delta !== 0) {
      for (let index = chapterIndex; index < pages.length; index++) pages[index] += delta;
    }
    return true;
  }

  getChapterPageCount(chapterIndex: number): number | null {
    const pages = this.cumulativePages;
    if (pages === null) return null;
    if (chapterIndex < 0 || chapterIndex >= pages.length) return null;
    const pageOffset = chapterIndex === 0 ? 0 : pages[chapterIndex - 1];
    return pages[chapterIndex] - pageOffset;
  }

  isExact(chapterIndex: number): boolean {
    return chapterIndex >= 0 && chapterIndex < this.exactFlags.length && this.exactFlags[chapterIndex];
  }

  getState(chapterIndex: number, localPageIndex: number): WholeBookPageState | null {
    const pages = this.cumulativePages;
    if (pages === null) return null;
    if (chapterIndex < 0 || chapterIndex >= pages.length) return null;
    const pageOffset = chapterIndex === 0 ? 0 : pages[chapterIndex - 1];
    const chapterPageCount = pages[chapterIndex] - pageOffset;
    if (pages.length === 0) return null;
    const totalPages = pages[pages.length - 1];
    return new WholeBookPageState(
      Math.min(pageOffset + Math.max(localPageIndex, 0) + 1, totalPages),
      totalPages,
      Math.max(localPageIndex, 0) + 1,
      chapterPageCount,
      this.exactFlags[chapterIndex],
      chapterIndex <= this.firstInexactIndex,
      this.exactChapterCount < this.chapterCount,
    );
  }

  private advanceFirstInexactIndex(): void {
    while (this.firstInexactIndex < this.chapterCount && this.exactFlags[this.firstInexactIndex]) {
      this.firstInexactIndex += 1;
    }
  }
}

// ---------------------------------------------------------------------------
// ExactChapterPageCountStore.kt + 边界替身（appDb / DAO / Entity）
// ---------------------------------------------------------------------------

export class ExactChapterPageCountEntity {
  readonly bookId: string;
  readonly chapterId: string;
  readonly chapterIndex: number;
  readonly contentHash: bigint;
  readonly layoutSignature: bigint;
  readonly engineVersion: number;
  readonly pageCount: number;
  readonly updatedAt: number;

  constructor(
    bookId: string,
    chapterId: string,
    chapterIndex: number,
    contentHash: bigint,
    layoutSignature: bigint,
    engineVersion: number,
    pageCount: number,
    updatedAt: number,
  ) {
    this.bookId = bookId;
    this.chapterId = chapterId;
    this.chapterIndex = chapterIndex;
    this.contentHash = contentHash;
    this.layoutSignature = layoutSignature;
    this.engineVersion = engineVersion;
    this.pageCount = pageCount;
    this.updatedAt = updatedAt;
  }
}

export class ExactChapterPageCount {
  readonly bookId: string;
  readonly chapterId: string;
  readonly chapterIndex: number;
  readonly contentHash: bigint;
  readonly layoutSignature: bigint;
  readonly engineVersion: number;
  readonly pageCount: number;
  readonly updatedAt: number;

  constructor(
    bookId: string,
    chapterId: string,
    chapterIndex: number,
    contentHash: bigint,
    layoutSignature: bigint,
    engineVersion: number,
    pageCount: number,
    updatedAt: number,
  ) {
    this.bookId = bookId;
    this.chapterId = chapterId;
    this.chapterIndex = chapterIndex;
    this.contentHash = contentHash;
    this.layoutSignature = layoutSignature;
    this.engineVersion = engineVersion;
    this.pageCount = pageCount;
    this.updatedAt = updatedAt;
  }
}

export interface ExactChapterPageCountDao {
  getByLayout(bookId: string, layoutSignature: bigint, engineVersion: number): ExactChapterPageCountEntity[];
  upsert(entity: ExactChapterPageCountEntity): void;
  deleteChapter(bookId: string, chapterId: string): void;
}

export class InMemoryExactChapterPageCountDao implements ExactChapterPageCountDao {
  readonly rows: ExactChapterPageCountEntity[] = [];
  readonly deletedChapterIds: string[] = [];

  getByLayout(bookId: string, layoutSignature: bigint, engineVersion: number): ExactChapterPageCountEntity[] {
    return this.rows.filter((row) =>
      row.bookId === bookId && row.layoutSignature === layoutSignature && row.engineVersion === engineVersion
    );
  }

  upsert(entity: ExactChapterPageCountEntity): void {
    for (let index = this.rows.length - 1; index >= 0; index--) {
      const row = this.rows[index];
      if (row.bookId === entity.bookId && row.chapterId === entity.chapterId &&
        row.layoutSignature === entity.layoutSignature) {
        this.rows.splice(index, 1);
      }
    }
    this.rows.push(entity);
  }

  deleteChapter(bookId: string, chapterId: string): void {
    this.deletedChapterIds.push(chapterId);
    for (let index = this.rows.length - 1; index >= 0; index--) {
      const row = this.rows[index];
      if (row.bookId === bookId && row.chapterId === chapterId) this.rows.splice(index, 1);
    }
  }
}

export class AppDb {
  exactChapterPageCountDao: ExactChapterPageCountDao = new InMemoryExactChapterPageCountDao();
}

export const appDb: AppDb = new AppDb();

export interface ExactChapterPageCountStore {
  load(bookId: string, layoutSignature: bigint, engineVersion: number): ExactChapterPageCount[];
  save(value: ExactChapterPageCount): void;
  deleteChapter(bookId: string, chapterId: string): void;
}

export class NoneExactChapterPageCountStore implements ExactChapterPageCountStore {
  load(bookId: string, layoutSignature: bigint, engineVersion: number): ExactChapterPageCount[] {
    return [];
  }

  save(value: ExactChapterPageCount): void {
  }

  deleteChapter(bookId: string, chapterId: string): void {
  }
}

export class RoomExactChapterPageCountStore implements ExactChapterPageCountStore {
  load(bookId: string, layoutSignature: bigint, engineVersion: number): ExactChapterPageCount[] {
    return appDb.exactChapterPageCountDao
      .getByLayout(bookId, layoutSignature, engineVersion)
      .map((entity) => toModel(entity));
  }

  save(value: ExactChapterPageCount): void {
    appDb.exactChapterPageCountDao.upsert(toEntity(value));
  }

  deleteChapter(bookId: string, chapterId: string): void {
    appDb.exactChapterPageCountDao.deleteChapter(bookId, chapterId);
  }
}

export const roomExactChapterPageCountStore: RoomExactChapterPageCountStore =
  new RoomExactChapterPageCountStore();

function toModel(entity: ExactChapterPageCountEntity): ExactChapterPageCount {
  return new ExactChapterPageCount(
    entity.bookId,
    entity.chapterId,
    entity.chapterIndex,
    entity.contentHash,
    entity.layoutSignature,
    entity.engineVersion,
    entity.pageCount,
    entity.updatedAt,
  );
}

function toEntity(value: ExactChapterPageCount): ExactChapterPageCountEntity {
  return new ExactChapterPageCountEntity(
    value.bookId,
    value.chapterId,
    value.chapterIndex,
    value.contentHash,
    value.layoutSignature,
    value.engineVersion,
    value.pageCount,
    value.updatedAt,
  );
}

// ---------------------------------------------------------------------------
// 边界替身：PageEstimateCalibration（纯数学部分逐行照抄上游）
// ---------------------------------------------------------------------------

export class PageEstimateCalibration {
  static readonly MIN_SAMPLES = 4;
  readonly slope: number;
  readonly intercept: number;
  readonly sampleCount: number;
  readonly fitted: boolean;

  constructor(slope: number = 1, intercept: number = 0, sampleCount: number = 0, fitted: boolean = false) {
    this.slope = f32(slope);
    this.intercept = f32(intercept);
    this.sampleCount = sampleCount;
    this.fitted = fitted;
  }

  apply(estimatedPages: number): number {
    if (!Number.isFinite(estimatedPages)) return 1;
    if (!this.fitted) return Math.max(1, Math.trunc(Math.ceil(estimatedPages)));
    const value = f32(f32(this.slope * estimatedPages) + this.intercept);
    if (!Number.isFinite(value)) return 1;
    return Math.max(1, Math.round(value));
  }
}

export class PageEstimateSamples {
  readonly count: number;
  readonly sumX: number;
  readonly sumY: number;
  readonly sumXX: number;
  readonly sumXY: number;

  constructor(count: number = 0, sumX: number = 0, sumY: number = 0, sumXX: number = 0, sumXY: number = 0) {
    this.count = count;
    this.sumX = sumX;
    this.sumY = sumY;
    this.sumXX = sumXX;
    this.sumXY = sumXY;
  }

  plus(x: number, y: number): PageEstimateSamples {
    const retention = this.count >= 256 ? 255 / this.count : 1;
    return new PageEstimateSamples(
      Math.min(this.count + 1, 256),
      this.sumX * retention + x,
      this.sumY * retention + y,
      this.sumXX * retention + x * x,
      this.sumXY * retention + x * y,
    );
  }

  fit(): PageEstimateCalibration {
    const cold = new PageEstimateCalibration(1, 0, this.count);
    if (this.count < PageEstimateCalibration.MIN_SAMPLES) return cold;

    const determinant = this.count * this.sumXX - this.sumX * this.sumX;
    if (determinant <= 1e-6) return cold;

    const slope = (this.count * this.sumXY - this.sumX * this.sumY) / determinant;
    const intercept = (this.sumY - slope * this.sumX) / this.count;
    if (!Number.isFinite(slope) || !Number.isFinite(intercept)) return cold;
    if (slope < 0.3 || slope > 3.0) return cold;
    if (intercept < -2.0 || intercept > 5.0) return cold;

    return new PageEstimateCalibration(slope, intercept, this.count, true);
  }
}

export interface PageEstimateCalibrationStore {
  get(bucket: bigint): PageEstimateCalibration;
  record(bucket: bigint, estimatedPages: number, realPages: number): PageEstimateCalibration;
}

export class InMemoryPageEstimateCalibrationStore implements PageEstimateCalibrationStore {
  private readonly samples: Map<bigint, PageEstimateSamples> = new Map<bigint, PageEstimateSamples>();

  get(bucket: bigint): PageEstimateCalibration {
    return this.read(bucket).fit();
  }

  record(bucket: bigint, estimatedPages: number, realPages: number): PageEstimateCalibration {
    if (!Number.isFinite(estimatedPages) || estimatedPages <= 0 || realPages <= 0) return this.read(bucket).fit();
    const updated = this.read(bucket).plus(estimatedPages, realPages);
    this.samples.set(bucket, updated);
    return updated.fit();
  }

  sampleCount(bucket: bigint): number {
    return this.read(bucket).count;
  }

  buckets(): bigint[] {
    const keys = Array.from(this.samples.keys());
    keys.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    return keys;
  }

  private read(bucket: bigint): PageEstimateSamples {
    const stored = this.samples.get(bucket);
    return stored === undefined ? new PageEstimateSamples() : stored;
  }
}

// ---------------------------------------------------------------------------
// WholeBookPageCoordinator.kt
// ---------------------------------------------------------------------------

export class PendingCorrection {
  readonly chapterIndex: number;
  readonly realPageCount: number;
  readonly generation: bigint;

  constructor(chapterIndex: number, realPageCount: number, generation: bigint) {
    this.chapterIndex = chapterIndex;
    this.realPageCount = realPageCount;
    this.generation = generation;
  }
}

export class PendingLengthUpdate {
  readonly chapterIndex: number;
  readonly actualLength: number;
  readonly contentHash: bigint | null;
  readonly generation: bigint;

  constructor(chapterIndex: number, actualLength: number, contentHash: bigint | null, generation: bigint) {
    this.chapterIndex = chapterIndex;
    this.actualLength = actualLength;
    this.contentHash = contentHash;
    this.generation = generation;
  }
}

export class ActiveEstimate {
  readonly generation: bigint;
  readonly bookId: string;
  readonly layoutSignature: bigint;
  readonly bookBucket: bigint;
  readonly layoutBucket: bigint;
  readonly calibration: PageEstimateCalibration;
  readonly config: PageEstimateConfig;
  readonly estimator: ChapterPageEstimator;
  readonly fallbackContentLength: number;
  readonly chapters: ChapterLengthInfo[];
  readonly rawEstimates: Float32Array;

  constructor(
    generation: bigint,
    bookId: string,
    layoutSignature: bigint,
    bookBucket: bigint,
    layoutBucket: bigint,
    calibration: PageEstimateCalibration,
    config: PageEstimateConfig,
    estimator: ChapterPageEstimator,
    fallbackContentLength: number,
    chapters: ChapterLengthInfo[],
    rawEstimates: Float32Array,
  ) {
    this.generation = generation;
    this.bookId = bookId;
    this.layoutSignature = layoutSignature;
    this.bookBucket = bookBucket;
    this.layoutBucket = layoutBucket;
    this.calibration = calibration;
    this.config = config;
    this.estimator = estimator;
    this.fallbackContentLength = fallbackContentLength;
    this.chapters = chapters;
    this.rawEstimates = rawEstimates;
  }
}

export class WholeBookPageCoordinator {
  private readonly scope: CoroutineScope;
  private readonly estimator: ChapterPageEstimator | null;
  private readonly calibrationStore: PageEstimateCalibrationStore;
  private readonly exactPageCountStore: ExactChapterPageCountStore;
  private readonly metrics: PageEstimateMetrics;
  private readonly onStateChanged: () => void;

  private pageIndex: WholeBookPageIndex | null = null;
  private readonly pendingCorrections: Map<number, PendingCorrection> = new Map<number, PendingCorrection>();
  private readonly pendingLengthUpdates: Map<number, PendingLengthUpdate> = new Map<number, PendingLengthUpdate>();
  private estimateJob: Job | null = null;
  private estimateReady: CompletableDeferred<boolean> = new CompletableDeferred<boolean>(false);
  private activeEstimate: ActiveEstimate | null = null;
  private currentGeneration: bigint = 0n;

  constructor(
    scope: CoroutineScope,
    estimator: ChapterPageEstimator | null = null,
    calibrationStore: PageEstimateCalibrationStore = new InMemoryPageEstimateCalibrationStore(),
    exactPageCountStore: ExactChapterPageCountStore = new NoneExactChapterPageCountStore(),
    metrics: PageEstimateMetrics = new NonePageEstimateMetrics(),
    onStateChanged: () => void = () => {
    },
  ) {
    this.scope = scope;
    this.estimator = estimator;
    this.calibrationStore = calibrationStore;
    this.exactPageCountStore = exactPageCountStore;
    this.metrics = metrics;
    this.onStateChanged = onStateChanged;
  }

  get generation(): bigint {
    return this.currentGeneration;
  }

  requestEstimate(
    config: PageEstimateConfig,
    bookId: string,
    fallbackContentLength: number | null,
    chapterLoader: () => ChapterLengthInfo[],
  ): bigint {
    const layoutSignature = config.layoutSignature;
    const layoutBucket = config.calibrationBucket;
    const bookBucket = bookCalibrationBucket(bookId, layoutBucket);
    const bookCalibration = this.calibrationStore.get(bookBucket);
    const calibration = bookCalibration.fitted ? bookCalibration : this.calibrationStore.get(layoutBucket);
    const chapterEstimator: ChapterPageEstimator =
      this.estimator === null ? new HeuristicPageEstimator() : this.estimator;
    const taskReady = new CompletableDeferred<boolean>();
    this.currentGeneration += 1n;
    const taskGeneration = this.currentGeneration;
    if (this.estimateJob !== null) this.estimateJob.cancel();
    this.estimateReady.complete(false);
    this.estimateReady = taskReady;
    this.pageIndex = null;
    this.activeEstimate = null;
    this.pendingCorrections.clear();
    this.pendingLengthUpdates.clear();

    const job = launch(() => {
      const loaded = chapterLoader();
      const chapters = loaded.slice();
      chapters.sort((left, right) => left.chapterIndex - right.chapterIndex);
      if (chapters.length === 0) return;

      const knownLengths: number[] = [];
      for (const chapter of chapters) {
        const length = chapter.contentLength;
        if (length !== null && length > 0) knownLengths.push(length);
      }
      knownLengths.sort((left, right) => left - right);
      let fallbackLength = DEFAULT_CHAPTER_LENGTH;
      if (knownLengths.length > 0) {
        fallbackLength = knownLengths[Math.floor(knownLengths.length / 2)];
      } else if (fallbackContentLength !== null && fallbackContentLength > 0) {
        fallbackLength = fallbackContentLength;
      }

      const rawEstimates = new Float32Array(chapters.length);
      const pageCounts = new Int32Array(chapters.length);
      for (let index = 0; index < chapters.length; index++) {
        rawEstimates[index] = chapterEstimator.estimate(toInput(chapters[index], config, fallbackLength));
        pageCounts[index] = calibration.apply(rawEstimates[index]);
      }

      let cachedExactCounts: ExactChapterPageCount[] = [];
      try {
        cachedExactCounts = this.exactPageCountStore.load(bookId, layoutSignature, config.textEngineVersion);
      } catch (error) {
        cachedExactCounts = [];
      }

      const exactChapters = new Set<number>();
      const staleChapterIds = new Set<string>();
      const chapterIndicesById = new Map<string, number>();
      for (let index = 0; index < chapters.length; index++) {
        chapterIndicesById.set(chapters[index].chapterId, index);
      }
      for (const cached of cachedExactCounts) {
        const chapterIndex = chapterIndicesById.get(cached.chapterId);
        if (chapterIndex === undefined) {
          staleChapterIds.add(cached.chapterId);
          continue;
        }
        const chapter = chapters[chapterIndex];
        if (chapter !== undefined && chapter.contentHash !== null && chapter.contentHash === cached.contentHash) {
          pageCounts[chapterIndex] = Math.max(1, cached.pageCount);
          exactChapters.add(chapterIndex);
        } else {
          staleChapterIds.add(cached.chapterId);
        }
      }
      if (staleChapterIds.size > 0) {
        launch(() => {
          for (const chapterId of staleChapterIds) {
            try {
              this.exactPageCountStore.deleteChapter(bookId, chapterId);
            } catch (error) {
            }
          }
        });
      }

      let changed = false;
      if (this.currentGeneration === taskGeneration) {
        const newIndex = new WholeBookPageIndex(chapters.length);
        newIndex.initialize(pageCounts, exactChapters);
        this.pageIndex = newIndex;
        const estimate = new ActiveEstimate(
          taskGeneration,
          bookId,
          layoutSignature,
          bookBucket,
          layoutBucket,
          calibration,
          config,
          chapterEstimator,
          fallbackLength,
          chapters,
          rawEstimates,
        );
        this.activeEstimate = estimate;
        const lengthUpdates = Array.from(this.pendingLengthUpdates.values());
        for (const update of lengthUpdates) {
          if (update.generation === taskGeneration) {
            this.applyLengthUpdateLocked(newIndex, estimate, update.chapterIndex, update.actualLength, update.contentHash);
          }
        }
        this.pendingLengthUpdates.clear();
        const corrections = Array.from(this.pendingCorrections.values());
        for (const correction of corrections) {
          if (correction.generation === taskGeneration) {
            this.applyCorrectionLocked(newIndex, estimate, correction.chapterIndex, correction.realPageCount);
          }
        }
        this.pendingCorrections.clear();
        changed = true;
      }
      if (changed) {
        let totalPages = 0;
        for (let index = 0; index < pageCounts.length; index++) totalPages += pageCounts[index];
        this.metrics.record(new EstimateCompleted(
          taskGeneration,
          layoutSignature,
          calibration,
          chapters.length,
          knownLengths.length,
          totalPages,
          0,
        ));
        this.onStateChanged();
      }
    });
    this.estimateJob = job;
    job.invokeOnCompletion(() => {
      const initialized = this.currentGeneration === taskGeneration &&
        this.pageIndex !== null && this.pageIndex.isInitialized();
      taskReady.complete(initialized);
    });
    return taskGeneration;
  }

  correctChapter(chapterIndex: number, realPageCount: number, layoutGeneration: bigint): void {
    let changed = false;
    if (layoutGeneration === this.currentGeneration) {
      const index = this.pageIndex;
      if (index === null || !index.isInitialized()) {
        this.pendingCorrections.set(
          chapterIndex,
          new PendingCorrection(chapterIndex, Math.max(1, realPageCount), layoutGeneration),
        );
      } else {
        const estimate = this.activeEstimate;
        if (estimate !== null) changed = this.applyCorrectionLocked(index, estimate, chapterIndex, realPageCount);
      }
    }
    if (changed) this.onStateChanged();
  }

  updateChapterLength(chapterIndex: number, actualLength: number, layoutGeneration: bigint): void {
    this.updateChapterContent(chapterIndex, actualLength, null, layoutGeneration);
  }

  updateChapterContent(
    chapterIndex: number,
    actualLength: number,
    contentHash: bigint | null,
    layoutGeneration: bigint,
  ): void {
    if (actualLength < 0) return;
    let changed = false;
    if (layoutGeneration === this.currentGeneration) {
      const index = this.pageIndex;
      if (index === null || !index.isInitialized()) {
        this.pendingLengthUpdates.set(
          chapterIndex,
          new PendingLengthUpdate(chapterIndex, actualLength, contentHash, layoutGeneration),
        );
      } else {
        const estimate = this.activeEstimate;
        if (estimate !== null) {
          changed = this.applyLengthUpdateLocked(index, estimate, chapterIndex, actualLength, contentHash);
        }
      }
    }
    if (changed) this.onStateChanged();
  }

  getState(chapterIndex: number, localPageIndex: number): WholeBookPageState | null {
    const index = this.pageIndex;
    return index === null ? null : index.getState(chapterIndex, localPageIndex);
  }

  hasEstimate(): boolean {
    const initialized = this.pageIndex !== null && this.pageIndex.isInitialized();
    return initialized || (this.estimateJob !== null && this.estimateJob.isActive);
  }

  awaitInitialized(layoutGeneration: bigint): boolean {
    if (this.currentGeneration !== layoutGeneration) return false;
    if (this.pageIndex !== null && this.pageIndex.isInitialized()) return true;
    const ready = this.estimateReady;
    if (!ready.await()) return false;
    return this.currentGeneration === layoutGeneration && this.pageIndex !== null && this.pageIndex.isInitialized();
  }

  isChapterExact(chapterIndex: number, layoutGeneration: bigint): boolean {
    return this.currentGeneration === layoutGeneration &&
      this.pageIndex !== null && this.pageIndex.isExact(chapterIndex);
  }

  clear(): void {
    this.currentGeneration += 1n;
    if (this.estimateJob !== null) this.estimateJob.cancel();
    this.estimateReady.complete(false);
    this.estimateReady = new CompletableDeferred<boolean>(false);
    this.estimateJob = null;
    this.pageIndex = null;
    this.activeEstimate = null;
    this.pendingCorrections.clear();
    this.pendingLengthUpdates.clear();
  }

  private applyLengthUpdateLocked(
    pageIndex: WholeBookPageIndex,
    estimate: ActiveEstimate,
    chapterIndex: number,
    actualLength: number,
    contentHash: bigint | null = null,
  ): boolean {
    const chapter = chapterIndex >= 0 && chapterIndex < estimate.chapters.length
      ? estimate.chapters[chapterIndex]
      : undefined;
    if (chapter === undefined) return false;
    if (chapter.contentLength === actualLength &&
      (contentHash === null || chapter.contentHash === contentHash)) return false;

    const updatedChapter = chapter.copy({
      contentLength: actualLength,
      contentHash: contentHash === null ? chapter.contentHash : contentHash,
    });
    estimate.chapters[chapterIndex] = updatedChapter;
    const rawEstimate = estimate.estimator.estimate(
      toInput(updatedChapter, estimate.config, estimate.fallbackContentLength),
    );
    estimate.rawEstimates[chapterIndex] = rawEstimate;
    if (pageIndex.isExact(chapterIndex)) {
      if (contentHash === null || contentHash === chapter.contentHash) return false;
      launch(() => {
        try {
          this.exactPageCountStore.deleteChapter(estimate.bookId, chapter.chapterId);
        } catch (error) {
        }
      });
      return pageIndex.invalidateExact(chapterIndex, estimate.calibration.apply(rawEstimate));
    }
    return pageIndex.updateEstimatedPageCount(chapterIndex, estimate.calibration.apply(rawEstimate));
  }

  private applyCorrectionLocked(
    pageIndex: WholeBookPageIndex,
    estimate: ActiveEstimate,
    chapterIndex: number,
    realPageCount: number,
  ): boolean {
    const estimatedPages = pageIndex.getChapterPageCount(chapterIndex);
    if (estimatedPages === null) return false;
    const firstExactResult = !pageIndex.isExact(chapterIndex);
    const correctedPages = Math.max(1, realPageCount);
    const changed = pageIndex.correct(chapterIndex, correctedPages);
    if (!firstExactResult) return changed;

    const chapter = chapterIndex >= 0 && chapterIndex < estimate.chapters.length
      ? estimate.chapters[chapterIndex]
      : undefined;
    if (chapter === undefined) return changed;
    const rawEstimate = chapterIndex >= 0 && chapterIndex < estimate.rawEstimates.length
      ? estimate.rawEstimates[chapterIndex]
      : null;
    if (rawEstimate === null) return changed;
    const calibrationBefore = this.calibrationStore.get(estimate.bookBucket);
    const updatedCalibration = this.calibrationStore.record(estimate.bookBucket, rawEstimate, correctedPages);
    this.calibrationStore.record(estimate.layoutBucket, rawEstimate, correctedPages);
    const absoluteError = Math.abs(correctedPages - estimatedPages);
    this.metrics.record(new ChapterCorrected(
      estimate.generation,
      estimate.layoutSignature,
      chapter.chapterId,
      chapterIndex,
      chapter.contentLength === null ? -1 : chapter.contentLength,
      rawEstimate,
      estimatedPages,
      correctedPages,
      absoluteError,
      f32(absoluteError / correctedPages),
      calibrationBefore,
      updatedCalibration,
    ));
    const contentHash = chapter.contentHash;
    if (contentHash !== null) {
      launch(() => {
        try {
          this.exactPageCountStore.save(new ExactChapterPageCount(
            estimate.bookId,
            chapter.chapterId,
            chapterIndex,
            contentHash,
            estimate.layoutSignature,
            estimate.config.textEngineVersion,
            correctedPages,
            0,
          ));
        } catch (error) {
        }
      });
    }
    return changed;
  }
}

const DEFAULT_CHAPTER_LENGTH = 2000;

export function javaStringHashCode(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index++) {
    hash = (Math.imul(31, hash) + value.charCodeAt(index)) | 0;
  }
  return hash;
}

/** 逐书桶 = 书 × 排版。 */
export function bookCalibrationBucket(bookId: string, layoutBucket: bigint): bigint {
  const mixed = BigInt.asIntN(64, layoutBucket * FNV_PRIME);
  return BigInt.asIntN(64, mixed ^ BigInt(javaStringHashCode(bookId)));
}
