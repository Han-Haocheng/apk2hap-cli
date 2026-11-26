
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** 直接测 cli/arkts-query.ts：fixture SDK/rules/project + 真实 SDK smoke（缺 SDK 时跳过）。 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(repoRoot, 'cli', 'arkts-query.ts');
const REAL_SDK = '/mnt/d/Project/legado-with-MD3/.ohos-sdk/linux/26.0.0';

interface TestHooks {
  after(fn: () => void): void;
}

function makeTmp(t: TestHooks, prefix = 'arkts-query-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(root: string, rel: string, content: string): void {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function run(args: string[]) {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function runJson(args: string[]) {
  const res = run([...args, '--json']);
  assert.equal(res.code, 0, res.stderr);
  return JSON.parse(res.stdout) as {
    ok: boolean;
    kind: string;
    sdk: { apiVersion: string; platformVersion: string; version: string; releaseType: string };
    project: { compileSdkVersion: string; match: boolean } | null;
    index: { built: boolean; files: number; declarations: number };
    counts: { api: number; rules: number; platform: number; mappings: number; results: number };
    results: Array<Record<string, any>>;
  };
}

const SDK_META = JSON.stringify({ apiVersion: '26', platformVersion: '26.0.0', version: '26.0.0.38', releaseType: 'Beta' }, null, 2) + '\n';

const RELATIONAL_DTS = [
  '/**',
  ' * The relational database module.',
  ' * @since 10',
  ' */',
  'declare namespace relationalStore {',
  '  /**',
  '   * RDB store interface.',
  '   * @since 10',
  '   * @permission ohos.permission.DISTRIBUTED_DATASYNC',
  '   */',
  '  interface RdbStore {',
  '    /** Execute SQL. @since 10 */',
  '    executeSql(sql: string, bindArgs: Array<ValueType>): Promise<void>;',
  '  }',
  '',
  '  /** Predicates for RDB queries. @since 10 */',
  '  interface RdbPredicates {',
  '    equalTo(field: string, value: ValueType): RdbPredicates;',
  '  }',
  '',
  '  /** Value type. @since 10 */',
  '  type ValueType = number | string | boolean;',
  '',
  '  /**',
  '   * Get an RDB store.',
  '   * @since 10',
  '   */',
  '  function getRdbStore(context: object, config: object): Promise<RdbStore>;',
  '}',
  '',
].join('\n');

const UIABILITY_DTS = [
  '/**',
  ' * UI ability.',
  ' * @since 9',
  ' */',
  'export declare class UIAbility {',
  '  context: object;',
  '  /** Called when the ability is created. @since 9 */',
  '  onCreate(want: object, launchParam: object): void;',
  '}',
  '',
].join('\n');

const PREFERENCES_DTS = [
  '/**',
  ' * The preferences module.',
  ' * @since 9',
  ' */',
  'declare namespace preferences {',
  '  /** Preferences interface. @since 9 */',
  '  interface Preferences {',
  '    get(key: string, defValue: ValueType): Promise<ValueType>;',
  '  }',
  '',
  '  /** Value type. @since 9 */',
  '  type ValueType = number | string | boolean;',
  '',
  '  /** Get preferences. @since 9 */',
  '  function getPreferences(context: object, name: string): Promise<Preferences>;',
  '}',
  '',
].join('\n');

const COMPONENT_DTS = [
  '/** Common method. @since 8 */',
  'declare interface CommonMethod {',
  '  width(value: number): CommonMethod;',
  '}',
  '',
  '/** Button component. @since 7 */',
  'declare class Button {',
  '  label(value: string): Button;',
  '}',
  '',
].join('\n');

const ARKTS_DETS = [
  '/**',
  ' * Collections namespace.',
  ' * @since 12',
  ' */',
  'declare namespace collections {',
  '  /** Array collection. @since 12 */',
  '  class Array<T> {',
  '    length: number;',
  '  }',
  '}',
  '',
].join('\n');

function makeSdk(dir: string): string {
  put(dir, 'ets/oh-uni-package.json', SDK_META);
  put(dir, 'ets/api/@ohos.data.relationalStore.d.ts', RELATIONAL_DTS);
  put(dir, 'ets/api/@ohos.app.ability.UIAbility.d.ts', UIABILITY_DTS);
  put(dir, 'ets/api/@ohos.data.preferences.d.ts', PREFERENCES_DTS);
  put(dir, 'ets/component/common.d.ts', COMPONENT_DTS);
  put(dir, 'ets/kits/@kit.ArkData.d.ts', "export { relationalStore } from '../api/@ohos.data.relationalStore';\n");
  put(dir, 'ets/arkts/@arkts.collections.d.ets', ARKTS_DETS);
  return dir;
}

const MAPPING_MD = [
  '# Android → ArkTS API 映射',
  '',
  '## 数据',
  '',
  '| Android | HarmonyOS | kind | automation | note |',
  '|---|---|---|---|---|',
  '| `RoomDatabase` | `relationalStore.RdbStore` | symbol | measured | 用 executeSql 的 Promise 版 |',
  '| `SharedPreferences` | `preferences.getPreferences` | method | inferred | 记得 flush |',
  '| `Activity` | `UIAbility` | symbol | measured | windowStage.loadContent |',
  '',
  '## 无对应（manual）',
  '',
  '| Android | 原因 |',
  '|---|---|',
  '| `ContentProvider` | 无直接对应，需 picker + 沙箱复制 |',
  '',
].join('\n');

const RESTRICTIONS_MD = [
  '# ArkTS 严格模式限制清单',
  '',
  '## 规则',
  '',
  '| 规则 | 入口可达 135 | 全量可达 178 | 含义 | 修法 |',
  '|---|---|---|---|---|',
  '| ' + String.fromCharCode(96) + 'arkts-no-as-const' + String.fromCharCode(96) + ' | 8 | 9 | 禁止 as const | 删掉，显式标注 |',
  '| ' + String.fromCharCode(96) + 'arkts-no-globalthis' + String.fromCharCode(96) + ' | 1（WARN） | 1（WARN） | 禁止 globalThis | 改模块级变量 |',
  '',
  '## 平台/运行时限制（测试）',
  '',
  '| ID | 级别 | 含义 | 触发条件 | 绕法 | 来源 |',
  '|---|---|---|---|---|---|',
  '| ' + String.fromCharCode(96) + 'reflect-apply' + String.fromCharCode(96) + ' | error | 禁用 Reflect.apply | 调用 Reflect.apply/call | 显式函数调用 | 用户实测 |',
  '| ' + String.fromCharCode(96) + 'worker-path' + String.fromCharCode(96) + ' | error | Worker 路径必须在 ets/workers | worker 不在 workers/ | 移到 ets/workers | 用户实测 |',
  '| ' + String.fromCharCode(96) + 'main-thread-js' + String.fromCharCode(96) + ' | error | 主线程 JS >3s 触发 AppFreeze | 主线程同步执行超 2.6s | 搬进 Worker | 用户实测 |',
  '| ' + String.fromCharCode(96) + 'no-ohpm-cli' + String.fromCharCode(96) + ' | warn | 设备无 ohpm CLI | 运行时执行 ohpm | 构建期安装依赖 | 用户实测 |',
  '',
].join('\n');

function makeRules(dir: string): string {
  put(dir, 'api-mapping.md', MAPPING_MD);
  put(dir, 'arkts-restrictions.md', RESTRICTIONS_MD);
  return dir;
}

function makeProject(dir: string, compileSdkVersion: string): string {
  put(dir, 'build-profile.json5', '{ "app": { "products": [{ "compileSdkVersion": "' + compileSdkVersion + '" }] } }\n');
  return dir;
}

function snapshotTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      out.set(path, readFileSync(path, 'utf8'));
    }
  };
  walk(root);
  return out;
}

test('无索引自动 build：索引 JSON/元数据生成，SDK 版本元数据正确', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  const report = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'relationalStore']);
  assert.equal(report.ok, true);
  assert.equal(report.index.built, true);
  assert.equal(report.sdk.apiVersion, '26');
  assert.equal(report.sdk.platformVersion, '26.0.0');
  assert.equal(report.sdk.version, '26.0.0.38');
  assert.equal(report.sdk.releaseType, 'Beta');
  assert.ok(existsSync(join(index, 'index.json')));
  assert.ok(existsSync(join(index, 'meta.json')));
  const meta = JSON.parse(readFileSync(join(index, 'meta.json'), 'utf8')) as Record<string, any>;
  assert.equal(meta.tool, 'arkts-query');
  assert.equal(meta.schema, 1);
  assert.equal(meta.sdk.platformVersion, '26.0.0');
  assert.ok(meta.totals.declarations > 0);
  assert.ok(meta.sha256.length === 64);
  assert.ok(report.results.some((row) => row.name === 'relationalStore.RdbStore'));
});

test('索引不含绝对路径 / 不拷 SDK 原文（file 都是 SDK 相对路径，doc 有长度上限）', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--build']);
  const text = readFileSync(join(index, 'index.json'), 'utf8');
  assert.equal(text.includes(sdk), false, '索引不能包含 SDK 绝对路径');
  assert.equal(text.includes(dir), false, '索引不能包含临时目录绝对路径');
  const doc = JSON.parse(text) as { declarations: Array<{ file: string; doc: string; since: string | null }> };
  assert.ok(doc.declarations.length > 0);
  for (const entry of doc.declarations) {
    assert.equal(entry.file.startsWith('ets/'), true, 'file 必须是 SDK 相对路径：' + entry.file);
    assert.equal(entry.file.includes('..'), false);
    assert.ok(entry.doc.length <= 240);
  }
  const uiAbility = doc.declarations.find((entry) => entry.file === 'ets/api/@ohos.app.ability.UIAbility.d.ts');
  assert.ok(uiAbility !== undefined);
  assert.equal(uiAbility!.since, '9');
});

test('构建不写 SDK：构建前后 SDK 文件逐字节不变、无新增文件', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const before = snapshotTree(sdk);
  runJson(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
  const after = snapshotTree(sdk);
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  for (const [path, content] of before) assert.equal(after.get(path), content, 'SDK 被改动了：' + path);
});

test('查询排序：exact > prefix > 子串（doc 命中）', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  const exact = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'RdbStore', '--kind', 'api']);
  assert.equal(exact.results[0].name.endsWith('RdbStore'), true, JSON.stringify(exact.results.slice(0, 2)));

  const prefix = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'Rdb', '--kind', 'api']);
  assert.ok(prefix.results.some((row) => row.name.endsWith('RdbPredicates')));

  const substring = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'relational database', '--kind', 'api']);
  assert.ok(substring.results.length > 0, '应能通过 doc 子串命中');
  assert.equal(substring.results[0].module, '@ohos.data.relationalStore');
});

test('--module 过滤；--kind api/rule/android/all 分别生效', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  const scoped = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'get', '--module', 'preferences']);
  assert.ok(scoped.results.length > 0);
  for (const row of scoped.results) assert.equal(row.module, '@ohos.data.preferences');

  const apiOnly = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'UIAbility', '--kind', 'api']);
  for (const row of apiOnly.results) assert.equal(row.kind, 'api');
  assert.ok(apiOnly.results.some((row) => row.name === 'UIAbility'));

  const ruleOnly = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'as const', '--kind', 'rule']);
  assert.ok(ruleOnly.results.length > 0);
  for (const row of ruleOnly.results) assert.equal(row.kind, 'rule');

  const androidOnly = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'RoomDatabase', '--kind', 'android']);
  assert.equal(androidOnly.results.length, 1);
  assert.equal(androidOnly.results[0].harmony, 'relationalStore.RdbStore');

  const all = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'UIAbility']);
  assert.ok(all.results.some((row) => row.kind === 'api'));
});

test('--rule / --android 查询：保留 source/automation；warn/error 来自文档', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  const rule = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--rule', 'arkts-no-as-const']);
  assert.equal(rule.results.length, 1);
  assert.equal(rule.results[0].id, 'arkts-no-as-const');
  assert.equal(rule.results[0].severity, 'error');
  assert.equal(rule.results[0].fix, '删掉，显式标注');
  assert.match(String(rule.results[0].source), /arkts-restrictions\.md/);

  const warn = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--rule', 'globalthis']);
  assert.equal(warn.results[0].severity, 'warn');

  const android = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--android', 'RoomDatabase']);
  assert.equal(android.results.length, 1);
  assert.equal(android.results[0].android, 'RoomDatabase');
  assert.equal(android.results[0].harmony, 'relationalStore.RdbStore');
  assert.equal(android.results[0].automation, 'measured');
  assert.equal(android.results[0].mappingKind, 'symbol');
  assert.equal(android.results[0].deprecated, false);
  assert.match(String(android.results[0].source), /api-mapping\.md/);
});

test('--rules-dir 生成 rules/*.json：schema/source/sourceSha256 齐全，确定性', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  runJson(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
  const mappings = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  const ruleDoc = JSON.parse(readFileSync(join(rules, 'arkts-rules.json'), 'utf8')) as Record<string, any>;
  assert.equal(mappings.schema, 2);
  assert.equal(mappings.sourceSha256, createHash('sha256').update(MAPPING_MD, 'utf8').digest('hex'));
  assert.equal(mappings.mappings.length, 4);
  assert.equal(mappings.manualRules.length, 1);
  assert.deepEqual(mappings.mappings.find((item: Record<string, any>) => item.kind === 'none'), {
    android: 'ContentProvider', harmony: '—', kind: 'none', automation: 'manual-only',
    note: '无直接对应，需 picker + 沙箱复制', source: 'api-mapping.md#无对应-manual', deprecated: false,
  });
  assert.equal(ruleDoc.schema, 1);
  assert.equal(ruleDoc.rules.length, 6);
  assert.equal(ruleDoc.rules.filter((item: Record<string, any>) => item.kind === 'platform').length, 4);
  assert.ok(ruleDoc.rules.some((item: Record<string, any>) => item.id === 'arkts-no-globalthis' && item.severity === 'warn'));
  assert.equal(JSON.stringify(mappings).includes(dir), false);
});

test('平台/运行时限制：--kind platform / --query / --rule 命中；rule 模式不混入', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');

  const refl = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'Reflect', '--kind', 'platform']);
  assert.equal(refl.kind, 'platform');
  assert.equal(refl.counts.rules, 2);
  assert.equal(refl.counts.platform, 4);
  assert.equal(refl.results.length, 1);
  const row = refl.results[0] as Record<string, any>;
  assert.equal(row.id, 'reflect-apply');
  assert.equal(row.kind, 'rule');
  assert.equal(row.ruleKind, 'platform');
  assert.equal(row.platform, true);
  assert.equal(row.severity, 'error');
  assert.ok(String(row.trigger).length > 0, '平台限制必须带触发条件');
  assert.match(String(row.source), /arkts-restrictions\.md#platform/);

  const worker = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'worker', '--kind', 'platform']);
  assert.ok(worker.results.some((item) => item.id === 'worker-path'));

  const appfreeze = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'AppFreeze', '--kind', 'platform']);
  assert.deepEqual(appfreeze.results.map((item) => item.id), ['main-thread-js']);

  const ohpm = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'ohpm', '--kind', 'platform']);
  assert.ok(ohpm.results.some((item) => item.id === 'no-ohpm-cli'));

  const ruleOnly = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'Reflect', '--kind', 'rule']);
  assert.equal(ruleOnly.results.length, 0, '--kind rule 不能混入平台限制');

  const byRule = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--rule', 'reflect-apply']);
  assert.equal(byRule.kind, 'platform');
  assert.equal(byRule.results[0].platform, true);

  const old = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--rule', 'arkts-no-as-const']);
  assert.equal(old.kind, 'rule');
  assert.equal(old.results[0].ruleKind, 'rule');
  assert.equal(old.results[0].platform, false);
});

test('真实 rules：7 条编译器 + 4 条平台，--build 确定性', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  copyFileSync(join(repoRoot, 'rules', 'arkts-restrictions.md'), join(rules, 'arkts-restrictions.md'));
  copyFileSync(join(repoRoot, 'rules', 'api-mapping.md'), join(rules, 'api-mapping.md'));
  const index = join(dir, 'index');

  runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--build']);
  const rulesPath = join(rules, 'arkts-rules.json');
  const first = readFileSync(rulesPath, 'utf8');
  const doc = JSON.parse(first) as { rules: Array<Record<string, any>> };
  assert.equal(doc.rules.length, 11);
  const ids = doc.rules.map((item) => String(item.id));
  for (const id of ['arkts-no-untyped-obj-literals', 'arkts-no-obj-literals-as-types', 'arkts-unique-names', 'arkts-no-as-const', 'arkts-no-globalthis', 'arkts-no-any-unknown', 'arkts-no-aliases-by-index']) {
    assert.ok(ids.includes(id), '缺少旧规则：' + id);
  }
  for (const id of ['reflect-apply', 'worker-path', 'main-thread-js', 'no-ohpm-cli']) {
    assert.ok(ids.includes(id), '缺少平台限制：' + id);
  }
  const platform = doc.rules.filter((item) => item.kind === 'platform');
  assert.equal(platform.length, 4);
  for (const item of platform) {
    assert.equal(item.platform, true);
    assert.equal(typeof item.trigger, 'string');
    assert.ok(String(item.trigger).length > 0);
    assert.match(String(item.source), /arkts-restrictions\.md#platform/);
  }
  assert.equal(doc.rules.filter((item) => item.kind === 'rule').length, 7);
  const counts = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'AppFreeze', '--kind', 'platform']);
  assert.equal(counts.counts.rules, 7);
  assert.equal(counts.counts.platform, 4);

  runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--build']);
  assert.equal(readFileSync(rulesPath, 'utf8'), first, '--build 必须确定性');

  const appfreeze = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'AppFreeze', '--kind', 'platform']);
  assert.deepEqual(appfreeze.results.map((item) => item.id), ['main-thread-js']);
});

test('真实 rules：android-equivalence schema 2 契约自洽、可复现、与仓库生成物一致', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  copyFileSync(join(repoRoot, 'rules', 'api-mapping.md'), join(rules, 'api-mapping.md'));
  copyFileSync(join(repoRoot, 'rules', 'arkts-restrictions.md'), join(rules, 'arkts-restrictions.md'));
  const index = join(dir, 'index');
  const jsonPath = join(rules, 'android-equivalence.json');
  runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--build']);
  const first = readFileSync(jsonPath, 'utf8');
  const doc = JSON.parse(first) as Record<string, any>;
  const md = readFileSync(join(repoRoot, 'rules', 'api-mapping.md'), 'utf8');

  assert.equal(doc.schema, 2);
  assert.equal(doc.source, 'api-mapping.md');
  assert.deepEqual(Object.keys(doc).sort(), ['manualRules', 'mappings', 'schema', 'source', 'sourceSha256']);
  assert.equal(doc.sourceSha256, createHash('sha256').update(md, 'utf8').digest('hex'), 'sourceSha256 必须等于 md 实际哈希');
  assert.match(String(doc.sourceSha256), /^[0-9a-f]{64}$/);

  const kinds = new Set(['symbol', 'method', 'architecture', 'none']);
  const automations = new Set(['measured', 'inferred', 'manual-only']);
  const cjk = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
  for (const item of doc.mappings) {
    assert.equal(typeof item.android, 'string');
    assert.ok(String(item.harmony).length > 0, 'harmony 不能为空：' + item.android);
    assert.equal(cjk.test(String(item.harmony)), false, 'harmony 不能含中文散文：' + item.harmony);
    assert.ok(kinds.has(item.kind), 'kind 非法：' + item.kind);
    assert.ok(automations.has(item.automation), 'automation 非法：' + item.automation);
    assert.equal(typeof item.deprecated, 'boolean');
    assert.match(String(item.source), /^api-mapping\.md#/);
    assert.deepEqual(Object.keys(item).sort(), ['android', 'automation', 'deprecated', 'harmony', 'kind', 'note', 'source'], '生成物不写 match 等额外字段：' + item.android);
  }
  for (const rule of doc.manualRules) {
    assert.ok(String(rule.reason).length > 0, 'manualRules.reason 不能为空：' + rule.android);
    assert.match(String(rule.source), /^api-mapping\.md#/);
    assert.ok(doc.mappings.some((item: Record<string, any>) => item.android === rule.android && item.kind === 'none'), 'manualRules 必须有 kind=none 对应：' + rule.android);
  }
  for (const item of doc.mappings) {
    if (item.kind !== 'none') continue;
    assert.ok(doc.manualRules.some((rule: Record<string, any>) => rule.android === item.android), 'kind=none 必须进 manualRules：' + item.android);
  }
  // 条数不写死：映射表已扩到 50+ 条（含 manualRules），以后继续扩表不应再改这条测试。
  // 只校验结构自洽：android 不重复，manualRules 与 kind=none 一一对应（上方两个循环已逐条校验双向成员关系）。
  assert.ok(doc.mappings.length > 50, '映射表应已扩到 50 条以上，实际 ' + doc.mappings.length);
  assert.equal(doc.mappings.length, new Set(doc.mappings.map((item: Record<string, any>) => item.android)).size, 'mappings.android 不得重复');
  assert.equal(doc.manualRules.length, doc.mappings.filter((item: Record<string, any>) => item.kind === 'none').length, 'manualRules 条数必须等于 kind=none 条数');

  runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--build']);
  assert.equal(readFileSync(jsonPath, 'utf8'), first, '同一 md 两次生成必须逐字节一致');
  assert.equal(first, readFileSync(join(repoRoot, 'rules', 'android-equivalence.json'), 'utf8'), '仓库内 JSON 必须与当前 md 重新生成的结果一致');
});

test('api-mapping.md 数据质量门禁：harmony 中文散文 / 非枚举 / 列数不足 / none 缺 manual 一律 exit 1', (t) => {
  const header = ['## 数据', '', '| Android | HarmonyOS | kind | automation | note |', '|---|---|---|---|---|'];
  const cases = [
    { name: 'harmony 中文散文', row: '| File | @kit.CoreFileKit 的 fileIo | symbol | measured | |', pattern: /中文散文/ },
    { name: 'kind 非法', row: '| File | fileIo | symbolx | measured | |', pattern: /kind 非法/ },
    { name: 'automation 非法', row: '| File | fileIo | symbol | maybe | |', pattern: /automation 非法/ },
    { name: '列数不足', row: '| File | fileIo | symbol |', pattern: /列数必须为 5/ },
  ];
  for (const item of cases) {
    const dir = makeTmp(t);
    const sdk = makeSdk(join(dir, 'sdk'));
    const rules = join(dir, 'rules');
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(rules, 'api-mapping.md'), header.concat([item.row, '']).join('\n'), 'utf8');
    const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
    assert.equal(res.code, 1, item.name + ' 应 exit 1，实际 ' + res.code + '：' + res.stderr);
    assert.match(res.stderr, item.pattern, item.name);
    assert.equal(existsSync(join(rules, 'android-equivalence.json')), false, item.name + ' 失败时不应写出 JSON');
  }

  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), header.concat(['| File | — | none | manual-only | 无对应 |', '']).join('\n'), 'utf8');
  const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
  assert.equal(res.code, 1, 'kind=none 缺 manual 记录应 exit 1：' + res.stderr);
  assert.match(res.stderr, /manual/);
});

test('note 前缀 DEPRECATED: → deprecated=true 且剥离前缀（生成物不写 match）', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `OldApi` | `oldApi` | symbol | inferred | DEPRECATED: API 12 起不再推荐，改用 newApi |',
    '| `NewApi` | `newApi` | symbol | measured | |',
    '', '## 无对应（manual）', '',
    '| Android | 原因 |', '|---|---|',
    '| `Gone` | 无对应，需人工 |', '',
  ].join('\n'), 'utf8');
  runJson(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
  const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  const old = doc.mappings.find((item: Record<string, any>) => item.android === 'OldApi');
  assert.equal(old.deprecated, true);
  assert.equal(old.note, 'API 12 起不再推荐，改用 newApi', 'DEPRECATED: 前缀必须从 note 剥离');
  const fresh = doc.mappings.find((item: Record<string, any>) => item.android === 'NewApi');
  assert.equal(fresh.deprecated, false);
  const gone = doc.mappings.find((item: Record<string, any>) => item.android === 'Gone');
  assert.equal(gone.deprecated, false);
  for (const item of doc.mappings) {
    assert.equal('match' in item, false, '生成物不写 match 字段：' + item.android);
  }
});

test('数据表与 manual 节重复同一 android → 去重为一条，manual 节为权威', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `DupApi` | — | none | manual-only | 无对应 |',
    '| `SameApi` | — | none | manual-only | 无对应 |',
    '| `KeepApi` | `keepApi` | symbol | measured | |',
    '', '## 无对应（manual）', '',
    '| Android | 原因 |', '|---|---|',
    '| `DupApi` | 无直接对应，需人工 |',
    '| `SameApi` | 无对应 |', '',
  ].join('\n'), 'utf8');
  const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  for (const api of ['DupApi', 'SameApi']) {
    const rows = doc.mappings.filter((item: Record<string, any>) => item.android === api);
    assert.equal(rows.length, 1, '同一 android 在 JSON 中只能出现一次：' + api);
    assert.equal(rows[0].kind, 'none');
    assert.equal(rows[0].automation, 'manual-only');
    assert.equal(rows[0].harmony, '—');
    assert.equal(doc.manualRules.filter((rule: Record<string, any>) => rule.android === api).length, 1);
  }
  const dup = doc.mappings.find((item: Record<string, any>) => item.android === 'DupApi');
  assert.equal(dup.note, '无直接对应，需人工', 'manual 节为权威：note 取 manual 原因');
  assert.equal(doc.mappings.length, 3);
  const duplicates = res.stderr.split('\n').filter((line) => line.includes('android-mapping-duplicate'));
  assert.equal(duplicates.length, 1, '只在两侧描述不一致时告警（等价重复静默合并）：' + res.stderr);
  assert.match(duplicates[0], /DupApi/);
});

test('manual 节表头容忍 Android / Android API / 平台 等写法，不生成垃圾 manualRule', (t) => {
  const headers = ['| Android | 原因 |', '| Android API | 原因 |', '| 平台 | 说明 |'];
  for (const header of headers) {
    const dir = makeTmp(t);
    const sdk = makeSdk(join(dir, 'sdk'));
    const rules = join(dir, 'rules');
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(rules, 'api-mapping.md'), [
      '## 数据', '',
      '| Android | HarmonyOS | kind | automation | note |',
      '|---|---|---|---|---|',
      '| `KeepApi` | `keepApi` | symbol | measured | |',
      '', '## 无对应（manual）', '',
      header, '|---|---|',
      '| `GoneApi` | 无直接对应，需人工 |', '',
    ].join('\n'), 'utf8');
    runJson(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
    const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
    assert.deepEqual(doc.manualRules.map((rule: Record<string, any>) => rule.android), ['GoneApi'], '表头不能进 manualRules：' + header);
    assert.deepEqual(doc.mappings.map((item: Record<string, any>) => item.android), ['KeepApi', 'GoneApi'], '表头不能进 mappings：' + header);
  }
});

test('manual 节表头覆盖 平台 API / android（平台）/ Android 侧 / Android API 等组合写法', (t) => {
  const headers = ['| 平台 API | 说明 |', '| android（平台） | 原因 |', '| Android 侧 | 原因 |', '| Android API | 原因 |'];
  for (const header of headers) {
    const dir = makeTmp(t);
    const sdk = makeSdk(join(dir, 'sdk'));
    const rules = join(dir, 'rules');
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(rules, 'api-mapping.md'), [
      '## 数据', '',
      '| Android | HarmonyOS | kind | automation | note |',
      '|---|---|---|---|---|',
      '| `KeepApi` | `keepApi` | symbol | measured | |',
      '', '## 无对应（manual）', '',
      header, '|---|---|',
      '| `Compose Text` | 布局模型不同，不能自动转 |',
      '| `BroadcastReceiver` | 需改为 EventHub |', '',
    ].join('\n'), 'utf8');
    runJson(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
    const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
    assert.deepEqual(doc.manualRules.map((rule: Record<string, any>) => rule.android).sort(), ['BroadcastReceiver', 'Compose Text'], '表头不能进 manualRules：' + header);
    assert.deepEqual(doc.mappings.map((item: Record<string, any>) => item.android), ['KeepApi', 'Compose Text', 'BroadcastReceiver'], '表头不能进 mappings：' + header);
    assert.equal(doc.manualRules.some((rule: Record<string, any>) => /平台|android|api|侧/i.test(rule.android)), false, '表头文本不能变成规则：' + header);
  }
});

test('同节重复：manual 节或数据表内同一 android 出现两行 → 去重为一条并告警', (t) => {
  // manual 节内同一 android 两行：保留首条 + 告警。
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `KeepApi` | `keepApi` | symbol | measured | |',
    '', '## 无对应（manual）', '',
    '| Android | 原因 |', '|---|---|',
    '| `TwiceManual` | 第一次原因 |',
    '| `TwiceManual` | 第二次原因 |', '',
  ].join('\n'), 'utf8');
  const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  const manualRows = doc.mappings.filter((item: Record<string, any>) => item.android === 'TwiceManual');
  assert.equal(manualRows.length, 1, 'manual 节同 android 两行只能生成一条 mapping');
  assert.equal(manualRows[0].note, '第一次原因', '同节重复保留首条');
  const manualRules = doc.manualRules.filter((rule: Record<string, any>) => rule.android === 'TwiceManual');
  assert.equal(manualRules.length, 1, 'manualRules 必须同步去重');
  assert.equal(manualRules[0].reason, '第一次原因');
  const manualDups = res.stderr.split('\n').filter((line) => line.includes('android-mapping-duplicate'));
  assert.equal(manualDups.length, 1, 'manual 节同节重复必须告警：' + res.stderr);
  assert.match(manualDups[0], /TwiceManual/);
  assert.match(manualDups[0], /同节重复/);
  assert.match(manualDups[0], / 在 manual 节内重复出现/);

  // 数据表内同一 android 两行：保留首条 + 告警。
  const dir2 = makeTmp(t);
  const sdk2 = makeSdk(join(dir2, 'sdk'));
  const rules2 = join(dir2, 'rules');
  mkdirSync(rules2, { recursive: true });
  writeFileSync(join(rules2, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `TwiceData` | `twiceData` | symbol | measured | 第一行 |',
    '| `TwiceData` | `twiceData` | symbol | measured | 第二行 |',
    '| `KeepApi` | `keepApi` | symbol | measured | |', '',
  ].join('\n'), 'utf8');
  const res2 = run(['--sdk', sdk2, '--index', join(dir2, 'index'), '--rules-dir', rules2, '--build', '--json']);
  assert.equal(res2.code, 0, res2.stderr);
  const doc2 = JSON.parse(readFileSync(join(rules2, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  const dataRows = doc2.mappings.filter((item: Record<string, any>) => item.android === 'TwiceData');
  assert.equal(dataRows.length, 1, '数据表同 android 两行只能生成一条 mapping');
  assert.equal(dataRows[0].note, '第一行', '同节重复保留首条');
  const dataDups = res2.stderr.split('\n').filter((line) => line.includes('android-mapping-duplicate'));
  assert.equal(dataDups.length, 1, '数据表同节重复必须告警：' + res2.stderr);
  assert.match(dataDups[0], /TwiceData/);
  assert.match(dataDups[0], /同节重复/);
  assert.match(dataDups[0], / 在数据表内重复出现/);
});

test('表头误判防护：API / 平台 / 侧 / 端 / android 作为数据行不得被当表头吞掉', (t) => {
  const values = ['API', '平台', '侧', '端', 'android'];
  // ① manual 节：五个首列值各一行，都必须保留为 manualRules + kind=none mapping。
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), [
    '## 无对应（manual）', '',
    '| Android | 原因 |', '|---|---|',
    ...values.map((value) => '| `' + value + '` | 原因 ' + value + ' |'),
    '',
  ].join('\n'), 'utf8');
  const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  assert.deepEqual(doc.manualRules.map((rule: Record<string, any>) => rule.android).sort(), values.slice().sort(), 'manual 节数据行不得被当表头吞掉');
  for (const value of values) {
    const rows = doc.mappings.filter((item: Record<string, any>) => item.android === value);
    assert.equal(rows.length, 1, 'manual 节数据行必须保留：' + value);
    assert.equal(rows[0].kind, 'none');
    assert.equal(rows[0].automation, 'manual-only');
  }

  // ② 数据表：五个首列值各一行，都必须保留为 symbol mapping。
  const dir2 = makeTmp(t);
  const sdk2 = makeSdk(join(dir2, 'sdk'));
  const rules2 = join(dir2, 'rules');
  mkdirSync(rules2, { recursive: true });
  writeFileSync(join(rules2, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    ...values.map((value, index) => '| `' + value + '` | `sym' + index + '` | symbol | measured | |'),
    '',
  ].join('\n'), 'utf8');
  const res2 = run(['--sdk', sdk2, '--index', join(dir2, 'index'), '--rules-dir', rules2, '--build', '--json']);
  assert.equal(res2.code, 0, res2.stderr);
  const doc2 = JSON.parse(readFileSync(join(rules2, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  assert.deepEqual(doc2.mappings.map((item: Record<string, any>) => item.android).sort(), values.slice().sort(), '数据表数据行不得被当表头吞掉');
  for (const value of values) {
    const rows = doc2.mappings.filter((item: Record<string, any>) => item.android === value);
    assert.equal(rows.length, 1, '数据表数据行必须保留：' + value);
    assert.equal(rows[0].kind, 'symbol');
  }
});

test('D-1 畸形表格：数据行后紧跟分隔行 → 保留数据行、分隔行忽略并告警（数据表 + manual 节）', (t) => {
  // 旧实现把「数据行 + 紧随分隔行」当表头，LostApi 从 JSON 消失且 stderr 为空。
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `KeepApi` | `keepApi` | symbol | measured | |',
    '| `LostApi` | `lostApi` | symbol | measured | 后接多余分隔行 |',
    '|---|---|---|---|---|',
    '| `AfterApi` | `afterApi` | symbol | measured | |',
    '', '## 无对应（manual）', '',
    '| Android | 原因 |', '|---|---|',
    '| `ManualOne` | 原因一 |',
    '| `ManualTwo` | 原因二 |',
    '|---|---|',
    '| `ManualThree` | 原因三 |', '',
  ].join('\n'), 'utf8');
  const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build', '--json']);
  assert.equal(res.code, 0, '畸形分隔行按告警处理，不阻断生成：' + res.stderr);
  const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  assert.deepEqual(
    doc.mappings.filter((item: Record<string, any>) => item.kind !== 'none').map((item: Record<string, any>) => item.android),
    ['KeepApi', 'LostApi', 'AfterApi'],
    '数据行不得被当表头吞掉');
  assert.deepEqual(
    doc.manualRules.map((rule: Record<string, any>) => rule.android),
    ['ManualOne', 'ManualTwo', 'ManualThree'],
    'manual 节数据行不得被当表头吞掉');
  const skipped = res.stderr.split('\n').filter((line) => line.includes('android-mapping-stray-separator'));
  assert.equal(skipped.length, 2, '两条多余分隔行各告警一次：' + res.stderr);
  assert.match(skipped[0], /api-mapping\.md:7/);
  assert.match(skipped[0], /LostApi/);
  assert.match(skipped[0], /第二组表头/);
  assert.match(skipped[1], /api-mapping\.md:16/);
  assert.match(skipped[1], /ManualTwo/);
});

test('D-1 畸形表格：同一节出现第二组表头 → 告警，后续数据行不被静默丢弃', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `FirstApi` | `firstApi` | symbol | measured | |',
    '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `SecondApi` | `secondApi` | symbol | measured | |',
    '', '## 无对应（manual）', '',
    '| Android | 原因 |', '|---|---|',
    '| `GoneApi` | 无对应 |', '',
  ].join('\n'), 'utf8');
  const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const doc = JSON.parse(readFileSync(join(rules, 'android-equivalence.json'), 'utf8')) as Record<string, any>;
  assert.deepEqual(
    doc.mappings.map((item: Record<string, any>) => item.android),
    ['FirstApi', 'SecondApi', 'GoneApi'],
    '第二组表头之后的数据行不得被静默丢弃');
  const skipped = res.stderr.split('\n').filter((line) => line.includes('android-mapping-header-skip'));
  assert.equal(skipped.length, 1, '第二组表头必须告警：' + res.stderr);
  assert.match(skipped[0], /api-mapping\.md:7/);
  assert.match(skipped[0], /第二组表头/);
});

test('D-2 畸形表格：manual 节表头缺紧随分隔行 → fail-closed 报错且不写 JSON', (t) => {
  // 表头与分隔行之间插了空行：旧实现把表头当 manual 数据行，静默生成一条 android=Android 的规则。
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = join(dir, 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'api-mapping.md'), [
    '## 数据', '',
    '| Android | HarmonyOS | kind | automation | note |',
    '|---|---|---|---|---|',
    '| `KeepApi` | `keepApi` | symbol | measured | |',
    '', '## 无对应（manual）', '',
    '| Android | 原因 |',
    '',
    '|---|---|',
    '| `GoneApi` | 无对应 |', '',
  ].join('\n'), 'utf8');
  const res = run(['--sdk', sdk, '--index', join(dir, 'index'), '--rules-dir', rules, '--build']);
  assert.equal(res.code, 1, 'manual 节表头缺分隔行必须 fail-closed：' + res.stderr);
  assert.match(res.stderr, /manual 节表格首行必须是表头/);
  assert.match(res.stderr, /缺分隔行/);
  assert.equal(existsSync(join(rules, 'android-equivalence.json')), false, '解析失败时不得写出 JSON');
});

test('版本守卫：compileSdkVersion 与 SDK platformVersion 一致才放行，否则 exit 2', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  const okProject = makeProject(join(dir, 'project-ok'), '26.0.0');
  const ok = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--project', okProject, '--query', 'RdbStore']);
  assert.equal(ok.project?.compileSdkVersion, '26.0.0');
  assert.equal(ok.project?.match, true);

  const badProject = makeProject(join(dir, 'project-bad'), '25.0.0');
  const bad = run(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--project', badProject, '--query', 'RdbStore']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /版本不一致/);

  const missing = join(dir, 'project-missing');
  mkdirSync(missing, { recursive: true });
  const missingResult = run(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--project', missing, '--query', 'RdbStore']);
  assert.equal(missingResult.code, 2);
  assert.match(missingResult.stderr, /compileSdkVersion/);
});

test('确定性：两次构建 index.json/meta.json 逐字节相同；两次查询 --json 相同', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const idxA = join(dir, 'idx-a');
  const idxB = join(dir, 'idx-b');
  runJson(['--sdk', sdk, '--index', idxA, '--rules-dir', rules, '--build']);
  runJson(['--sdk', sdk, '--index', idxB, '--rules-dir', rules, '--build']);
  assert.equal(readFileSync(join(idxA, 'index.json'), 'utf8'), readFileSync(join(idxB, 'index.json'), 'utf8'));
  assert.equal(readFileSync(join(idxA, 'meta.json'), 'utf8'), readFileSync(join(idxB, 'meta.json'), 'utf8'));
  const first = run(['--sdk', sdk, '--index', idxA, '--rules-dir', rules, '--query', 'Rdb', '--json']);
  const second = run(['--sdk', sdk, '--index', idxA, '--rules-dir', rules, '--query', 'Rdb', '--json']);
  assert.equal(first.stdout, second.stdout);
});

test('--build 无查询只建索引；--report 与 stdout 一致；--index 位于 SDK 内拒绝', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  const built = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--build']);
  assert.deepEqual(built.results, []);
  assert.equal(built.index.built, true);

  const reportPath = join(dir, 'report.json');
  const res = run(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--query', 'UIAbility', '--json', '--report', reportPath]);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(readFileSync(reportPath, 'utf8'), res.stdout);

  const insideSdk = run(['--sdk', sdk, '--index', join(sdk, 'index'), '--query', 'UIAbility']);
  assert.equal(insideSdk.code, 2);
  assert.match(insideSdk.stderr, /SDK/);
});

test('--help 列出参数；缺查询 exit 2', (t) => {
  const help = run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--query/);
  assert.match(help.stdout, /--android/);
  assert.match(help.stdout, /--project/);
  const noQuery = run(['--sdk', join(makeTmp(t), 'nope')]);
  assert.equal(noQuery.code, 2);
});

test('真实 SDK smoke：build 后查 relationalStore/UIAbility/preferences，26 版本元数据正确', { skip: !existsSync(REAL_SDK) }, (t) => {
  const dir = makeTmp(t);
  const index = join(dir, 'index');
  const built = runJson(['--sdk', REAL_SDK, '--index', index, '--rules-dir', join(dir, 'rules'), '--build']);
  assert.equal(built.sdk.platformVersion, '26.0.0');
  assert.equal(built.sdk.apiVersion, '26');
  assert.ok(built.index.declarations > 5000, '真实 SDK 声明数应上万：' + built.index.declarations);

  const rows = runJson(['--sdk', REAL_SDK, '--index', index, '--rules-dir', join(dir, 'rules'), '--query', 'relationalStore', '--limit', '5']);
  assert.ok(rows.results.some((row) => String(row.module).includes('relationalStore')));
  const ui = runJson(['--sdk', REAL_SDK, '--index', index, '--rules-dir', join(dir, 'rules'), '--query', 'UIAbility', '--limit', '5']);
  assert.ok(ui.results.some((row) => String(row.name) === 'UIAbility'));
  const prefs = runJson(['--sdk', REAL_SDK, '--index', index, '--rules-dir', join(dir, 'rules'), '--query', 'preferences', '--limit', '5']);
  assert.ok(prefs.results.some((row) => String(row.module).includes('preferences')));

  const indexText = readFileSync(join(index, 'index.json'), 'utf8');
  assert.equal(indexText.includes(REAL_SDK), false, '真实索引也不能包含绝对路径');
});

test('sourceSha256 校验：md 被改而 JSON 未重新生成 → exit 1；md 缺失只警告不失败', (t) => {
  const dir = makeTmp(t);
  const sdk = makeSdk(join(dir, 'sdk'));
  const rules = makeRules(join(dir, 'rules'));
  const index = join(dir, 'index');
  const mappingMd = join(rules, 'api-mapping.md');
  runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--build']);

  // 篡改真源 md，但不重新生成 android-equivalence.json
  writeFileSync(mappingMd, MAPPING_MD.replace('记得 flush', '记得 flush（已改）'), 'utf8');
  const stale = run(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--android', 'RoomDatabase', '--json']);
  assert.equal(stale.code, 1, 'md 改动后陈旧 JSON 必须 exit 1：' + stale.stderr);
  assert.match(stale.stderr, /android-mapping-stale/);
  assert.match(stale.stderr, /android-equivalence\.json:\d+/);
  assert.match(stale.stderr, /--build|--refresh/);

  // 恢复 md 后同一索引必须放行
  writeFileSync(mappingMd, MAPPING_MD, 'utf8');
  const fresh = runJson(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--android', 'RoomDatabase']);
  assert.equal(fresh.counts.mappings, 4);

  // md 缺失（只装 JSON 的部署）：只警告，不硬失败
  rmSync(mappingMd);
  const noMd = run(['--sdk', sdk, '--index', index, '--rules-dir', rules, '--android', 'RoomDatabase', '--json']);
  assert.equal(noMd.code, 0, 'md 缺失不得硬失败：' + noMd.stderr);
  assert.match(noMd.stderr, /android-mapping-unverified/);
  assert.equal((JSON.parse(noMd.stdout) as { counts: { mappings: number } }).counts.mappings, 4);
});
