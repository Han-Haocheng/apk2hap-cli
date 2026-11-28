#!/usr/bin/env node
/**
 * cli/corpus.ts —— 真实数据抽样 / 过滤 / 双实现分歧（替换每个切片的一次性脚本）。
 *
 * 零依赖、确定性、不联网；jsonl/tsv/txt 输入按行流式读取（sample 的 head/tail/random 单遍，
 * stratified 两遍；filter 单遍），不会一次性把大文件读进内存。.json（对象数组）需要整文件解析。
 *
 * 用法：
 *   node cli/corpus.ts sample --input <json|jsonl|tsv|txt> --n <n> [--seed <s>]
 *        [--strategy random|head|tail|stratified] [--key <field>] [--out <path>]
 *        [--format jsonl|json] [--json|--md]
 *   node cli/corpus.ts filter --input <file> --where <field=value|field~substring> ...
 *        [--out <path>] [--format jsonl|json] [--json|--md]
 *   node cli/corpus.ts diff --a <jsonl> --b <jsonl> [--key <field>] [--fields a,b]
 *        [--out <path>] [--json|--md]
 *
 * 输出约定：
 *   - sample/filter：记录写 --out（缺省写 stdout，格式 --format，默认 JSONL）；统计/报告写
 *     stdout（缺省即记录写 stdout 时改写到 stderr，避免混在一起）；
 *   - diff：报告写 stdout 或 --out（--json = JSON，--md = Markdown，缺省人类摘要；给了 --out
 *     但没给 --json/--md 时按 JSON 写）；
 *   - 所有排序固定（key 升序 / 字段名升序 / 分布按 count 降序再 value 升序），输出不含时间戳。
 *
 * 退出码：
 *   0 = 成功（diff 两边完全一致）
 *   1 = diff 发现差异；或运行时失败（文件解析失败、key 重复/缺失、写文件失败）
 *   2 = 用法 / 参数错误（含输入文件不存在、未知子命令/参数、非法 n/strategy/format/where）
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXIT_DIFF, EXIT_OK, EXIT_USAGE } from '../exit-codes.ts';

const TOOL = 'corpus';

const STRATEGIES = new Set(['random', 'head', 'tail', 'stratified']);
const RECORD_FORMATS = new Set(['jsonl', 'json']);

const USAGE = [
  '用法：',
  '  node cli/corpus.ts sample --input <json|jsonl|tsv|txt> --n <n> [--seed <s>]',
  '       [--strategy random|head|tail|stratified] [--key <field>] [--out <path>]',
  '       [--format jsonl|json] [--json|--md]',
  '  node cli/corpus.ts filter --input <file> --where <field=value|field~substring> ...',
  '       [--out <path>] [--format jsonl|json] [--json|--md]',
  '  node cli/corpus.ts diff --a <jsonl> --b <jsonl> [--key <field>] [--fields a,b]',
  '       [--out <path>] [--json|--md]',
  '',
  'sample：确定性抽样。head/tail 取前/后 n 条；random 用 seed 做水库采样；stratified 按 --key',
  '        分层（先数每组大小，再按比例分配名额 + 余数按小数部分/组名分配，组内水库采样）。',
  'filter：--where 可重复，全部 AND；field=value 精确匹配（字符串化后比较），field~substr 子串匹配；',
  '        字段不存在视为不匹配。',
  'diff：按 --key 对齐（缺省按记录下标），逐字段比较；只比较 --fields 列出的字段。输出',
  '      same/diff/onlyA/onlyB。',
  '',
  '格式：jsonl（每行一个 JSON 对象）/ tsv（首行表头）/ txt（每行一个 {line} 对象）/',
  '      json（对象数组，需要整文件解析）。',
  '退出码：0 成功 / diff 一致；1 diff 有差异或运行时失败；2 用法/参数错误。',
];

class UsageError extends Error {}
class RuntimeFailure extends Error {}

interface ParsedArgs {
  values: Map<string, string[]>;
  flags: Set<string>;
}

function parseArgs(argv: string[], valueFlags: Set<string>, boolFlags: Set<string>, multiFlags: Set<string>): ParsedArgs {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  const seen = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new UsageError('无法识别的参数：' + token);
    const eq = token.indexOf('=');
    const name = eq > 2 ? token.slice(2, eq) : token.slice(2);
    const inline = eq > 2 ? token.slice(eq + 1) : null;
    if (valueFlags.has(name)) {
      if (!multiFlags.has(name) && seen.has(name)) throw new UsageError('参数重复：--' + name);
      seen.add(name);
      let value = inline;
      if (value === null) {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--')) throw new UsageError('参数 --' + name + ' 缺少取值');
        value = next;
        index++;
      }
      if (value === '') throw new UsageError('参数 --' + name + ' 不能为空');
      const list = values.get(name) ?? [];
      list.push(value);
      values.set(name, list);
      continue;
    }
    if (boolFlags.has(name)) {
      if (seen.has(name)) throw new UsageError('参数重复：--' + name);
      seen.add(name);
      if (inline !== null) throw new UsageError('参数 --' + name + ' 不接受取值');
      flags.add(name);
      continue;
    }
    throw new UsageError('未知参数：--' + name);
  }
  return { values, flags };
}

function one(args: ParsedArgs, name: string): string | null {
  const list = args.values.get(name);
  return list === undefined ? null : list[list.length - 1];
}

function required(args: ParsedArgs, name: string): string {
  const value = one(args, name);
  if (value === null) throw new UsageError('缺少 --' + name);
  return value;
}

function many(args: ParsedArgs, name: string): string[] {
  return args.values.get(name) ?? [];
}

function reportFlags(args: ParsedArgs): 'human' | 'json' | 'md' {
  const json = args.flags.has('json');
  const md = args.flags.has('md');
  if (json && md) throw new UsageError('--json 与 --md 只能二选一');
  return json ? 'json' : md ? 'md' : 'human';
}

function recordFormat(args: ParsedArgs): 'jsonl' | 'json' {
  const value = one(args, 'format') ?? 'jsonl';
  if (!RECORD_FORMATS.has(value)) throw new UsageError('--format 只支持 jsonl / json，实际：' + value);
  return value as 'jsonl' | 'json';
}

function positiveInt(name: string, raw: string): number {
  if (!/^\d+$/.test(raw)) throw new UsageError('--' + name + ' 需要正整数，实际：' + raw);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw new UsageError('--' + name + ' 需要正整数，实际：' + raw);
  return value;
}

function resolveInput(raw: string): string {
  const path = resolve(raw);
  if (!existsSync(path)) throw new UsageError('输入文件不存在：' + raw);
  if (!statSync(path).isFile()) throw new UsageError('输入不是文件：' + raw);
  return path;
}

function normalizeText(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function formatOf(path: string): 'json' | 'jsonl' | 'tsv' | 'txt' {
  const ext = extname(path).toLowerCase();
  if (ext === '.json') return 'json';
  if (ext === '.tsv') return 'tsv';
  if (ext === '.txt') return 'txt';
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl';
  return 'jsonl';
}

async function readLines(path: string, onLine: (line: string, index: number) => void): Promise<void> {
  const stream = createReadStream(path, { encoding: 'utf8' });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    let index = 0;
    for await (const line of reader) {
      onLine(line, index);
      index++;
    }
  } finally {
    reader.close();
    stream.close();
  }
}

/** 解析首行表头（支持 TSV 的引号/双引号转义）。 */
function splitTsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const ch = line[index];
    if (quoted) {
      if (ch === '"') {
        if (line[index + 1] === '"') { current += '"'; index++; continue; }
        quoted = false;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' && current.length === 0) { quoted = true; continue; }
    if (ch === '\t') { fields.push(current); current = ''; continue; }
    current += ch;
  }
  fields.push(current);
  return fields;
}

function assertRecord(value: unknown, where: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new RuntimeFailure(where + '：记录必须是 JSON 对象（数组/标量不支持）');
  }
  return value as Record<string, unknown>;
}

/** 流式遍历记录；返回读取的记录数。 */
async function forEachRecord(path: string, handler: (record: Record<string, unknown>, index: number) => void): Promise<number> {
  const format = formatOf(path);
  if (format === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(normalizeText(readFileSync(path, 'utf8')));
    } catch (error) {
      throw new RuntimeFailure('JSON 解析失败：' + path + '：' + (error as Error).message);
    }
    if (!Array.isArray(parsed)) throw new RuntimeFailure('JSON 输入必须是对象数组：' + path);
    parsed.forEach((item, index) => handler(assertRecord(item, path + '#' + (index + 1)), index));
    return parsed.length;
  }
  let count = 0;
  if (format === 'tsv') {
    let header: string[] | null = null;
    await readLines(path, (line) => {
      const text = line.replace(/\r$/, '');
      if (text.trim() === '') return;
      if (header === null) {
        header = splitTsvLine(text).map((name) => name.trim());
        if (header.length === 0 || header.some((name) => name === '')) {
          throw new RuntimeFailure('TSV 表头含空列：' + path);
        }
        return;
      }
      const values = splitTsvLine(text);
      const record: Record<string, unknown> = {};
      header.forEach((name, column) => { record[name] = values[column] ?? ''; });
      handler(record, count);
      count++;
    });
    return count;
  }
  await readLines(path, (line) => {
    const text = line.replace(/\r$/, '');
    if (format === 'txt') {
      if (text.trim() === '') return;
      handler({ line: text }, count);
      count++;
      return;
    }
    if (text.trim() === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new RuntimeFailure('JSONL 解析失败：' + path + ' 第 ' + (count + 1) + ' 条：' + (error as Error).message);
    }
    handler(assertRecord(parsed, path + '#' + (count + 1)), count);
    count++;
  });
  return count;
}

// ---------------------------------------------------------------- 确定性 PRNG

function hashSeed(seed: string): number {
  let hash = 2166136261 >>> 0;
  for (const ch of seed) {
    hash ^= ch.codePointAt(0) as number;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- 采样

interface SampleOptions {
  input: string;
  n: number;
  seed: string;
  strategy: string;
  key: string | null;
  out: string | null;
  format: 'jsonl' | 'json';
  report: 'human' | 'json' | 'md';
}

interface SampledRecord {
  index: number;
  record: Record<string, unknown>;
}

function valueText(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function recordValue(record: Record<string, unknown>, key: string | null): string {
  return key === null ? JSON.stringify(record) : valueText(record[key]);
}

async function sampleRecords(options: SampleOptions): Promise<{ records: SampledRecord[]; read: number }> {
  const selected: SampledRecord[] = [];
  const random = mulberry32(hashSeed(options.seed));
  if (options.strategy === 'head' || options.strategy === 'tail') {
    const buffer: SampledRecord[] = [];
    const read = await forEachRecord(options.input, (record, index) => {
      if (options.strategy === 'head') {
        if (selected.length < options.n) selected.push({ index, record });
        return;
      }
      buffer.push({ index, record });
      if (buffer.length > options.n) buffer.shift();
    });
    if (options.strategy === 'tail') selected.push(...buffer);
    return { records: selected, read };
  }
  if (options.strategy === 'random') {
    const read = await forEachRecord(options.input, (record, index) => {
      if (index < options.n) {
        selected.push({ index, record });
        return;
      }
      const slot = Math.floor(random() * (index + 1));
      if (slot < options.n) selected[slot] = { index, record };
    });
    selected.sort((a, b) => a.index - b.index);
    return { records: selected, read };
  }

  // stratified：两遍。第一遍数每组大小，第二遍按分配名额做组内水库采样。
  if (options.key === null) throw new UsageError('--strategy stratified 需要 --key <字段>');
  const key = options.key;
  const counts = new Map<string, number>();
  let read = 0;
  let pass = 0;
  while (pass < 2) {
    const quota = new Map<string, number>();
    if (pass === 1) {
      const total = read;
      const target = Math.min(options.n, total);
      const groups = [...counts.keys()].sort();
      const fractional: { group: string; fraction: number }[] = [];
      let assigned = 0;
      for (const group of groups) {
        const size = counts.get(group) ?? 0;
        const exact = (target * size) / total;
        const base = Math.floor(exact);
        quota.set(group, Math.min(base, size));
        assigned += Math.min(base, size);
        fractional.push({ group, fraction: exact - base });
      }
      fractional.sort((a, b) => (b.fraction !== a.fraction ? b.fraction - a.fraction : a.group.localeCompare(b.group)));
      for (const item of fractional) {
        if (assigned >= target) break;
        const current = quota.get(item.group) ?? 0;
        const size = counts.get(item.group) ?? 0;
        if (current >= size) continue;
        quota.set(item.group, current + 1);
        assigned++;
      }
    }
    const reservoirs = new Map<string, SampledRecord[]>();
    await forEachRecord(options.input, (record, index) => {
      const group = valueText(record[key]);
      if (pass === 0) {
        counts.set(group, (counts.get(group) ?? 0) + 1);
        read++;
        return;
      }
      const members = reservoirs.get(group) ?? [];
      const limit = quota.get(group) ?? 0;
      if (limit === 0) return;
      if (members.length < limit) {
        members.push({ index, record });
      } else {
        const slot = Math.floor(random() * (members.length + 1));
        if (slot < limit) members[slot] = { index, record };
      }
      reservoirs.set(group, members);
    });
    pass++;
    if (pass === 2) {
      const groups = [...reservoirs.keys()].sort();
      for (const group of groups) {
        const members = (reservoirs.get(group) ?? []).slice().sort((a, b) => a.index - b.index);
        selected.push(...members);
      }
    }
  }
  return { records: selected, read };
}

function renderRecords(records: Record<string, unknown>[], format: 'jsonl' | 'json'): string {
  if (format === 'json') return JSON.stringify(records, null, 2) + '\n';
  return records.map((record) => JSON.stringify(record)).join('\n') + (records.length > 0 ? '\n' : '');
}

function distributionOf(values: string[], limit = 10): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.value.localeCompare(b.value)))
    .slice(0, limit);
}

interface SampleStats {
  totals: { read: number; kept: number; unique: number };
  key: string | null;
  distribution: { value: string; count: number }[];
}

async function commandSample(argv: string[]): Promise<number> {
  const args = parseArgs(argv,
    new Set(['input', 'n', 'seed', 'strategy', 'key', 'out', 'format']),
    new Set(['json', 'md', 'help']), new Set());
  if (args.flags.has('help')) { process.stdout.write(USAGE.join('\n') + '\n'); return EXIT_OK; }
  const options: SampleOptions = {
    input: resolveInput(required(args, 'input')),
    n: positiveInt('n', required(args, 'n')),
    seed: one(args, 'seed') ?? '0',
    strategy: one(args, 'strategy') ?? 'random',
    key: one(args, 'key'),
    out: one(args, 'out'),
    format: recordFormat(args),
    report: reportFlags(args),
  };
  if (!STRATEGIES.has(options.strategy)) {
    throw new UsageError('--strategy 只支持 random|head|tail|stratified，实际：' + options.strategy);
  }
  if (options.strategy === 'stratified' && options.key === null) throw new UsageError('--strategy stratified 需要 --key <字段>');
  const sampled = await sampleRecords(options);
  const values = sampled.records.map((item) => recordValue(item.record, options.key));
  const stats: SampleStats = {
    totals: { read: sampled.read, kept: sampled.records.length, unique: new Set(values).size },
    key: options.key,
    distribution: distributionOf(values),
  };
  const recordsText = renderRecords(sampled.records.map((item) => item.record), options.format);
  if (options.out !== null) {
    writeOutput(options.out, recordsText);
    process.stdout.write(renderSampleReport(options, stats));
  } else {
    process.stdout.write(recordsText);
    if (options.report !== 'human') process.stderr.write(renderSampleReport(options, stats));
  }
  return EXIT_OK;
}

function renderSampleReport(options: SampleOptions, stats: SampleStats): string {
  if (options.report === 'json') {
    return JSON.stringify({ tool: TOOL, command: 'sample', input: options.input, strategy: options.strategy, seed: options.seed, n: options.n, key: options.key, format: options.format, totals: stats.totals, distribution: stats.distribution }, null, 2) + '\n';
  }
  if (options.report === 'md') {
    const lines = ['# corpus sample', '', '- input：' + options.input, '- strategy：' + options.strategy + '；seed：' + options.seed + '；n：' + options.n + '；key：' + (options.key ?? '（无）'), '- 读取 ' + stats.totals.read + ' 条；保留 ' + stats.totals.kept + ' 条；唯一值 ' + stats.totals.unique, '', '## 分布（前 ' + stats.distribution.length + '）', '', '| value | count |', '| --- | ---: |'];
    for (const item of stats.distribution) lines.push('| ' + item.value + ' | ' + item.count + ' |');
    return lines.join('\n') + '\n';
  }
  return '抽样完成：读取 ' + stats.totals.read + ' 条 / 保留 ' + stats.totals.kept + ' 条 / 唯一值 ' + stats.totals.unique + '\n';
}

function writeOutput(path: string, text: string): void {
  try {
    mkdirSync(dirname(resolve(path)), { recursive: true });
    writeFileSync(resolve(path), text, 'utf8');
  } catch (error) {
    throw new RuntimeFailure('写文件失败：' + path + '：' + (error as Error).message);
  }
}

// ---------------------------------------------------------------- 过滤

interface WhereClause {
  field: string;
  op: '=' | '~';
  value: string;
  raw: string;
}

function parseWhere(raw: string): WhereClause {
  const eq = raw.indexOf('=');
  const tilde = raw.indexOf('~');
  const candidates = [eq, tilde].filter((index) => index >= 0);
  if (candidates.length === 0) throw new UsageError('--where 需要 field=value 或 field~substring，实际：' + raw);
  const cut = Math.min(...candidates);
  const field = raw.slice(0, cut);
  if (field.trim() === '') throw new UsageError('--where 缺少字段名：' + raw);
  return { field, op: raw[cut] as '=' | '~', value: raw.slice(cut + 1), raw };
}

function matchesWhere(record: Record<string, unknown>, clause: WhereClause): boolean {
  const value = record[clause.field];
  if (value === undefined) return false;
  const text = valueText(value);
  return clause.op === '=' ? text === clause.value : text.includes(clause.value);
}

async function commandFilter(argv: string[]): Promise<number> {
  const args = parseArgs(argv,
    new Set(['input', 'where', 'out', 'format']),
    new Set(['json', 'md', 'help']), new Set(['where']));
  if (args.flags.has('help')) { process.stdout.write(USAGE.join('\n') + '\n'); return EXIT_OK; }
  const input = resolveInput(required(args, 'input'));
  const where = many(args, 'where').map(parseWhere);
  if (where.length === 0) throw new UsageError('filter 至少需要一个 --where');
  const out = one(args, 'out');
  const format = recordFormat(args);
  const report = reportFlags(args);
  const kept: Record<string, unknown>[] = [];
  const read = await forEachRecord(input, (record) => {
    if (where.every((clause) => matchesWhere(record, clause))) kept.push(record);
  });
  const recordsText = renderRecords(kept, format);
  if (out !== null) writeOutput(out, recordsText); else process.stdout.write(recordsText);
  const stats = { tool: TOOL, command: 'filter', input, filters: where.map((clause) => clause.raw), totals: { read, kept: kept.length }, format };
  if (out !== null) {
    if (report === 'json') process.stdout.write(JSON.stringify(stats, null, 2) + '\n');
    else if (report === 'md') process.stdout.write('# corpus filter\n\n- input：' + input + '\n- 过滤后 ' + kept.length + ' / ' + read + ' 条\n- where：' + stats.filters.join('；') + '\n');
    else process.stdout.write('过滤完成：' + kept.length + ' / ' + read + ' 条\n');
  } else if (report !== 'human') {
    process.stderr.write(JSON.stringify(stats, null, 2) + '\n');
  }
  return EXIT_OK;
}

// ---------------------------------------------------------------- 双实现 diff

interface DiffField {
  field: string;
  a: unknown;
  b: unknown;
}

interface DiffReport {
  tool: string;
  command: 'diff';
  a: string;
  b: string;
  key: string | null;
  fields: string[] | null;
  totals: { a: number; b: number; same: number; diff: number; onlyA: number; onlyB: number };
  same: string[];
  diff: { key: string; fields: DiffField[] }[];
  onlyA: string[];
  onlyB: string[];
}

async function loadKeyed(path: string, key: string | null): Promise<Map<string, Record<string, unknown>>> {
  const map = new Map<string, Record<string, unknown>>();
  await forEachRecord(path, (record, index) => {
    let identity: string;
    if (key === null) {
      identity = String(index);
    } else {
      if (record[key] === undefined) throw new RuntimeFailure('记录缺少 --key 字段 ' + key + '：' + path + '#' + (index + 1));
      identity = valueText(record[key]);
    }
    if (map.has(identity)) throw new RuntimeFailure('--key 重复：' + key + '=' + identity + '（' + path + '）');
    map.set(identity, record);
  });
  return map;
}

function fieldNames(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort();
}

function compareRecords(a: Record<string, unknown>, b: Record<string, unknown>, fields: string[]): DiffField[] {
  const diffs: DiffField[] = [];
  for (const field of fields) {
    const left = a[field];
    const right = b[field];
    if (JSON.stringify(left) !== JSON.stringify(right)) diffs.push({ field, a: left, b: right });
  }
  return diffs;
}

async function commandDiff(argv: string[]): Promise<number> {
  const args = parseArgs(argv,
    new Set(['a', 'b', 'key', 'fields', 'out']),
    new Set(['json', 'md', 'help']), new Set());
  if (args.flags.has('help')) { process.stdout.write(USAGE.join('\n') + '\n'); return EXIT_OK; }
  const aPath = resolveInput(required(args, 'a'));
  const bPath = resolveInput(required(args, 'b'));
  const key = one(args, 'key');
  const fieldsRaw = one(args, 'fields');
  const fields = fieldsRaw === null ? null : fieldsRaw.split(',').map((field) => field.trim()).filter((field) => field !== '');
  if (fields !== null && fields.length === 0) throw new UsageError('--fields 不能为空');
  const report = reportFlags(args);
  const left = await loadKeyed(aPath, key);
  const right = await loadKeyed(bPath, key);
  const allKeys = [...new Set([...left.keys(), ...right.keys()])].sort();
  const same: string[] = [];
  const diff: { key: string; fields: DiffField[] }[] = [];
  const onlyA: string[] = [];
  const onlyB: string[] = [];
  for (const identity of allKeys) {
    const a = left.get(identity);
    const b = right.get(identity);
    if (a !== undefined && b !== undefined) {
      const compareFields = fields ?? [...new Set([...fieldNames(a), ...fieldNames(b)])].sort();
      const diffs = compareRecords(a, b, compareFields);
      if (diffs.length === 0) same.push(identity); else diff.push({ key: identity, fields: diffs });
      continue;
    }
    if (a !== undefined) onlyA.push(identity); else onlyB.push(identity);
  }
  const reportData: DiffReport = {
    tool: TOOL, command: 'diff', a: aPath, b: bPath, key, fields,
    totals: { a: left.size, b: right.size, same: same.length, diff: diff.length, onlyA: onlyA.length, onlyB: onlyB.length },
    same, diff, onlyA, onlyB,
  };
  const out = one(args, 'out');
  const format = out === null ? report : (report === 'human' ? 'json' : report);
  const text = format === 'json'
    ? JSON.stringify(reportData, null, 2) + '\n'
    : format === 'md'
      ? renderDiffMd(reportData)
      : renderDiffHuman(reportData);
  if (out !== null) writeOutput(out, text); else process.stdout.write(text);
  return reportData.totals.diff === 0 && reportData.totals.onlyA === 0 && reportData.totals.onlyB === 0 ? EXIT_OK : EXIT_DIFF;
}

function renderDiffHuman(report: DiffReport): string {
  const lines = ['diff ' + report.a + '  vs  ' + report.b];
  lines.push('key=' + (report.key ?? '（按下标）') + '  same ' + report.totals.same + ' / diff ' + report.totals.diff +
    ' / onlyA ' + report.totals.onlyA + ' / onlyB ' + report.totals.onlyB);
  for (const item of report.diff.slice(0, 20)) {
    lines.push('  [' + item.key + '] ' + item.fields.map((field) => field.field + ': ' + JSON.stringify(field.a) + ' → ' + JSON.stringify(field.b)).join('; '));
  }
  if (report.diff.length > 20) lines.push('  ...（共 ' + report.diff.length + ' 条，完整见 --json/--out）');
  if (report.onlyA.length > 0) lines.push('  onlyA: ' + report.onlyA.slice(0, 20).join(', ') + (report.onlyA.length > 20 ? ' ...' : ''));
  if (report.onlyB.length > 0) lines.push('  onlyB: ' + report.onlyB.slice(0, 20).join(', ') + (report.onlyB.length > 20 ? ' ...' : ''));
  return lines.join('\n') + '\n';
}

function renderDiffMd(report: DiffReport): string {
  const lines = ['# corpus diff', '', '- a：' + report.a, '- b：' + report.b, '- key：' + (report.key ?? '（按下标）'),
    '- same ' + report.totals.same + ' / diff ' + report.totals.diff + ' / onlyA ' + report.totals.onlyA + ' / onlyB ' + report.totals.onlyB, '',
    '## 差异', '', '| key | field | a | b |', '| --- | --- | --- | --- |'];
  for (const item of report.diff) {
    for (const field of item.fields) {
      lines.push('| ' + item.key + ' | ' + field.field + ' | ' + JSON.stringify(field.a) + ' | ' + JSON.stringify(field.b) + ' |');
    }
  }
  lines.push('', '## 只在 A', '', report.onlyA.length === 0 ? '（无）' : report.onlyA.map((item) => '- ' + item).join('\n'));
  lines.push('', '## 只在 B', '', report.onlyB.length === 0 ? '（无）' : report.onlyB.map((item) => '- ' + item).join('\n'));
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- main

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 0) throw new UsageError('缺少子命令（sample|filter|diff）');
  if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    process.stdout.write(USAGE.join('\n') + '\n');
    return EXIT_OK;
  }
  const command = argv[0];
  const rest = argv.slice(1);
  if (command === 'sample') return commandSample(rest);
  if (command === 'filter') return commandFilter(rest);
  if (command === 'diff') return commandDiff(rest);
  throw new UsageError('未知子命令：' + command + '（支持 sample|filter|diff）');
}

const invokedDirectly = (() => {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try { return pathToFileURL(resolve(argv1)).href === import.meta.url; } catch { return false; }
})();

if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    if (error instanceof UsageError) {
      process.stderr.write('错误：' + error.message + '\n\n' + USAGE.join('\n') + '\n');
      process.exitCode = EXIT_USAGE;
      return;
    }
    process.stderr.write('错误：' + (error as Error).message + '\n');
    process.exitCode = EXIT_DIFF;
  });
}

export { UsageError, parseArgs, parseWhere, sampleRecords, forEachRecord, distributionOf, hashSeed, mulberry32 };
