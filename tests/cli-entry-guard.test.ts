/**
 * 入口判定契约：cli/*.ts 经软链被调用时，main() 必须照常执行。
 *
 * 背景：原实现 `resolve(argv[1]) === fileURLToPath(import.meta.url)` 在软链调用下必然不成立
 * （import.meta.url 已是 realpath，argv[1] 保留软链路径），表现为 rc=0、stdout 0 行。
 *
 * 原则：
 *   - 端到端在 os.tmpdir 里建软链跑真子进程，绝不往仓库里塞软链；
 *   - isMain 真值表直接改 process.argv[1] 调纯函数，用后即还原；
 *   - 临时目录用 after 钩子统一删，失败也不留垃圾。
 *
 * 跑法：node --test tests/cli-entry-guard.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../src/cli-main.ts';

const selfPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(selfPath), '..');
const cliPath = join(repoRoot, 'cli', 'extract-closure.ts');

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-entry-guard-'));
  tmpDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function runCli(entry: string, args: string[]): { rc: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8' });
  return { rc: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function lineCount(text: string): number {
  return text === '' ? 0 : text.replace(/\n$/, '').split('\n').length;
}

function withArgv1<T>(value: string | undefined, fn: () => T): T {
  const argv = process.argv as unknown as Array<string | undefined>;
  const original = argv[1];
  argv[1] = value;
  try {
    return fn();
  } finally {
    argv[1] = original;
  }
}

test('软链调用 cli/extract-closure.ts --help 必须执行 main 并输出帮助', () => {
  const link = join(makeTmp(), 'extract-closure-linked.ts');
  symlinkSync(cliPath, link);
  const run = runCli(link, ['--help']);
  assert.equal(run.rc, 0, 'rc 应为 0，实际 ' + String(run.rc) + '；stderr=' + run.stderr);
  assert.ok(lineCount(run.stdout) > 0, '经软链调用 stdout 不应为空（修复前实测 0 行、0 字节）');
  assert.match(run.stdout, /extract-closure/);
});

test('直连调用同一 CLI --help 也必须输出帮助（对照基线与软链结果一致）', () => {
  const direct = runCli(cliPath, ['--help']);
  assert.equal(direct.rc, 0, 'rc 应为 0，实际 ' + String(direct.rc) + '；stderr=' + direct.stderr);
  assert.ok(lineCount(direct.stdout) > 0, '直连调用 stdout 不应为空');

  const link = join(makeTmp(), 'extract-closure-baseline.ts');
  symlinkSync(cliPath, link);
  const linked = runCli(link, ['--help']);
  assert.equal(lineCount(linked.stdout), lineCount(direct.stdout), '软链与直连输出行数应一致');
});

test('isMain 真值表：绝对/相对/软链/argv 缺失/不存在文件/非 file URL', () => {
  const realSelf = realpathSync(selfPath);
  const relSelf = relative(process.cwd(), realSelf);
  const dir = makeTmp();
  const link = join(dir, 'linked-test.ts');
  symlinkSync(realSelf, link);

  assert.equal(withArgv1(realSelf, () => isMain(import.meta.url)), true, '绝对真实路径应为 true');
  assert.equal(withArgv1(relSelf, () => isMain(import.meta.url)), true, '相对路径（先 resolve）应为 true');
  assert.equal(withArgv1('./' + relSelf, () => isMain(import.meta.url)), true, '带 ./ 前缀的相对路径应为 true');
  assert.equal(withArgv1(link, () => isMain(import.meta.url)), true, '指向同一真实文件的软链应为 true');
  assert.equal(withArgv1(undefined, () => isMain(import.meta.url)), false, 'argv[1] 缺失应为 false');
  assert.equal(withArgv1('', () => isMain(import.meta.url)), false, 'argv[1] 空串应为 false');
  assert.equal(withArgv1(join(dir, 'not-exist.ts'), () => isMain(import.meta.url)), false, '不存在的入口应为 false');
  assert.equal(withArgv1(join(repoRoot, 'package.json'), () => isMain(import.meta.url)), false, '非本模块的真实文件应为 false');
  assert.equal(withArgv1(realSelf, () => isMain('not-a-file-url')), false, 'metaUrl 非 file URL 应为 false');
  assert.equal(withArgv1(cliPath, () => isMain(import.meta.url)), false, '其它 CLI 入口相对本模块应为 false');
});
