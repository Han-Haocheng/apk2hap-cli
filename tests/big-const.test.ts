import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * cli/big-const.ts 契约测试：大数组/大对象/大字符串/嵌套/小常量/注释不误报；
 * --threshold/--ext/--json/--md/--out/--limit/--loader-template；确定性；错误码。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const bigConstPath = join(repoRoot, 'cli', 'big-const.ts');
const NL = String.fromCharCode(10);
const BIG = 'x'.repeat(3000);

interface TestHooks {
  after(fn: () => void): void;
}

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-big-const-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function makeRoot(t: TestHooks): { dir: string; root: string; out: string } {
  const dir = makeTmp(t);
  const root = join(dir, 'root');
  mkdirSync(root, { recursive: true });
  write(join(root, 'array.ts'), 'export const DICT = [' + NL + '  "' + BIG + '",' + NL + '  "two"' + NL + '];' + NL);
  write(join(root, 'object.ets'), 'export const MAP = {' + NL + '  a: "' + BIG + '",' + NL + '  b: "two"' + NL + '};' + NL);
  write(join(root, 'string.ts'), 'export const TEXT = "' + BIG + '";' + NL);
  write(join(root, 'nested.ts'), 'export const NESTED = { inner: [ "' + BIG + '" ], tail: "ok" };' + NL);
  write(join(root, 'small.ts'), 'export const SMALL = [1, 2, 3];' + NL);
  write(join(root, 'ignored.js'), 'export const X = "' + BIG + '";' + NL);
  write(join(root, 'comment.ts'), '// [' + BIG + ']' + NL + '/* {' + BIG + '} */' + NL + 'export const ok = 1;' + NL);
  write(join(root, 'block.ts'), 'function huge() {' + NL + Array(800).fill('  const n = 1;').join(NL) + NL + '}' + NL);
  write(join(root, 'type.ts'), 'type Big = {' + NL + Array(800).fill('  a: number;').join(NL) + NL + '};' + NL);
  return { dir, root, out: join(dir, 'out') };
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runBig(args: string[], cwd: string): RunResult {
  const res = spawnSync(process.execPath, [bigConstPath, ...args], { cwd, encoding: 'utf8', timeout: 120000 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function parseJson(text: string): Record<string, any> {
  return JSON.parse(text) as Record<string, any>;
}

test('大数组/大对象/大字符串/嵌套最外层：命中且小常量/注释/函数体/类型不误报', (t) => {
  const fixture = makeRoot(t);
  const res = runBig(['--root', 'root', '--threshold', '1000', '--json'], fixture.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = parseJson(res.stdout);
  assert.equal(report.tool, 'big-const');
  assert.equal(report.totalFindings, 4, JSON.stringify(report.findings.map((f: any) => f.file)));
  const files = report.findings.map((finding: any) => finding.file).sort();
  assert.equal(files.length, 4);
  for (const file of files) {
    assert.match(file, /(array\.ts|object\.ets|string\.ts|nested\.ts)$/);
  }
  const nested = report.findings.find((finding: any) => finding.file.endsWith('nested.ts'));
  assert.equal(nested?.kind, 'object');
  assert.equal(report.findings.some((finding: any) => finding.file.endsWith('nested.ts') && finding.kind === 'array'), false);
  for (const finding of report.findings) {
    assert.ok(finding.bytes >= 1000);
    assert.equal(finding.estimatedHapBytes, finding.bytes);
    assert.match(String(finding.suggestion), /rawfile|JSON|resource/);
    assert.ok(String(finding.preview).length > 0);
  }
  assert.equal(report.findings.some((finding: any) => /small\.ts|ignored\.js|comment\.ts|block\.ts|type\.ts/.test(finding.file)), false);
});

test('--threshold 与 --ext：提高阈值归零；只扫 ets 时排除 ts', (t) => {
  const fixture = makeRoot(t);
  const high = runBig(['--root', 'root', '--threshold', '1000000', '--json'], fixture.dir);
  assert.equal(high.code, 0);
  assert.equal(parseJson(high.stdout).totalFindings, 0);

  const etsOnly = runBig(['--root', 'root', '--threshold', '1000', '--ext', 'ets', '--json'], fixture.dir);
  assert.equal(etsOnly.code, 0);
  const report = parseJson(etsOnly.stdout);
  assert.deepEqual(report.extensions, ['ets']);
  assert.equal(report.totalFindings, 1);
  assert.match(report.findings[0].file, /object\.ets$/);
});

test('--json/--md/--out：JSON/MD 内容一致，报告落盘且不写 root', (t) => {
  const fixture = makeRoot(t);
  const jsonRun = runBig(['--root', 'root', '--threshold', '1000', '--json', '--out', 'out'], fixture.dir);
  assert.equal(jsonRun.code, 0, jsonRun.stdout + jsonRun.stderr);
  assert.ok(existsSync(join(fixture.out, 'big-const-report.json')));
  assert.ok(existsSync(join(fixture.out, 'big-const-report.md')));
  const report = parseJson(jsonRun.stdout);
  assert.deepEqual(parseJson(readFileSync(join(fixture.out, 'big-const-report.json'), 'utf8')), report);

  const mdRun = runBig(['--root', 'root', '--threshold', '1000', '--md'], fixture.dir);
  assert.equal(mdRun.code, 0);
  assert.match(mdRun.stdout, /# 大常量表外置扫描/);
  assert.match(mdRun.stdout, /\| file:line \| kind \| bytes/);
  assert.match(mdRun.stdout, /array\.ts|object\.ets/);

  const human = runBig(['--root', 'root', '--threshold', '1000'], fixture.dir);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /命中 4 处/);
  assert.match(human.stdout, /预览:/);
});

test('--limit：截断 findings，totalFindings 保持全量，truncated=true', (t) => {
  const fixture = makeRoot(t);
  const res = runBig(['--root', 'root', '--threshold', '1000', '--limit', '2', '--json'], fixture.dir);
  assert.equal(res.code, 0);
  const report = parseJson(res.stdout);
  assert.equal(report.findings.length, 2);
  assert.equal(report.totalFindings, 4);
  assert.equal(report.truncated, true);
});

test('--loader-template：输出 ArkTS rawfile/JSON 加载模板；未传时为 null', (t) => {
  const fixture = makeRoot(t);
  const withTemplate = runBig(['--root', 'root', '--threshold', '1000', '--loader-template', '--json'], fixture.dir);
  assert.equal(withTemplate.code, 0);
  const report = parseJson(withTemplate.stdout);
  assert.match(String(report.loaderTemplate), /getRawFileContent/);
  assert.match(String(report.loaderTemplate), /JSON\.parse/);
  const md = runBig(['--root', 'root', '--threshold', '1000', '--loader-template', '--md'], fixture.dir);
  assert.match(md.stdout, /ArkTS rawfile\/JSON 加载模板/);
  const without = runBig(['--root', 'root', '--threshold', '1000', '--json'], fixture.dir);
  assert.equal(parseJson(without.stdout).loaderTemplate, null);
});

test('确定性：同输入两次 --json / --md 逐字节相同', (t) => {
  const fixture = makeRoot(t);
  const a = runBig(['--root', 'root', '--threshold', '1000', '--json'], fixture.dir).stdout;
  const b = runBig(['--root', 'root', '--threshold', '1000', '--json'], fixture.dir).stdout;
  assert.equal(a, b);
  const ma = runBig(['--root', 'root', '--threshold', '1000', '--md'], fixture.dir).stdout;
  const mb = runBig(['--root', 'root', '--threshold', '1000', '--md'], fixture.dir).stdout;
  assert.equal(ma, mb);
  assert.doesNotMatch(a, /timestamp|generatedAt|durationMs/);
});

test('参数错误：缺 root/坏 threshold/坏 limit/坏 ext/未知参数/out 在 root 内 → exit 2', (t) => {
  const fixture = makeRoot(t);
  const cases: string[][] = [
    [],
    ['--threshold', 'abc', '--root', 'root'],
    ['--limit', '0', '--root', 'root'],
    ['--ext', ',,,', '--root', 'root'],
    ['--bogus', '--root', 'root'],
    ['--root'],
    ['--root', 'root', '--out', join('root', 'reports')],
  ];
  for (const args of cases) {
    const res = runBig(args, fixture.dir);
    assert.equal(res.code, 2, JSON.stringify(args) + NL + res.stdout + res.stderr);
    assert.match(res.stderr, /big-const: /);
  }
  assert.equal(runBig(['--help'], fixture.dir).code, 0);
});

test('root 不存在 → exit 2；文件不可读 → exit 1', (t) => {
  const fixture = makeRoot(t);
  assert.equal(runBig(['--root', 'nope'], fixture.dir).code, 2);

  const unreadable = join(fixture.root, 'locked.ts');
  write(unreadable, 'export const X = "' + BIG + '";' + NL);
  chmodSync(unreadable, 0o000);
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    chmodSync(unreadable, 0o644);
    t.skip('root 用户下 chmod 000 仍可读，跳过读取失败用例');
    return;
  }
  const res = runBig(['--root', 'root', '--threshold', '1000'], fixture.dir);
  chmodSync(unreadable, 0o644);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /读取失败/);
});
