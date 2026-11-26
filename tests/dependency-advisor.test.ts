import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(REPO, 'cli', 'dependency-advisor.ts');
const LEGADO = '/mnt/d/Project/legado-with-MD3';
/**
 * legado 树上允许归为 manual 的依赖集合（GMS/Firebase + KMP/CMP/原生 import + CMP 模块自身）。树变了必须先核对再改这里。
 *
 * 2026-11-23 新增 `com.google.android.gms`：归因不是映射扩表（rules/api-mapping.md 114→131 与 android-equivalence.json
 * 里都没有 gms 条目），而是 legado 工作树漂移——`legado/tools/arkts-port/tests/fixtures/detect-stack/gitignore-detect/generated/Gen.kt`
 * （legado 自己 `.gitignore:40` 忽略的「本仓库副本」，2026-11-22 21:33 由 detect-stack 测试生成）出现
 * `import com.google.android.gms.common.GooglePlayServicesUtil`。该 import 命中内置映射表的 `com.google.android.gms`
 * （manual + blocked，证据「OHPM 无 GMS 等价包」）；归类本身正确：GMS 是闭源 Google 服务，HarmonyOS 侧无 drop-in 等价，
 * 需按 manualAction 找 HMS Core/系统 API，找不到就移除该功能。
 */
const LEGADO_MANUAL_IDS = [
  'com.google.android.gms',
  'com.google.firebase',
  'import:cnames.structs',
  'import:kotlinx.atomicfu',
  'import:kotlinx.atomicfu.locks',
  'import:kotlinx.cinterop',
  'import:org.jetbrains.skia',
  'import:platform.ArkTS.ArkTS_Napi_NativeModule',
  'import:platform.posix',
  'import:quickjs',
  'import:typography',
  'legado-cmp:shared',
  'org.jetbrains.compose.export:export',
  'org.jetbrains.compose.runtime:runtime',
  'org.jetbrains.compose.ui:ui',
  'org.jetbrains.kotlinx:atomicfu',
];

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface Candidate {
  name: string;
  kind: string;
  note: string;
  pkg?: string;
  repoUrl?: string;
  ohpm?: { version: string | null; publishedAt: string | null; license: string | null } | null;
  reason?: string;
}

interface WorkItem {
  id: string;
  group: string;
  artifact: string;
  status: 'auto' | 'partial' | 'manual' | 'none';
  label: string;
  versions: string[];
  candidates: Candidate[];
  evidence: string[];
  license: { name: string; risk: string };
  risk: string;
  agentAction: string[];
  blocked: boolean;
  blockedReason: string | null;
  verified: { by: string; at: string; pkg: string } | null;
  usage: { files: number; importLines: number; usageLines: number; sampleFiles: string[]; sites: Array<{ file: string; line: number }> };
  gradleRefs: Array<{ file: string; line: number; coordinate: string }>;
  importRefs: Array<{ file: string; line: number }>;
}

interface Worklist {
  schema: number;
  tool: string;
  offline: boolean;
  ai: boolean;
  root: string;
  warnings: string[];
  cpfTable: 'loaded' | 'missing';
  cpf: { entries: number; matchable: number; ageDays: number | null; stale: boolean } | null;
  summary: {
    gradleFiles: number;
    versionCatalogs: number;
    sourceFiles: number;
    dependencies: number;
    usageLines: number;
    byStatus: Record<string, number>;
    blocked: number;
  };
  dependencies: WorkItem[];
}

function run(args: string[], cwd = REPO): RunResult {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'dep-advisor-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, 'utf8');
  }
  return root;
}

function worklistOf(result: RunResult): Worklist {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout) as Worklist;
}

function find(worklist: Worklist, id: string): WorkItem {
  const item = worklist.dependencies.find((dep) => dep.id === id);
  assert.ok(item !== undefined, '工作单里应有 ' + id + '，实际：' + worklist.dependencies.map((dep) => dep.id).join(', '));
  return item;
}

interface ScannedItem {
  id: string;
  status: WorkItem['status'];
  classifiedBy: string;
  blocked: boolean;
  versions: string[];
  usageFiles: number;
  agentActionCount: number;
}

interface ScannedWorklist {
  summary: Worklist['summary'];
  items: ScannedItem[];
}

/**
 * 流式读取 --out 写出的 dependency-worklist.json。
 *
 * 真实工程（legado）的工作单已达 169,581,378 B：整块 readFileSync + JSON.parse 会有几百 MB 峰值；
 * 走 --json 让 CLI 打 stdout 则会撑爆 spawnSync 的 maxBuffer（64MB 上限 → ENOBUFS → status=null）。
 * 单条依赖也不小（最大 androidx.compose 一条 75.3MB，其 usage.sites 有 2.9 万个使用点），
 * 连「逐条 JSON.parse」都不行（实测峰值 610MB），所以这里按行逐字段提取：
 * 只认 JSON.stringify(worklist, null, 2) 的固定缩进（顶层键 2 空格、item 字段 6 空格、数组元素 8 空格），
 * 永不把整条依赖攒成字符串，内存 O(1)（只有 versions / agentAction 这类小数组）。
 *
 * 格式假设由「流式读取与 JSON.parse 等价」用例守着：CLI 输出格式一变，那条用例先红。
 */
async function scanWorklistFile(file: string): Promise<ScannedWorklist> {
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }) });
  const head: string[] = [];
  let summary: Worklist['summary'] | undefined;
  let started = false;
  let item: Partial<ScannedItem> | null = null;
  let block: 'versions' | 'agentAction' | 'usage' | null = null;
  let versions: string[] = [];
  let agentActionCount = 0;
  const items: ScannedItem[] = [];

  // item 字段行形如 `      "status": "none",`：取出冒号后的 JSON 片段（去掉行尾逗号）。
  const field = (line: string, key: string): string | null => {
    const prefix = '      "' + key + '": ';
    if (!line.startsWith(prefix)) return null;
    return line.endsWith(',') ? line.slice(prefix.length, -1) : line.slice(prefix.length);
  };

  for await (const line of lines) {
    if (!started) {
      if (line === '  "dependencies": [') {
        // 头部（schema/tool/offline/ai/root/warnings/summary）很小，直接补齐成合法 JSON 解析。
        summary = (JSON.parse(head.join('\n') + '\n  "dependencies": []\n}') as Worklist).summary;
        started = true;
        continue;
      }
      head.push(line);
      assert.ok(head.length < 2000, '工作单 JSON 头部异常膨胀，流式读取假设失效：' + file);
      continue;
    }
    if (item === null) {
      if (line === '    {') {
        item = {};
        block = null;
        versions = [];
        agentActionCount = 0;
      }
      continue;
    }
    if (line === '    },' || line === '    }') {
      items.push({
        id: item.id ?? '',
        status: (item.status ?? 'manual') as ScannedItem['status'],
        classifiedBy: item.classifiedBy ?? '',
        blocked: item.blocked ?? false,
        versions: [...versions],
        usageFiles: item.usageFiles ?? 0,
        agentActionCount,
      });
      item = null;
      block = null;
      continue;
    }
    if (block === 'versions') {
      if (line === '      ],') { block = null; continue; }
      if (line.startsWith('        "')) versions.push(JSON.parse(line.replace(/,$/, '').trim()) as string);
      continue;
    }
    if (block === 'agentAction') {
      if (line === '      ],') { block = null; continue; }
      if (line.startsWith('        "')) agentActionCount += 1;
      continue;
    }
    if (block === 'usage') {
      if (line === '      },') { block = null; continue; }
      const files = /^        "files": (\d+),$/.exec(line);
      if (files) item.usageFiles = Number(files[1]);
      continue;
    }
    const id = field(line, 'id');
    if (id !== null) { item.id = JSON.parse(id) as string; continue; }
    const status = field(line, 'status');
    if (status !== null) { item.status = JSON.parse(status) as ScannedItem['status']; continue; }
    const classifiedBy = field(line, 'classifiedBy');
    if (classifiedBy !== null) { item.classifiedBy = JSON.parse(classifiedBy) as string; continue; }
    const blocked = field(line, 'blocked');
    if (blocked !== null) { item.blocked = blocked === 'true'; continue; }
    if (line === '      "versions": [') { block = 'versions'; versions = []; continue; }
    if (line === '      "agentAction": [') { block = 'agentAction'; agentActionCount = 0; continue; }
    if (line === '      "usage": {') { block = 'usage'; continue; }
  }
  if (summary === undefined) throw new Error('工作单里没有 dependencies 数组：' + file);
  assert.equal(items.length, summary.dependencies, '流式读取到的依赖条数与 summary.dependencies 不一致');
  return { summary, items };
}

function findScanned(worklist: ScannedWorklist, id: string): ScannedItem {
  const item = worklist.items.find((dep) => dep.id === id);
  assert.ok(item !== undefined, '工作单里应有 ' + id + '，实际：' + worklist.items.map((dep) => dep.id).join(', '));
  return item;
}


function snapshot(root: string, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix === '' ? entry.name : prefix + '/' + entry.name;
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of snapshot(path, rel)) out.set(key, value);
    } else if (entry.isFile()) {
      out.set(rel, readFileSync(path, 'utf8'));
    }
  }
  return out;
}

function cleanup(...targets: string[]): void {
  for (const target of targets) rmSync(target, { recursive: true, force: true });
}
/** 复制 cli + src 到临时目录（rules/ 留空由用例自己写），用于覆盖 CPF 表缺失、自定义表、核对表等场景。 */
function tempAdvisorTree(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dep-advisor-cpf-'));
  cpSync(join(REPO, 'src'), join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'cli'), { recursive: true });
  copyFileSync(join(REPO, 'cli', 'dependency-advisor.ts'), join(dir, 'cli', 'dependency-advisor.ts'));
  copyFileSync(join(REPO, 'package.json'), join(dir, 'package.json'));
  mkdirSync(join(dir, 'rules'), { recursive: true });
  return dir;
}

/** 用临时目录里的 CLI 跑一次，返回 --json 的工作单。 */
function runAdvisorIn(dir: string, project: string): Worklist {
  const result = spawnSync(process.execPath, [join(dir, 'cli', 'dependency-advisor.ts'), '--root', project, '--out', join(dir, 'out'), '--json'], { encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, (result.stderr ?? '') + (result.stdout ?? ''));
  return JSON.parse(result.stdout) as Worklist;
}

/** 最小 okhttp 工程（只声明依赖，不给源码使用点）。 */
function writeOkhttpProject(dir: string): string {
  const project = join(dir, 'proj');
  mkdirSync(join(project, 'app'), { recursive: true });
  writeFileSync(join(project, 'app', 'build.gradle'), "dependencies {\n    implementation 'com.squareup.okhttp3:okhttp:4.12.0'\n}\n", 'utf8');
  return project;
}


const CATALOG_TOML = [
  '[versions]',
  'room = "2.8.5"',
  'coroutines = "1.11.0"',
  '',
  '[libraries]',
  'androidx-room-runtime = { module = "androidx.room:room-runtime", version.ref = "room" }',
  'kotlinx-coroutines-core = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-core", version.ref = "coroutines" }',
  'kotlinx-coroutines-android = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-android", version.ref = "coroutines" }',
  '',
  '[bundles]',
  'coroutines = ["kotlinx-coroutines-core", "kotlinx-coroutines-android"]',
  '',
].join('\n');

const GRADLE_KTS = [
  'plugins {',
  '    alias(libs.plugins.ksp)',
  '}',
  'dependencies {',
  '    implementation(libs.androidx.room.runtime)',
  '    implementation(libs.bundles.coroutines)',
  "    implementation 'androidx.preference:preference-ktx:1.2.1'",
  "    implementation 'com.google.code.gson:gson:2.10.1'",
  '    implementation("com.squareup.okhttp3:okhttp:4.12.0")',
  "    implementation 'androidx.compose.foundation:foundation:1.6.0'",
  "    implementation 'androidx.annotation:annotation:1.7.0'",
  "    implementation 'com.acme:unknown-lib:9.9.9'",
  '}',
  '',
].join('\n');

const REPO_KT = [
  'package com.demo',
  '',
  'import androidx.room.RoomDatabase',
  'import androidx.room.Dao',
  'import androidx.annotation.NonNull',
  'import com.demo.Helper',
  'import com.google.gson.Gson',
  'import okhttp3.OkHttpClient',
  'import androidx.compose.foundation.layout.Column',
  'import java.io.File',
  'import com.acme.foo.Bar',
  '',
  'class Repo {',
  '    fun run(@NonNull value: Int): Int {',
  '        val db: RoomDatabase? = null',
  '        val gson = Gson()',
  '        val client = OkHttpClient()',
  '        return value + (db?.hashCode() ?: 0)',
  '    }',
  '}',
  '',
].join('\n');

function baseFixture(): string {
  return fixture({
    'app/build.gradle.kts': GRADLE_KTS,
    'gradle/libs.versions.toml': CATALOG_TOML,
    'app/src/main/java/com/demo/Repo.kt': REPO_KT,
    'app/src/main/java/com/demo/Helper.kt': 'package com.demo\n\nclass Helper\n',
  });
}

test('dependency-advisor：--help 能跑通且说明 status/零 AI/确定性', () => {
  const result = run(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /dependency-advisor/);
  assert.match(result.stdout, /auto=可机械替换/);
  assert.match(result.stdout, /不联网、不编造/);
  assert.match(result.stdout, /零 AI/);
});

test('dependency-advisor：用法错误 exit 2（未知参数/缺 root/--json+--md）', () => {
  assert.equal(run(['--bogus']).status, 2);
  assert.equal(run(['--root']).status, 2);
  assert.equal(run(['--root', '/nonexistent-dep-advisor-xyz', '--json']).status, 2);
  assert.equal(run(['--root', REPO, '--json', '--md']).status, 2);
});

test('dependency-advisor：Gradle + version catalog + imports → 工作单状态/使用面/证据正确', () => {
  const root = baseFixture();
  const out = join(tmpdir(), 'dep-advisor-out-' + process.pid);
  cleanup(out);
  try {
    const result = run(['--root', root, '--out', out, '--json']);
    const worklist = worklistOf(result);
    assert.equal(worklist.schema, 1);
    assert.equal(worklist.tool, 'dependency-advisor');
    assert.equal(worklist.offline, true);
    assert.equal(worklist.ai, false);
    assert.equal(worklist.summary.gradleFiles, 1);
    assert.equal(worklist.summary.versionCatalogs, 1);
    assert.equal(worklist.summary.sourceFiles, 2);
    assert.ok(existsSync(join(out, 'dependency-worklist.json')));
    assert.ok(existsSync(join(out, 'dependency-worklist.md')));

    const room = find(worklist, 'androidx.room');
    assert.equal(room.status, 'none');
    assert.equal(room.label, '无等价');
    assert.deepEqual(room.versions, ['2.8.5']);
    assert.equal(room.blocked, false);
    assert.equal(room.usage.importLines, 2);
    assert.ok(room.usage.usageLines >= 1);
    assert.ok(room.candidates.some((candidate) => candidate.name.includes('relationalStore')));
    assert.ok(room.evidence.some((line) => line.includes('RoomDatabase')));
    assert.ok(room.evidence.some((line) => line.includes('实测验证')), 'measured 必须写明「实测验证」：' + JSON.stringify(room.evidence));
    assert.ok(room.evidence.some((line) => line.includes('@Entity 字段') && line.includes('推断') && line.includes('落地前需实测验证')), 'inferred 必须写明「推断」与「落地前需实测验证」：' + JSON.stringify(room.evidence));

    const gson = find(worklist, 'com.google.code.gson');
    assert.equal(gson.status, 'none');
    assert.deepEqual(gson.versions, ['2.10.1']);
    assert.equal(gson.usage.files, 1);
    assert.equal(gson.usage.usageLines, 1);

    const okhttp = find(worklist, 'com.squareup.okhttp3');
    assert.equal(okhttp.status, 'partial', 'CPF 表有 @ohos/httpclient（非 drop-in）→ partial 而不是 none');
    assert.ok(okhttp.candidates.some((candidate) => candidate.kind === 'ohpm-cpf' && candidate.pkg === '@ohos/httpclient'));
    assert.deepEqual(okhttp.versions, ['4.12.0']);

    const compose = find(worklist, 'androidx.compose');
    assert.equal(compose.status, 'none');
    assert.equal(compose.usage.files, 1);

    const recommendation = find(worklist, 'androidx.preference');
    assert.equal(recommendation.status, 'partial');
    assert.equal(recommendation.label, '部分可机械替换');

    const coroutines = find(worklist, 'org.jetbrains.kotlinx:kotlinx-coroutines');
    assert.equal(coroutines.status, 'partial');
    assert.deepEqual(coroutines.versions, ['1.11.0']);
    assert.ok(coroutines.agentAction.length >= 1, 'partial 也要给最小 agentAction');
    assert.ok(worklist.dependencies.every((dep) => dep.agentAction.length > 0), '每一项都必须有 agentAction');

    const annotation = find(worklist, 'androidx.annotation');
    assert.equal(annotation.status, 'auto');
    assert.equal(annotation.label, '可机械替换');

    const unknownGradle = find(worklist, 'com.acme:unknown-lib');
    assert.equal(unknownGradle.status, 'manual');
    assert.equal(unknownGradle.blocked, false);
    assert.equal(unknownGradle.license.risk, 'unknown');
    assert.ok(unknownGradle.agentAction.length > 0);

    const unknownImport = find(worklist, 'import:com.acme.foo');
    assert.equal(unknownImport.status, 'manual');
    assert.equal(unknownImport.blocked, false);
    assert.equal(unknownImport.usage.files, 1);

    const ids = worklist.dependencies.map((dep) => dep.id);
    assert.equal(ids.some((id) => id.includes('com.demo')), false, '项目内部包不应成为依赖');
    assert.equal(ids.some((id) => id.startsWith('import:java')), false, 'JDK import 不应成为依赖');
    assert.ok(worklist.summary.byStatus.auto >= 1);
    // okhttp 由 CPF 命中 @ohos/httpclient 升为 partial 后，none 从 4 变 3；其余 none 项已在上面逐个断言。
    assert.ok(worklist.summary.byStatus.none >= 3);
    assert.ok(worklist.summary.dependencies >= 8);
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：kind=none / manual-only 的等价证据写明「必须人工迁移」', (t) => {
  // 真实规则的 catalog keyword 不会命中 manual 行：把 cli/src 复制到临时目录并配一份自定义规则，
  // 以覆盖 addEquivalenceEvidence 的 kind=none 分支（不改仓库规则）。
  const dir = mkdtempSync(join(tmpdir(), 'dep-advisor-manual-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(REPO, 'src'), join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'cli'), { recursive: true });
  copyFileSync(join(REPO, 'cli', 'dependency-advisor.ts'), join(dir, 'cli', 'dependency-advisor.ts'));
  copyFileSync(join(REPO, 'package.json'), join(dir, 'package.json'));
  mkdirSync(join(dir, 'rules'), { recursive: true });
  writeFileSync(join(dir, 'rules', 'android-equivalence.json'), JSON.stringify({
    schema: 2,
    source: 'api-mapping.md',
    sourceSha256: '0'.repeat(64),
    mappings: [{ android: 'RoomDatabase 加密', harmony: '—', kind: 'none', automation: 'manual-only', note: '无对应', source: 'api-mapping.md#无对应-manual', deprecated: false }],
    manualRules: [{ android: 'RoomDatabase 加密', reason: '无对应', source: 'api-mapping.md#无对应-manual' }],
  }, null, 2) + '\n', 'utf8');
  const project = join(dir, 'proj');
  mkdirSync(join(project, 'app'), { recursive: true });
  writeFileSync(join(project, 'app', 'build.gradle'), "dependencies {\n    implementation 'androidx.room:room-runtime:2.8.5'\n}\n", 'utf8');
  mkdirSync(join(project, 'app', 'src', 'main', 'java', 'com', 'demo'), { recursive: true });
  writeFileSync(join(project, 'app', 'src', 'main', 'java', 'com', 'demo', 'Repo.kt'), [
    'package com.demo',
    '',
    'import androidx.room.RoomDatabase',
    '',
    'class Repo {',
    '    val db: RoomDatabase? = null',
    '}',
    '',
  ].join('\n'), 'utf8');
  const result = spawnSync(process.execPath, [join(dir, 'cli', 'dependency-advisor.ts'), '--root', project, '--out', join(dir, 'out'), '--json'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, result.stderr ?? '');
  const worklist = JSON.parse(result.stdout) as Worklist;
  const room = worklist.dependencies.find((dep) => dep.id === 'androidx.room');
  assert.ok(room, '必须有 androidx.room 条目');
  const manual = room.evidence.filter((line) => line.includes('必须人工迁移'));
  assert.equal(manual.length, 1, 'kind=none / manual-only 证据必须写明「必须人工迁移」：' + JSON.stringify(room.evidence));
  assert.match(manual[0], /kind=none/);
  assert.match(manual[0], /RoomDatabase 加密/);
});

test('dependency-advisor：rules 里的非法 kind 仍按 symbol 兜底，但必须出现在 warnings 诊断里', (t) => {
  // 非法 kind 不能炸掉 advisor（fail-open 按 symbol），但也不能静默：warnings 字段 + md 报告都要可诊断。
  const dir = mkdtempSync(join(tmpdir(), 'dep-advisor-kind-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(REPO, 'src'), join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'cli'), { recursive: true });
  copyFileSync(join(REPO, 'cli', 'dependency-advisor.ts'), join(dir, 'cli', 'dependency-advisor.ts'));
  copyFileSync(join(REPO, 'package.json'), join(dir, 'package.json'));
  mkdirSync(join(dir, 'rules'), { recursive: true });
  writeFileSync(join(dir, 'rules', 'android-equivalence.json'), JSON.stringify({
    schema: 2,
    source: 'api-mapping.md',
    sourceSha256: '0'.repeat(64),
    mappings: [{ android: 'RoomDatabase', harmony: 'relationalStore.RdbStore', kind: 'symbol2', automation: 'measured', note: '', source: 'api-mapping.md#数据', deprecated: false }],
    manualRules: [],
  }, null, 2) + '\n', 'utf8');
  const project = join(dir, 'proj');
  mkdirSync(join(project, 'app'), { recursive: true });
  writeFileSync(join(project, 'app', 'build.gradle'), "dependencies {\n    implementation 'androidx.room:room-runtime:2.8.5'\n}\n", 'utf8');
  mkdirSync(join(project, 'app', 'src', 'main', 'java', 'com', 'demo'), { recursive: true });
  writeFileSync(join(project, 'app', 'src', 'main', 'java', 'com', 'demo', 'Repo.kt'), [
    'package com.demo',
    '',
    'import androidx.room.RoomDatabase',
    '',
    'class Repo {',
    '    val db: RoomDatabase? = null',
    '}',
    '',
  ].join('\n'), 'utf8');
  const result = spawnSync(process.execPath, [join(dir, 'cli', 'dependency-advisor.ts'), '--root', project, '--out', join(dir, 'out'), '--json'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, '非法 kind 不能导致失败：' + (result.stderr ?? ''));
  const worklist = JSON.parse(result.stdout) as Worklist;
  assert.ok(Array.isArray(worklist.warnings), 'worklist 必须带 warnings 数组');
  const bad = worklist.warnings.filter((warning) => warning.includes('android-mapping-kind-invalid'));
  assert.equal(bad.length, 1, '非法 kind 必须留一条可诊断告警：' + JSON.stringify(worklist.warnings));
  assert.match(bad[0], /RoomDatabase/);
  assert.match(bad[0], /symbol2/);
  assert.match(bad[0], /symbol 兜底/);
  const md = spawnSync(process.execPath, [join(dir, 'cli', 'dependency-advisor.ts'), '--root', project, '--out', join(dir, 'out'), '--md'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(md.status, 0, md.stderr ?? '');
  assert.match(md.stdout, /诊断告警/);
  assert.match(md.stdout, /android-mapping-kind-invalid/);
});

test('dependency-advisor：OHPM 无等价明确 none（不假装可转）+ 需法务分组 + manual agentAction/blocked', () => {
  const root = baseFixture();
  const out = join(tmpdir(), 'dep-advisor-md-' + process.pid);
  cleanup(out);
  try {
    const result = run(['--root', root, '--out', out, '--md']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^# 依赖\/API 替换工作单/);
    assert.match(result.stdout, /## 可机械替换（auto）/);
    assert.match(result.stdout, /## 部分可机械替换（partial）/);
    assert.match(result.stdout, /## 需手写（manual）/);
    assert.match(result.stdout, /## 无等价（none）/);
    assert.match(result.stdout, /## 需法务\/许可证确认/);
    const md = readFileSync(join(out, 'dependency-worklist.md'), 'utf8');
    assert.ok(md.includes('OHPM 无等价包') || md.includes('无等价'));
    assert.ok(md.includes('使用点（前 8）'));
    assert.ok(md.includes('agentAction（最小待办）'));
    assert.ok(md.includes('blocked：否'));
    assert.ok(md.includes('license risk'));
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：GMS/Firebase 标 blocked（无法转）而不是假装可替换', () => {
  const root = fixture({
    'app/build.gradle': [
      'dependencies {',
      "    implementation 'com.google.android.gms:play-services-maps:18.2.0'",
      "    implementation 'com.google.firebase:firebase-messaging:23.0.0'",
      '}',
      '',
    ].join('\n'),
    'app/src/main/java/com/demo/Push.kt': [
      'package com.demo',
      '',
      'import com.google.android.gms.maps.GoogleMap',
      'import com.google.firebase.messaging.FirebaseMessaging',
      '',
      'class Push {',
      '    val map: GoogleMap? = null',
      '    val messaging = FirebaseMessaging.getInstance()',
      '}',
      '',
    ].join('\n'),
  });
  const out = join(tmpdir(), 'dep-advisor-gms-' + process.pid);
  cleanup(out);
  try {
    const worklist = worklistOf(run(['--root', root, '--out', out, '--json']));
    const gms = find(worklist, 'com.google.android.gms');
    assert.equal(gms.status, 'manual');
    assert.equal(gms.blocked, true);
    assert.match(String(gms.blockedReason), /无本地等价/);
    assert.equal(gms.license.risk, 'high');
    assert.ok(gms.agentAction.length > 0);
    const firebase = find(worklist, 'com.google.firebase');
    assert.equal(firebase.blocked, true);
    assert.ok(worklist.summary.blocked >= 2);
    const md = readFileSync(join(out, 'dependency-worklist.md'), 'utf8');
    assert.ok(md.includes('blocked：是'));
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：手动依赖拆 agentAction（最小待办）+ blocked=false；确定性两次输出逐字节相同', () => {
  const root = fixture({
    'app/build.gradle.kts': [
      'dependencies {',
      "    implementation 'org.jetbrains.kotlinx:kotlinx-collections-immutable:0.3.7'",
      '}',
      '',
    ].join('\n'),
    'app/src/main/java/com/demo/Main.kt': [
      'package com.demo',
      '',
      'import kotlinx.collections.immutable.PersistentList',
      '',
      'class Main {',
      '    val list: PersistentList<String>? = null',
      '}',
      '',
    ].join('\n'),
  });
  const out1 = join(tmpdir(), 'dep-advisor-det1-' + process.pid);
  const out2 = join(tmpdir(), 'dep-advisor-det2-' + process.pid);
  cleanup(out1, out2);
  try {
    const first = run(['--root', root, '--out', out1, '--json']);
    const second = run(['--root', root, '--out', out2, '--json']);
    assert.equal(first.status, 0);
    assert.equal(second.status, 0);
    assert.equal(first.stdout, second.stdout, 'JSON 必须逐字节确定');
    const md1 = readFileSync(join(out1, 'dependency-worklist.md'), 'utf8');
    const md2 = readFileSync(join(out2, 'dependency-worklist.md'), 'utf8');
    assert.equal(md1, md2, 'Markdown 必须逐字节确定');
    assert.equal(/\d{4}-\d{2}-\d{2}T/.test(first.stdout), false, '不应有时间戳');

    const worklist = JSON.parse(first.stdout) as Worklist;
    const immutable = find(worklist, 'org.jetbrains.kotlinx:kotlinx-collections-immutable');
    assert.equal(immutable.status, 'none');
    assert.equal(immutable.label, '无等价');
    assert.equal(immutable.blocked, false);
    assert.equal(immutable.agentAction.length >= 2, true);
    assert.match(immutable.agentAction.join(' '), /PersistentList/);
    assert.ok(immutable.usage.usageLines >= 1);
    assert.equal(immutable.classifiedBy, '内置映射表');
  } finally {
    cleanup(root, out1, out2);
  }
});

test('dependency-advisor：不修改源码（运行前后 fixture 逐字节一致）', () => {
  const root = baseFixture();
  const out = join(tmpdir(), 'dep-advisor-ro-' + process.pid);
  cleanup(out);
  try {
    const before = snapshot(root);
    const result = run(['--root', root, '--out', out, '--json']);
    assert.equal(result.status, 0, result.stderr);
    const after = snapshot(root);
    assert.deepEqual(after, before, 'advisor 只能读源码，不能写工程目录');
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：Groovy build.gradle 也能解析，且 --out 之外不写文件', () => {
  const root = fixture({
    'app/build.gradle': [
      'dependencies {',
      "    implementation 'androidx.appcompat:appcompat:1.7.0'",
      '    ksp "androidx.room:room-compiler:2.8.5"',
      '}',
      '',
    ].join('\n'),
    'app/src/main/java/com/demo/A.kt': 'package com.demo\n\nclass A\n',
  });
  const out = join(tmpdir(), 'dep-advisor-groovy-' + process.pid);
  cleanup(out);
  try {
    const worklist = worklistOf(run(['--root', root, '--out', out, '--json']));
    const appcompat = find(worklist, 'androidx.appcompat');
    assert.equal(appcompat.status, 'none');
    assert.deepEqual(appcompat.versions, ['1.7.0']);
    assert.ok(appcompat.gradleRefs.some((ref) => ref.file === 'app/build.gradle' && ref.line === 2));
    assert.equal(worklist.summary.gradleFiles, 1);
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：确定性归类（AndroidX/平台→none/partial，未知才 manual，JDK 剔除）', () => {
  const root = fixture({
    'app/build.gradle.kts': [
      'dependencies {',
      "    implementation 'androidx.media3:media3-exoplayer:1.4.0'",
      "    implementation 'androidx.navigation:navigation-fragment:2.7.0'",
      "    implementation 'org.robolectric:robolectric:4.11.0'",
      "    implementation 'io.insert-koin:koin-core:3.5.0'",
      "    implementation 'com.bumptech.glide:glide:4.16.0'",
      "    implementation 'androidx.work:work-runtime:2.9.0'",
      "    implementation 'com.acme:unknown-lib:9.9.9'",
      '}',
      '',
    ].join('\n'),
    'app/src/main/java/com/demo/Use.kt': [
      'package com.demo',
      '',
      'import android.os.Bundle',
      'import android.widget.TextView',
      'import androidx.media3.exoplayer.ExoPlayer',
      'import org.robolectric.RuntimeEnvironment',
      'import org.koin.core.Koin',
      'import com.bumptech.glide.Glide',
      'import java.util.List',
      'import javax.annotation.Nullable',
      '',
      'class Use {',
      '    val bundle: Bundle? = null',
      '    val text: TextView? = null',
      '    val player: ExoPlayer? = null',
      '    fun f(@Nullable items: List<String>) = items.size',
      '}',
      '',
    ].join('\n'),
  });
  const out = join(tmpdir(), 'dep-advisor-classify-' + process.pid);
  cleanup(out);
  try {
    const worklist = worklistOf(run(['--root', root, '--out', out, '--json']));
    const media3 = find(worklist, 'androidx.media3:media3-exoplayer');
    assert.equal(media3.status, 'none');
    assert.match(media3.classifiedBy, /AndroidX/);
    assert.ok(media3.candidates.some((candidate) => candidate.name.includes('AVPlayer')));
    assert.equal(media3.blocked, false);
    assert.ok(media3.agentAction.length > 0);

    const media3Import = find(worklist, 'import:androidx.media3');
    assert.equal(media3Import.status, 'none');
    assert.ok(media3Import.usage.files >= 1);

    const navigation = find(worklist, 'androidx.navigation:navigation-fragment');
    assert.equal(navigation.status, 'none');
    assert.ok(navigation.candidates.some((candidate) => candidate.name.includes('Router') || candidate.name.includes('Navigation')));

    const robolectric = find(worklist, 'org.robolectric:robolectric');
    assert.equal(robolectric.status, 'none');
    assert.ok(find(worklist, 'import:org.robolectric').usage.files >= 1);

    const koin = find(worklist, 'io.insert-koin:koin-core');
    assert.equal(koin.status, 'partial');
    assert.ok(koin.candidates.length > 0);

    const glide = find(worklist, 'com.bumptech.glide:glide');
    assert.equal(glide.status, 'none');

    const work = find(worklist, 'androidx.work:work-runtime');
    assert.equal(work.status, 'none', '未单独建表的 AndroidX 库按通用 none 归');

    const androidOs = find(worklist, 'import:android.os');
    assert.equal(androidOs.status, 'partial');
    assert.match(androidOs.classifiedBy, /平台 API 表/);
    const androidWidget = find(worklist, 'import:android.widget');
    assert.equal(androidWidget.status, 'none');
    assert.match(androidWidget.classifiedBy, /平台 API 表/);
    const koinImport = find(worklist, 'import:org.koin.core');
    assert.equal(koinImport.status, 'partial');

    const unknown = find(worklist, 'com.acme:unknown-lib');
    assert.equal(unknown.status, 'manual');
    assert.match(unknown.classifiedBy, /未收录/);
    assert.ok(unknown.agentAction.length > 0);

    const ids = worklist.dependencies.map((dep) => dep.id);
    assert.equal(ids.some((id) => id.startsWith('import:java') || id.startsWith('import:javax')), false, 'JDK import 不进入依赖工作单');
    assert.ok(worklist.dependencies.every((dep) => dep.agentAction.length > 0), '每一项都必须有 agentAction');
    assert.equal(worklist.summary.byStatus.manual, 1, '确定性归类后只有真正未知留 manual');
  } finally {
    cleanup(root, out);
  }
});

const LEGADO_FIXTURE = join(REPO, 'tests', 'fixtures', 'dependency-advisor', 'legado-worklist.json');

interface FrozenDep { id: string; status: string; usage: { files: number; importLines: number; usageLines: number } }
interface FrozenWorklist {
  schema: number;
  _meta: { generatedAt: string; legadoHead: string; legadoBranch: string; legadoRoot: string };
  summary: { byStatus: Record<string, number>; dependencies: number; gradleFiles: number; sourceFiles: number; versionCatalogs: number };
  dependencies: FrozenDep[];
}

function findFrozen(worklist: FrozenWorklist, id: string): FrozenDep {
  const dep = worklist.dependencies.find((item) => item.id === id);
  assert.ok(dep !== undefined, '冻结夹具里应有 ' + id + '，实际：' + worklist.dependencies.map((item) => item.id).join(', '));
  return dep;
}

const LEGADO_FULL = process.env.ARKTS_ADVISOR_FULL === '1';
const LEGADO_SKIP = !existsSync(LEGADO)
  ? '本机没有 /mnt/d/Project/legado-with-MD3'
  : LEGADO_FULL ? false : '设置 ARKTS_ADVISOR_FULL=1 才扫描真实 legado 树（约 52s，接近 60s 单例超时）';

test('dependency-advisor：legado 冻结工作单夹具（状态集合/usage/byStatus，毫秒级、不读外部树）', () => {
  // 快照生成命令与 legado HEAD 见 tests/fixtures/dependency-advisor/README.md 与 _meta。
  // 只断言稳定字段：状态集合、manual 名单、关键 usage 下界、分布下界；精确总数不钉死（易随树漂移）。
  const worklist = JSON.parse(readFileSync(LEGADO_FIXTURE, 'utf8')) as FrozenWorklist;
  assert.equal(worklist.schema, 1);
  assert.equal(worklist.dependencies.length, worklist.summary.dependencies);
  const ids = worklist.dependencies.map((dep) => dep.id);
  assert.equal(new Set(ids).size, ids.length, '冻结夹具的依赖 id 必须唯一');
  const byStatus: Record<string, number> = { auto: 0, partial: 0, manual: 0, none: 0 };
  for (const dep of worklist.dependencies) {
    assert.ok(['auto', 'partial', 'manual', 'none'].indexOf(dep.status) >= 0, dep.id + ' status 非法：' + dep.status);
    assert.ok(dep.usage.files >= 0 && dep.usage.importLines >= 0 && dep.usage.usageLines >= 0, dep.id + ' usage 计数非法');
    byStatus[dep.status]++;
  }
  assert.deepEqual(byStatus, worklist.summary.byStatus, 'byStatus 汇总必须与逐条状态一致');
  assert.ok(worklist.summary.gradleFiles >= 2);
  assert.ok(worklist.summary.sourceFiles >= 1000);
  assert.ok(worklist.summary.dependencies >= 30);
  assert.equal(findFrozen(worklist, 'androidx.room').status, 'none');
  const gson = findFrozen(worklist, 'com.google.code.gson');
  assert.equal(gson.status, 'none');
  assert.ok(gson.usage.files >= 10, 'gson 使用面应 >= 10 文件，实际 ' + gson.usage.files);
  assert.equal(findFrozen(worklist, 'com.squareup.okhttp3').status, 'partial', 'CPF 表有 @ohos/httpclient（非 drop-in）→ partial');
  assert.equal(findFrozen(worklist, 'androidx.compose').status, 'none');
  assert.equal(ids.some((id) => id.includes('io.legado')), false);
  assert.equal(ids.some((id) => id.startsWith('import:java') || id.startsWith('import:javax')), false);
  const manualIds = worklist.dependencies.filter((dep) => dep.status === 'manual').map((dep) => dep.id).sort();
  assert.deepEqual(manualIds, LEGADO_MANUAL_IDS, 'manual 集合变了：先判断是新增未收录依赖还是归类回归，再更新期望表');
  assert.ok((worklist.summary.byStatus.none ?? 0) >= 100);
  assert.ok((worklist.summary.byStatus.partial ?? 0) >= 40);
  assert.ok((worklist.summary.byStatus.auto ?? 0) >= 5);
  assert.equal(findFrozen(worklist, 'com.google.firebase').status, 'manual');
  assert.ok(worklist._meta.legadoHead.length > 0, '夹具必须记 legado HEAD，便于复算');
});

test('dependency-advisor：legado 真实依赖工作单（Room/Gson/OkHttp 明确 none；ARKTS_ADVISOR_FULL=1 才跑）', { skip: LEGADO_SKIP }, async () => {
  const out = join(REPO, 'out', 'exec-adapt', 'da-test-legado-' + process.pid);
  cleanup(out);
  try {
    // 不加 --json：真实工程工作单约 162MB，走 stdout 会触发 spawnSync 的 maxBuffer（64MB）→ ENOBUFS、status=null。
    // 改为让 CLI 正常写 --out 目录，再用流式扫描读 dependency-worklist.json（峰值只有单条依赖，不整块读进内存）。
    const result = run(['--root', LEGADO, '--out', out]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(existsSync(join(out, 'dependency-worklist.json')), '--out 应写出 dependency-worklist.json');
    const worklist = await scanWorklistFile(join(out, 'dependency-worklist.json'));
    assert.ok(worklist.summary.gradleFiles >= 2);
    assert.ok(worklist.summary.sourceFiles >= 1000);
    assert.ok(worklist.summary.dependencies >= 30);
    const room = findScanned(worklist, 'androidx.room');
    assert.equal(room.status, 'none');
    assert.ok(room.versions.includes('2.8.5'));
    const gson = findScanned(worklist, 'com.google.code.gson');
    assert.equal(gson.status, 'none');
    // 2026-11-23：嵌套副本 cases/*/stubs/gson 的 package 声明曾把 legado 真实 gson import 全吞掉（usageFiles 归 0）；
    // 修复（stubs/ 不参与 own-package 判定）后实测 2863，此下界重新有效。
    assert.ok(gson.usageFiles >= 10);
    const okhttp = findScanned(worklist, 'com.squareup.okhttp3');
    assert.equal(okhttp.status, 'partial', 'CPF 表有 @ohos/httpclient（非 drop-in）→ partial 而不是 none');
    assert.ok(okhttp.usageFiles >= 5);
    const compose = findScanned(worklist, 'androidx.compose');
    assert.equal(compose.status, 'none');
    assert.equal(worklist.items.some((dep) => dep.id.includes('io.legado')), false);
    assert.equal(worklist.items.some((dep) => dep.id.startsWith('import:java') || dep.id.startsWith('import:javax')), false);
    assert.ok(worklist.items.every((dep) => dep.agentActionCount > 0), '每一项都必须有 agentAction');
    // manual 不再用「<= 5」这种会随上游工程漂移的数字上限（legado 合入 CMP 分支后新增 11 项同类依赖即失效），
    // 改成钉死集合：manual 必须是 GMS/Firebase + KMP/CMP/原生 import + CMP 模块自身，多一项或少一项都红。
    const manualIds = worklist.items.filter((dep) => dep.status === 'manual').map((dep) => dep.id).sort();
    assert.deepEqual(manualIds, LEGADO_MANUAL_IDS, 'manual 集合变了：先判断是新增未收录依赖还是归类回归，再更新期望表');
    assert.ok(worklist.summary.byStatus.none >= 100, 'none 应上升，实际 ' + worklist.summary.byStatus.none);
    assert.ok(worklist.summary.byStatus.partial >= 40, 'partial 应上升，实际 ' + worklist.summary.byStatus.partial);
    assert.ok(worklist.summary.byStatus.auto >= 5);
    const firebase = findScanned(worklist, 'com.google.firebase');
    assert.equal(firebase.status, 'manual');
    assert.equal(firebase.blocked, true, 'GMS/Firebase 必须标 blocked（不假装可转）');
    assert.ok(existsSync(join(out, 'dependency-worklist.md')));
    assert.equal(worklist.items.some((dep) => dep.status === 'manual' && dep.classifiedBy === ''), false);
  } finally {
    cleanup(out);
  }
});

test('dependency-advisor：--out 工作单的流式读取与 JSON.parse 等价（真实工程读法回归）', async () => {
  const root = baseFixture();
  const out = join(REPO, 'out', 'exec-adapt', 'da-test-scan-' + process.pid);
  cleanup(out);
  try {
    const result = run(['--root', root, '--out', out, '--json']);
    const parsed = worklistOf(result);
    const scanned = await scanWorklistFile(join(out, 'dependency-worklist.json'));
    assert.deepEqual(scanned.summary, parsed.summary);
    assert.deepEqual(
      scanned.items.map((dep) => [dep.id, dep.status, dep.classifiedBy, dep.blocked, dep.versions, dep.usageFiles, dep.agentActionCount]),
      parsed.dependencies.map((dep) => [dep.id, dep.status, dep.classifiedBy, dep.blocked, dep.versions, dep.usage.files, dep.agentAction.length]),
      '流式读取的依赖字段与 --json stdout 的 JSON.parse 结果不一致',
    );
  } finally {
    cleanup(root, out);
  }
});
test('dependency-advisor：纯离线/零 AI（源码不引 http/模型 SDK，工作单声明 offline/ai）', () => {
  const source = readFileSync(join(REPO, 'src', 'adapters', 'dependency-advisor.ts'), 'utf8');
  assert.equal(source.includes("node:http"), false);
  assert.equal(source.includes("node:https"), false);
  assert.equal(source.includes('globalThis.fetch'), false);
  assert.equal(source.includes('apiKey'), false);
  assert.equal(source.includes('openai'), false);
  assert.equal(source.includes('anthropic'), false);
  const root = fixture({ 'app/build.gradle': 'dependencies {\n}\n' });
  const out = join(tmpdir(), 'dep-advisor-offline-' + process.pid);
  cleanup(out);
  try {
    const worklist = worklistOf(run(['--root', root, '--out', out, '--json']));
    assert.equal(worklist.offline, true);
    assert.equal(worklist.ai, false);
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：输出目录不可写时 exit 1（不是 0/2）', () => {
  const root = fixture({ 'app/build.gradle': 'dependencies {\n}\n' });
  const outFile = join(tmpdir(), 'dep-advisor-out-file-' + process.pid);
  writeFileSync(outFile, 'not a directory', 'utf8');
  try {
    const result = run(['--root', root, '--out', outFile, '--json']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dependency-advisor:/);
  } finally {
    cleanup(root, outFile);
  }
});

test('dependency-advisor：CPF 表接入——okhttp 命中 @ohos/httpclient 候选（partial，不自动 auto）', () => {
  const root = fixture({ 'app/build.gradle': "dependencies {\n    implementation 'com.squareup.okhttp3:okhttp:4.12.0'\n}\n" });
  const out = join(tmpdir(), 'dep-advisor-cpf-okhttp-' + process.pid);
  cleanup(out);
  try {
    const worklist = worklistOf(run(['--root', root, '--out', out, '--json']));
    assert.equal(worklist.cpfTable, 'loaded');
    assert.ok(worklist.cpf, 'CPF 表加载后必须有元信息');
    assert.equal(worklist.cpf.entries, 667);
    assert.equal(worklist.cpf.matchable, 307);
    assert.equal(worklist.cpf.stale, false);
    const okhttp = find(worklist, 'com.squareup.okhttp3');
    assert.equal(okhttp.status, 'partial', 'CPF 有 @ohos/httpclient（非 drop-in）→ partial');
    const candidate = okhttp.candidates.find((item) => item.kind === 'ohpm-cpf');
    assert.ok(candidate, '必须有 ohpm-cpf 候选：' + JSON.stringify(okhttp.candidates));
    assert.equal(candidate.pkg, '@ohos/httpclient');
    assert.match(candidate.repoUrl ?? '', /^https:\/\//);
    assert.ok((candidate.reason ?? '').length > 0, '候选必须带 reason');
    assert.equal(candidate.ohpm, null, 'CPF 表默认离线生成，ohpm 为 null');
    assert.ok(okhttp.evidence.some((line) => line.includes('@ohos/httpclient')), '证据必须点名移植包：' + JSON.stringify(okhttp.evidence));
    assert.equal(okhttp.evidence.some((line) => line.includes('OHPM 无 OkHttp 等价包')), false, '过期断言必须已被剔除');
    assert.equal(okhttp.verified, null, '没有人工核对记录时不得带 verifiedBy');
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：CPF 表无 gson/room 同名条目 → 不给候选、保持 none（不硬凑）', () => {
  const root = baseFixture();
  const out = join(tmpdir(), 'dep-advisor-cpf-miss-' + process.pid);
  cleanup(out);
  try {
    const worklist = worklistOf(run(['--root', root, '--out', out, '--json']));
    const gson = find(worklist, 'com.google.code.gson');
    assert.equal(gson.status, 'none');
    assert.equal(gson.candidates.some((candidate) => candidate.kind === 'ohpm-cpf'), false, 'CPF 无 gson 同名条目，不能硬凑候选：' + JSON.stringify(gson.candidates));
    const room = find(worklist, 'androidx.room');
    assert.equal(room.status, 'none');
    assert.equal(room.candidates.some((candidate) => candidate.kind === 'ohpm-cpf'), false, 'CPF 无 room 同名条目，不能硬凑候选：' + JSON.stringify(room.candidates));
  } finally {
    cleanup(root, out);
  }
});

test('dependency-advisor：CPF 表缺失 → cpfTable=missing、回退启发式、不抛错', (t) => {
  const dir = tempAdvisorTree();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = writeOkhttpProject(dir); // 故意不写 rules/cpf-libraries.json
  const worklist = runAdvisorIn(dir, project);
  assert.equal(worklist.cpfTable, 'missing');
  assert.equal(worklist.cpf, null);
  assert.ok(worklist.warnings.some((warning) => warning.startsWith('cpf-table-missing')), '缺失不得静默：' + JSON.stringify(worklist.warnings));
  const okhttp = find(worklist, 'com.squareup.okhttp3');
  assert.equal(okhttp.status, 'none', '表缺失时必须是纯启发式结论');
  assert.equal(okhttp.candidates.some((candidate) => candidate.kind === 'ohpm-cpf'), false);
});

test('dependency-advisor：ohpm-verified.json 有核对记录 → auto + verifiedBy；无记录不得 auto', (t) => {
  const dir = tempAdvisorTree();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'rules', 'cpf-libraries.json'), readFileSync(join(REPO, 'rules', 'cpf-libraries.json'), 'utf8'), 'utf8');
  writeFileSync(join(dir, 'rules', 'ohpm-verified.json'), JSON.stringify({
    schema: 1,
    entries: [{ dependency: 'com.squareup.retrofit2', pkg: '@ohos/retrofit', verifiedBy: 'fixture-reviewer', verifiedAt: '2026-11-22', note: '用例内的示例核对记录' }],
  }, null, 2) + '\n', 'utf8');
  const project = join(dir, 'proj');
  mkdirSync(join(project, 'app'), { recursive: true });
  writeFileSync(join(project, 'app', 'build.gradle'), "dependencies {\n    implementation 'com.squareup.retrofit2:retrofit:2.11.0'\n    implementation 'com.google.code.gson:gson:2.10.1'\n}\n", 'utf8');
  const worklist = runAdvisorIn(dir, project);
  const retrofit = worklist.dependencies.find((dep) => dep.id.includes('retrofit'));
  assert.ok(retrofit, 'fixture 里应有 retrofit 条目：' + worklist.dependencies.map((dep) => dep.id).join(','));
  assert.equal(retrofit.status, 'auto', '人工核对过的映射允许升 auto');
  assert.deepEqual(retrofit.verified, { by: 'fixture-reviewer', at: '2026-11-22', pkg: '@ohos/retrofit' });
  assert.ok(retrofit.candidates.some((candidate) => candidate.kind === 'ohpm-cpf' && candidate.pkg === '@ohos/retrofit'));
  assert.ok(retrofit.evidence.some((line) => line.includes('verifiedBy')));
  const autoItems = worklist.dependencies.filter((dep) => dep.status === 'auto');
  assert.deepEqual(autoItems.map((dep) => dep.id), [retrofit.id], '没有核对记录的依赖不得变 auto');
  assert.ok(autoItems.every((dep) => dep.verified !== null));
  const gson = worklist.dependencies.find((dep) => dep.id === 'com.google.code.gson');
  assert.ok(gson, 'fixture 里应有 gson 条目');
  assert.equal(gson.status, 'none', '无核对记录时 none 不得变 auto');
  assert.equal(gson.verified, null);
});

test('dependency-advisor：CPF 表超过 90 天 → stale=true 且告警，不阻断输出', (t) => {
  const dir = tempAdvisorTree();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const table = JSON.parse(readFileSync(join(REPO, 'rules', 'cpf-libraries.json'), 'utf8')) as { generatedAt: string };
  table.generatedAt = new Date(Date.now() - 120 * 86400000).toISOString();
  writeFileSync(join(dir, 'rules', 'cpf-libraries.json'), JSON.stringify(table) + '\n', 'utf8');
  const project = writeOkhttpProject(dir);
  const worklist = runAdvisorIn(dir, project);
  assert.ok(worklist.cpf, 'CPF 表仍应加载（陈旧不阻断）');
  assert.equal(worklist.cpf.stale, true);
  assert.ok((worklist.cpf.ageDays ?? 0) >= 120);
  assert.ok(worklist.warnings.some((warning) => warning.startsWith('cpf-table-stale')), '陈旧必须留可诊断告警：' + JSON.stringify(worklist.warnings));
  assert.equal(find(worklist, 'com.squareup.okhttp3').status, 'partial', '陈旧也要照常给候选');
});

test('stub 包声明不得吞掉真实第三方 import（stubs/ 不参与 own-package 判定）', () => {
  // 2026-11-23 回归：legado 树内嵌套副本的 cases/*/stubs/gson 声明了 `package com.google.gson`，
  // 旧实现把全树 package 声明都当「项目自身包」，导致 8103 行真实 gson import 被当内部 import 丢掉（usage=0）。
  const root = fixture({
    'app/src/main/java/io/demo/UseGson.kt': 'package io.demo\n\nimport com.google.gson.Gson\n\nclass UseGson { val g = Gson() }\n',
    'stubs/gson/Gson.kt': 'package com.google.gson\n\nclass Gson\n',
  });
  const out = join(tmpdir(), 'dep-advisor-stub-' + process.pid);
  cleanup(out);
  try {
    const worklist = worklistOf(run(['--root', root, '--out', out, '--json']));
    const gson = find(worklist, 'com.google.code.gson');
    assert.ok(gson.usage.importLines >= 1, 'stub 的 package 声明不得把真实 import 当内部 import 丢掉');
    assert.ok(gson.usage.files >= 1);
  } finally {
    cleanup(root, out);
  }
});
