#!/usr/bin/env node
/**
 * release-check.mjs —— 版本漂移检查：以 package.json 的 version 为唯一真值，逐处核对同版本的其它声明。
 *
 * 为什么需要它：版本号不是单一来源。除了 package.json，package-lock、两份 README 的示例命令、
 * AGENTS.md §5 的「当前 x.y.z」都各自抄了一份；只改一处就发一个 tag，用户看到的 tarball 名、
 * 文档里的安装命令与 `--version` 输出会互相对不上。这里把这些格子逐个钉到 package.json 上。
 *
 * 扫描范围（只扫这些文件，避免把 fixtures 里的版本号误判为漂移——例如
 * tests/case-digest.test.ts 里沙箱自带的 0.2.0 与本包版本无关）：
 *   package.json        "version"
 *   package-lock.json   根 "version" + packages[""].version（只扫 node_modules 段之前的区域）
 *   README.md           Status 行 / npm pack 的 tgz 名 / npm i -g 的 tgz 名 / --version 示例行
 *   README.zh-CN.md     同上四处
 *   AGENTS.md           §5 表格里的「当前 `x.y.z`」
 *
 * 用法：
 *   node scripts/release-check.mjs                 # 人读：逐处 ok/fail + 文件:行
 *   node scripts/release-check.mjs --json          # 结构化结果
 *   node scripts/release-check.mjs --root <dir>    # 换根（测试与预演用；默认本脚本所在包根）
 *   node scripts/release-check.mjs --help
 *
 * 退出码：0 = 全部对齐；1 = 有漂移；2 = 用法错误或前置缺失（缺文件、package.json 不可解析）
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = resolve(dirname(SELF), '..');

/** 版本片段：兼容 1.2.3 / 1.2.3-rc.1 / 1.2.3+build。 */
const VER = '[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*)?(?:\\+[0-9A-Za-z.]+)?';

/**
 * 每一条都是一组「同一份文件的同一种写法」；expect 是应当命中的处数。
 * before 存在时先把文本截到该标记之前再扫（锁文件里 node_modules 段有大量 version，与本包无关）。
 */
const CHECKS = [
  { id: 'package-json-version', file: 'package.json', label: 'package.json 的 version', expect: 1,
    regex: new RegExp('^  "version": "(' + VER + ')",$', 'gm') },
  { id: 'lockfile-root-version', file: 'package-lock.json', label: 'package-lock 根 version', expect: 1,
    before: '"node_modules/', regex: new RegExp('^  "version": "(' + VER + ')",$', 'gm') },
  { id: 'lockfile-package-version', file: 'package-lock.json', label: 'package-lock packages[""].version', expect: 1,
    before: '"node_modules/', regex: new RegExp('^      "version": "(' + VER + ')",$', 'gm') },
  { id: 'readme-status', file: 'README.md', label: 'README 的 Status 行', expect: 1,
    regex: new RegExp('^\\*\\*Status: v(' + VER + ') ·', 'gm') },
  { id: 'readme-tarball', file: 'README.md', label: 'README 里的 tgz 名', expect: 2,
    regex: new RegExp('apk2hap-cli-(' + VER + ')\\.tgz', 'g') },
  { id: 'readme-version-output', file: 'README.md', label: 'README 的 --version 示例行', expect: 1,
    regex: new RegExp('apk2hap-cli (' + VER + ') \\(', 'g') },
  { id: 'readme-zh-status', file: 'README.zh-CN.md', label: '中文 README 的 Status 行', expect: 1,
    regex: new RegExp('^\\*\\*Status: v(' + VER + ') ·', 'gm') },
  { id: 'readme-zh-tarball', file: 'README.zh-CN.md', label: '中文 README 里的 tgz 名', expect: 2,
    regex: new RegExp('apk2hap-cli-(' + VER + ')\\.tgz', 'g') },
  { id: 'readme-zh-version-output', file: 'README.zh-CN.md', label: '中文 README 的 --version 示例行', expect: 1,
    regex: new RegExp('apk2hap-cli (' + VER + ') \\(', 'g') },
  { id: 'agents-current-version', file: 'AGENTS.md', label: 'AGENTS §5 的「当前 x.y.z」', expect: 1,
    regex: new RegExp('（当前 `(' + VER + ')`）', 'g') },
];

const USAGE = [
  '用法：node scripts/release-check.mjs [--json] [--root <dir>] [--help]',
  '',
  '做什么：以 package.json 的 version 为真值，核对 package-lock.json（2 处）、README.md（4 处）、',
  '        README.zh-CN.md（4 处）、AGENTS.md §5（1 处）共 12 处声明是否同步。',
  '        只扫上面列出的文件；fixtures 里的版本号（如 tests/case-digest.test.ts 的沙箱）不参与判定。',
  '退出码：0 全部对齐 / 1 有漂移 / 2 用法错误或前置缺失（缺文件、package.json 不可解析）',
].join('\n');

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); process.exit(0); }

const jsonFlag = argv.includes('--json');
let rootArg = null;
const unknown = [];
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--json') continue;
  if (a === '--root') {
    // --root 后面必须紧跟目录：缺值（末尾或紧跟另一个 flag）直接 exit 2。
    // 这里绝不能"回落到默认根"——CI 里少传一个变量就会变成对着仓库根给出假绿。
    const value = argv[i + 1];
    if (value === undefined || value === '' || value.startsWith('-')) {
      console.error('--root 需要一个目录参数（当前：' + (value === undefined ? '缺失' : JSON.stringify(value)) + '）');
      console.error(USAGE);
      process.exit(2);
    }
    rootArg = value;
    i += 1;
    continue;
  }
  unknown.push(a);
}
if (unknown.length > 0) { console.error('未知参数：' + unknown.join(' ')); console.error(USAGE); process.exit(2); }

const ROOT = rootArg === null ? DEFAULT_ROOT : resolve(process.cwd(), rootArg);

function fail(message) {
  if (jsonFlag) {
    console.log(JSON.stringify({ ok: false, error: message, root: ROOT }, null, 2));
    process.exit(2);
  }
  console.error('release-check: ' + message);
  console.error(USAGE);
  process.exit(2);
}

/** 读 package.json 取真值；缺失或坏 JSON 都算前置缺失。 */
const packagePath = join(ROOT, 'package.json');
if (!existsSync(packagePath)) fail('找不到 ' + packagePath);
let manifest;
try {
  manifest = JSON.parse(readFileSync(packagePath, 'utf8'));
} catch (error) {
  fail('package.json 不是合法 JSON：' + (error instanceof Error ? error.message : String(error)));
}
const VERSION = manifest.version;
if (typeof VERSION !== 'string' || !new RegExp('^' + VER + '$').test(VERSION)) {
  fail('package.json 的 version 不是合法版本号：' + JSON.stringify(VERSION));
}

/** 逐行定位：命中位置按「行号 + 捕获组」记录，便于直接指名 file:line。 */
function scan(text) {
  const hits = [];
  const pattern = new RegExp(text.regex.source, text.regex.flags.includes('m') ? text.regex.flags : text.regex.flags + 'm');
  for (const match of text.content.matchAll(pattern)) {
    const index = match.index ?? 0;
    const line = text.content.slice(0, index).split('\n').length;
    // 版本可能在捕获组 1；取最后一个捕获组更稳（每个 pattern 都只有一个捕获组）
    const found = match[match.length - 1];
    hits.push({ line, found });
  }
  return hits;
}

const fileCache = new Map();
function readText(file) {
  if (fileCache.has(file)) return fileCache.get(file);
  const path = join(ROOT, file);
  if (!existsSync(path)) fail('缺文件：' + file);
  const content = readFileSync(path, 'utf8');
  const value = { content };
  fileCache.set(file, value);
  return value;
}

const results = [];
const problems = [];

for (const check of CHECKS) {
  const file = readText(check.file);
  let content = file.content;
  if (check.before !== undefined) {
    const cut = content.indexOf(check.before);
    if (cut >= 0) content = content.slice(0, cut);
  }
  const hits = scan({ content, regex: check.regex });

  if (hits.length !== check.expect) {
    problems.push({
      id: check.id, file: check.file, line: 0, expected: VERSION, found: null,
      message: '期望 ' + String(check.expect) + ' 处，实际 ' + String(hits.length) + ' 处（' + check.label + '）',
    });
    continue;
  }
  for (const hit of hits) {
    results.push({
      id: check.id, file: check.file, line: hit.line, expected: VERSION, found: hit.found,
      ok: hit.found === VERSION, label: check.label,
    });
  }
}

const failures = results.filter((row) => !row.ok);
const sites = results.length;
const bad = failures.length + problems.length;
const ok = bad === 0;

if (jsonFlag) {
  console.log(JSON.stringify({
    ok, version: VERSION, root: ROOT,
    checks: CHECKS.length, sites, failed: failures.length, problems,
    results, failures,
  }, null, 2));
} else {
  console.log('release-check: 真值 package.json version = ' + VERSION + '（root=' + ROOT + '）');
  for (const row of results) {
    const where = row.file + ':' + String(row.line);
    if (row.ok) {
      console.log('ok   ' + pad(where, 24) + row.label + ' = ' + row.found);
    } else {
      console.log('fail ' + pad(where, 24) + row.label + '：期望 ' + VERSION + '，发现 ' + row.found);
    }
  }
  for (const problem of problems) {
    console.log('fail ' + pad(problem.file, 24) + problem.message);
  }
  console.log(ok
    ? '结果: ' + String(sites) + '/' + String(sites) + ' 处对齐（0 处漂移）'
    : '结果: ' + String(sites - failures.length) + '/' + String(sites) + ' 处对齐，' + String(bad) + ' 处需要同步');
}

function pad(text, width) { return text.length >= width ? text + ' ' : text + ' '.repeat(width - text.length); }

process.exit(ok ? 0 : 1);
