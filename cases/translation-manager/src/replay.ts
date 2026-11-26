import {
  CoroutineQueue,
  MutableStateFlow,
  TranslationManagerStore,
  type Book,
  type BookChapter,
  type CacheFile,
  type ExecResult,
  type TranslationCacheGateway,
  type TranslationChapterState,
  type TranslationProgress,
  type TranslationSettingsGateway,
} from "./store.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];

function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

function brief(s: TranslationChapterState): string {
  return "status=" + s.status + "|chunk=" + String(s.currentChunk) + "/" + String(s.totalChunks) +
    "|mixed=" + String(s.mixedContent) + "|translated=" + String(s.translatedContent) +
    "|err=" + String(s.errorMessage);
}

function briefOf(flow: MutableStateFlow<TranslationChapterState> | null): string {
  if (flow === null) {
    return "null-flow";
  }
  return brief(flow.value);
}

class FakeCacheGateway implements TranslationCacheGateway {
  private readonly contents = new Map<string, string>();

  private static keyOf(book: Book, chapter: BookChapter, targetLanguage: string): string {
    return book.bookUrl + "#" + String(chapter.index) + "#" + targetLanguage;
  }

  seed(book: Book, chapter: BookChapter, targetLanguage: string, text: string): void {
    this.contents.set(FakeCacheGateway.keyOf(book, chapter, targetLanguage), text);
  }

  getCacheFile(book: Book, chapter: BookChapter, targetLanguage: string): CacheFile {
    const key = FakeCacheGateway.keyOf(book, chapter, targetLanguage);
    return {
      exists: () => this.contents.has(key),
      readText: () => this.contents.get(key) ?? "",
    };
  }

  deleteTranslation(book: Book, chapter: BookChapter, targetLanguage: string): void {
    this.contents.delete(FakeCacheGateway.keyOf(book, chapter, targetLanguage));
  }
}

class FakeSettingsGateway implements TranslationSettingsGateway {
  lang = "zh";

  currentSettings(): { targetLanguage: string } {
    return { targetLanguage: this.lang };
  }
}

class FakeBookHelp {
  contentProvider: (book: Book, chapter: BookChapter) => string | null = () => null;

  getContent(book: Book, chapter: BookChapter): string | null {
    return this.contentProvider(book, chapter);
  }
}

type Script = (
  book: Book,
  chapter: BookChapter,
  onProgress: (p: TranslationProgress) => void,
  onStarted: () => void,
  onThinking: (thinking: boolean) => void,
) => ExecResult;

class FakeUseCase {
  script: Script = () => ({ ok: false, message: "stub: script 未设置" });

  execute(
    book: Book,
    chapter: BookChapter,
    onProgress: (p: TranslationProgress) => void,
    onStarted: () => void,
    onThinking: (thinking: boolean) => void,
  ): ExecResult {
    return this.script(book, chapter, onProgress, onStarted, onThinking);
  }
}

const cache = new FakeCacheGateway();
const settings = new FakeSettingsGateway();
const bookHelp = new FakeBookHelp();
const useCase = new FakeUseCase();
const coroutine = new CoroutineQueue();
const store = new TranslationManagerStore({
  cacheGateway: cache,
  settingsGateway: settings,
  useCase,
  bookHelp,
  coroutine,
});

let startedCount = 0;
const onStarted = (): void => {
  startedCount += 1;
};
const book1: Book = { bookUrl: "book://one" };
const c1: BookChapter = { index: 1 };

// s1 无缓存
push("s1_no_cache", [
  "has=" + String(store.hasTranslatedCache(book1, c1)),
  "cached=" + String(store.getCachedTranslation(book1, c1)),
]);

// s2 有缓存
cache.seed(book1, c1, "zh", "已翻译正文");
push("s2_has_cache", [
  "has=" + String(store.hasTranslatedCache(book1, c1)),
  "cached=" + String(store.getCachedTranslation(book1, c1)),
]);

// s3 原文不存在
const book2: Book = { bookUrl: "book://two" };
const c2: BookChapter = { index: 1 };
bookHelp.contentProvider = () => null;
const r3 = store.startTranslation(book2, c2, onStarted);
push("s3_no_content", [
  "flowIsNull=" + String(r3 === null),
  "lookupNull=" + String(store.getChapterTaskStateFlow(book2.bookUrl, c2.index) === null),
  "asyncCalls=" + String(coroutine.asyncCalls),
]);

// s4 缓存已存在
bookHelp.contentProvider = () => "原文内容";
const r4 = store.startTranslation(book1, c1, onStarted);
push("s4_cache_blocks_start", [
  "flowIsNull=" + String(r4 === null) + "|asyncCalls=" + String(coroutine.asyncCalls),
]);

// s5 正常启动
const book3: Book = { bookUrl: "book://three" };
const c3: BookChapter = { index: 1 };
useCase.script = (_b, _c, _p, started) => {
  started();
  return { ok: true, content: "译好" };
};
const flow5 = store.startTranslation(book3, c3, onStarted);
push("s5_start_ok", [
  "null=" + String(flow5 === null),
  "state=" + briefOf(flow5),
  "lookup=" + String(store.getChapterTaskStateFlow(book3.bookUrl, c3.index) !== null),
  "asyncCalls=" + String(coroutine.asyncCalls) + "|started=" + String(startedCount),
]);

// s6 重复启动
const flow6 = store.startTranslation(book3, c3, onStarted);
push("s6_dedup", [
  "sameInstance=" + String(flow6 === flow5) + "|asyncCalls=" + String(coroutine.asyncCalls),
]);

// s7 onProgress 透传
let inCallback = "";
useCase.script = (_b, _c, onProgress, started) => {
  started();
  onProgress({ currentChunk: 2, totalChunks: 5, mixedContent: "混合正文" });
  inCallback = briefOf(store.getChapterTaskStateFlow(book3.bookUrl, c3.index));
  return { ok: true, content: "完整译文" };
};
const drained7 = coroutine.drain();
push("s7_progress", [
  "drained=" + String(drained7),
  "inCallback=" + inCallback,
  "startedAfterDrain=" + String(startedCount),
  "after=" + briefOf(flow5),
  "lookupAfter=" + String(store.getChapterTaskStateFlow(book3.bookUrl, c3.index) === null),
]);

// s8 onThinkingChanged
const book4: Book = { bookUrl: "book://four" };
const c4: BookChapter = { index: 1 };
const seen: string[] = [];
useCase.script = (_b, _c, _p, _s, onThinking) => {
  onThinking(true);
  seen.push(briefOf(store.getChapterTaskStateFlow(book4.bookUrl, c4.index)));
  onThinking(false);
  seen.push(briefOf(store.getChapterTaskStateFlow(book4.bookUrl, c4.index)));
  return { ok: true, content: "ok" };
};
const flow8 = store.startTranslation(book4, c4, onStarted);
coroutine.drain();
push("s8_thinking", [
  "onTrue=" + seen[0],
  "onFalse=" + seen[1],
  "final=" + briefOf(flow8),
]);

// s9 失败
const book5: Book = { bookUrl: "book://five" };
const c5: BookChapter = { index: 2 };
useCase.script = () => ({ ok: false, message: "boom" });
const flow9 = store.startTranslation(book5, c5, onStarted);
coroutine.drain();
push("s9_failure", [
  "state=" + briefOf(flow9),
  "lookupAfter=" + String(store.getChapterTaskStateFlow(book5.bookUrl, c5.index) === null),
]);

// s10 失败且 message 为空
const book5b: Book = { bookUrl: "book://five-b" };
useCase.script = () => ({ ok: false, message: null });
const flow10 = store.startTranslation(book5b, { index: 1 }, onStarted);
coroutine.drain();
push("s10_empty_message", ["state=" + briefOf(flow10)]);

// s11 deleteTranslationCache
const book6: Book = { bookUrl: "book://six" };
const c6: BookChapter = { index: 1 };
cache.seed(book6, c6, "zh", "旧译文");
const before11 = store.hasTranslatedCache(book6, c6);
store.deleteTranslationCache(book6, c6);
push("s11_delete_cache", [
  "before=" + String(before11),
  "after=" + String(store.hasTranslatedCache(book6, c6)),
]);

// s12 clearChapterState
const book7: Book = { bookUrl: "book://seven" };
const c7: BookChapter = { index: 1 };
useCase.script = () => ({ ok: true, content: "x" });
const flow12 = store.startTranslation(book7, c7, onStarted);
const before12 = store.getChapterTaskStateFlow(book7.bookUrl, c7.index) !== null;
store.clearChapterState(book7.bookUrl, c7.index);
const after12 = store.getChapterTaskStateFlow(book7.bookUrl, c7.index) === null;
const drained12 = coroutine.drain();
push("s12_clear_state", [
  "before=" + String(before12),
  "after=" + String(after12),
  "drained=" + String(drained12),
  "stateUnchanged=" + briefOf(flow12),
]);

// s13 clearAllChapterStates
const flowA = store.startTranslation({ bookUrl: "book://a" }, { index: 1 }, onStarted);
const flowB = store.startTranslation({ bookUrl: "book://b" }, { index: 1 }, onStarted);
const before13 = store.getChapterTaskStateFlow("book://a", 1) !== null;
const before13b = store.getChapterTaskStateFlow("book://b", 1) !== null;
store.clearAllChapterStates();
const after13 = store.getChapterTaskStateFlow("book://a", 1) !== null;
const after13b = store.getChapterTaskStateFlow("book://b", 1) !== null;
const drained13 = coroutine.drain();
push("s13_clear_all", [
  "before=" + String(before13) + "/" + String(before13b),
  "after=" + String(after13) + "/" + String(after13b),
  "drained=" + String(drained13) + "|totalAsync=" + String(coroutine.asyncCalls),
]);
if (flowA === null || flowB === null) {
  throw new Error("s13: 期望两条在途任务");
}

// s14 targetLanguage 透传
settings.lang = "en";
const book8: Book = { bookUrl: "book://eight" };
const c8: BookChapter = { index: 1 };
cache.seed(book8, c8, "en", "english text");
const enHas = store.hasTranslatedCache(book8, c8);
const enCached = store.getCachedTranslation(book8, c8);
settings.lang = "zh";
push("s14_target_language", [
  "enHas=" + String(enHas),
  "enCached=" + String(enCached),
  "zhHas=" + String(store.hasTranslatedCache(book8, c8)),
]);

console.log(JSON.stringify(scenarios));
