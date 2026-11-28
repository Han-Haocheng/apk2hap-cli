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
 *   5. 最后写 dist/build-info.json = { name, version, gitSha, dirty }（不含时间戳/随机值），
 *      让 npm 装出来的包能自报「哪一次构建」，`apk2hap --version` 第二行直接显示。
 *
 * 用法：node scripts/build-dist.mjs（npm pack / npm publish 前由 prepack 自动调用）
 */
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const DIST_ROOT = join(PKG_ROOT, 'dist');
const BIN_SOURCE = join(PKG_ROOT, 'bin', 'apk2hap.mjs');
const BIN_TARGET = join(DIST_ROOT, 'bin', 'apk2hap.mjs');
const TREES = ['cli', 'src'];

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
 * 构建标识 { name, version, gitSha, dirty }：
 *   gitSha = git rev-parse --short=12 HEAD（读不到写 'unknown'）；
 *   dirty  = 包根是否有未提交改动（git status --porcelain 有输出即 true）。
 * 刻意不写时间戳/随机值：tests/dist-build.test.ts 钉死「同输入两次构建逐字节一致」，
 * 树状态不变时本文件也必须字节不变（若要时间，只能走 SOURCE_DATE_EPOCH 且默认不写）。
 */
function buildInfo() {
  const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  const sha = (git(['rev-parse', '--short=12', 'HEAD']) ?? '').trim();
  const status = git(['status', '--porcelain', '--', PKG_ROOT]);
  return {
    name: typeof pkg.name === 'string' ? pkg.name : '',
    version: typeof pkg.version === 'string' ? pkg.version : '',
    gitSha: /^[0-9a-f]{12,40}$/.test(sha) ? sha : 'unknown',
    dirty: status === null ? false : status.trim() !== '',
  };
}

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

// 构建标识落 dist 根：dist 形态下 dist/bin 的上一级就是 dist，--version 从同目录读它。
const info = buildInfo();
writeFileSync(join(DIST_ROOT, 'build-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');

const total = summary.cli.files + summary.src.files;
process.stdout.write(
  'build-dist: dist/ 就绪 — cli ' + summary.cli.files + ' 个、src ' + summary.src.files + ' 个（共 ' + total + ' 个 .js），bin/apk2hap.mjs 已改写入口后缀，build-info.json 记录 build ' +
    info.gitSha + (info.dirty ? '（工作树有改动）' : '') + '\n',
);
