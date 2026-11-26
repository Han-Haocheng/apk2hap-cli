// 转写自 .refs/b2/read-record-alias-delegate/closure-min（4 文件 / 177 行）：
//   ReadRecord.kt、ReadRecordIdentity.kt、ReadRecordAliasDecision.kt、ReadRecordAliasDelegate.kt
// 边界替身（与 stubs/ 一一对应）：Book、LocalPreferencesKeys、ReadRecordRepository、SettingsRepository、
//   kotlinx.coroutines(launch/CoroutineScope)、kotlinx.coroutines.flow(Flow.first)。
// 语义约定：协程替身是**同步执行**（launch 立刻跑完），Flow.first() 折叠成同步取值。

// ---------------------------------------------------------------------------
// 边界替身：kotlinx.coroutines / kotlinx.coroutines.flow
// ---------------------------------------------------------------------------

export class Job {
  isActive: boolean = true;

  cancel(): void {
    this.isActive = false;
  }
}

export class CoroutineScope {
  readonly name: string;

  constructor(name: string = "Default") {
    this.name = name;
  }
}

export function launch(block: () => void): Job {
  const job = new Job();
  block();
  job.isActive = false;
  return job;
}

export interface Flow<T> {
  current(): T;
}

export class ValueFlow<T> implements Flow<T> {
  private readonly reader: () => T;

  constructor(reader: () => T) {
    this.reader = reader;
  }

  current(): T {
    return this.reader();
  }
}

export function first<T>(flow: Flow<T>): T {
  return flow.current();
}

// ---------------------------------------------------------------------------
// 边界替身：Book / LocalPreferencesKeys
// ---------------------------------------------------------------------------

export class Book {
  readonly name: string;
  readonly author: string;
  readonly bookUrl: string;

  constructor(name: string = "", author: string = "", bookUrl: string = "") {
    this.name = name;
    this.author = author;
    this.bookUrl = bookUrl;
  }
}

export class PreferenceKey<T> {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }
}

export class LocalPreferencesKeys {
  static readonly READ_RECORD_ALIAS_DECISIONS: PreferenceKey<string> =
    new PreferenceKey<string>("readRecordAliasDecisions");
}

// ---------------------------------------------------------------------------
// ReadRecord.kt（Room 注解按 removableImports 去掉）
// ---------------------------------------------------------------------------

export class ReadRecord {
  deviceId: string;
  bookName: string;
  bookAuthor: string;
  readTime: number;
  lastRead: number;

  constructor(
    deviceId: string = "",
    bookName: string = "",
    bookAuthor: string = "",
    readTime: number = 0,
    lastRead: number = Date.now(),
  ) {
    this.deviceId = deviceId;
    this.bookName = bookName;
    this.bookAuthor = bookAuthor;
    this.readTime = readTime;
    this.lastRead = lastRead;
  }
}

// ---------------------------------------------------------------------------
// ReadRecordIdentity.kt
// ---------------------------------------------------------------------------

const WHITESPACE = /[\p{Z}\s]+/gu;

export class ReadRecordIdentity {
  static bookName(value: string): string {
    return ReadRecordIdentity.normalize(value);
  }

  static author(value: string): string {
    return ReadRecordIdentity.normalize(value);
  }

  static key(bookName: string, author: string): string {
    return ReadRecordIdentity.bookName(bookName) + "\u0000" + ReadRecordIdentity.author(author);
  }

  private static normalize(value: string): string {
    return value.replace(WHITESPACE, " ").trim();
  }
}

// ---------------------------------------------------------------------------
// ReadRecordAliasDecision.kt
// ---------------------------------------------------------------------------

const SEPARATOR = "\u0001";

export type ReadRecordAliasAction = "MERGE" | "KEEP";

export class ReadRecordAliasDecision {
  static key(bookName: string, author: string): string {
    return ReadRecordIdentity.key(bookName, author);
  }

  static encode(key: string, action: ReadRecordAliasAction): string {
    return key + SEPARATOR + action.toLowerCase();
  }

  static decode(line: string, key: string): ReadRecordAliasAction | null {
    const prefix = key + SEPARATOR;
    if (!line.startsWith(prefix)) return null;
    const rest = line.slice(line.indexOf(SEPARATOR) + 1);
    if (rest === "merge") return "MERGE";
    if (rest === "keep") return "KEEP";
    return null;
  }

  static removeForKey(lines: string, key: string): string {
    const prefix = key + SEPARATOR;
    const kept: string[] = [];
    for (const line of lines.split("\n")) {
      if (line.trim().length > 0 && !line.startsWith(prefix)) kept.push(line);
    }
    return kept.join("\n");
  }
}

// ---------------------------------------------------------------------------
// 边界替身：ReadRecordRepository / SettingsRepository（进程内）
// ---------------------------------------------------------------------------

export class MergeCall {
  readonly target: ReadRecord;
  readonly sources: ReadRecord[];

  constructor(target: ReadRecord, sources: ReadRecord[]) {
    this.target = target;
    this.sources = sources;
  }
}

export class ReadRecordRepository {
  unknownAuthorRecords: ReadRecord[] = [];
  shelfCopies: number = 0;
  readonly unknownAuthorQueries: string[] = [];
  readonly countShelfCopiesQueries: string[] = [];
  readonly mergeCalls: MergeCall[] = [];

  getUnknownAuthorRecords(bookName: string): ReadRecord[] {
    this.unknownAuthorQueries.push(bookName);
    return this.unknownAuthorRecords;
  }

  countShelfCopies(bookName: string, bookAuthor: string): number {
    this.countShelfCopiesQueries.push(bookName + "/" + bookAuthor);
    return this.shelfCopies;
  }

  mergeIndependentReadRecordsInto(targetRecord: ReadRecord, sourceRecords: ReadRecord[]): boolean {
    this.mergeCalls.push(new MergeCall(targetRecord, sourceRecords));
    return true;
  }
}

export class PreferenceWrite {
  readonly key: string;
  readonly value: string;

  constructor(key: string, value: string) {
    this.key = key;
    this.value = value;
  }
}

export class SettingsRepository {
  readonly strings: Map<string, string> = new Map<string, string>();
  readonly writes: PreferenceWrite[] = [];

  getString(key: string, defaultValue: string = ""): Flow<string> {
    return new ValueFlow<string>(() => {
      const stored = this.strings.get(key);
      return stored === undefined ? defaultValue : stored;
    });
  }

  putString(key: string, value: string): void {
    this.writes.push(new PreferenceWrite(key, value));
    this.strings.set(key, value);
  }
}

// ---------------------------------------------------------------------------
// ReadRecordAliasDelegate.kt
// ---------------------------------------------------------------------------

/** 未知作者阅读记录的归属确认与合并域。 */
export class ReadRecordAliasDelegate {
  private readonly scope: CoroutineScope;
  private readonly localPreferencesRepository: SettingsRepository;
  private readonly readRecordRepository: ReadRecordRepository;
  private readonly hasActiveDialog: () => boolean;
  private readonly showConflict: (book: Book, readTime: number) => void;
  private readonly dismissDialog: () => void;

  private pendingBook: Book | null = null;
  private pendingSources: ReadRecord[] = [];
  private pendingKey: string | null = null;

  constructor(
    scope: CoroutineScope,
    localPreferencesRepository: SettingsRepository,
    readRecordRepository: ReadRecordRepository,
    hasActiveDialog: () => boolean,
    showConflict: (book: Book, readTime: number) => void,
    dismissDialog: () => void,
  ) {
    this.scope = scope;
    this.localPreferencesRepository = localPreferencesRepository;
    this.readRecordRepository = readRecordRepository;
    this.hasActiveDialog = hasActiveDialog;
    this.showConflict = showConflict;
    this.dismissDialog = dismissDialog;
  }

  /** Kotlin 侧是 suspend；协程替身同步，故这里直接返回。 */
  check(book: Book): void {
    if (this.hasActiveDialog()) return;
    if (ReadRecordIdentity.author(book.author).length === 0) return;
    const sources = this.readRecordRepository.getUnknownAuthorRecords(book.name);
    if (sources.length === 0) return;
    const key = ReadRecordIdentity.key(book.name, book.author);
    const stored = first(this.localPreferencesRepository.getString(LocalPreferencesKeys.READ_RECORD_ALIAS_DECISIONS.name));
    let decision: ReadRecordAliasAction | null = null;
    for (const line of stored.split("\n")) {
      const parsed = ReadRecordAliasDecision.decode(line, key);
      if (parsed !== null) {
        decision = parsed;
        break;
      }
    }
    const ambiguous = this.readRecordRepository.countShelfCopies(book.name, book.author) > 1;
    if (decision !== null && !ambiguous) {
      if (decision === "MERGE") this.merge(book, sources);
      return;
    }
    this.pendingBook = book;
    this.pendingSources = sources;
    this.pendingKey = key;
    let total = 0;
    for (const record of sources) total += record.readTime;
    this.showConflict(book, total);
  }

  resolve(merge: boolean, rememberChoice: boolean): void {
    const book = this.pendingBook;
    const sources = this.pendingSources;
    const key = this.pendingKey;
    this.pendingBook = null;
    this.pendingSources = [];
    this.pendingKey = null;
    this.dismissDialog();
    if (book === null) return;
    launch(() => {
      if (rememberChoice && key !== null) {
        const old = first(this.localPreferencesRepository.getString(LocalPreferencesKeys.READ_RECORD_ALIAS_DECISIONS.name));
        const cleaned = ReadRecordAliasDecision.removeForKey(old, key);
        const parts: string[] = [];
        if (cleaned.trim().length > 0) parts.push(cleaned);
        parts.push(ReadRecordAliasDecision.encode(key, merge ? "MERGE" : "KEEP"));
        this.localPreferencesRepository.putString(
          LocalPreferencesKeys.READ_RECORD_ALIAS_DECISIONS.name,
          parts.join("\n"),
        );
      }
      if (merge) this.merge(book, sources);
    });
  }

  clearDecisions(): void {
    launch(() => {
      this.localPreferencesRepository.putString(
        LocalPreferencesKeys.READ_RECORD_ALIAS_DECISIONS.name,
        "",
      );
    });
  }

  private merge(book: Book, sources: ReadRecord[]): void {
    const groups = new Map<string, ReadRecord[]>();
    for (const record of sources) {
      const existing = groups.get(record.deviceId);
      if (existing === undefined) groups.set(record.deviceId, [record]);
      else existing.push(record);
    }
    for (const [deviceId, records] of groups) {
      this.readRecordRepository.mergeIndependentReadRecordsInto(
        new ReadRecord(deviceId, book.name, book.author),
        records,
      );
    }
  }
}
