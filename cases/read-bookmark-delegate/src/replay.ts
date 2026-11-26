import {
  Book,
  Bookmark,
  BookmarkRepository,
  CoroutineScope,
  Dispatchers,
  ListFlow,
  R,
  ReaderBookmarkBadge,
  ReadBookmarkDelegate,
  ReaderBookmarkState,
  ReaderPageContext,
  appCtx,
  readBook,
  type BookKey,
  type BookmarkHost,
  type Flow,
  type ReadBookEffect,
  type ReadBookSheet,
} from "./readBookmarkDelegate.ts";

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

/** 对应 Kotlin Float.toString：整数值补 ".0"。 */
function fstr(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function ctx(
  chapterIndex: number,
  title: string,
  start: number,
  end: number,
  text: string,
): ReaderPageContext {
  return new ReaderPageContext(chapterIndex, title, start, end, text, null, null);
}

function bm(chapterIndex: number, chapterPos: number, time: number, chapterName?: string): Bookmark {
  return new Bookmark(
    time,
    "书名甲",
    "作者甲",
    "u1",
    chapterIndex,
    chapterPos,
    chapterName === undefined ? "第" + String(chapterIndex) + "章" : chapterName,
    "旧正文",
    "",
  );
}

class HostImpl implements BookmarkHost {
  page: ReaderPageContext | null = null;
  readonly sheets: (ReadBookSheet | null)[] = [];
  readonly effects: ReadBookEffect[] = [];
  onEffect: (() => void) | null = null;

  currentCanvasPage(): ReaderPageContext | null {
    return this.page;
  }

  setActiveSheet(sheet: ReadBookSheet | null): void {
    this.sheets.push(sheet);
  }

  emitEffect(effect: ReadBookEffect): void {
    this.effects.push(effect);
    if (this.onEffect !== null) this.onEffect();
  }
}

function effectText(effect: ReadBookEffect): string {
  return effect.kind === "upBookmarkBadge" ? "badge" : "toast:" + effect.message;
}

function effectsText(host: HostImpl): string {
  return "[" + host.effects.map(effectText).join(",") + "]";
}

function bookmarkText(bookmark: Bookmark): string {
  return bookmark.bookName + "/" + bookmark.bookAuthor + "/" + bookmark.bookUrl +
    "#" + String(bookmark.chapterIndex) + ":" + String(bookmark.chapterPos) +
    "|" + bookmark.chapterName + "|" + bookmark.bookText + "|" + bookmark.content;
}

function draftText(sheet: ReadBookSheet | null | undefined): string {
  if (sheet === null || sheet === undefined) return "null";
  return "bookmark[" + bookmarkText(sheet.bookmark) + "]";
}

appCtx.putString(R.string.bookmark_added, "已添加书签");
appCtx.putString(R.string.bookmark_removed, "已删除书签");

// s1 书签流：null → 有书 → 快照更新（只在 emitEffect 回调里采样）
const repo1 = new BookmarkRepository();
repo1.setByBook("书名甲", "作者甲", [bm(0, 10, 1), bm(1, 20, 2)]);
const host1 = new HostImpl();
const keyA: BookKey = ["书名甲", "作者甲"];
const key1: Flow<BookKey | null> = new ListFlow<BookKey | null>([null, keyA]);
const samples1: string[] = [];
host1.onEffect = () => {
  samples1.push(
    "has0=" + String(ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 5, 15)) +
      "|has1=" + String(ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 1, 15, 25)) +
      "|out=" + String(ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 11, 15)) +
      "|other=" + String(ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者乙", 0, 5, 15)),
  );
};
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host1, repo1, key1).start();
rec("s1_start_flow", "effects=" + effectsText(host1) + "|samples=" + samples1.join(";"));
rec("s1_start_flow", "after_collect_cleared=" +
  String(ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 5, 15) === false));

// s2 只有 null：清空快照
const repo2 = new BookmarkRepository();
const host2 = new HostImpl();
const key2: Flow<BookKey | null> = new ListFlow<BookKey | null>([null]);
const samples2: string[] = [];
host2.onEffect = () => {
  samples2.push("has=" + String(ReaderBookmarkState.hasBookmarkInRange("书名甲", "作者甲", 0, 0, 100)));
};
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host2, repo2, key2).start();
rec("s2_start_null", "effects=" + effectsText(host2) + "|samples=" + samples2.join(";"));

// s3 下滑手势：本页无书签 → 直接存
const repo3 = new BookmarkRepository();
const host3 = new HostImpl();
const key3: Flow<BookKey | null> = new ListFlow<BookKey | null>([]);
readBook.book = new Book("u1", "书名甲", "作者甲");
readBook.durChapterIndex = 2;
readBook.durChapterPos = 7;
host3.page = ctx(2, "第二章", 100, 140, " 正文袮文字꧁片段 ");
const d3 = new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host3, repo3, key3);
d3.toggleForCurrentPage();
const saved3 = repo3.saved.length > 0 ? bookmarkText(repo3.saved[0]) : "";
rec("s3_toggle_add", "saved=" + String(repo3.saved.length) + "|" + saved3 +
  "|effects=" + effectsText(host3) + "|query=" + repo3.rangeQueries.join(","));

// s4 已有书签 → 删最近
const repo4 = new BookmarkRepository();
const host4 = new HostImpl();
host4.page = ctx(2, "第二章", 100, 140, "正文");
repo4.chapterRangeRecords = [bm(2, 10, 1), bm(2, 30, 2), bm(2, 45, 3)];
readBook.durChapterPos = 42;
const d4 = new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host4, repo4, new ListFlow<BookKey | null>([]));
d4.toggleForCurrentPage();
rec("s4_toggle_delete", "deleted=" + String(repo4.deleted.length) + "|pos=" +
  String(repo4.deleted.length > 0 ? repo4.deleted[0].chapterPos : -1) + "|saved=" + String(repo4.saved.length) +
  "|effects=" + effectsText(host4));

// s5 没开书
readBook.book = null;
const repo5 = new BookmarkRepository();
const host5 = new HostImpl();
host5.page = ctx(2, "第二章", 100, 140, "正文");
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host5, repo5, new ListFlow<BookKey | null>([])).toggleForCurrentPage();
rec("s5_no_book", "queries=" + String(repo5.rangeQueries.length) + "|saved=" + String(repo5.saved.length) +
  "|effects=" + effectsText(host5));

// s6 没有画布页
readBook.book = new Book("u1", "书名甲", "作者甲");
readBook.durChapterIndex = 2;
const repo6 = new BookmarkRepository();
const host6 = new HostImpl();
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host6, repo6, new ListFlow<BookKey | null>([])).toggleForCurrentPage();
rec("s6_no_page", "queries=" + String(repo6.rangeQueries.length) + "|effects=" + effectsText(host6));

// s7 画布页属于别的章
readBook.durChapterIndex = 2;
const repo7 = new BookmarkRepository();
const host7 = new HostImpl();
host7.page = ctx(1, "第一章", 0, 40, "正文");
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host7, repo7, new ListFlow<BookKey | null>([])).toggleForCurrentPage();
rec("s7_other_chapter", "queries=" + String(repo7.rangeQueries.length) + "|effects=" + effectsText(host7) +
  "|index=" + String(readBook.durChapterIndex));

// s8 菜单加书签：草稿不剥占位符
readBook.durChapterIndex = 2;
readBook.durChapterPos = 7;
const repo8 = new BookmarkRepository();
const host8 = new HostImpl();
host8.page = ctx(2, "第二章", 100, 140, "袮草稿꧁正文");
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host8, repo8, new ListFlow<BookKey | null>([])).addForCurrentPage();
rec("s8_add_for_page", "sheets=" + String(host8.sheets.length) + "|" +
  draftText(host8.sheets[host8.sheets.length - 1]) + "|saved=" + String(repo8.saved.length));

// s9 划词菜单：用调用方给的草稿
const provided = bm(3, 55, 9, "第三章");
const host9 = new HostImpl();
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host9, new BookmarkRepository(), new ListFlow<BookKey | null>([]))
  .openEditor(provided);
rec("s9_open_editor", "sheets=" + String(host9.sheets.length) + "|" + draftText(host9.sheets[host9.sheets.length - 1]));

// s10 保存与删除：写完关弹层
const repo10 = new BookmarkRepository();
const host10 = new HostImpl();
const d10 = new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host10, repo10, new ListFlow<BookKey | null>([]));
d10.save(provided);
d10.delete(provided);
rec("s10_save_delete", "saved=" + String(repo10.saved.length) + "|deleted=" + String(repo10.deleted.length) +
  "|sheets=" + host10.sheets.map((sheet) => draftText(sheet)).join(","));

// s11 占位符剥离
const repo11 = new BookmarkRepository();
const host11 = new HostImpl();
host11.page = ctx(2, "第二章", 0, 12, " 袮开头꧁中间袮结尾 ");
readBook.durChapterPos = 3;
new ReadBookmarkDelegate(new CoroutineScope(Dispatchers.IO), host11, repo11, new ListFlow<BookKey | null>([])).toggleForCurrentPage();
rec("s11_marks_stripped", "bookText=[" + (repo11.saved.length > 0 ? repo11.saved[0].bookText : "<none>") +
  "]|raw=[" + String(host11.page === null ? null : host11.page.text) + "]");

// s12 角标创建矩阵
const hiddenNoBookmark = ReaderBookmarkBadge.create(false, false, 1000, 10, 20, 2, 8);
const hiddenScroll = ReaderBookmarkBadge.create(true, true, 1000, 10, 20, 2, 8);
const hiddenZero = ReaderBookmarkBadge.create(true, false, 1000, 10, 20, 2, 0);
rec("s12_badge_create", "hidden=false:" + String(hiddenNoBookmark === null) + ",scroll:" + String(hiddenScroll === null) +
  ",zero:" + String(hiddenZero === null));
const badge = ReaderBookmarkBadge.create(true, false, 1000, 10, 20, 2, 8);
rec("s12_badge_create", "badge=" + (badge === null ? "null" :
  "left:" + fstr(badge.leftPx) + ",top:" + fstr(badge.topPx) + ",w:" + String(badge.widthPx) +
  ",h:" + String(badge.heightPx) + ",src:[" + badge.imageSource + "],ver:[" + badge.imageVersion + "]"));
const fractional = ReaderBookmarkBadge.create(true, false, 500, 3.5, 0, 1.5, 7);
rec("s12_badge_create", "fractional=w:" + String(fractional === null ? null : fractional.widthPx) +
  ",h:" + String(fractional === null ? null : fractional.heightPx) +
  ",left:" + (fractional === null ? "null" : fstr(fractional.leftPx)));

process.stdout.write(JSON.stringify(scenarios));
