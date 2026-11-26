import {
  Book,
  CoroutineScope,
  LocalPreferencesKeys,
  ReadRecord,
  ReadRecordAliasDecision,
  ReadRecordIdentity,
  ReadRecordRepository,
  SettingsRepository,
  ReadRecordAliasDelegate,
  type ReadRecordAliasAction,
} from "./readRecordAliasDelegate.ts";

type Page = { text: string };
type Scenario = { scenario: string; pages: Page[] };

const scenarios: Scenario[] = [];

function rec(name: string, text: string): void {
  let current: Scenario | undefined = undefined;
  for (const item of scenarios) {
    if (item.scenario === name) current = item;
  }
  if (current === undefined) {
    current = { scenario: name, pages: [] };
    scenarios.push(current);
  }
  current.pages.push({ text: text });
}

function record(deviceId: string, name: string, author: string, readTime: number): ReadRecord {
  return new ReadRecord(deviceId, name, author, readTime, 0);
}

class Harness {
  readonly repo: ReadRecordRepository = new ReadRecordRepository();
  readonly prefs: SettingsRepository = new SettingsRepository();
  activeDialog: boolean = false;
  readonly conflicts: string[] = [];
  dismissCount: number = 0;
  readonly delegate: ReadRecordAliasDelegate;

  constructor() {
    this.delegate = new ReadRecordAliasDelegate(
      new CoroutineScope("Default"),
      this.prefs,
      this.repo,
      () => this.activeDialog,
      (book, readTime) => {
        this.conflicts.push(book.name + "/" + book.author + "/" + String(readTime));
      },
      () => {
        this.dismissCount += 1;
      },
    );
  }

  merges(): string {
    if (this.repo.mergeCalls.length === 0) return "[]";
    const parts: string[] = [];
    for (const call of this.repo.mergeCalls) {
      parts.push(
        call.target.deviceId + ":" + call.target.bookName + "/" + call.target.bookAuthor +
          "x" + String(call.sources.length) + "[" + call.sources.map((item) => item.deviceId).join(",") + "]",
      );
    }
    return "[" + parts.join(";") + "]";
  }

  lastWrite(): string {
    const write = this.prefs.writes[this.prefs.writes.length - 1];
    return write === undefined ? "<none>" : write.value;
  }

  writes(): number {
    return this.prefs.writes.length;
  }
}

const book = new Book("书名甲", "作者甲");
const bookKey = ReadRecordIdentity.key(book.name, book.author);
const prefKey = LocalPreferencesKeys.READ_RECORD_ALIAS_DECISIONS.name;

// s1 已有对话框时直接返回
const h1 = new Harness();
h1.activeDialog = true;
h1.repo.unknownAuthorRecords = [record("d1", book.name, "", 10)];
h1.delegate.check(book);
rec("s1_dialog_active", "queries=" + String(h1.repo.unknownAuthorQueries.length) +
  "|conflicts=" + String(h1.conflicts.length) + "|merges=" + h1.merges());

// s2 作者规范化后为空 → 跳过
const h2 = new Harness();
h2.repo.unknownAuthorRecords = [record("d1", "书名甲", "", 10)];
h2.delegate.check(new Book("书名甲", "\u3000"));
rec("s2_author_blank", "authorNorm=[" + ReadRecordIdentity.author("\u3000") + "]|queries=" +
  String(h2.repo.unknownAuthorQueries.length) + "|conflicts=" + String(h2.conflicts.length));

// s3 没有未知作者记录
const h3 = new Harness();
h3.delegate.check(book);
rec("s3_no_sources", "queries=" + String(h3.repo.unknownAuthorQueries.length) +
  "|copiesQueries=" + String(h3.repo.countShelfCopiesQueries.length) +
  "|conflicts=" + String(h3.conflicts.length));

// s4 已有 merge 决定且副本唯一 → 自动合并
const h4 = new Harness();
h4.repo.unknownAuthorRecords = [
  record("d1", "书名甲", "", 10),
  record("d1", "书名甲", "", 20),
  record("d2", "书名甲", "", 30),
];
h4.prefs.strings.set(prefKey, ReadRecordAliasDecision.encode(bookKey, "MERGE"));
h4.repo.shelfCopies = 1;
h4.delegate.check(book);
rec("s4_auto_merge", "conflicts=" + String(h4.conflicts.length) + "|dismissed=" + String(h4.dismissCount) +
  "|merges=" + h4.merges());

// s5 同书名副本 >1 → 重新确认
const h5 = new Harness();
h5.repo.unknownAuthorRecords = [
  record("d1", "书名甲", "", 10),
  record("d2", "书名甲", "", 32),
];
h5.prefs.strings.set(prefKey, ReadRecordAliasDecision.encode(bookKey, "MERGE"));
h5.repo.shelfCopies = 2;
h5.delegate.check(book);
rec("s5_ambiguous", "conflicts=" + h5.conflicts.join(";") + "|merges=" + h5.merges());

// s6 resolve(merge=true, remember=true)
h5.delegate.resolve(true, true);
rec("s6_resolve_merge_remember", "dismissed=" + String(h5.dismissCount) + "|writes=" + String(h5.writes()) +
  "|value=[" + h5.lastWrite() + "]|merges=" + h5.merges());
h5.delegate.resolve(true, true);
rec("s6_resolve_merge_remember", "secondCall=dismissed:" + String(h5.dismissCount) + ",writes:" + String(h5.writes()) +
  ",merges:" + String(h5.repo.mergeCalls.length));

// s7 resolve(merge=false, remember=true)
const h7 = new Harness();
h7.repo.unknownAuthorRecords = [record("d1", "书名甲", "", 5)];
h7.delegate.check(book);
h7.delegate.resolve(false, true);
rec("s7_resolve_keep", "writes=" + String(h7.writes()) + "|value=[" + h7.lastWrite() + "]|merges=" + h7.merges());

// s8 resolve(merge=true, remember=false)
const h8 = new Harness();
h8.repo.unknownAuthorRecords = [record("d1", "书名甲", "", 5)];
h8.delegate.check(book);
h8.delegate.resolve(true, false);
rec("s8_resolve_no_remember", "writes=" + String(h8.writes()) + "|value=[" + h8.lastWrite() + "]" +
  "|merges=" + h8.merges());

// s9 替换同键旧值、保留其它键
const otherBook = new Book("另一本", "另一作者");
const otherKey = ReadRecordIdentity.key(otherBook.name, otherBook.author);
const h9 = new Harness();
h9.repo.unknownAuthorRecords = [record("d1", "书名甲", "", 5)];
h9.prefs.strings.set(prefKey, [
  ReadRecordAliasDecision.encode(otherKey, "KEEP"),
  ReadRecordAliasDecision.encode(bookKey, "MERGE"),
  "",
].join("\n"));
h9.repo.shelfCopies = 2;
h9.delegate.check(book);
h9.delegate.resolve(false, true);
rec("s9_replace_old", "writes=" + String(h9.writes()) + "|value=[" + h9.lastWrite() + "]");

// s10 清除所有决定
const h10 = new Harness();
h10.prefs.strings.set(prefKey, ReadRecordAliasDecision.encode(bookKey, "MERGE"));
h10.delegate.clearDecisions();
rec("s10_clear", "writes=" + String(h10.writes()) + "|value=[" + h10.lastWrite() + "]");

// s11 没有待处理项时 resolve 只关框
const h11 = new Harness();
h11.delegate.resolve(true, true);
rec("s11_resolve_without_pending", "dismissed=" + String(h11.dismissCount) + "|writes=" + String(h11.writes()) +
  "|merges=" + h11.merges());

// s12 身份规范化与决定编码/解析
rec("s12_identity_codec", "name=[" + ReadRecordIdentity.bookName("\u3000书名 \n 甲\u3000") + "]|" +
  "author=[" + ReadRecordIdentity.author(" 作者\u3000甲 ") + "]|key=[" +
  ReadRecordIdentity.key("书名 \u3000 甲", "作者 甲") + "]");
const encoded = ReadRecordAliasDecision.encode(bookKey, "KEEP");
const roundtrip = ReadRecordAliasDecision.decode(encoded, bookKey);
const wrongKey = ReadRecordAliasDecision.decode(encoded, otherKey);
const junk = ReadRecordAliasDecision.decode("junk line", bookKey);
rec("s12_identity_codec", "encoded=[" + encoded + "]|" +
  "roundtrip=" + String(roundtrip) + "|wrongKey=" + String(wrongKey) + "|junk=" + String(junk));
rec("s12_identity_codec", "removed=[" + ReadRecordAliasDecision.removeForKey(
  [encoded, ReadRecordAliasDecision.encode(otherKey, "MERGE"), "  "].join("\n"),
  bookKey,
) + "]");

process.stdout.write(JSON.stringify(scenarios));
