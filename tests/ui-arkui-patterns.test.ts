import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * rules/ui-arkui-patterns.md 的结构校验（9 模式聚类版）。
 *
 * 9 个模式来自 231 页聚类：7 个机械模板（208 页，90.0%）+ 2 个专用模式（14 页，不生成）。
 * 校验点：模式标题与页数、9 字段齐全（新增槽位/前置依赖）、机械模板有 ets 骨架、
 * 专用模式标注不生成、属性引用真实存在、文末顺序声明与组件契约分工。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const raw = readFileSync(join(repoRoot, 'rules', 'ui-arkui-patterns.md'), 'utf8');
const lines = raw.split(/\r?\n/);

const FIELDS = [
  '识别特征（Compose 侧）',
  '整体替换（ArkUI 组合）',
  '槽位（slot）',
  '前置依赖',
  '骨架代码',
  '状态与数据接入',
  '必填样式',
  '验收点',
  '已知不可整体替换的部分',
];
const PAGE_COUNTS = [82, 39, 27, 21, 20, 10, 9, 9, 5];

const heads: number[] = [];
lines.forEach((line, index) => {
  if (/^###\s+模式\s+\d+：/.test(line.trim())) heads.push(index);
});

function blockAt(start: number): string[] {
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('### ') || trimmed.startsWith('## ')) break;
    out.push(lines[i]);
  }
  return out;
}

function cellOf(block: string[], field: string): string {
  for (const line of block) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cells = trimmed.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells[0] === field) return cells[1] ?? '';
  }
  return '';
}

const mappingLines = readFileSync(join(repoRoot, 'rules', 'ui-props-mapping.md'), 'utf8').split(/\r?\n/);
const composeEntries = new Set<string>();
for (const line of mappingLines) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) continue;
  const cells = trimmed.split('|').slice(1, -1).map((cell) => cell.trim());
  if (cells.length !== 7 || cells[0] === 'compose' || /^-+$/.test(cells[0])) continue;
  composeEntries.add(cells[0].replace(/`/g, ''));
}

test('含 9 个模式标题，编号 1..9 连续，页数与聚类表一致', () => {
  assert.equal(heads.length, 9, '模式小节应为 9 个，实际 ' + heads.length);
  const ids = heads.map((index) => Number(/^###\s+模式\s+(\d+)/.exec(lines[index].trim())![1]));
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7, 8, 9], '模式编号必须 1..9：' + ids.join(','));
  heads.forEach((start, i) => {
    const block = blockAt(start).join('\n');
    assert.ok(block.includes('实测：' + PAGE_COUNTS[i] + ' 页'), '模式 ' + (i + 1) + ' 的实测页数应为 ' + PAGE_COUNTS[i]);
  });
});

test('每个模式的 9 个字段齐全且非空（含槽位与前置依赖）', () => {
  for (const start of heads) {
    const block = blockAt(start);
    const title = lines[start].trim().slice(0, 26);
    for (const field of FIELDS) {
      assert.ok(block.some((line) => line.trim().startsWith('| ' + field + ' |')), title + ' 缺少字段：' + field);
      assert.ok(cellOf(block, field).length > 0, title + ' 字段为空：' + field);
    }
  }
});

test('7 个机械模板有可编译 ets 骨架（@Entry/@Component/build）', () => {
  for (const start of heads.slice(0, 7)) {
    const block = blockAt(start);
    const text = block.join('\n');
    const title = lines[start].trim().slice(0, 26);
    assert.ok(text.includes('\n```ets'), title + ' 缺少 ets 代码块');
    assert.ok(text.includes('@Entry'), title + ' 骨架缺少 @Entry');
    assert.ok(text.includes('@Component'), title + ' 骨架缺少 @Component');
    assert.ok(/\bbuild\s*\(\s*\)\s*\{/.test(text), title + ' 骨架缺少 build()');
  }
});

test('2 个专用模式标注不生成，且不提供 ets 骨架', () => {
  for (const start of heads.slice(7)) {
    const block = blockAt(start);
    const text = block.join('\n');
    const title = lines[start].trim().slice(0, 26);
    assert.ok(text.includes('不生成'), title + ' 必须标注不生成');
    assert.equal(text.includes('```ets'), false, title + ' 专用模式不得提供 ets 骨架');
    assert.equal(text.includes('@Component'), false, title + ' 专用模式不得出现 @Component 骨架');
    assert.ok(cellOf(block, '已知不可整体替换的部分').includes('不生成'), title + ' 的不可替换列必须写明整页不生成');
  }
});

test('每个模式验收点 ≥3 条，且必填样式引用的属性条目真实存在', () => {
  let cited = 0;
  for (const start of heads) {
    const block = blockAt(start);
    const title = lines[start].trim().slice(0, 26);
    const accept = cellOf(block, '验收点');
    assert.ok((accept.match(/\d+\.\s/g) ?? []).length >= 3, title + ' 验收点少于 3 条');
    const styleCell = cellOf(block, '必填样式');
    const tokens = styleCell.match(/`[^`]+`/g) ?? [];
    assert.ok(tokens.length >= 3, title + ' 必填样式引用少于 3 条');
    for (const token of tokens) {
      const value = token.slice(1, -1);
      assert.ok(composeEntries.has(value), '引用了属性表里不存在的条目：' + value);
      cited += 1;
    }
  }
  assert.ok(cited >= 3, '抽样校验点位不足 3 条');
  for (const sample of ['padding(16.dp)', 'fillMaxWidth()', 'height(48.dp)']) {
    assert.ok(composeEntries.has(sample), '属性表应包含抽样条目：' + sample);
    assert.ok(raw.includes('`' + sample + '`'), '模式库应引用抽样条目：' + sample);
  }
});

test('总览表 9 行，页数合计 222，机械模板 208 页', () => {
  const start = lines.findIndex((line) => line.trim().startsWith('## 模式总览'));
  assert.notEqual(start, -1, '缺少模式总览小节');
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('## ')) break;
    if (!trimmed.startsWith('|')) continue;
    const cells = trimmed.split('|').slice(1, -1).map((cell) => cell.trim());
    if (/^\d+$/.test(cells[0])) rows.push(cells);
  }
  assert.equal(rows.length, 9, '总览表应为 9 行，实际 ' + rows.length);
  const pages = rows.map((row) => Number(row[2]));
  assert.deepEqual(pages, PAGE_COUNTS, '总览页数应与聚类表一致：' + pages.join(','));
  assert.equal(pages.reduce((a, b) => a + b, 0), 222, '9 个模式应覆盖 222 页');
  const mechanical = rows.slice(0, 7).map((row) => Number(row[2])).reduce((a, b) => a + b, 0);
  assert.equal(mechanical, 208, '7 个机械模板应覆盖 208 页');
  assert.equal(rows.slice(7).filter((row) => row[5].includes('否')).length, 2, '专用模式必须标否');
});

test('文末有顺序声明（先组件后模板、逻辑行 17.2% 仍需人写）与组件契约分工', () => {
  const tail = lines.slice(Math.max(0, lines.length - 26)).join('\n');
  assert.match(tail, /顺序声明/, '缺少顺序声明小节');
  assert.match(tail, /先.*组件.*后.*模板|先 Top50 组件/, '顺序声明必须写明先组件后模板');
  assert.match(tail, /17\.2%/, '顺序声明必须写明逻辑行 17.2% 仍需人写');
  assert.match(tail, /25\.6%/, '顺序声明必须写明模板生成上限 25.6%');
  assert.match(tail, /ui-component-contracts\.md/, '文末必须写明与组件契约的分工');
  assert.match(tail, /页面级/, '文末必须声明本文件是页面级');
  assert.match(tail, /组件级/, '文末必须声明组件契约是组件级');
  assert.match(raw, /ui-props-mapping\.md/, '文件必须引用属性映射表');
});
