import {
  Book,
  BookChapter,
  MemFileSystem,
  STATUS_PENDING,
  STATUS_SUCCESS,
  TranslationCacheRepositoryImpl,
  joinPath,
  md5Encode,
  nameOf,
  parentOf,
} from "./translationCacheRepository.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

const fs = new MemFileSystem();
const root = "/cache";
const repo = new TranslationCacheRepositoryImpl(fs, root);
const book = new Book("测试书", "bookUrl1", "作者");
const chapter = new BookChapter(7, "第七章", "ch1");
const chapter2 = new BookChapter(12, "第十二章", "ch2");
const bookFolder = joinPath(root, book.getFolderName());

function resetRoot(): void {
  fs.deleteRecursively(root);
  fs.mkdirs(root);
}

function namesOf(dir: string, filter: (name: string) => boolean): string {
  if (!fs.exists(dir) || !fs.isDirectory(dir)) return "[]";
  const list = fs.listNames(dir).filter(filter).sort();
  return "[" + list.join(",") + "]";
}

function countChunks(dir: string): number {
  if (!fs.exists(dir) || !fs.isDirectory(dir)) return 0;
  return fs.listNames(dir).filter((name) => name.endsWith(".chunks.jsonl")).length;
}

function nullableText(value: string | null | undefined): string {
  return value === null || value === undefined ? "null" : value;
}

async function main(): Promise<void> {
  resetRoot();

  // s1
  resetRoot();
  const cacheFile = repo.getCacheFile(book, chapter, "en");
  push("s1_cache_file_name", ["name=" + nameOf(cacheFile) + "|folder=" + nullableText(parentOf(cacheFile) === null ? null : nameOf(parentOf(cacheFile) as string))]);

  // s2
  resetRoot();
  await repo.writeTranslation(book, chapter, "en", "hello");
  const read1 = await repo.readTranslation(book, chapter, "en");
  await repo.writeTranslation(book, chapter, "en", "");
  const read2 = await repo.readTranslation(book, chapter, "en");
  push("s2_write_read", ["first=" + nullableText(read1) + "|emptyAsNull=" + String(read2 === null)]);

  // s3
  const read3 = await repo.readTranslation(book, chapter, "ja");
  push("s3_read_missing", ["missing=" + String(read3 === null)]);

  // s4
  resetRoot();
  await repo.saveChunk(book, chapter, "en", 0, "orig0", repo.computeContentHash("orig0"), "p1", STATUS_SUCCESS, "译0", null);
  await repo.saveChunk(book, chapter, "en", 1, "orig1", repo.computeContentHash("orig0"), "p1", STATUS_PENDING, null, null);
  await repo.saveChunk(book, chapter, "en", 2, "orig2", repo.computeContentHash("orig2"), "p2", STATUS_SUCCESS, "译2", null);
  const byHash0 = await repo.getCachedChunks(book, chapter, "en", repo.computeContentHash("orig0"));
  const byHash2 = await repo.getCachedChunks(book, chapter, "en", repo.computeContentHash("orig2"));
  push("s4_chunks_by_hash", ["hash0=[" + byHash0.map((item) => String(item.chunkIndex)).join(", ") + "]|hash2=[" + byHash2.map((item) => String(item.chunkIndex)).join(", ") + "]"]);

  // s5
  const chunk2 = await repo.getCachedChunk(book, chapter, "en", 2);
  const chunk9 = await repo.getCachedChunk(book, chapter, "en", 9);
  push("s5_chunk_by_index", [
    "translated=" + nullableText(chunk2 === null ? null : chunk2.translatedChunkContent) +
      "|status=" + (chunk2 === null ? "null" : String(chunk2.status)) +
      "|provider=" + (chunk2 === null ? "null" : chunk2.provider) +
      "|missing=" + String(chunk9 === null),
  ]);

  // s6
  push("s6_hash_and_key", ["md5abc=" + repo.computeContentHash("abc") + "|key=" + repo.computeCacheKey("u1", 3, 5, "en")]);

  // s7
  await repo.writeTranslation(book, chapter, "en", "abc");
  await repo.writeTranslation(book, chapter, "ja", "hello");
  await repo.writeTranslation(book, chapter2, "en", "unused");
  const size = repo.getTranslationCacheSize();
  const chunkCount = countChunks(bookFolder);
  push("s7_cache_size", ["size=" + String(size) + "|chunkFilesExcluded=" + String(chunkCount) + "|totalIfCounted=" + String(size + chunkCount)]);

  // s8
  await repo.writeTranslation(book, chapter, "de", "德语");
  await repo.saveChunk(book, chapter, "de", 0, "o", repo.computeContentHash("o"), "p", STATUS_SUCCESS, "t", null);
  const deFile = joinPath(bookFolder, chapter.getFileName().replace(/\.nb$/, "") + ".de.nb");
  const beforeExists = fs.exists(deFile);
  await repo.deleteTranslation(book, chapter, "de");
  const afterExists = fs.exists(deFile);
  const afterChunks = await repo.getCachedChunks(book, chapter, "de", repo.computeContentHash("o"));
  push("s8_delete_translation", ["before=" + String(beforeExists) + "|after=" + String(afterExists) + "|chunksAfter=" + String(afterChunks.length)]);

  // s9
  resetRoot();
  await repo.writeTranslation(book, chapter2, "en", "en2");
  await repo.writeTranslation(book, chapter2, "ja", "ja2");
  await repo.deleteTranslationForBook(book, "en");
  push("s9_delete_for_book", ["nb=" + namesOf(bookFolder, (name: string) => name.endsWith(".nb")) + "|chunks=" + String(countChunks(bookFolder)) + "|exists=" + String(fs.exists(bookFolder))]);

  // s10
  await repo.saveChunk(book, chapter, "en", 0, "a", "h", "p", STATUS_SUCCESS, "t", null);
  await repo.saveChunk(book, chapter2, "ja", 0, "b", "h", "p", STATUS_SUCCESS, "t", null);
  await repo.clearAllChunkCache();
  push("s10_clear_all_chunks", ["chunks=" + String(countChunks(bookFolder)) + "|dirExists=" + String(fs.exists(bookFolder))]);

  process.stdout.write(JSON.stringify(scenarios));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
