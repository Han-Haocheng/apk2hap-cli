/**
 * scripts/release-check.mjs 的契约测试：12 处版本声明、人读/JSON 两种输出、退出码 0/1/2。
 *
 * 原则：
 *   - 全部在 os.tmpdir 里自建「最小包」夹具，绝不读真仓再断言（否则版本一升就红）；
 *   - 只依赖子进程行为，不 import 脚本内部函数，避免把实现细节钉成契约；
 *   - 临时目录用 after 钩子统一删，失败也不留垃圾。
 *
 * 跑法：node --test tests/release-check.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCRIPT = join(ROOT, 'scripts', 'release-check.mjs');
const TEMP_DIRS: string[] = [];

after(() => {
  for (const dir of TEMP_DIRS) rmSync(dir, { recursive: true, force: true });
});

/** 夹具版本：故意与真仓版本无关，证明脚本不认死值。 */
const FIXTURE_VERSION = '9.9.9';

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  TEMP_DIRS.push(dir);
  return dir;
}

function packageJson(version: string): string {
  return JSON.stringify({ name: 'fixture-cli', version, private: true, license: 'MIT' }, null, 2) + '\n';
}

function packageLock(version: string): string {
  return JSON.stringify({
    name: 'fixture-cli',
    version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: 'fixture-cli', version, license: 'MIT' },
      'node_modules/fixture-dep': { version: '1.0.0', license: 'MIT' },
    },
  }, null, 2) + '\n';
}

function readme(version: string): string {
  return [
    '# fixture-cli',
    '',
    `**Status: v${version} · pre-1.0 · MIT**`,
    '',
    '## 2. Install',
    '',
    '```bash',
    `npm pack                        # -> apk2hap-cli-${version}.tgz (prepack builds dist/)`,
    `npm i -g --prefix "$HOME/.local" apk2hap-cli-${version}.tgz`,
    `apk2hap --version               # line 1: apk2hap-cli ${version} (<prefix root>)`,
    '```',
    '',
  ].join('\n');
}

function readmeZh(version: string): string {
  return [
    '# fixture-cli',
    '',
    `**Status: v${version} · pre-1.0 · MIT**`,
    '',
    '## 2. 安装与升级',
    '',
    '```bash',
    `npm pack                        # -> apk2hap-cli-${version}.tgz（prepack 顺带构建 dist/）`,
    `npm i -g --prefix "$HOME/.local" apk2hap-cli-${version}.tgz`,
    `apk2hap --version               # 首行：apk2hap-cli ${version} (<前缀根>)`,
    '```',
    '',
  ].join('\n');
}

function agents(version: string): string {
  return [
    '## 5 发布与安装形态',
    '',
    '| 步骤 | 命令 |',
    '|---|---|',
    `| 打包 | \`npm pack\` → \`apk2hap-cli-<version>.tgz\`（当前 \`${version}\`） |`,
    '',
  ].join('\n');
}

/** 造一个「12 处全对齐」的夹具根。 */
function makeRepo(version = FIXTURE_VERSION): string {
  const dir = makeTmp('release-check-');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), packageJson(version));
  writeFileSync(join(dir, 'package-lock.json'), packageLock(version));
  writeFileSync(join(dir, 'README.md'), readme(version));
  writeFileSync(join(dir, 'README.zh-CN.md'), readmeZh(version));
  writeFileSync(join(dir, 'AGENTS.md'), agents(version));
  return dir;
}

function run(args: string[]): { code: number; out: string; err: string } {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  return { code: res.status ?? -1, out: res.stdout ?? '', err: res.stderr ?? '' };
}

// ---------------------------------------------------------------- 用例

test('12 处全对齐：rc 0，人读模式逐处 ok 且点名 file:line', () => {
  const dir = makeRepo();
  const res = run(['--root', dir]);
  assert.equal(res.code, 0, 'rc 应为 0，stderr=' + res.err);
  assert.match(res.out, /12\/12 处对齐/, '摘要应报 12/12：' + res.out);
  for (const where of [
    'package.json:3',
    'package-lock.json:3',
    'package-lock.json:9',
    'README.md:3',
    'README.md:8',
    'README.md:9',
    'README.md:10',
    'README.zh-CN.md:3',
    'README.zh-CN.md:8',
    'README.zh-CN.md:9',
    'README.zh-CN.md:10',
    'AGENTS.md:5',
  ]) {
    assert.ok(res.out.includes(where), '应点名 ' + where + '：' + res.out);
  }
  assert.ok(!/^fail /m.test(res.out), '全对齐时不应出现 fail 行：' + res.out);
});

test('改坏中文 README 的 tgz 名：rc 1 且点名 README.zh-CN.md:8', () => {
  const dir = makeRepo();
  const bad = readmeZh(FIXTURE_VERSION).replace(
    `apk2hap-cli-${FIXTURE_VERSION}.tgz（prepack`,
    'apk2hap-cli-9.9.8.tgz（prepack',
  );
  writeFileSync(join(dir, 'README.zh-CN.md'), bad);
  const res = run(['--root', dir]);
  assert.equal(res.code, 1, '有漂移时 rc 应为 1，stdout=' + res.out);
  assert.match(res.out, /fail README\.zh-CN\.md:8/, '应点名漂移位置：' + res.out);
  assert.match(res.out, /期望 9\.9\.9，发现 9\.9\.8/, '应同时报期望值与实际值：' + res.out);
});

test('--json：字段齐、ok=false 时 failures 逐条带 file/line/expected/found', () => {
  const dir = makeRepo();
  writeFileSync(join(dir, 'AGENTS.md'), agents('9.9.8'));
  const res = run(['--json', '--root', dir]);
  assert.equal(res.code, 1, 'RC 应为 1，stderr=' + res.err);
  const report = JSON.parse(res.out) as {
    ok: boolean; version: string; root: string; checks: number; sites: number;
    failed: number; problems: unknown[]; results: unknown[]; failures: Array<Record<string, unknown>>;
  };
  for (const key of ['ok', 'version', 'root', 'checks', 'sites', 'failed', 'problems', 'results', 'failures']) {
    assert.ok(key in report, 'JSON 缺字段 ' + key + '：' + res.out);
  }
  assert.equal(report.ok, false);
  assert.equal(report.version, '9.9.9');
  assert.equal(report.sites, 12);
  assert.equal(report.failed, 1);
  assert.equal(report.results.length, 12);
  assert.equal(report.failures.length, 1);
  const row = report.failures[0];
  assert.equal(row.file, 'AGENTS.md');
  assert.equal(row.line, 5);
  assert.equal(row.expected, '9.9.9');
  assert.equal(row.found, '9.9.8');
});

test('缺文件：rc 2，并在 stderr 点名缺的路径', () => {
  const dir = makeRepo();
  rmSync(join(dir, 'AGENTS.md'));
  const res = run(['--root', dir]);
  assert.equal(res.code, 2, '前置缺失 rc 应为 2：' + res.err);
  assert.match(res.err, /AGENTS\.md/, 'stderr 应点名缺的文件：' + res.err);
});

test('真值本身不合法：rc 2（不把坏 package.json 当漂移）', () => {
  const dir = makeRepo();
  writeFileSync(join(dir, 'package.json'), '{\n  "name": "fixture-cli",\n  "version": "not-a-version"\n}\n');
  const res = run(['--root', dir]);
  assert.equal(res.code, 2, 'version 不合法应为 rc 2：' + res.err);
  assert.match(res.err, /version/, 'stderr 应说明 version 不合法：' + res.err);
});

test('夹具里 node_modules 段的 version 不算漂移（只扫本包声明）', () => {
  const dir = makeRepo();
  const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };
  assert.equal(lock.packages['node_modules/fixture-dep']?.version, '1.0.0', '夹具应带一条无关依赖');
  const res = run(['--root', dir]);
  assert.equal(res.code, 0, '无关依赖的 version 不应判漂移：' + res.out);
});

test('--root 缺值：rc 2，绝不回落到默认根（否则 CI 少传变量会假绿）', () => {
  const bare = run(['--root']);
  assert.equal(bare.code, 2, '--root 无值应为 rc 2：out=' + bare.out + ' err=' + bare.err);
  assert.match(bare.err, /--root 需要一个目录参数/, 'stderr 应说明缺值：' + bare.err);
  assert.ok(!/处对齐/.test(bare.out), '不应输出对齐结论（那是假绿）：' + bare.out);

  const followedByFlag = run(['--root', '--json']);
  assert.equal(followedByFlag.code, 2, '--root 紧跟另一个 flag 也应 rc 2：out=' + followedByFlag.out);
});
