import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * cli/progress.ts 契约测试：
 * 三张表（perModule / perPackage / perCase）+ pairing + unavailable；
 * 只 join 已有产物（不扫源码）；fail-closed 配对；逐行单位口径；全缺 exit 0。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(repoRoot, 'cli', 'progress.ts');
const NL = String.fromCharCode(10);

interface TestHooks {
  after(fn: () => void): void;
}

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-progress-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + NL, 'utf8');
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], cwd: string): RunResult {
  const res = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: 'utf8', timeout: 120000 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function runJson(args: string[], cwd: string): Record<string, any> {
  const res = run([...args, '--json'], cwd);
  assert.equal(res.code, 0, 'exit 0，实际 ' + res.code + '；stderr=' + res.stderr);
  return JSON.parse(res.stdout) as Record<string, any>;
}

// ---------------------------------------------------------------------------
// 夹具：analyze / pack / case 三类产物
// ---------------------------------------------------------------------------

interface AnalyzeModuleFixture {
  pkg: string;
  files: number;
  loc: number;
  couplingPct: number;
}

function defaultAnalyzeModules(): AnalyzeModuleFixture[] {
  return [
    { pkg: 'core', files: 2, loc: 30, couplingPct: 50 },
    { pkg: 'legacy', files: 10, loc: 100, couplingPct: 20 },
  ];
}

function makeAnalyze(dir: string, modules: AnalyzeModuleFixture[] = defaultAnalyzeModules(), totalFiles?: number): string {
  const path = join(dir, 'analyze.json');
  const files = totalFiles ?? modules.reduce((sum, item) => sum + item.files, 0);
  const totalLoc = modules.reduce((sum, item) => sum + item.loc, 0);
  writeJson(path, {
    root: dir,
    languages: ['jvm'],
    files,
    totalLoc,
    coupledFiles: 5,
    coupledLoc: 950,
    dts: { files: 0, loc: 0 },
    dataOnly: { files: 0, loc: 0 },
    unaudited: { files: 0, loc: 0 },
    autoConvertibleLoc: 12,
    autoConvertiblePct: 8,
    verdict: 'low',
    perLanguage: [],
    topModules: modules.map((item) => ({ pkg: item.pkg, files: item.files, loc: item.loc, couplingPct: item.couplingPct })),
    largestPureFiles: [],
  });
  return path;
}

function makePack(dir: string, closureDir: string | null = null): string {
  const path = join(dir, 'transcription-task.json');
  writeJson(path, {
    schemaVersion: 1,
    tool: 'transcribe-pack',
    batchId: 'b-1',
    source: {
      mode: 'closure',
      lang: 'jvm',
      closureDir,
      root: null,
      entry: null,
      rulesDir: 'rules',
      rulesGeneratedBy: 'gen',
      sdk: null,
      harmonyProject: null,
      golden: null,
      fidelityKey: null,
    },
    summary: {
      files: 3,
      includeFiles: 2,
      blockedFiles: 1,
      symbols: 4,
      risks: 0,
      androidApis: 0,
      rules: 2,
      manualPoints: 1,
      auto: 2,
      agent: 2,
      blocked: 3,
      agentSlots: 2,
      autoLines: 10,
      agentLines: 20,
      blockedLines: 5,
      harnessFiles: 0,
      excludedFiles: 0,
    },
    files: [
      { path: 'src/core/a.ts', loc: 10, package: 'core', role: 'include', blockedReason: null, symbols: [], risks: [], androidApis: [], edit: { auto: 2, agent: 1, blocked: 0 } },
      { path: 'src/core/b.ts', loc: 20, package: 'core', role: 'include', blockedReason: null, symbols: [], risks: [], androidApis: [], edit: { auto: 0, agent: 1, blocked: 1 } },
      { path: 'src/ui/c.ts', loc: 5, package: 'ui', role: 'blocked', blockedReason: 'canvas', symbols: [], risks: [], androidApis: [], edit: { auto: 0, agent: 0, blocked: 2 } },
    ],
    harnessFiles: [],
    excludedFiles: [],
    risks: [],
    androidApis: [],
    arktsRules: [],
    golden: null,
    acceptance: [],
    manualPoints: [
      { id: 'mp-1', kind: 'agent-slot', title: 'b.ts', detail: '', files: [], symbols: [], slotId: null, rules: [], severity: 'high' },
    ],
    editPlan: {
      batch: { id: 'b-1', instruction: 'do it', slotIds: [] },
      files: [],
      counts: { auto: 2, agent: 2, blocked: 3, agentSlots: 2, autoLines: 10, agentLines: 20, blockedLines: 5 },
    },
    warnings: [],
    tokenBudget: { promptChars: 0, promptTokens: 0, taskJsonBytes: 0, taskJsonTokens: 0, agentSlotTokens: 0, totalTokens: 0 },
  });
  return path;
}

interface CaseOptions {
  golden?: boolean;
  declared?: 'match' | 'mismatch' | 'none';
  fidelity?: boolean;
  closure?: boolean;
}

function makeCase(dir: string, options: CaseOptions = {}): string {
  const golden = options.golden !== false;
  const declared = options.declared ?? 'match';
  const fidelity = options.fidelity !== false;
  const closure = options.closure !== false;
  const goldenPath = join(dir, 'golden', 'golden.json');
  if (golden) {
    writeJson(goldenPath, [
      { scenario: 's1', pages: [{ text: 'a' }, { text: 'b' }] },
      { scenario: 's2', pages: [{ text: 'c' }, { text: 'd' }] },
    ]);
  }
  if (declared !== 'none' && golden) {
    const sha = declared === 'mismatch' ? 'f'.repeat(64) : sha256File(goldenPath);
    writeJson(join(dir, 'golden', 'report.json'), { tool: 'gen-golden', goldenSha256: sha, stable: true });
  }
  if (fidelity) {
    writeJson(join(dir, 'fidelity.json'), {
      totalItems: 4,
      sameItems: 4,
      fidelityPct: 100,
      sameScenarios: 2,
      totalScenarios: 2,
      missingScenarios: 0,
      noItems: false,
      verdict: 'PASS',
      pass: true,
      details: [],
    });
  }
  if (closure) writeJson(join(dir, 'closure.json'), { closureSha256: 'a'.repeat(64), files: [] });
  return dir;
}

// ---------------------------------------------------------------------------
// 1. 三类产物齐全 → 三张表齐全；perModule 数字与输入一致
// ---------------------------------------------------------------------------

test('progress: 三类产物齐全时三张表齐全，perModule matched/unmatched 与输入一致', (t) => {
  const dir = makeTmp(t);
  const analyze = makeAnalyze(dir);
  const pack = makePack(dir);
  const caseDir = makeCase(join(dir, 'case-core'));
  const report = runJson(['--analyze', analyze, '--pack', pack, '--case', caseDir], dir);

  assert.deepEqual(Object.keys(report), ['schema', 'generatedAt', 'project', 'perModule', 'perPackage', 'perCase', 'pairing', 'unavailable']);
  assert.equal(report.schema, 1);

  const core = report.perModule.find((row: any) => row.module === 'core');
  assert.ok(core, 'perModule 应有 core');
  assert.equal(core.files, 2);
  assert.equal(core.loc, 30);
  // pack core: auto=2, agent=2, blocked=1 → slots=5, matched=2, unmatched=2, blocked=1
  assert.equal(core.slots, 5);
  assert.equal(core.matched, 2);
  assert.equal(core.unmatched, 2);
  assert.equal(core.blocked, 1);
  assert.equal(core.matchedPctBase, 'slots');
  assert.equal(core.matchedPct, 40);

  const ui = report.perModule.find((row: any) => row.module === 'ui');
  assert.equal(ui.slots, 2);
  assert.equal(ui.matched, 0);
  assert.equal(ui.unmatched, 0);
  assert.equal(ui.blocked, 2);
  assert.equal(ui.matchedPct, 0);

  assert.equal(report.perCase.length, 1);
  assert.equal(report.perCase[0].status, 'verified');
  assert.equal(report.perCase[0].entries, 2);
  assert.equal(report.perCase[0].fidelityPass, 4);
  assert.equal(report.perCase[0].fidelityTotal, 4);
  assert.equal(report.pairing.paired, 1);
  assert.deepEqual(report.pairing.staleSha, []);
  assert.deepEqual(report.pairing.unpaired, []);
});

// ---------------------------------------------------------------------------
// 2. sha 不一致 → stale、不进统计、pairing.staleSha 列出
// ---------------------------------------------------------------------------

test('progress: golden sha 不一致时 case 标 stale、不进 paired', (t) => {
  const dir = makeTmp(t);
  const analyze = makeAnalyze(dir);
  const pack = makePack(dir);
  const caseDir = makeCase(join(dir, 'case-stale'), { declared: 'mismatch' });
  const report = runJson(['--analyze', analyze, '--pack', pack, '--case', caseDir], dir);

  assert.equal(report.perCase[0].status, 'stale');
  assert.equal(report.pairing.paired, 0);
  assert.deepEqual(report.pairing.staleSha, ['case-stale']);
  assert.deepEqual(report.pairing.unpaired, []);
  // stale 行仍出现在表里（fail-closed 但可见），只是不进统计
  assert.equal(report.perCase[0].fidelityPass, 4);
});

// ---------------------------------------------------------------------------
// 3. 缺 golden → unpaired；缺产物文件 → unavailable + reason
// ---------------------------------------------------------------------------

test('progress: 缺 golden 标 unpaired；--pack 文件不存在标 unavailable + reason', (t) => {
  const dir = makeTmp(t);
  const analyze = makeAnalyze(dir);
  const caseDir = makeCase(join(dir, 'case-no-golden'), { golden: false });
  const missingPack = join(dir, 'nope', 'transcription-task.json');
  const report = runJson(['--analyze', analyze, '--pack', missingPack, '--case', caseDir], dir);

  assert.equal(report.perCase[0].status, 'unpaired');
  assert.equal(report.pairing.paired, 0);
  assert.deepEqual(report.pairing.unpaired, ['case-no-golden']);

  const packEntry = report.unavailable.find((item: any) => item.input === 'pack');
  assert.ok(packEntry, 'unavailable 应列出 pack');
  assert.match(packEntry.reason, /文件不存在/);

  // pack 缺失时 perModule 退回 analyze 的 loc 口径，而不是空表
  const legacy = report.perModule.find((row: any) => row.module === 'legacy');
  assert.equal(legacy.matchedPctBase, 'loc');
  assert.equal(legacy.slots, null);
});

// ---------------------------------------------------------------------------
// 4. 全缺 → exit 0 + 提示，无表
// ---------------------------------------------------------------------------

test('progress: 全部输入缺失时 exit 0、无表、提示无可 join 的产物', (t) => {
  const dir = makeTmp(t);
  const res = run([], dir);
  assert.equal(res.code, 0);
  assert.match(res.stdout, /无可 join 的产物/);
  assert.match(res.stdout, /尚未开始/);

  const empty = runJson([], dir);
  assert.deepEqual(empty.perModule, []);
  assert.deepEqual(empty.perPackage, []);
  assert.deepEqual(empty.perCase, []);
  assert.equal(empty.pairing.paired, 0);
  assert.match(empty.pairing.reason, /无可 join 的产物/);
  assert.ok(empty.unavailable.some((item: any) => item.input === 'analyze'));
  assert.ok(empty.unavailable.some((item: any) => item.input === 'pack'));
});

// ---------------------------------------------------------------------------
// 5. matchedPctBase 反映 sources（loc vs slots）
// ---------------------------------------------------------------------------

test('progress: matchedPctBase 逐行反映来源（pack 行 slots，analyze-only 行 loc）', (t) => {
  const dir = makeTmp(t);
  const analyze = makeAnalyze(dir); // core 在 pack；legacy 不在 pack
  const pack = makePack(dir);
  const report = runJson(['--analyze', analyze, '--pack', pack], dir);

  const core = report.perModule.find((row: any) => row.module === 'core');
  assert.equal(core.matchedPctBase, 'slots');
  assert.equal(core.matchedPct, 40);

  const legacy = report.perModule.find((row: any) => row.module === 'legacy');
  assert.equal(legacy.matchedPctBase, 'loc');
  // couplingPct 20 → 未耦合 80 行，匹配 80%，slots 不可用
  assert.equal(legacy.matched, 80);
  assert.equal(legacy.unmatched, 20);
  assert.equal(legacy.matchedPct, 80);
  assert.equal(legacy.slots, null);
  assert.equal(legacy.blocked, null);

  // 每个数字都能指回产物文件
  assert.equal(core.sources.length, 2);
  assert.equal(legacy.sources.length, 1);
});

// ---------------------------------------------------------------------------
// 6. perPackage 默认 Top20、--all-packages 全量
// ---------------------------------------------------------------------------

test('progress: perPackage 默认 Top20，--all-packages 全量', (t) => {
  const dir = makeTmp(t);
  const modules: AnalyzeModuleFixture[] = [];
  for (let i = 0; i < 25; i++) {
    modules.push({ pkg: 'pkg' + String(i).padStart(2, '0'), files: 1, loc: (i + 1) * 10, couplingPct: 10 });
  }
  const analyze = makeAnalyze(dir, modules);
  const def = runJson(['--analyze', analyze], dir);
  assert.equal(def.perPackage.length, 20);
  // 按 loc 降序：最大的是 pkg24（250 行）
  assert.equal(def.perPackage[0].pkg, 'pkg24');
  assert.equal(def.perPackage[0].loc, 250);

  const all = runJson(['--analyze', analyze, '--all-packages'], dir);
  assert.equal(all.perPackage.length, 25);
});

// ---------------------------------------------------------------------------
// 7. sources[].sha256 可复算
// ---------------------------------------------------------------------------

test('progress: sources[].sha256 等于产物文件字节 sha256（可复算）', (t) => {
  const dir = makeTmp(t);
  const analyze = makeAnalyze(dir);
  const pack = makePack(dir);
  const report = runJson(['--analyze', analyze, '--pack', pack], dir);

  const core = report.perModule.find((row: any) => row.module === 'core');
  const byPath = new Map<string, string>();
  for (const source of core.sources) byPath.set(source.path, source.sha256);
  const analyzeRel = 'analyze.json';
  const packRel = 'transcription-task.json';
  assert.equal(byPath.get(analyzeRel), sha256File(analyze));
  assert.equal(byPath.get(packRel), sha256File(pack));
});

// ---------------------------------------------------------------------------
// 8. 不产出总进度百分比：字段集合固定，结构/等价并排
// ---------------------------------------------------------------------------

test('progress: 输出无总进度百分比字段，三张表单位不合并', (t) => {
  const dir = makeTmp(t);
  const analyze = makeAnalyze(dir);
  const pack = makePack(dir);
  const caseDir = makeCase(join(dir, 'case-core'));
  const report = runJson(['--analyze', analyze, '--pack', pack, '--case', caseDir], dir);

  const forbidden = /total.*(pct|percent|progress)|progress.*(pct|percent)|overall/i;
  for (const key of Object.keys(report)) assert.doesNotMatch(key, forbidden, '顶层不应有总进度百分比：' + key);
  for (const row of report.perModule) {
    for (const key of Object.keys(row)) assert.doesNotMatch(key, forbidden, 'perModule 不应有总进度字段：' + key);
  }
  // 结构覆盖与等价覆盖是两组字段，不互相折算
  assert.ok(report.perModule.length > 0);
  assert.ok(report.perCase.length > 0);
  assert.equal(typeof report.pairing.paired, 'number');
});

// ---------------------------------------------------------------------------
// 9. md 输出逐行标注单位，并列出 stale/unpaired
// ---------------------------------------------------------------------------

test('progress: md 逐行标注单位（按 loc / 按 slots）并列出 stale', (t) => {
  const dir = makeTmp(t);
  const analyze = makeAnalyze(dir);
  const pack = makePack(dir);
  const stale = makeCase(join(dir, 'case-stale'), { declared: 'mismatch' });
  const noGolden = makeCase(join(dir, 'case-no-golden'), { golden: false });
  const res = run(['--analyze', analyze, '--pack', pack, '--case', stale, '--case', noGolden], dir);
  assert.equal(res.code, 0);
  assert.match(res.stdout, /matched 40\.0%（按 slots）/);
  assert.match(res.stdout, /matched 80\.0%（按 loc）/);
  assert.match(res.stdout, /staleSha: case-stale/);
  assert.match(res.stdout, /unpaired: case-no-golden/);
  assert.match(res.stdout, /不计算跨模块总分比/);
});

// ---------------------------------------------------------------------------
// 12. 案例闭包 sha 与 pack 来源闭包不一致 → stale
// ---------------------------------------------------------------------------

test('progress: 案例闭包 sha 与 pack 来源闭包不一致时 stale', (t) => {
  const dir = makeTmp(t);
  const closureDir = join(dir, 'closure-src');
  writeJson(join(closureDir, 'closure.json'), { closureSha256: 'b'.repeat(64), files: [] });
  const analyze = makeAnalyze(dir);
  const pack = makePack(dir, closureDir);
  const caseDir = makeCase(join(dir, 'case-core'));
  const report = runJson(['--analyze', analyze, '--pack', pack, '--case', caseDir], dir);

  assert.equal(report.perCase[0].status, 'stale');
  assert.equal(report.pairing.paired, 0);
  assert.deepEqual(report.pairing.staleSha, ['case-core']);
  assert.match(report.pairing.reason, /stale 1/);
});

// ---------------------------------------------------------------------------
// 11. 仓库内夹具直接 join（锁住 fixture 的 sha 与数字口径）
// ---------------------------------------------------------------------------

test('progress: 仓库夹具 tests/fixtures/progress 直接 join 出三张表', (t) => {
  const dir = makeTmp(t);
  const fixtureDir = join(repoRoot, 'tests', 'fixtures', 'progress');
  const report = runJson([
    '--project', repoRoot,
    '--analyze', join(fixtureDir, 'analyze.json'),
    '--pack', join(fixtureDir, 'pack.json'),
    '--case', join(fixtureDir, 'case-core'),
  ], dir);

  const core = report.perModule.find((row: any) => row.module === 'core');
  assert.equal(core.matchedPctBase, 'slots');
  assert.equal(core.slots, 5);
  assert.equal(core.matched, 2);
  assert.equal(core.matchedPct, 40);

  const legacy = report.perModule.find((row: any) => row.module === 'legacy');
  assert.equal(legacy.matchedPctBase, 'loc');
  assert.equal(legacy.matched, 80);

  assert.equal(report.perCase[0].status, 'verified');
  assert.equal(report.pairing.paired, 1);
  const corePackSource = core.sources.find((source: any) => source.path.endsWith('fixtures/progress/pack.json'));
  assert.ok(corePackSource, 'core 的 sources 应指向 fixture pack');
  assert.equal(corePackSource.sha256, sha256File(join(fixtureDir, 'pack.json')));
});

// ---------------------------------------------------------------------------
// 10. 用法错误 exit 2；JSON 解析失败 exit 1
// ---------------------------------------------------------------------------

test('progress: 用法错误 exit 2、产物 JSON 解析失败 exit 1', (t) => {
  const dir = makeTmp(t);
  assert.equal(run(['--nope'], dir).code, 2);
  assert.equal(run(['--analyze'], dir).code, 2);

  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{ not json', 'utf8');
  const res = run(['--analyze', bad, '--json'], dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /JSON 解析失败/);
});
