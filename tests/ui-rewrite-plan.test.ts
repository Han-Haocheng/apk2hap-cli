import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * rules/ui-rewrite-plan.json 的契约测试（只读本地、不联网）。
 *
 * 数据来源：out/research/compose-rewrite/analysis.json + declarations.json（gitignored 分析产物）。
 * 再生方式：node out/research/compose-rewrite/analyze.mjs 先重算分析产物，再按同一分档口径
 * 重新生成计划文件；本测试只校验计划文件的形状与总量，不依赖分析产物是否在场。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const planPath = join(repoRoot, 'rules', 'ui-rewrite-plan.json');
const raw = JSON.parse(readFileSync(planPath, 'utf8')) as Record<string, any>;

const BUCKET_IDS = ['page', 'high', 'mid', 'leaf'];
const TOTAL_FNS = 1264;
const TOTAL_LINES = 105317;

test('schema 与 source：版本号为 1，来源基线齐全且为实测值', () => {
  assert.equal(raw.schema, 1);
  assert.equal(typeof raw.generatedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(raw.generatedAt)), 'generatedAt 必须是可解析的 ISO 时间');
  assert.equal(raw.source?.repo, 'gedoor/legado');
  assert.equal(raw.source?.ref, 'main@2e2c63c3a');
  assert.equal(raw.source?.measuredAt, '2026-11-22');
  const baseline = raw.source?.baseline ?? {};
  assert.equal(baseline.composeFiles, 606);
  assert.equal(baseline.composeLines, 164977);
  assert.equal(baseline.composableFns, 1264);
});

test('buckets：恰好四档、id 齐全、字段与 phase 合法', () => {
  const buckets = raw.buckets as Array<Record<string, any>>;
  assert.ok(Array.isArray(buckets));
  assert.equal(buckets.length, 4);
  assert.deepEqual(buckets.map((b) => b.id).sort(), [...BUCKET_IDS].sort());
  const phaseOf: Record<string, number> = { page: 1, high: 1, mid: 2, leaf: 3 };
  for (const b of buckets) {
    assert.equal(b.phase, phaseOf[b.id], b.id + ' 的 phase 应为 ' + phaseOf[b.id]);
    assert.ok(Number.isInteger(b.count) && b.count > 0, b.id + ' count 必须是正整数');
    assert.ok(Number.isInteger(b.files) && b.files > 0, b.id + ' files 必须是正整数');
    assert.ok(Number.isInteger(b.bodyLines) && b.bodyLines > 0, b.id + ' bodyLines 必须是正整数');
    assert.ok(typeof b.sharePct === 'number' && b.sharePct > 0 && b.sharePct < 100, b.id + ' sharePct 越界');
    assert.equal(typeof b.rationale, 'string');
    assert.ok(b.rationale.trim().length > 0, b.id + ' rationale 不能为空');
    for (const key of ['custom', 'animation', 'state', 'list', 'overlay', 'navigation']) {
      assert.ok(Number.isInteger(b.difficulty?.[key]) && b.difficulty[key] >= 0, b.id + ' 缺少 difficulty.' + key);
      assert.ok(b.difficulty[key] <= b.files, b.id + ' 的 difficulty.' + key + ' 不能超过该档文件数');
    }
  }
});

test('buckets：四档合计回填总量（函数 1,264、函数体 105,317 行，±1%）', () => {
  const buckets = raw.buckets as Array<Record<string, any>>;
  const fns = buckets.reduce((s, b) => s + b.count, 0);
  const lines = buckets.reduce((s, b) => s + b.bodyLines, 0);
  assert.ok(Math.abs(fns - TOTAL_FNS) <= TOTAL_FNS * 0.01, '函数总数偏离基线：' + fns);
  assert.ok(Math.abs(lines - TOTAL_LINES) <= TOTAL_LINES * 0.01, '函数体总行数偏离基线：' + lines);
});

test('pages：220–240 条、按行数降序、名称唯一、字段齐全且不含顶层页面重名', () => {
  const pages = raw.pages as Array<Record<string, any>>;
  assert.ok(Array.isArray(pages));
  assert.ok(pages.length >= 220 && pages.length <= 240, 'pages 长度越界：' + pages.length);
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (const p of pages) {
    assert.equal(typeof p.name, 'string');
    assert.ok(p.name.trim().length > 0, 'pages 存在空名称');
    assert.ok(!seen.has(p.name), 'pages 名称重复：' + p.name);
    seen.add(p.name);
    assert.ok(typeof p.file === 'string' && p.file.includes('/src/'), p.name + ' 缺少合法 file');
    assert.ok(Number.isInteger(p.bodyLines) && p.bodyLines > 0, p.name + ' bodyLines 非法');
    assert.ok(p.bodyLines <= prev, 'pages 未按 bodyLines 降序：' + p.name);
    prev = p.bodyLines;
    assert.ok(Array.isArray(p.flags), p.name + ' flags 必须是数组');
    const allowed = ['custom', 'animation', 'state', 'list', 'overlay', 'navigation'];
    for (const f of p.flags) assert.ok(allowed.includes(f), p.name + ' 含未知 flag：' + f);
  }
});

test('topComponents：恰好 50 条、refs 降序且均 ≥5、名称唯一、剔除项不得回流', () => {
  const top = raw.topComponents as Array<Record<string, any>>;
  assert.ok(Array.isArray(top));
  assert.equal(top.length, 50);
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (const c of top) {
    assert.equal(typeof c.name, 'string');
    assert.ok(!seen.has(c.name), 'topComponents 名称重复：' + c.name);
    seen.add(c.name);
    assert.ok(Number.isInteger(c.refs) && c.refs >= 5, c.name + ' refs 低于高复用门槛');
    assert.ok(c.refs <= prev, 'topComponents 未按 refs 降序：' + c.name);
    prev = c.refs;
    assert.ok(Number.isInteger(c.bodyLines) && c.bodyLines > 0, c.name + ' bodyLines 非法');
    assert.ok(typeof c.file === 'string' && c.file.includes('/src/'), c.name + ' 缺少合法 file');
    assert.ok(Array.isArray(c.flags), c.name + ' flags 必须是数组');
  }
  const nonVisual = ['resolve', 'defaultScrollBehavior', 'Content', 'adaptiveContentPadding', 'adaptiveHorizontalPadding'];
  for (const name of nonVisual) assert.ok(!seen.has(name), '非可视误收项回流：' + name);
});

test('executionOrder：四段 1a/1b/2/3、组件先行、行数合计不超过函数体总量', () => {
  const exec = raw.executionOrder as Array<Record<string, any>>;
  assert.ok(Array.isArray(exec));
  assert.equal(exec.length, 4);
  assert.deepEqual(exec.map((e) => e.phase), ['1a', '1b', '2', '3']);
  const indexOf = (phase: string) => exec.findIndex((e) => e.phase === phase);
  assert.ok(indexOf('1a') < indexOf('1b'), 'phase1a（组件）必须排在 phase1b（页面套模板）之前');
  const phase1a = exec[indexOf('1a')];
  const phase1b = exec[indexOf('1b')];
  assert.equal(phase1a.lines, 4120, 'phase1a 必须是 Top50 组件的 4,120 行');
  assert.equal(phase1b.lines, 32581, 'phase1b 必须是页面的 32,581 行');
  assert.equal(phase1a.lines + phase1b.lines, 36701, '拆分前后 phase1 总量必须不变');
  let sum = 0;
  for (const e of exec) {
    assert.ok(typeof e.scope === 'string' && e.scope.trim().length > 0, 'phase ' + e.phase + ' scope 为空');
    assert.ok(Number.isInteger(e.functions) && e.functions > 0, 'phase ' + e.phase + ' functions 非法');
    assert.ok(Number.isInteger(e.lines) && e.lines > 0, 'phase ' + e.phase + ' lines 非法');
    assert.ok(typeof e.sharePct === 'number' && e.sharePct > 0 && e.sharePct < 100, 'phase ' + e.phase + ' sharePct 越界');
    assert.ok(typeof e.why === 'string' && e.why.trim().length > 0, 'phase ' + e.phase + ' why 为空');
    sum += e.lines;
  }
  assert.ok(sum <= TOTAL_LINES, '阶段行数合计超出：' + sum);
});

test('pageStructure：聚类实测八项齐全、数值合法且与页面覆盖自洽', () => {
  const ps = raw.pageStructure as Record<string, any>;
  assert.ok(ps && typeof ps === 'object', '缺少 pageStructure');
  const expect: Record<string, number> = {
    patterns: 9,
    mechanical: 7,
    coveragePages: 222,
    coveragePct: 96.1,
    uncoveredPages: 9,
    customCallSharePct: 56.9,
    templateMaxCoveragePct: 43.1,
    templateGeneratedPct: 25.6,
  };
  for (const [key, value] of Object.entries(expect)) {
    assert.equal(ps[key], value, 'pageStructure.' + key + ' 应为 ' + value);
  }
  const pages = raw.pages as Array<Record<string, any>>;
  assert.equal(ps.coveragePages + ps.uncoveredPages, pages.length, '覆盖页 + 未覆盖页必须等于页面总数');
  assert.ok(ps.mechanical < ps.patterns, '机械模板数必须少于模板总数');
  assert.ok(ps.templateGeneratedPct < ps.templateMaxCoveragePct, '模板真正生成比例必须低于其理论上限');
  assert.ok(ps.customCallSharePct + ps.templateMaxCoveragePct > 99.9, '自定义占比与模板上限应互补（100%）');
});
