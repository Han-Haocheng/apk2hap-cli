/**
 * 安装期技能落盘（src/skills/install-skills.ts + bin/install-skills.mjs）：
 * 位置优先级、SKIP 开关、幂等（旧文件不残留）、标记文件、source 缺失、dry-run，
 * 以及 postinstall 入口「任何情况都 exit 0」。
 *
 * 所有 home / pkgRoot 都是临时目录，绝不读写真实 ~。
 * 跑法：node --test tests/skill-install.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installSkills, installSkillsFromPackage, readInstallMarker, resolveSkillsTarget } from '../src/skills/install-skills.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

/** 造一份「技能源码」。 */
function makeSource(files: Record<string, string>): string {
  const dir = makeTmp('apk2hap-skill-src-');
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body, 'utf8');
  }
  return dir;
}

/** 造一个「装出来的包根」：package.json + skills/apk2hap/。 */
function makePkg(version: string, withSkill = true): string {
  const root = makeTmp('apk2hap-pkg-');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'apk2hap-cli', version }), 'utf8');
  if (withSkill) {
    mkdirSync(join(root, 'skills', 'apk2hap', 'references'), { recursive: true });
    writeFileSync(join(root, 'skills', 'apk2hap', 'SKILL.md'), '# apk2hap\n', 'utf8');
    writeFileSync(join(root, 'skills', 'apk2hap', 'references', 'a.md'), 'ref\n', 'utf8');
  }
  return root;
}

test('resolveSkillsTarget：默认落 <home>/.agents/skills', () => {
  const home = makeTmp('apk2hap-home-');
  const target = resolveSkillsTarget({ home, env: {} });
  assert.equal(target.reason, 'default');
  assert.equal(target.dir, join(home, '.agents', 'skills'));
  assert.equal(target.skillDir, join(home, '.agents', 'skills', 'apk2hap'));
});

test('resolveSkillsTarget：<home>/cc-switch/skills 存在时优先用它', () => {
  const home = makeTmp('apk2hap-home-');
  mkdirSync(join(home, 'cc-switch', 'skills'), { recursive: true });
  const target = resolveSkillsTarget({ home, env: {} });
  assert.equal(target.reason, 'cc-switch');
  assert.equal(target.dir, join(home, 'cc-switch', 'skills'));
  assert.equal(target.skillDir, join(home, 'cc-switch', 'skills', 'apk2hap'));
});

test('resolveSkillsTarget：APK2HAP_SKILLS_DIR 覆盖两条规则，并展开开头的 ~', () => {
  const home = makeTmp('apk2hap-home-');
  mkdirSync(join(home, 'cc-switch', 'skills'), { recursive: true });
  const relative = resolveSkillsTarget({ home, env: { APK2HAP_SKILLS_DIR: '~/custom/skills' } });
  assert.equal(relative.reason, 'env');
  assert.equal(relative.dir, join(home, 'custom', 'skills'), '~ 必须展开成 home');
  const absolute = join(home, 'abs-skills');
  const absTarget = resolveSkillsTarget({ home, env: { APK2HAP_SKILLS_DIR: absolute } });
  assert.equal(absTarget.dir, absolute, '绝对路径原样使用');
});

test('installSkillsFromPackage：APK2HAP_SKIP_SKILL_INSTALL=1 时完全不碰盘', () => {
  const home = makeTmp('apk2hap-home-');
  const pkgRoot = makePkg('0.2.2');
  const outcome = installSkillsFromPackage({ pkgRoot, home, env: { APK2HAP_SKIP_SKILL_INSTALL: '1' } });
  assert.equal(outcome.skipped, true);
  assert.equal(outcome.skipReason, 'skip-env');
  assert.equal(existsSync(join(home, '.agents')), false, 'SKIP 时不得创建任何目录');
});

test('installSkillsFromPackage：包内没有 skills/apk2hap 时安静跳过，不抛错也不写盘', () => {
  const home = makeTmp('apk2hap-home-');
  const pkgRoot = makePkg('0.2.2', false);
  const outcome = installSkillsFromPackage({ pkgRoot, home, env: {} });
  assert.equal(outcome.skipped, true);
  assert.equal(outcome.skipReason, 'no-source');
  assert.equal(outcome.report, null);
  assert.equal(existsSync(join(home, '.agents')), false);
});

test('installSkills：重复安装先删旧目录（旧文件不残留），并写 .install.json', () => {
  const home = makeTmp('apk2hap-home-');
  const target = join(home, '.agents', 'skills');
  const source = makeSource({ 'SKILL.md': 'v1\n', 'references/old.md': 'old\n' });
  const first = installSkills({ sourceDir: source, target, version: '0.2.2', now: () => new Date('2026-12-01T00:00:00Z') });
  assert.equal(first.installed, true);
  assert.equal(first.removedPrevious, false);
  assert.equal(first.files, 2);
  const skillDir = join(target, 'apk2hap');
  assert.equal(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'), 'v1\n');

  rmSync(join(source, 'references', 'old.md'));
  writeFileSync(join(source, 'SKILL.md'), 'v2\n', 'utf8');
  writeFileSync(join(source, 'new.md'), 'new\n', 'utf8');
  const second = installSkills({ sourceDir: source, target, version: '0.2.3', now: () => new Date('2026-12-02T00:00:00Z') });
  assert.equal(second.removedPrevious, true, '重装前必须删旧目录');
  assert.deepEqual(readdirSync(skillDir).sort(), ['.install.json', 'SKILL.md', 'new.md', 'references'], '目录结构照抄');
  assert.equal(existsSync(join(skillDir, 'references', 'old.md')), false, '旧文件不得残留');

  const marker = readInstallMarker(target);
  assert.ok(marker !== null);
  assert.equal(marker.package, 'apk2hap');
  assert.equal(marker.version, '0.2.3');
  assert.equal(marker.installedAt, '2026-12-02T00:00:00.000Z');
  assert.equal(marker.sourceDir, source);
  assert.deepEqual(JSON.parse(readFileSync(join(skillDir, '.install.json'), 'utf8')), marker);
});

test('installSkills：dryRun 只统计不改盘', () => {
  const home = makeTmp('apk2hap-home-');
  const target = join(home, '.agents', 'skills');
  const source = makeSource({ 'SKILL.md': 'x\n', 'references/a.md': 'a\n' });
  const report = installSkills({ sourceDir: source, target, version: '0.2.2', dryRun: true });
  assert.equal(report.dryRun, true);
  assert.equal(report.installed, false);
  assert.equal(report.files, 2);
  assert.equal(existsSync(join(target, 'apk2hap')), false, 'dryRun 不得落盘');
});

test('bin/install-skills.mjs：按 HOME 安装且 exit 0；SKIP=1 时跳过仍 exit 0', () => {
  const binPath = join(repoRoot, 'bin', 'install-skills.mjs');
  const home = makeTmp('apk2hap-home-');
  const env = { ...process.env, HOME: home };
  delete env.APK2HAP_SKIP_SKILL_INSTALL;
  delete env.APK2HAP_SKILLS_DIR;
  const installed = spawnSync(process.execPath, [binPath, '--json'], { encoding: 'utf8', env, timeout: 60000 });
  assert.equal(installed.status, 0, installed.stderr);
  const skillDir = join(home, '.agents', 'skills', 'apk2hap');
  assert.ok(existsSync(join(skillDir, 'SKILL.md')), '源码树里也要能装出 SKILL.md');
  assert.ok(existsSync(join(skillDir, '.install.json')));

  const skippedHome = makeTmp('apk2hap-home-');
  const skipped = spawnSync(process.execPath, [binPath, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: skippedHome, APK2HAP_SKIP_SKILL_INSTALL: '1' },
    timeout: 60000,
  });
  assert.equal(skipped.status, 0, 'SKIP 也是成功退出');
  assert.equal(existsSync(join(skippedHome, '.agents')), false);
});

/** 跑分发器：剥掉 NODE_TEST_CONTEXT（否则惰性补装按测试环境跳过），HOME 指向临时目录。 */
function runBin(args: string[], home: string, extra: Record<string, string> = {}): { rc: number | null; stdout: string; stderr: string } {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home };
  delete env.NODE_TEST_CONTEXT;
  delete env.APK2HAP_SKIP_SKILL_INSTALL;
  delete env.APK2HAP_SKILLS_DIR;
  delete env.APK2HAP_SKILLS_DEBUG;
  Object.assign(env, extra);
  const result = spawnSync(process.execPath, [join(repoRoot, 'bin', 'apk2hap.mjs'), ...args], {
    encoding: 'utf8',
    env,
    timeout: 120000,
  });
  return { rc: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('惰性补装：首次运行任意命令就装好技能，--version --json 仍是纯 JSON', () => {
  const home = makeTmp('apk2hap-home-');
  const run = runBin(['--version', '--json'], home);
  assert.equal(run.rc, 0, run.stderr);
  const payload = JSON.parse(run.stdout) as { version?: string };
  assert.equal(typeof payload.version, 'string');
  const skillDir = join(home, '.agents', 'skills', 'apk2hap');
  assert.ok(existsSync(join(skillDir, 'SKILL.md')), '首次运行必须把技能装上');
  const marker = JSON.parse(readFileSync(join(skillDir, '.install.json'), 'utf8')) as { version: string };
  assert.equal(marker.version, payload.version);
});

test('惰性补装：标记存在且版本一致时不重复拷贝（探针与 mtime 都不动）', () => {
  const home = makeTmp('apk2hap-home-');
  assert.equal(runBin(['--version', '--json'], home).rc, 0);
  const skillDir = join(home, '.agents', 'skills', 'apk2hap');
  const sentinel = join(skillDir, 'probe.txt');
  writeFileSync(sentinel, 'keep\n', 'utf8');
  const markerPath = join(skillDir, '.install.json');
  const before = statSync(markerPath).mtimeMs;
  const second = runBin(['--version', '--json'], home);
  assert.equal(second.rc, 0, second.stderr);
  assert.ok(existsSync(sentinel), '重装会整删目录，探针还在即证明没有再动盘');
  assert.equal(statSync(markerPath).mtimeMs, before, '标记文件 mtime 不得变化');
});

test('惰性补装：标记版本与当前包版本不同则覆盖安装', () => {
  const home = makeTmp('apk2hap-home-');
  const first = runBin(['--version', '--json'], home);
  assert.equal(first.rc, 0, first.stderr);
  const current = (JSON.parse(first.stdout) as { version: string }).version;
  const skillDir = join(home, '.agents', 'skills', 'apk2hap');
  const markerPath = join(skillDir, '.install.json');
  const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as Record<string, unknown>;
  writeFileSync(markerPath, JSON.stringify({ ...marker, version: '0.0.0-stale' }) + '\n', 'utf8');
  writeFileSync(join(skillDir, 'stale.txt'), 'stale\n', 'utf8');
  const second = runBin(['--version', '--json'], home);
  assert.equal(second.rc, 0, second.stderr);
  assert.equal(existsSync(join(skillDir, 'stale.txt')), false, '版本不同必须整拷覆盖，旧文件不得残留');
  assert.equal((JSON.parse(readFileSync(markerPath, 'utf8')) as { version: string }).version, current);
});

test('惰性补装：APK2HAP_SKIP_SKILL_INSTALL=1 时完全不动盘', () => {
  const home = makeTmp('apk2hap-home-');
  const run = runBin(['--version', '--json'], home, { APK2HAP_SKIP_SKILL_INSTALL: '1' });
  assert.equal(run.rc, 0);
  JSON.parse(run.stdout);
  assert.equal(existsSync(join(home, '.agents')), false);
});

test('惰性补装：目标不可写时命令照常成功、stdout 纯净、stderr 不吵', (t) => {
  if (typeof process.geteuid === 'function' && process.geteuid() === 0) {
    t.skip('root 下 chmod 不挡写盘，无法构造不可写目标');
    return;
  }
  const home = makeTmp('apk2hap-home-');
  const skillsRoot = join(home, '.agents', 'skills');
  mkdirSync(skillsRoot, { recursive: true });
  chmodSync(skillsRoot, 0o555);
  try {
    const run = runBin(['--version', '--json'], home);
    assert.equal(run.rc, 0, '补装失败不得影响命令退出码');
    assert.equal(typeof (JSON.parse(run.stdout) as { version?: string }).version, 'string');
    assert.equal(run.stderr, '', '失败只允许在 APK2HAP_SKILLS_DEBUG=1 时打一行');
    assert.equal(existsSync(join(skillsRoot, 'apk2hap')), false);
  } finally {
    chmodSync(skillsRoot, 0o755);
  }
});
