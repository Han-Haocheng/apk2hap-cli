import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * rules/ui-mapping.json 的候选目标登记（HomeTrans(MIT) 来源）。
 *
 * 设计约束：ui-skeleton 把 android 名当字符串读（src/ui/ui-skeleton.ts:519 用
 * unmappedKnown.includes），components 参与映射与统计，两者都不能改形状；
 * 因此候选目标集中登记在新增顶层键 candidateTargets，不进入 components/unmappedKnown。
 * 该键刻意不进入 sha256 自校验范围（见下面最后一个用例），否则会与
 * tests/ui-skeleton.test.ts:364-392 的 payload 定义冲突。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const rulesPath = join(repoRoot, 'rules', 'ui-mapping.json');
const raw = JSON.parse(readFileSync(rulesPath, 'utf8')) as Record<string, any>;
const candidates = raw.candidateTargets as Array<Record<string, any>>;
const CANDIDATE_ANDROIDS = ['Icon', 'AppAlertDialog', 'AppCircularProgressIndicator', 'AppTabRow'];
const MODAL_SHEET = 'AppModalBottomSheet';

function find(android: string): Record<string, any> | undefined {
  return candidates.find((item) => item.android === android);
}

test('candidateTargets：4 条候选齐全且 target/source 合法', () => {
  for (const android of CANDIDATE_ANDROIDS) {
    const row = find(android);
    assert.ok(row !== undefined, '缺少候选记录：' + android);
    assert.equal(row.status, 'unmapped', android + ' 必须保持未映射状态');
    assert.ok(Array.isArray(row.candidateTargets) && row.candidateTargets.length > 0, android + ' 候选不得为空');
    for (const candidate of row.candidateTargets) {
      assert.equal(typeof candidate.target, 'string');
      assert.ok(candidate.target.trim().length > 0, android + ' 的候选 target 不能是空串');
      assert.ok(String(candidate.source).includes('HomeTrans'), android + ' 候选 source 必须标注 HomeTrans');
      assert.equal(typeof candidate.reason, 'string');
      assert.ok(candidate.reason.trim().length > 0, android + ' 的候选 reason 不能是空串');
    }
  }
});

test('candidateTargets：候选不改变映射状态（仍在 unmappedKnown、不进 components）', () => {
  const unmappedKnown = raw.unmappedKnown as string[];
  for (const android of CANDIDATE_ANDROIDS) {
    assert.ok(unmappedKnown.includes(android), android + ' 仍在 unmappedKnown');
    assert.equal((raw.components as Record<string, string>)[android], undefined, android + ' 不得进 components');
  }
  assert.equal(find('Icon')!.candidateTargets.map((item: Record<string, any>) => item.target).join(','), 'SymbolGlyph,Image');
  assert.equal(find('AppCircularProgressIndicator')!.candidateTargets[0].target, 'Progress(ProgressType.Ring)');
  assert.equal(find('AppTabRow')!.candidateTargets[0].target, 'Tabs / TabContent');
  assert.equal(find('AppAlertDialog')!.candidateTargets[0].target, 'AlertDialog');
});

test('AppModalBottomSheet：冲突登记，两侧主张与 bindSheet 理由齐全，不改现有 target', () => {
  const row = find(MODAL_SHEET);
  assert.ok(row !== undefined, '缺少 AppModalBottomSheet 冲突记录');
  assert.equal(row.ours, 'Column', '我们的现有 target 保持 Column');
  assert.equal(row.theirs, 'Sheet', 'HomeTrans 主张 Sheet');
  assert.equal(typeof row.conflict, 'string');
  assert.ok(row.conflict.trim().length > 0, 'conflict 说明不能为空');
  assert.match(row.conflict, /bindSheet/, 'conflict 必须写明 Sheet 需 .bindSheet() 挂宿主');
  assert.match(row.conflict, /Column/);
  assert.match(row.conflict, /Sheet/);
  assert.ok(Array.isArray(row.candidateTargets) && row.candidateTargets.length === 0, '冲突项不提供候选 target');
  assert.equal(String(row.source).includes('HomeTrans'), true);
  assert.equal((raw.components as Record<string, string>)[MODAL_SHEET], 'Column', 'components 现有映射不得被改');
  assert.ok((raw.unmappedKnown as string[]).includes(MODAL_SHEET) === false, '冲突项仍在已映射集合（approximate）');
});

test('schema 不漂移：version/components/unmappedKnown/stubCosts 数量与改动前一致', () => {
  assert.equal(raw.version, 5);
  assert.equal(Object.keys(raw.components as Record<string, string>).length, 28, 'components 必须仍是 28 条');
  assert.equal((raw.unmappedKnown as string[]).length, 18, 'unmappedKnown 必须仍是 18 条');
  assert.ok((raw.unmappedKnown as unknown[]).every((item) => typeof item === 'string'), 'unmappedKnown 必须仍是 string[]');
  assert.equal(Object.keys(raw.stubCosts as Record<string, number>).length, 18, 'stubCosts 数量不变');
  assert.equal(typeof (raw.stubCosts as Record<string, number>).Icon, 'number', 'stubCosts 保留 Icon 的估算行数');
});

test('sha256 自校验：candidateTargets 不在校验范围，现有 sha 仍自洽', () => {
  const payload = {
    version: raw.version,
    components: raw.components,
    containers: raw.containers,
    modifiers: raw.modifiers,
    safeRules: raw.safeRules,
    excludedRules: raw.excludedRules,
    weightMap: raw.weightMap,
    alignMap: raw.alignMap,
    colorMap: raw.colorMap,
    templates: raw.templates,
    themeTokens: raw.themeTokens,
    gestures: raw.gestures,
    canvas: raw.canvas,
    lifecycle: raw.lifecycle,
    objectStateHint: raw.objectStateHint,
    reserved: raw.reserved,
    rename: raw.rename,
    unmappedKnown: raw.unmappedKnown,
    stubCosts: raw.stubCosts,
    stubLinesPerComponent: raw.stubLinesPerComponent,
    manualRules: raw.manualRules,
  };
  const sha = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  assert.equal(raw.sha256, sha);
  assert.equal(payload.hasOwnProperty('candidateTargets'), false, 'candidateTargets 刻意不在 sha256 范围');
});
