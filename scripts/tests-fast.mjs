#!/usr/bin/env node
/**
 * tests-fast.mjs —— 按改动作用域选测试：内循环反馈（秒级），不是提交判据。
 *
 * 用法、选择规则与升级触发器的完整口径见 USAGE（node scripts/tests-fast.mjs --help）。
 * 选择逻辑拆成纯函数（parseGitStatus / toPackagePaths / mapChange / selectTests / parseArgs），
 * 单测因此不需要真 git、也不需要真跑测试。零 npm 依赖，只读 git 状态与 tests/ 文件内容。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../src/cli-main.ts';

const SELF = fileURLToPath(import.meta.url);
const PACKAGE_ROOT = resolve(dirname(SELF), '..');
const TESTS_DIR = 'tests';
const TEST_SUFFIX = '.test.ts';

/**
 * 升级触发器：命中即放弃选择，改为全量 node --test tests/。
 * 为什么这几条推不出来：它们不是靠 import 边被引用的，而是被测试按路径字符串 spawn、
 * 按目录扫描、整体复制或逐字节比对；静态 import 图只能推 import，推不出这些间接依赖。
 */
export const TRIGGERS = [
  { label: 'tests/fixtures/', why: '测试夹具被测试现场读取/扫描/比对，静态 import 图推不出来' },
  { label: 'cases/', why: '复现案例被测试按目录扫描并在现场重生成' },
  { label: 'templates/', why: '工程模板被测试整体复制、逐字节比对' },
  { label: 'scripts/', why: '脚本被测试按路径当子进程调用，改脚本即改被测对象' },
  { label: 'bin/', why: '分发器被按路径 spawn，入口契约测试全靠它' },
  { label: 'package.json', why: 'scripts.test / engines / type 等元数据影响跑法与加载' },
];

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqueSorted = (items) => [...new Set(items)].sort(compare);
const toPosix = (p) => p.split(sep).join('/');
const normalizeRel = (p) => toPosix(p).replace(/^\.\//, '');
const basenameOf = (name) => name.slice(name.lastIndexOf('/') + 1);

function canonicalPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

const USAGE = [
  'tests-fast —— 按改动作用域选测试（内循环反馈，秒级；不是提交判据）',
  '',
  '用法：',
  '  node scripts/tests-fast.mjs --run      选测试并执行 node --test，透传退出码',
  '  node scripts/tests-fast.mjs --print    只打印选中的测试文件（每行一个，稳定排序）',
  '  node scripts/tests-fast.mjs --json     机器报告 {changed, escalated, reason, selected, exitCode}',
  '  node scripts/tests-fast.mjs --help     打印本帮助（退出码 0）',
  '  node scripts/tests-fast.mjs --run --allow-doc-only   纯文档改动时放行（开关默认关闭）',
  '',
  '退出码：',
  '  0  测试通过 / 无改动（无改动时不跑测试，也算过）',
  '  1  测试失败（node --test 的退出码原样透传）',
  '  2  用法错误，或无法判定（git 不可用、有改动但选不出任何测试）',
  '',
  '改动集：',
  '  来自 git -C <repo 根> status --porcelain --untracked-files=all -z（含未跟踪文件、含重命名两侧），',
  '  只保留 apk2hap-cli/ 前缀的文件，路径相对包根；包外改动视为无改动。',
  '',
  '覆盖式映射（按文件逐个套用，命中多条取并集；先升级判定，再映射）：',
  '  tests/X.test.ts   → 选中 X 自身（改哪个测试就先跑哪个）',
  '  cli/Y.ts          → 内容出现 cli/Y 的测试；若存在 tests/Y.test.ts 也选中',
  '  src/.../*.ts      → 内容出现该相对路径（如 src/arkts/x.ts）的测试；',
  '                      再加同域命名启发：tests 文件名含 src 下第一级目录名（src/arkts/ → *arkts*）',
  '  scripts/Z.mjs     → 内容出现 scripts/Z 的测试',
  '  （scripts/ 同时是升级触发器，实际会先被升级覆盖；映射保留在纯函数层，供单测与将来调整触发器用）',
  '',
  '升级触发器（命中任一即放弃选择，改为全量 node --test tests/，并写明触发原因）：',
  '  tests/fixtures/   测试夹具被测试现场读取/扫描/比对，静态 import 图推不出来',
  '  cases/            复现案例被测试按目录扫描并在现场重生成',
  '  templates/        工程模板被测试整体复制、逐字节比对',
  '  scripts/          脚本被测试按路径当子进程调用，改脚本即改被测对象',
  '  bin/              分发器被按路径 spawn，入口契约测试全靠它',
  '  package.json      scripts.test / engines / type 等元数据影响跑法与加载',
  '',
  '保底：',
  '  有改动但一条映射都选不出 → 不静默通过：exit 2 并打印改动清单，宁可让人补映射，也不假装验过。',
  '',
  '纯文档豁免（--allow-doc-only，默认关闭；只影响上面这条保底，不影响映射与升级）：',
  '  关闭（默认）：行为与不传该开关完全一致，纯文档改动也 exit 2。',
  '  打开：仅当所有改动文件都落在「纯文档集合」内 → exit 0，并逐个文件打印判定依据；',
  '        只要有任何一个文件不在集合内且未被映射 → 仍 exit 2，并点名该文件。',
  '  纯文档集合（本仓实测无测试读取）：任意层级的 *.md（README*.md、AGENTS.md、docs/** 等）+ 根 LICENSE。',
  '  明确排除（即使扩展名是 .md 也不算文档，仍按未映射处理）：',
  '    bin/ cases/ cli/ scripts/ src/ tests/ templates/ adapters/   代码、夹具与模板树，其中多个已是升级触发器',
  '    skills/    tests/skill-frontmatter.test.ts 断言 SKILL.md frontmatter 与结构',
  '    rules/     assess-conversion / migration-routes / ui-arkui-patterns 直接读 rules/*',
  '    docs/contracts/       tests/migration-routes.test.ts 断言契约版本与 rules/*.json 一致',
  '    docs/migration-routes.md  同上，断言路线总表与 rules/migration-routes.json 一致',
  '  为什么默认关闭：豁免一旦默认生效，「选不出测试」这个 fail-closed 就没了；宁可显式打开。',
  '',
  '为什么不做提交判据：',
  '  覆盖式映射只认测试文件里出现的路径字符串，漏选是可能的；提交判据仍是 node --test tests/。',
];

/** 解析 git 状态：优先按 -z（NUL 分隔，不转义）；无 NUL 时按文本行。 */
export function parseGitStatus(stdout) {
  if (typeof stdout !== 'string' || stdout === '') return [];
  const entries = [];
  if (stdout.includes('\u0000')) {
    const tokens = stdout.split('\u0000');
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.length < 4) continue;
      const status = token.slice(0, 2);
      const path = token.slice(3);
      let origPath = null;
      if (status.startsWith('R') || status.startsWith('C')) {
        const next = tokens[i + 1];
        if (typeof next === 'string' && next !== '') {
          origPath = next;
          i += 1;
        }
      }
      entries.push({ status, path: unquoteGitPath(path), origPath: origPath === null ? null : unquoteGitPath(origPath) });
    }
    return entries;
  }
  for (const line of stdout.split('\n')) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2);
    let rest = line.slice(3);
    let origPath = null;
    const arrow = rest.indexOf(' -> ');
    if (arrow !== -1) {
      origPath = rest.slice(0, arrow);
      rest = rest.slice(arrow + 4);
    }
    entries.push({ status, path: unquoteGitPath(rest), origPath: origPath === null ? null : unquoteGitPath(origPath) });
  }
  return entries;
}

/** git 的 core.quotePath 用 C 风格转义；这里把引号路径还原成字节再按 UTF-8 解码。 */
function unquoteGitPath(raw) {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const body = raw.slice(1, -1);
  let out = '';
  let bytes = [];
  const flush = () => {
    if (bytes.length > 0) {
      out += Buffer.from(bytes).toString('utf8');
      bytes = [];
    }
  };
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\') {
      flush();
      out += ch;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) {
      flush();
      out += '\\';
      break;
    }
    if (next === 't') {
      flush();
      out += '\t';
      i += 1;
      continue;
    }
    if (next === 'n') {
      flush();
      out += '\n';
      i += 1;
      continue;
    }
    if (next === 'r') {
      flush();
      out += '\r';
      i += 1;
      continue;
    }
    if (next === '"' || next === '\\') {
      flush();
      out += next;
      i += 1;
      continue;
    }
    const octal = body.slice(i + 1, i + 4);
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(parseInt(octal, 8));
      i += 3;
      continue;
    }
    flush();
    out += next;
    i += 1;
  }
  flush();
  return out;
}

/** 只留包内改动，路径转成相对包根的 POSIX 形式；重命名两侧都算改动。 */
export function toPackagePaths(entries, prefix) {
  const normalizedPrefix = normalizeRel(prefix || '');
  const within = (p) => {
    if (normalizedPrefix === '') return !p.startsWith('..') && !p.startsWith('/');
    if (p === normalizedPrefix) return false;
    return p.startsWith(normalizedPrefix + '/');
  };
  const out = new Set();
  for (const entry of entries) {
    for (const raw of [entry.path, entry.origPath]) {
      if (!raw) continue;
      const p = normalizeRel(raw);
      if (!within(p)) continue;
      const relPath = normalizedPrefix === '' ? p : p.slice(normalizedPrefix.length + 1);
      if (relPath !== '') out.add(relPath);
    }
  }
  return uniqueSorted([...out]);
}

/** 纯映射层：一个改动文件 → 命中的测试文件名列表（已排序去重）。 */
export function mapChange(file, tests, fileContents = {}) {
  const path = normalizeRel(file);
  const available = new Set(tests);
  const hits = new Set();
  const addIfTest = (name) => {
    if (available.has(name)) hits.add(name);
  };
  const contentMatches = (needle) => {
    for (const name of tests) {
      if (String(fileContents[name] ?? '').includes(needle)) hits.add(name);
    }
  };

  if (path.startsWith(TESTS_DIR + '/') && path.endsWith(TEST_SUFFIX)) {
    addIfTest(path);
    return [...hits].sort(compare);
  }
  if (path.startsWith('cli/')) {
    const stem = path.slice('cli/'.length).replace(/\.ts$/, '');
    contentMatches('cli/' + stem);
    addIfTest(TESTS_DIR + '/' + stem + TEST_SUFFIX);
    return [...hits].sort(compare);
  }
  if (path.startsWith('src/')) {
    contentMatches(path);
    const segments = path.slice('src/'.length).split('/');
    const domain = segments.length > 1 ? segments[0] : '';
    if (domain !== '') {
      for (const name of tests) {
        if (basenameOf(name).includes(domain)) hits.add(name);
      }
    }
    return [...hits].sort(compare);
  }
  if (path.startsWith('scripts/')) {
    const stem = path.slice('scripts/'.length).replace(/\.mjs$/, '').replace(/\.ts$/, '');
    contentMatches('scripts/' + stem);
    return [...hits].sort(compare);
  }
  return [];
}

function findTrigger(changed) {
  for (const trigger of TRIGGERS) {
    const isPrefix = trigger.label.endsWith('/');
    const matched = changed.filter((file) => (isPrefix ? file.startsWith(trigger.label) : file === trigger.label));
    if (matched.length > 0) return { trigger, matched };
  }
  return null;
}

/**
 * 选择层（纯函数）：先升级判定，再逐文件映射取并集。
 * 返回 { escalated, reason, selected, escalatedFiles }；reason 为空串表示正常命中。
 */
export function selectTests({ changed, tests, fileContents = {} }) {
  const changedPaths = uniqueSorted((changed || []).map(normalizeRel));
  const allTests = uniqueSorted(tests || []);
  const trigger = findTrigger(changedPaths);
  if (trigger !== null) {
    return {
      escalated: true,
      reason: '命中升级触发器 ' + trigger.trigger.label + '（' + trigger.trigger.why + '），改动：' + trigger.matched.join(', '),
      selected: allTests,
      escalatedFiles: trigger.matched,
    };
  }
  const selected = new Set();
  for (const file of changedPaths) {
    for (const name of mapChange(file, allTests, fileContents)) selected.add(name);
  }
  const list = uniqueSorted([...selected]);
  let reason = '';
  if (list.length === 0 && changedPaths.length > 0) reason = '有改动但没有命中任何映射：' + changedPaths.join(', ');
  return { escalated: false, reason, selected: list, escalatedFiles: [] };
}

/**
 * 纯文档豁免的判定集合（--allow-doc-only 打开时才用；默认关闭，行为不变）。
 *
 * 允许：任意层级的 *.md + 根 LICENSE —— 本仓实测没有任何测试读取它们。
 * 排除：代码/夹具/模板树，以及「虽是 .md 但被测试断言」的少数文件。排除理由都写在 why 里，
 *       每一条都能在本仓 tests/ 里找到对应断言；不要凭「看起来像文档」往允许侧加。
 */
export const DOC_ONLY_ALLOWED = [
  { label: '*.md 正文', test: (file) => file.endsWith('.md') },
  { label: 'LICENSE 许可证文本', test: (file) => file === 'LICENSE' },
];

export const DOC_ONLY_DENIED = [
  { prefix: 'bin/', why: '分发器，测试按路径 spawn' },
  { prefix: 'cases/', why: '复现案例夹具，测试按目录扫描' },
  { prefix: 'cli/', why: '命令门面，入口契约的直接被测物' },
  { prefix: 'scripts/', why: '脚本被测试按路径调用' },
  { prefix: 'src/', why: '实现本体' },
  { prefix: 'tests/', why: '测试自身' },
  { prefix: 'templates/', why: 'tests/kotlin-adapters.test.ts 与 skill-frontmatter.test.ts 断言模板与 README' },
  { prefix: 'adapters/', why: '适配器契约，被 kotlin-adapters 等测试比对' },
  { prefix: 'skills/', why: 'tests/skill-frontmatter.test.ts 断言 SKILL.md frontmatter 与结构' },
  { prefix: 'rules/', why: 'assess-conversion / migration-routes / ui-arkui-patterns 直接读 rules/*' },
  { prefix: 'docs/contracts/', why: 'tests/migration-routes.test.ts 断言契约版本与 rules/*.json 一致' },
  { path: 'docs/migration-routes.md', why: 'tests/migration-routes.test.ts 断言路线总表与 rules/migration-routes.json 一致' },
];

export const DOC_ALLOW_REASON = '仅文档改动，无被测物，按 --allow-doc-only 放行';

/** 文件落在排除清单里时返回理由，否则 null。 */
export function deniedDocReason(file) {
  for (const rule of DOC_ONLY_DENIED) {
    if (rule.prefix !== undefined ? file.startsWith(rule.prefix) : file === rule.path) return rule.why;
  }
  return null;
}

/** 纯文档判定：返回命中的允许条目说明；null = 不算纯文档（含「是 .md 但被测试断言」）。 */
export function docOnlyRule(file) {
  const normalized = normalizeRel(file);
  if (deniedDocReason(normalized) !== null) return null;
  for (const rule of DOC_ONLY_ALLOWED) {
    if (rule.test(normalized)) return rule.label;
  }
  return null;
}

/** 分类改动集：docOnly 为真仅当每个文件都命中允许条目。 */
export function classifyDocOnly(changed) {
  const files = [];
  const nonDoc = [];
  for (const file of changed || []) {
    const normalized = normalizeRel(file);
    const label = docOnlyRule(normalized);
    if (label === null) nonDoc.push(normalized);
    else files.push({ file: normalized, label });
  }
  return { docOnly: nonDoc.length === 0, files, nonDoc };
}

/** 逐条打印放行依据（人读）；--print 模式下写到 stderr，保持 stdout 只有测试文件名。 */
export function docOnlyLines(docCheck) {
  const lines = ['文档豁免（--allow-doc-only）：'];
  for (const item of docCheck.files) lines.push('  ' + item.file + '  ← ' + item.label);
  lines.push(DOC_ALLOW_REASON);
  return lines;
}

/** 打开开关但仍不可放行时，点名不在纯文档集合内的文件。 */
export function docOnlyRejectLine(docCheck) {
  return '不属于纯文档集合（仍按未映射处理）：' + docCheck.nonDoc.join(', ');
}

/** 参数解析（纯函数）：--run / --print / --json 三选一，--help 优先且单独生效；--allow-doc-only 是独立开关。 */
export function parseArgs(argv) {
  const modes = [];
  let allowDocOnly = false;
  for (const arg of argv || []) {
    if (arg === '--allow-doc-only') {
      allowDocOnly = true;
    } else if (arg === '--run' || arg === '--print' || arg === '--json' || arg === '--help' || arg === '-h') {
      modes.push(arg === '-h' ? '--help' : arg);
    } else {
      return { ok: false, message: '未知参数：' + String(arg) };
    }
  }
  if (modes.includes('--help')) return { ok: true, mode: 'help', allowDocOnly };
  if (modes.length === 0) return { ok: false, message: '缺模式：需要 --run / --print / --json / --help 之一' };
  const unique = [...new Set(modes)];
  if (unique.length > 1) return { ok: false, message: '模式互斥：' + unique.join(' ') };
  return { ok: true, mode: unique[0].replace('--', ''), allowDocOnly };
}

/** 列出 tests/*.test.ts（相对包根，排序稳定）。 */
export function listTestFiles(testsDir) {
  let names = [];
  try {
    names = readdirSync(testsDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(TEST_SUFFIX) && statSync(join(testsDir, name)).isFile())
    .sort(compare)
    .map((name) => TESTS_DIR + '/' + name);
}

function readContents(tests) {
  const contents = {};
  for (const name of tests) {
    try {
      contents[name] = readFileSync(join(PACKAGE_ROOT, name), 'utf8');
    } catch {
      contents[name] = '';
    }
  }
  return contents;
}

/** 读改动集：git status（含未跟踪、含重命名）→ 只留包内路径。 */
function readChanged() {
  const top = spawnSync('git', ['-C', PACKAGE_ROOT, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.error) return { ok: false, error: '执行 git 失败：' + top.error.message };
  const repoRoot = String(top.stdout ?? '').trim();
  if (top.status !== 0 || repoRoot === '') {
    return { ok: false, error: 'git rev-parse --show-toplevel 失败（退出码 ' + String(top.status) + '）：' + String(top.stderr ?? '').trim() };
  }
  const status = spawnSync('git', ['-C', repoRoot, 'status', '--porcelain', '--untracked-files=all', '-z'], { encoding: 'utf8' });
  if (status.error) return { ok: false, error: '执行 git status 失败：' + status.error.message };
  if (status.status !== 0) {
    return { ok: false, error: 'git status 失败（退出码 ' + String(status.status) + '）：' + String(status.stderr ?? '').trim() };
  }
  const prefix = toPosix(relative(canonicalPath(repoRoot), canonicalPath(PACKAGE_ROOT)));
  const entries = parseGitStatus(status.stdout);
  const changed = toPackagePaths(entries, prefix);
  const statuses = new Map();
  for (const entry of entries) {
    for (const raw of [entry.path, entry.origPath]) {
      if (!raw) continue;
      const p = normalizeRel(raw);
      if (prefix !== '' && !p.startsWith(prefix + '/')) continue;
      statuses.set(prefix === '' ? p : p.slice(prefix.length + 1), entry.status);
    }
  }
  return { ok: true, changed, statuses };
}

function writeErr(text) {
  process.stderr.write(String(text).endsWith('\n') ? String(text) : String(text) + '\n');
}

function changedBlock(changed, statuses) {
  return changed.map((file) => '  ' + String(statuses.get(file) ?? '??').trim() + ' ' + file).join('\n');
}

function printHuman(changed, statuses, result) {
  const out = [];
  if (changed.length === 0) {
    out.push('改动（0）：无');
  } else {
    out.push('改动（' + changed.length + '）：');
    out.push(changedBlock(changed, statuses));
  }
  if (result.escalated) {
    out.push('升级原因：' + result.reason);
    out.push('选中（全量 ' + result.selected.length + '）：node --test tests/');
  } else if (result.selected.length > 0) {
    out.push('选中（' + result.selected.length + '）：');
    for (const file of result.selected) out.push('  ' + file);
  } else {
    out.push('选中（0）：无映射命中');
  }
  out.push('');
  process.stdout.write(out.join('\n') + '\n');
}

function runSelected(result, mode) {
  const args = result.escalated ? ['--test', TESTS_DIR + '/'] : ['--test', ...result.selected];
  // 清掉 NODE_TEST_CONTEXT：若本脚本是从某个测试进程里被调用，不清会被 node --test 当成
  // 当前 runner 的子进程而跳过执行（警告 'run() is being called recursively'），退出码会假绿成 0。
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, args, {
    cwd: PACKAGE_ROOT,
    stdio: mode === 'json' ? 'pipe' : 'inherit',
    encoding: 'utf8',
    env: childEnv,
  });
  if (mode === 'json') {
    if (run.stdout) writeErr(run.stdout);
    if (run.stderr) writeErr(run.stderr);
  }
  if (run.error) {
    writeErr('无法执行 node --test：' + run.error.message);
    return 2;
  }
  if (typeof run.status === 'number') return run.status;
  return run.signal ? 1 : 2;
}

function emitJson(report) {
  process.stdout.write(JSON.stringify(report) + '\n');
}

export function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    writeErr(parsed.message);
    writeErr('');
    writeErr(USAGE.join('\n'));
    return 2;
  }
  if (parsed.mode === 'help') {
    process.stdout.write(USAGE.join('\n') + '\n');
    return 0;
  }

  const tests = listTestFiles(join(PACKAGE_ROOT, TESTS_DIR));
  const fileContents = readContents(tests);
  const read = readChanged();
  if (!read.ok) {
    writeErr('无法判定改动集：' + read.error);
    return 2;
  }
  const { changed, statuses } = read;
  const result = selectTests({ changed, tests, fileContents });
  const undecidable = changed.length > 0 && !result.escalated && result.selected.length === 0;
  // 纯文档豁免只在「选不出测试」这条保底上生效；升级与正常映射都不受影响。
  const docCheck = parsed.allowDocOnly ? classifyDocOnly(changed) : null;
  const docOnlyPass = undecidable && docCheck !== null && docCheck.docOnly;

  if (parsed.mode === 'print') {
    if (result.selected.length > 0) process.stdout.write(result.selected.join('\n') + '\n');
    if (undecidable) {
      if (docOnlyPass) {
        for (const line of docOnlyLines(docCheck)) writeErr(line);
        return 0;
      }
      writeErr(changedBlock(changed, statuses));
      writeErr('有改动但选不出测试：exit 2（不静默通过，请补映射或改用全量）');
      if (docCheck !== null) writeErr(docOnlyRejectLine(docCheck));
    }
    return undecidable ? 2 : 0;
  }

  if (parsed.mode !== 'json') printHuman(changed, statuses, result);

  if (changed.length === 0) {
    if (parsed.mode === 'json') {
      emitJson({ changed: [], escalated: false, reason: '', selected: [], exitCode: 0 });
    } else {
      process.stdout.write('无改动：不跑测试。\n');
    }
    return 0;
  }

  if (undecidable) {
    if (docOnlyPass) {
      if (parsed.mode === 'json') {
        emitJson({ changed, escalated: false, reason: DOC_ALLOW_REASON, selected: [], exitCode: 0 });
      } else {
        for (const line of docOnlyLines(docCheck)) process.stdout.write(line + '\n');
      }
      return 0;
    }
    if (parsed.mode === 'json') {
      const suffix = docCheck === null ? '' : '；不属于纯文档集合：' + docCheck.nonDoc.join(', ');
      emitJson({ changed, escalated: false, reason: result.reason + suffix, selected: [], exitCode: 2 });
    } else {
      writeErr('有改动但选不出测试：不静默通过（exit 2），请补映射或改用全量。');
      if (docCheck !== null) writeErr(docOnlyRejectLine(docCheck));
    }
    return 2;
  }

  const exitCode = runSelected(result, parsed.mode);
  if (parsed.mode === 'json') {
    emitJson({ changed, escalated: result.escalated, reason: result.reason, selected: result.selected, exitCode });
  } else if (exitCode !== 0) {
    writeErr('node --test 退出码 ' + String(exitCode));
  }
  return exitCode;
}

const invokedDirectly = isMain(import.meta.url);

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
