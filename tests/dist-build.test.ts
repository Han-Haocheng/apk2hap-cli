import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * dist 构建产物契约（scripts/build-dist.mjs）。
 *
 * 动机：Node 的类型擦除对 node_modules 下的 .ts 一律拒绝
 * （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），所以 npm 安装形态必须带 .js 产物。
 * 这里钉死六件事：产物齐全、没有 .ts 说明符残留、build-info.json 的 gitSha 与 `git rev-parse` 一致
 * （读不到时允许 'unknown'）、两次构建逐字节一致（build-info.json 也不得混入时间戳/随机值）、
 * 临时 dist/bin 的 --list 与源码树 --list 条目数相同且 exit 0、dist 形态 --help 无兜底文案且
 * 每条用途与源码树逐条一致（issue #34：dist 只有 *.js，解析链认死 .ts 会让 30 条退化）、本文件自身不写仓内 dist/。
 *
 * 一律用 `--out <临时目录>` 构建并断言临时目录：仓内 dist/ 是共享可变状态，构建脚本「先删再重建」，
 * 与读仓内 dist/ 的用例并发时会把对方复制成半成品（tests/cases-runner-outroot.test.ts 安装形态
 * 用例 2/7 随机红的真因）。只跑本包的构建脚本与 bin，不触达真实 SDK / 工程，不联网。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const buildScript = join(repoRoot, 'scripts', 'build-dist.mjs');
const sourceBin = join(repoRoot, 'bin', 'apk2hap.mjs');
const repoDist = join(repoRoot, 'dist');

/** 相对说明符 + .ts：产物里出现任何一种写法都会让 ESM 解析失败。 */
const TS_SPECIFIER = /(\bfrom\s*|\bimport\s*|\bimport\(\s*)(['"])(\.{1,2}\/[^'"\n]+)\.ts\2/;

/** 每个用例一个独立临时 out 根（用例结束清理），用例之间不共享目录。 */
function makeOut(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-dist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'dist');
}

function runBuild(out: string): void {
  const result = spawnSync(process.execPath, [buildScript, '--out', out], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, 'build-dist --out ' + out + ' 失败：' + (result.stderr || result.stdout || ''));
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

/** 产物全量指纹：路径 + sha256，按路径排序 —— 两次构建相同即逐字节一致。 */
function fingerprint(root: string): string {
  const rows: string[] = [];
  for (const file of listFiles(root)) {
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
    rows.push(relative(root, file).split(sep).join('/') + '\t' + digest);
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

/** 读 --list 的 name→description 表：dist 形态与源码树逐条比对用（缺字段按空串，解析失败按空表）。 */
function runDescriptions(bin: string): { code: number | null; pairs: string[] } {
  const result = spawnSync(process.execPath, [bin, '--list'], { cwd: repoRoot, encoding: 'utf8' });
  let pairs: string[] = [];
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (Array.isArray(parsed)) {
      pairs = parsed.map((item) => {
        const record = item as { name?: unknown; description?: unknown };
        return String(record.name ?? '') + '\t' + String(record.description ?? '');
      });
    }
  } catch {
    pairs = [];
  }
  return { code: result.status, pairs };
}

/** git 只读探测：HEAD 的 12 位短 sha；git 不可用或不在仓库里返回 null。 */
function gitShortSha(): string | null {
  const result = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' });
  const text = (result.stdout ?? '').trim();
  return result.status === 0 && /^[0-9a-f]{12,40}$/.test(text) ? text : null;
}

test('dist 产物存在：cli/ 与 src/ 的 .ts 全部转成 .js，且不残留 .ts', (t) => {
  const out = makeOut(t);
  runBuild(out);
  assert.ok(existsSync(join(out, 'bin', 'apk2hap.mjs')), '缺少 <out>/bin/apk2hap.mjs');

  const expected = [...listSourceTs('cli'), ...listSourceTs('src')];
  assert.ok(expected.length > 0, '源码树里没有 .ts，测试前提不成立');
  for (const source of expected) {
    const built = join(out, source.replace(/\.ts$/, '.js'));
    assert.ok(existsSync(built), '缺少构建产物：' + source.replace(/\.ts$/, '.js'));
  }
  assert.deepEqual(listFiles(out).filter((file) => file.endsWith('.ts')), [], '产物里不应出现 .ts');
});

test('dist 产物：相对 import/export 说明符不再带 .ts', (t) => {
  const out = makeOut(t);
  runBuild(out);
  const offenders: string[] = [];
  for (const file of listFiles(out).filter((entry) => entry.endsWith('.js') || entry.endsWith('.mjs'))) {
    const code = readFileSync(file, 'utf8');
    const matched = TS_SPECIFIER.exec(code);
    if (matched !== null) offenders.push(relative(out, file) + ' → ' + matched[0]);
  }
  assert.deepEqual(offenders, [], '.ts 说明符残留（ESM 解析会失败）：\n' + offenders.join('\n'));
});

test('dist/build-info.json：字段齐全，gitSha 匹配 git rev-parse（或 unknown）', (t) => {
  const out = makeOut(t);
  runBuild(out);
  const buildInfoFile = join(out, 'build-info.json');
  assert.ok(existsSync(buildInfoFile), '缺少 <out>/build-info.json');
  const info = JSON.parse(readFileSync(buildInfoFile, 'utf8')) as Record<string, unknown>;
  // 白名单是封闭的：多一个字段就红（时间戳/随机值会让 build-info.json 每次不同），
  // 四个必需字段缺一个也红。issue #35 新增的 gitBranch/commitDate/pushed 只能取构建时 git 已有的事实。
  const required = ['dirty', 'gitSha', 'name', 'version'];
  const allowed = [...required, 'gitBranch', 'commitDate', 'pushed'].sort();
  const keys = Object.keys(info).sort();
  assert.deepEqual(keys.filter((key) => !allowed.includes(key)), [],
    '只允许字段 ' + allowed.join('/') + '，实际 ' + keys.join('/'));
  for (const key of required) assert.ok(keys.includes(key), '缺少必需字段：' + key);

  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { name: string; version: string };
  assert.equal(info.name, pkg.name, 'name 应来自 package.json');
  assert.equal(info.version, pkg.version, 'version 应来自 package.json');
  assert.equal(typeof info.dirty, 'boolean', 'dirty 必须是布尔');
  assert.ok(info.gitBranch === null || typeof info.gitBranch === 'string', 'gitBranch 必须是字符串或 null');
  assert.ok(info.commitDate === null || typeof info.commitDate === 'string', 'commitDate 必须是字符串或 null');
  assert.ok(info.pushed === null || typeof info.pushed === 'boolean', 'pushed 必须是布尔或 null（判不了就不猜）');

  const sha = gitShortSha();
  if (sha !== null) {
    assert.ok(info.gitSha === sha || info.gitSha === 'unknown',
      'gitSha 应是 git rev-parse --short=12 HEAD 的结果（' + sha + '）或 unknown，实际 ' + String(info.gitSha));
  } else {
    assert.equal(info.gitSha, 'unknown', 'git 读不到时应写 unknown');
  }
});

test('两次构建逐字节一致（产物确定性：同目录重建与全新目录都一样）', (t) => {
  const first = makeOut(t);
  const second = makeOut(t);
  runBuild(first);
  const once = fingerprint(first);
  runBuild(first);
  const rebuilt = fingerprint(first);
  runBuild(second);
  const fresh = fingerprint(second);
  assert.equal(rebuilt, once, '同目录重建后的产物与首次构建不同（产物不确定）');
  assert.equal(fresh, once, '全新目录的产物与首次构建不同（产物不确定）');
});

test('<out>/bin/apk2hap.mjs --list：exit 0 且条目数与源码树一致', (t) => {
  const out = makeOut(t);
  runBuild(out);
  const fromSource = runList(sourceBin);
  const fromDist = runList(join(out, 'bin', 'apk2hap.mjs'));
  assert.equal(fromSource.code, 0, '源码树 bin --list 应 exit 0');
  assert.equal(fromDist.code, 0, '<out>/bin --list 应 exit 0');
  assert.ok(fromSource.count > 0, '源码树 --list 条目数为 0，测试前提不成立');
  assert.equal(fromDist.count, fromSource.count, '临时 out 与源码树的子命令条目数必须相同');
});

test('<out>/bin/apk2hap.mjs --help：无「用途说明尚未登记」，且用途逐条与源码树一致', (t) => {
  const out = makeOut(t);
  runBuild(out);
  const distBin = join(out, 'bin', 'apk2hap.mjs');

  const help = spawnSync(process.execPath, [distBin, '--help'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(help.status, 0, '<out>/bin --help 应 exit 0');
  assert.doesNotMatch(
    help.stdout,
    /用途说明尚未登记/,
    '安装形态 --help 出现兜底文案：dist 里只有 *.js，用途解析链必须跟着认 .js（issue #34）',
  );

  const fromSource = runDescriptions(sourceBin);
  const fromDist = runDescriptions(distBin);
  assert.equal(fromSource.code, 0, '源码树 bin --list 应 exit 0');
  assert.equal(fromDist.code, 0, '<out>/bin --list 应 exit 0');
  assert.ok(fromSource.pairs.length > 0, '源码树 --list 条目数为 0，测试前提不成立');
  assert.equal(fromDist.pairs.length, fromSource.pairs.length, '临时 out 与源码树的子命令条目数必须相同');
  assert.deepEqual(
    fromDist.pairs,
    fromSource.pairs,
    '每条 description 必须与源码树一致（dist 形态不得退化成路径或兜底文案）',
  );
});

test('本文件不写仓内 dist/：构建只落 --out 临时目录', (t) => {
  const before = existsSync(repoDist) ? fingerprint(repoDist) : '<absent>';
  const out = makeOut(t);
  runBuild(out);
  const after = existsSync(repoDist) ? fingerprint(repoDist) : '<absent>';
  assert.equal(after, before, '构建应只写 --out 指定的临时目录，不得改动仓内 dist/');
  assert.ok(existsSync(join(out, 'build-info.json')), '临时 out 应含 build-info.json');
});

test('--out 契约：--help 说明缺省仍是包根 dist/，未知参数与空值 exit 2', () => {
  const help = spawnSync(process.execPath, [buildScript, '--help'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(help.status, 0, 'build-dist --help 应 exit 0');
  assert.match(help.stdout, /--out <dir>/, '--help 应写明 --out <dir>');
  assert.match(help.stdout, /缺省 <包根>\/dist/, '--help 应写明缺省仍是 <包根>/dist');

  const unknown = spawnSync(process.execPath, [buildScript, '--nope'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(unknown.status, 2, '未知参数应 exit 2');
  assert.match(unknown.stderr, /未知参数/);

  const empty = spawnSync(process.execPath, [buildScript, '--out'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(empty.status, 2, '--out 缺值应 exit 2');
  assert.match(empty.stderr, /--out 需要一个目录参数/);
});

test('--out 安全闸：拒绝覆盖非空且不像 dist 的目录，且不删其内容', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-dist-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'precious.txt'), 'keep');
  const result = spawnSync(process.execPath, [buildScript, '--out', dir], { cwd: repoRoot, encoding: 'utf8' });
  assert.notEqual(result.status, 0, '不该成功：--out 指向非空且不像 dist 的目录');
  assert.match(result.stderr, /拒绝覆盖/, '应给出拒绝原因：' + result.stderr);
  assert.equal(readFileSync(join(dir, 'precious.txt'), 'utf8'), 'keep', '被拒绝时不得删除目录内容');
  assert.equal(existsSync(join(dir, 'bin', 'apk2hap.mjs')), false, '被拒绝时不得写入产物');
});
