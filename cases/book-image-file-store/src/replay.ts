// BookImageFileStore 的 TS 重放：与 harness/Main.kt 的 16 个场景逐项对应。
// 内存文件系统镜像 JVM 侧临时目录的行为：绝对路径、父目录创建、临时文件、原子替换、
// 删除语义；输出只含相对事实（存在性 / 内容 / 文件名 / 异常消息）。

import { BookImageFileStore } from "./store.ts";
import type { ByteSource, FileSystem } from "./store.ts";

type Scenario = { scenario: string; pages: { text: string }[] };
type FileRecord = { bytes: Uint8Array; lastModified: number };

const TEXT_ENCODER: TextEncoder = new TextEncoder();
const TEXT_DECODER: TextDecoder = new TextDecoder("utf-8");

const rows: Map<string, string[]> = new Map<string, string[]>();

function rec(scenario: string, text: string): void {
  const list: string[] | undefined = rows.get(scenario);
  if (list === undefined) {
    rows.set(scenario, [text]);
  } else {
    list.push(text);
  }
}

function kv(pairs: [string, string | number | boolean][]): string {
  return pairs.map((pair: [string, string | number | boolean]): string => pair[0] + "=" + String(pair[1])).join("|");
}

function normalize(path: string): string {
  const parts: string[] = path.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (part.length === 0 || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(part);
  }
  return "/" + stack.join("/");
}

class MemoryFs implements FileSystem {
  private readonly files: Map<string, FileRecord> = new Map<string, FileRecord>();
  private readonly directories: Set<string> = new Set<string>();
  private tempCounter: number = 0;

  absolute(path: string): string {
    return normalize(path);
  }

  parent(path: string): string {
    const full: string = normalize(path);
    if (full === "/") return "";
    const at: number = full.lastIndexOf("/");
    return at <= 0 ? "" : full.slice(0, at);
  }

  name(path: string): string {
    const full: string = normalize(path);
    return full.slice(full.lastIndexOf("/") + 1);
  }

  child(directory: string, childName: string): string {
    const base: string = normalize(directory);
    return base === "/" ? "/" + childName : base + "/" + childName;
  }

  isFile(path: string): boolean {
    return this.files.has(normalize(path));
  }

  isDirectory(path: string): boolean {
    return this.directories.has(normalize(path));
  }

  exists(path: string): boolean {
    const full: string = normalize(path);
    return this.files.has(full) || this.directories.has(full);
  }

  mkdirs(path: string): boolean {
    let current: string = normalize(path);
    const pending: string[] = [];
    while (current !== "" && current !== "/" && !this.directories.has(current)) {
      pending.push(current);
      const up: string = this.parent(current);
      if (up === "" || up === current) break;
      current = up;
    }
    for (const dir of pending) this.directories.add(dir);
    return true;
  }

  createFile(path: string): boolean {
    const full: string = normalize(path);
    if (this.exists(full)) return false;
    this.files.set(full, { bytes: new Uint8Array(0), lastModified: 0 });
    return true;
  }

  delete(path: string): boolean {
    const full: string = normalize(path);
    if (this.files.delete(full)) return true;
    if (!this.directories.has(full)) return false;
    let occupied: boolean = false;
    this.files.forEach((record: FileRecord, key: string): void => {
      if (key.startsWith(full + "/")) occupied = true;
    });
    this.directories.forEach((key: string): void => {
      if (key.startsWith(full + "/")) occupied = true;
    });
    if (occupied) return false;
    return this.directories.delete(full);
  }

  deleteRecursively(path: string): boolean {
    const full: string = normalize(path);
    const fileKeys: string[] = [];
    this.files.forEach((record: FileRecord, key: string): void => {
      if (key === full || key.startsWith(full + "/")) fileKeys.push(key);
    });
    for (const key of fileKeys) this.files.delete(key);
    const dirKeys: string[] = [];
    this.directories.forEach((key: string): void => {
      if (key === full || key.startsWith(full + "/")) dirKeys.push(key);
    });
    for (const key of dirKeys) this.directories.delete(key);
    return true;
  }

  length(path: string): number {
    const record: FileRecord | undefined = this.files.get(normalize(path));
    return record === undefined ? 0 : record.bytes.length;
  }

  setLastModified(path: string, time: number): boolean {
    const record: FileRecord | undefined = this.files.get(normalize(path));
    if (record === undefined) return false;
    record.lastModified = time;
    return true;
  }

  readText(path: string): string {
    const record: FileRecord | undefined = this.files.get(normalize(path));
    if (record === undefined) throw new Error("ENOENT: " + path);
    return TEXT_DECODER.decode(record.bytes);
  }

  writeText(path: string, text: string): void {
    this.writeBytes(path, TEXT_ENCODER.encode(text));
  }

  writeBytes(path: string, data: Uint8Array): void {
    this.files.set(normalize(path), { bytes: data.slice(), lastModified: 0 });
  }

  sync(path: string): void {}

  createTempFile(directory: string, prefix: string, suffix: string): string {
    while (true) {
      this.tempCounter += 1;
      const candidate: string = this.child(directory, prefix + "t" + String(this.tempCounter) + suffix);
      if (this.exists(candidate)) continue;
      this.createFile(candidate);
      return candidate;
    }
  }

  moveAtomic(source: string, target: string): void {
    const record: FileRecord | undefined = this.files.get(normalize(source));
    if (record === undefined) throw new Error("ENOENT: " + source);
    this.files.set(normalize(target), { bytes: record.bytes, lastModified: record.lastModified });
    this.files.delete(normalize(source));
  }

  rename(source: string, target: string): boolean {
    const record: FileRecord | undefined = this.files.get(normalize(source));
    if (record === undefined) return false;
    const full: string = normalize(target);
    if (this.files.has(full) || this.directories.has(full)) return false;
    this.files.set(full, record);
    this.files.delete(normalize(source));
    return true;
  }

  walk(root: string): string[] {
    const base: string = normalize(root) === "/" ? "/" : normalize(root) + "/";
    const result: string[] = [];
    this.files.forEach((record: FileRecord, key: string): void => {
      if (key.startsWith(base)) result.push(key);
    });
    return result;
  }

  listNames(directory: string): string[] {
    const base: string = normalize(directory) === "/" ? "/" : normalize(directory) + "/";
    const collected: Set<string> = new Set<string>();
    this.files.forEach((record: FileRecord, key: string): void => {
      if (!key.startsWith(base)) return;
      const rest: string = key.slice(base.length);
      if (rest.indexOf("/") < 0) collected.add(rest);
    });
    this.directories.forEach((key: string): void => {
      if (!key.startsWith(base)) return;
      const rest: string = key.slice(base.length);
      if (rest.length > 0 && rest.indexOf("/") < 0) collected.add(rest);
    });
    const result: string[] = [];
    collected.forEach((value: string): void => {
      result.push(value);
    });
    result.sort();
    return result;
  }
}

class MemorySource implements ByteSource {
  private readonly data: Uint8Array;
  private position: number = 0;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  read(target: Uint8Array, offset: number, length: number): number {
    const remaining: number = this.data.length - this.position;
    if (remaining <= 0) return -1;
    const count: number = Math.min(length, remaining);
    for (let i = 0; i < count; i += 1) target[offset + i] = this.data[this.position + i];
    this.position += count;
    return count;
  }
}

function textBytes(value: string): Uint8Array {
  return TEXT_ENCODER.encode(value);
}

function prep(fs: MemoryFs, root: string, path: string, content: string): string {
  const file: string = fs.child(root, path);
  fs.mkdirs(fs.parent(file));
  fs.writeText(file, content);
  return file;
}

function names(fs: MemoryFs, directory: string): string {
  const list: string[] = fs.listNames(directory);
  return list.length === 0 ? "-" : list.join(",");
}

function markerOf(fs: MemoryFs, file: string): string {
  return fs.child(fs.child(fs.parent(file), ".online"), fs.name(file));
}

function indexOf(fs: MemoryFs, file: string): string {
  return fs.child(fs.child(fs.parent(file), ".downloads"), fs.name(file));
}

function accessTimes(path: string): number {
  const base: string = path.slice(path.lastIndexOf("/") + 1);
  if (base === "a.jpg") return 1;
  if (base === "b.jpg") return 2;
  if (base === "c.jpg") return 3;
  return 0;
}

function newFs(): MemoryFs {
  return new MemoryFs();
}

// s1: pin 只登记租约；带租约的文件不能被 deleteIfIdle 删除，close 幂等。
{
  const fs = newFs();
  const root = "/mfs/s1";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const a = prep(fs, root, "img/a.jpg", "abc");
  const lease = store.pin(a);
  rec("s1_pin_lease", kv([["online", store.isOnline(a)], ["download", store.isExplicitDownload(a)]]));
  rec("s1_pin_lease", kv([["leased_delete", store.deleteIfIdle(a)], ["exists", fs.exists(a)]]));
  lease.close();
  rec("s1_pin_lease", kv([["closed_delete", store.deleteIfIdle(a)], ["exists", fs.exists(a)]]));
  lease.close();
  rec("s1_pin_lease", kv([["double_close", true], ["exists", fs.exists(a)]]));
}

// s2: 在线标记的建立 / 重复建立 / 关闭 / 重复关闭 / touch 对不存在标记的空操作。
{
  const fs = newFs();
  const root = "/mfs/s2";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const b = prep(fs, root, "img/b.jpg", "abc");
  rec("s2_online_cycle", kv([["initial_online", store.isOnline(b)], ["initial_marker", fs.isFile(markerOf(fs, b))]]));
  store.setOnline(b, true);
  rec("s2_online_cycle", kv([["online", store.isOnline(b)], ["marker", fs.isFile(markerOf(fs, b))]]));
  store.setOnline(b, true);
  rec("s2_online_cycle", kv([["repeat_online", store.isOnline(b)], ["repeat_marker", fs.isFile(markerOf(fs, b))]]));
  store.touch(b);
  rec("s2_online_cycle", kv([["touch_marker", fs.isFile(markerOf(fs, b))]]));
  store.setOnline(b, false);
  rec("s2_online_cycle", kv([["offline", store.isOnline(b)], ["offline_marker", fs.isFile(markerOf(fs, b))]]));
  store.touch(b);
  store.setOnline(b, false);
  rec("s2_online_cycle", kv([["repeat_offline", store.isOnline(b)], ["repeat_offline_marker", fs.isFile(markerOf(fs, b))]]));
}

// s3: 显式下载文件拒绝被标记为在线；章节键按 index 精确匹配。
{
  const fs = newFs();
  const root = "/mfs/s3";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const c = prep(fs, root, "img/c.jpg", "abc");
  store.retainDownload(c, "c1");
  rec("s3_explicit_blocks_online", kv([["download", store.isExplicitDownload(c)], ["online", store.isOnline(c)], ["idx", fs.isFile(indexOf(fs, c))]]));
  rec("s3_explicit_blocks_online", kv([["c1", store.hasDownloadChapter(c, "c1")], ["c2", store.hasDownloadChapter(c, "c2")]]));
  store.setOnline(c, true);
  rec("s3_explicit_blocks_online", kv([["after_online", store.isOnline(c)], ["after_marker", fs.isFile(markerOf(fs, c))]]));
}

// s4: 保留下载章节会清掉在线标记，并且多次保留累积章节键。
{
  const fs = newFs();
  const root = "/mfs/s4";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const d = prep(fs, root, "img/d.jpg", "abc");
  store.setOnline(d, true);
  rec("s4_retain_clears_online", kv([["pre_online", store.isOnline(d)], ["pre_marker", fs.isFile(markerOf(fs, d))]]));
  store.retainDownload(d, "c1");
  store.retainDownload(d, "c2");
  rec("s4_retain_clears_online", kv([["post_online", store.isOnline(d)], ["c1", store.hasDownloadChapter(d, "c1")], ["c2", store.hasDownloadChapter(d, "c2")], ["idx", fs.isFile(indexOf(fs, d))]]));
}

// s5: index 的版本号决定是否采信章节键。
{
  const fs = newFs();
  const root = "/mfs/s5";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const e = prep(fs, root, "img/e.jpg", "abc");
  const index: string = indexOf(fs, e);
  fs.mkdirs(fs.parent(index));
  fs.writeText(index, "chapter.c1=explicit\n");
  rec("s5_index_schema", kv([["missing_version", store.hasDownloadChapter(e, "c1")]]));
  fs.writeText(index, "version=2\nchapter.c1=explicit\n");
  rec("s5_index_schema", kv([["version2", store.hasDownloadChapter(e, "c1")]]));
  fs.writeText(index, "version=1\nchapter.c1=explicit\n");
  rec("s5_index_schema", kv([["version1", store.hasDownloadChapter(e, "c1")], ["other", store.hasDownloadChapter(e, "c9")]]));
}

// s6: 预算清理按访问时间从旧到新淘汰；降到预算内后停止。
{
  const fs = newFs();
  const root = "/mfs/s6";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, accessTimes, (path: string): boolean => fs.length(path) > 0);
  const a = prep(fs, root, "img/a.jpg", "0123456789");
  const b = prep(fs, root, "img/b.jpg", "0123456789");
  const c = prep(fs, root, "img/c.jpg", "0123456789");
  store.setOnline(a, true);
  store.setOnline(b, true);
  store.setOnline(c, true);
  store.trimOnlineCache(root, 25);
  rec("s6_trim_evicts_oldest", kv([["a", fs.exists(a)], ["b", fs.exists(b)], ["c", fs.exists(c)]]));
  rec("s6_trim_evicts_oldest", kv([["marker_a", fs.isFile(markerOf(fs, a))], ["marker_b", fs.isFile(markerOf(fs, b))], ["marker_c", fs.isFile(markerOf(fs, c))]]));
}

// s7: 显式下载文件不进候选；带租约的文件删不动，也不扣减总额。
{
  const fs = newFs();
  const root = "/mfs/s7";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, accessTimes, (path: string): boolean => fs.length(path) > 0);
  const a = prep(fs, root, "img/a.jpg", "0123456789");
  const b = prep(fs, root, "img/b.jpg", "0123456789");
  const c = prep(fs, root, "img/c.jpg", "0123456789");
  store.retainDownload(a, "c1");
  store.setOnline(b, true);
  store.setOnline(c, true);
  const lease = store.pin(b);
  store.trimOnlineCache(root, 0);
  rec("s7_trim_skips_explicit_and_leased", kv([["a", fs.exists(a)], ["b", fs.exists(b)], ["c", fs.exists(c)]]));
  rec("s7_trim_skips_explicit_and_leased", kv([["explicit", store.isExplicitDownload(a)], ["chapter", store.hasDownloadChapter(a, "c1")], ["marker_b", fs.isFile(markerOf(fs, b))]]));
  lease.close();
}

// s8: 子树里的租约同样阻止父目录清理。
{
  const fs = newFs();
  const root = "/mfs/s8";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const dir = fs.child(root, "tiles");
  fs.mkdirs(dir);
  const child = prep(fs, root, "tiles/0.jpg", "abc");
  const childLease = store.pin(child);
  rec("s8_delete_if_idle_children", kv([["child_leased", store.deleteIfIdle(dir)], ["dir", fs.exists(dir)]]));
  const dirLease = store.pin(dir);
  rec("s8_delete_if_idle_children", kv([["both_leased", store.deleteIfIdle(dir)], ["dir", fs.exists(dir)]]));
  childLease.close();
  rec("s8_delete_if_idle_children", kv([["child_closed", store.deleteIfIdle(dir)], ["dir", fs.exists(dir)]]));
  dirLease.close();
  rec("s8_delete_if_idle_children", kv([["free", store.deleteIfIdle(dir, (path: string): boolean => fs.deleteRecursively(path))], ["dir", fs.exists(dir)], ["child", fs.exists(child)]]));
}

// s9: 迁移同时保护源与目标；任一有租约则整次不迁移。
{
  const fs = newFs();
  const root = "/mfs/s9";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const source = prep(fs, root, "a/tile.jpg", "xyz");
  fs.mkdirs(fs.child(root, "b"));
  const target = fs.child(root, "b/tile.jpg");
  const srcLease = store.pin(source);
  rec("s9_move_if_idle", kv([["src_leased", store.moveIfIdle(source, target, (s: string, d: string): boolean => fs.rename(s, d))], ["src", fs.exists(source)], ["dst", fs.exists(target)]]));
  srcLease.close();
  const dstLease = store.pin(target);
  rec("s9_move_if_idle", kv([["dst_leased", store.moveIfIdle(source, target, (s: string, d: string): boolean => fs.rename(s, d))], ["src", fs.exists(source)], ["dst", fs.exists(target)]]));
  dstLease.close();
  rec("s9_move_if_idle", kv([["free", store.moveIfIdle(source, target, (s: string, d: string): boolean => fs.rename(s, d))], ["src", fs.exists(source)], ["dst", fs.exists(target)], ["content", fs.exists(target) ? fs.readText(target) : "-"]]));
}

// s10: withFileLock 期间条目在册（清理被拒），退出后条目回收（清理放行）。
{
  const fs = newFs();
  const root = "/mfs/s10";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const file = prep(fs, root, "w/a.jpg", "abc");
  let inside = true;
  store.withFileLock(file, (): void => {
    inside = store.deleteIfIdle(file, (path: string): boolean => true);
  });
  const after = store.deleteIfIdle(file, (path: string): boolean => true);
  rec("s10_with_file_lock", kv([["inside", inside], ["after", after], ["exists", fs.exists(file)]]));
}

// s11: 有效性 = 存在文件 + 非空 + 校验器通过。
{
  const fs = newFs();
  const root = "/mfs/s11";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.name(path) !== "bad.jpg" && fs.readText(path).startsWith("a"));
  const empty = prep(fs, root, "v/empty.jpg", "");
  const ok = prep(fs, root, "v/ok.jpg", "abc");
  const bad = prep(fs, root, "v/bad.jpg", "abc");
  const missing = fs.child(root, "v/none.jpg");
  rec("s11_is_valid", kv([["empty", store.isValid(empty)], ["ok", store.isValid(ok)], ["bad", store.isValid(bad)], ["missing", store.isValid(missing)]]));
}

// s12: 写入走临时文件 + 同目录原子替换，结束后目录里只剩目标文件。
{
  const fs = newFs();
  const root = "/mfs/s12";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const file = prep(fs, root, "w/a.jpg", "old");
  store.write(file, new MemorySource(textBytes("newdata")));
  rec("s12_write_replaces", kv([["content", fs.readText(file)], ["len", fs.length(file)], ["files", names(fs, fs.parent(file))]]));
}

// s13: 数据无效时抛异常，旧文件保持原样，临时文件不残留。
{
  const fs = newFs();
  const root = "/mfs/s13";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.readText(path).startsWith("ok:"));
  const file = prep(fs, root, "w/a.jpg", "ok:old");
  let error = "-";
  try {
    store.write(file, new MemorySource(textBytes("bad")));
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : "-";
  }
  rec("s13_write_invalid_keeps_old", kv([["error", error], ["content", fs.readText(file)], ["files", names(fs, fs.parent(file))]]));
}

// s14: ensureActive 抛错时中止写入，旧文件保持原样，临时文件不残留。
{
  const fs = newFs();
  const root = "/mfs/s14";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.readText(path).startsWith("ok:"));
  const file = prep(fs, root, "w/a.jpg", "ok:old");
  let calls = 0;
  let error = "-";
  try {
    store.write(file, new MemorySource(textBytes("ok:newdata")), (): void => {
      calls += 1;
      if (calls > 1) throw new Error("cancelled");
    });
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : "-";
  }
  rec("s14_write_ensure_active", kv([["error", error], ["calls", calls], ["content", fs.readText(file)], ["files", names(fs, fs.parent(file))]]));
}

// s15: 目标父目录缺失时由写入路径创建。
{
  const fs = newFs();
  const root = "/mfs/s15";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  const file = fs.child(root, "x/y/z/a.jpg");
  store.write(file, new MemorySource(textBytes("ok:hello")));
  rec("s15_write_creates_parents", kv([["exists", fs.exists(file)], ["content", fs.exists(file) ? fs.readText(file) : "-"], ["files", names(fs, fs.parent(file))]]));
}

// s16: 负预算属于非法参数（require 前置断言）。
{
  const fs = newFs();
  const root = "/mfs/s16";
  fs.mkdirs(root);
  const store = new BookImageFileStore(fs, (path: string): number => 0, (path: string): boolean => fs.length(path) > 0);
  let error = "-";
  try {
    store.trimOnlineCache(root, -1);
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : "-";
  }
  rec("s16_trim_negative_budget", kv([["error", error]]));
}

const output: Scenario[] = [];
rows.forEach((list: string[], name: string): void => {
  output.push({ scenario: name, pages: list.map((text: string): { text: string } => ({ text: text })) });
});
console.log(JSON.stringify(output));
