import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { ensureGitignoreFixtures } from './support/gitignore-fixtures.mjs';

/**
 * 直接测仓库里的 cli/detect-stack.ts（契约：docs/contracts/stack-input.md、stack-verdict.md、
 * gate-exit-codes.md、migration-route.md）。夹具全部是合成样本，只验证判定逻辑，不代表真实工程。
 *
 * 四场景（任务书验收）：
 *   a) android 多模块含一个不可迁移模块 → exit 0 + blockers
 *   b) KMP+CMP 特征但 selectable=false 路线命中 → exit 2
 *   c) 空目录 → exit 2（kind=unknown）
 *   d) 只含 apk 指纹的包 → exit 6（plain）或对应路线（flutter/rn → exit 5）
 *   e) 纯 web 工程（index.html + vite）→ web 栈 + arkweb-host + exit 5
 *   f) Tauri 工程（@tauri-apps/api + src-tauri）→ web 栈 + arkweb-host + exit 5
 *   g) 只有 index.html、无构建器 → 2 分 low → route=null + exit 2（禁止为可达性放宽规则）
 *   h) source 2 vs arkweb 2 hybrid → tiebreak 生效，但规则 C 仍置空 route（exit 2）
 *   i) 判定器与注册表同源：limits 来自注册表、--routes 改 selectable 行为随之变化、缺文件 exit 1
 *   k) 注册表 migration-route/3：版本门（/3 正式、/2 与 /1 弃用提示、其它 exit 1）、passCriteria 校验、handoff 直用
 *   l) Cordova 最小夹具 → recompile-cordova / exit 5 / handoff 组织与命令
 *   m) Ionic/Capacitor 最小夹具 → recompile-ionic / exit 5
 *   n) 只有 www/index.html 的弱信号 → 2 分 low → route=null + exit 2（防放宽）
 *   o) cordova 栈命中但注册表缺路线 → E_ROUTES_REGISTRY + exit 1（不静默降级）
 *   p) stack-input/5 互斥自查（ionic 优先 / electron 排除 cordova·ionic / web 排除）+ 嵌套 config.xml 不识别
 *   q) config.xml root-only：一级子目录 config.xml 不识别 → unknown/exit 2
 *   r) Cordova APK 指纹（assets/www/config.xml）→ recompile-cordova / exit 5
 *   s) Ionic APK 指纹（assets/www/capacitor.config.json）→ recompile-ionic / exit 5；同包内 cordova+ionic 优先判 ionic
 *   t) .gitignore（generated/）排除并记 reason；u) 取反重新包含；v) --ignore-gitignore；w) 共享策略四类跳过；x) 无 .gitignore 回归
 * 另加：作用域为空、deny/--include-vendor、APK 拒绝路径、--help。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(repoRoot, 'cli', 'detect-stack.ts');
const FIX = join(repoRoot, 'tests', 'fixtures', 'detect-stack');

// .gitignore 夹具的样本按设计进不了 git 历史（拆仓/克隆后必缺）：运行时就地补齐
ensureGitignoreFixtures();

interface TestHooks {
  after(fn: () => void): void;
}

interface Candidate {
  route: string;
  reason: string;
}

interface RouteDecision {
  route: string | null;
  confidence: 'high' | 'medium' | 'low';
  ambiguous: { candidates: Candidate[] };
  requiresHuman: boolean;
}

interface ModuleRoute extends RouteDecision {
  module: string;
  inheritedFromProject: boolean;
  evidenceRefs: string[];
}

interface Verdict {
  schemaVersion: string;
  kind: 'source-tree' | 'apk' | 'unknown';
  stacks: string[];
  input: {
    schemaVersion: string;
    kind: string;
    root: string;
    stacks: string[];
    sources: Array<{ type: string; path: string; sha256?: string }>;
    scope: Scope;
    apk: null | { path: string; entryCount: number; fingerprints: string[]; hasManifest: boolean; contentHash: string };
    options: { includeVendor: boolean };
    contentHash: string;
  };
  inputRef: { path: string; contentHash: string };
  scope: Scope;
  projectRoute: RouteDecision;
  moduleRoutes: ModuleRoute[];
  residual: { modules: string[]; members: Array<Record<string, unknown>>; reason: string };
  blockers: Array<{ module: string; route: string; reason: string }>;
  handoffPack: null | { path: string; schemaVersion: string; limits?: string[] };
  tiebreak: null | { ruleId: string; applied: boolean; chosen: string | null };
  evidence: Array<{ type: string; value: unknown; ref: string }>;
  notes: string;
  scores?: Record<string, number>;
}

interface Scope {
  resolvedBy: string;
  modules: Array<{ name: string; path: string; exists: boolean }>;
  extraRoots: string[];
  excluded: Array<{ path: string; reason: string }>;
}

const ROUTE_IDS = new Set([
  'source-translate',
  'kmp-logic-reuse',
  'kmp-cmp-reuse',
  'recompile-flutter',
  'recompile-rn',
  'electron-desktop',
  'arkweb-host',
  'cannot-recover',
  'recompile-cordova',
  'recompile-ionic',
]);

function makeTmp(t: TestHooks, prefix = 'arkts-detect-stack-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args: string[], cwd: string) {
  const res = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: 'utf8' });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function detectJson(args: string[], cwd: string, expectedExit: number): Verdict {
  const res = runCli([...args, '--json'], cwd);
  assert.equal(res.code, expectedExit, 'stderr: ' + res.stderr + '\nstdout: ' + res.stdout.slice(0, 2000));
  return JSON.parse(res.stdout) as Verdict;
}

function runFixture(name: string, t: TestHooks, extra: string[] = []) {
  const cwd = makeTmp(t);
  const root = join(FIX, name);
  return { cwd, root, res: runCli(['--root', root, '--json', ...extra], cwd) };
}

function updateFixtureVerdict(t: TestHooks, name: string, extra: string[] = []): { verdict: Verdict; exitCode: number | null; cwd: string } {
  const cwd = makeTmp(t);
  const res = runCli(['--root', join(FIX, name), '--json', ...extra], cwd);
  assert.notEqual(res.code, 3, 'exit 3 被 adapt-arkts 占用，本入口不得返回');
  assert.notEqual(res.code, 4, 'exit 4 被 gen-golden 占用，本入口不得返回');
  return { verdict: JSON.parse(res.stdout) as Verdict, exitCode: res.code, cwd };
}

/** stack-verdict.md §4 的机械断言（服务端/契约侧要求，测试内固化）。 */
function assertVerdictContract(v: Verdict): void {
  assert.equal(v.schemaVersion, 'stack-verdict/3');
  assert.equal(v.input.schemaVersion, 'stack-input/5');
  // schema 3：顶层 scope/stacks 必填，input 与 inputRef 至少给一个（本实现两者都给）
  assert.ok(Array.isArray(v.stacks), '顶层 stacks 必填');
  assert.equal(typeof v.scope.resolvedBy, 'string');
  assert.ok(v.input && v.inputRef && v.inputRef.contentHash.length > 0);
  assert.ok(['source-tree', 'apk', 'unknown'].includes(v.kind), 'kind 三值');
  assert.ok(v.inputRef.contentHash.length > 0, 'contentHash 非空');
  assert.equal(v.inputRef.contentHash, v.input.contentHash, 'inputRef 与 input 的 contentHash 一致');

  // §4.1 residual / blockers 形状
  assert.ok(v.residual && Array.isArray(v.residual.modules) && Array.isArray(v.residual.members), 'residual 三键');
  assert.equal(typeof v.residual.reason, 'string');
  assert.ok(v.residual.reason.length > 0, 'residual.reason 非空');
  assert.ok(!v.residual.modules.includes('*'), 'residual.modules 不得用通配');
  assert.ok(Array.isArray(v.blockers));
  for (const b of v.blockers) {
    assert.equal(b.route, 'cannot-recover');
    assert.equal(typeof b.module, 'string');
    assert.ok(b.reason.length > 0);
  }

  // §4.2 moduleRoutes 非空，或作用域无法解析（moduleRoutes=[] 且 route=null + requiresHuman）
  const scopeUnresolvable = v.moduleRoutes.length === 0;
  if (scopeUnresolvable) {
    assert.equal(v.projectRoute.route, null, '空 moduleRoutes 只能来自作用域无法解析');
    assert.equal(v.projectRoute.requiresHuman, true);
    assert.equal(v.input.scope.modules.length, 0);
  }

  // §4.3 低置信度 / 歧义蕴含 route=null + requiresHuman
  for (const layer of [v.projectRoute, ...v.moduleRoutes]) {
    if (layer.confidence === 'low' || layer.ambiguous.candidates.length > 0) {
      assert.equal(layer.route, null, 'low/ambiguous 层 route 必须为 null');
      assert.equal(layer.requiresHuman, true);
    }
  }

  // §4.4 projectRoute.route=null ⇒ 所有模块 route 为 null
  if (v.projectRoute.route === null) {
    for (const m of v.moduleRoutes) assert.equal(m.route, null, '项目层 null ⇒ 模块层全 null');
  }

  // §4.5 route 闭包
  for (const r of [v.projectRoute.route, ...v.moduleRoutes.map((m) => m.route)]) {
    if (r !== null) assert.ok(ROUTE_IDS.has(r), 'route 必须是注册表 8 个 id 之一：' + r);
  }

  // §4.6 模块覆盖：moduleRoutes[].module 集合 == scope.modules[].name 集合
  const mods = v.moduleRoutes.map((m) => m.module).sort();
  const scopeMods = v.scope.modules.map((m) => m.name).sort();
  assert.deepEqual(mods, scopeMods, 'moduleRoutes 必须逐模块覆盖 scope.modules');

  // selectable=false 路线只能出现在 candidates（migration-route §3.9）
  assert.notEqual(v.projectRoute.route, 'kmp-cmp-reuse');
  for (const m of v.moduleRoutes) assert.notEqual(m.route, 'kmp-cmp-reuse');

  // 形态一致（stack-input §4.2）
  if (v.kind === 'source-tree') assert.ok(v.stacks.length >= 1, 'source-tree 必须有栈');
  if (v.kind === 'unknown') assert.deepEqual(v.stacks, [], 'unknown 不得有栈');
  if (v.kind === 'apk') assert.notEqual(v.input.apk, null, 'apk 必有 apk 元数据');

  // 路径守卫（stack-input §4.4）：modules[].path 与 extraRoots 不得含 deny 段/隐藏段
  const deny = new Set(['.refs', 'node_modules', 'build', '.gradle']);
  for (const p of [...v.scope.modules.map((m) => m.path), ...v.scope.extraRoots]) {
    for (const seg of p.split('/')) {
      assert.ok(!deny.has(seg), 'deny 段出现在 scope 路径：' + p);
      if (!v.input.options.includeVendor) {
        assert.ok(!(seg.startsWith('.') && seg !== '.'), '隐藏段出现在 scope 路径：' + p);
      }
    }
  }

  // contentHash 可复算（D4.2：kind/stacks/root + sources，零 sources 也不同值）
  const material = [
    'kind:' + v.input.kind,
    'stacks:' + v.input.stacks.join(','),
    'root:' + v.input.root,
    ...v.input.sources.map((s) => s.type + ':' + s.path + ':' + (s.sha256 ?? '')),
  ].join('\n');
  assert.equal(v.input.contentHash, 'sha256:' + createHash('sha256').update(material).digest('hex'), 'contentHash 必须可复算');
}

// ---------------------------------------------------------------------------
// a) android 多模块 + 一个不可迁移模块（Rhino）⇒ 部分可做 = 0 + blockers
// ---------------------------------------------------------------------------
test('detect-stack a: android 多模块含不可迁移模块 → source-translate + blockers + exit 0', (t) => {
  const cwd = makeTmp(t);
  const root = join(FIX, 'android-multi');
  const res = runCli(['--root', root, '--json'], cwd);
  assert.equal(res.code, 0, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'source-tree');
  assert.deepEqual(v.stacks, ['android']);
  assert.equal(v.input.scope.resolvedBy, 'android');

  // 作用域只认 settings include（app/lib/legacy），不自动发现模块
  assert.deepEqual(v.scope.modules.map((m) => m.name).sort(), ['app', 'legacy', 'lib']);
  assert.ok(v.scope.modules.every((m) => m.exists));
  // vendored .refs 被 deny 并逐条记录，隐藏目录内的 KMP 不进 scope（report.md:33 的陷阱）
  const refs = v.scope.excluded.find((e) => e.path === '.refs');
  assert.ok(refs !== undefined, 'excluded 必须逐条记录 .refs');
  assert.equal(refs.reason, 'deny-segment:.refs');
  for (const m of v.scope.modules) assert.ok(!m.path.includes('.refs'));

  // 项目层：source-translate，medium（120 平台 import + android 壳 = 3 分；单命中分差 = ∞）
  assert.equal(v.projectRoute.route, 'source-translate');
  assert.equal(v.projectRoute.confidence, 'medium');
  assert.equal(v.projectRoute.requiresHuman, false);
  assert.deepEqual(v.projectRoute.ambiguous.candidates, []);
  assert.deepEqual(v.scores, { 'source-translate': 3 });
  // 没有任何 KMP 路线被 vendored 代码骗出来
  assert.ok(!('kmp-cmp-reuse' in (v.scores ?? {})));
  assert.ok(!('kmp-logic-reuse' in (v.scores ?? {})));

  // 模块层：逐模块一条，legacy 因 Rhino 动态脚本落 cannot-recover
  const byName = new Map(v.moduleRoutes.map((m) => [m.module, m]));
  assert.equal(v.moduleRoutes.length, 3);
  assert.equal(byName.get('app')?.route, 'source-translate');
  assert.equal(byName.get('app')?.inheritedFromProject, true);
  assert.equal(byName.get('lib')?.route, 'source-translate');
  assert.equal(byName.get('legacy')?.route, 'cannot-recover');
  assert.equal(byName.get('legacy')?.confidence, 'high');
  assert.equal(byName.get('legacy')?.requiresHuman, true);

  // blockers：逐条列出、route 固定 cannot-recover
  assert.deepEqual(v.blockers.map((b) => b.module), ['legacy']);
  assert.equal(v.blockers[0].route, 'cannot-recover');

  // residual 明显小于全仓：只有可执行模块进入，legacy 不转写
  assert.deepEqual(v.residual.modules, ['app', 'lib']);
  assert.equal(v.residual.members.length, 0);
  assert.ok(!v.residual.modules.includes('legacy'));
  assert.ok(v.residual.reason.includes('legacy'));

  // 0 不是「零残留/零阻塞」：blockers 非空且必须打印
  assert.equal(v.handoffPack, null);
  const human = runCli(['--root', root], cwd);
  assert.equal(human.code, 0);
  assert.ok(human.stdout.includes('legacy'), 'blockers 非空必须出现在 stdout');
  assert.ok(human.stdout.includes('退出码: 0'));
});

// ---------------------------------------------------------------------------
// b) KMP+CMP：selectable=false 路线命中 ⇒ route=null + candidates + exit 2
// ---------------------------------------------------------------------------
test('detect-stack b: KMP+CMP 命中 selectable=false → route=null + exit 2', (t) => {
  const cwd = makeTmp(t);
  const root = join(FIX, 'kmp-cmp');
  const res = runCli(['--root', root, '--json'], cwd);
  assert.equal(res.code, 2, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'source-tree');
  assert.deepEqual(v.stacks, ['android']);
  assert.deepEqual(v.scope.modules.map((m) => m.name).sort(), ['androidApp', 'shared']);

  // 4 分（kmp-cmp）> 3 分（kmp-logic）> 1 分（source）⇒ 首选是 selectable=false
  assert.equal((v.scores ?? {})['kmp-cmp-reuse'], 4);
  assert.equal((v.scores ?? {})['kmp-logic-reuse'], 3);
  assert.equal(v.projectRoute.route, null);
  assert.equal(v.projectRoute.confidence, 'low');
  assert.equal(v.projectRoute.requiresHuman, true);
  const cands = v.projectRoute.ambiguous.candidates.map((c) => c.route);
  assert.ok(cands.includes('kmp-cmp-reuse'), '必须把 selectable=false 路线列进候选');
  assert.ok(cands.includes('kmp-logic-reuse'), '必须同时列出默认可裁决候选');

  // 项目层 null ⇒ 模块层全 null（不得从模块层绕过「判不出」）
  assert.ok(v.moduleRoutes.length > 0);
  for (const m of v.moduleRoutes) assert.equal(m.route, null);
  assert.deepEqual(v.residual.modules, []);
  assert.deepEqual(v.blockers, []);
  assert.equal(v.handoffPack, null);
});

// ---------------------------------------------------------------------------
// c) 空目录（零栈证据）⇒ kind=unknown + exit 2，且不是输入拒绝
// ---------------------------------------------------------------------------
test('detect-stack c: 空目录/零栈证据 → kind=unknown + exit 2（不是 E_*）', (t) => {
  const cwd = makeTmp(t);
  const emptyDir = makeTmp(t, 'arkts-detect-empty-');
  const res = runCli(['--root', emptyDir, '--json'], cwd);
  assert.equal(res.code, 2, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'unknown');
  assert.deepEqual(v.stacks, []);
  assert.equal(v.input.scope.resolvedBy, 'unknown');
  assert.deepEqual(v.scope.modules.map((m) => m.name), ['.']);
  assert.equal(v.projectRoute.route, null);
  assert.equal(v.projectRoute.confidence, 'low');
  assert.equal(v.projectRoute.requiresHuman, true);
  assert.deepEqual(v.projectRoute.ambiguous.candidates, []);
  assert.deepEqual(v.moduleRoutes.map((m) => m.module), ['.']);
  assert.equal(v.moduleRoutes[0].route, null);
  assert.deepEqual(v.residual.modules, []);
  assert.deepEqual(v.blockers, []);
  assert.equal(res.stdout.includes('"error"'), false, '空目录不得落 E_* 拒绝');

  // 只有被 deny 的隐藏目录（.refs 内甚至有 KMP 源码）也必须落 unknown，不能判成 kmp
  const skipped = runCli(['--root', join(FIX, 'empty'), '--json'], cwd);
  assert.equal(skipped.code, 2, skipped.stderr);
  const v2 = JSON.parse(skipped.stdout) as Verdict;
  assert.equal(v2.kind, 'unknown');
  assert.deepEqual(v2.stacks, []);
  assert.ok(v2.scope.excluded.some((e) => e.path === '.refs'), '被跳过路径要逐条记录');
  assert.deepEqual(v2.residual.modules, []);
});

// ---------------------------------------------------------------------------
// d) 只含 APK 指纹的包：plain → 6，flutter/rn → 5（对应路线）
// ---------------------------------------------------------------------------
test('detect-stack d: APK 指纹定栈（plain=6，flutter/rn=5）', (t) => {
  const cwd = makeTmp(t);
  const apkDir = join(FIX, 'apk');

  const plainRes = runCli(['--apk', join(apkDir, 'plain.apk'), '--json'], cwd);
  assert.equal(plainRes.code, 6, plainRes.stderr);
  const plain = JSON.parse(plainRes.stdout) as Verdict;
  assertVerdictContract(plain);
  assert.equal(plain.kind, 'apk');
  assert.deepEqual(plain.stacks, [], '五栈指纹全未命中');
  assert.equal(plain.input.scope.resolvedBy, 'apk-default', 'apk 未命中指纹 → resolvedBy=apk-default（schema 3）');
  assert.equal(plain.projectRoute.route, 'cannot-recover');
  assert.equal(plain.projectRoute.requiresHuman, true);
  assert.deepEqual(plain.moduleRoutes.map((m) => m.module), ['apk']);
  assert.equal(plain.moduleRoutes[0].route, 'cannot-recover');
  assert.equal(plain.blockers.length, plain.moduleRoutes.length, 'exit 6：blockers 覆盖全部模块');
  assert.deepEqual(plain.blockers.map((b) => b.module), ['apk']);
  assert.deepEqual(plain.residual.modules, []);
  assert.equal(plain.handoffPack, null, '6 不给交接包');
  assert.equal(existsSync(join(cwd, 'out/stack/handoff.json')), false);

  const flutterRes = runCli(['--apk', join(apkDir, 'flutter.apk'), '--json'], cwd);
  assert.equal(flutterRes.code, 5, flutterRes.stderr);
  const flutter = JSON.parse(flutterRes.stdout) as Verdict;
  assertVerdictContract(flutter);
  assert.equal(flutter.kind, 'apk');
  assert.deepEqual(flutter.stacks, ['flutter']);
  assert.equal(flutter.input.scope.resolvedBy, 'flutter', 'apk 命中指纹 → resolvedBy=首栈名');
  assert.equal(flutter.projectRoute.route, 'recompile-flutter');
  assert.equal(flutter.projectRoute.confidence, 'high');
  assert.deepEqual(flutter.moduleRoutes.map((m) => m.module), ['apk']);
  assert.equal(flutter.moduleRoutes[0].route, 'recompile-flutter');
  assert.equal(flutter.input.apk?.hasManifest, true);
  assert.ok((flutter.input.apk?.entryCount ?? 0) >= 4);
  assert.ok(flutter.input.apk?.fingerprints.includes('lib/arm64-v8a/libflutter.so'));
  // 5 必须给交接包，且 JSON 侧带 limits 原文
  assert.notEqual(flutter.handoffPack, null);
  assert.equal(flutter.handoffPack?.schemaVersion, 'handoff-pack/2');
  assert.ok((flutter.handoffPack?.limits ?? []).length >= 1, 'JSON 必须带 limits 原文');
  assert.equal(existsSync(join(cwd, 'out/stack/handoff.json')), true, 'exit 5 必须落 handoff.json');

  const human = runCli(['--apk', join(apkDir, 'flutter.apk')], cwd);
  assert.equal(human.code, 5);
  assert.ok(human.stdout.includes('handoff-pack:'), 'exit 5 stdout 必须有 handoff-pack 行');
  assert.ok(human.stdout.includes('route: recompile-flutter'));
  for (const limit of flutter.handoffPack?.limits ?? []) assert.ok(human.stdout.includes('limits: ' + limit), 'limits 必须逐字打印');

  const rnRes = runCli(['--apk', join(apkDir, 'rn.apk'), '--json'], cwd);
  assert.equal(rnRes.code, 5, rnRes.stderr);
  const rn = JSON.parse(rnRes.stdout) as Verdict;
  assertVerdictContract(rn);
  assert.deepEqual(rn.stacks, ['rn']);
  assert.equal(rn.projectRoute.route, 'recompile-rn');
});

test('detect-stack: APK 拒绝路径（E_APK_NOT_ZIP / E_APK_NO_MANIFEST）→ exit 2 且不产 verdict', (t) => {
  const cwd = makeTmp(t);
  const apkDir = join(FIX, 'apk');
  for (const [file, code] of [
    ['not-a-zip.apk', 'E_APK_NOT_ZIP'],
    ['missing-manifest.apk', 'E_APK_NO_MANIFEST'],
  ] as const) {
    const res = runCli(['--apk', join(apkDir, file), '--json'], cwd);
    assert.equal(res.code, 2, res.stderr);
    const payload = JSON.parse(res.stdout) as { error: string; message: string };
    assert.equal(payload.error, code);
    assert.ok(payload.message.length > 0);
    assert.equal(existsSync(join(cwd, 'out/stack/verdict.json')), false, '拒绝路径不产 verdict');
  }
});

// ---------------------------------------------------------------------------
// e) 纯 web 工程（schema 3 新增 web 栈）⇒ arkweb-host 可达，exit 5
// ---------------------------------------------------------------------------
test('detect-stack e: 纯 web 工程（index.html + vite）→ web 栈 + arkweb-host + exit 5', (t) => {
  const cwd = makeTmp(t);
  const root = join(FIX, 'pure-web');
  const res = runCli(['--root', root, '--json'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'source-tree', '有 web 栈就不是 unknown');
  assert.deepEqual(v.stacks, ['web']);
  assert.equal(v.input.scope.resolvedBy, 'web');
  // web 栈 2 + index.html&bundler 双证据 1 = 3 ⇒ medium（不是 low，所以 route 不被规则 C 置空）
  assert.equal((v.scores ?? {})['arkweb-host'], 3);
  assert.equal(v.projectRoute.route, 'arkweb-host');
  assert.equal(v.projectRoute.confidence, 'medium');
  assert.equal(v.projectRoute.requiresHuman, false);
  assert.deepEqual(v.projectRoute.ambiguous.candidates, []);
  assert.deepEqual(v.moduleRoutes.map((m) => m.module), ['.']);
  assert.equal(v.moduleRoutes[0].route, 'arkweb-host');
  assert.deepEqual(v.blockers, []);
  assert.deepEqual(v.residual.modules, []);

  // external ⇒ 5 必须给交接包（handoff-pack/2，limits 必填非空）
  assert.notEqual(v.handoffPack, null);
  assert.equal(v.handoffPack?.schemaVersion, 'handoff-pack/2');
  assert.ok((v.handoffPack?.limits ?? []).length >= 1);
  const packPath = v.handoffPack?.path ?? '';
  assert.ok(packPath.endsWith('handoff.json'));
  assert.ok(!packPath.startsWith('/'), 'handoffPack.path 必须是相对路径（产物不能随 cwd 迁移而失效）');
  // C4：verdict.handoffPack.limits 必须与包内 limits[].text 逐条一致
  const pack = JSON.parse(readFileSync(join(cwd, 'out/stack/handoff.json'), 'utf8')) as { schemaVersion: string; limits: Array<{ id: string; text: string }> };
  assert.equal(pack.schemaVersion, 'handoff-pack/2');
  assert.deepEqual(v.handoffPack?.limits, pack.limits.map((l) => l.text));
  const human = runCli(['--root', root], cwd);
  assert.equal(human.code, 5);
  assert.ok(human.stdout.includes('route: arkweb-host'));
  for (const limit of v.handoffPack?.limits ?? []) assert.ok(human.stdout.includes('limits: ' + limit));
});

// ---------------------------------------------------------------------------
// f) Tauri 工程（归 web 栈）⇒ arkweb-host，exit 5
// ---------------------------------------------------------------------------
test('detect-stack f: Tauri 工程（@tauri-apps/api + src-tauri）→ web 栈 + arkweb-host + exit 5', (t) => {
  const cwd = makeTmp(t);
  const root = join(FIX, 'tauri-app');
  const res = runCli(['--root', root, '--json'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'source-tree');
  assert.deepEqual(v.stacks, ['web'], 'tauri 归 web 栈');
  // web 栈 2 + html&bundler 1 + tauri 2 = 5 ⇒ high
  assert.equal((v.scores ?? {})['arkweb-host'], 5);
  assert.equal(v.projectRoute.route, 'arkweb-host');
  assert.equal(v.projectRoute.confidence, 'high');
  // tauri 是 web 栈的子标记，靠 evidence 表达；scope.extraRoots 按契约只收 dist/www
  assert.equal(v.evidence.some((e) => e.type === 'tauri'), true, 'tauri 子标记进 evidence');
  for (const r of v.scope.extraRoots) assert.ok(['dist', 'www'].includes(r), 'web 的 extraRoots 只允许 dist/www（stack-input §2.2 第 8 条）');
  assert.notEqual(v.handoffPack, null);
});

// ---------------------------------------------------------------------------
// g) 只有 index.html、无构建器 ⇒ 2 分 low：禁止为「可达性」放宽 low 规则（D2）
// ---------------------------------------------------------------------------
test('detect-stack g: 只有 index.html、无构建器 → 2 分 low → route=null + exit 2', (t) => {
  const cwd = makeTmp(t);
  const root = join(FIX, 'web-only-index');
  const res = runCli(['--root', root, '--json'], cwd);
  assert.equal(res.code, 2, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'source-tree', 'index.html 已足以命中 web 栈');
  assert.deepEqual(v.stacks, ['web']);
  assert.deepEqual(v.scores, { 'arkweb-host': 2 }, '只有根 index.html ⇒ 2 分（单信号不加额外证据分）');
  assert.equal(v.projectRoute.confidence, 'low');
  assert.equal(v.projectRoute.route, null, 'low ⇒ route=null（规则 C 不放宽）');
  assert.equal(v.projectRoute.requiresHuman, true);
  for (const m of v.moduleRoutes) assert.equal(m.route, null);
  assert.deepEqual(v.residual.modules, []);
  assert.equal(v.handoffPack, null, 'exit 2 不产交接包');
});

// ---------------------------------------------------------------------------
// h) source 2 vs arkweb 2 hybrid：tiebreak 生效，但规则 C 仍置空 route（D3）
// ---------------------------------------------------------------------------
test('detect-stack h: source 2 vs arkweb 2 hybrid → tiebreak 记录 + 规则 C 仍置空（exit 2）', (t) => {
  const cwd = makeTmp(t);
  const root = join(FIX, 'hybrid-2v2');
  const res = runCli(['--root', root, '--json'], cwd);
  assert.equal(res.code, 2, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.deepEqual(v.stacks.slice().sort(), ['android', 'web']);
  assert.deepEqual(v.scores, { 'source-translate': 2, 'arkweb-host': 2 });
  assert.notEqual(v.tiebreak, null, '2v2 并列必须写 tiebreak');
  assert.equal(v.tiebreak?.ruleId, 'report-§3.5:thin-native+web-assets');
  assert.equal(v.tiebreak?.applied, true);
  assert.equal(v.tiebreak?.chosen, 'source-translate', '自有 kt/java<30 但无 web 资产 ⇒ 选 source-translate');

  // tiebreak 只登记决胜，不豁免规则 C：2 分 ⇒ low ⇒ route=null，候选必须保留
  assert.equal(v.projectRoute.route, null);
  assert.equal(v.projectRoute.confidence, 'low');
  assert.equal(v.projectRoute.requiresHuman, true);
  assert.deepEqual(v.projectRoute.ambiguous.candidates.map((c) => c.route).sort(), ['arkweb-host', 'source-translate']);
  for (const m of v.moduleRoutes) assert.equal(m.route, null);
  assert.deepEqual(v.residual.modules, []);
  assert.equal(v.handoffPack, null);
});

// ---------------------------------------------------------------------------
// i) 判定器与注册表同源（D1）：limits 来自注册表、selectable 改动行为随之变化、缺文件明确报错
// ---------------------------------------------------------------------------
test('detect-stack i: 判定器与注册表同源（limits 同源 / --routes 改 selectable / 缺文件 exit 1）', (t) => {
  const cwd = makeTmp(t);
  const registryPath = join(repoRoot, 'rules', 'migration-routes.json');
  const regText = readFileSync(registryPath, 'utf8');
  interface RegRoute { id: string; selectable: boolean; limits: Array<{ id: string; text: string }> }
  interface Reg { routes: RegRoute[] }
  const reg = JSON.parse(regText) as Reg;
  const arkweb = reg.routes.find((r) => r.id === 'arkweb-host');
  assert.ok(arkweb !== undefined);

  // 默认注册表：纯 web 工程的 limits 逐条来自注册表（不再手写镜像）
  const def = runCli(['--root', join(FIX, 'pure-web'), '--json'], cwd);
  assert.equal(def.code, 5, def.stderr);
  const v = JSON.parse(def.stdout) as Verdict;
  assert.deepEqual(v.handoffPack?.limits, arkweb.limits.map((l) => l.text), 'handoffPack.limits 必须来自注册表');

  // 改注册表 selectable=false：同一输入 5 → 2（判定器行为随注册表变化）
  const flipped = JSON.parse(regText) as Reg;
  const target = flipped.routes.find((r) => r.id === 'arkweb-host');
  assert.ok(target !== undefined);
  target.selectable = false;
  const tempReg = join(cwd, 'registry-nonselectable.json');
  writeFileSync(tempReg, JSON.stringify(flipped, null, 2), 'utf8');
  const changed = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', tempReg], cwd);
  assert.equal(changed.code, 2, changed.stderr);
  const v2 = JSON.parse(changed.stdout) as Verdict;
  assert.equal(v2.projectRoute.route, null, 'selectable=false 不得自动选中');
  assert.equal(v2.projectRoute.requiresHuman, true);
  assert.deepEqual(v2.projectRoute.ambiguous.candidates.map((c) => c.route), ['arkweb-host']);
  assert.equal(v2.handoffPack, null);

  // 注册表缺失：明确错误 + exit 1，不静默回退到内置常量
  const missing = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', join(cwd, 'nope-registry.json')], cwd);
  assert.equal(missing.code, 1, missing.stderr);
  const payload = JSON.parse(missing.stdout) as { error: string; message: string };
  assert.equal(payload.error, 'E_ROUTES_REGISTRY');
  assert.ok(payload.message.includes('nope-registry.json'), '错误信息必须写明缺失路径');
});

// ---------------------------------------------------------------------------
// j) contentHash 对零描述符输入唯一且稳定（D4.2）
// ---------------------------------------------------------------------------
test('detect-stack j: 零描述符输入的 contentHash 唯一且稳定（root/stacks 参与哈希）', (t) => {
  const cwd = makeTmp(t);
  const dirA = makeTmp(t, 'arkts-detect-hash-a-');
  const dirB = makeTmp(t, 'arkts-detect-hash-b-');
  const runHash = (dir: string): Verdict => {
    const res = runCli(['--root', dir, '--json'], cwd);
    assert.equal(res.code, 2, res.stderr);
    return JSON.parse(res.stdout) as Verdict;
  };
  const a = runHash(dirA);
  const b = runHash(dirB);
  const a2 = runHash(dirA);
  assert.equal(a.kind, 'unknown');
  assert.equal(a.input.sources.length, 0, '真空目录没有 sources');
  assert.notEqual(a.input.contentHash, b.input.contentHash, '不同输入不得同 hash');
  assert.equal(a.input.contentHash, a2.input.contentHash, '同一输入 hash 必须稳定');
  assert.equal(a.inputRef.contentHash, a.input.contentHash);
});

// ---------------------------------------------------------------------------
// k) 注册表 migration-route/3：版本门、passCriteria 校验、handoff 直用
// ---------------------------------------------------------------------------
test('detect-stack k: 注册表 /3 版本门 + /2 弃用提示 + passCriteria 校验 + handoff 直用', (t) => {
  const cwd = makeTmp(t);
  interface RegPre { id: string; check: string; passCriteria?: string; blocking?: boolean }
  interface RegRoute2 { id: string; preconditions: RegPre[] }
  interface Reg2 { schemaVersion?: string; routes: RegRoute2[] }

  const baseText = readFileSync(join(repoRoot, 'rules', 'migration-routes.json'), 'utf8');
  const upgraded = JSON.parse(baseText) as Reg2;
  upgraded.schemaVersion = 'migration-route/3';
  for (const route of upgraded.routes) for (const p of route.preconditions) p.passCriteria = '通过条件：' + p.check;
  const reg2Path = join(cwd, 'registry-v3.json');
  writeFileSync(reg2Path, JSON.stringify(upgraded, null, 2), 'utf8');

  // ① /3 正式版本正常加载；③ handoff.preconditions 直用注册表 passCriteria（不得与 check 相同）
  const ok = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', reg2Path], cwd);
  assert.equal(ok.code, 5, ok.stderr);
  const verdict = JSON.parse(ok.stdout) as Verdict;
  assert.equal(verdict.projectRoute.route, 'arkweb-host');
  const pack = JSON.parse(readFileSync(join(cwd, 'out/stack/handoff.json'), 'utf8')) as {
    schemaVersion: string;
    preconditions: Array<{ id: string; check: string; passCriteria: string; blocking?: boolean }>;
  };
  const arkweb = upgraded.routes.find((r) => r.id === 'arkweb-host');
  assert.ok(arkweb !== undefined);
  const expected = arkweb.preconditions[0];
  assert.deepEqual(
    pack.preconditions[0],
    { id: expected.id, check: expected.check, passCriteria: expected.passCriteria, blocking: expected.blocking },
    'handoff.preconditions 必须直用注册表 passCriteria（保留 id/check/blocking）',
  );
  assert.ok(pack.preconditions.length > 0);
  for (const p of pack.preconditions) {
    assert.ok(p.passCriteria.length > 0, 'passCriteria 不得为空');
    assert.notEqual(p.passCriteria, p.check, 'passCriteria 不得等于 check');
  }
  // verdict 侧只带 path/schemaVersion/limits，不重复 pack 的 preconditions
  assert.equal(verdict.handoffPack?.schemaVersion, 'handoff-pack/2');

  // ① /2 兼容加载，但 stderr 必须提示升级到 /3
  const deprecated2 = JSON.parse(JSON.stringify(upgraded)) as Reg2;
  deprecated2.schemaVersion = 'migration-route/2';
  const reg2DeprecatedPath = join(cwd, 'registry-v2-deprecated.json');
  writeFileSync(reg2DeprecatedPath, JSON.stringify(deprecated2, null, 2), 'utf8');
  const v2Run = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', reg2DeprecatedPath], cwd);
  assert.equal(v2Run.code, 5, v2Run.stderr);
  assert.ok(v2Run.stderr.includes('migration-route/2'), '/2 必须给弃用提示');
  assert.ok(v2Run.stderr.includes('migration-route/3'), '弃用提示必须指向 /3');
  assert.ok(v2Run.stderr.includes('已弃用'));

  // ① 更老的 /1：兼容加载（历史 schema 允许缺 passCriteria），stderr 同样提示升级到 /3
  const legacy = JSON.parse(baseText) as Reg2;
  legacy.schemaVersion = 'migration-route/1';
  for (const route of legacy.routes) for (const p of route.preconditions) delete p.passCriteria;
  const legacyPath = join(cwd, 'registry-v1.json');
  writeFileSync(legacyPath, JSON.stringify(legacy, null, 2), 'utf8');
  const legacyRun = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', legacyPath], cwd);
  assert.equal(legacyRun.code, 5, legacyRun.stderr);
  assert.ok(legacyRun.stderr.includes('migration-route/1'), '/1 必须给弃用提示');
  assert.ok(legacyRun.stderr.includes('migration-route/3'), '/1 弃用提示必须指向 /3');
  assert.ok(legacyRun.stderr.includes('已弃用'));

  // ① 未支持版本 → E_ROUTES_REGISTRY + exit 1
  const badVersionPath = join(cwd, 'registry-v9.json');
  writeFileSync(badVersionPath, JSON.stringify({ ...upgraded, schemaVersion: 'migration-route/9' }, null, 2), 'utf8');
  const v9 = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', badVersionPath], cwd);
  assert.equal(v9.code, 1, v9.stderr);
  const v9Payload = JSON.parse(v9.stdout) as { error: string; message: string };
  assert.equal(v9Payload.error, 'E_ROUTES_REGISTRY');
  assert.ok(v9Payload.message.includes('migration-route/9'));

  // ② /2 缺 passCriteria → exit 1
  const missing = JSON.parse(JSON.stringify(upgraded)) as Reg2;
  const missingArk = missing.routes.find((r) => r.id === 'arkweb-host');
  assert.ok(missingArk !== undefined);
  delete missingArk.preconditions[0].passCriteria;
  const missingPath = join(cwd, 'registry-missing-pass.json');
  writeFileSync(missingPath, JSON.stringify(missing, null, 2), 'utf8');
  const missRun = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', missingPath], cwd);
  assert.equal(missRun.code, 1, missRun.stderr);
  const missPayload = JSON.parse(missRun.stdout) as { error: string; message: string };
  assert.equal(missPayload.error, 'E_ROUTES_REGISTRY');
  assert.ok(missPayload.message.includes('passCriteria'));

  // ② /2 passCriteria 与 check 全文相同 → exit 1
  const same = JSON.parse(JSON.stringify(upgraded)) as Reg2;
  const sameArk = same.routes.find((r) => r.id === 'arkweb-host');
  assert.ok(sameArk !== undefined);
  sameArk.preconditions[0].passCriteria = sameArk.preconditions[0].check;
  const samePath = join(cwd, 'registry-same-pass.json');
  writeFileSync(samePath, JSON.stringify(same, null, 2), 'utf8');
  const sameRun = runCli(['--root', join(FIX, 'pure-web'), '--json', '--routes', samePath], cwd);
  assert.equal(sameRun.code, 1, sameRun.stderr);
  const samePayload = JSON.parse(sameRun.stdout) as { error: string; message: string };
  assert.equal(samePayload.error, 'E_ROUTES_REGISTRY');
  assert.ok(samePayload.message.includes('不得与 check 全文相同'));
});

// ---------------------------------------------------------------------------
// l) Cordova 工程（config.xml + www/index.html + www/cordova.js）⇒ recompile-cordova / exit 5
// ---------------------------------------------------------------------------
/**
 * 注册表辅助：真实注册表补齐 recompile-cordova / recompile-ionic 时直接用它；
 * 尚未补齐时（本卡落地时注册表还是 8 条）在临时副本里补两条最小条目，
 * 用 --routes 注入——判定器本身的"读注册表"路径不变，缺路线时仍然 exit 1。
 */
function registryWithCordovaIonic(cwd: string): string | null {
  const realPath = join(repoRoot, 'rules', 'migration-routes.json');
  const reg = JSON.parse(readFileSync(realPath, 'utf8')) as { schemaVersion: string; routes: Array<{ id: string }> };
  const stubs: Record<string, Record<string, unknown>> = {
    'recompile-cordova': {
      id: 'recompile-cordova',
      title: 'Cordova 工程重编译（CPF-Cordova）',
      selectable: true,
      evidenceLevel: 'ecosystem',
      lastVerified: '2026-11-21',
      detect: {
        source: [{ id: 'cordova-project', check: 'config.xml 含 <widget> 或 cordova 依赖或 www/index.html', evidenceRefs: ['out/research/cordova-ionic-ohos.md'] }],
        apk: [],
        apkUnavailableReason: 'APK 侧只看 assets/www/config.xml 指纹',
      },
      preconditions: [
        { id: 'sdk-api12', check: 'SDK API12+ / DevEco 5.0+', passCriteria: 'DevEco 工程能导入并同步通过', blocking: true },
        { id: 'openssl-vendor', check: '编译前手工集成 openssl', passCriteria: '链接阶段无 openssl 符号缺失', blocking: true },
      ],
      handoff: {
        kind: 'external',
        exitCode: 5,
        packSchema: 'handoff-pack/2',
        steps: [
          { order: 1, title: 'hcordova create / platform add ohos / plugin add --platform ohos', successCriteria: 'DevEco 工程生成且插件就位' },
          { order: 2, title: 'DevEco 编译签名出 HAP', successCriteria: 'HAP 可安装启动、cordova.js 注入生效' },
        ],
      },
      limits: [
        { id: 'plugins-ohos-only', text: '原生能力只认已鸿蒙化的 @cordova-ohos/* 插件（77 个），未鸿蒙化插件不能直接用，需自写 ArkTS/C++ 插件。' },
        { id: 'rawfile-www', text: 'h5 资源必须落到 entry/src/main/resources/rawfile/www，index.html + cordova.js + cordova_plugins.js 齐备。' },
        { id: 'no-cli-build', text: '组织 https://gitcode.com/CPF-Cordova；CLI hcordova（无 OHOS build/run）；框架 @cordova-ohos/ohos 14.0.2，必须 DevEco 编译。' },
      ],
      evidence: ['https://gitcode.com/CPF-Cordova'],
      unverified: ['真实 Cordova 工程未在本机实测（合成夹具）'],
    },
    'recompile-ionic': {
      id: 'recompile-ionic',
      title: 'Ionic / Capacitor 工程重编译（CPF-Ionic）',
      selectable: true,
      evidenceLevel: 'ecosystem',
      lastVerified: '2026-11-21',
      detect: {
        source: [{ id: 'ionic-project', check: 'capacitor.config.* 或 @capacitor/* / @ionic/* 依赖', evidenceRefs: ['out/research/cordova-ionic-ohos.md'] }],
        apk: [],
        apkUnavailableReason: 'APK 侧只看 assets/www/capacitor.config.* 指纹',
      },
      preconditions: [
        { id: 'ohos-5', check: 'OpenHarmony 5.0+ / SDK 5.0.5(17) / DevEco 6.0.0', passCriteria: 'hionic platform add openharmony 成功', blocking: true },
        { id: 'capacitor-vendor', check: '框架无 npm 发行，必须 vendor 源码 file:./capacitor', passCriteria: 'openHarmony-capacitor 8.0.0-ohos-8.0.2 可解析', blocking: true },
        { id: 'openssl-35', check: '集成 openssl 3.5', passCriteria: '编译链接无缺失符号', blocking: true },
      ],
      handoff: {
        kind: 'external',
        exitCode: 5,
        packSchema: 'handoff-pack/2',
        steps: [
          { order: 1, title: 'hionic start/init → platform add openharmony → plugin add', successCriteria: 'Capacitor 鸿蒙平台与插件就位' },
          { order: 2, title: 'hionic buildui → buildapp openharmony（限 Windows）→ run openharmony', successCriteria: 'HAP 安装启动、插件桥接通' },
        ],
      },
      limits: [
        { id: 'plugins-44', text: '原生能力只认 44 个已鸿蒙化插件（@capacitor-ohos/* 等），未覆盖需自写 ArkTS/C++ 插件。' },
        { id: 'framework-vendor', text: '组织 https://gitcode.com/CPF-Ionic；框架 openHarmony-capacitor 8.0.0-ohos-8.0.2 无 npm 发行，必须 vendor 源码；CLI hionic 2.1.16。' },
        { id: 'windows-build', text: 'hionic buildapp openharmony 限 Windows，构建机不能是 Linux/CI 默认镜像。' },
      ],
      evidence: ['https://gitcode.com/CPF-Ionic'],
      unverified: ['真实 Ionic 工程未在本机实测（合成夹具）'],
    },
  };
  const missing = ['recompile-cordova', 'recompile-ionic'].filter((id) => !reg.routes.some((r) => r.id === id));
  if (missing.length === 0) return null; // 真实注册表已补齐，走默认
  reg.routes.push(...missing.map((id) => stubs[id]));
  const out = join(cwd, 'registry-cordova-ionic.json');
  writeFileSync(out, JSON.stringify(reg, null, 2), 'utf8');
  return out;
}

function runWithCordovaIonicRegistry(cwd: string, fixture: string) {
  const reg = registryWithCordovaIonic(cwd);
  const args = ['--root', join(FIX, fixture), '--json'];
  if (reg !== null) args.push('--routes', reg);
  return runCli(args, cwd);
}

test('detect-stack l: Cordova 最小夹具 → recompile-cordova / exit 5 / handoff 组织与命令', (t) => {
  const cwd = makeTmp(t);
  const res = runWithCordovaIonicRegistry(cwd, 'cordova-app');
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'source-tree');
  assert.deepEqual(v.stacks, ['cordova']);
  assert.equal(v.scope.resolvedBy, 'cordova');
  // config.xml(<widget>) + www/cordova.js 双证据 ⇒ 2+1 = 3 分 ⇒ medium
  assert.equal((v.scores ?? {})['recompile-cordova'], 3);
  assert.equal(v.projectRoute.route, 'recompile-cordova');
  assert.equal(v.projectRoute.confidence, 'medium');
  assert.equal(v.projectRoute.requiresHuman, false);
  assert.deepEqual(v.projectRoute.ambiguous.candidates, []);
  assert.deepEqual(v.moduleRoutes.map((m) => [m.module, m.route]), [['.', 'recompile-cordova']]);
  assert.deepEqual(v.blockers, []);

  // external ⇒ 5 必须给交接包；handoff 里要有对应组织与命令（来自注册表条目）
  assert.notEqual(v.handoffPack, null);
  const pack = JSON.parse(readFileSync(join(cwd, 'out/stack/handoff.json'), 'utf8')) as {
    schemaVersion: string;
    route: { id: string };
    limits: Array<{ text: string }>;
    steps: Array<{ title: string }>;
  };
  assert.equal(pack.schemaVersion, 'handoff-pack/2');
  assert.equal(pack.route.id, 'recompile-cordova');
  const packText = JSON.stringify(pack);
  assert.ok(packText.includes('CPF-Cordova'), 'handoff 必须带 CPF-Cordova 组织');
  assert.ok(packText.includes('hcordova'), 'handoff 必须带 hcordova 命令');
  assert.ok(packText.includes('@cordova-ohos'), 'handoff 必须带框架包名');
  const human = runCli(['--root', join(FIX, 'cordova-app'), ...(registryWithCordovaIonic(cwd) !== null ? ['--routes', registryWithCordovaIonic(cwd) as string] : [])], cwd);
  assert.equal(human.code, 5);
  assert.ok(human.stdout.includes('route: recompile-cordova'));
});

// ---------------------------------------------------------------------------
// m) Ionic / Capacitor 工程（capacitor.config.json + @capacitor/core + dist/index.html）⇒ recompile-ionic / exit 5
// ---------------------------------------------------------------------------
test('detect-stack m: Ionic/Capacitor 最小夹具 → recompile-ionic / exit 5', (t) => {
  const cwd = makeTmp(t);
  const res = runWithCordovaIonicRegistry(cwd, 'ionic-app');
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.equal(v.kind, 'source-tree');
  assert.deepEqual(v.stacks, ['ionic']);
  assert.equal(v.scope.resolvedBy, 'ionic');
  // capacitor.config.json + @capacitor/core 依赖双证据 ⇒ 2+1 = 3 分 ⇒ medium
  assert.equal((v.scores ?? {})['recompile-ionic'], 3);
  assert.equal(v.projectRoute.route, 'recompile-ionic');
  assert.equal(v.projectRoute.confidence, 'medium');
  assert.deepEqual(v.moduleRoutes.map((m) => [m.module, m.route]), [['.', 'recompile-ionic']]);

  assert.notEqual(v.handoffPack, null);
  const packText = readFileSync(join(cwd, 'out/stack/handoff.json'), 'utf8');
  assert.ok(packText.includes('CPF-Ionic'), 'handoff 必须带 CPF-Ionic 组织');
  assert.ok(packText.includes('hionic'), 'handoff 必须带 hionic 命令');
  assert.ok(packText.includes('openharmony'), 'handoff 必须带 openharmony 平台命令');
});

// ---------------------------------------------------------------------------
// n) 只有 www/index.html 的弱信号 ⇒ 2 分 low ⇒ route=null + exit 2（防放宽规则）
// ---------------------------------------------------------------------------
test('detect-stack n: 只有 www/index.html 的弱信号 → 2 分 low → route=null + exit 2', (t) => {
  const cwd = makeTmp(t);
  const res = runWithCordovaIonicRegistry(cwd, 'www-weak');
  assert.equal(res.code, 2, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);

  assert.deepEqual(v.stacks, ['cordova']);
  assert.deepEqual(v.scores, { 'recompile-cordova': 2 }, '单弱信号只有 2 分');
  assert.equal(v.projectRoute.confidence, 'low');
  assert.equal(v.projectRoute.route, null, 'low ⇒ route=null（不得为可达性放宽）');
  assert.equal(v.projectRoute.requiresHuman, true);
  for (const m of v.moduleRoutes) assert.equal(m.route, null);
  assert.deepEqual(v.residual.modules, []);
  assert.equal(v.handoffPack, null, 'exit 2 不产交接包');
});

// ---------------------------------------------------------------------------
// o) 栈命中但注册表缺路线 ⇒ E_ROUTES_REGISTRY + exit 1（不静默降级）
// ---------------------------------------------------------------------------
test('detect-stack o: cordova 栈命中但注册表缺 recompile-cordova → exit 1', (t) => {
  const cwd = makeTmp(t);
  const realPath = join(repoRoot, 'rules', 'migration-routes.json');
  const reg = JSON.parse(readFileSync(realPath, 'utf8')) as { routes: Array<{ id: string }> };
  reg.routes = reg.routes.filter((r) => r.id !== 'recompile-cordova' && r.id !== 'recompile-ionic');
  const strippedPath = join(cwd, 'registry-without-new-routes.json');
  writeFileSync(strippedPath, JSON.stringify(reg, null, 2), 'utf8');
  const res = runCli(['--root', join(FIX, 'cordova-app'), '--json', '--routes', strippedPath], cwd);
  assert.equal(res.code, 1, res.stderr);
  const payload = JSON.parse(res.stdout) as { error: string; message: string };
  assert.equal(payload.error, 'E_ROUTES_REGISTRY');
  assert.ok(payload.message.includes('recompile-cordova'), '错误信息必须点名缺失的路线 id');
  assert.ok(payload.message.includes('cordova'), '错误信息必须点名命中的栈');
  assert.equal(existsSync(join(cwd, 'out/stack/verdict.json')), false, 'exit 1 不产 verdict');
});

// ---------------------------------------------------------------------------
// p) stack-input/5 互斥自查（§3.11）：electron/tauri 不计 cordova/ionic；cordova+ionic 判 ionic；
//    web 与 cordova/ionic 互斥；另按 §5.11 确认 platforms/ohos 内 config.xml 不识别
// ---------------------------------------------------------------------------
test('detect-stack p: 互斥规则（ionic 优先 / electron 排除 / web 排除）+ 嵌套 config.xml 不识别', (t) => {
  const cwd = makeTmp(t);

  // ① cordova + ionic 同时命中 ⇒ 只保留 ionic（Capacitor 是运行时）
  const dual = runCli(['--root', join(FIX, 'dual-cordova-ionic'), '--json'], cwd);
  assert.equal(dual.code, 5, dual.stderr);
  const dv = JSON.parse(dual.stdout) as Verdict;
  assertVerdictContract(dv);
  assert.deepEqual(dv.stacks, ['ionic'], 'cordova+ionic 同时命中只保留 ionic');
  assert.ok(!dv.stacks.includes('cordova'));
  assert.equal(dv.projectRoute.route, 'recompile-ionic');
  assert.equal(dv.input.schemaVersion, 'stack-input/5');

  // ② electron 命中 ⇒ 不计 cordova/ionic（即使有 config.xml 与 cordova 依赖）
  const ec = runCli(['--root', join(FIX, 'electron-cordova'), '--json'], cwd);
  assert.equal(ec.code, 5, ec.stderr);
  const ev = JSON.parse(ec.stdout) as Verdict;
  assertVerdictContract(ev);
  assert.deepEqual(ev.stacks, ['electron'], 'electron 存在时不判 cordova/ionic，也不判 web');
  assert.equal(ev.projectRoute.route, 'electron-desktop');

  // ③ web 与 cordova 互斥：根 index.html + vite 配置也命中，但 cordova 优先
  const wc = runCli(['--root', join(FIX, 'web-cordova'), '--json'], cwd);
  assert.equal(wc.code, 5, wc.stderr);
  const wv = JSON.parse(wc.stdout) as Verdict;
  assertVerdictContract(wv);
  assert.deepEqual(wv.stacks, ['cordova'], 'web 与 cordova 互斥，WebView 宿主壳优先');
  assert.ok(!wv.stacks.includes('web'));
  assert.equal(wv.projectRoute.route, 'recompile-cordova');

  // ④ 契约 §5.11：platforms/ohos/config.xml（深层）不识别 ⇒ 无栈证据 → unknown/exit 2
  const deep = runCli(['--root', join(FIX, 'deep-config'), '--json'], cwd);
  assert.equal(deep.code, 2, deep.stderr);
  const deepV = JSON.parse(deep.stdout) as Verdict;
  assertVerdictContract(deepV);
  assert.equal(deepV.kind, 'unknown');
  assert.deepEqual(deepV.stacks, [], 'platforms/ohos 内 config.xml 不识别（§5.11）');

  // 产物落盘的 input.json 也必须是 stack-input/5（描述符扫描过的输入）
  const written = JSON.parse(readFileSync(join(cwd, 'out/stack/input.json'), 'utf8')) as { schemaVersion: string };
  assert.equal(written.schemaVersion, 'stack-input/5');
});

// ---------------------------------------------------------------------------
// q) config.xml root-only（Lead 裁决 2026-11-21）：一级子目录里的 config.xml 不识别
// ---------------------------------------------------------------------------
test('detect-stack q: config.xml 只认工程根，子目录 config.xml 不识别 → unknown/exit 2', (t) => {
  const cwd = makeTmp(t);
  // 一级子目录（app/config.xml）+ 根 package.json（无 cordova 依赖）⇒ 无栈证据
  const res = runCli(['--root', join(FIX, 'subdir-config'), '--json'], cwd);
  assert.equal(res.code, 2, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  assert.equal(v.kind, 'unknown', 'root-only：子目录 config.xml 不得判 cordova');
  assert.deepEqual(v.stacks, []);
  assert.equal(v.input.scope.resolvedBy, 'unknown');
  // 对照：工程根 config.xml 仍识别（cordova-app 用例 l 已断言），这里只锁 root-only 的收窄
  const rootConfig = join(FIX, 'cordova-app', 'config.xml');
  const nestedConfig = join(FIX, 'subdir-config', 'app', 'config.xml');
  assert.equal(existsSync(rootConfig), true);
  assert.equal(existsSync(nestedConfig), true);
});

// ---------------------------------------------------------------------------
// r) APK 侧 cordova 指纹：assets/www/config.xml + assets/www/index.html ⇒ recompile-cordova / exit 5
// ---------------------------------------------------------------------------
test('detect-stack r: Cordova APK 指纹 → cordova 栈 + recompile-cordova + exit 5', (t) => {
  const cwd = makeTmp(t);
  const res = runCli(['--apk', join(FIX, 'apk', 'cordova.apk'), '--json'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  assert.equal(v.kind, 'apk');
  assert.deepEqual(v.stacks, ['cordova'], 'assets/www/config.xml 指纹定 cordova 栈');
  assert.equal(v.input.scope.resolvedBy, 'cordova');
  assert.equal((v.scores ?? {})['recompile-cordova'], 3, 'config.xml + assets/www 双指纹 ⇒ 3 分');
  assert.equal(v.projectRoute.route, 'recompile-cordova');
  assert.deepEqual(v.moduleRoutes.map((m) => [m.module, m.route]), [['apk', 'recompile-cordova']]);
  assert.ok((v.input.apk?.fingerprints ?? []).includes('assets/www/config.xml'), 'APK 指纹要落盘');
  assert.notEqual(v.handoffPack, null);
  const packText = readFileSync(join(cwd, 'out/stack/handoff.json'), 'utf8');
  assert.ok(packText.includes('CPF-Cordova'), 'handoff 必须带 CPF-Cordova 组织');
  assert.ok(packText.includes('hcordova'), 'handoff 必须带 hcordova 命令');
});

// ---------------------------------------------------------------------------
// s) APK 侧 ionic 指纹与优先级：assets/www/capacitor.config.json ⇒ recompile-ionic；
//    同时含 config.xml + capacitor.config.json ⇒ 判 ionic（§3.11 在 APK 侧同样生效）
// ---------------------------------------------------------------------------
test('detect-stack s: Ionic APK 指纹 → recompile-ionic；cordova+ionic 同包判 ionic', (t) => {
  const cwd = makeTmp(t);
  const ionic = runCli(['--apk', join(FIX, 'apk', 'ionic.apk'), '--json'], cwd);
  assert.equal(ionic.code, 5, ionic.stderr);
  const iv = JSON.parse(ionic.stdout) as Verdict;
  assertVerdictContract(iv);
  assert.equal(iv.kind, 'apk');
  assert.deepEqual(iv.stacks, ['ionic'], 'assets/www/capacitor.config.json 指纹定 ionic 栈');
  assert.equal(iv.input.scope.resolvedBy, 'ionic');
  assert.equal((iv.scores ?? {})['recompile-ionic'], 3);
  assert.equal(iv.projectRoute.route, 'recompile-ionic');
  assert.ok((iv.input.apk?.fingerprints ?? []).includes('assets/www/capacitor.config.json'));
  assert.notEqual(iv.handoffPack, null);
  const packText = readFileSync(join(cwd, 'out/stack/handoff.json'), 'utf8');
  assert.ok(packText.includes('CPF-Ionic'), 'handoff 必须带 CPF-Ionic 组织');

  const dual = runCli(['--apk', join(FIX, 'apk', 'dual.apk'), '--json'], cwd);
  assert.equal(dual.code, 5, dual.stderr);
  const dv = JSON.parse(dual.stdout) as Verdict;
  assertVerdictContract(dv);
  assert.deepEqual(dv.stacks, ['ionic'], 'APK 内 cordova+ionic 同时命中仍判 ionic（只保留 ionic）');
  assert.ok(!dv.stacks.includes('cordova'));
  assert.equal(dv.projectRoute.route, 'recompile-ionic');
});

// ---------------------------------------------------------------------------
// t) .gitignore 排除（默认开启）：generated/ 记 gitignore:<pattern>，且不计入统计
// ---------------------------------------------------------------------------
test('detect-stack t: .gitignore generated/ 排除并记 reason，不计统计', (t) => {
  const cwd = makeTmp(t);
  const res = runCli(['--root', join(FIX, 'gitignore-detect'), '--json'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  const gen = v.scope.excluded.find((e) => e.path === 'generated');
  assert.ok(gen !== undefined, 'excluded 必须含 generated');
  assert.equal(gen.reason, 'gitignore:generated/', 'reason 保留原始模式串');
  const evidence = new Map(v.evidence.map((e) => [e.type, e.value]));
  assert.equal(evidence.get('kotlinFilesInScope'), 1, 'generated/Gen.kt 不计入统计');
  assert.equal(evidence.get('platformImportCount'), 0, '被忽略文件的平台 import 不得计入');
  for (const e of v.scope.excluded) assert.match(e.reason, /^(deny-segment:|gitignore:)/, 'reason 只允许契约两种取值');
  assert.equal(JSON.parse(res.stdout).input.schemaVersion, 'stack-input/5');
});

// ---------------------------------------------------------------------------
// u) 取反：outputs/ + !outputs/keep.kt ⇒ keep.kt 被扫到，其它被排除
// ---------------------------------------------------------------------------
test('detect-stack u: .gitignore 取反重新包含 keep.kt', (t) => {
  const cwd = makeTmp(t);
  const res = runCli(['--root', join(FIX, 'gitignore-negate'), '--json'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  const evidence = new Map(v.evidence.map((e) => [e.type, e.value]));
  assert.equal(evidence.get('kotlinFilesInScope'), 1, '只有 keep.kt 被计入');
  assert.ok(v.scope.excluded.some((e) => e.path === 'outputs/drop.kt' && e.reason === 'gitignore:outputs/'), 'drop.kt 被排除且带原始模式串');
  assert.ok(!v.scope.excluded.some((e) => e.path === 'outputs'), '目录因取反而未整体剪枝，不得记 outputs 本身');
});

// ---------------------------------------------------------------------------
// v) --ignore-gitignore：关闭后上述文件被扫到，excluded 不含 gitignore:*
// ---------------------------------------------------------------------------
test('detect-stack v: --ignore-gitignore 关闭 gitignore 排除', (t) => {
  const cwd = makeTmp(t);
  const res = runCli(['--root', join(FIX, 'gitignore-detect'), '--json', '--ignore-gitignore'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  assert.equal(v.input.options.ignoreGitignore, true);
  assert.ok(!v.scope.excluded.some((e) => e.reason.startsWith('gitignore:')), '关闭后不得出现 gitignore:*');
  const evidence = new Map(v.evidence.map((e) => [e.type, e.value]));
  assert.equal(evidence.get('kotlinFilesInScope'), 2, 'generated/Gen.kt 被扫到');
});

// ---------------------------------------------------------------------------
// w) 共享扫描策略：.worktrees/out/.hidden/generated 四类跳过（含隐藏目录非 .refs）
// ---------------------------------------------------------------------------
test('detect-stack w: 共享策略（hidden/deny/gitignore）四类跳过', (t) => {
  const cwd = makeTmp(t);
  const res = runCli(['--root', join(FIX, 'policy-skip'), '--json'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  const reasons = new Map(v.scope.excluded.map((e) => [e.path, e.reason]));
  assert.equal(reasons.get('.worktrees'), 'deny-segment:.worktrees');
  assert.equal(reasons.get('.hidden'), 'deny-segment:hidden');
  assert.equal(reasons.get('out'), 'deny-segment:out');
  assert.equal(reasons.get('generated'), 'gitignore:generated/');
  const evidence = new Map(v.evidence.map((e) => [e.type, e.value]));
  assert.equal(evidence.get('kotlinFilesInScope'), 1, '只有 app/Foo.kt 计入');

  // 对照：普通目录 app/Foo.kt 必须计入；关闭 gitignore 后 generated/w.kt 计入，但 hidden/deny 不变
  const off = runCli(['--root', join(FIX, 'policy-skip'), '--json', '--ignore-gitignore'], cwd);
  const ov = JSON.parse(off.stdout) as Verdict;
  const offEvidence = new Map(ov.evidence.map((e) => [e.type, e.value]));
  assert.equal(offEvidence.get('kotlinFilesInScope'), 2, '关闭 gitignore 后 generated/w.kt 计入');
  for (const p of ['.worktrees', '.hidden', 'out']) {
    assert.ok(ov.scope.excluded.some((e) => e.path === p), '关闭 gitignore 不影响 hidden/deny：' + p);
  }
});

// ---------------------------------------------------------------------------
// x) 回归：无 .gitignore 时 excluded 逐项与 --ignore-gitignore 一致
// ---------------------------------------------------------------------------
test('detect-stack x: 无 .gitignore 的夹具 excluded 逐项不变', (t) => {
  const cwd = makeTmp(t);
  const base = runCli(['--root', join(FIX, 'android-multi'), '--json'], cwd);
  const off = runCli(['--root', join(FIX, 'android-multi'), '--json', '--ignore-gitignore'], cwd);
  const bv = JSON.parse(base.stdout) as Verdict;
  const ov = JSON.parse(off.stdout) as Verdict;
  assert.deepEqual(bv.scope.excluded, [{ path: '.refs', reason: 'deny-segment:.refs' }]);
  assert.deepEqual(bv.scope.excluded, ov.scope.excluded, '无 .gitignore ⇒ 开关不改变 excluded');
});
// ---------------------------------------------------------------------------
// y) 祖先 .gitignore：子目录起扫仍生效（向上找 .git 仓库根）
// ---------------------------------------------------------------------------
const ANCESTOR = join(repoRoot, 'tests', 'fixtures', 'gitignore-ancestor', 'repo');

test('detect-stack y: 子目录起扫继承祖先 .gitignore（generated/）', (t) => {
  const cwd = makeTmp(t);
  const res = runCli(['--root', join(ANCESTOR, 'app'), '--json'], cwd);
  assert.equal(res.code, 5, res.stderr);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  const gen = v.scope.excluded.find((e) => e.path === 'src/generated');
  assert.ok(gen !== undefined, '祖先 .gitignore 的 generated/ 必须生效');
  assert.equal(gen.reason, 'gitignore:generated/');
  const ev = new Map(v.evidence.map((e) => [e.type, e.value]));
  assert.equal(ev.get('kotlinFilesInScope'), 1, 'src/generated/Foo.kt 不得计入');
  const roots = ev.get('gitignoreRoots') as string[];
  assert.ok(roots.some((r) => r.endsWith('/gitignore-ancestor/repo')), 'gitignoreRoots 必须记录仓库根');

  // 对照：从仓库根起扫，同一文件也被排除
  const rootRun = runCli(['--root', ANCESTOR, '--json'], cwd);
  const rv = JSON.parse(rootRun.stdout) as Verdict;
  assert.ok(rv.scope.excluded.some((e) => e.path === 'app/src/generated' && e.reason === 'gitignore:generated/'));
});

test('detect-stack z: 祖先规则在 --ignore-gitignore 下失效', (t) => {
  const cwd = makeTmp(t);
  const res = runCli(['--root', join(ANCESTOR, 'app'), '--json', '--ignore-gitignore'], cwd);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  const ev = new Map(v.evidence.map((e) => [e.type, e.value]));
  assert.equal(ev.get('kotlinFilesInScope'), 2, '关闭后 generated/Foo.kt 计入');
  assert.ok(!v.scope.excluded.some((e) => e.reason.startsWith('gitignore:')));
});

/** 在临时目录写一棵树（相对路径 → 内容），用于“不位于任何 git 仓库内”的夹具。 */
function writeTree(base: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const parts = rel.split('/');
    const name = parts.pop() as string;
    const dir = join(base, ...parts);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), content, 'utf8');
  }
}

test('detect-stack aa: 无 .git 时只加载扫描根规则 + warning', (t) => {
  const cwd = makeTmp(t);
  // 必须放在 tmp（不在任何 git 仓库内）才能触发“向上无 .git”分支；仓库内夹具会先找到本仓库 .git
  const nogit = makeTmp(t);
  writeTree(nogit, {
    '.gitignore': 'generated/\n',
    'index.html': '<!doctype html><html><body></body></html>\n',
    'vite.config.ts': 'export default {};\n',
    'generated/Foo.kt': 'package gen\nclass Foo\n',
    'Keep.kt': 'package main\nobject Keep\n',
  });
  const res = runCli(['--root', nogit, '--json'], cwd);
  const v = JSON.parse(res.stdout) as Verdict;
  assertVerdictContract(v);
  assert.ok(v.scope.excluded.some((e) => e.path === 'generated' && e.reason === 'gitignore:generated/'), '扫描根自己的 .gitignore 仍生效');
  assert.ok(v.notes.includes('未找到 git 仓库根'), '无 .git 必须留 warning');
  const ev = new Map(v.evidence.map((e) => [e.type, e.value]));
  assert.equal(ev.get('kotlinFilesInScope'), 1, 'generated/Foo.kt 不得计入');
  const off = runCli(['--root', nogit, '--json', '--ignore-gitignore'], cwd);
  const ov = JSON.parse(off.stdout) as Verdict;
  const offEv = new Map(ov.evidence.map((e) => [e.type, e.value]));
  assert.equal(offEv.get('kotlinFilesInScope'), 2);
});

test('detect-stack ab: --gitignore-root 显式指定仓库根', (t) => {
  const cwd = makeTmp(t);
  const repo = makeTmp(t);
  writeTree(repo, {
    '.gitignore': 'generated/\n',
    'app/index.html': '<!doctype html><html><body></body></html>\n',
    'app/vite.config.ts': 'export default {};\n',
    'app/src/generated/Bar.kt': 'package gen\nclass Bar\n',
    'app/Keep.kt': 'package main\nobject Keep\n',
  });
  const app = join(repo, 'app');
  const without = runCli(['--root', app, '--json'], cwd);
  const wv = JSON.parse(without.stdout) as Verdict;
  assert.ok(wv.notes.includes('未找到 git 仓库根'), '无 .git 且无显式根 ⇒ 只读扫描根');
  assert.ok(!wv.scope.excluded.some((e) => e.path === 'src/generated'), '未指定祖先根时不得套用 repo/.gitignore');

  const withRoot = runCli(['--root', app, '--json', '--gitignore-root', repo], cwd);
  const v = JSON.parse(withRoot.stdout) as Verdict;
  assertVerdictContract(v);
  const gen = v.scope.excluded.find((e) => e.path === 'src/generated');
  assert.ok(gen !== undefined, '显式 --gitignore-root 后祖先规则生效');
  assert.equal(gen.reason, 'gitignore:generated/');
  const roots = new Map(v.evidence.map((e) => [e.type, e.value])).get('gitignoreRoots') as string[];
  assert.ok(roots.includes(repo), 'gitignoreRoots 必须记录显式仓库根');
});
// ---------------------------------------------------------------------------
// 作用域无法解析：settings 存在但 include 为空 ⇒ route=null + moduleRoutes=[]
// ---------------------------------------------------------------------------
test('detect-stack: android 作用域为空 → route=null + moduleRoutes=[] + exit 2', (t) => {
  const { verdict: v, exitCode } = updateFixtureVerdict(t, 'scope-unresolvable');
  assert.equal(exitCode, 2);
  assertVerdictContract(v);
  assert.equal(v.kind, 'source-tree');
  assert.deepEqual(v.stacks, ['android']);
  assert.deepEqual(v.scope.modules, []);
  assert.deepEqual(v.moduleRoutes, []);
  assert.equal(v.projectRoute.route, null);
  assert.equal(v.projectRoute.confidence, 'low');
  assert.equal(v.projectRoute.requiresHuman, true);
  assert.deepEqual(v.blockers, []);
  assert.ok(v.notes.includes('android 作用域为空'), 'reason 必须写明 android 作用域为空');
});

// ---------------------------------------------------------------------------
// deny / --include-vendor：vendor 可放宽，隐藏目录永久 deny
// ---------------------------------------------------------------------------
test('detect-stack: deny 集合与 --include-vendor 只放宽 vendor', (t) => {
  const cwd = makeTmp(t);
  const root = join(FIX, 'vendor-scope');

  const def = runCli(['--root', root, '--json'], cwd);
  assert.equal(def.code, 0, def.stderr);
  const v = JSON.parse(def.stdout) as Verdict;
  assertVerdictContract(v);
  assert.deepEqual(v.scope.modules.map((m) => m.name), ['app']);
  assert.ok(v.scope.excluded.some((e) => e.path === 'vendor/core' && e.reason === 'deny-segment:vendor'));
  assert.ok(v.scope.excluded.some((e) => e.path === '.hidden/lib' && e.reason === 'deny-segment:hidden'));

  const vendored = runCli(['--root', root, '--json', '--include-vendor'], cwd);
  assert.equal(vendored.code, 0, vendored.stderr);
  const v2 = JSON.parse(vendored.stdout) as Verdict;
  assertVerdictContract(v2);
  assert.equal(v2.input.options.includeVendor, true);
  assert.deepEqual(v2.scope.modules.map((m) => m.name), ['app', 'vendor:core']);
  assert.ok(!v2.scope.excluded.some((e) => e.path === 'vendor/core'), '--include-vendor 放宽 vendor');
  assert.ok(v2.scope.excluded.some((e) => e.path === '.hidden/lib'), '隐藏目录永久 deny，不受开关影响');
});

// ---------------------------------------------------------------------------
// CLI 面：--help / 未知参数
// ---------------------------------------------------------------------------
test('detect-stack: CLI --help 与参数错误', (t) => {
  const cwd = makeTmp(t);
  const help = runCli(['--help'], cwd);
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes('--root'));
  assert.ok(help.stdout.includes('--apk'));
  assert.ok(help.stdout.includes('退出码'));

  const bad = runCli(['--nope'], cwd);
  assert.equal(bad.code, 2);
  assert.ok(bad.stderr.includes('未知参数'));
});
