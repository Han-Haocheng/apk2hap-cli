import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * skills/apk2hap 的技能契约：短技能（<=80 行）+ frontmatter + references，
 * 且中英两版块结构、命令集合必须一致。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const skillDir = join(repoRoot, 'skills', 'apk2hap');
const zhPath = join(skillDir, 'SKILL.md');
const enPath = join(skillDir, 'SKILL.en.md');
const layersPath = join(skillDir, 'references', 'layers.md');
const commandsPath = join(skillDir, 'references', 'commands.md');
const decisionPath = join(skillDir, 'references', 'decision-rules.md');
const operationsPath = join(skillDir, 'references', 'operations.md');
const NL = String.fromCharCode(10);
const TRIGGERS = ['apk2hap', 'HarmonyOS', '鸿蒙', 'ArkTS', '迁移', 'golden', '转写', '判栈', '门禁', 'UI'];
const ZH_H2 = ['何时用 / 不用', '核心循环（5 步）', '退出码与信号', '硬规则', 'UI：整体模板替换，先组件后模板', '细节点这里'];
const EN_H2 = ['When to use / when not to', 'Core loop (5 steps)', 'Exit codes and signals', 'Hard rules', 'UI: whole-template replacement, components before templates', 'Where the details live'];

function linesOf(path: string): string[] {
  return readFileSync(path, 'utf8').split(NL);
}
function h2(path: string): string[] {
  return linesOf(path).filter((row) => row.startsWith('## ')).map((row) => row.slice(3));
}
function section(lines: string[], start: number, end: number): string[] {
  return lines.slice(start, end);
}
function indexOfH2(list: string[], title: string): number {
  return list.indexOf('## ' + title);
}
function coreSteps(path: string, title: string, nextTitle: string): number {
  const lines = linesOf(path);
  const start = indexOfH2(lines, title);
  const end = indexOfH2(lines, nextTitle);
  return section(lines, start, end).filter((row) => /^\d+\. \*\*/.test(row)).length;
}
function ruleCount(path: string, startTitle: string, endTitle: string): number {
  const lines = linesOf(path);
  const start = indexOfH2(lines, startTitle);
  const end = indexOfH2(lines, endTitle);
  return section(lines, start, end).filter((row) => /^\d+\. /.test(row)).length;
}
function cmds(path: string): string[] {
  const found = readFileSync(path, 'utf8').match(/cli\/[a-z0-9-]+\.ts/g) ?? [];
  return [...new Set(found)].sort();
}

const listPath = join(repoRoot, 'bin', 'apk2hap.mjs');
/** `apk2hap --list` 是命令清单唯一真源：测试不维护第二份名单，只断言文档与它一致。 */
function subcommands(): string[] {
  const res = spawnSync(process.execPath, [listPath, '--list'], { encoding: 'utf8' });
  assert.equal(res.status, 0, '--list 必须 rc=0：' + (res.stderr ?? ''));
  const rows = JSON.parse(res.stdout) as Array<{ name: string }>;
  return rows.map((row) => row.name).sort();
}

test('1 frontmatter 存在且 name: apk2hap', () => {
  assert.ok(readFileSync(zhPath, 'utf8').startsWith('---' + NL));
  assert.ok(linesOf(zhPath).slice(0, 6).includes('name: apk2hap'));
});

test('2 description <=200 字符、含触发词、不再把 APK 当源码输入', () => {
  const line = linesOf(zhPath).find((row) => row.startsWith('description: '));
  assert.ok(line !== undefined);
  const value = line.slice('description: '.length);
  assert.ok(value.length <= 200, 'description 实际 ' + value.length);
  assert.ok(TRIGGERS.filter((word) => value.includes(word)).length >= 5);
  assert.ok(!/输入可以是\s*APK/.test(value));
  assert.ok(value.includes('源码树') && value.includes('判定'));
  assert.ok(value.includes('REA'), '必须说明反编译走 REA 交接');
});

test('3 一级标题紧跟 frontmatter 空行', () => {
  const lines = linesOf(zhPath);
  assert.equal(lines[0], '---');
  const close = lines.indexOf('---', 1);
  assert.equal(lines[close + 1], '');
  assert.equal(lines[close + 2], '# apk2hap');
});

test('4 两版总行数都 <= 80', () => {
  assert.ok(linesOf(zhPath).length <= 80, 'ZH 行数 ' + linesOf(zhPath).length);
  assert.ok(linesOf(enPath).length <= 80, 'EN 行数 ' + linesOf(enPath).length);
});

test('5 中文恰好 6 个 H2 且标题固定', () => {
  assert.deepEqual(h2(zhPath), ZH_H2);
});

test('6 英文恰好 6 个 H2 且标题固定', () => {
  assert.deepEqual(h2(enPath), EN_H2);
});

test('7 中英逐块对齐：步骤数、硬规则条数、命令集合相同', () => {
  assert.equal(coreSteps(zhPath, '核心循环（5 步）', '退出码与信号'), 5);
  assert.equal(coreSteps(enPath, 'Core loop (5 steps)', 'Exit codes and signals'), 5);
  assert.equal(ruleCount(zhPath, '硬规则', 'UI：整体模板替换，先组件后模板'), 6);
  assert.equal(ruleCount(enPath, 'Hard rules', 'UI: whole-template replacement, components before templates'), 6);
  assert.deepEqual(cmds(zhPath), cmds(enPath));
});

test('8 references 存在且 layers 覆盖 L1-L6 与 X', () => {
  const layers = readFileSync(layersPath, 'utf8');
  assert.ok(layers.trim().length > 0);
  for (const layer of ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'X']) {
    assert.ok(layers.includes(layer), 'layers.md 缺少 ' + layer);
  }
});

test('9 commands.md 覆盖 --list 全部子命令', () => {
  const text = readFileSync(commandsPath, 'utf8');
  const names = subcommands();
  assert.equal(names.length, 32, '--list 子命令数应为 32，实际 ' + names.length);
  const missing = names.filter((name) => !text.includes('`apk2hap ' + name + '`'));
  assert.deepEqual(missing, [], 'commands.md 缺 `apk2hap <cmd>` 行：' + missing.join(', '));
});

test('28 commands.md / SKILL.md 不得出现裸源码态命令（blockquote 说明行除外）', () => {
  for (const path of [commandsPath, zhPath]) {
    const offenders = linesOf(path)
      .filter((row) => !row.trimStart().startsWith('>'))
      .filter((row) => /node\s+cli\/[^\s`]+\.ts/.test(row));
    assert.deepEqual(offenders, [], path + ' 出现裸 `node cli/<cmd>.ts`：' + offenders.join(' | '));
  }
});

test('10 中文镜像不带 name: 行', () => {
  assert.ok(!linesOf(enPath).some((row) => /^name\s*:/.test(row)));
});

test('11 两版独立 --- 行数为 2 与 0', () => {
  assert.equal(linesOf(zhPath).filter((row) => row.trim() === '---').length, 2);
  assert.equal(linesOf(enPath).filter((row) => row.trim() === '---').length, 0);
});

test('12 decision-rules 保留门线关键字段与三条子句', () => {
  const text = readFileSync(decisionPath, 'utf8');
  for (const token of ['autoConvertiblePct', 'totalLoc', '--scoped', '2>1>5>0>6']) {
    assert.ok(text.includes(token), '缺少 ' + token);
  }
  for (const pair of [['单位是代码行', 'totalLoc'], ['输入必须收敛', '--include'], ['冲突以 port 为准', 'fail-closed']]) {
    for (const token of pair) assert.ok(text.includes(token), '缺少子句词 ' + token);
  }
});

test('13 decision-rules 用既定口径措辞且不再自称原文', () => {
  const text = readFileSync(decisionPath, 'utf8');
  assert.ok(text.includes('既定口径'));
  assert.ok(text.includes('术语不可改写'));
  assert.ok(!text.includes('原文'));
});

test('24 decision-rules 采用切片级 ROI 准入', () => {
  const text = readFileSync(decisionPath, 'utf8');
  for (const token of ['setupCost', 'autoLines', 'closureFiles ≤ 20', '系数']) {
    assert.ok(text.includes(token), 'decision-rules.md 缺少 ' + token);
  }
  assert.ok(text.includes('切片级 ROI'), '缺少新节标题');
  assert.ok(readFileSync(operationsPath, 'utf8').includes('autoLines < setupCost'), 'operations.md 未同步 ROI 判据');
});

test('26 子代理切片流水线骨架完整且被两版 SKILL 引用', () => {
  const file = join(skillDir, 'references', 'slice-pipeline.md');
  const text = readFileSync(file, 'utf8');
  const marks = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
  for (const mark of marks) assert.ok(text.includes(mark), '缺少步骤 ' + mark);
  for (const word of ['停止条件', '证据清单', '适用与不适用', '派工单模板']) {
    assert.ok(text.includes(word), '缺少节 ' + word);
  }
  assert.ok(text.includes('| 步 | 命令 | 判据 | 回退 |'), '十步表必须是四列');
  const rows = linesOf(file).filter((row) => /^\| [①-⑩]/.test(row));
  assert.equal(rows.length, 10, '十步表应有 10 行，实际 ' + rows.length);
  assert.ok(text.includes('--closure-mode minimal') && text.includes('closureFiles ≤ 20'));
  for (const path of [zhPath, enPath]) {
    assert.ok(readFileSync(path, 'utf8').includes('references/slice-pipeline.md'), path + ' 未链接 slice-pipeline.md');
  }
});

test('27 收口必须落 closure.json（progress 配对）', () => {
  const file = join(skillDir, 'references', 'slice-pipeline.md');
  const text = readFileSync(file, 'utf8');
  for (const token of ['closure.json', 'closureSha256', 'unpaired', '案例目录只放']) {
    assert.ok(text.includes(token), 'slice-pipeline.md 缺少 ' + token);
  }
  assert.ok(/⑩[^\n]*closure\.json/.test(text), '第 ⑩ 步必须要求复制 closure.json');
});

test('25 两版 SKILL 不再有工程级绝对停判', () => {
  for (const path of [zhPath, enPath]) {
    const text = readFileSync(path, 'utf8');
    assert.ok(!text.includes('<15% 停'), path + ' 仍有 <15% 停');
    assert.ok(!text.includes('15% 不做自动转换'), path + ' 仍有 15% 不做自动转换');
    assert.ok(!/15%\s*gate[^\n]*\bstop\b/i.test(text), path + ' 仍有 15% gate stop 表述');
  }
});

test('14 layers 使用 ## 人工点且不再要求 ### 处置', () => {
  const text = readFileSync(layersPath, 'utf8');
  assert.ok(text.includes('## 人工点'));
  assert.ok(!text.includes('### 处置'));
});

test('15 两版都不含旧口径词 UI 骨架', () => {
  assert.ok(!readFileSync(zhPath, 'utf8').includes('UI 骨架'));
  assert.ok(!readFileSync(enPath, 'utf8').includes('UI 骨架'));
});

test('16 extract-closure 命令一律显式带 --closure-mode', () => {
  for (const path of [zhPath, enPath, commandsPath, layersPath, operationsPath]) {
    const offenders = linesOf(path).filter((row) => row.includes('extract-closure') && !row.includes('--closure-mode'));
    assert.deepEqual(offenders, [], path + ' 存在未带 --closure-mode 的命令');
  }
  assert.ok(linesOf(zhPath).some((row) => row.includes('extract-closure') && row.includes('--closure-mode minimal')));
});

test('18 operations.md 存在且被两版 SKILL 引用', () => {
  const opsPath = join(skillDir, 'references', 'operations.md');
  assert.ok(readFileSync(opsPath, 'utf8').trim().length > 0, 'operations.md 不得为空');
  for (const path of [zhPath, enPath]) {
    assert.ok(readFileSync(path, 'utf8').includes('references/operations.md'), path + ' 未引用 operations.md');
  }
});

test('17 两版都不含中文（英文版仅链接标签 Chinese）', () => {
  const text = readFileSync(enPath, 'utf8');
  const chinese = text.split(NL).filter((row, index) => index !== 2 && /[\u4e00-\u9fff]/.test(row));
  assert.deepEqual(chinese, [], '英文版不得出现中文');
});

test('19 模板是通用骨架而非分页示例', () => {
  const tplDir = join(repoRoot, 'templates', 'kotlin-harness');
  const main = readFileSync(join(tplDir, 'Main.example.kt'), 'utf8');
  const lineCount = main.split(NL).length;
  assert.ok(lineCount <= 60, '骨架行数应 <=60，实际 ' + lineCount);
  for (const token of ['scenario', 'pages', 'TODO']) assert.ok(main.includes(token), '骨架缺少 ' + token);
  const readme = readFileSync(join(tplDir, 'README.md'), 'utf8');
  assert.ok(readme.includes('骨架，不是示例业务代码'), 'README 必须声明这是骨架');
  const sample = readFileSync(join(repoRoot, 'cases', 'legado', 'harness', 'pagination', 'Main.kt'), 'utf8');
  assert.ok(sample.split(NL).length >= 150, '旧分页样本应完整保留在 cases/');
  assert.ok(sample.includes('ReaderPaginator'), '旧样本内容不对');
});

test('20 golden 契约写入 layers 与 commands', () => {
  for (const path of [layersPath, commandsPath]) {
    const text = readFileSync(path, 'utf8');
    assert.ok(text.includes('pages:[{text}]'), path + ' 缺少 golden 形状');
    assert.ok(text.includes('JSON 数组'), path + ' 缺少 JSON 数组口径');
  }
});

test('21 转写/适配参数行覆盖 --exclude 与 --include-harness', () => {
  const text = readFileSync(commandsPath, 'utf8');
  assert.ok(text.includes('--allow-text'), 'commands.md 应说明 --allow-text');
  const tp = linesOf(commandsPath).find((row) => row.includes('`apk2hap transcribe-pack`'));
  const ad = linesOf(commandsPath).find((row) => row.includes('`apk2hap adapt-arkts`'));
  assert.ok(tp !== undefined && tp.includes('--exclude') && tp.includes('--include-harness'), 'transcribe-pack 行缺参数');
  assert.ok(ad !== undefined && ad.includes('--exclude') && ad.includes('--include-harness'), 'adapt-arkts 行缺参数');
  assert.ok(tp.includes('slots 5→11'), 'transcribe-pack 行应注明默认排除 harness 的实测影响');
});

test('22 golden 双形状与 harness .java 判定写入 references', () => {
  const layers = readFileSync(layersPath, 'utf8');
  const cmds = readFileSync(commandsPath, 'utf8');
  for (const text of [layers, cmds]) {
    assert.ok(text.includes('results:[{case, value}]'), '缺少 js-ts results 形状');
    assert.ok(text.includes('--allow-text'), '缺少 --allow-text 说明');
  }
  assert.ok(cmds.includes('Main.java') && cmds.includes('*Harness*.java'), 'harness 判定表缺少 .java');
});

test('23 node harness 模板符合 results 契约', () => {
  const file = join(repoRoot, 'templates', 'node-harness', 'harness.example.mjs');
  const text = readFileSync(file, 'utf8');
  assert.ok(text.includes('results:'), '模板必须输出 results 数组');
  assert.ok(!text.includes('result:'), '不得输出旧的标量 result 字段');
  assert.ok(text.includes('TODO'), '模板必须保留 TODO');
  assert.ok(text.includes('骨架'), '模板必须声明这是骨架');
});
