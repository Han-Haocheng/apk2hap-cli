/**
 * cli/adapt-arkts.ts 的黑盒单测：只经由 CLI 契约（参数、退出码、产物、报告）断言。
 * fixture 全部自造（tests/fixtures/adapt-arkts/**），不依赖上游源码。
 *
 * 跑法：node --test tests/adapt-arkts.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const CLI = join(ROOT, 'cli', 'adapt-arkts.ts');
const FIXTURES = join(HERE, 'fixtures', 'adapt-arkts');
const TEMP_DIRS: string[] = [];

interface CliRun {
  status: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): CliRun {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
  return {
    status: result.status === null ? -1 : result.status,
    stdout: result.stdout === null ? '' : result.stdout,
    stderr: result.stderr === null ? '' : result.stderr,
  };
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'adapt-arkts-test-'));
  TEMP_DIRS.push(dir);
  return dir;
}

function readTree(dir: string, prefix = ''): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = join(dir, entry.name);
    const rel = prefix === '' ? entry.name : prefix + '/' + entry.name;
    if (entry.isDirectory()) {
      for (const [key, value] of readTree(absolute, rel)) files.set(key, value);
    } else if (entry.isFile()) {
      files.set(rel, readFileSync(absolute, 'utf8'));
    }
  }
  return files;
}

function fixtureDir(name: string, sub = 'src'): string {
  return join(FIXTURES, name, sub);
}

interface FixtureRun {
  result: CliRun;
  outDir: string;
  report: Record<string, unknown>;
  stdoutJson: Record<string, unknown>;
}

function runFixture(name: string, extraArgs: string[] = []): FixtureRun {
  const base = makeTempDir();
  const outDir = join(base, 'out');
  const reportPath = join(base, 'report.json');
  const result = runCli(['--src', fixtureDir(name), '--out', outDir, '--report', reportPath, '--json', ...extraArgs]);
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null;
  const stdoutJson = result.stdout.trim() === '' ? null : JSON.parse(result.stdout);
  return { result, outDir, report, stdoutJson };
}

function summaryOf(report: Record<string, unknown>): Record<string, number> {
  return report.summary as Record<string, number>;
}

function codesOf(report: Record<string, unknown>): string[] {
  const residuals = report.residuals as Array<{ code: string }>;
  return residuals.map((item) => item.code).sort();
}

test('规则 1/2：多行构造器 + copy -> Options/Patch，插在类 JSDoc 之前', () => {
  const { result, outDir, report } = runFixture('options-basic');
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir);
  const expected = readTree(fixtureDir('options-basic', 'expected'));
  assert.deepEqual([...actual.keys()].sort(), ['alpha.ts']);
  assert.equal(actual.get('alpha.ts'), expected.get('alpha.ts'));

  const summary = summaryOf(report);
  assert.equal(summary.filesScanned, 1);
  assert.equal(summary.filesChanged, 1);
  assert.equal(summary.options, 1);
  assert.equal(summary.patches, 1);
  assert.equal(summary.residuals, 0);

  const text = actual.get('alpha.ts');
  assert.ok(text.indexOf('/** AlphaStyle 的构造参数。 */') < text.indexOf('/** 一段文本的显示样式。 */'));
  assert.ok(text.includes('constructor(options: AlphaStyleOptions) {'));
  assert.ok(text.includes('copy(patch: AlphaStylePatch): AlphaStyle {'));
  assert.ok(!text.includes('copy(patch: Partial'), 'copy 签名里的 Partial 必须换掉');
});

test('规则 1：单行构造器 / 默认值 = {} / 非导出类 / 类之间没有空行也要正确插入', () => {
  const { result, outDir, report } = runFixture('options-variants');
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir).get('beta.ts');
  const expected = readTree(fixtureDir('options-variants', 'expected')).get('beta.ts');
  assert.equal(actual, expected);
  assert.ok(actual.includes('export interface BetaPointOptions {\n  xPx: number;\n  yPx: number;\n}'));
  assert.ok(actual.includes('export interface BetaDefaultsOptions {'));
  assert.ok(actual.includes('constructor(options: BetaDefaultsOptions = {}) {'));
  assert.ok(actual.includes('\n}\n\n/** BetaPair 的构造参数。 */'), '类之间没有空行时插入块前要补一个空行');
  assert.equal(summaryOf(report).options, 3);
  assert.equal(summaryOf(report).patches, 0);
});

test('规则 2：无构造参数时 Patch 取 readonly 实例字段（static 与 getter 不计入）', () => {
  const { result, outDir, report } = runFixture('patch-fields');
  assert.equal(result.status, 0, result.stderr);
  const text = readTree(outDir).get('gamma.ts');
  assert.equal(text, readTree(fixtureDir('patch-fields', 'expected')).get('gamma.ts'));
  assert.ok(text.includes('export interface GammaRectPatch {\n  left?: number;\n  top?: number;\n  right?: number;\n  bottom?: number;\n}'));
  assert.ok(!text.includes('ZERO?: GammaRect'));
  assert.ok(!text.includes('widthPx?: number'), 'getter 不能进 Patch');
  assert.ok(text.includes('export interface GammaMarginOptions'));
  assert.ok(!text.includes('GammaMarginPatch'), '没有 copy 的类不生成 Patch');
  assert.equal(summaryOf(report).patches, 1);
});

test('规则 3：同名 type + as const -> 类型改名 + XMap + 删 as const，值访问与 typeof 保持', () => {
  const { result, outDir, report } = runFixture('pairs');
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir);
  const expected = readTree(fixtureDir('pairs', 'expected'));
  assert.equal(actual.get('pairs.ts'), expected.get('pairs.ts'));

  const pairs = actual.get('pairs.ts');
  assert.ok(pairs.includes('export type GammaAlignValue = "START" | "CENTER";'));
  assert.ok(pairs.includes('export interface GammaAlignMap {\n  readonly START: GammaAlignValue;\n  readonly CENTER: GammaAlignValue;\n}'));
  assert.ok(pairs.includes('export const GammaAlign: GammaAlignMap = {'));
  assert.ok(!pairs.includes('} as const;'), 'as const 必须删掉');
  assert.ok(pairs.includes('export interface GammaVisualValue {'), '对象类型别名要变成 interface');
  assert.ok(pairs.includes('readonly visual: GammaVisualValue;'));
  assert.ok(pairs.includes('GammaVisual.TEXT;'), '值访问 X.KEY 保持');
  assert.ok(!pairs.includes('GammaVisualValue.TEXT'));

  // 文件内值访问一律保持（跨文件的值 import 场景见 pairs-crossfile-value）
  assert.ok(pairs.includes('GammaAlign.CENTER') && pairs.includes('GammaVisual.TEXT') && pairs.includes('GammaAlign.START'), '值位置不能改名');
  assert.ok(!pairs.includes('GammaAlignValue.CENTER'), '成员访问不能改名');
  assert.ok(!pairs.includes('GammaVisualValue.TEXT'), '成员访问不能改名');

  const summary = summaryOf(report);
  assert.equal(summary.renames, 2);
  assert.equal(summary.asConst, 2);
});

test('规则 3：跨文件引用无法安全判定时只报告，不把它改坏', () => {
  const { result, outDir, report } = runFixture('pairs-unsafe');
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir);
  const source = readTree(fixtureDir('pairs-unsafe'));
  assert.deepEqual(actual, source, '不可安全判定时产物必须与输入逐字相同');
  assert.equal(summaryOf(report).renames, 0);
  assert.equal(summaryOf(report).asConst, 0);
  assert.deepEqual(codesOf(report), ['crossfile-type-ref']);
  const residual = (report.residuals as Array<{ hint: string }>)[0];
  assert.ok(residual.hint.includes('re-export') || residual.hint.includes('无法'), residual.hint);
});

test('规则 4：未配对的 as const 只报告，不改内容', () => {
  const { result, outDir, report } = runFixture('asconst-unpaired');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readTree(outDir), readTree(fixtureDir('asconst-unpaired')));
  assert.deepEqual(codesOf(report), ['as-const-unpaired', 'as-const-unpaired', 'as-const-unpaired']);
  assert.equal(summaryOf(report).filesChanged, 0);
});

test('残留清单：globalThis / as unknown / any / 索引取类型 / 内联对象类型 / 剩余 Partial / 嵌套构造器', () => {
  const { result, outDir, report } = runFixture('residuals');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readTree(outDir), readTree(fixtureDir('residuals')));
  const codes = codesOf(report);
  for (const code of ['globalThis', 'as-unknown', 'any-unknown', 'indexed-type-access', 'inline-object-type', 'partial-remaining', 'unsupported-constructor', 'as-const-unpaired']) {
    assert.ok(codes.indexOf(code) >= 0, '缺少残留类型 ' + code + '：' + codes.join(','));
  }
  assert.ok(codes.filter((code) => code === 'any-unknown').length === 2, 'any 与 unknown 各报 1 处');
  assert.ok(codes.filter((code) => code === 'as-const-unpaired').length === 1);
  const residuals = report.residuals as Array<{ file: string; line: number; code: string; hint: string; snippet: string }>;
  for (const item of residuals) {
    assert.equal(item.file, 'zeta.ts');
    assert.ok(Number.isInteger(item.line) && item.line > 0);
    assert.ok(item.hint.length > 0);
    assert.ok(item.snippet.length > 0);
  }
});

test('退出码 3：--fail-on-residual 且有残留', () => {
  const { result } = runFixture('residuals', ['--fail-on-residual']);
  assert.equal(result.status, 3, result.stderr);
});

test('变换异常：已有同名 interface 必须报错（exit 1）而不是覆盖', () => {
  const base = makeTempDir();
  const outDir = join(base, 'out');
  const result = runCli(['--src', fixtureDir('conflict-options'), '--out', outDir]);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('OmegaBoxOptions'), result.stderr);
  assert.ok(result.stderr.includes('拒绝覆盖'), result.stderr);
  assert.ok(!existsSync(outDir), '变换异常时不能写出半成品');
});

test('--ets：输出 .ets 且相对 import 去掉 .ts 后缀（含 side-effect / 默认导入 / 子目录）', () => {
  const { result, outDir, report } = runFixture('ets-imports', ['--ets']);
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir);
  const expected = readTree(fixtureDir('ets-imports', 'expected'));
  assert.deepEqual(actual, expected);
  assert.deepEqual([...actual.keys()].sort(), ['helper.ets', 'imports.ets', 'other/helper2.ets', 'side-effect.ets']);
  const imports = actual.get('imports.ets');
  assert.ok(imports.includes('from "./helper";'));
  assert.ok(imports.includes('import "./side-effect";'));
  assert.ok(imports.includes('from "./other/helper2";'));
  assert.ok(!imports.includes('.ts"'), '不能残留 .ts 说明符');
  assert.equal(summaryOf(report).filesChanged, 4);
});

test('不加 --ets 时保持 .ts 与说明符后缀（供 Node 重放）', () => {
  const { result, outDir } = runFixture('ets-imports');
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir);
  assert.deepEqual([...actual.keys()].sort(), ['helper.ts', 'imports.ts', 'other/helper2.ts', 'side-effect.ts']);
  assert.ok(actual.get('imports.ts').includes('from "./helper.ts";'));
});

test('幂等：对输出再跑一次 filesChanged=0、changes 为空且逐字节相同', () => {
  const first = runFixture('options-basic');
  assert.equal(first.result.status, 0, first.result.stderr);
  const secondBase = makeTempDir();
  const secondOut = join(secondBase, 'out');
  const secondReport = join(secondBase, 'report.json');
  const second = runCli(['--src', first.outDir, '--out', secondOut, '--report', secondReport, '--json']);
  assert.equal(second.status, 0, second.stderr);
  const report = JSON.parse(readFileSync(secondReport, 'utf8'));
  assert.equal(report.summary.filesChanged, 0);
  assert.equal(report.summary.options, 0);
  assert.equal(report.summary.patches, 0);
  assert.deepEqual(report.changes, []);
  assert.deepEqual(readTree(secondOut), readTree(first.outDir));
});

test('幂等：--ets 产物再跑一次也无变化', () => {
  const first = runFixture('ets-imports', ['--ets']);
  const secondBase = makeTempDir();
  const secondOut = join(secondBase, 'out');
  const second = runCli(['--src', first.outDir, '--out', secondOut, '--ets', '--json']);
  assert.equal(second.status, 0, second.stderr);
  const report = JSON.parse(second.stdout);
  assert.equal(report.summary.filesChanged, 0);
  assert.deepEqual(report.changes, []);
  assert.deepEqual(readTree(secondOut), readTree(first.outDir));
});

test('确定性：两次独立运行产物与报告逐字节相同', () => {
  const first = runFixture('pairs');
  const second = runFixture('pairs');
  assert.deepEqual(readTree(first.outDir), readTree(second.outDir));
  const normalize = (report: Record<string, unknown>): string => JSON.stringify(report);
  assert.equal(normalize(first.report), normalize(second.report));
  assert.equal(first.result.stdout, second.result.stdout);
});

test('src 永不被修改', () => {
  const before = readTree(fixtureDir('pairs'));
  const beforeKeys = [...before.keys()].sort();
  runFixture('pairs');
  const after = readTree(fixtureDir('pairs'));
  assert.deepEqual([...after.keys()].sort(), beforeKeys);
  for (const [key, value] of before) assert.equal(after.get(key), value, 'src 被改动了：' + key);
});

test('报告结构：summary 含既有 7 个计数 + outFiles/transforms，changes/residuals 字段齐全', () => {
  const { report, stdoutJson } = runFixture('pairs');
  assert.deepEqual(Object.keys(report).sort(), ['changes', 'excludedFiles', 'harnessFiles', 'importTypeRewrites', 'residuals', 'summary']);
  assert.ok(Array.isArray(report.importTypeRewrites));
  assert.deepEqual(Object.keys(report.summary).sort(), ['asConst', 'excludedFiles', 'filesChanged', 'filesScanned', 'harnessResiduals', 'options', 'outFiles', 'patches', 'renames', 'residuals', 'transforms']);
  assert.deepEqual(stdoutJson, report, '--json 的 stdout 必须等于 --report 写出的 JSON');

  const changes = report.changes as Array<{ file: string; line: number; rule: string }>;
  assert.ok(changes.length > 0);
  for (const change of changes) {
    assert.ok(typeof change.file === 'string' && change.file.length > 0);
    assert.ok(Number.isInteger(change.line) && change.line > 0);
    assert.ok(['constructor-options', 'copy-patch', 'type-rename', 'type-ref', 'map-interface', 'ets-import', 'extension-rename'].indexOf(change.rule) >= 0);
  }
  const ruleCount = (rule: string): number => changes.filter((item) => item.rule === rule).length;
  assert.equal(ruleCount('constructor-options'), 1);
  assert.equal(ruleCount('type-rename'), 2);
  assert.equal(ruleCount('map-interface'), 2);
});

test('用法错误 -> 退出码 2；--help -> 0 且打印用法', () => {
  const base = makeTempDir();
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('--src'));
  assert.ok(help.stdout.includes('退出码'));

  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['--out', join(base, 'out')]).status, 2);
  assert.equal(runCli(['--src', fixtureDir('pairs')]).status, 2);
  assert.equal(runCli(['--src', fixtureDir('pairs'), '--out', join(base, 'out'), '--nope']).status, 2);
  assert.equal(runCli(['--src', fixtureDir('pairs'), '--out']).status, 2);
  assert.equal(runCli(['--src', join(base, 'missing'), '--out', join(base, 'out')]).status, 2);

  const equal = runCli(['--src', fixtureDir('pairs'), '--out', fixtureDir('pairs')]);
  assert.equal(equal.status, 2);
  assert.ok(equal.stderr.includes('--src'), equal.stderr);

  const nested = runCli(['--src', fixtureDir('pairs'), '--out', join(fixtureDir('pairs'), 'generated')]);
  assert.equal(nested.status, 2);
});

test('嵌套相对路径保留', () => {
  const { outDir } = runFixture('ets-imports', ['--ets']);
  assert.ok(existsSync(join(outDir, 'other', 'helper2.ets')));
  const rel = relative(outDir, join(outDir, 'other', 'helper2.ets')).split(sep).join('/');
  assert.equal(rel, 'other/helper2.ets');
});

test('规则 3 P0 回归：值位置一律不改名，产物 node 运行无 ReferenceError', () => {
  const { result, outDir, report } = runFixture('pairs-values');
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir);
  const expected = readTree(fixtureDir('pairs-values', 'expected'));
  assert.equal(actual.get('tone.ts'), expected.get('tone.ts'));

  const text = actual.get('tone.ts');
  // 类型位置：改名
  assert.ok(text.includes('export type ToneValue'));
  assert.ok(text.includes('export interface ToneMap'));
  assert.ok(text.includes('export const Tone: ToneMap = {'));
  assert.ok(text.includes('export const typed: ToneValue = "A";'));
  assert.ok(text.includes('viaParam(value: ToneValue): ToneValue'));
  // 值位置：一律保持 Tone
  const valueLines = [
    'export const alias = Tone;',
    'export const shorthand = { Tone };',
    'export const keyed = { Tone: 1 };',
    'export const member = Tone.A;',
    'export const arg = String(Tone);',
    'export const arrayed = [Tone, Tone];',
    '  return Tone;',
    'export const negated = !Tone;',
  ];
  for (const line of valueLines) assert.ok(text.includes(line), '值位置被误改：' + line);
  assert.ok(!text.includes('ToneValue.A'), '成员访问不能改名');
  assert.ok(!text.includes('{ ToneValue }'), '对象简写不能改名');

  // 运行时：产物能被 node 直接跑（类型语法可擦除），不能 ReferenceError
  const run = spawnSync(process.execPath, [join(outDir, 'tone.ts')], { encoding: 'utf8' });
  assert.equal(run.status, 0, 'node 运行产物失败：' + (run.stderr === null ? '' : run.stderr));
  assert.ok(!String(run.stderr).includes('ReferenceError'));

  assert.equal(summaryOf(report).renames, 1);
  assert.equal(summaryOf(report).residuals, 0);
});

test('规则 3 跨文件：import type 且全是类型用法 -> 两边都改名（含 import 说明符）', () => {
  const { result, outDir, report } = runFixture('pairs-crossfile-type');
  assert.equal(result.status, 0, result.stderr);
  const actual = readTree(outDir);
  const expected = readTree(fixtureDir('pairs-crossfile-type', 'expected'));
  assert.equal(actual.get('tone.ts'), expected.get('tone.ts'));
  assert.equal(actual.get('consumer.ts'), expected.get('consumer.ts'));

  const consumer = actual.get('consumer.ts');
  assert.ok(consumer.includes('import type { ToneValue } from "./tone.ts";'));
  assert.ok(consumer.includes('export const typed: ToneValue = "A";'));
  assert.ok(consumer.includes('pick(value: ToneValue): ToneValue'));
  assert.equal(summaryOf(report).renames, 1);
  assert.equal(summaryOf(report).residuals, 0);
});

test('规则 3 跨文件：值 import -> 不改，诚实上报 crossfile-type-ref', () => {
  const { result, outDir, report } = runFixture('pairs-crossfile-value');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readTree(outDir), readTree(fixtureDir('pairs-crossfile-value')));
  assert.deepEqual(codesOf(report), ['crossfile-type-ref']);
  const residual = (report.residuals as Array<{ hint: string }>)[0];
  assert.ok(residual.hint.includes('值 import'), residual.hint);
  assert.equal(summaryOf(report).renames, 0);
  assert.equal(summaryOf(report).asConst, 0);
});

test('fixture 目录里没有受版权限制的上游源码（自造标记）', () => {
  const files = readTree(FIXTURES);
  for (const [key, value] of files) {
    if (!key.endsWith('.ts') && !key.endsWith('.ets')) continue;
    assert.ok(value.includes('自造 fixture'), 'fixture 缺少自造标记：' + key);
  }
  assert.ok(files.size >= 20);
});


test('摘要措辞：区分「输出文件数」与「实际变换处数」，transforms=0 不出现「改动」', () => {
  const plainDir = makeTempDir();
  const plainSrc = join(plainDir, 'src');
  mkdirSync(plainSrc, { recursive: true });
  writeFileSync(join(plainSrc, 'plain.ts'), 'export const answer = 42;' + String.fromCharCode(10), 'utf8');
  const plainReportPath = join(plainDir, 'report.json');
  const plain = runCli(['--src', plainSrc, '--out', join(plainDir, 'out'), '--report', plainReportPath]);
  assert.equal(plain.status, 0, plain.stderr);
  const plainReport = JSON.parse(readFileSync(plainReportPath, 'utf8')) as { summary: Record<string, number> };
  assert.equal(plainReport.summary.outFiles, 1);
  assert.equal(plainReport.summary.transforms, 0);
  assert.match(plain.stdout, /无变换，仅输出 1 个文件/);
  assert.equal(plain.stdout.includes('改动'), false, '摘要不应出现「改动」：' + plain.stdout);

  const pairDir = makeTempDir();
  const pairReportPath = join(pairDir, 'report.json');
  const pair = runCli(['--src', fixtureDir('options-basic'), '--out', join(pairDir, 'out'), '--report', pairReportPath]);
  assert.equal(pair.status, 0, pair.stderr);
  const pairReport = JSON.parse(readFileSync(pairReportPath, 'utf8')) as { summary: Record<string, number> };
  const s = pairReport.summary;
  assert.equal(s.transforms, s.options + s.patches + s.renames + s.asConst);
  assert.ok(s.transforms > 0);
  assert.equal(s.outFiles, s.filesScanned);
  assert.match(pair.stdout, /变换：\d+ 处（options=\d+ patches=\d+ renames=\d+ asConst=\d+），涉及 \d+ 个文件/);
  assert.match(pair.stdout, /输出：\d+ 个文件/);
  assert.equal(pair.stdout.includes('改动'), false, '摘要不应出现「改动」：' + pair.stdout);
});
test('--exclude <glob>：从扫描面排除文件（basename 与 ** 两种写法），不产出不计残留', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(join(src, 'fixtures'), { recursive: true });
  writeFileSync(join(src, 'main.ts'), 'export const answer = 42;' + String.fromCharCode(10), 'utf8');
  writeFileSync(join(src, 'replay.ts'), 'export const bad = globalThis as any;' + String.fromCharCode(10), 'utf8');
  writeFileSync(join(src, 'fixtures', 'noisy.ts'), 'export const bad2 = globalThis as any;' + String.fromCharCode(10), 'utf8');

  const onlyReplay = runCli(['--src', src, '--out', join(dir, 'o1'), '--exclude', 'replay.ts', '--fail-on-residual', '--json']);
  assert.equal(onlyReplay.status, 3, '排除 replay 后 fixtures/noisy.ts 的残留仍算主体');
  const r1 = JSON.parse(onlyReplay.stdout) as { summary: { filesScanned: number; outFiles: number; residuals: number; excludedFiles: number }; excludedFiles: string[] };
  assert.equal(r1.summary.filesScanned, 2);
  assert.deepEqual(r1.excludedFiles, ['replay.ts']);
  assert.equal(r1.summary.excludedFiles, 1);
  assert.equal(r1.summary.outFiles, 2, '被排除的文件不产出');
  assert.equal(r1.summary.residuals, 2, 'noisy.ts 的 globalThis+any 仍计入主体');
  assert.equal(existsSync(join(dir, 'o1', 'replay.ts')), false);

  const both = runCli(['--src', src, '--out', join(dir, 'o2'), '--exclude', 'replay.ts', '--exclude', '**/noisy.ts', '--fail-on-residual', '--json']);
  assert.equal(both.status, 0, both.stderr);
  const r2 = JSON.parse(both.stdout) as { summary: { filesScanned: number; outFiles: number; residuals: number; excludedFiles: number }; excludedFiles: string[] };
  assert.equal(r2.summary.filesScanned, 1);
  assert.equal(r2.summary.outFiles, 1);
  assert.equal(r2.summary.residuals, 0);
  assert.deepEqual(r2.excludedFiles, ['fixtures/noisy.ts', 'replay.ts']);
});

test('默认 harness：replay/harness 进 harnessFiles[]、主体残留 0、--fail-on-residual exit 0', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(join(src, 'fixtures'), { recursive: true });
  writeFileSync(join(src, 'main.ts'), 'export const answer = 42;' + String.fromCharCode(10), 'utf8');
  writeFileSync(join(src, 'replay.ts'), 'export const bad = globalThis as any;' + String.fromCharCode(10), 'utf8');
  writeFileSync(join(src, 'fixtures', 'smoke-harness.ts'), 'export const ok = 1;' + String.fromCharCode(10), 'utf8');

  const json = runCli(['--src', src, '--out', join(dir, 'o1'), '--fail-on-residual', '--json']);
  assert.equal(json.status, 0, 'harness 残留不得让 --fail-on-residual 变红：' + json.stderr);
  const report = JSON.parse(json.stdout) as {
    summary: { filesScanned: number; outFiles: number; residuals: number; harnessResiduals: number; excludedFiles: number };
    harnessFiles: Array<{ file: string; reason: string; residuals: number }>;
  };
  assert.equal(report.summary.filesScanned, 3);
  assert.equal(report.summary.outFiles, 3, 'harness 文件照常输出');
  assert.equal(report.summary.residuals, 0, '主体残留 0');
  assert.equal(report.summary.harnessResiduals, 2, 'replay.ts 的 globalThis+any 计到 harness');
  assert.deepEqual(report.harnessFiles.map((item) => item.file), ['fixtures/smoke-harness.ts', 'replay.ts']);
  const replay = report.harnessFiles.find((item) => item.file === 'replay.ts');
  assert.ok(replay !== undefined && replay.reason.includes('replay') && replay.residuals === 2);

  const human = runCli(['--src', src, '--out', join(dir, 'o2')]);
  assert.equal(human.status, 0, human.stderr);
  assert.ok(human.stdout.includes('转写主体残留 0 处 / 已排除 harness 2 文件'), human.stdout);
  assert.ok(human.stdout.includes('harness 文件残留 2 处，不计入判定'), human.stdout);
  assert.ok(human.stdout.includes('门禁：无残留'), human.stdout);
});

test('--include-harness 关闭默认分类：同一 fixture 残留回到主体、exit 3（前后对照）', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'main.ts'), 'export const answer = 42;' + String.fromCharCode(10), 'utf8');
  writeFileSync(join(src, 'replay.ts'), 'export const bad = globalThis as any;' + String.fromCharCode(10), 'utf8');

  const off = runCli(['--src', src, '--out', join(dir, 'before'), '--fail-on-residual', '--json']);
  assert.equal(off.status, 0);
  const before = JSON.parse(off.stdout) as { summary: { residuals: number; harnessResiduals: number } };
  assert.equal(before.summary.residuals, 0);
  assert.equal(before.summary.harnessResiduals, 2);

  const on = runCli(['--src', src, '--out', join(dir, 'after'), '--fail-on-residual', '--include-harness', '--json']);
  assert.equal(on.status, 3, '--include-harness 后 replay.ts 残留回到主体');
  const after = JSON.parse(on.stdout) as { summary: { residuals: number; harnessResiduals: number }; harnessFiles: unknown[] };
  assert.equal(after.summary.residuals, 2);
  assert.equal(after.summary.harnessResiduals, 0);
  assert.deepEqual(after.harnessFiles, []);

  const human = runCli(['--src', src, '--out', join(dir, 'human'), '--include-harness']);
  assert.ok(human.stdout.includes('转写主体残留 2 处 / 已排除 harness 0 文件'), human.stdout);
});

test('摘要与报告：主体残留/已排除 harness 分开写，--exclude 也在摘要里提示', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(join(src, 'fixtures'), { recursive: true });
  writeFileSync(join(src, 'main.ts'), 'export const bad = globalThis as any;' + String.fromCharCode(10), 'utf8');
  writeFileSync(join(src, 'replay.ts'), 'export const bad2 = globalThis as any;' + String.fromCharCode(10), 'utf8');
  writeFileSync(join(src, 'fixtures', 'noisy.ts'), 'export const bad3 = globalThis as any;' + String.fromCharCode(10), 'utf8');

  const human = runCli(['--src', src, '--out', join(dir, 'o1'), '--exclude', 'fixtures/noisy.ts']);
  assert.equal(human.status, 0, human.stderr);
  assert.ok(human.stdout.includes('转写主体残留 2 处 / 已排除 harness 1 文件'), human.stdout);
  assert.ok(human.stdout.includes('--exclude 排除 1 文件：fixtures/noisy.ts'), human.stdout);
  assert.equal(human.stdout.includes('门禁：无残留'), false, '主体有残留时不得写无残留');
  const report = JSON.parse(runCli(['--src', src, '--out', join(dir, 'o2'), '--exclude', 'fixtures/noisy.ts', '--json']).stdout) as {
    summary: { residuals: number; harnessResiduals: number; excludedFiles: number };
    harnessFiles: Array<{ file: string }>;
    excludedFiles: string[];
  };
  assert.equal(report.summary.residuals, 2);
  assert.equal(report.summary.harnessResiduals, 2);
  assert.equal(report.summary.excludedFiles, 1);
  assert.deepEqual(report.harnessFiles.map((item) => item.file), ['replay.ts']);
  assert.deepEqual(report.excludedFiles, ['fixtures/noisy.ts']);
});
after(() => {
  while (TEMP_DIRS.length > 0) {
    const dir = TEMP_DIRS.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

test('--ets：只改扩展名的文件以 extension-rename 计入 changes[]，filesChanged 与 changes[] 一致', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'main.ts'), 'import { helper } from "./helper.ts";\nexport const value = helper();\n', 'utf8');
  writeFileSync(join(src, 'helper.ts'), 'export const helper = () => 1;\n', 'utf8');
  const outDir = join(dir, 'out');
  const result = runCli(['--src', src, '--out', outDir, '--ets', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as {
    summary: { filesChanged: number };
    changes: Array<{ file: string; line: number; rule: string }>;
  };
  assert.equal(summaryOf(report as unknown as Record<string, unknown>).filesChanged, 2);
  // 回归 #7：两个变更文件各 1 条 change（main.ts 的 ets-import + helper.ts 的 extension-rename），数量必须对得上
  assert.equal(report.changes.length, report.summary.filesChanged);
  assert.equal(new Set(report.changes.map((change) => change.file)).size, report.summary.filesChanged);
  const byRule = new Map(report.changes.map((change) => [change.rule, change.file]));
  assert.equal(byRule.get('ets-import'), 'main.ts');
  assert.equal(byRule.get('extension-rename'), 'helper.ts');
  const renameRow = report.changes.find((change) => change.rule === 'extension-rename');
  assert.ok(renameRow !== undefined);
  assert.equal(renameRow!.line, 1);
  assert.ok(existsSync(join(outDir, 'main.ets')) && existsSync(join(outDir, 'helper.ets')));
  // 幂等：对 .ets 产物再跑一次应无变更
  const second = runCli(['--src', outDir, '--out', join(dir, 'out2'), '--ets', '--json']);
  const secondReport = JSON.parse(second.stdout) as { summary: { filesChanged: number }; changes: unknown[] };
  assert.equal(secondReport.summary.filesChanged, 0);
  assert.deepEqual(secondReport.changes, []);
});

// ---------------------------------------------------------------- import type（--ets）

test('--ets import type：仅类型用途的 import 改成 import type；值 import 与已有 import type 不动', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'types.ts'), 'export interface Foo { value: number }\n', 'utf8');
  writeFileSync(join(src, 'helper.ts'), 'export function helper(): number { return 1 }\n', 'utf8');
  writeFileSync(join(src, 'main.ts'), [
    "import { Foo } from './types.ts'",
    "import { helper } from './helper.ts'",
    '',
    'export function run(value: Foo): number {',
    '  return helper() + value.value',
    '}',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(dir, 'out');
  const result = runCli(['--src', src, '--out', outDir, '--ets', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as {
    importTypeRewrites: Array<{ file: string; line: number; specifier: string }>;
    residuals: Array<{ code: string; line: number }>;
    changes: Array<{ file: string; line: number; rule: string }>;
  };
  const main = readFileSync(join(outDir, 'main.ets'), 'utf8');
  assert.ok(main.includes("import type { Foo } from './types'"), main);
  assert.ok(main.includes("import { helper } from './helper'"), '值 import 不能被改');
  assert.deepEqual(report.importTypeRewrites, [{ file: 'main.ts', line: 1, specifier: './types.ts' }]);
  assert.equal(report.residuals.some((item) => item.code === 'import-type-mixed'), false);
  assert.ok(report.changes.some((item) => item.rule === 'import-type' && item.file === 'main.ts' && item.line === 1));
});

test('--ets import type：类型/值混用不改，报 import-type-mixed residual（可审计）', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'mix.ts'), 'export interface Foo { value: number }\nexport function helper(): number { return 1 }\n', 'utf8');
  writeFileSync(join(src, 'main.ts'), [
    "import { Foo, helper } from './mix.ts'",
    '',
    'export function run(value: Foo): number {',
    '  return helper() + value.value',
    '}',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(dir, 'out');
  const result = runCli(['--src', src, '--out', outDir, '--ets', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as {
    importTypeRewrites: unknown[];
    residuals: Array<{ code: string; line: number; snippet: string }>;
  };
  const main = readFileSync(join(outDir, 'main.ets'), 'utf8');
  assert.ok(main.includes("import { Foo, helper } from './mix'"), '混用不能整句改 import type');
  assert.deepEqual(report.importTypeRewrites, []);
  const mixed = report.residuals.filter((item) => item.code === 'import-type-mixed');
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].line, 1);
  assert.match(mixed[0].snippet, /import/);
});

test('--ets import type：别名、重复 import、default import 都按绑定判定', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'types.ts'), 'export interface Foo { value: number }\nexport default interface Def { n: number }\n', 'utf8');
  writeFileSync(join(src, 'main.ts'), [
    "import { Foo as Bar } from './types.ts'",
    "import { Foo } from './types.ts'",
    "import Def from './types.ts'",
    '',
    'export function run(a: Bar, b: Foo, c: Def): number {',
    '  return a.value + b.value + c.n',
    '}',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(dir, 'out');
  const result = runCli(['--src', src, '--out', outDir, '--ets', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as { importTypeRewrites: Array<{ file: string; line: number; specifier: string }>; residuals: unknown[] };
  const main = readFileSync(join(outDir, 'main.ets'), 'utf8');
  assert.ok(main.includes("import type { Foo as Bar } from './types'"), main);
  assert.ok(main.includes("import type { Foo } from './types'"));
  assert.ok(main.includes("import type Def from './types'"));
  assert.equal(report.importTypeRewrites.length, 3);
  assert.deepEqual(report.residuals, []);
});

test('--ets import type：混用里的不确定用法不改也不误报成纯值（保守）；两次运行确定性/幂等', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'types.ts'), 'export interface Foo { value: number }\n', 'utf8');
  writeFileSync(join(src, 'helper.ts'), 'export const pick: unique symbol = Symbol()\n', 'utf8');
  writeFileSync(join(src, 'main.ts'), [
    "import { Foo } from './types.ts'",
    '',
    'export function run(value: Foo): number {',
    '  return value.value',
    '}',
    '',
  ].join('\n'), 'utf8');
  const first = runCli(['--src', src, '--out', join(dir, 'out1'), '--ets', '--json']);
  const second = runCli(['--src', src, '--out', join(dir, 'out2'), '--ets', '--json']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(join(dir, 'out1', 'main.ets'), 'utf8'), readFileSync(join(dir, 'out2', 'main.ets'), 'utf8'));
  assert.equal(first.stdout, second.stdout, '两次 --json 报告必须逐字节相同');
  // 幂等：对 .ets 产物再跑一次，不应再改
  const third = runCli(['--src', join(dir, 'out1'), '--out', join(dir, 'out3'), '--ets', '--json']);
  const thirdReport = JSON.parse(third.stdout) as { importTypeRewrites: unknown[]; changes: unknown[] };
  assert.deepEqual(thirdReport.importTypeRewrites, []);
  assert.deepEqual(thirdReport.changes, []);
});

test('非 --ets：不做 import type 改写（保持 .ts 说明符与原 import）', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'types.ts'), 'export interface Foo { value: number }\n', 'utf8');
  writeFileSync(join(src, 'main.ts'), [
    "import { Foo } from './types.ts'",
    '',
    'export function run(value: Foo): number {',
    '  return value.value',
    '}',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(dir, 'out');
  const result = runCli(['--src', src, '--out', outDir, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as { importTypeRewrites: unknown[] };
  const main = readFileSync(join(outDir, 'main.ts'), 'utf8');
  assert.ok(main.includes("import { Foo } from './types.ts'"), main);
  assert.deepEqual(report.importTypeRewrites, []);
});

test('--ets import type 与跨文件改名兼容：类型-only 值 import 先改 import type，再完成改名', () => {
  const dir = makeTempDir();
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'tone.ts'), [
    'export type Tone = "A" | "B";',
    '',
    'export const Tone = {',
    '  A: "A",',
    '  B: "B",',
    '} as const;',
    '',
  ].join('\n'), 'utf8');
  writeFileSync(join(src, 'consumer.ts'), [
    "import { Tone } from './tone.ts';",
    '',
    'export const typed: Tone = "A";',
    '',
  ].join('\n'), 'utf8');
  const outDir = join(dir, 'out');
  const result = runCli(['--src', src, '--out', outDir, '--ets', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as {
    importTypeRewrites: Array<{ file: string; line: number }>;
    residuals: Array<{ code: string }>;
  };
  const consumer = readFileSync(join(outDir, 'consumer.ets'), 'utf8');
  const tone = readFileSync(join(outDir, 'tone.ets'), 'utf8');
  assert.ok(consumer.includes('import type { ToneValue } from \'./tone\';'), consumer);
  assert.ok(consumer.includes('export const typed: ToneValue = "A";'));
  assert.ok(tone.includes('export type ToneValue = "A" | "B";'));
  assert.equal(report.residuals.some((item) => item.code === 'crossfile-type-ref'), false);
});
