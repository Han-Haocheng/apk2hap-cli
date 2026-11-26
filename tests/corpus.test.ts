import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, '../cli/corpus.ts');

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], cwd = HERE): RunResult {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function jsonOf(result: RunResult): any {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

interface Fixture {
  dir: string;
  path(name: string): string;
}

function fixture(t: { after(fn: () => void): void }): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-corpus-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, content: string): void => {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  };
  write('recs.jsonl', [
    { id: 1, g: 'a', v: 'x' },
    { id: 2, g: 'a', v: 'y' },
    { id: 3, g: 'a', v: 'z' },
    { id: 4, g: 'b', v: 'x' },
    { id: 5, g: 'b', v: 'y' },
    { id: 6, g: 'c', v: 'x' },
  ].map((record) => JSON.stringify(record)).join('\n') + '\n');
  write('arr.json', JSON.stringify([{ id: 1 }, { id: 2 }, { id: 3 }]) + '\n');
  write('t.tsv', 'id\tg\n1\ta\n2\tb\n3\ta\n');
  write('lines.txt', 'alpha\nbeta\ngamma\n');
  write('a.jsonl', [
    { id: 1, v: 'x', extra: 1 },
    { id: 2, v: 'y' },
    { id: 3, v: 'z' },
  ].map((record) => JSON.stringify(record)).join('\n') + '\n');
  write('b.jsonl', [
    { id: 1, v: 'x', extra: 1 },
    { id: 2, v: 'Y' },
    { id: 4, v: 'w' },
  ].map((record) => JSON.stringify(record)).join('\n') + '\n');
  write('same.jsonl', readFileSync(join(dir, 'a.jsonl'), 'utf8'));
  write('idx-a.jsonl', [{ id: 1 }, { id: 2 }].map((record) => JSON.stringify(record)).join('\n') + '\n');
  write('idx-b.jsonl', [{ id: 1 }, { id: 2 }, { id: 3 }].map((record) => JSON.stringify(record)).join('\n') + '\n');
  write('field-a.jsonl', JSON.stringify({ id: 1, v: 'x', extra: 1 }) + '\n');
  write('field-b.jsonl', JSON.stringify({ id: 1, v: 'x', extra: 2 }) + '\n');
  const big = Array.from({ length: 5000 }, (_, index) => JSON.stringify({ id: index + 1, g: 'g' + (index % 7) })).join('\n') + '\n';
  write('big.jsonl', big);
  return { dir, path: (name: string) => join(dir, name) };
}

function readLinesOf(path: string): any[] {
  return readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
}

// ---------------------------------------------------------------------------
// sample
// ---------------------------------------------------------------------------

test('sample head：--out 写记录、--json 给统计；总数/保留/唯一值正确', (t) => {
  const data = fixture(t);
  const result = run(['sample', '--input', data.path('recs.jsonl'), '--n', '2', '--strategy', 'head',
    '--out', data.path('out.jsonl'), '--json']);
  const stats = jsonOf(result);
  assert.deepEqual(stats.totals, { read: 6, kept: 2, unique: 2 });
  assert.deepEqual(stats.distribution.slice(0, 2).map((item: any) => item.value), ['{"id":1,"g":"a","v":"x"}', '{"id":2,"g":"a","v":"y"}']);
  const records = readLinesOf(data.path('out.jsonl'));
  assert.deepEqual(records, [{ id: 1, g: 'a', v: 'x' }, { id: 2, g: 'a', v: 'y' }]);
});

test('sample tail：取最后 n 条', (t) => {
  const data = fixture(t);
  const result = run(['sample', '--input', data.path('recs.jsonl'), '--n', '2', '--strategy', 'tail',
    '--out', data.path('out.jsonl'), '--json']);
  const stats = jsonOf(result);
  assert.deepEqual(stats.totals, { read: 6, kept: 2, unique: 2 });
  assert.deepEqual(readLinesOf(data.path('out.jsonl')).map((record) => record.id), [5, 6]);
});

test('sample random：同 seed 逐字节相同、不同 seed 仍输出 n 条', (t) => {
  const data = fixture(t);
  const runSample = (seed: string, out: string): RunResult => run(['sample', '--input', data.path('recs.jsonl'),
    '--n', '3', '--strategy', 'random', '--seed', seed, '--out', out, '--json']);
  assert.equal(runSample('s1', data.path('r1.jsonl')).status, 0);
  assert.equal(runSample('s1', data.path('r2.jsonl')).status, 0);
  assert.equal(runSample('s2', data.path('r3.jsonl')).status, 0);
  assert.equal(readFileSync(data.path('r1.jsonl'), 'utf8'), readFileSync(data.path('r2.jsonl'), 'utf8'));
  assert.equal(readLinesOf(data.path('r1.jsonl')).length, 3);
  assert.equal(readLinesOf(data.path('r3.jsonl')).length, 3);
  assert.deepEqual(readLinesOf(data.path('r1.jsonl')).map((record) => record.id).slice().sort(), [...new Set(readLinesOf(data.path('r1.jsonl')).map((record) => record.id))].sort());
});

test('sample stratified：按 key 分层，名额确定且可复跑', (t) => {
  const data = fixture(t);
  const runStratified = (seed: string, out: string): RunResult => run(['sample', '--input', data.path('recs.jsonl'),
    '--n', '3', '--strategy', 'stratified', '--key', 'g', '--seed', seed, '--out', out, '--json']);
  const first = jsonOf(runStratified('s', data.path('s1.jsonl')));
  assert.deepEqual(first.totals, { read: 6, kept: 3, unique: 2 });
  assert.equal(runStratified('s', data.path('s2.jsonl')).status, 0);
  assert.equal(readFileSync(data.path('s1.jsonl'), 'utf8'), readFileSync(data.path('s2.jsonl'), 'utf8'));
  const records = readLinesOf(data.path('s1.jsonl'));
  assert.equal(records.length, 3);
  // 组大小 3/2/1，名额 2/1/0（最大余数法）；至少 a 组 2 条、b 组 1 条
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.g, (counts.get(record.g) ?? 0) + 1);
  assert.equal(counts.get('a'), 2);
  assert.equal(counts.get('b'), 1);
  assert.equal(counts.get('c') ?? 0, 0);
});

test('sample：--format json 输出数组；n 大于总数时保留全部', (t) => {
  const data = fixture(t);
  const result = run(['sample', '--input', data.path('arr.json'), '--n', '10', '--strategy', 'head',
    '--format', 'json', '--out', data.path('out.json'), '--json']);
  const stats = jsonOf(result);
  assert.deepEqual(stats.totals, { read: 3, kept: 3, unique: 3 });
  const records = JSON.parse(readFileSync(data.path('out.json'), 'utf8'));
  assert.deepEqual(records, [{ id: 1 }, { id: 2 }, { id: 3 }]);
});

test('sample：tsv 首行表头、txt 每行一个 {line}；字段都是字符串', (t) => {
  const data = fixture(t);
  const tsv = run(['sample', '--input', data.path('t.tsv'), '--n', '2', '--strategy', 'head', '--out', data.path('t.jsonl'), '--json']);
  assert.equal(tsv.status, 0, tsv.stderr);
  assert.deepEqual(readLinesOf(data.path('t.jsonl')), [{ id: '1', g: 'a' }, { id: '2', g: 'b' }]);
  const txt = run(['sample', '--input', data.path('lines.txt'), '--n', '2', '--strategy', 'tail', '--out', data.path('l.jsonl'), '--json']);
  assert.equal(txt.status, 0, txt.stderr);
  assert.deepEqual(readLinesOf(data.path('l.jsonl')), [{ line: 'beta' }, { line: 'gamma' }]);
});

test('sample：--key 统计唯一值与分布（count 降序、value 升序）', (t) => {
  const data = fixture(t);
  const result = run(['sample', '--input', data.path('recs.jsonl'), '--n', '6', '--strategy', 'head', '--key', 'g',
    '--out', data.path('out.jsonl'), '--json']);
  const stats = jsonOf(result);
  assert.equal(stats.totals.unique, 3);
  assert.deepEqual(stats.distribution, [
    { value: 'a', count: 3 },
    { value: 'b', count: 2 },
    { value: 'c', count: 1 },
  ]);
});

test('sample：不给 --out 时记录写 stdout，--json 统计写 stderr', (t) => {
  const data = fixture(t);
  const result = run(['sample', '--input', data.path('recs.jsonl'), '--n', '2', '--strategy', 'head', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split('\n').filter((line) => line.trim() !== '').length, 2);
  const stats = JSON.parse(result.stderr);
  assert.deepEqual(stats.totals, { read: 6, kept: 2, unique: 2 });
});

test('sample：5000 行 jsonl 流式抽样可复跑', (t) => {
  const data = fixture(t);
  const sample = (out: string): RunResult => run(['sample', '--input', data.path('big.jsonl'), '--n', '10',
    '--strategy', 'random', '--seed', 'big', '--key', 'g', '--out', out, '--json']);
  const first = jsonOf(sample(data.path('big1.jsonl')));
  assert.deepEqual(first.totals, { read: 5000, kept: 10, unique: first.totals.unique });
  assert.ok(first.totals.unique <= 7);
  assert.equal(sample(data.path('big2.jsonl')).status, 0);
  assert.equal(readFileSync(data.path('big1.jsonl'), 'utf8'), readFileSync(data.path('big2.jsonl'), 'utf8'));
});

// ---------------------------------------------------------------------------
// filter
// ---------------------------------------------------------------------------

test('filter：精确匹配 / 子串匹配 / 多条件 AND / 缺字段不匹配', (t) => {
  const data = fixture(t);
  const exact = run(['filter', '--input', data.path('recs.jsonl'), '--where', 'g=a', '--out', data.path('f1.jsonl'), '--json']);
  assert.equal(exact.status, 0, exact.stderr);
  assert.equal(JSON.parse(exact.stdout).totals.kept, 3);
  assert.deepEqual(readLinesOf(data.path('f1.jsonl')).map((record) => record.id), [1, 2, 3]);

  const substring = run(['filter', '--input', data.path('recs.jsonl'), '--where', 'v~y', '--out', data.path('f2.jsonl'), '--json']);
  assert.equal(substring.status, 0, substring.stderr);
  assert.deepEqual(readLinesOf(data.path('f2.jsonl')).map((record) => record.id), [2, 5]);

  const and = run(['filter', '--input', data.path('recs.jsonl'), '--where', 'g=a', '--where', 'v~y', '--out', data.path('f3.jsonl'), '--json']);
  assert.equal(and.status, 0, and.stderr);
  assert.deepEqual(readLinesOf(data.path('f3.jsonl')).map((record) => record.id), [2]);

  const missing = run(['filter', '--input', data.path('recs.jsonl'), '--where', 'nope=1', '--out', data.path('f4.jsonl'), '--json']);
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).totals.kept, 0);
});

test('filter：--format json 输出数组、记录写 stdout', (t) => {
  const data = fixture(t);
  const result = run(['filter', '--input', data.path('recs.jsonl'), '--where', 'g=c', '--format', 'json', '--out', data.path('f.json'), '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(data.path('f.json'), 'utf8')).map((record) => record.v), ['x']);
});

// ---------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------

test('diff：按 --key 对齐，输出 same/diff/onlyA/onlyB 与逐字段差异', (t) => {
  const data = fixture(t);
  const result = run(['diff', '--a', data.path('a.jsonl'), '--b', data.path('b.jsonl'), '--key', 'id', '--json']);
  assert.equal(result.status, 1, '有差异应 exit 1');
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.totals, { a: 3, b: 3, same: 1, diff: 1, onlyA: 1, onlyB: 1 });
  assert.deepEqual(report.same, ['1']);
  assert.deepEqual(report.diff, [{ key: '2', fields: [{ field: 'v', a: 'y', b: 'Y' }] }]);
  assert.deepEqual(report.onlyA, ['3']);
  assert.deepEqual(report.onlyB, ['4']);
});

test('diff：完全一致 exit 0；--fields 限制比较字段', (t) => {
  const data = fixture(t);
  const identical = run(['diff', '--a', data.path('a.jsonl'), '--b', data.path('same.jsonl'), '--key', 'id', '--json']);
  assert.equal(identical.status, 0);
  assert.equal(JSON.parse(identical.stdout).totals.diff, 0);

  const full = run(['diff', '--a', data.path('field-a.jsonl'), '--b', data.path('field-b.jsonl'), '--key', 'id', '--json']);
  assert.equal(full.status, 1, 'extra 字段不同 → exit 1');
  assert.deepEqual(JSON.parse(full.stdout).diff[0].fields, [{ field: 'extra', a: 1, b: 2 }]);

  const restricted = run(['diff', '--a', data.path('field-a.jsonl'), '--b', data.path('field-b.jsonl'), '--key', 'id', '--fields', 'v', '--json']);
  assert.equal(restricted.status, 0, '只比较 v 时应一致');
  assert.equal(JSON.parse(restricted.stdout).totals.diff, 0);
});

test('diff：缺省 key 按下标对齐；md / --out 默认 JSON', (t) => {
  const data = fixture(t);
  const indexed = run(['diff', '--a', data.path('idx-a.jsonl'), '--b', data.path('idx-b.jsonl'), '--json']);
  assert.equal(indexed.status, 1);
  const report = JSON.parse(indexed.stdout);
  assert.equal(report.key, null);
  assert.deepEqual(report.same, ['0', '1']);
  assert.deepEqual(report.onlyB, ['2']);

  const md = run(['diff', '--a', data.path('a.jsonl'), '--b', data.path('b.jsonl'), '--key', 'id', '--md']);
  assert.equal(md.status, 1);
  assert.ok(md.stdout.includes('# corpus diff'));
  assert.ok(md.stdout.includes('| 2 | v | "y" | "Y" |'));
  assert.ok(md.stdout.includes('只在 A'));

  const out = run(['diff', '--a', data.path('a.jsonl'), '--b', data.path('b.jsonl'), '--key', 'id', '--out', data.path('report.json')]);
  assert.equal(out.status, 1);
  const written = JSON.parse(readFileSync(data.path('report.json'), 'utf8'));
  assert.equal(written.totals.diff, 1);
});

// ---------------------------------------------------------------------------
// 确定性与参数校验
// ---------------------------------------------------------------------------

test('确定性：sample/diff/filter 两次输出逐字节相同', (t) => {
  const data = fixture(t);
  const commands: string[][] = [
    ['sample', '--input', data.path('recs.jsonl'), '--n', '3', '--strategy', 'random', '--seed', 'x', '--json'],
    ['filter', '--input', data.path('recs.jsonl'), '--where', 'g=a', '--json'],
    ['diff', '--a', data.path('a.jsonl'), '--b', data.path('b.jsonl'), '--key', 'id', '--json'],
  ];
  for (const args of commands) {
    const first = run(args);
    const second = run(args);
    assert.equal(first.status, second.status);
    assert.equal(first.stdout, second.stdout, '应逐字节相同：' + args[0]);
  }
});

test('参数校验：非法子命令/参数/取值 → exit 2', (t) => {
  const data = fixture(t);
  const missing = join(data.dir, 'missing.jsonl');
  const cases: string[][] = [
    [],
    ['nope'],
    ['sample'],
    ['sample', '--input', data.path('recs.jsonl'), '--n', '0'],
    ['sample', '--input', data.path('recs.jsonl'), '--n', 'abc'],
    ['sample', '--input', data.path('recs.jsonl'), '--n', '2', '--strategy', 'bad'],
    ['sample', '--input', data.path('recs.jsonl'), '--n', '2', '--strategy', 'stratified'],
    ['sample', '--input', missing, '--n', '2'],
    ['sample', '--input', data.path('recs.jsonl'), '--n', '2', '--bogus'],
    ['sample', '--input', data.path('recs.jsonl'), '--n', '2', '--json', '--md'],
    ['filter', '--input', data.path('recs.jsonl')],
    ['filter', '--input', data.path('recs.jsonl'), '--where', 'bad'],
    ['diff', '--a', data.path('a.jsonl')],
    ['diff', '--a', missing, '--b', data.path('b.jsonl')],
  ];
  for (const args of cases) {
    const result = run(args);
    assert.equal(result.status, 2, '应 exit 2：' + args.join(' ') + '\n' + result.stderr);
    assert.ok(result.stderr.includes('错误'), '应有错误信息：' + args.join(' '));
  }
});

test('--help：三个子命令都可打印用法且 exit 0', () => {
  for (const args of [['--help'], ['sample', '--help'], ['filter', '--help'], ['diff', '--help']]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes('node cli/corpus.ts sample'));
    assert.ok(result.stdout.includes('退出码'));
  }
});

test('运行时失败：坏 JSONL / diff 重复 key → exit 1（不是用法错误）', (t) => {
  const data = fixture(t);
  writeFileSync(join(data.dir, 'bad.jsonl'), '{"id":1}\nnot-json\n', 'utf8');
  const broken = run(['sample', '--input', data.path('bad.jsonl'), '--n', '1']);
  assert.equal(broken.status, 1, broken.stderr);
  assert.ok(broken.stderr.includes('JSONL 解析失败'));

  writeFileSync(join(data.dir, 'dup.jsonl'), '{"id":1}\n{"id":1}\n', 'utf8');
  const duplicate = run(['diff', '--a', data.path('a.jsonl'), '--b', data.path('dup.jsonl'), '--key', 'id']);
  assert.equal(duplicate.status, 1, duplicate.stderr);
  assert.ok(duplicate.stderr.includes('--key 重复'));
});

test('md 报告：sample 分布表 / filter 摘要', (t) => {
  const data = fixture(t);
  const sample = run(['sample', '--input', data.path('recs.jsonl'), '--n', '3', '--strategy', 'head',
    '--key', 'g', '--out', data.path('md.jsonl'), '--md']);
  assert.equal(sample.status, 0, sample.stderr);
  assert.ok(sample.stdout.includes('# corpus sample'));
  assert.ok(sample.stdout.includes('| value | count |'));
  const filter = run(['filter', '--input', data.path('recs.jsonl'), '--where', 'g=a', '--out', data.path('f.jsonl'), '--md']);
  assert.equal(filter.status, 0, filter.stderr);
  assert.ok(filter.stdout.includes('# corpus filter'));
  assert.ok(filter.stdout.includes('过滤后 3 / 6 条'));
});

