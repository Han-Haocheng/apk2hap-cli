import {
  Book,
  BookChapter,
  BookSource,
  CacheDownloadRepository,
  EMPTY_CONTEXT,
  EMPTY_SCOPE,
  bookHelp,
  chapterDao,
  createdDeferredCount,
  resetDeferreds,
  webBook,
  type Deferred,
  type SemaphoreLike,
} from "./cacheDownloadRepository.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

const repo = new CacheDownloadRepository();
const semaphore: SemaphoreLike = { permits: 2 };
const book = new Book("书A", "bookA");
const chapter = new BookChapter("第1章", 0, "chUrl");
const source = new BookSource("srcX", "源X");

function reset(): void {
  chapterDao.reset();
  bookHelp.reset();
  webBook.reset();
  resetDeferreds();
}

function failureText(error: Error | null): string {
  return error === null ? "none" : error.name + ":" + error.message;
}

function nullableText(value: string | null): string {
  return value === null ? "null" : value;
}

async function main(): Promise<void> {
  // s1
  reset();
  chapterDao.chapters.set("u1#3", new BookChapter("第3章", 3, "u3"));
  const got = repo.getChapter("u1", 3);
  push("s1_get_chapter", ["title=" + (got === null ? "null" : got.title) + "|urlArg=" + nullableText(chapterDao.lastBookUrl) + "|indexArg=" + String(chapterDao.lastIndex)]);

  // s2
  reset();
  bookHelp.imageContentValue = false;
  bookHelp.explicitImageContentValue = true;
  const normal = repo.hasImageContent(book, chapter, false);
  const explicit = repo.hasImageContent(book, chapter, true);
  push("s2_has_image_content", ["normal=" + String(normal) + "|explicit=" + String(explicit) + "|calls=" + bookHelp.calls.join(",")]);

  // s3
  reset();
  bookHelp.hasContentValue = true;
  push("s3_has_content", ["value=" + String(repo.hasContent(book, chapter)) + "|calls=" + bookHelp.calls.join(",")]);

  // s4
  reset();
  bookHelp.contentValue = "正文A";
  bookHelp.cacheCompleteValue = true;
  const task = repo.saveCachedImagesTask(EMPTY_SCOPE, EMPTY_CONTEXT, source, book, chapter, "LAZY");
  const lazyBefore = task.executed;
  await task.startNow();
  push("s4_save_images_task", [
    "lazyBefore=" + String(lazyBefore) + "|executed=" + String(task.executed) + "|failure=" + failureText(task.failure) +
      "|calls=" + bookHelp.calls.join(",") + "|created=" + String(createdDeferredCount()),
  ]);

  // s5
  reset();
  bookHelp.contentValue = null;
  const missing = repo.saveCachedImagesTask(EMPTY_SCOPE, EMPTY_CONTEXT, source, book, chapter, "DEFAULT");
  await missing.startNow();
  push("s5_missing_content", ["failure=" + failureText(missing.failure) + "|calls=" + bookHelp.calls.join(",")]);

  // s6
  reset();
  bookHelp.contentValue = "正文B";
  bookHelp.cacheCompleteValue = false;
  bookHelp.saveImagesFailures = 2;
  const incomplete = repo.saveCachedImagesTask(EMPTY_SCOPE, EMPTY_CONTEXT, source, book, chapter, "DEFAULT", null, true);
  await incomplete.startNow();
  push("s6_incomplete_cache", ["failure=" + failureText(incomplete.failure) + "|calls=" + bookHelp.calls.join(",")]);

  // s7
  reset();
  webBook.contentAwaitValue = "正文X";
  const download = repo.downloadContentTask(EMPTY_SCOPE, source, book, chapter, EMPTY_CONTEXT, "LAZY", EMPTY_CONTEXT, semaphore);
  const downloadDeferred = !download.executed;
  const argsBeforeRun = webBook.lastGetContentArgs;
  await download.startNow();
  push("s7_download_content_task", [
    "args=" + argsBeforeRun + "|deferred=" + String(downloadDeferred) + "|executed=" + String(download.executed) +
      "|result=" + nullableText(download.result) + "|awaitBook=" + nullableText(webBook.lastAwaitBookUrl) + "|awaitIndex=" + String(webBook.lastAwaitIndex),
  ]);

  // s8
  reset();
  webBook.contentAwaitValue = "正文C";
  const cache: Deferred<string> = repo.cacheContentTask(EMPTY_SCOPE, source, book, chapter, EMPTY_CONTEXT, "LAZY", EMPTY_CONTEXT);
  const cacheDeferred = !cache.executed;
  await cache.startNow();
  push("s8_cache_content_task", [
    "deferred=" + String(cacheDeferred) + "|executed=" + String(cache.executed) + "|result=" + nullableText(cache.result) +
      "|awaitBook=" + nullableText(webBook.lastAwaitBookUrl) + "|awaitIndex=" + String(webBook.lastAwaitIndex),
  ]);

  // s9
  reset();
  webBook.contentAwaitValue = "正文D";
  const awaited = repo.downloadContentTask(EMPTY_SCOPE, source, book, chapter, EMPTY_CONTEXT, "DEFAULT", EMPTY_CONTEXT, null);
  await awaited.startNow();
  push("s9_download_content_await", [
    "result=" + nullableText(awaited.result) + "|awaitBook=" + nullableText(webBook.lastAwaitBookUrl) + "|awaitIndex=" + String(webBook.lastAwaitIndex),
  ]);

  process.stdout.write(JSON.stringify(scenarios));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
