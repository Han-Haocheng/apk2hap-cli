#!/usr/bin/env node
/**
 * pack-install-check.mjs —— 安装形态自检：把包打出来、装进临时前缀、按用户视角逐条断言。
 *
 * 为什么需要它：源码树能跑不代表装上能跑。2026-11-28 两次翻车都在这里
 * （.ts 在 node_modules 下无法类型擦除；stage argv 指向 cli/*.ts 而安装包只发 dist/*.js），
 * 而两次都是 --help 通过、真正子命令失败。所以本脚本不只验 --help，还跑一条真实 case 两阶段。
 *
 * 用法：
 *   node scripts/pack-install-check.mjs [--json] [--keep] [--no-case]
 * 退出码：0 全部通过 / 1 有断言失败 / 2 用法或前置错误（npm 不可用等）
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = [
  '用法：node scripts/pack-install-check.mjs [--json] [--keep] [--no-case]',
  '',
  '做什么：npm pack → 装到临时 prefix → 在临时"用户工程"目录下断言：',
  '  1) --list 条目数与源码树一致  2) --help / extract-closure --help / detect-stack --help 均 rc=0 且非空',
  '  3) --list 里没有"用途尚未登记"兜底描述  4) 跑一条真实 case 的 adapt,diff 两阶段（--no-case 跳过）',
  '  5) --version 次行是构建标识 build <sha> 而不是 source（证明 dist 带上了 build-info.json）；\n' +
  '     --version --json 与安装包内的 dist/build-info.json 逐字段一致（issue #35 对账口径）',
  '  6) 跑完后安装包目录内没有出现 out/（不得污染安装目录）',
  '  7) 技能安装：安装期被 APK2HAP_SKIP_SKILL_INSTALL=1 挡住，手动跑落 <tmpHome>/.agents/skills/apk2hap',
  '  8) 预建 <tmpHome>/cc-switch/skills 后重跑，技能改落 <tmpHome>/cc-switch/skills/apk2hap',
  '退出码：0 通过 / 1 断言失败 / 2 用法或前置错误',
].join('\n');

const argv = process.argv.slice(2);
const json = argv.includes('--json');
const keep = argv.includes('--keep');
const withCase = !argv.includes('--no-case');
if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); process.exit(0); }
const unknown = argv.filter((a) => !['--json', '--keep', '--no-case', '--help', '-h'].includes(a));
if (unknown.length > 0) { console.error('未知参数：' + unknown.join(' ')); console.error(USAGE); process.exit(2); }

/** 安装形态包根：<prefix>/lib/node_modules/apk2hap-cli（--version --json 也要能对上这里的 dist/build-info.json）。 */
function pkgDirOf(prefixDir) {
  return join(prefixDir, 'lib', 'node_modules', 'apk2hap-cli');
}

const results = [];
function record(id, ok, detail) { results.push({ id, ok, detail }); }
function run(cmd, args, cwd, env) {
  // 默认注入 APK2HAP_SKIP_SKILL_INSTALL=1：分发器带惰性技能补装，自检里任何一次裸调用都会写真实 $HOME。
  // 技能落点由 6c/6d 两条显式带临时 HOME 的断言覆盖，那里显式传 env 覆盖本默认值。
  const effectiveEnv = env === undefined ? { ...process.env, APK2HAP_SKIP_SKILL_INSTALL: '1' } : env;
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 600000, env: effectiveEnv });
  return { code: r.status, out: (r.stdout ?? ''), err: (r.stderr ?? ''), error: r.error };
}
function detailOf(r, extra) {
  const base = 'rc=' + r.code + (extra ? ' ' + extra : '');
  if (r.error !== undefined && r.error !== null) return base + ' spawn错误=' + r.error.message;
  return base + (r.err ? ' stderr=' + r.err.trim().slice(0, 200) : '');
}

const work = mkdtempSync(join(tmpdir(), 'apk2hap-pack-'));
const prefix = join(work, 'prefix');
const proj = join(work, 'proj');
mkdirSync(proj, { recursive: true });
try {
  // 1) 打包
  const pack = run('npm', ['pack', '--pack-destination', work], PKG_ROOT);
  const tgz = (readdirSync(work).find((f) => f.endsWith('.tgz')) ?? '');
  record('npm-pack', pack.code === 0 && tgz !== '', pack.code === 0 ? tgz : (pack.err || pack.out).slice(-400));
  if (tgz === '') throw new Error('打包失败，后续无法断言');

  // 2) 装到临时前缀。postinstall 会尝试把技能装进 $HOME —— 这里必须挡住，
  //    否则自检写的是真实 ~/.agents/skills（技能落点另有专项断言，见 6c/6d）。
  const tmpHome = join(work, 'home');
  mkdirSync(tmpHome, { recursive: true });
  const installEnv = { ...process.env, HOME: tmpHome, APK2HAP_SKIP_SKILL_INSTALL: '1' };
  const inst = run('npm', ['i', '-g', '--prefix', prefix, join(work, tgz)], work, installEnv);
  const bin = join(prefix, 'bin', 'apk2hap');
  record('npm-install', inst.code === 0 && existsSync(bin), inst.code === 0 ? bin : (inst.err || inst.out).slice(-400));
  if (!existsSync(bin)) throw new Error('安装失败，没有 bin');

  // 3) 源码树 --list 作为基准
  const srcList = run(process.execPath, [join(PKG_ROOT, 'bin', 'apk2hap.mjs'), '--list'], PKG_ROOT);
  let srcCount = -1;
  try { srcCount = JSON.parse(srcList.out).length; } catch { srcCount = -1; }
  record('source-list-parse', srcCount > 0, '源码树条目数=' + srcCount);

  // 4) 安装形态 --list
  const listRun = run(bin, ['--list'], proj);
  let items = null;
  try { items = JSON.parse(listRun.out); } catch { items = null; }
  record('installed-list', listRun.code === 0 && Array.isArray(items) && items.length === srcCount,
    'rc=' + listRun.code + ' 条目=' + (items?.length ?? 'parse-fail') + ' 期望=' + srcCount);
  const fallback = (items ?? []).filter((it) => String(it.description ?? '').includes('用途尚未登记')).length;
  record('descriptions-not-degraded', items !== null && fallback === 0, '兜底描述=' + fallback);

  // 5) 三个 --help
  for (const [id, args] of [['help-root', ['--help']], ['help-extract-closure', ['extract-closure', '--help']], ['help-detect-stack', ['detect-stack', '--help']]]) {
    const r = run(bin, args, proj);
    record(id, r.code === 0 && r.out.trim().length > 0, 'rc=' + r.code + ' bytes=' + r.out.length);
  }

  // 5b) --version：首行是版本契约，次行必须是构建标识。安装形态没有 git 仓库，gitSha 允许是 unknown，
  //      但绝不能是 source —— 那说明打包时漏了 dist/build-info.json，用户又回到「不知道装的是哪一版」。
  const verRun = run(bin, ['--version'], proj);
  const verLines = verRun.out.trim().split('\n');
  const buildMark = verLines[1] ?? '';
  record('version-has-build', verRun.code === 0 && buildMark.startsWith('build ') && !buildMark.includes('source'),
    'rc=' + verRun.code + ' 次行=' + (buildMark || '（无）'));

  // 5c) 机器可读对账（issue #35）：--version --json 必须与安装包里的 dist/build-info.json 逐字段一致。
  //     sha 能不能对到上游由 pushed 表达（安装形态没有 git，故只验「同源 + 字段齐全 + 不冒充」）。
  const jsonRun = run(bin, ['--version', '--json'], proj);
  let verPayload = null;
  try { verPayload = JSON.parse(jsonRun.out); } catch { verPayload = null; }
  let distInfo = null;
  try { distInfo = JSON.parse(readFileSync(join(pkgDirOf(prefix), 'dist', 'build-info.json'), 'utf8')); } catch { distInfo = null; }
  const sameBuild = verPayload !== null && distInfo !== null && verPayload.build !== undefined &&
    verPayload.build.source === 'dist' && verPayload.build.gitSha === distInfo.gitSha &&
    verPayload.build.dirty === distInfo.dirty && verPayload.build.gitBranch === distInfo.gitBranch &&
    verPayload.build.commitDate === distInfo.commitDate && verPayload.build.pushed === distInfo.pushed;
  record('version-json-reconciles', sameBuild,
    'rc=' + jsonRun.code + ' build=' + JSON.stringify(verPayload === null ? null : verPayload.build));

  // 6) 真实 case 两阶段（只有它能证明 stage 子进程、dist 脚本映射、产物落点都对）
  if (withCase) {
    const r = run(bin, ['case', '--case', 'book-knowledge-repository', '--stage', 'adapt,diff', '--json'], proj);
    let rep = null;
    try { rep = JSON.parse(r.out); } catch { rep = null; }
    const stages = rep?.stages ?? [];
    const ok = r.code === 0 && rep?.pass === true && stages.length === 2 && stages.every((s) => s.status === 'PASS');
    record('case-adapt-diff', ok, ok ? '2/2 PASS' : ('rc=' + r.code + ' pass=' + rep?.pass + ' ' + stages.map((s) => s.name + ':' + s.status).join(',')));
    record('case-outputs-in-cwd', existsSync(join(proj, 'out', 'case', 'book-knowledge-repository', 'ets')), '产物应落调用者 cwd');
    record('case-logs-in-cwd', existsSync(join(proj, 'out', 'logs', 'case-book-knowledge-repository-adapt.log')), '日志应落调用者 cwd');
  }

  // 6b) runner 模式：与 stage 是两条代码路径，只验一条会让另一条成为盲区
  if (withCase) {
    const r = run(bin, ['case', '--case', 'js-ts', '--stage', 'g1', '--json'], proj);
    let rep = null;
    try { rep = JSON.parse(r.out); } catch { rep = null; }
    const ok = r.code === 0 && rep?.pass === true;
    record('case-runner-g1', ok, ok ? 'PASS' : ('rc=' + r.code + ' pass=' + rep?.pass));
    record('runner-outputs-in-cwd', existsSync(join(proj, 'out', 'js-ts')), 'runner 产物应落调用者 cwd');
  }

  const pkgDir = join(prefix, 'lib', 'node_modules', 'apk2hap-cli');

  // 6c) 技能安装：安装期 postinstall 必须被 APK2HAP_SKIP_SKILL_INSTALL=1 挡住
  record('skill-install-skipped-on-install', !existsSync(join(tmpHome, '.agents', 'skills', 'apk2hap')),
    'postinstall 应被 SKIP 挡住，未写 ' + join(tmpHome, '.agents', 'skills', 'apk2hap'));

  // 6d) 手动跑安装器：默认落 <home>/.agents/skills/apk2hap；预建 ~/cc-switch/skills 后改落那里
  const installer = join(pkgDir, 'bin', 'install-skills.mjs');
  const skillEnv = { ...process.env, HOME: tmpHome };
  delete skillEnv.APK2HAP_SKIP_SKILL_INSTALL;
  delete skillEnv.APK2HAP_SKILLS_DIR;
  const defaultSkillDir = join(tmpHome, '.agents', 'skills', 'apk2hap');
  const skillDefault = run(process.execPath, [installer, '--json'], proj, skillEnv);
  record('skill-install-default', skillDefault.code === 0 &&
    existsSync(join(defaultSkillDir, 'SKILL.md')) && existsSync(join(defaultSkillDir, '.install.json')),
    'rc=' + skillDefault.code + ' 目录=' + defaultSkillDir);
  mkdirSync(join(tmpHome, 'cc-switch', 'skills'), { recursive: true });
  const ccSwitchSkillDir = join(tmpHome, 'cc-switch', 'skills', 'apk2hap');
  const skillCcSwitch = run(process.execPath, [installer, '--json'], proj, skillEnv);
  record('skill-install-cc-switch', skillCcSwitch.code === 0 &&
    existsSync(join(ccSwitchSkillDir, 'SKILL.md')) && existsSync(join(ccSwitchSkillDir, '.install.json')),
    'rc=' + skillCcSwitch.code + ' 目录=' + ccSwitchSkillDir);

  // 7) 安装目录不得被写脏
  record('no-out-in-package', !existsSync(join(pkgDir, 'out')), pkgDir + '/out 不应存在');
} catch (error) {
  record('fatal', false, error instanceof Error ? error.message : String(error));
} finally {
  if (!keep) rmSync(work, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
if (json) {
  process.stdout.write(JSON.stringify({ ok: failed.length === 0, failCount: failed.length, total: results.length, items: results, ...(keep ? { kept: work } : {}) }, null, 2) + '\n');
} else {
  for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.id.padEnd(26) + ' ' + r.detail);
  console.log('');
  console.log('安装形态自检：' + (results.length - failed.length) + '/' + results.length + (keep ? '（保留：' + work + '）' : ''));
}
process.exitCode = failed.length === 0 ? 0 : 1;
