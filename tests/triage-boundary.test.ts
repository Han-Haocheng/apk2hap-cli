import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { ensureGitignoreFixtures } from './support/gitignore-fixtures.mjs';

/** 直接测仓库里的 cli/triage-boundary.ts（读真实的 adapters/languages.json 口径）。 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(repoRoot, 'cli', 'triage-boundary.ts');

// .gitignore 夹具的样本按设计进不了 git 历史（拆仓/克隆后必缺）：运行时就地补齐
ensureGitignoreFixtures();
const LEGADO_SRC = '/mnt/d/Project/legado-with-MD3/app/src/main/java';

interface TestHooks {
  after(fn: () => void): void;
}

function makeTmp(t: TestHooks, prefix = 'arkts-triage-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(root: string, rel: string, content: string): void {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function runTriage(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function triageJson(root: string, extra: string[] = [], cwd = root) {
  const result = runTriage(['--root', root, '--json', ...extra], cwd);
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout) as TriageReport;
}

/** issue #8 回归：产物内嵌命令必须是发布态 `apk2hap <cmd>`；源码树写法只允许 1 行且措辞固定。 */
const LISTED_COMMANDS = new Set<string>(
  (JSON.parse(spawnSync(process.execPath, [join(repoRoot, 'bin', 'apk2hap.mjs'), '--list'], { encoding: 'utf8' }).stdout) as { name: string }[])
    .map((command) => command.name),
);
const SOURCE_TREE_LINE = /^源码树：node cli\/(?:<cmd>|[a-z0-9-]+)\.ts …（参数同上）$/;

function assertEmbeddedCommands(text: string, label: string, requireCommands = false): void {
  const sourceLines = text.split('\n').filter((row) => row.includes('node cli/'));
  assert.ok(sourceLines.length <= 1, label + ' 的源码树写法应 ≤1 行，实际 ' + sourceLines.length + ' 行：\n' + sourceLines.join('\n'));
  for (const row of sourceLines) assert.match(row, SOURCE_TREE_LINE, label + ' 的源码树行措辞不合规：' + row);
  const commands = [...text.matchAll(/(?:^|[\s"'])apk2hap ([a-z0-9][a-z0-9-]*)/g)].map((match) => match[1]);
  if (requireCommands) assert.ok(commands.length > 0, label + ' 未出现任何发布态 apk2hap <cmd> 命令');
  for (const command of commands) {
    assert.ok(LISTED_COMMANDS.has(command), label + ' 内嵌命令不在 --list 名单内：apk2hap ' + command);
  }
}

interface TriageFile {
  file: string;
  loc: number;
  imports: { android: number; androidx: number; compose: number; google: number; dagger: number; coroutines: number; internal: number; otherExternal: number };
  platformImports: number;
  ui: { value: boolean; reasons: string[]; uiPath: boolean };
  async: { suspendCount: number; flowCount: number; per100Loc: number };
  classification: string;
  reason: string;
}

interface TriageReport {
  tool: string;
  version: number;
  root: string;
  minLines: number;
  top: number;
  sort: string[];
  funnel: {
    scannedKotlinFiles: number;
    skippedTestSources: number;
    coupledFiles: number;
    coupledAtLeastMinLines: number;
    zeroPlatformImports: number;
    narrowDepsNonUi: number;
    zeroInternalImports: number;
    legacyPathUi: { narrowDepsNonUi: number; excludedOnlyByPath: number };
  };
  counts: { coupledAtLeastMinLines: number; splittableCandidates: number; byClass: Record<string, number> };
  top: TriageFile[];
  candidates: TriageFile[];
  excludedShort: Array<{ file: string; loc: number; reason: string }>;
  notes: string[];
  closure: { enabled: boolean; mode?: string; elapsedMs?: number; failures: Array<{ file: string; error: string }> };
  blockedFilter: { applied: boolean; verdict: string; blocks: Array<{ module: string; route: string; reason: string }>; skipped: unknown[]; reason?: string };
  blockedSkipped: Array<{ file: string; loc: number; module: string; route: string; reason: string }>;
  counts: { coupledAtLeastMinLines: number; splittableCandidates: number; blockedSkipped: number; byClass: Record<string, number> };
}

/** 生成一个物理行数确定的 Kotlin 文件（末尾换行，所以 loc = lines.length）。 */
function ktFile(packageName: string, imports: string[], body: string[], totalLines: number): string {
  const lines = ['package ' + packageName, '', ...imports.map((name) => 'import ' + name), ''];
  lines.push(...body);
  while (lines.length < totalLines) lines.push('// padding');
  if (lines.length !== totalLines) throw new Error('fixture 行数不对：' + lines.length + ' != ' + totalLines);
  return lines.join('\n') + '\n';
}

/**
 * fixture 结构（loc 固定，换算见断言）：
 *   src/clean.kt            120  无平台 import（不 coupled）
 *   src/androidy.kt         120  android.app.Activity → boundary-only
 *   src/ui_compose.kt       120  androidx.compose + @Composable → ui
 *   src/ui_viewmodel.kt     125  androidx.lifecycle.ViewModel → ui
 *   src/candidate.kt        120  coroutines + 2 internal → candidate
 *   src/heavy.kt            120  coroutines + 9 internal → not-worth
 *   src/short.kt             20  coroutines（< min-lines）→ 被排除
 *   src/commenty.kt         140  coroutines + 注释里出现 "ViewModel " → candidate（子串不误判）
 *   src/ui/ui_path.kt       130  coroutines，路径在 ui/ → candidate（路径不误判）
 *   src/gson_candidate.kt   125  coroutines + com.google.gson → candidate（google 不算平台）
 *   src/dagger_only.kt      110  dagger.Module → boundary-only
 *   out/ignored.kt          120  coroutines（out/ 目录应被跳过）
 */
function setupFixture(root: string): void {
  put(root, 'src/clean.kt', ktFile('com.example.app.clean', [], ['class Clean'], 120));
  put(root, 'src/androidy.kt', ktFile('com.example.app.android', ['android.app.Activity'], ['class AndroidThing'], 120));
  put(root, 'src/ui_compose.kt', ktFile('com.example.app.screen', ['androidx.compose.runtime.Composable'], ['@Composable', 'fun Screen() {}'], 120));
  put(root, 'src/ui_viewmodel.kt', ktFile('com.example.app.screen', ['androidx.lifecycle.ViewModel'], ['class MyViewModel : ViewModel() {'], 125));
  put(root, 'src/candidate.kt', ktFile('com.example.app.feature', ['kotlinx.coroutines.launch', 'com.example.app.data.Helper', 'com.example.app.util.Util'], ['class Feature'], 120));
  const heavyImports = ['kotlinx.coroutines.delay'];
  for (let index = 0; index < 9; index++) heavyImports.push('com.example.app.data.A' + index);
  put(root, 'src/heavy.kt', ktFile('com.example.app.heavy', heavyImports, ['class Heavy'], 120));
  put(root, 'src/short.kt', ktFile('com.example.app.short', ['kotlinx.coroutines.delay'], ['class Short'], 20));
  put(root, 'src/commenty.kt', ktFile('com.example.app.comment', ['kotlinx.coroutines.launch'], ['// 上次 ViewModel 的进度问题：不要按 ViewModel 生命周期清理', 'class Commenty'], 140));
  put(root, 'src/ui/ui_path.kt', ktFile('com.example.app.ui', ['kotlinx.coroutines.flow.Flow'], ['class UiPathLogic'], 130));
  put(root, 'src/gson_candidate.kt', ktFile('com.example.app.gson', ['kotlinx.coroutines.launch', 'com.google.gson.JsonObject'], ['class GsonThing'], 125));
  put(root, 'src/dagger_only.kt', ktFile('com.example.app.di', ['dagger.Module'], ['class DiThing'], 110));
  put(root, 'out/ignored.kt', ktFile('com.example.app.out', ['kotlinx.coroutines.launch'], ['class Ignored'], 120));
}

// ---------------------------------------------------------------------------
// 漏斗与分类
// ---------------------------------------------------------------------------

test('triage-boundary：fixture 漏斗与分类计数', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const json = triageJson(dir);
  assert.equal(json.tool, 'triage-boundary');
  assert.equal(json.version, 2);
  assert.deepEqual(json.funnel, {
    scannedKotlinFiles: 11,
    skippedTestSources: 0,
    coupledFiles: 10,
    coupledAtLeastMinLines: 9,
    zeroPlatformImports: 5,
    narrowDepsNonUi: 4,
    zeroInternalImports: 3,
    legacyPathUi: { narrowDepsNonUi: 3, excludedOnlyByPath: 1 },
    legacyScanUi: { zeroPlatformImports: 4, falsePositiveFiles: 1 },
  });
  assert.equal(json.funnel.legacyScanUi.falsePositiveFiles, 1, 'commenty.kt 的 ViewModel 注释应被旧启发式误判');
  assert.deepEqual(json.counts, {
    coupledAtLeastMinLines: 9,
    splittableCandidates: 4,
    blockedSkipped: 0,
    byClass: { 'splittable-candidate': 4, 'boundary-only': 2, ui: 2, 'not-worth': 1 },
  });
  assert.deepEqual(json.excludedShort, [{ file: 'src/short.kt', loc: 20, reason: '短于 --min-lines（20 < 100）' }]);
  assert.deepEqual(json.notes.length > 0, true);
  assert.equal(json.root, '.');
});

test('triage-boundary：候选排序与指标（A/B 类文件进 candidate）', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const json = triageJson(dir);
  assert.deepEqual(json.candidates.map((row) => row.file), [
    'src/commenty.kt',
    'src/ui/ui_path.kt',
    'src/gson_candidate.kt',
    'src/candidate.kt',
  ]);
  const candidate = json.candidates.find((row) => row.file === 'src/candidate.kt') as TriageFile;
  assert.deepEqual(candidate.imports, { android: 0, androidx: 0, compose: 0, google: 0, dagger: 0, coroutines: 1, internal: 2, otherExternal: 0 });
  assert.equal(candidate.platformImports, 0);
  assert.equal(candidate.ui.value, false);
  const gsonRow = json.candidates.find((row) => row.file === 'src/gson_candidate.kt') as TriageFile;
  assert.equal(gsonRow.imports.google, 0, 'com.google.gson 不是 com.google.android 平台库');
  assert.equal(gsonRow.imports.otherExternal, 1);
  const composeRow = json.candidates.find((row) => row.file === 'src/ui/ui_path.kt') as TriageFile;
  assert.equal(composeRow.ui.uiPath, true, 'ui/ 路径只做标注，不参与分类');
  // UI / 平台文件不能进候选
  const names = json.candidates.map((row) => row.file);
  assert.equal(names.includes('src/ui_compose.kt'), false);
  assert.equal(names.includes('src/androidy.kt'), false);
  assert.equal(names.includes('src/heavy.kt'), false);
});

test('triage-boundary：UI 与平台分类（import/声明级，不看注释子串）', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const json = triageJson(dir);
  // ui_compose 的 import 同时计入 androidx 与 compose；platformImports 只算一次
  const compose = json.candidates.length > 0;
  assert.equal(compose, true);
  // 用 --top 100 把 top 列表当全量看：ui/boundary 不出现
  const full = triageJson(dir, ['--top', '100']);
  assert.equal(full.top.length, 4);
  // commenty 的注释里出现 ViewModel 但不误判
  assert.ok(full.candidates.some((row) => row.file === 'src/commenty.kt'));
});

test('triage-boundary：--min-lines 10 把短文件纳入候选', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const json = triageJson(dir, ['--min-lines', '10']);
  assert.deepEqual(json.funnel, {
    scannedKotlinFiles: 11,
    skippedTestSources: 0,
    coupledFiles: 10,
    coupledAtLeastMinLines: 10,
    zeroPlatformImports: 6,
    narrowDepsNonUi: 5,
    zeroInternalImports: 4,
    legacyPathUi: { narrowDepsNonUi: 4, excludedOnlyByPath: 1 },
    legacyScanUi: { zeroPlatformImports: 5, falsePositiveFiles: 1 },
  });
  assert.deepEqual(json.excludedShort, []);
  assert.equal(json.counts.splittableCandidates, 5);
  assert.equal(json.candidates[json.candidates.length - 1].file, 'src/short.kt');
});

test('triage-boundary：--top 只截 top，candidates 仍是全量', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const json = triageJson(dir, ['--top', '2']);
  assert.equal(json.top.length, 2);
  assert.equal(json.candidates.length, 4);
  assert.deepEqual(json.top.map((row) => row.file), ['src/commenty.kt', 'src/ui/ui_path.kt']);
});

// ---------------------------------------------------------------------------
// 输出格式 / 确定性 / 参数
// ---------------------------------------------------------------------------

test('triage-boundary：--md 输出漏斗与候选表', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const result = runTriage(['--root', dir, '--md'], dir);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes('# 低 API 文件边界拆分分诊'));
  assert.ok(result.stdout.includes('## 漏斗'));
  assert.ok(result.stdout.includes('| splittable-candidate | 4 |'));
  assert.ok(result.stdout.includes('src/commenty.kt'));
  assert.ok(result.stdout.includes('旧口径对照'));
  assertEmbeddedCommands(result.stdout, 'triage.md', true);
});

test('triage-boundary：--out 写文件、stdout 为空、内容与 stdout 一致', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const viaStdout = runTriage(['--root', dir, '--json'], dir);
  const viaFile = runTriage(['--root', dir, '--json', '--out', 'triage.json'], dir);
  assert.equal(viaFile.code, 0, viaFile.stderr);
  assert.equal(viaFile.stdout, '');
  assert.equal(readFileSync(join(dir, 'triage.json'), 'utf8'), viaStdout.stdout);
  assertEmbeddedCommands(viaStdout.stdout, 'triage.json');
  const nested = runTriage(['--root', dir, '--md', '--out', join('reports', 'triage.md')], dir);
  assert.equal(nested.code, 0, nested.stderr);
  assert.ok(readFileSync(join(dir, 'reports', 'triage.md'), 'utf8').includes('## 漏斗'));
});

test('triage-boundary：确定性（两次输出逐字节相同、不含绝对路径）', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const first = runTriage(['--root', dir, '--json'], dir);
  const second = runTriage(['--root', dir, '--json'], dir);
  assert.equal(first.stdout, second.stdout);
  assert.equal(first.stdout.includes(dir), false, 'JSON 不应包含绝对路径');
  // cwd 不同、root 用绝对路径 → 输出仍相同
  const fromParent = runTriage(['--root', dir, '--json'], join(dir, '..'));
  assert.equal(fromParent.stdout, first.stdout);
});

test('triage-boundary：--help 打印用法并退出 0', () => {
  const result = runTriage(['--help'], repoRoot);
  assert.equal(result.code, 0);
  assert.ok(result.stdout.includes('triage-boundary'));
  assert.ok(result.stdout.includes('--min-lines'));
});

test('triage-boundary：非法参数 exit 2', (t) => {
  const dir = makeTmp(t);
  setupFixture(dir);
  const cases: string[][] = [
    [],
    ['--root'],
    ['--root', dir, '--json', '--md'],
    ['--root', dir, '--min-lines', '0'],
    ['--root', dir, '--min-lines', 'abc'],
    ['--root', dir, '--top', '0'],
    ['--root', dir, '--top', '1.5'],
    ['--root', dir, '--bogus'],
    ['--root', join(dir, 'missing')],
    ['--root', dir, '--out'],
    ['--root', dir, '--root', dir],
  ];
  for (const args of cases) {
    const result = runTriage(args, dir);
    assert.equal(result.code, 2, '应 exit 2：' + args.join(' ') + '\n' + result.stderr);
    assert.ok(result.stderr.includes('错误'), '应有错误信息：' + args.join(' '));
  }
});

// ---------------------------------------------------------------------------
// legado 真值（若本机存在该仓库）
// ---------------------------------------------------------------------------

test('triage-boundary：legado 复现 834→71→35（旧口径 32）→5 漏斗，A/B 都是候选', { skip: !existsSync(LEGADO_SRC) }, () => {
  const result = runTriage(['--root', LEGADO_SRC, '--json'], repoRoot);
  assert.equal(result.code, 0, result.stderr);
  const json = JSON.parse(result.stdout) as TriageReport;
  assert.deepEqual(json.funnel, {
    scannedKotlinFiles: 1957,
    skippedTestSources: 0,
    coupledFiles: 1469,
    coupledAtLeastMinLines: 834,
    zeroPlatformImports: 71,
    narrowDepsNonUi: 35,
    zeroInternalImports: 5,
    legacyPathUi: { narrowDepsNonUi: 32, excludedOnlyByPath: 3 },
    legacyScanUi: { zeroPlatformImports: 67, falsePositiveFiles: 4 },
  });
  assert.equal(json.counts.splittableCandidates, 35);
  const candidateNames = json.candidates.map((row) => row.file);
  assert.ok(candidateNames.some((name) => name.endsWith('/WholeBookPageCoordinator.kt')), '试点 A 应识别为候选');
  assert.ok(candidateNames.some((name) => name.endsWith('/DefaultMangaReaderSession.kt')), '试点 B 应识别为候选');
  const topNames = json.top.map((row) => row.file);
  assert.ok(topNames.some((name) => name.endsWith('/WholeBookPageCoordinator.kt')));
  assert.ok(topNames.some((name) => name.endsWith('/DefaultMangaReaderSession.kt')));
});

// ---------------------------------------------------------------------------
// 共享扫描策略（.worktrees/out/.hidden/generated）与 skippedByPolicy
// ---------------------------------------------------------------------------
test('triage-boundary: 共享策略跳过 .worktrees/out/.hidden/generated 并输出 skippedByPolicy', (t) => {
  const cwd = makeTmp(t, 'arkts-triage-policy-');
  const root = join(repoRoot, 'tests', 'fixtures', 'detect-stack', 'policy-skip');
  const res = runTriage(['--root', root, '--json'], cwd);
  assert.equal(res.code, 0, res.stderr);
  const json = JSON.parse(res.stdout) as {
    funnel: { scannedKotlinFiles: number };
    skippedByPolicy: { hidden: number; deny: number; gitignore: number; total: number };
  };
  assert.equal(json.funnel.scannedKotlinFiles, 1, '只有 app/Foo.kt 计入');
  assert.ok(json.skippedByPolicy.hidden >= 1, '隐藏目录计数');
  assert.ok(json.skippedByPolicy.deny >= 1, 'deny 段计数（out）');
  assert.ok(json.skippedByPolicy.gitignore >= 1, 'gitignore 计数（generated/）');

  const off = runTriage(['--root', root, '--json', '--ignore-gitignore'], cwd);
  assert.equal(off.code, 0, off.stderr);
  const offJson = JSON.parse(off.stdout) as { funnel: { scannedKotlinFiles: number }; skippedByPolicy: { gitignore: number } };
  assert.equal(offJson.funnel.scannedKotlinFiles, 2, '关闭 gitignore 后 generated/w.kt 计入');
  assert.equal(offJson.skippedByPolicy.gitignore, 0, '关闭后无 gitignore 跳过');
});

// ---------------------------------------------------------------------------
// #7 成本排序：--closure-size 抽最小闭包，按 closureLoc 升序
// ---------------------------------------------------------------------------
/** 造一个“贵但短、便宜却长”的工程：Cheap 无内部依赖（闭包 1 文件），Expensive 拖 6 个文件。 */
function closureFixture(root: string): void {
  const helpers: string[] = [];
  for (let index = 1; index <= 5; index += 1) {
    put(root, 'src/Com' + index + '.kt', ktFile('com.legado.app.helper', [], ['class Com' + index + ' { fun v() = ' + index + ' }'], 30));
    helpers.push('com.legado.app.helper.Com' + index);
  }
  put(root, 'src/Cheap.kt', ktFile('com.legado.app.cheap', ['kotlinx.coroutines.Dispatchers'], ['object Cheap { val d = Dispatchers.Default }'], 120));
  put(root, 'src/Expensive.kt', ktFile('com.legado.app.exp', ['kotlinx.coroutines.flow.Flow', ...helpers],
    ['class Expensive { fun all() = listOf(Com1(), Com2(), Com3(), Com4(), Com5()) }'], 300));
}

test('triage-boundary #7: --closure-size 按 closureLoc 升序并给 closureFiles/closureLoc', (t) => {
  const root = makeTmp(t, 'arkts-triage-cost-');
  closureFixture(root);
  const dflt = triageJson(root);
  assert.deepEqual(dflt.sort, ['loc:desc', 'internal-imports:asc', 'suspend+flow:asc', 'path:asc']);
  assert.equal(dflt.candidates[0].file, 'src/Expensive.kt', '默认按 loc：300 行在前');
  assert.ok(dflt.notes.some((note) => note.includes('非成本顺序')), '摘要/notes 必须说明按 loc 排序非成本');

  const costly = triageJson(root, ['--closure-size', '--top', '5']);
  assert.deepEqual(costly.sort, ['closureLoc:asc', 'closureFiles:asc', 'loc:desc', 'path:asc']);
  assert.equal(costly.closure.enabled, true);
  assert.equal(costly.closure.mode, 'minimal');
  assert.equal(costly.closure.failures.length, 0, '夹具闭包必须可抽');
  assert.equal(costly.candidates[0].file, 'src/Cheap.kt', '闭包 1 文件/120 行的 Cheap 必须排最前');
  assert.equal(costly.candidates[0].closureFiles, 1);
  assert.equal(costly.candidates[0].closureLoc, 120);
  assert.equal(costly.candidates[1].file, 'src/Expensive.kt');
  assert.equal(costly.candidates[1].closureFiles, 6, 'Expensive 自身 + 5 个 helper');
  assert.ok((costly.candidates[1].closureLoc ?? 0) > 400);
  assert.ok(costly.closure.elapsedMs >= 0);

  const md = runTriage(['--root', root, '--md', '--closure-size'], root);
  assert.equal(md.code, 0, md.stderr);
  assert.match(md.stdout, /closureFiles/);
  assert.match(md.stdout, /closureLoc/);
  assert.match(md.stdout, /\| 1 \| src\/Cheap\.kt \| 120 \| 1 \| 120 \|/);
});

// ---------------------------------------------------------------------------
// #8 blocked 过滤：verdict.blockers 模块的候选进 blockedSkipped，不静默丢弃
// ---------------------------------------------------------------------------
function blockedFixture(root: string, verdictPath: string): void {
  put(root, 'mod-a/Big.kt', ktFile('com.legado.app.a', ['kotlinx.coroutines.Dispatchers'], ['object Big { val d = Dispatchers.Default }'], 200));
  put(root, 'mod-b/Bar.kt', ktFile('com.legado.app.b', ['kotlinx.coroutines.Dispatchers'], ['object Bar { val d = Dispatchers.Default }'], 200));
  put(root, 'verdict.json', JSON.stringify({
    projectRoute: { route: null, confidence: 'low' },
    blockers: [{ module: 'mod-a', route: 'cannot-recover', reason: 'Rhino/JVM-only，不可转写' }],
    scope: { modules: [{ name: 'mod-a', path: 'mod-a', exists: true }, { name: 'mod-b', path: 'mod-b', exists: true }] },
  }, null, 2) + '\n');
  assert.ok(existsSync(verdictPath));
}

test('triage-boundary #8: --verdict blockers 模块的候选进 blockedSkipped 且不参与排序', (t) => {
  const root = makeTmp(t, 'arkts-triage-blocked-');
  blockedFixture(root, join(root, 'verdict.json'));
  const json = triageJson(root, ['--verdict', join(root, 'verdict.json')]);
  assert.equal(json.blockedFilter.applied, true);
  assert.deepEqual(json.blockedFilter.blocks.map((block) => block.module + '=' + block.route), ['mod-a=cannot-recover']);
  assert.equal(json.blockedSkipped.length, 1);
  assert.equal(json.blockedSkipped[0].file, 'mod-a/Big.kt');
  assert.equal(json.blockedSkipped[0].module, 'mod-a');
  assert.equal(json.blockedSkipped[0].route, 'cannot-recover');
  assert.match(json.blockedSkipped[0].reason, /不可转写/);
  assert.deepEqual(json.candidates.map((row) => row.file), ['mod-b/Bar.kt'], 'blocked 模块的候选必须被移出候选表');
  assert.equal(json.counts.blockedSkipped, 1);

  const human = runTriage(['--root', root, '--verdict', join(root, 'verdict.json')], root);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /blocked：verdict 命中 1 个 blocker 模块/);
  assert.match(human.stdout, /mod-a\/Big\.kt ← mod-a=cannot-recover/);
});

test('triage-boundary #8: verdict 缺失时跳过过滤并打印一行提示', (t) => {
  const root = makeTmp(t, 'arkts-triage-noverdict-');
  blockedFixture(root, join(root, 'verdict.json'));
  const missing = join(root, 'no-such-verdict.json');
  const json = triageJson(root, ['--verdict', missing]);
  assert.equal(json.blockedFilter.applied, false);
  assert.ok((json.blockedFilter.reason ?? '').includes('verdict 不存在'));
  assert.equal(json.blockedSkipped.length, 0);
  assert.deepEqual(json.candidates.map((row) => row.file).sort(), ['mod-a/Big.kt', 'mod-b/Bar.kt'], '缺失 verdict 时不得过滤任何候选');
  const res = runTriage(['--root', root, '--verdict', missing, '--json'], root);
  assert.match(res.stderr, /提示：.*verdict 不存在/);
});

// ---------------------------------------------------------------------------
// 祖先 .gitignore（向上找 .git 仓库根）与无仓库根 warning
// ---------------------------------------------------------------------------
test('triage-boundary: 子目录起扫继承祖先 .gitignore 并标 gitignoreRoots', (t) => {
  const cwd = makeTmp(t, 'arkts-triage-anc-');
  const root = join(repoRoot, 'tests', 'fixtures', 'gitignore-ancestor', 'repo', 'app');
  const res = runTriage(['--root', root, '--json'], cwd);
  assert.equal(res.code, 0, res.stderr);
  const json = JSON.parse(res.stdout) as {
    funnel: { scannedKotlinFiles: number };
    skippedByPolicy: { gitignore: number };
    gitignoreRoots: string[];
    gitignoreWarnings: string[];
  };
  assert.equal(json.funnel.scannedKotlinFiles, 1, 'src/generated/Foo.kt 不得计入');
  assert.ok(json.skippedByPolicy.gitignore >= 1, 'gitignore 层计数');
  assert.ok(json.gitignoreRoots.some((r) => r.endsWith('/gitignore-ancestor/repo')), 'gitignoreRoots 含仓库根');
  assert.deepEqual(json.gitignoreWarnings, []);
});

test('triage-boundary: 无 .git 时报 warning（仅加载扫描根规则）', (t) => {
  const cwd = makeTmp(t, 'arkts-triage-nogit-');
  const tree = makeTmp(t, 'arkts-triage-tree-');
  const put = (rel: string, content: string): void => {
    const abs = join(tree, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  };
  put('.gitignore', 'generated/\n');
  put('generated/Foo.kt', 'package gen\nclass Foo\n');
  put('Keep.kt', 'package main\nobject Keep\n');
  const res = runTriage(['--root', tree, '--json'], cwd);
  assert.equal(res.code, 0, res.stderr);
  const json = JSON.parse(res.stdout) as {
    funnel: { scannedKotlinFiles: number };
    gitignoreRoots: string[];
    gitignoreWarnings: string[];
  };
  assert.equal(json.funnel.scannedKotlinFiles, 1, '扫描根 generated/ 仍生效');
  assert.deepEqual(json.gitignoreRoots, []);
  assert.equal(json.gitignoreWarnings.length, 1);
  assert.match(json.gitignoreWarnings[0], /未找到 git 仓库根/);
});
