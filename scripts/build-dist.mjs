#!/usr/bin/env node
/**
 * scripts/build-dist.mjs — 为 npm 安装形态产出 .js 构建产物（零依赖，只用 node 内置模块）。
 *
 * 为什么需要它（2026-11-28 实测，卡 T-20261128160801）：
 *   本包在源码树里靠 Node 的类型擦除直接跑 .ts；但 npm 安装后 .ts 落在 node_modules 下，
 *   Node 一律拒绝（ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），所以「npm 装到用户目录」
 *   必须先有 .js 产物。构建只做两件事：擦除类型、把相对 import 的 .ts 说明符改写成 .js；
 *   不碰任何业务逻辑。
 *
 * 做法：
 *   1. cli/ 与 src/ 下全部 .ts 逐个 stripTypeScriptTypes(mode='strip')，按原目录结构写到 dist/；
 *   2. 相对说明符（from './x.ts' / import './x.ts' / import('./x.ts') / export * from './x.ts'）
 *      的 .ts 一律改写为 .js；改写后仍残留 .ts 说明符即失败（不产出半成品）；
 *   3. bin/apk2hap.mjs 复制到 dist/bin，并把「只认 .ts 入口」的两处字面量改成 .js，
 *      使 dist/bin 从 dist/cli 扫描 .js 子命令；找不到预期片段就报错，不静默产出坏包；
 *   4. 每次先删 dist/ 再写，写入顺序固定（目录项排序），产物确定性：同输入两次构建逐字节一致；
 *   5. 最后写 dist/build-info.json = { name, version, gitSha, dirty, gitBranch, commitDate, pushed }
 *      （只记构建时 git 已有的事实，不含时钟与随机值），让 npm 装出来的包能自报「哪一次构建、
 *      哪个提交、脏不脏、能不能对到上游」；`apk2hap --version` / `--version --json` / doctor 都读它。
 *
 * 用法：node scripts/build-dist.mjs [--out <dir>]（npm pack / npm publish 前由 prepack 自动调用）
 *
 * --out <dir>：产物根，缺省仍是 <包根>/dist（prepack 与 npm publish 行为不变）。测试一律构建到
 *   临时目录 —— 仓内 dist/ 是共享可变状态，本脚本「先 rmSync 再重建」，与读 dist/ 的用例并发时
 *   会把对方复制成半成品（tests/cases-runner-outroot.test.ts 安装形态用例 2/7 随机红的真因）。
 */
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const BIN_SOURCE = join(PKG_ROOT, 'bin', 'apk2hap.mjs');
const TREES = ['cli', 'src'];

const USAGE = [
  '用法：node scripts/build-dist.mjs [--out <dir>]',
  '',
  '  --out <dir>  产物根（缺省 <包根>/dist）。测试传临时目录，避免并发写共享 dist/',
  '  -h, --help   打印本帮助',
].join('\n');

/** --out 解析：缺省仓内 dist/（prepack 不变）；给了就 resolve（相对当前目录）。 */
function parseOutDir(argv) {
  let out = '';
  let seen = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') {
      seen = true;
      out = argv[i + 1] ?? '';
      i += 1;
      continue;
    }
    if (arg.startsWith('--out=')) {
      seen = true;
      out = arg.slice('--out='.length);
      continue;
    }
    process.stderr.write('build-dist: 未知参数 "' + arg + '"\n' + USAGE + '\n');
    process.exit(2);
  }
  if (seen && out.trim() === '') {
    process.stderr.write('build-dist: --out 需要一个目录参数\n' + USAGE + '\n');
    process.exit(2);
  }
  return out.trim() === '' ? join(PKG_ROOT, 'dist') : resolve(out.trim());
}

/**
 * 目标目录安全闸：--out 可以指向任何地方，所以删除前必须确认它是「本脚本之前产出的 dist」
 * （含 build-info.json 或 bin/apk2hap.mjs），或不存在、或空目录；否则拒绝删除，
 * 免得一句 --out ~ 把用户目录清空。
 */
function assertReplaceable(dir) {
  if (!existsSync(dir)) return;
  if (readdirSync(dir).length === 0) return;
  if (existsSync(join(dir, 'build-info.json')) || existsSync(join(dir, 'bin', 'apk2hap.mjs'))) return;
  throw new Error('build-dist: 拒绝覆盖 ' + dir + '（非空且不像本脚本产出的 dist：缺 build-info.json 与 bin/apk2hap.mjs）');
}

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(USAGE + '\n');
  process.exit(0);
}
const DIST_ROOT = parseOutDir(argv);
const BIN_TARGET = join(DIST_ROOT, 'bin', 'apk2hap.mjs');

/** 相对说明符 + .ts 后缀：三种写法共用一条（from / import / 动态 import(）。 */
const RELATIVE_TS_SPECIFIER = /(\bfrom\s*|\bimport\s*|\bimport\(\s*)(['"])(\.{1,2}\/[^'"\n]+)\.ts\2/g;
/** 改写后自检：任何还带 .ts 的 from/import 说明符都算失败。 */
const RESIDUAL_TS_SPECIFIER = /(\bfrom\s*|\bimport\s*|\bimport\(\s*)(['"])([^'"\n]+)\.ts\2/;

/** bin 里两处「入口后缀」字面量：扫描过滤条件与 spawn 目标。 */
const BIN_REWRITES = [
  ["f.endsWith('.ts')", "f.endsWith('.js')"],
  ["target.name + '.ts'", "target.name + '.js'"],
];

/** 递归列出目录下的 .ts 文件（目录项排序，保证构建顺序固定）。 */
function listTsFiles(dir) {
  const found = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...listTsFiles(full));
    else if (name.endsWith('.ts')) found.push(full);
  }
  return found;
}

/** 相对说明符里的 .ts 改写成 .js（注释与普通字符串不会被 from/import 前缀命中）。 */
function rewriteRelativeSpecifiers(code) {
  return code.replace(RELATIVE_TS_SPECIFIER, (_match, keyword, quote, specifier) => keyword + quote + specifier + '.js' + quote);
}

/** 擦类型 + 改写 + 自检 + 落盘，返回产物字节数。 */
function emit(sourceFile, targetFile) {
  const stripped = stripTypeScriptTypes(readFileSync(sourceFile, 'utf8'), { mode: 'strip' });
  const code = rewriteRelativeSpecifiers(stripped);
  const residual = RESIDUAL_TS_SPECIFIER.exec(code);
  if (residual !== null) {
    throw new Error('build-dist: ' + relative(PKG_ROOT, targetFile) + ' 改写后仍残留 .ts 说明符：' + residual[0]);
  }
  mkdirSync(dirname(targetFile), { recursive: true });
  writeFileSync(targetFile, code, 'utf8');
  return Buffer.byteLength(code);
}

/** git 只读探测：拿不到就返回 null，绝不因 git 缺失、不在仓库里或非零退出而让构建失败。 */
function git(args) {
  try {
    const result = spawnSync('git', ['-C', PKG_ROOT, ...args], { encoding: 'utf8', timeout: 30000 });
    if (result.error !== undefined && result.error !== null) return null;
    if (result.status !== 0) return null;
    return result.stdout ?? '';
  } catch {
    return null;
  }
}

/**
 * 构建标识 { name, version, gitSha, dirty, gitBranch, commitDate, pushed }：
 *   gitSha     = git rev-parse --short=12 HEAD（读不到写 'unknown'）；
 *   dirty      = 包根是否有未提交改动（git status --porcelain 有输出即 true）；
 *   gitBranch  = 构建时所在分支，detached HEAD 为 null；
 *   commitDate = HEAD 提交的 committer 时间（ISO 8601），不是打包时间；
 *   pushed     = HEAD 是否落在任一远端跟踪分支上；仓里没有任何远端引用（浅克隆/离线拷贝）时为 null。
 * 为什么要有后三个（issue #35）：gitSha 只是构建机 HEAD 的短 sha，若该提交是本地/未推送提交
 * （或合流时被 squash 改写），它在仓历史里就查无此提交；有了 branch / commitDate / pushed，
 * 使用者不必联网也能判断「这份包是哪个提交、脏不脏、能不能对到上游」。
 * 刻意不写打包时间：tests/dist-build.test.ts 钉死「同输入两次构建逐字节一致」，树状态不变时
 * 本文件也必须字节不变（要可复现的时间只能走 SOURCE_DATE_EPOCH，且默认不写）。
 */
function buildInfo() {
  const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  const sha = (git(['rev-parse', '--short=12', 'HEAD']) ?? '').trim();
  const status = git(['status', '--porcelain', '--', PKG_ROOT]);
  const branchRef = (git(['rev-parse', '--abbrev-ref', 'HEAD']) ?? '').trim();
  const commitDate = (git(['log', '-1', '--format=%cI', 'HEAD']) ?? '').trim();
  const remoteRefs = (git(['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes/']) ?? '').trim();
  const contains = git(['branch', '-r', '--contains', 'HEAD']);
  return {
    name: typeof pkg.name === 'string' ? pkg.name : '',
    version: typeof pkg.version === 'string' ? pkg.version : '',
    gitSha: /^[0-9a-f]{12,40}$/.test(sha) ? sha : 'unknown',
    dirty: status === null ? false : status.trim() !== '',
    gitBranch: branchRef === '' || branchRef === 'HEAD' ? null : branchRef,
    commitDate: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(commitDate) ? commitDate : null,
    // pushed：HEAD 是否落在某个远端跟踪分支上。仓里连远端引用都没有时（浅克隆/离线拷贝）
    // 判不了就写 null —— 不猜；猜错会让 --version 发出假告警。
    pushed: remoteRefs === '' || contains === null ? null : contains.trim() !== '',
  };
}

assertReplaceable(DIST_ROOT);
rmSync(DIST_ROOT, { recursive: true, force: true });

const summary = {};
for (const tree of TREES) {
  const files = listTsFiles(join(PKG_ROOT, tree));
  let bytes = 0;
  for (const sourceFile of files) {
    const targetFile = join(DIST_ROOT, relative(PKG_ROOT, sourceFile).replace(/\.ts$/, '.js'));
    bytes += emit(sourceFile, targetFile);
  }
  summary[tree] = { files: files.length, bytes };
}

let bin = readFileSync(BIN_SOURCE, 'utf8');
for (const [from, to] of BIN_REWRITES) {
  if (!bin.includes(from)) {
    throw new Error('build-dist: bin/apk2hap.mjs 里找不到预期片段，拒绝产出半成品：' + from);
  }
  bin = bin.split(from).join(to);
}
mkdirSync(dirname(BIN_TARGET), { recursive: true });
writeFileSync(BIN_TARGET, bin, 'utf8');

// 工具清单随产物走：dist 形态下 pkgRoot = dist/，cli/tools.ts 与 mcp-server 都按同包根找
// tools-spec.json；不复制的话安装形态会 fail-closed（清单缺失）。源缺失即报错，不产出半成品。
const SPEC_SOURCE = join(PKG_ROOT, 'tools-spec.json')
if (!existsSync(SPEC_SOURCE)) throw new Error('build-dist: 缺少工具清单 ' + SPEC_SOURCE)
writeFileSync(join(DIST_ROOT, 'tools-spec.json'), readFileSync(SPEC_SOURCE, 'utf8'), 'utf8')

// 构建标识落 dist 根：dist 形态下 dist/bin 的上一级就是 dist，--version 从同目录读它。
const info = buildInfo();
writeFileSync(join(DIST_ROOT, 'build-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');

const total = summary.cli.files + summary.src.files;
// 展示用标签：包根内的相对路径（dist/ 或临时 out 的相对形式），包外则给绝对路径
const outLabel = relative(PKG_ROOT, DIST_ROOT);
const DIST_LABEL = outLabel === '' || outLabel.startsWith('..') ? DIST_ROOT : outLabel.replace(/\\/g, '/') + '/';
process.stdout.write(
  'build-dist: ' + DIST_LABEL + ' 就绪 — cli ' + summary.cli.files + ' 个、src ' + summary.src.files + ' 个（共 ' + total + ' 个 .js），bin/apk2hap.mjs 已改写入口后缀，build-info.json 记录 build ' +
    info.gitSha + (info.dirty ? '（工作树有改动）' : '') + '\n',
);
