import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { internalClosureOptions } from '../src/transcription/transcribe-pack.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, '../cli/transcribe-pack.ts');
const REPO_RULES = resolve(HERE, '../rules');

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], cwd = HERE): RunResult {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const ENTRY_LINES = [
  'package com.acme',
  '',
  'import android.util.Log',
  'import android.content.SharedPreferences',
  'import com.acme.Coupled',
  '',
  'enum class Mode { A, B, C, D }',
  'typealias Id = String',
  'const val LIMIT = 10',
  '',
  'interface Repo {',
  '    fun load(id: String?): String',
  '    fun save(row: Row)',
  '}',
  '',
  'data class Row(val id: String, val n: Int)',
  '',
  'class Store(private val prefs: SharedPreferences) {',
  '    fun get(id: String?): String {',
  '        val v = id!!.trim()',
  '        Log.d("x", v)',
  '        return v',
  '    }',
  '}',
  '',
  'object Native {',
  '    external fun nativeCall(): Int',
  '}',
  '',
  'class Refl {',
  '    fun name(): String = Row::class.java.name',
  '}',
  '',
  'suspend fun fetch(): Int {',
  '    withContext(Dispatchers.IO) { }',
  '    return 1',
  '}',
  '',
  'fun risky(x: String?): Int {',
  '    try { return x!!.length } catch (e: Exception) { return 0 }',
  '}',
];

const COUPLED_LINES = [
  'package com.acme',
  '',
  'import android.app.Activity',
  '',
  'class Coupled : Activity() {',
  '    fun title(): String = "coupled"',
  '}',
];

interface Fixture {
  dir: string;
  root: string;
  entry: string;
  golden: string;
  emptyRules: string;
  harmony: string;
}

function fixture(t: { after(fn: () => void): void }): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-transcribe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'proj');
  const pkg = join(root, 'src/main/java/com/acme');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'Entry.kt'), ENTRY_LINES.join('\n') + '\n', 'utf8');
  writeFileSync(join(pkg, 'Coupled.kt'), COUPLED_LINES.join('\n') + '\n', 'utf8');
  const golden = join(dir, 'golden.json');
  writeFileSync(golden, JSON.stringify([{ scenario: 's1', pages: [{ text: 'a' }] }, { scenario: 's2', pages: [{ text: 'b' }] }]) + '\n', 'utf8');
  const emptyRules = join(dir, 'empty-rules');
  mkdirSync(emptyRules, { recursive: true });
  const harmony = join(dir, 'harmony');
  mkdirSync(harmony, { recursive: true });
  return { dir, root, entry: 'src/main/java/com/acme/Entry.kt', golden, emptyRules, harmony };
}

function buildArgs(data: Fixture, outDir: string, extra: string[] = []): string[] {
  return ['--root', data.root, '--entry', data.entry, '--out', outDir,
    '--golden', data.golden, '--fidelity-key', 'slice-1', '--harmony-project', data.harmony, ...extra];
}

function jsonOf(result: RunResult): any {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** issue #8 回归：产物内嵌命令必须是发布态 `apk2hap <cmd>`；源码树写法只允许 1 行且措辞固定。 */
const LISTED_COMMANDS = new Set<string>(
  (JSON.parse(spawnSync(process.execPath, [join(HERE, '..', 'bin', 'apk2hap.mjs'), '--list'], { encoding: 'utf8' }).stdout) as { name: string }[])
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

/** 建一个 --closure 目录（相对路径 → 行数组）；golden/harmony 复用 fixture。 */
function makeClosureDir(data: Fixture, name: string, files: Record<string, string[]>): string {
  const dir = join(data.dir, name);
  for (const [rel, lines] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, lines.join('\n') + '\n', 'utf8');
  }
  return dir;
}

// ---------------------------------------------------------------------------
// 任务包内容
// ---------------------------------------------------------------------------

test('transcribe-pack：任务包含文件/符号/签名/风险/API/规则/golden/验收/manualPoints', (t) => {
  const data = fixture(t);
  const outDir = join(data.dir, 'out');
  const before = sha256(readFileSync(join(data.root, data.entry), 'utf8'));
  const task = jsonOf(run(buildArgs(data, outDir, ['--json'])));
  const after = sha256(readFileSync(join(data.root, data.entry), 'utf8'));
  assert.equal(after, before, '不得改上游源码');

  assert.equal(task.tool, 'transcribe-pack');
  assert.equal(task.schemaVersion, 1);
  assert.match(task.batchId, /^batch-[0-9a-f]{10}$/);
  assert.equal(task.source.mode, 'root-entry');
  assert.equal(task.source.fidelityKey, 'slice-1');
  assert.deepEqual(task.golden.scenarios, ['s1', 's2']);

  assert.equal(task.summary.files, 2, 'include Entry + blocked Coupled');
  assert.equal(task.summary.includeFiles, 1);
  assert.equal(task.summary.blockedFiles, 1);
  assert.ok(task.summary.symbols >= 9, '符号数：' + task.summary.symbols);
  assert.ok(task.summary.risks >= 5);
  assert.equal(task.summary.androidApis, 2);
  assert.ok(task.summary.rules >= 3);

  const entry = task.files.find((file: any) => file.path.endsWith('Entry.kt'));
  assert.ok(entry);
  assert.ok(entry.symbols.some((symbol: any) => symbol.name === 'Store' && symbol.signature.includes('class Store')));
  assert.ok(entry.risks.includes('kotlin-nullability'));
  assert.ok(entry.risks.includes('kotlin-coroutines'));
  assert.ok(entry.risks.includes('kotlin-data-class'));
  assert.ok(entry.risks.includes('reflection'));

  assert.ok(task.risks.some((risk: any) => risk.id === 'jni-native' && risk.symbol === 'Native' && risk.blocked === true));
  assert.ok(task.risks.some((risk: any) => risk.id === 'kotlin-coroutines' && risk.symbol === 'fetch'));
  assert.ok(task.androidApis.some((api: any) => api.api === 'android.content.SharedPreferences' && api.status === 'mapped' && api.harmony !== null));
  // 2026-11-22 补 android.util.Log→hilog 后同步：Log 不再算未映射，改为确定期望（mapped + hilog + measured）。
  assert.ok(task.androidApis.some((api: any) => api.api === 'android.util.Log' && api.status === 'mapped' && api.harmony === 'hilog' && api.automation === 'measured'), 'Log 必须命中 hilog 且 automation=measured：' + JSON.stringify(task.androidApis));

  assert.ok(Array.isArray(task.arktsRules) && task.arktsRules.length >= 3);
  assert.ok(task.arktsRules.some((rule: any) => rule.id === 'arkts-no-any-unknown'));

  assert.equal(task.acceptance.length, 3);
  const fidelity = task.acceptance.find((item: any) => item.id === 'fidelity');
  assert.equal(fidelity.status, 'ready');
  assert.match(fidelity.command, /^apk2hap verify-fidelity --golden /, '验收命令必须是发布态：' + fidelity.command);
  assert.ok(fidelity.command.includes(data.golden), 'golden 路径必须带进命令：' + fidelity.command);
  const lintCommand = task.acceptance.find((item: any) => item.id === 'lint').command;
  const reachCommand = task.acceptance.find((item: any) => item.id === 'reach').command;
  assert.match(lintCommand, /^apk2hap lint-arkts --project /, 'lint 命令必须是发布态：' + lintCommand);
  assert.match(reachCommand, /^apk2hap reachability-probe --project /, 'reach 命令必须是发布态：' + reachCommand);
  assert.ok(lintCommand.includes(data.harmony) && reachCommand.includes(data.harmony));
  assertEmbeddedCommands(JSON.stringify(task), 'transcription-task.json', true);

  assert.ok(task.manualPoints.length >= task.editPlan.counts.agentSlots);
  assert.ok(task.manualPoints.some((point: any) => point.kind === 'agent-slot'));
  assert.ok(task.manualPoints.some((point: any) => point.kind === 'blocked'));
  assert.equal(task.manualPoints.filter((point: any) => point.kind === 'input').length, 0, 'golden/harmony 齐全时无 input 待办');
  for (const point of task.manualPoints) assert.match(point.id, /^mp-\d{3}$/);

  const scaffolded = task.editPlan.files.flatMap((file: any) => file.agent).filter((slot: any) => slot.scaffold !== null);
  assert.ok(scaffolded.length > 0, 'C5：应该有 bounded scaffold');
  assert.ok(scaffolded.every((slot: any) => slot.scaffold.includes('TODO(C5)')), 'scaffold 必须留 TODO');
  assert.ok(task.editPlan.files.flatMap((file: any) => file.agent)
    .filter((slot: any) => slot.kind === 'imports' || slot.kind === 'enum' || slot.kind === 'interface' || slot.kind === 'val')
    .every((slot: any) => slot.scaffold === null), 'C5 不给 imports/enum/interface/val 生成壳');
  // C5 壳必须能被 ArkTS 直接接受：不允许 Kotlin 原始数组/Set<Set>/箭头类型/泛型函数壳泄漏
  const exportedShells = task.editPlan.files.flatMap((file: any) => file.agent)
    .filter((slot: any) => typeof slot.scaffold === 'string' && slot.scaffold.startsWith('export function'));
  for (const slot of exportedShells) {
    assert.ok(!/\b(Float|Int|Long|Short|Byte|Char|Boolean|Double)Array\b/.test(slot.scaffold), '原始数组必须映射：' + slot.symbol);
    assert.ok(!/Set<Set>|List<List>|Map<Map>/.test(slot.scaffold), '嵌套容器泛型不得丢参数：' + slot.symbol);
    assert.ok(!slot.scaffold.includes('->'), '函数类型必须映射为 =>：' + slot.symbol);
    assert.ok(!/\b\d[lLfFdD]\b/.test(slot.scaffold), '数字后缀必须去掉：' + slot.symbol);
    // TS2355：非 void 返回必须有终止语句，否则壳不可编译。
    // 与源码 isVoid 同口径：无显式返回标注即隐式 Unit（void），不需要终止语句。
    if (/\)\s*:/.test(slot.scaffold) && !/\)\s*:\s*void\s*\{/.test(slot.scaffold)) {
      assert.ok(/throw\s+new\s+Error\(|return\b/.test(slot.scaffold), '非 void 壳必须有 return/throw：' + slot.symbol);
    }
  }

  assert.ok(task.tokenBudget.totalTokens > 0);
  assert.equal(task.tokenBudget.promptChars, readFileSync(join(outDir, 'prompt.md'), 'utf8').length);
  assert.ok(task.warnings.every((warning: string) => typeof warning === 'string'));
});

test('editPlan：按符号/文件分 auto|agent|blocked，agentSlots 只覆盖最小范围', (t) => {
  const data = fixture(t);
  const outDir = join(data.dir, 'out');
  const task = jsonOf(run(buildArgs(data, outDir, ['--json'])));
  const counts = task.editPlan.counts;
  assert.deepEqual(
    { auto: counts.auto, agent: counts.agent, blocked: counts.blocked, agentSlots: counts.agentSlots },
    {
      auto: task.editPlan.files.reduce((sum: number, file: any) => sum + file.auto.length, 0),
      agent: task.editPlan.files.reduce((sum: number, file: any) => sum + file.agent.filter((slot: any) => slot.kind !== 'imports').length, 0),
      blocked: task.editPlan.files.reduce((sum: number, file: any) => sum + file.blocked.length, 0),
      agentSlots: task.editPlan.files.reduce((sum: number, file: any) => sum + file.agent.length, 0),
    },
  );
  assert.equal(task.editPlan.batch.id, task.batchId);
  assert.ok(task.editPlan.batch.instruction.includes('只填'));
  assert.equal(task.editPlan.batch.slotIds.length, counts.agentSlots);
  assert.equal(new Set(task.editPlan.batch.slotIds).size, counts.agentSlots, 'slot id 唯一');

  const autoTemplates = task.editPlan.files.flatMap((file: any) => file.auto.map((action: any) => action.template));
  assert.ok(autoTemplates.includes('enum'));
  assert.ok(autoTemplates.includes('typealias'));
  assert.ok(autoTemplates.includes('const'));
  assert.ok(autoTemplates.includes('interface-skeleton'));

  const enumAction = task.editPlan.files.flatMap((file: any) => file.auto).find((action: any) => action.template === 'enum');
  assert.equal(enumAction.target, 'export enum Mode { A, B, C, D }');
  const interfaceAction = task.editPlan.files.flatMap((file: any) => file.auto).find((action: any) => action.template === 'interface-skeleton');
  assert.ok(interfaceAction.target.includes('load(id: string | null): string;'), interfaceAction.target);

  const entry = task.editPlan.files.find((file: any) => file.path.endsWith('Entry.kt'));
  const entryLoc = task.files.find((file: any) => file.path.endsWith('Entry.kt')).loc;
  for (const slot of entry.agent) {
    assert.match(slot.id, /^as-[0-9a-f]{8}$/);
    assert.ok(slot.line >= 1 && slot.endLine >= slot.line, slot.id);
    assert.ok(slot.lineCount <= entryLoc, 'slot 不应覆盖整文件');
    assert.ok(slot.context.length < 500, 'context 必须有界');
    assert.ok(slot.acceptance.length > 0);
    if (slot.kind !== 'imports') {
      const symbol = task.files.find((file: any) => file.path.endsWith('Entry.kt')).symbols.find((item: any) => item.name === slot.symbol);
      assert.ok(symbol, 'slot 必须对应明确的顶层符号：' + slot.symbol);
      assert.equal(slot.line, symbol.line);
      assert.equal(slot.endLine, symbol.endLine);
    }
  }
  const agentSymbols = entry.agent.map((slot: any) => slot.symbol);
  assert.ok(agentSymbols.includes('Store'));
  assert.ok(agentSymbols.includes('fetch'));
  assert.ok(agentSymbols.includes('Refl'));
  // 2026-11-22 补 android.util.Log→hilog 后同步：Entry.kt 的 import 全部可映射，imports 槽不再是 agent 工作。
  assert.ok(!agentSymbols.includes('imports'), 'imports 槽应消失（Log 已映射）：' + JSON.stringify(agentSymbols));

  const blockedSymbols = task.editPlan.files.flatMap((file: any) => file.blocked.map((item: any) => item.symbol ?? item.file));
  assert.ok(blockedSymbols.includes('Native'));
  assert.ok(!agentSymbols.includes('Native'), 'blocked 不应再进 agentSlots');
  assert.ok(entry.blocked.some((item: any) => item.reason.includes('JNI')));

  const coupledFile = task.editPlan.files.find((file: any) => file.path.endsWith('Coupled.kt'));
  assert.ok(coupledFile);
  assert.equal(coupledFile.role, 'blocked');
  assert.ok(coupledFile.blockedReason.includes('boundary'));
  assert.equal(task.editPlan.files.find((file: any) => file.path.endsWith('Coupled.kt')).agent.length, 0);

  assert.ok(counts.autoLines > 0 && counts.agentLines > 0 && counts.blockedLines > 0);
  assert.ok(task.manualPoints.filter((point: any) => point.kind === 'agent-slot').length === counts.agentSlots);
});

test('prompt.md：单批次、只填 agentSlots、含验收命令与 manualPoints、token 预算', (t) => {
  const data = fixture(t);
  const outDir = join(data.dir, 'out');
  const result = run(buildArgs(data, outDir, ['--md']));
  assert.equal(result.status, 0, result.stderr);
  const prompt = result.stdout;
  assert.ok(prompt.includes('# 语义转写任务包'));
  assert.ok(prompt.includes('只填 agentSlots'));
  assert.ok(prompt.includes('不要浏览整文件') || prompt.includes('不要读整文件'));
  assert.ok(prompt.includes('auto'));
  assert.ok(prompt.includes('blocked'));
  assert.ok(prompt.includes('apk2hap verify-fidelity'));
  assert.ok(prompt.includes('apk2hap lint-arkts'));
  assert.ok(prompt.includes('apk2hap reachability-probe'));
  assertEmbeddedCommands(prompt, 'prompt.md', true);
  assertEmbeddedCommands(readFileSync(join(outDir, 'transcription-task.json'), 'utf8'), 'prompt.md 同批 task JSON', true);
  assert.ok(prompt.includes('manualPoints'));
  assert.ok(prompt.includes('token 预算'));
  assert.ok(prompt.includes('agentSlots'));
  assert.deepEqual(readdirSync(outDir).sort(), ['prompt.md', 'transcription-task.json']);
  assert.equal(readFileSync(join(outDir, 'prompt.md'), 'utf8'), prompt);
});

test('确定性：同输入两次运行 JSON 与 prompt 逐字节相同', (t) => {
  const data = fixture(t);
  const outDir = join(data.dir, 'out');
  const first = run(buildArgs(data, outDir, ['--json']));
  assert.equal(first.status, 0, first.stderr);
  const firstJson = readFileSync(join(outDir, 'transcription-task.json'), 'utf8');
  const firstPrompt = readFileSync(join(outDir, 'prompt.md'), 'utf8');
  const second = run(buildArgs(data, outDir, ['--json']));
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(join(outDir, 'transcription-task.json'), 'utf8'), firstJson);
  assert.equal(readFileSync(join(outDir, 'prompt.md'), 'utf8'), firstPrompt);
  assert.equal(second.stdout, first.stdout);
});

test('内部闭包口径：显式传 closureMode=minimal，不吃 extractClosure 的缺省值', (t) => {
  // ① 直接断言生产调用点传入的 options 对象（root+entry 模式唯一调用点用它，不再依赖缺省值）。
  assert.deepEqual(internalClosureOptions('/repo', 'src/A.kt'), {
    root: '/repo', entry: 'src/A.kt', lang: 'jvm', closureMode: 'minimal',
  }, '内部闭包必须显式传 closureMode=minimal');

  // ② 行为证据：同 package 但未被引用的纯逻辑文件不得进闭包（package-complete 才会把它拖进来）。
  const data = fixture(t);
  writeFileSync(join(data.root, 'src/main/java/com/acme/Peer.kt'), [
    'package com.acme',
    '',
    'class Peer {',
    '    fun g(): Int = 2',
    '}',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(data.dir, 'out-closure-mode');
  const task = jsonOf(run(buildArgs(data, outDir, ['--json'])));
  assert.ok(!task.files.some((file: any) => file.path.endsWith('/Peer.kt')),
    '默认必须是 minimal：同包未引用文件不得进闭包（package-complete 会纳入）：' + JSON.stringify(task.files.map((file: any) => file.path)));
  assert.equal(task.summary.files, 2, 'include Entry + blocked Coupled；Peer 不得被拖进闭包');
});

test('--closure 模式：扫切片目录，产物结构与 root/entry 一致', (t) => {
  const data = fixture(t);
  const closureDir = join(data.dir, 'closure');
  mkdirSync(join(closureDir, 'src/main/java/com/acme'), { recursive: true });
  writeFileSync(join(closureDir, 'src/main/java/com/acme/Entry.kt'), ENTRY_LINES.join('\n') + '\n', 'utf8');
  const outDir = join(data.dir, 'out-closure');
  const task = jsonOf(run(['--closure', closureDir, '--out', outDir, '--golden', data.golden,
    '--fidelity-key', 'slice-closure', '--harmony-project', data.harmony, '--json']));
  assert.equal(task.source.mode, 'closure');
  assert.equal(task.summary.includeFiles, 1);
  assert.equal(task.summary.blockedFiles, 0);
  assert.ok(task.summary.auto >= 4);
  assert.ok(task.summary.agent >= 3);
  assert.ok(task.editPlan.counts.agentSlots >= 3);
  assert.equal(task.source.fidelityKey, 'slice-closure');
});

// ---------------------------------------------------------------------------
// harness / --exclude：harness 类文件不计入转写面
// ---------------------------------------------------------------------------

test('harness 默认排除：Main.kt/*Harness*.kt/*replay* 单列 harnessFiles，不计入 slots/agentSlots/agentLines', (t) => {
  const data = fixture(t);
  const dir = makeClosureDir(data, 'closure-harness', {
    'src/main/java/com/acme/Entry.kt': ENTRY_LINES,
    'src/main/java/com/acme/Helper.kt': ['package com.acme', '', 'class Helper {', '    fun help(): Int = 3', '}', ''],
  });
  const runClosure = (out: string, extra: string[] = []) => jsonOf(run(['--closure', dir, '--out', join(data.dir, out),
    '--golden', data.golden, '--harmony-project', data.harmony, '--json', ...extra]));

  const base = runClosure('out-h0');
  assert.equal(base.summary.files, 2, '基线：Entry + Helper');
  assert.equal(base.editPlan.counts.agentSlots, 5);
  assert.equal(base.editPlan.counts.agentLines, 24);

  const pkg = join(dir, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'Main.kt'), ['package com.acme', '', 'fun main() {', '    println("s1")', '}', '',
    'class HarnessHelper {', '    fun run(): Int = 1', '}', ''].join('\n') + '\n', 'utf8');
  writeFileSync(join(pkg, 'FeedHarness.kt'), ['package com.acme', '', 'class FeedHarness {',
    '    fun go(): Int = 2', '}', ''].join('\n') + '\n', 'utf8');
  writeFileSync(join(pkg, 'GoldenReplay.kt'), ['package com.acme', '', 'class GoldenReplay {',
    '    fun replay(): Int = 3', '}', ''].join('\n') + '\n', 'utf8');

  const task = runClosure('out-h1');
  assert.deepEqual(task.harnessFiles.map((item: any) => item.path.split('/').pop()).sort(),
    ['FeedHarness.kt', 'GoldenReplay.kt', 'Main.kt'], '三个 harness 类文件必须单列：' + JSON.stringify(task.harnessFiles));
  assert.equal(task.summary.harnessFiles, 3);
  assert.equal(task.summary.files, 2, 'harness 不得计入转写面');
  assert.ok(!task.files.some((file: any) => /(Main|FeedHarness|GoldenReplay)\.kt$/.test(file.path)),
    'harness 不得出现在 files：' + JSON.stringify(task.files.map((file: any) => file.path)));
  assert.equal(task.editPlan.counts.agentSlots, base.editPlan.counts.agentSlots, '排除 harness 后 slots 不变（5→5）');
  assert.equal(task.editPlan.counts.agentLines, base.editPlan.counts.agentLines);
  assert.equal(task.summary.manualPoints, base.summary.manualPoints);
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('harness-excluded：')), '必须留 harness-excluded 告警');
  const prompt = readFileSync(join(data.dir, 'out-h1', 'prompt.md'), 'utf8');
  assert.match(prompt, /排除 harness 3 文件/, 'prompt 必须写清计入转写面 N / 排除 harness M');
  assert.match(prompt, /### 排除文件（不转写、不要读）/);

  // 关掉默认 → harness 重新计入（5 文件 / 9 slots），证明被排除的正是这 3 个文件
  const all = runClosure('out-h2', ['--include-harness']);
  assert.equal(all.summary.harnessFiles, 0);
  assert.equal(all.summary.files, 5);
  assert.equal(all.editPlan.counts.agentSlots, 9, '--include-harness 时 harness 计入（9）');
  assert.equal(all.editPlan.counts.agentLines, 40);
});

test('--exclude：可重复、glob 匹配路径与 basename，报告 excludedFiles 且不计入转写面', (t) => {
  const data = fixture(t);
  const dir = makeClosureDir(data, 'closure-exclude', {
    'src/main/java/com/acme/Entry.kt': ENTRY_LINES,
    'src/main/java/com/acme/Helper.kt': ['package com.acme', '', 'class Helper {', '    fun help(): Int = 3', '}', ''],
    'src/main/java/com/acme/Peer.kt': ['package com.acme', '', 'class Peer {', '    fun g(): Int = 2', '}', ''],
  });
  const outDir = join(data.dir, 'out-exclude');
  const task = jsonOf(run(['--closure', dir, '--out', outDir, '--golden', data.golden,
    '--harmony-project', data.harmony, '--json', '--exclude', '**/Helper.kt', '--exclude', 'Peer.kt']));
  assert.equal(task.summary.files, 1, 'Entry 之外都被 --exclude 排除');
  assert.equal(task.summary.excludedFiles, 2);
  assert.deepEqual(task.excludedFiles.map((item: any) => item.path.split('/').pop()), ['Helper.kt', 'Peer.kt']);
  assert.deepEqual(task.excludedFiles.map((item: any) => item.pattern), ['**/Helper.kt', 'Peer.kt']);
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('exclude-files：')), '必须留 exclude-files 告警');
  const prompt = readFileSync(join(outDir, 'prompt.md'), 'utf8');
  assert.match(prompt, /--exclude 2 文件/);
});

test('harness 作为 --entry：入口单列 harnessFiles，其导入仍按闭包转写（不被当源码）', (t) => {
  const data = fixture(t);
  const root = join(data.dir, 'proj-harness-entry');
  const pkg = join(root, 'src/main/java/com/acme');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'Main.kt'), ['package com.acme', '', 'import com.acme.Model', '',
    'fun main() { println(Model().value) }', ''].join('\n'), 'utf8');
  writeFileSync(join(pkg, 'Model.kt'), ['package com.acme', '', 'class Model {',
    '    val value: Int = 1', '}', ''].join('\n'), 'utf8');
  const task = jsonOf(run(['--root', root, '--entry', 'src/main/java/com/acme/Main.kt',
    '--out', join(data.dir, 'out-harness-entry'), '--golden', data.golden,
    '--harmony-project', data.harmony, '--json']));
  assert.equal(task.summary.harnessFiles, 1);
  assert.deepEqual(task.harnessFiles, [{ path: 'src/main/java/com/acme/Main.kt', pattern: 'basename=Main.kt' }]);
  assert.equal(task.summary.files, 1, '只转写 Main.kt 导入的 Model.kt');
  assert.ok(task.files.some((file: any) => file.path.endsWith('/Model.kt')));
  assert.ok(!task.files.some((file: any) => file.path.endsWith('/Main.kt')), 'harness 入口不得出现在 files');
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('harness-excluded：')));
});

test('harness 判定覆盖 .java：Main.java / *Harness*.java 默认排除，--include-harness 恢复', (t) => {
  const data = fixture(t);
  const dir = makeClosureDir(data, 'closure-harness-java', {
    'src/main/java/com/acme/Entry.kt': ENTRY_LINES,
    'src/main/java/com/acme/Main.java': ['package com.acme;', '', 'public class Main {',
      '    public static void main(String[] args) { System.out.println("s1"); }', '}', ''],
    'src/main/java/com/acme/FeedHarness.java': ['package com.acme;', '', 'public final class FeedHarness {',
      '    public static int go() { return 2; }', '}', ''],
  });
  const runClosure = (out: string, extra: string[] = []) => jsonOf(run(['--closure', dir, '--out', join(data.dir, out),
    '--golden', data.golden, '--harmony-project', data.harmony, '--json', ...extra]));

  const task = runClosure('out-j1');
  assert.deepEqual(task.harnessFiles.map((item: any) => item.path.split('/').pop()).sort(),
    ['FeedHarness.java', 'Main.java'], 'Java harness 必须按同一规则单列：' + JSON.stringify(task.harnessFiles));
  assert.deepEqual(task.harnessFiles.map((item: any) => item.pattern).sort(),
    ['basename=Main.java', 'basename≈*Harness*.kt|*.java']);
  assert.equal(task.summary.files, 1, '只剩 Entry.kt 进入转写面');
  assert.ok(!task.files.some((file: any) => /\.java$/.test(file.path)), 'Java harness 不得进 files');

  const all = runClosure('out-j2', ['--include-harness']);
  assert.equal(all.summary.harnessFiles, 0);
  assert.equal(all.summary.files, 3, '--include-harness 时两个 Java 文件重新计入');
});

// ---------------------------------------------------------------------------
// 降级 / 参数 / 退出码
// ---------------------------------------------------------------------------

test('降级：缺 rules / 缺 golden / 缺 harmony-project 时仍出包并标 pending-input', (t) => {
  const data = fixture(t);
  const outDir = join(data.dir, 'out-degrade');
  const args = ['--root', data.root, '--entry', data.entry, '--out', outDir, '--rules', data.emptyRules, '--json'];
  const task = jsonOf(run(args));
  assert.deepEqual(task.arktsRules, []);
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('rules-missing')));
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('golden-missing')));
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('harmony-project-missing')));
  const fidelity = task.acceptance.find((item: any) => item.id === 'fidelity');
  assert.equal(fidelity.status, 'pending-input');
  assert.equal(fidelity.command, null);
  const lint = task.acceptance.find((item: any) => item.id === 'lint');
  assert.ok(lint.command.includes('<harmony-project>'));
  assert.equal(lint.status, 'pending-input');
  const inputPoints = task.manualPoints.filter((point: any) => point.kind === 'input');
  assert.equal(inputPoints.length, 2, 'golden + harmony 两个 input 待办');
  assert.ok(task.manualPoints.length >= task.editPlan.counts.agentSlots + 2);
});

test('参数/运行时错误：exit 2 用法、exit 1 坏 golden', (t) => {
  const data = fixture(t);
  const outDir = join(data.dir, 'out');
  const badGolden = join(data.dir, 'bad-golden.json');
  writeFileSync(badGolden, '{oops', 'utf8');
  const cases: { args: string[]; code: number }[] = [
    { args: [], code: 2 },
    { args: ['--root', data.root], code: 2 },
    { args: ['--closure', data.root, '--root', data.root, '--entry', data.entry], code: 2 },
    { args: ['--closure', join(data.dir, 'missing')], code: 2 },
    { args: ['--root', data.root, '--entry', data.entry, '--bogus'], code: 2 },
    { args: ['--root', data.root, '--entry', data.entry, '--lang', 'js-ts'], code: 2 },
    { args: ['--root', data.root, '--entry', data.entry, '--json', '--md'], code: 2 },
    { args: ['--root', data.root, '--entry', data.entry, '--golden', badGolden], code: 1 },
  ];
  for (const item of cases) {
    const result = run(item.args);
    assert.equal(result.status, item.code, '应 exit ' + item.code + '：' + item.args.join(' ') + '\n' + result.stderr);
    assert.ok(result.stderr.length > 0);
  }
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('transcribe-pack'));
  assert.ok(help.stdout.includes('editPlan'));
});

test('slot ID 唯一性：同名重载（同 file+symbol 多行）也各自唯一，slotIds 与 agentSlots 一一对应', (t) => {
  const data = fixture(t);
  const overloads = join(data.root, 'src/main/java/com/acme/Overloads.kt');
  writeFileSync(overloads, [
    'package com.acme',
    '',
    'fun dup(x: Int): Int = x',
    'fun dup(x: String): String = x',
    'fun dup(x: Int, y: Int): Int = x + y',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(data.dir, 'out-overloads');
  const args = ['--root', data.root, '--entry', 'src/main/java/com/acme/Overloads.kt', '--out', outDir,
    '--golden', data.golden, '--harmony-project', data.harmony, '--json'];
  const task = jsonOf(run(args));
  assert.equal(task.editPlan.counts.agentSlots, 3, '3 个重载应为 3 个槽');
  assert.equal(task.editPlan.batch.slotIds.length, 3);
  assert.equal(new Set(task.editPlan.batch.slotIds).size, task.editPlan.counts.agentSlots, 'slotIds 必须全唯一');
  assert.equal(new Set(task.editPlan.batch.slotIds).size, 3);

  const slots = task.editPlan.files.flatMap((file: any) => file.agent);
  assert.equal(slots.length, 3);
  assert.deepEqual(slots.map((slot: any) => slot.symbol), ['dup', 'dup', 'dup']);
  assert.deepEqual(slots.map((slot: any) => slot.line), [3, 4, 5], '同 file+symbol 的重载按行排序');
  assert.equal(new Set(slots.map((slot: any) => slot.file + ':' + slot.line)).size, 3, '每个槽可唯一定位到 file+line');
  assert.equal(new Set(slots.map((slot: any) => slot.id)).size, 3, '重载槽 ID 不得复用');
  for (const slot of slots) {
    assert.match(slot.id, /^as-[0-9a-f]{8}$/);
    assert.equal(slot.id, task.editPlan.batch.slotIds.find((id: string) => id === slot.id), 'slotIds 必须包含该槽');
  }
  // 同名重载的 slotId 不随文件内位置变化（稳定、可复跑）
  const firstJson = readFileSync(join(outDir, 'transcription-task.json'), 'utf8');
  const firstPrompt = readFileSync(join(outDir, 'prompt.md'), 'utf8');
  assert.equal(run(args).status, 0);
  assert.equal(readFileSync(join(outDir, 'transcription-task.json'), 'utf8'), firstJson);
  assert.equal(readFileSync(join(outDir, 'prompt.md'), 'utf8'), firstPrompt);
});

test('C1/C4：注解 import 自动删除；enum/const/接口纯签名走模板，复杂项保留 agent', (t) => {
  const data = fixture(t);
  const pkg = join(data.root, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'Ann.kt'), [
    'package com.acme',
    '',
    'import androidx.annotation.Keep',
    'import androidx.compose.runtime.Stable',
    '',
    '@Keep',
    '@Stable',
    'class Annotated',
    '',
  ].join('\n'), 'utf8');
  writeFileSync(join(pkg, 'Mixed.kt'), [
    'package com.acme',
    '',
    'import androidx.annotation.Keep',
    'import java.util.Locale',
    '',
    '@Keep',
    'class Mixed {',
    '    fun locale(): Locale = Locale.getDefault()',
    '}',
    '',
  ].join('\n'), 'utf8');
  writeFileSync(join(pkg, 'Shapes.kt'), [
    'package com.acme',
    '',
    'enum class Simple { A, B, C; }',
    '',
    'enum class Commented {',
    '    /* block comment */ X,',
    '    // line comment',
    '    Y,',
    '}',
    '',
    'enum class Complex(val code: Int) { A(1); fun f(): Int = code }',
    '',
    'internal const val BIG = 20 * 60 * 1000L',
    'const val SMALL = 24 * 60',
    'const val BAD = 100 / 3',
    '',
    'fun interface Pure {',
    '    fun run(x: String): String',
    '    val opt: String? get() = null',
    '}',
    '',
    'interface Defaults {',
    '    fun x(): Int { return 1 }',
    '}',
    '',
  ].join('\n'), 'utf8');
  const before = ['Ann.kt', 'Mixed.kt', 'Shapes.kt'].map((name) => readFileSync(join(pkg, name), 'utf8')).join('|');
  const runEntry = (entry: string, out: string) => jsonOf(run(['--root', data.root, '--entry', entry,
    '--out', join(data.dir, out), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));

  const ann = runEntry('src/main/java/com/acme/Ann.kt', 'out-ann');
  const annFile = ann.editPlan.files.find((file: any) => file.path.endsWith('/Ann.kt'));
  assert.ok(annFile.auto.some((action: any) => action.template === 'import-annotation' && action.target.includes('androidx.annotation.Keep')));
  assert.ok(!annFile.agent.some((slot: any) => slot.kind === 'imports'), '纯注解 import 不应再有 imports 槽');

  const mixed = runEntry('src/main/java/com/acme/Mixed.kt', 'out-mixed');
  const mixedFile = mixed.editPlan.files.find((file: any) => file.path.endsWith('/Mixed.kt'));
  const mixedImports = mixedFile.agent.find((slot: any) => slot.kind === 'imports');
  assert.ok(mixedImports, '混有 JDK import 时保留 imports 槽');
  assert.ok(mixedImports.apis.includes('androidx.annotation.Keep') && mixedImports.apis.includes('java.util.Locale'));

  const shapes = runEntry('src/main/java/com/acme/Shapes.kt', 'out-shapes');
  const shapesFile = shapes.editPlan.files.find((file: any) => file.path.endsWith('/Shapes.kt'));
  const shapesAuto = shapesFile.auto;
  const enumTargets = shapesAuto.filter((action: any) => action.template === 'enum').map((action: any) => action.target);
  assert.ok(enumTargets.includes('export enum Simple { A, B, C }'));
  assert.ok(enumTargets.includes('export enum Commented { X, Y }'));
  const constTargets = shapesAuto.filter((action: any) => action.template === 'const').map((action: any) => action.target);
  assert.ok(constTargets.includes('export const BIG: number = 1200000'), JSON.stringify(constTargets));
  assert.ok(constTargets.includes('export const SMALL: number = 1440'));
  const pure = shapesAuto.find((action: any) => action.template === 'interface-skeleton' && action.symbol === 'Pure');
  assert.ok(pure, '纯签名接口应 auto');
  assert.ok(pure.target.includes('run(x: string): string;'));
  assert.ok(pure.target.includes('opt?: string'));

  const shapesSlots = shapesFile.agent;
  const agentSymbols = shapesSlots.map((slot: any) => slot.symbol);
  assert.ok(agentSymbols.includes('Complex'), '带构造/方法的 enum 保留 agent');
  assert.ok(agentSymbols.includes('BAD'), '含除法的 const 保留 agent');
  assert.ok(agentSymbols.includes('Defaults'), '有默认方法体的 interface 保留 agent');
  assert.ok(!agentSymbols.includes('Simple') && !agentSymbols.includes('Commented') && !agentSymbols.includes('Pure'));

  const after = ['Ann.kt', 'Mixed.kt', 'Shapes.kt'].map((name) => readFileSync(join(pkg, name), 'utf8')).join('|');
  assert.equal(after, before, '不得写输入源码');
  const first = runEntry('src/main/java/com/acme/Shapes.kt', 'out-shapes');
  assert.equal(JSON.stringify(first), JSON.stringify(shapes), '同输入两次输出一致');
});


test('C3 object-const：纯常量 object 生成静态只读；fun/Regex/注解/复杂初始化保留 agent', (t) => {
  const data = fixture(t);
  const pkg = join(data.root, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'Objects.kt'), [
    'package com.acme',
    '',
    'object Consts {',
    '    const val A = 1',
    '    const val B = "x"',
    '    val C: Long = 2L',
    '    val D = 1 + 2 * 3',
    '    val E: String? = null',
    '}',
    '',
    'object WithFun {',
    '    const val A = 1',
    '    fun f(): Int = A',
    '}',
    '',
    'object WithRegex {',
    '    val pattern = Regex("x")',
    '}',
    '',
    '@Deprecated("x")',
    'object WithAnn {',
    '    const val A = 1',
    '}',
    '',
    'object WithVar {',
    '    var x = 1',
    '}',
    '',
    'object WithList {',
    '    val xs = listOf(1)',
    '}',
    '',
    'object WithPrivate {',
    '    private const val X = 1',
    '    const val Y = 2',
    '}',
    '',
    'object WithGetter {',
    '    val x: Int get() = 1',
    '}',
    '',
    'object WithInterface : Comparable<Int> {',
    '    override fun compareTo(other: Int): Int = 0',
    '}',
    '',
  ].join('\n'), 'utf8');
  const before = readFileSync(join(pkg, 'Objects.kt'), 'utf8');
  const task = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/Objects.kt',
    '--out', join(data.dir, 'out-objects'), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  const file = task.editPlan.files.find((item: any) => item.path.endsWith('/Objects.kt'));
  const auto = file.auto.find((action: any) => action.template === 'object-const');
  assert.ok(auto, '纯常量 object 应 auto：' + JSON.stringify(file.auto));
  assert.equal(auto.symbol, 'Consts');
  assert.ok(auto.target.startsWith('export class Consts {'));
  assert.ok(auto.target.includes('static readonly A: number = 1;'));
  assert.ok(auto.target.includes('static readonly B: string = "x";'));
  assert.ok(auto.target.includes('static readonly C: number = 2;'));
  assert.ok(auto.target.includes('static readonly D: number = 7;'));
  assert.ok(auto.target.includes('static readonly E: string | null = null;'));
  assert.ok(!auto.target.includes('WithFun') && !auto.target.includes('getInstance'), '不生成单例');

  const agentSymbols = file.agent.map((slot: any) => slot.symbol);
  for (const symbol of ['WithFun', 'WithRegex', 'WithAnn', 'WithVar', 'WithList', 'WithPrivate', 'WithGetter', 'WithInterface']) {
    assert.ok(agentSymbols.includes(symbol), symbol + ' 应保留 agent');
  }
  assert.equal(readFileSync(join(pkg, 'Objects.kt'), 'utf8'), before, '不得写输入源码');
  const again = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/Objects.kt',
    '--out', join(data.dir, 'out-objects'), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  assert.equal(JSON.stringify(again), JSON.stringify(task), '两次输出一致');
});

test('C2 data-simple：顶层纯标量 data class 生成字段+构造器；类体/注解/Room/复杂类型/泛型保留 agent', (t) => {
  const data = fixture(t);
  const pkg = join(data.root, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'Data.kt'), [
    'package com.acme',
    '',
    'data class Point(val x: Int, val y: Int)',
    '',
    'data class User(',
    '    val id: String,',
    '    val name: String? = null,',
    '    val ok: Boolean = true,',
    '    val n: Long = 2L,',
    ')',
    '',
    '@Keep',
    'data class Kept(val code: String)',
    '',
    'data class Mutable(val count: Int = 0)',
    '',
    'data class WithFun(val a: Int) {',
    '    fun double(): Int = a * 2',
    '}',
    '',
    'data class WithCompanion(val a: Int) {',
    '    companion object {',
    '        const val ZERO = 0',
    '    }',
    '}',
    '',
    'data class WithList(val tags: List<String>)',
    '',
    '@Entity(tableName = "rows")',
    'data class WithEntity(val id: String)',
    '',
    'data class WithPrimaryKey(@PrimaryKey val id: String)',
    '',
    'data class WithCall(val ts: Long = System.currentTimeMillis())',
    '',
    'data class Box<T>(val value: T)',
    '',
    'data class WithInit(val a: Int) {',
    '    init { require(a >= 0) }',
    '}',
    '',
  ].join('\n'), 'utf8');
  const before = readFileSync(join(pkg, 'Data.kt'), 'utf8');
  const task = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/Data.kt',
    '--out', join(data.dir, 'out-data'), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  const file = task.editPlan.files.find((item: any) => item.path.endsWith('/Data.kt'));
  const autos = file.auto.filter((action: any) => action.template === 'data-class');
  const autoSymbols = autos.map((action: any) => action.symbol);
  for (const name of ['Point', 'User', 'Kept', 'Mutable']) {
    assert.ok(autoSymbols.includes(name), name + ' 应 auto，实际：' + JSON.stringify(autoSymbols));
  }
  const point = autos.find((action: any) => action.symbol === 'Point');
  assert.ok(point.target.startsWith('export class Point {'), point.target);
  assert.ok(point.target.includes('  x: number;'));
  assert.ok(point.target.includes('constructor(x: number, y: number)'));
  assert.ok(point.target.includes('this.x = x;'));
  assert.ok(!point.target.includes('copy(') && !point.target.includes('equals') && !point.target.includes('component1'));

  const user = autos.find((action: any) => action.symbol === 'User');
  assert.ok(user.target.includes('  name: string | null;'), user.target);
  assert.ok(user.target.includes('name: string | null = null'), user.target);
  assert.ok(user.target.includes('n: number = 2'), user.target);

  const kept = autos.find((action: any) => action.symbol === 'Kept');
  assert.ok(kept.target.startsWith('// 已删除编译期注解：@Keep'), kept.target);

  const agentSymbols = file.agent.map((slot: any) => slot.symbol);
  for (const name of ['WithFun', 'WithCompanion', 'WithList', 'WithEntity', 'WithPrimaryKey', 'WithCall', 'Box', 'WithInit']) {
    assert.ok(agentSymbols.includes(name), name + ' 应保留 agent');
    assert.ok(!autoSymbols.includes(name), name + ' 不得 auto');
  }
  assert.equal(readFileSync(join(pkg, 'Data.kt'), 'utf8'), before, '不得写输入源码');
  const again = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/Data.kt',
    '--out', join(data.dir, 'out-data'), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  assert.equal(JSON.stringify(again), JSON.stringify(task), '两次输出一致');
});

test('C5 scaffold：壳里的类型必须已映射成 ArkTS（原始数组/嵌套泛型/函数类型/数字后缀/泛型函数）', (t) => {
  const data = fixture(t);
  const pkg = join(data.root, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'Shapes.kt'), [
    'package com.acme',
    '',
    'fun bytes(x: ByteArray, c: CharArray, b: BooleanArray): Unit { }',
    '',
    'fun flags(names: Set<String>, nested: Set<Set<String>>): Boolean { return false }',
    '',
    'fun later(ms: Long = 0L, ratio: Float = 1.0f, cb: () -> Unit) { cb() }',
    '',
    'fun nested(run: (() -> Unit) -> Unit): Unit { run { } }',
    '',
    'fun withMap(cb: (Map<String, Int>) -> Unit): Unit { }',
    '',
    'fun twoParams(cb: (Map<String, Int>) -> Unit, n: Int): Unit { }',
    '',
    'fun <T> generic(value: T): T { return value }',
    '',
    'fun List<String>.joined(): String { return "" }',
    '',
  ].join('\n'), 'utf8');
  const task = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/Shapes.kt',
    '--out', join(data.dir, 'out-shapes'), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  const slots = task.editPlan.files.find((item: any) => item.path.endsWith('/Shapes.kt')).agent;
  const byName = (name: string) => slots.find((slot: any) => slot.symbol === name);
  const bytes = byName('bytes').scaffold;
  assert.ok(bytes.startsWith('export function bytes('), bytes);
  assert.ok(bytes.includes('Array<number>') && bytes.includes('Array<string>') && bytes.includes('Array<boolean>'), bytes);
  const flags = byName('flags').scaffold;
  assert.ok(flags.includes('Set<string>'), 'Set 必须保留参数：' + flags);
  assert.ok(!/Set<Set>/.test(flags), flags);
  const later = byName('later').scaffold;
  assert.ok(later.includes('ms: number = 0'), '长整型后缀必须去掉：' + later);
  assert.ok(later.includes('=>'), '函数类型必须映射：' + later);
  assert.ok(!later.includes('->'), later);
  assert.ok(byName('generic').scaffold.startsWith('// scaffold(C5)'), '泛型函数不生成 export 壳');
  assert.ok(!byName('generic').scaffold.includes('export function'));
  const nested = byName('nested').scaffold;
  assert.ok(nested.includes('run: (p0: () => void) => void'), '含括号参数的函数类型必须映射：' + nested);
  assert.ok(!nested.includes('->'), nested);
  // 函数类型参数内部含泛型逗号：只能按顶层逗号切分，不得撕成 p1 伪参数
  const withMap = byName('withMap').scaffold;
  assert.ok(withMap.includes('cb: (p0: Map<string, number>) => void'), '泛型逗号不得撕裂参数：' + withMap);
  assert.ok(!withMap.includes('p1'), '泛型逗号不得产生 p1 伪参数：' + withMap);
  const twoParams = byName('twoParams').scaffold;
  assert.ok(twoParams.includes('cb: (p0: Map<string, number>) => void, n: number'), '顶层逗号仍应切分：' + twoParams);
  assert.ok(!twoParams.includes('p1'), twoParams);
  assert.ok(byName('joined').scaffold.startsWith('// scaffold(C5)'), '扩展函数只给注释壳');
  assert.ok(byName('flags').scaffold.includes("throw new Error('TODO(C5)')"), '非 void 壳必须有终止语句：' + byName('flags').scaffold);
  assert.ok(!bytes.includes("throw new Error('TODO(C5)')"), 'void 壳不需要 throw：' + bytes);
});

test('P3-D1：可空/成组/嵌套/泛型实参位置的函数类型不泄漏裸 ->', (t) => {
  const data = fixture(t);
  const pkg = join(data.root, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'FnTypes.kt'), [
    'package com.acme',
    '',
    'fun nullableCb(cb: (() -> Unit)?) { }',
    '',
    'fun groupedCb(cb: ((Int) -> Unit)) { }',
    '',
    'fun nestedRet(f: (Int) -> (String) -> Unit) { }',
    '',
    'fun genericParam(cb: (List<Map<String, Int>>) -> Unit) { }',
    '',
    'fun nullableRet(): ((Int) -> Unit)? = null',
    '',
    'fun listFnParam(cb: List<(Int) -> Unit>) { }',
    '',
  ].join('\n'), 'utf8');
  const task = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/FnTypes.kt',
    '--out', join(data.dir, 'out-fntypes'), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  const slots = task.editPlan.files.find((item: any) => item.path.endsWith('/FnTypes.kt')).agent;
  const scaffoldOf = (name: string) => {
    const slot = slots.find((item: any) => item.symbol === name);
    assert.ok(slot !== undefined && slot.scaffold !== null, name + ' 必须有 scaffold');
    return slot.scaffold as string;
  };
  const nullable = scaffoldOf('nullableCb');
  assert.ok(nullable.includes('cb: (() => void) | null'), '可空函数类型必须映射成联合类型：' + nullable);
  const grouped = scaffoldOf('groupedCb');
  assert.ok(grouped.includes('(p0: number) => void'), '成组括号内的函数类型必须继续映射：' + grouped);
  const nested = scaffoldOf('nestedRet');
  assert.ok(nested.includes('(p0: number) => (p0: string) => void'), '嵌套返回函数类型必须逐层映射：' + nested);
  const generic = scaffoldOf('genericParam');
  assert.ok(generic.includes('(p0: Array<Map<string, number>>) => void'), '函数类型实参里的嵌套泛型必须映射：' + generic);
  assert.ok(scaffoldOf('nullableRet').includes('((p0: number) => void) | null'), '可空返回函数类型必须映射');
  const listFn = scaffoldOf('listFnParam');
  assert.ok(listFn.includes('Array<(p0: number) => void>'), '容器实参位置的函数类型必须映射：' + listFn);
  for (const slot of slots) {
    if (slot.scaffold === null) continue;
    assert.ok(!slot.scaffold.includes('->'), slot.symbol + ' 的壳不得残留裸 ->：' + slot.scaffold);
  }
});

test('P3-D2：接收者函数类型映射为显式 receiver 首参，Unit 形参折叠且提示可诊断', (t) => {
  const data = fixture(t);
  const pkg = join(data.root, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'FnReceiver.kt'), [
    'package com.acme',
    '',
    'fun receiverCb(block: String.() -> Unit) { }',
    '',
    'fun receiverArg(block: Int.(String) -> Boolean) { }',
    '',
    'fun receiverNested(block: (String.() -> Unit) -> Unit) { }',
    '',
    'fun unitCb(cb: (Unit) -> Unit) { }',
    '',
    'fun unitParam(cb: (Unit) -> String): String { return "" }',
    '',
  ].join('\n'), 'utf8');
  const task = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/FnReceiver.kt',
    '--out', join(data.dir, 'out-fnreceiver'), '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  const slots = task.editPlan.files.find((item: any) => item.path.endsWith('/FnReceiver.kt')).agent;
  const byName = (name: string) => slots.find((item: any) => item.symbol === name);
  const receiver = byName('receiverCb');
  assert.ok(receiver.scaffold.includes('(receiver: string) => void'), '接收者必须映射为显式首参：' + receiver.scaffold);
  assert.ok(!receiver.scaffold.includes('.() =>'), '不得生成 string.() => void 形态：' + receiver.scaffold);
  assert.ok(receiver.context.includes('带接收者的函数类型'), '接收者映射必须有可诊断提示：' + receiver.context);
  assert.ok(byName('receiverArg').scaffold.includes('(receiver: number, p0: string) => boolean'), byName('receiverArg').scaffold);
  assert.ok(byName('receiverNested').scaffold.includes('(p0: (receiver: string) => void) => void'), byName('receiverNested').scaffold);
  const unitCb = byName('unitCb');
  assert.ok(unitCb.scaffold.includes('cb: () => void'), 'Unit 形参必须折叠为空参数表：' + unitCb.scaffold);
  assert.ok(!unitCb.scaffold.includes('p0: void'), '不得生成 p0: void：' + unitCb.scaffold);
  assert.ok(unitCb.context.includes('Unit 形参'), 'Unit 折叠必须有提示：' + unitCb.context);
  const unitParam = byName('unitParam');
  assert.ok(unitParam.scaffold.includes('cb: () => string'), unitParam.scaffold);
  assert.ok(unitParam.scaffold.includes("throw new Error('TODO(C5)')"), '非 void 壳必须有终止语句');
});

test('P3-D3：高阶函数/lambda 位置的类型推断提示落到 agentSlot.context 并渲染进 prompt', (t) => {
  const data = fixture(t);
  const pkg = join(data.root, 'src/main/java/com/acme');
  writeFileSync(join(pkg, 'FnHints.kt'), [
    'package com.acme',
    '',
    'fun hof(list: List<Int>, mapper: (Int) -> String): List<String> { return list.map(mapper) }',
    '',
    'fun higher(cb: ((Int) -> String) -> Unit) { }',
    '',
    'fun nullableCb(cb: (() -> Unit)?) { }',
    '',
    'fun plain(x: Int): Int { return x }',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(data.dir, 'out-fnhints');
  const task = jsonOf(run(['--root', data.root, '--entry', 'src/main/java/com/acme/FnHints.kt',
    '--out', outDir, '--golden', data.golden, '--harmony-project', data.harmony, '--json']));
  const slots = task.editPlan.files.find((item: any) => item.path.endsWith('/FnHints.kt')).agent;
  const byName = (name: string) => slots.find((item: any) => item.symbol === name);
  const hof = byName('hof');
  assert.ok(hof.context.includes('| fn-type: '), '函数类型槽必须带 fn-type 提示：' + hof.context);
  assert.ok(hof.context.includes('ArkTS 不推断 lambda 形参类型'), 'lambda 推断提示缺失：' + hof.context);
  const higher = byName('higher');
  assert.ok(higher.context.includes('高阶函数：'), '嵌套函数类型必须给高阶提示：' + higher.context);
  assert.ok(byName('nullableCb').context.includes('可空函数类型'), '可空函数类型提示缺失');
  assert.ok(!byName('plain').context.includes('| fn-type: '), '无函数类型的槽不得加提示：' + byName('plain').context);
  const prompt = readFileSync(join(outDir, 'prompt.md'), 'utf8');
  assert.ok(prompt.includes('ArkTS 不推断 lambda 形参类型'), 'prompt.md 必须渲染函数类型提示');
});

// 2026-11-22 第三代基线（映射表 58→131 条、规则 sha 3df14749，随 rules 侧 4 条「可移除：」注解一并生效）：
// Gen1 363 / 15,798 / 365（映射 114 条、槽位判定尚未修）
// Gen2 364 / 15,841 / 366 —— 变更一「槽位判定不再只看有没有映射」：kind=architecture 只给设计方向、
//   manual-only/kind=none 必须人工，二者不再算「import 已解决」（新增 1 个 imports 槽：CastCapsuleStyle.kt
//   的 SerializedName；architecture 命中并回已有槽）。
// Gen3 364 / 15,758 / 366 —— 变更二「imports 槽 lineCount 由起止跨度改为实际 import 行数」：
//   跨度虚高 83 行（BookHelp 65→10、GsonExtensions 23→5、UmdUtils 10→8 等）。
// C1 保持 19、auto 保持 108：编译期注解（含映射 note 标「可移除：」的）继续自动删 import，不因「查到了映射」退化成人工点；
// 新增的 Keep/StringRes/ColorInt/SuppressLint 四条不影响本闭包数字（StringRes/ColorInt/SuppressLint 零命中，Keep 仍走 C1）。
test('真实 BookHelp 闭包（185 文件）：C1/C4/C3/C2/C5 后 364 agentSlots 全唯一，两次运行逐字节相同', { skip: !existsSync('/mnt/d/Project/legado-with-MD3/.refs/closure-bookhelp') }, (t) => {
  const outDir = mkdtempSync(join(tmpdir(), 'arkts-b16-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const args = ['--closure', '/mnt/d/Project/legado-with-MD3/.refs/closure-bookhelp',
    '--out', outDir, '--rules', REPO_RULES, '--json'];
  const first = run(args);
  assert.equal(first.status, 0, first.stderr);
  const task = JSON.parse(first.stdout);
  assert.equal(task.summary.files, 185);
  assert.equal(task.summary.auto, 108);
  assert.equal(task.editPlan.counts.agentSlots, 364);
  assert.equal(task.editPlan.counts.blocked, 0, 'blocked 不得增加');
  assert.equal(task.editPlan.counts.agentLines, 15758);
  assert.equal(task.editPlan.batch.slotIds.length, 364);
  assert.equal(new Set(task.editPlan.batch.slotIds).size, 364, '真实闭包 slotIds 必须 364 唯一');
  assert.equal(task.manualPoints.length, 366);
  const templates = task.editPlan.files.flatMap((file: any) => file.auto.map((action: any) => action.template));
  assert.equal(templates.filter((name: string) => name === 'data-class').length, 47, 'C2 data-class 47 槽');
  assert.equal(templates.filter((name: string) => name === 'object-const').length, 13, 'C3 13 槽不变');
  assert.equal(templates.filter((name: string) => name === 'import-annotation').length, 19, 'C1 19 槽不变');
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('data-class-residual: ')), '需列 .copy/componentN residual');
  const realSlots = task.editPlan.files.flatMap((file: any) => file.agent);
  const scaffolded = realSlots.filter((slot: any) => slot.scaffold !== null);
  assert.equal(scaffolded.length, 284, 'C5 bounded scaffold 284 槽（class 132 + object 56 + fun 96）');
  const nullSlots = realSlots.filter((slot: any) => slot.scaffold === null);
  assert.equal(nullSlots.length, 80, 'imports 50 / interface 10 / enum 7 / val 13 不生成壳');
  const nullByKind: Record<string, number> = {};
  for (const slot of nullSlots) nullByKind[slot.kind] = (nullByKind[slot.kind] || 0) + 1;
  assert.deepEqual(nullByKind, { imports: 50, interface: 10, enum: 7, val: 13 }, 'null 槽分布：architecture/manual-only 不再算已解决后 imports 槽回到 50（新增 1 个 manual-only 槽）');
  for (const slot of scaffolded) assert.ok(slot.scaffold.includes('TODO(C5)'), slot.id);
  // P3-D3：只断言壳存在不够，非 void 的 export 壳必须有终止语句（删掉 throw/return 时本用例必须红）
  const exportShells = scaffolded.filter((slot: any) => String(slot.scaffold).startsWith('export function'));
  assert.ok(exportShells.length > 0, '真实闭包必须有可编译壳');
  for (const slot of exportShells) {
    const head = String(slot.scaffold).split('\n')[0];
    const isVoid = /:\s*void\s*\{\s*$/.test(head) || !/\)\s*:/.test(head);
    assert.ok(isVoid || /throw\s+new\s+Error\(|return\b/.test(slot.scaffold),
      '非 void export 壳必须有 throw/return 终止语句：' + slot.symbol);
  }
  const epilogue = realSlots.find((slot: any) => slot.kind === 'fun' && !slot.signature.includes('.'));
  assert.ok(epilogue && epilogue.scaffold.startsWith('export function '), '普通 fun 生成签名壳');
  const firstJson = readFileSync(join(outDir, 'transcription-task.json'), 'utf8');
  const firstPrompt = readFileSync(join(outDir, 'prompt.md'), 'utf8');
  const second = run(args);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(join(outDir, 'transcription-task.json'), 'utf8'), firstJson);
  assert.equal(readFileSync(join(outDir, 'prompt.md'), 'utf8'), firstPrompt);
  assert.equal(second.stdout, first.stdout);
});

// ---------------------------------------------------------------------------
// 消费者域：android-equivalence schema 2 契约（kind / automation / deprecated / method 匹配）
// ---------------------------------------------------------------------------

interface MappingFixture {
  dir: string;
  root: string;
  entry: string;
  golden: string;
  harmony: string;
  rules: string;
}

function equivalenceDoc(mappings: unknown[], manualRules: unknown[] = []): unknown {
  return {
    schema: 2,
    source: 'api-mapping.md',
    sourceSha256: '0'.repeat(64),
    mappings,
    manualRules,
  };
}

function mappingFixture(t: { after(fn: () => void): void }, sources: Record<string, string[]>, equivalence: unknown): MappingFixture {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-transcribe-mapping-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'proj');
  const files = Object.keys(sources);
  for (const rel of files) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, sources[rel].join('\n') + '\n', 'utf8');
  }
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'android-equivalence.json'), JSON.stringify(equivalence, null, 2) + '\n', 'utf8');
  writeFileSync(join(rules, 'arkts-rules.json'), JSON.stringify({ schema: 1, rules: [] }) + '\n', 'utf8');
  const golden = join(dir, 'golden.json');
  writeFileSync(golden, JSON.stringify([{ scenario: 's1', pages: [{ text: 'a' }] }]) + '\n', 'utf8');
  const harmony = join(dir, 'harmony');
  mkdirSync(harmony, { recursive: true });
  return { dir, root, entry: files[0], golden, harmony, rules };
}

function runWithRules(data: MappingFixture): any {
  const outDir = join(data.dir, 'out');
  return jsonOf(run(['--root', data.root, '--entry', data.entry, '--out', outDir,
    '--golden', data.golden, '--fidelity-key', 'slice-map', '--harmony-project', data.harmony,
    '--rules', data.rules, '--json']));
}

function apiHit(task: any, api: string): any {
  return task.androidApis.find((item: any) => item.api === api) ?? null;
}

test('mappings：automation=manual-only 与 kind=none 不进 mapped，统一记 manual', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/Prefs.kt': [
      'package com.acme',
      '',
      'import android.content.SharedPreferences',
      'import android.content.ContentProvider',
      'import android.util.Log',
      '',
      'class Prefs {',
      '    fun read(prefs: SharedPreferences): String = "x"',
      '}',
    ],
  }, equivalenceDoc([
    { android: 'SharedPreferences', harmony: 'preferences.getPreferences', kind: 'symbol', automation: 'manual-only', note: '需手工建 preferences', source: 'api-mapping.md#数据', deprecated: false },
    { android: 'ContentProvider', harmony: '', kind: 'none', automation: 'manual-only', note: '', source: 'api-mapping.md#数据', deprecated: false },
    { android: 'Log', harmony: 'hilog', kind: 'symbol', automation: 'inferred', note: '', source: 'api-mapping.md#其他', deprecated: false },
  ], [
    { android: 'ContentProvider', reason: '无直接对应，需 picker + 沙箱复制', source: 'api-mapping.md#数据' },
  ]));
  const task = runWithRules(data);
  assert.equal(task.summary.androidApis, 3);
  const prefs = apiHit(task, 'android.content.SharedPreferences');
  assert.ok(prefs, 'SharedPreferences 必须有命中');
  assert.equal(prefs.status, 'manual', 'manual-only 不得记为 mapped');
  assert.equal(prefs.automation, 'manual-only');
  assert.equal(prefs.kind, 'symbol');
  assert.equal(prefs.harmony, 'preferences.getPreferences', '人工条目仍保留参考实现');
  assert.ok(prefs.note.includes('需手工建 preferences'));

  const provider = apiHit(task, 'android.content.ContentProvider');
  assert.ok(provider, 'kind=none 必须有命中');
  assert.equal(provider.status, 'manual', 'kind=none 必须进人工类别');
  assert.equal(provider.kind, 'none');
  assert.equal(provider.automation, 'manual-only');
  assert.equal(provider.harmony, null, 'kind=none 不得给出 harmony');
  assert.ok(provider.note.includes('picker + 沙箱复制'), 'manualRules 的 reason 必须带出');

  const log = apiHit(task, 'android.util.Log');
  assert.ok(log);
  assert.equal(log.status, 'mapped');
  assert.equal(log.automation, 'inferred');
  assert.ok(!task.androidApis.some((item: any) => item.status === 'manual' && item.api === 'android.util.Log'));
});

test('mappings：manualRules 单独登记（mappings 漏 kind=none）也进 manual', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/P.kt': [
      'package com.acme',
      '',
      'import android.content.ContentProvider',
      'import android.util.Log',
      '',
      'class P {}',
    ],
  }, equivalenceDoc([
    { android: 'Log', harmony: 'hilog', kind: 'symbol', automation: 'measured', note: '', source: 'api-mapping.md#其他', deprecated: false },
  ], [
    { android: 'ContentProvider', reason: '无直接对应', source: 'api-mapping.md#数据' },
  ]));
  const task = runWithRules(data);
  const provider = apiHit(task, 'android.content.ContentProvider');
  assert.ok(provider);
  assert.equal(provider.status, 'manual');
  assert.equal(provider.automation, 'manual-only');
  assert.equal(provider.note.includes('无直接对应'), true);
});

test('mappings：kind=architecture 只给设计方向，import 槽保留人工点（不能被算成已解决）', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/Arch.kt': [
      'package com.acme',
      '',
      'import androidx.room.PrimaryKey',
      '',
      'class ArchRow {',
      '    fun id(): Int = 1',
      '}',
    ],
  }, equivalenceDoc([
    { android: 'androidx.room.PrimaryKey', harmony: 'CREATE TABLE DDL', kind: 'architecture', automation: 'inferred', note: '建表 SQL 写 ID INTEGER PRIMARY KEY', source: 'api-mapping.md#数据', deprecated: false },
  ]));
  const task = runWithRules(data);
  const primaryKey = apiHit(task, 'androidx.room.PrimaryKey');
  assert.ok(primaryKey);
  assert.equal(primaryKey.status, 'manual', 'architecture 不得记为 mapped（只给设计方向）');
  const file = task.editPlan.files.find((item: any) => item.path.endsWith('/Arch.kt'));
  const slot = file.agent.find((item: any) => item.kind === 'imports');
  assert.ok(slot, 'architecture import 必须保留 imports 人工槽');
  assert.ok(slot.apis.includes('androidx.room.PrimaryKey'));
  assert.match(slot.context, /有对应方向但需人工改写/, '人工槽必须说明「有对应方向但需人工改写」：' + slot.context);
  assert.ok(task.manualPoints.some((point: any) => point.slotId === slot.id), 'imports 槽必须计入 manualPoints');
  assert.ok(!file.auto.some((action: any) => action.template === 'import-annotation'), 'architecture 不得走自动删除');
});

test('imports 槽 lineCount：按实际 import 行数计，不按起止跨度', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/Precise.kt': [
      'package com.acme',
      '',
      'import androidx.annotation.Keep',
      '',
      '// 中间隔了注释与空行',
      '',
      '',
      'import java.util.Locale',
      '',
      'class Precise {',
      '    fun locale(): Locale = Locale.getDefault()',
      '}',
    ],
  }, equivalenceDoc([]));
  const task = runWithRules(data);
  const file = task.editPlan.files.find((item: any) => item.path.endsWith('/Precise.kt'));
  const slot = file.agent.find((item: any) => item.kind === 'imports');
  assert.ok(slot, '未收录 import 必须保留 imports 槽');
  assert.equal(slot.apis.length, 2, '槽内应列出 Keep（可移除注解）与 Locale');
  assert.equal(slot.line, 3);
  assert.equal(slot.endLine, 8);
  assert.equal(slot.lineCount, 2, 'lineCount 必须是 2 行 import，而不是 3-8 的 6 行跨度');
  assert.equal(slot.endLine - slot.line + 1, 6, '端点仍保留跨度，便于定位');
});

test('C1 补充：映射 note 标「可移除」的编译期注解仍自动删 import（不靠「查不到映射」）', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/Ann2.kt': [
      'package com.acme',
      '',
      'import androidx.annotation.Keep',
      'import androidx.annotation.StringRes',
      '',
      'class Ann2 {',
      '    fun id(): Int = 1',
      '}',
    ],
  }, equivalenceDoc([
    { android: 'androidx.annotation.Keep', harmony: '', kind: 'none', automation: 'manual-only', note: '', source: 'api-mapping.md#无对应（manual）', deprecated: false },
    { android: 'androidx.annotation.StringRes', harmony: '', kind: 'none', automation: 'manual-only', note: '', source: 'api-mapping.md#无对应（manual）', deprecated: false },
  ], [
    { android: 'androidx.annotation.Keep', reason: '可移除：ProGuard 保活语义在 ArkTS 侧无对应，直接删 import 即可', source: 'api-mapping.md#无对应（manual）' },
    { android: 'androidx.annotation.StringRes', reason: '可移除：资源注解编译期展开，无 ArkTS 对应，直接删 import 即可', source: 'api-mapping.md#无对应（manual）' },
  ]));
  const task = runWithRules(data);
  assert.equal(apiHit(task, 'androidx.annotation.Keep').status, 'manual', '映射本身仍是 manual（匹配不等于自动替换）');
  assert.equal(apiHit(task, 'androidx.annotation.StringRes').status, 'manual');
  const file = task.editPlan.files.find((item: any) => item.path.endsWith('/Ann2.kt'));
  const action = file.auto.find((item: any) => item.template === 'import-annotation');
  assert.ok(action, '「可移除」注解必须走 C1 自动删除（StringRes 不在 allowlist，只能靠 note 标记命中）');
  assert.ok(action.target.includes('androidx.annotation.Keep') && action.target.includes('androidx.annotation.StringRes'), action.target);
  assert.ok(!file.agent.some((item: any) => item.kind === 'imports'), '纯可移除注解不应留 imports 槽');
});

test('C1 补充：manual-only 注解未标「可移除」→ 保留 imports 人工点，不自动删', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/EntityRow.kt': [
      'package com.acme',
      '',
      'import androidx.room.Entity',
      '',
      'class EntityRow {',
      '    fun id(): Int = 1',
      '}',
    ],
  }, equivalenceDoc([
    { android: 'androidx.room.Entity', harmony: '', kind: 'none', automation: 'manual-only', note: '', source: 'api-mapping.md#无对应（manual）', deprecated: false },
  ], [
    { android: 'androidx.room.Entity', reason: '需人工设计 DDL：实体字段类型/索引仍需人工核对', source: 'api-mapping.md#无对应（manual）' },
  ]));
  const task = runWithRules(data);
  assert.equal(apiHit(task, 'androidx.room.Entity').status, 'manual');
  const file = task.editPlan.files.find((item: any) => item.path.endsWith('/EntityRow.kt'));
  const slot = file.agent.find((item: any) => item.kind === 'imports');
  assert.ok(slot, '未标「可移除」的 manual-only 注解必须保留人工槽');
  assert.ok(slot.apis.includes('androidx.room.Entity'));
  assert.match(slot.context, /有对应方向但需人工改写/, slot.context);
  assert.ok(!file.auto.some((action: any) => action.template === 'import-annotation'), '未标「可移除」不得自动删除');
});

test('mappings：kind=method 的方法级条目按调用形态命中', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/Decoder.kt': [
      'package com.acme',
      '',
      'import java.nio.charset.Charset',
      '',
      'class Decoder {',
      '    fun name(): String = Charset.forName("GBK").name()',
      '}',
    ],
  }, equivalenceDoc([
    { android: 'Charset.forName("GBK")', harmony: "util.TextDecoder.create('gbk')", kind: 'method', automation: 'measured', note: '入参是 Uint8Array', source: 'api-mapping.md#文件与解析', deprecated: false },
  ]));
  const task = runWithRules(data);
  const call = apiHit(task, 'Charset.forName("GBK")');
  assert.ok(call, '方法级条目必须按调用形态命中，而不是按 import 匹配');
  assert.equal(call.status, 'mapped');
  assert.equal(call.kind, 'method');
  assert.equal(call.automation, 'measured');
  assert.equal(call.line, 6, '命中的是调用行');
  assert.ok(call.note.includes('Uint8Array'));

  const charsetImport = apiHit(task, 'java.nio.charset.Charset');
  assert.ok(charsetImport, 'JDK import 仍单独记一条');
  assert.equal(charsetImport.status, 'unmapped', '方法级条目不抢 import 的映射');
});

test('mappings：deprecated 条目有可辨识标记（JSON 字段 + prompt 正文）', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/L.kt': [
      'package com.acme',
      '',
      'import android.util.Log',
      '',
      'class L {',
      '    fun d() { Log.d("x", "y") }',
      '}',
    ],
  }, equivalenceDoc([
    { android: 'Log', harmony: 'hilog', kind: 'symbol', automation: 'measured', note: '', source: 'api-mapping.md#其他', deprecated: true },
  ]));
  const task = runWithRules(data);
  const log = apiHit(task, 'android.util.Log');
  assert.ok(log);
  assert.equal(log.deprecated, true);
  assert.equal(log.status, 'mapped');
  assert.ok(log.note.includes('deprecated'), 'note 必须带 deprecated 标记');
  const prompt = readFileSync(join(data.dir, 'out', 'prompt.md'), 'utf8');
  assert.ok(prompt.includes('android.util.Log'));
  assert.ok(prompt.includes('deprecated'), 'prompt 正文必须能看出该映射已废弃');
});

test('mappings：匹配优先级 exact > path > simpleName', (t) => {
  const sources = {
    'src/main/java/com/acme/Use.kt': [
      'package com.acme',
      '',
      'import androidx.example.Target',
      '',
      'class Use {',
      '    fun f(t: Target) {}',
      '}',
    ],
  };
  const exactRow = { android: 'androidx.example.Target', harmony: 'exactTarget', kind: 'symbol', automation: 'measured', note: '', source: 'api-mapping.md#x', deprecated: false };
  const pathRow = { android: 'example.Target', harmony: 'pathTarget', kind: 'symbol', automation: 'measured', note: '', source: 'api-mapping.md#x', deprecated: false };
  const simpleRow = { android: 'Target', harmony: 'simpleTarget', kind: 'symbol', automation: 'measured', note: '', source: 'api-mapping.md#x', deprecated: false };

  const all = runWithRules(mappingFixture(t, sources, equivalenceDoc([exactRow, pathRow, simpleRow])));
  assert.equal(apiHit(all, 'androidx.example.Target').harmony, 'exactTarget', 'exact 必须优先');

  const noExact = runWithRules(mappingFixture(t, sources, equivalenceDoc([pathRow, simpleRow])));
  assert.equal(apiHit(noExact, 'androidx.example.Target').harmony, 'pathTarget', 'path 优先于 simpleName');

  const simpleOnly = runWithRules(mappingFixture(t, sources, equivalenceDoc([simpleRow])));
  assert.equal(apiHit(simpleOnly, 'androidx.example.Target').harmony, 'simpleTarget', '只剩 simpleName 时才退到 simple');
});

test('mappings：非法 regex 条目降级为不匹配并在 warnings 中可诊断', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/R.kt': [
      'package com.acme',
      '',
      'import android.util.Log',
      '',
      'class R {}',
    ],
  }, equivalenceDoc([
    { android: 'Log', harmony: 'hilog', kind: 'symbol', automation: 'measured', note: '', source: 'api-mapping.md#其他', deprecated: false },
    { android: '[unclosed', harmony: 'x', kind: 'method', automation: 'inferred', note: '', source: 'manual', deprecated: false, match: 'regex' },
  ]));
  const task = runWithRules(data);
  assert.ok(task.warnings.some((warning: string) => warning.startsWith('android-mapping-regex-invalid：')), '非法正则必须留可诊断 warning');
  assert.ok(!task.androidApis.some((item: any) => item.api === '[unclosed'), '非法正则不得产生命中');
  assert.equal(apiHit(task, 'android.util.Log').status, 'mapped', '坏条目不能拖垮其余映射');
});

test('mappings：md 被改而 JSON 未重新生成 → android-mapping-stale 告警且不抛异常', (t) => {
  const row = { android: 'Log', harmony: 'hilog', kind: 'symbol', automation: 'measured', note: '', source: 'api-mapping.md#其他', deprecated: false };
  const source = {
    'src/main/java/com/acme/R.kt': ['package com.acme', '', 'import android.util.Log', '', 'class R {}'],
  };
  const data = mappingFixture(t, source, equivalenceDoc([row]));
  writeFileSync(join(data.rules, 'api-mapping.md'), '# Android → ArkTS API 映射\n', 'utf8');
  const task = runWithRules(data);
  const stale = task.warnings.filter((warning: string) => warning.startsWith('android-mapping-stale：'));
  assert.equal(stale.length, 1, '必须留一条可诊断的 stale 告警：' + JSON.stringify(task.warnings));
  assert.match(stale[0], /api-mapping\.md/);
  assert.match(stale[0], /--refresh/);
  assert.equal(apiHit(task, 'android.util.Log').status, 'mapped', '过期规则不得拖垮转写');

  // md 缺失时静默跳过（旧部署只装 JSON）
  const noMd = mappingFixture(t, source, equivalenceDoc([row]));
  const quiet = runWithRules(noMd);
  assert.equal(quiet.warnings.some((warning: string) => warning.startsWith('android-mapping-stale：')), false, 'md 缺失时不告警');
});

test('mappings：未知 kind 按 symbol 兜底且留 android-mapping-kind-invalid 告警（含原始值）', (t) => {
  const data = mappingFixture(t, {
    'src/main/java/com/acme/K.kt': [
      'package com.acme',
      '',
      'import android.util.Log',
      '',
      'class K {',
      '    fun d() { Log.d("x", "y") }',
      '}',
    ],
  }, equivalenceDoc([
    { android: 'Log', harmony: 'hilog', kind: 'symbol2', automation: 'measured', note: '', source: 'api-mapping.md#其他', deprecated: false },
  ]));
  const task = runWithRules(data);
  const log = apiHit(task, 'android.util.Log');
  assert.ok(log, '未知 kind 不能让该映射丢命中');
  assert.equal(log.status, 'mapped', '未知 kind 按 symbol 兜底：不抛异常、仍参与匹配');
  const invalid = task.warnings.filter((warning: string) => warning.startsWith('android-mapping-kind-invalid：'));
  assert.equal(invalid.length, 1, '未知 kind 必须留一条可诊断 warning：' + JSON.stringify(task.warnings));
  assert.match(invalid[0], /symbol2/, 'warning 必须含原始非法值');
});

