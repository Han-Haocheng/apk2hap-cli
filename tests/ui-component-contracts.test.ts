import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * rules/ui-component-contracts.md 的结构校验。
 *
 * 该文件是 Top 50 Compose 自研组件的 ArkUI 重写契约模板：八字段骨架 + 4 个 exemplar
 * + 46 条待填清单。校验只读本地，覆盖骨架字段、exemplar 数量与验收点、清单行数、
 * 引用次数一致性。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const docPath = join(repoRoot, 'rules', 'ui-component-contracts.md');
const raw = readFileSync(docPath, 'utf8');
const lines = raw.split(/\r?\n/);

const FIELDS = [
  '引用次数 / 函数体行数 / 所在文件',
  '输入 props（名称 + 类型 + 是否必填）',
  '状态来源（remember / state 提升 / 外部传入）',
  '交互（点击/长按/滚动/手势）',
  'ArkUI 目标组件',
  '属性映射引用（ui-props-mapping 的 compose 列条目）',
  '验收点（可逐条打勾）',
  '已知风险 / 不可自动部分',
];

const EXEMPLARS = [
  { name: 'AppText', refs: '728', bodyLines: '100' },
  { name: 'AppAlertDialog', refs: '170', bodyLines: '206' },
  { name: 'AppModalBottomSheet', refs: '131', bodyLines: '332' },
  { name: 'ClickableSettingItem', refs: '124', bodyLines: '42' },
];

function blockOf(name: string): string[] {
  const start = lines.findIndex((line) => line.trim().startsWith('### ' + name));
  assert.notEqual(start, -1, '缺少 exemplar 小节：' + name);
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

test('文件含 4 个 exemplar 标题，且标题唯一', () => {
  for (const item of EXEMPLARS) {
    const count = lines.filter((line) => line.trim().startsWith('### ' + item.name)).length;
    assert.equal(count, 1, item.name + ' 的 ### 标题应恰好出现一次，实际 ' + count);
  }
});

test('骨架八字段全部出现，且每个 exemplar 都填齐', () => {
  for (const field of FIELDS) {
    assert.ok(raw.includes(field), '缺少骨架字段：' + field);
  }
  for (const item of EXEMPLARS) {
    const block = blockOf(item.name);
    for (const field of FIELDS) {
      assert.ok(block.some((line) => line.trim().startsWith('| ' + field + ' |')), item.name + ' 缺少字段行：' + field);
      assert.ok(cellOf(block, field).length > 0, item.name + ' 的字段值为空：' + field);
    }
  }
});

test('每个 exemplar 的验收点至少 2 条', () => {
  for (const item of EXEMPLARS) {
    const block = blockOf(item.name);
    const cell = cellOf(block, '验收点（可逐条打勾）');
    const numbered = cell.match(/\d+\.\s/g) ?? [];
    assert.ok(numbered.length >= 2, item.name + ' 的验收点少于 2 条，实际 ' + numbered.length);
  }
});

test('引用次数与函数体行数合规（AppText 728 / 170 / 131 / 124）', () => {
  for (const item of EXEMPLARS) {
    const block = blockOf(item.name);
    const cell = cellOf(block, '引用次数 / 函数体行数 / 所在文件');
    assert.ok(cell.includes(item.refs + ' 次'), item.name + ' 的引用次数应为 ' + item.refs + ' 次，实际「' + cell.slice(0, 60) + '」');
    assert.ok(cell.includes(item.bodyLines + ' 行'), item.name + ' 的函数体行数应为 ' + item.bodyLines + ' 行');
  }
});

test('Top 50 待填清单恰好 46 行且按引用次数降序', () => {
  const start = lines.findIndex((line) => line.trim().startsWith('## ') && line.includes('待填清单'));
  assert.notEqual(start, -1, '缺少待填清单小节');
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('## ')) break;
    if (!trimmed.startsWith('|')) continue;
    const cells = trimmed.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells[0] === '#' || cells[0].startsWith('---')) continue;
    rows.push(cells);
  }
  assert.equal(rows.length, 46, '待填清单应为 46 行（50 减 4 个 exemplar），实际 ' + rows.length);
  for (const row of rows) {
    assert.equal(row.length, 6, '待填清单列数应为 6：' + row.join(' / '));
  }
  const refs = rows.map((row) => Number(row[2]));
  for (const value of refs) assert.ok(Number.isFinite(value) && value > 0, '引用次数必须是正整数：' + value);
  for (let i = 1; i < refs.length; i++) {
    assert.ok(refs[i - 1] >= refs[i], '待填清单未按引用次数降序：' + refs[i - 1] + ' 在 ' + refs[i] + ' 之前');
  }
  const names = rows.map((row) => row[1]);
  for (const item of EXEMPLARS) {
    assert.equal(names.includes(item.name), false, '待填清单不应包含已有 exemplar：' + item.name);
  }
});

test('用法与来源小节存在，且声明未复制函数体', () => {
  assert.match(raw, /## 1\. 用法/, '缺少用法小节');
  assert.match(raw, /## 2\. 骨架/, '缺少骨架小节');
  assert.match(raw, /## 5\. 来源与许可/, '缺少来源与许可小节');
  assert.match(raw, /GPL-3\.0/, '来源小节必须写明 legado 的 GPL-3.0');
  assert.match(raw, /未复制其函数体/, '来源小节必须声明未复制函数体');
  assert.match(raw, /analysis\.json/, '来源小节必须指向调用统计来源');
});
