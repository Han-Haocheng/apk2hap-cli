import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * rules/ui-props-mapping.md 的格式与内容约束。
 *
 * 该文件是 5 族 Compose→ArkUI 属性映射的唯一真源（人写，暂不生成 JSON）。
 * 校验目标：7 列固定、arkui 列纯符号（禁中文）、枚举取值合法、compose 无重复、
 * note 非空、文件头带 schema 版本与 HomeTrans 归属声明、每族至少 5 条。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const docPath = join(repoRoot, 'rules', 'ui-props-mapping.md');
const raw = readFileSync(docPath, 'utf8');
const lines = raw.split(/\r?\n/);

const FAMILIES = ['size', 'spacing', 'color', 'text', 'font', 'visibility'];
const KINDS = ['modifier', 'param', 'architecture', 'none'];
const UNITS = ['dp→vp', 'sp→fp', 'none'];
const AUTOMATIONS = ['measured', 'inferred', 'manual-only'];
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const SEPARATOR = /^\|[\s:|-]+\|$/;

interface Row {
  compose: string;
  arkui: string;
  kind: string;
  unit: string;
  family: string;
  automation: string;
  note: string;
}

const tableLines: string[] = [];
const rows: Row[] = [];
let firstTableLine = -1;

for (let i = 0; i < lines.length; i++) {
  const trimmed = lines[i].trim();
  if (!trimmed.startsWith('|')) continue;
  if (firstTableLine === -1) firstTableLine = i;
  tableLines.push(trimmed);
  if (SEPARATOR.test(trimmed)) continue;
  const cells = trimmed.split('|').slice(1, -1).map((cell) => cell.trim());
  if (cells[0] === 'compose') continue;
  rows.push({
    compose: cells[0],
    arkui: cells[1],
    kind: cells[2],
    unit: cells[3],
    family: cells[4],
    automation: cells[5],
    note: cells[6],
  });
}

test('表可解析：行数在 100–200 之间，且存在表头', () => {
  assert.ok(firstTableLine > 0, '找不到映射表');
  assert.ok(rows.length >= 100, '映射行数应不少于 100，实际 ' + rows.length);
  assert.ok(rows.length <= 200, '映射行数应不多于 200，实际 ' + rows.length);
});

test('列数恒为 7', () => {
  for (const line of tableLines) {
    const cells = line.split('|').slice(1, -1);
    assert.equal(cells.length, 7, '表格列数必须恒为 7：' + line.slice(0, 80));
  }
});

test('arkui 列无 CJK，且非空；kind=none 时以 - 占位', () => {
  for (const row of rows) {
    assert.ok(row.arkui.length > 0, row.compose + ' 的 arkui 不能为空');
    assert.equal(CJK.test(row.arkui), false, row.compose + ' 的 arkui 含中文：' + row.arkui);
    if (row.kind === 'none') {
      assert.equal(row.arkui, '-', row.compose + ' 为 kind=none 时 arkui 必须是 -');
    } else {
      assert.notEqual(row.arkui, '-', row.compose + ' 不是 kind=none，不应使用 - 占位');
    }
  }
});

test('枚举取值合法', () => {
  for (const row of rows) {
    assert.ok(KINDS.includes(row.kind), row.compose + ' 的 kind 非法：' + row.kind);
    assert.ok(UNITS.includes(row.unit), row.compose + ' 的 unit 非法：' + row.unit);
    assert.ok(FAMILIES.includes(row.family), row.compose + ' 的 family 非法：' + row.family);
    assert.ok(AUTOMATIONS.includes(row.automation), row.compose + ' 的 automation 非法：' + row.automation);
  }
});

test('compose 无重复；note 非空且不含表格分隔符', () => {
  const seen = new Map();
  for (const row of rows) {
    assert.ok(row.compose.length > 0, 'compose 不能为空');
    assert.equal(seen.has(row.compose), false, 'compose 重复：' + row.compose);
    seen.set(row.compose, true);
    assert.ok(row.note.length > 0, row.compose + ' 的 note 不能为空');
    assert.equal(row.note.includes('|'), false, row.compose + ' 的 note 含竖线会破坏表格');
  }
});

test('文件头含 schema 版本与 HomeTrans 归属声明', () => {
  const head = lines.slice(0, firstTableLine).join('\n');
  assert.match(head, /schema/, '文件头必须写明 schema 版本');
  assert.match(head, /ui-props-mapping\/1/, '文件头必须写明 schema 版本号 ui-props-mapping/1');
  assert.match(head, /sourceSha256/, '文件头必须说明 sourceSha256');
  assert.match(head, /HomeTrans/, '文件头必须含 HomeTrans 归属声明');
  assert.match(head, /MIT/, '文件头必须写明 MIT 许可');
  assert.match(head, /Copyright \(c\) 2026 HomeTrans/, '文件头必须保留 HomeTrans 版权行');
  const tail = lines.slice(Math.max(0, lines.length - 12)).join('\n');
  assert.match(tail, /HomeTrans/, '文末必须保留完整的来源与许可声明');
  assert.match(tail, /MIT License/, '文末声明必须写明 MIT License');
});

test('每族至少 5 条，且族名不越界', () => {
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.family] = (counts[row.family] ?? 0) + 1;
  for (const family of FAMILIES) {
    assert.ok((counts[family] ?? 0) >= 5, family + ' 族条目不足 5 条，实际 ' + (counts[family] ?? 0));
  }
  assert.equal(Object.keys(counts).sort().join(','), FAMILIES.slice().sort().join(','), '出现了 6 族之外的 family');
});

test('自动化分档自洽：measured 必须给出可核属性名线索，manual-only 必须写清原因', () => {
  for (const row of rows) {
    if (row.automation === 'measured') {
      assert.ok(/[A-Za-z]/.test(row.arkui), row.compose + ' 标 measured 但 arkui 没有可核符号');
      assert.equal(row.kind === 'none', false, row.compose + ' 标 measured 却 kind=none，自相矛盾');
    }
    if (row.automation === 'manual-only') {
      assert.ok(row.note.length >= 10, row.compose + ' 标 manual-only 但 note 太短，未写清原因');
    }
  }
});
