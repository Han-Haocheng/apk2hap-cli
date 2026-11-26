import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * cli/ai-touch.ts 契约测试：
 * 四类报告齐全的聚合、部分/缺失/空输入、确定性、--json/--md/--out、错误码。
 * 只读报告 JSON；不读源码正文；零 AI/零网络。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(repoRoot, 'cli', 'ai-touch.ts');
const NL = String.fromCharCode(10);

interface TestHooks {
  after(fn: () => void): void;
}

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-ai-touch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + NL, 'utf8');
}

function makeInputs(t: TestHooks): { dir: string; transcription: string; deps: string; resource: string; ui: string; out: string } {
  const dir = makeTmp(t);
  const transcription = join(dir, 'transcription-task.json');
  writeJson(transcription, {
    tool: 'transcribe-pack',
    module: 'core',
    summary: {
      autoLines: 10,
      agentLines: 20,
      blockedLines: 2,
      agentSlots: 3,
      manualPoints: 4,
      files: 2,
    },
    manualPoints: [{ id: 'mp-1' }, { id: 'mp-2' }, { id: 'mp-3' }, { id: 'mp-4' }],
    tokenBudget: { totalTokens: 5000 },
  });
  const deps = join(dir, 'dependency-worklist.json');
  writeJson(deps, {
    tool: 'dependency-advisor',
    module: 'core',
    dependencies: [
      { id: 'a', status: 'auto', blocked: false, usage: { usageLines: 100 } },
      { id: 'b', status: 'manual', blocked: false, usage: { usageLines: 200 } },
      { id: 'c', status: 'partial', blocked: false, usage: { usageLines: 50 } },
      { id: 'd', status: 'none', blocked: false, usage: { usageLines: 30 } },
      { id: 'e', status: 'manual', blocked: true, usage: { usageLines: 7 } },
    ],
  });
  const resource = join(dir, 'resource-map.json');
  writeJson(resource, {
    tool: 'resource-map',
    module: 'core',
    manual: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
    agentActions: [{ id: 'x' }, { id: 'y' }],
    summary: { strings: 12, colors: 3, drawables: 2, layouts: 1 },
  });
  const ui = join(dir, 'ui-mapping.json');
  writeJson(ui, {
    tool: 'ui-skeleton',
    module: 'core',
    autoLines: 40,
    agentSlotLines: 3,
    stubLines: 4,
    compileFixLinesEstimate: 2,
    agentSlots: [{ id: 's1' }, { id: 's2' }],
    manualPoints: ['p1', 'p2', 'p3'],
    components: [{ id: 1 }, { id: 2 }],
    unmapped: [{ id: 1 }],
  });
  return { dir, transcription, deps, resource, ui, out: join(dir, 'out') };
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runTouch(args: string[], cwd: string): RunResult {
  const res = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: 'utf8', timeout: 120000 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function parse(text: string): Record<string, any> {
  return JSON.parse(text) as Record<string, any>;
}

function baseArgs(inputs: ReturnType<typeof makeInputs>): string[] {
  return [
    '--transcription', inputs.transcription,
    '--deps', inputs.deps,
    '--resource', inputs.resource,
    '--ui', inputs.ui,
  ];
}

test('四类来源齐全：行数/槽位/batches/calls/tokens 聚合正确，按来源汇总', (t) => {
  const inputs = makeInputs(t);
  const res = runTouch([...baseArgs(inputs), '--json'], inputs.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = parse(res.stdout);
  assert.equal(report.tool, 'ai-touch');
  assert.equal(report.deterministicLines, 150);
  assert.equal(report.agentLines, 316);
  assert.equal(report.blockedLines, 9);
  assert.equal(report.agentSlotCount, 18);
  assert.equal(report.aiBatches, 4);
  assert.equal(report.aiCallsEstimate, 4);
  assert.equal(report.tokensEstimate, 5000 + (280 * 8 + 1200) + (7 * 8 + 1200) + (9 * 8 + 1200));
  assert.deepEqual(report.bySource.map((item: any) => item.source), ['transcription', 'dependencies', 'resource', 'ui']);
  const deps = report.bySource.find((item: any) => item.source === 'dependencies').metrics;
  assert.equal(deps.deterministicLines, 100);
  assert.equal(deps.agentLines, 280);
  assert.equal(deps.blockedLines, 7);
  assert.equal(deps.agentSlotCount, 3);
  assert.equal(report.byModule.length, 1);
  assert.equal(report.byModule[0].module, 'core');
  assert.equal(report.byModule[0].metrics.agentLines, 316);
  assert.equal(report.records.length, 4);
  const depRecord = report.records.find((record: any) => record.source === 'dependencies');
  assert.deepEqual(depRecord.details, { dependencies: 5, auto: 1, partial: 1, manual: 2, none: 1, blocked: 1 });
  assert.equal(report.warnings.length, 0);
});

test('部分/缺失/空输入：warning 不编造；缺文件仍 exit 0', (t) => {
  const inputs = makeInputs(t);
  const partial = runTouch(['--transcription', inputs.transcription, '--json'], inputs.dir);
  assert.equal(partial.code, 0, partial.stdout + partial.stderr);
  const report = parse(partial.stdout);
  assert.equal(report.deterministicLines, 10);
  assert.equal(report.agentLines, 20);
  assert.equal(report.blockedLines, 2);
  assert.equal(report.agentSlotCount, 3);
  assert.equal(report.aiBatches, 1);
  assert.equal(report.aiCallsEstimate, 1);
  assert.ok(report.warnings.some((warning: string) => warning.includes('--deps')));
  assert.ok(report.warnings.some((warning: string) => warning.includes('--resource')));
  assert.ok(report.warnings.some((warning: string) => warning.includes('--ui')));

  const missing = runTouch(['--ui', join(inputs.dir, 'nope.json'), '--json'], inputs.dir);
  assert.equal(missing.code, 0, missing.stdout + missing.stderr);
  const missingReport = parse(missing.stdout);
  assert.equal(missingReport.aiBatches, 0);
  assert.ok(missingReport.warnings.some((warning: string) => warning.includes('输入不存在')));

  const empty = runTouch(['--json'], inputs.dir);
  assert.equal(empty.code, 0);
  const emptyReport = parse(empty.stdout);
  assert.equal(emptyReport.deterministicLines, 0);
  assert.equal(emptyReport.agentLines, 0);
  assert.equal(emptyReport.aiBatches, 0);
  assert.equal(emptyReport.bySource.length, 0);
});

test('确定性：flag 顺序不同输出逐字节相同；无时间戳', (t) => {
  const inputs = makeInputs(t);
  const a = runTouch([...baseArgs(inputs), '--json'], inputs.dir).stdout;
  const reversed = [
    '--ui', inputs.ui,
    '--resource', inputs.resource,
    '--deps', inputs.deps,
    '--transcription', inputs.transcription,
    '--json',
  ];
  const b = runTouch(reversed, inputs.dir).stdout;
  assert.equal(a, b);
  assert.doesNotMatch(a, /timestamp|generatedAt|durationMs/);
});

test('--out 写 ai-touch.json/md；--md 摘要含来源表；与 stdout 一致', (t) => {
  const inputs = makeInputs(t);
  const res = runTouch([...baseArgs(inputs), '--out', 'out', '--json'], inputs.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.ok(existsSync(join(inputs.out, 'ai-touch.json')));
  assert.ok(existsSync(join(inputs.out, 'ai-touch.md')));
  assert.deepEqual(parse(readFileSync(join(inputs.out, 'ai-touch.json'), 'utf8')), parse(res.stdout));
  const md = readFileSync(join(inputs.out, 'ai-touch.md'), 'utf8');
  assert.match(md, /## 按来源/);
  assert.match(md, /deterministicLines/);
  assert.match(md, /tokensEstimate/);
  assert.doesNotMatch(md, /timestamp|generatedAt/);
  const mdStdout = runTouch([...baseArgs(inputs), '--md'], inputs.dir);
  assert.equal(mdStdout.code, 0);
  assert.match(mdStdout.stdout, /AI-touch 度量/);
});

test('非法参数/坏 JSON/非对象 JSON：exit 2 或 1', (t) => {
  const inputs = makeInputs(t);
  assert.equal(runTouch(['--bogus'], inputs.dir).code, 2);
  assert.equal(runTouch(['--transcription'], inputs.dir).code, 2);
  assert.equal(runTouch(['positional'], inputs.dir).code, 2);

  const bad = join(inputs.dir, 'bad.json');
  writeFileSync(bad, '{', 'utf8');
  const badRun = runTouch(['--transcription', bad], inputs.dir);
  assert.equal(badRun.code, 1, badRun.stdout + badRun.stderr);
  assert.match(badRun.stderr, /解析/);

  const arrayJson = join(inputs.dir, 'array.json');
  writeFileSync(arrayJson, '[]', 'utf8');
  const arrayRun = runTouch(['--ui', arrayJson], inputs.dir);
  assert.equal(arrayRun.code, 1, arrayRun.stdout + arrayRun.stderr);
  assert.match(arrayRun.stderr, /顶层必须是对象/);
});

test('UI 缺 autoLines / resource 缺 manual 时 warning 且不编造', (t) => {
  const dir = makeTmp(t);
  const ui = join(dir, 'ui.json');
  writeJson(ui, { tool: 'ui-skeleton', manualPoints: ['a'] });
  const resource = join(dir, 'resource.json');
  writeJson(resource, { tool: 'resource-map', summary: { strings: 3 } });
  const res = runTouch(['--ui', ui, '--resource', resource, '--json'], dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = parse(res.stdout);
  assert.equal(report.deterministicLines, 0);
  assert.equal(report.agentLines, 0);
  assert.ok(report.warnings.some((warning: string) => warning.includes('ui mapping 缺 autoLines')));
  assert.ok(report.warnings.some((warning: string) => warning.includes('resource 报告缺 manual/agentActions')));
});

test('可重复输入：两个 transcription 按模块分组并累加', (t) => {
  const inputs = makeInputs(t);
  const second = join(inputs.dir, 'transcription-feature.json');
  writeJson(second, {
    tool: 'transcribe-pack',
    module: 'feature',
    summary: { autoLines: 5, agentLines: 7, blockedLines: 1, agentSlots: 2, files: 1 },
    manualPoints: [],
  });
  const res = runTouch(['--transcription', inputs.transcription, '--transcription', second, '--json'], inputs.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = parse(res.stdout);
  assert.equal(report.deterministicLines, 15);
  assert.equal(report.agentLines, 27);
  assert.equal(report.blockedLines, 3);
  assert.equal(report.agentSlotCount, 5);
  assert.equal(report.aiBatches, 2);
  assert.equal(report.aiCallsEstimate, 2);
  assert.equal(report.bySource[0].inputs, 2);
  assert.deepEqual(report.byModule.map((item: any) => item.module), ['core', 'feature']);
});
