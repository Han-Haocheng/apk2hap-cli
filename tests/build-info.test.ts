import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeBuild } from '../src/build/build-info.ts';

/**
 * 构建标识的可对账契约（issue #35）：
 * - build-info.json 只记构建时 git 已有的事实（sha / dirty / branch / commitDate / pushed），不记时钟与随机值；
 * - describeBuild 读取归一：'' → null / 'unknown'、非布尔 pushed → null、版本三级兜底（package.json → 构建标识 → 0.0.0）；
 * - `--version --json` 与 build-info.json 逐字段一致，脚本 / CI 才能拿它对账；
 * - `pushed === false` 的包在仓历史里可能查无此提交，`--version` 必须显式提示，而不是打一个没人能对的 sha。
 * 全部在临时目录里造，不写仓内 dist/，也不依赖本地工作树脏不脏。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const buildScript = join(repoRoot, 'scripts', 'build-dist.mjs');
const sourceBin = join(repoRoot, 'bin', 'apk2hap.mjs');
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { name: string; version: string };

interface Hooks {
  after: (fn: () => void) => void;
}

function makeTmp(t: Hooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-buildinfo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runNode(args: string[], cwd: string): { code: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** 只读探测宿主机 git 事实：git 不可用或不在仓库里返回 ''。 */
function git(args: string[]): string {
  const res = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
  return res.status === 0 ? (res.stdout ?? '').trim() : '';
}

/** 造一个 dist 形态目录：<dir>/build-info.json + <dir>/bin/apk2hap.mjs（bin 原样复制）。 */
function makeDistLike(t: Hooks, info: Record<string, unknown> | null): string {
  const dir = makeTmp(t);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  copyFileSync(sourceBin, join(dir, 'bin', 'apk2hap.mjs'));
  if (info !== null) writeFileSync(join(dir, 'build-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
  return dir;
}

const FULL_INFO = {
  name: 'apk2hap-cli',
  version: pkg.version,
  gitSha: '0123456789ab',
  dirty: false,
  gitBranch: 'main',
  commitDate: '2026-11-30T10:01:59+08:00',
  pushed: true,
};

test('describeBuild：源码树没有构建标识 → source，字段仍齐全（version 取 package.json）', (t) => {
  const dir = makeTmp(t);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'apk2hap-cli', version: '9.9.9' }), 'utf8');
  const build = describeBuild(dir);
  assert.equal(build.source, 'source');
  assert.equal(build.gitSha, 'unknown');
  assert.equal(build.dirty, false);
  assert.equal(build.gitBranch, null);
  assert.equal(build.commitDate, null);
  assert.equal(build.pushed, null);
  assert.equal(build.version, '9.9.9', '源码树版本应取 package.json');
  assert.equal(build.prefix, dir);
});

test('describeBuild：dist 形态读包根 build-info.json，字段归一（空串/非布尔不冒充）', (t) => {
  const dir = makeDistLike(t, {
    name: '',
    version: '1.2.3',
    gitSha: '  ',
    dirty: 'yes',
    gitBranch: '',
    commitDate: '',
    pushed: 'maybe',
  });
  const build = describeBuild(dir);
  assert.equal(build.source, 'dist');
  assert.equal(build.prefix, dir);
  assert.equal(build.name, 'apk2hap-cli', 'name 空串应回落包名');
  assert.equal(build.version, '1.2.3', '没有 package.json 时版本退到构建标识');
  assert.equal(build.gitSha, 'unknown', '空白 sha 不冒充提交号');
  assert.equal(build.dirty, false, '非 true 的 dirty 一律 false');
  assert.equal(build.gitBranch, null);
  assert.equal(build.commitDate, null);
  assert.equal(build.pushed, null, '非布尔 pushed 一律 null（不猜）');
});

test('describeBuild：源码树的 <pkg>/dist/build-info.json 也认，版本坏掉退到构建标识再兜底', (t) => {
  const dir = makeTmp(t);
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'dist', 'build-info.json'), JSON.stringify(FULL_INFO), 'utf8');
  writeFileSync(join(dir, 'package.json'), '{ 坏掉的 json', 'utf8');
  const build = describeBuild(dir);
  assert.equal(build.source, 'dist');
  assert.equal(build.prefix, join(dir, 'dist'));
  assert.equal(build.gitSha, '0123456789ab');
  assert.equal(build.version, pkg.version, 'package.json 不可解析时用构建标识里的 version');

  const empty = makeTmp(t);
  writeFileSync(join(empty, 'package.json'), '{ 坏掉的 json', 'utf8');
  assert.equal(describeBuild(empty).version, '0.0.0', '两处都没有时兜底 0.0.0');
});

test('build-dist 真构建：gitSha/gitBranch/commitDate 与 git 实测一致，pushed 只在能判定时给布尔', (t) => {
  const out = join(makeTmp(t), 'dist');
  const build = runNode([buildScript, '--out', out], repoRoot);
  assert.equal(build.code, 0, build.stderr || build.stdout);
  const info = JSON.parse(readFileSync(join(out, 'build-info.json'), 'utf8')) as Record<string, unknown>;

  const sha = git(['rev-parse', '--short=12', 'HEAD']);
  if (sha !== '') assert.equal(info.gitSha, sha, 'gitSha 必须是构建时 HEAD 的短 sha');
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  assert.equal(info.gitBranch, branch === '' || branch === 'HEAD' ? null : branch);
  assert.equal(info.commitDate, git(['log', '-1', '--format=%cI', 'HEAD']) || null);
  const remoteRefs = git(['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes/']);
  if (remoteRefs === '') {
    assert.equal(info.pushed, null, '没有远端引用时 pushed 必须是 null，不许猜');
  } else {
    assert.equal(info.pushed, git(['branch', '-r', '--contains', 'HEAD']) !== '');
  }
  assert.equal(info.name, pkg.name);
  assert.equal(info.version, pkg.version);
});

test('--version --json 与 build-info.json 逐字段一致（机器对账口径）', (t) => {
  const out = join(makeTmp(t), 'dist');
  const build = runNode([buildScript, '--out', out], repoRoot);
  assert.equal(build.code, 0, build.stderr || build.stdout);
  const info = JSON.parse(readFileSync(join(out, 'build-info.json'), 'utf8')) as Record<string, unknown>;

  const res = runNode([join(out, 'bin', 'apk2hap.mjs'), '--version', '--json'], out);
  assert.equal(res.code, 0, res.stderr);
  const payload = JSON.parse(res.stdout) as Record<string, unknown>;
  assert.equal(payload.prefix, out, 'prefix 应是这一份产物的根');
  assert.equal(payload.version, pkg.version);
  assert.deepEqual(payload.build, {
    source: 'dist',
    gitSha: info.gitSha,
    dirty: info.dirty,
    gitBranch: info.gitBranch,
    commitDate: info.commitDate,
    pushed: info.pushed,
  });
});

test('--version 第三行：只有 pushed=false 才提示「仓历史里可能查无此提交」', (t) => {
  const notPushed = makeDistLike(t, { ...FULL_INFO, pushed: false });
  const res = runNode([join(notPushed, 'bin', 'apk2hap.mjs'), '--version'], notPushed);
  assert.equal(res.code, 0, res.stderr);
  const lines = res.stdout.trim().split('\n');
  assert.equal(lines[0], 'apk2hap-cli ' + pkg.version + ' (' + notPushed + ')');
  assert.match(lines[1], /^build 0123456789ab$/, '次行仍是 build <sha>（格式不变）');
  assert.equal(lines.length, 3, 'pushed=false 时应有第三行提示：' + JSON.stringify(lines));
  assert.match(lines[2], /查无此提交/);

  for (const pushed of [true, null]) {
    const dir = makeDistLike(t, { ...FULL_INFO, pushed });
    const ok = runNode([join(dir, 'bin', 'apk2hap.mjs'), '--version'], dir);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(ok.stdout.trim().split('\n').length, 2, 'pushed=' + String(pushed) + ' 时不该多发提示');
  }
});

test('--version：没有构建标识时仍 exit 0，且 --json 明说 source（不伪造 sha）', (t) => {
  const dir = makeDistLike(t, null);
  const plain = runNode([join(dir, 'bin', 'apk2hap.mjs'), '--version'], dir);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(plain.stdout.trim().split('\n')[1], 'build source（未构建）');

  const json = runNode([join(dir, 'bin', 'apk2hap.mjs'), '--version', '--json'], dir);
  assert.equal(json.code, 0, json.stderr);
  const payload = JSON.parse(json.stdout) as { build: Record<string, unknown> };
  assert.equal(payload.build.source, 'source');
  assert.equal(payload.build.gitSha, 'unknown');
  assert.equal(existsSync(join(dir, 'build-info.json')), false);
});

/**
 * issue #47：`npm test` 在 Node 22/24 上崩。
 *
 * `node --test tests/` 把目录当 **--test 的参数**，Node 22/24 会按模块路径解析它，报
 * `Error: Cannot find module '<repo>/tests'`；只有本地 Node 26 才意外接受目录。
 * 所以 scripts.test 必须写成带引号的 glob（引号交给 node 自己展开，不依赖 shell），
 * 与 ci.yml / release.yml 里跑的形态一致。这条断言在 Node 26 上也有效——它锁的是形式，不是运行时。
 */
test('package.json 的 scripts.test 必须是 glob 形式（issue #47）：Node 22/24 不接受目录参数', () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  const command = manifest.scripts?.test ?? '';
  assert.ok(command !== '', 'package.json 缺 scripts.test');

  assert.match(
    command,
    /--test\s+'tests\/\*\.test\.ts'/,
    "scripts.test 必须是 node --test 'tests/*.test.ts'（node 22/24 对 node --test tests/ 报 Cannot find module <repo>/tests）：" + command,
  );

  // 反证：不许再出现「目录形式」的参数（tests 或 tests/），那是被 Node 22/24 当模块路径的那一种。
  const directoryForm = command.split(/\s+/).filter((arg) => arg === 'tests' || arg === 'tests/');
  assert.deepEqual(directoryForm, [], 'scripts.test 不能把目录当 --test 参数：' + command);
});
