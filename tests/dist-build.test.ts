import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * dist 构建产物契约（scripts/build-dist.mjs）。
 *
 * 动机：Node 的类型擦除对 node_modules 下的 .ts 一律拒绝
 * （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），所以 npm 安装形态必须带 .js 产物。
 * 这里钉死五件事：产物齐全、没有 .ts 说明符残留、build-info.json 的 gitSha 与 `git rev-parse` 一致
 * （读不到时允许 'unknown'）、两次构建逐字节一致（build-info.json 也不得混入时间戳/随机值）、
 * dist/bin 的 --list 与源码树 --list 条目数相同且 exit 0。
 * 只跑本包的构建脚本与 bin，不触达真实 SDK / 工程，不联网，也不写 dist 之外的路径。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const buildScript = join(repoRoot, 'scripts', 'build-dist.mjs');
const distRoot = join(repoRoot, 'dist');
const sourceBin = join(repoRoot, 'bin', 'apk2hap.mjs');
const distBin = join(distRoot, 'bin', 'apk2hap.mjs');
const buildInfoFile = join(distRoot, 'build-info.json');

/** 相对说明符 + .ts：产物里出现任何一种写法都会让 ESM 解析失败。 */
const TS_SPECIFIER = /(\bfrom\s*|\bimport\s*|\bimport\(\s*)(['"])(\.{1,2}\/[^'"\n]+)\.ts\2/;

function runBuild(): void {
  const result = spawnSync(process.execPath, [buildScript], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, 'build-dist 失败：' + (result.stderr || result.stdout || ''));
}

/** 递归列出目录下的文件（路径排序，结果稳定）。 */
function listFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...listFiles(full));
    else found.push(full);
  }
  return found;
}

/** 递归列出某个源码树里的 .ts（相对包根，正斜杠）。 */
function listSourceTs(tree: string): string[] {
  return listFiles(join(repoRoot, tree))
    .filter((file) => file.endsWith('.ts'))
    .map((file) => relative(repoRoot, file).split(sep).join('/'));
}

/** dist 全量指纹：路径 + sha256，按路径排序 —— 两次构建相同即逐字节一致。 */
function distFingerprint(): string {
  const rows: string[] = [];
  for (const file of listFiles(distRoot)) {
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
    rows.push(relative(distRoot, file).split(sep).join('/') + '\t' + digest);
  }
  return rows.join('\n');
}

function runList(bin: string): { code: number | null; count: number } {
  const result = spawnSync(process.execPath, [bin, '--list'], { cwd: repoRoot, encoding: 'utf8' });
  let count = -1;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    count = Array.isArray(parsed) ? parsed.length : -1;
  } catch {
    count = -1;
  }
  return { code: result.status, count };
}

/** git 只读探测：HEAD 的 12 位短 sha；git 不可用或不在仓库里返回 null。 */
function gitShortSha(): string | null {
  const result = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' });
  const text = (result.stdout ?? '').trim();
  return result.status === 0 && /^[0-9a-f]{12,40}$/.test(text) ? text : null;
}

test('dist 产物存在：cli/ 与 src/ 的 .ts 全部转成 .js，且不残留 .ts', () => {
  runBuild();
  assert.ok(existsSync(distBin), '缺少 dist/bin/apk2hap.mjs');

  const expected = [...listSourceTs('cli'), ...listSourceTs('src')];
  assert.ok(expected.length > 0, '源码树里没有 .ts，测试前提不成立');
  for (const source of expected) {
    const built = join(distRoot, source.replace(/\.ts$/, '.js'));
    assert.ok(existsSync(built), '缺少构建产物：' + relative(repoRoot, built));
  }
  assert.deepEqual(listFiles(distRoot).filter((file) => file.endsWith('.ts')), [], 'dist 里不应出现 .ts');
});

test('dist 产物：相对 import/export 说明符不再带 .ts', () => {
  runBuild();
  const offenders: string[] = [];
  for (const file of listFiles(distRoot).filter((entry) => entry.endsWith('.js') || entry.endsWith('.mjs'))) {
    const code = readFileSync(file, 'utf8');
    const matched = TS_SPECIFIER.exec(code);
    if (matched !== null) offenders.push(relative(repoRoot, file) + ' → ' + matched[0]);
  }
  assert.deepEqual(offenders, [], '.ts 说明符残留（ESM 解析会失败）：\n' + offenders.join('\n'));
});

test('dist/build-info.json：字段齐全，gitSha 匹配 git rev-parse（或 unknown）', () => {
  runBuild();
  assert.ok(existsSync(buildInfoFile), '缺少 dist/build-info.json');
  const info = JSON.parse(readFileSync(buildInfoFile, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(info).sort(), ['dirty', 'gitSha', 'name', 'version'],
    '字段集合固定为 name/version/gitSha/dirty（时间戳或随机值会让 build-info.json 每次不同）');

  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { name: string; version: string };
  assert.equal(info.name, pkg.name, 'name 应来自 package.json');
  assert.equal(info.version, pkg.version, 'version 应来自 package.json');
  assert.equal(typeof info.dirty, 'boolean', 'dirty 必须是布尔');

  const sha = gitShortSha();
  if (sha !== null) {
    assert.ok(info.gitSha === sha || info.gitSha === 'unknown',
      'gitSha 应是 git rev-parse --short=12 HEAD 的结果（' + sha + '）或 unknown，实际 ' + String(info.gitSha));
  } else {
    assert.equal(info.gitSha, 'unknown', 'git 读不到时应写 unknown');
  }
});

test('两次构建逐字节一致（产物确定性）', () => {
  runBuild();
  const first = distFingerprint();
  runBuild();
  const second = distFingerprint();
  assert.equal(second, first, '两次构建的 dist 指纹不同（产物不确定）');
});

test('dist/bin/apk2hap.mjs --list：exit 0 且条目数与源码树一致', () => {
  runBuild();
  const fromSource = runList(sourceBin);
  const fromDist = runList(distBin);
  assert.equal(fromSource.code, 0, '源码树 bin --list 应 exit 0');
  assert.equal(fromDist.code, 0, 'dist/bin --list 应 exit 0');
  assert.ok(fromSource.count > 0, '源码树 --list 条目数为 0，测试前提不成立');
  assert.equal(fromDist.count, fromSource.count, 'dist 与源码树的子命令条目数必须相同');
});
