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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
