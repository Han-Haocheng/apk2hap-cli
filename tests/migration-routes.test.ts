import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { docRoot } from '../src/repo-root.ts';

/**
 * 校验 rules/migration-routes.json 是否满足 docs/contracts/migration-route.md 的 schema 3 契约。
 * 只断言契约里的不变约束（id 集合、枚举、limits/unverified 非空、precondition.passCriteria、selectable、
 * handoff 与退出码绑定），不复制正文措辞；limits 的 id 集合与 unverified 条数以 EXPECTED_* 期望表钉死，
 * 单条删除/改名即红（契约 §3.2：删一条 limit 属语义变更）。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const REGISTRY = join(repoRoot, 'rules', 'migration-routes.json');

/**
 * 契约文档位置：workspace 形态在项目根 docs/（apk2hap/ 的父级），独立仓形态在包内 docs/。
 * 两者都没有时本文件无从校验（它校验的就是「注册表 ↔ 契约文档」），整组用例显式 skip 并写明原因，
 * 不假装通过；拆仓时要把 docs/contracts 随包带上，或用 APK2HAP_PROJECT_ROOT 指向容器根。
 */
function locateDocsRoot(): string | null {
  const candidates: string[] = [];
  try {
    candidates.push(docRoot());
  } catch {
    // 独立仓形态：docRoot() 找不到项目根 docs/，退到包内 docs/
  }
  candidates.push(join(repoRoot, 'docs'));
  for (const dir of candidates) {
    if (existsSync(join(dir, 'contracts', 'migration-route.md'))) return dir;
  }
  return null;
}

const DOCS_ROOT = locateDocsRoot();
const DOCS_SKIP =
  DOCS_ROOT === null
    ? 'docs/contracts 不在本包（独立仓形态）：本文件校验 rules/migration-routes.json ↔ 契约文档，缺文档无从校验；' +
      '拆仓后请让仓库带上 docs/contracts，或用 APK2HAP_PROJECT_ROOT 指向容器根'
    : false;
/** 有文档就跑，没文档就显式 skip（不静默通过）。 */
const T = (name: string, fn: () => void): void => {
  if (DOCS_SKIP === false) test(name, fn);
  else test(name, { skip: DOCS_SKIP }, fn);
};

const DOCS_DIR = DOCS_ROOT ?? join(repoRoot, 'docs');
const ROUTES_DOC = join(DOCS_DIR, 'migration-routes.md');
const PACK_DOC = join(DOCS_DIR, 'contracts', 'handoff-pack.md');
const CONTRACT_DOC = join(DOCS_DIR, 'contracts', 'migration-route.md');

const SCHEMA_VERSION = 'migration-route/3';
const PACK_SCHEMA = 'handoff-pack/2';
const ROUTE_IDS = [
  'arkweb-host',
  'cannot-recover',
  'electron-desktop',
  'kmp-cmp-reuse',
  'kmp-logic-reuse',
  'recompile-cordova',
  'recompile-flutter',
  'recompile-ionic',
  'recompile-rn',
  'source-translate',
] as const;
const EVIDENCE_LEVELS = ['official', 'ecosystem', 'community', 'self'];
const DEPTHS = ['entry-level', 'repo-read', 'full-read', 'reproduced'];
const HANDOFF_EXIT: Record<string, number> = { internal: 0, external: 5, none: 6 };

/** 每条路线的 limits 期望 id 清单：删除任何一条、改名或换 id 都必须先改这里。 */
const EXPECTED_LIMIT_IDS: Record<string, string[]> = {
  'arkweb-host': ['no-api-mapping', 'webview-private-behavior', 'acl-permissions', 'no-perf-offline-parity', 'no-hap-skeleton', 'no-native-core'],
  'cannot-recover': ['no-partial-recovery', 'no-legal-opinion', 'evidence-bound', 'heuristic-fingerprints'],
  'electron-desktop': ['api-matrix-scope', 'no-desktop-os-api', 'build-threshold', 'native-node-modules', 'no-perf-parity', 'single-maintainer-kit', 'entry-level-only'],
  'kmp-cmp-reuse': ['selectable-false', 'no-ui-claim', 'fallback', 'ratio-unknown', 'cmp-component-gaps', 'no-pixel-baseline', 'no-perf-evidence', 'no-ios-desktop'],
  'kmp-logic-reuse': ['no-ui-reuse', 'bridge-cost', 'jvm-only-api', 'no-ios-sources', 'bridge-semantics-open', 'target-unverified'],
  'recompile-cordova': ['plugins-ohos-only', 'rawfile-www', 'virtual-domain', 'no-dynamic-webattr', 'cert-and-cookie', 'version-mismatch', 'no-cli-build', 'entry-level-only'],
  'recompile-flutter': ['plugin-gaps', 'no-dart-from-apk', 'no-ui-perf-parity', 'version-scope'],
  'recompile-ionic': ['plugins-ohos-only', 'rawfile-www', 'virtual-domain', 'no-dynamic-webattr', 'cert-and-cookie', 'version-tag-mix', 'no-npm-framework', 'windows-only-buildapp', 'not-pure-arkweb'],
  'recompile-rn': ['native-module-gaps', 'hermes-version-gap', 'no-source-from-bundle', 'no-ui-perf-parity', 'expo-unknown'],
  'source-translate': ['no-ui', 'no-cross-file-types', 'golden-only', 'no-n-class', 'ratio-scope'],
};

/** 每条路线的 unverified 期望条数：删一条即与其不符。 */
const EXPECTED_UNVERIFIED_COUNTS: Record<string, number> = {
  'arkweb-host': 4,
  'cannot-recover': 4,
  'electron-desktop': 5,
  'kmp-cmp-reuse': 6,
  'kmp-logic-reuse': 4,
  'recompile-cordova': 4,
  'recompile-flutter': 4,
  'recompile-ionic': 4,
  'recompile-rn': 5,
  'source-translate': 4,
};

interface DetectCheck {
  id?: string;
  check?: string;
  evidenceRefs?: string[];
}
interface Precondition {
  id?: string;
  check?: string;
  passCriteria?: string;
  blocking?: boolean;
}
interface Route {
  id?: string;
  title?: string;
  detect?: { source?: DetectCheck[]; apk?: DetectCheck[]; apkUnavailableReason?: string };
  preconditions?: Precondition[];
  handoff?: { kind?: string; exitCode?: number; packSchema?: string; steps?: unknown[] } | null;
  verify?: string[];
  unverified?: string[];
  limits?: { id?: string; text?: string }[];
  selectable?: unknown;
  evidenceLevel?: string;
  verificationDepth?: string;
  lastVerified?: string;
  evidence?: string[];
}

function readRegistry(): { schemaVersion?: string; routes?: Route[] } {
  return JSON.parse(readFileSync(REGISTRY, 'utf8'));
}

function routes(): Route[] {
  return readRegistry().routes ?? [];
}

function byId(id: string): Route {
  const hit = routes().find(r => r.id === id);
  assert.ok(hit, '缺少路线: ' + id);
  return hit as Route;
}

function isIsoDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** 从 handoff-pack 契约头部取「契约版本: N」，拼成 packSchema 期望值。 */
function packSchemaFromDoc(): string {
  const doc = readFileSync(PACK_DOC, 'utf8');
  const m = doc.match(/^契约版本:\s*(\d+)\s*$/m);
  assert.ok(m, 'docs/contracts/handoff-pack.md 头部缺少「契约版本: N」');
  return 'handoff-pack/' + String(m?.[1]);
}

/** 从 migration-route 契约头部取「契约版本: N」，拼成 schemaVersion 期望值。 */
function schemaVersionFromContractDoc(): string {
  const doc = readFileSync(CONTRACT_DOC, 'utf8');
  const m = doc.match(/^契约版本:\s*(\d+)\s*$/m);
  assert.ok(m, 'docs/contracts/migration-route.md 头部缺少「契约版本: N」');
  return 'migration-route/' + String(m?.[1]);
}

T('注册表可解析，schemaVersion 为 migration-route/3，routes 是数组', () => {
  const reg = readRegistry();
  assert.equal(reg.schemaVersion, SCHEMA_VERSION);
  assert.ok(Array.isArray(reg.routes), 'routes 必须是数组');
  assert.equal(reg.routes?.length, ROUTE_IDS.length);
});

T('十条 id 齐全、唯一、无额外成员，title 非空', () => {
  const ids = routes().map(r => r.id);
  assert.equal(new Set(ids).size, ids.length, 'id 不得重复');
  assert.deepEqual([...ids].sort(), [...ROUTE_IDS].sort());
  for (const t of ROUTE_IDS) assert.equal(typeof byId(t).title, 'string');
  for (const r of routes()) assert.ok((r.title ?? '').trim().length > 0, (r.id ?? '?') + ' title 为空');
});

T('每条 limits 非空、id 唯一、text 单行非空', () => {
  for (const route of routes()) {
    const limits = route.limits ?? [];
    assert.ok(limits.length >= 1, (route.id ?? '?') + ': limits 不得为空');
    const seen = new Set<string>();
    for (const limit of limits) {
      const text = limit.text ?? '';
      assert.ok(text.trim().length > 0, (route.id ?? '?') + ': limit text 为空');
      assert.ok(!/[\r\n]/.test(text), (route.id ?? '?') + ': limit text 不得换行');
      assert.ok(!seen.has(limit.id ?? ''), (route.id ?? '?') + ': limit id 重复 ' + String(limit.id));
      seen.add(limit.id ?? '');
    }
  }
});

T('每条路线 limits 的 id 集合与期望清单完全一致（单条删除即红）', () => {
  assert.deepEqual([...Object.keys(EXPECTED_LIMIT_IDS)].sort(), [...ROUTE_IDS].sort(), '期望表必须覆盖恰好十条路线');
  for (const route of routes()) {
    const actual = (route.limits ?? []).map(l => l.id ?? '').sort();
    const expected = [...(EXPECTED_LIMIT_IDS[route.id ?? ''] ?? [])].sort();
    assert.deepEqual(actual, expected, (route.id ?? '?') + ': limits id 集合与期望清单不一致（删/改一条 limit 必须先更新 EXPECTED_LIMIT_IDS）');
  }
});

T('每条 unverified 键存在且非空（本仓库十条均有未验证项）', () => {
  for (const route of routes()) {
    assert.ok(Array.isArray(route.unverified), (route.id ?? '?') + ': unverified 键必须存在');
    assert.ok((route.unverified ?? []).length >= 1, (route.id ?? '?') + ': unverified 不得为空');
    for (const item of route.unverified ?? []) assert.ok(item.trim().length > 0);
  }
});

T('每条路线 unverified 条数与期望一致且条目唯一（单条删除即红）', () => {
  assert.deepEqual([...Object.keys(EXPECTED_UNVERIFIED_COUNTS)].sort(), [...ROUTE_IDS].sort(), '期望表必须覆盖恰好十条路线');
  for (const route of routes()) {
    const items = route.unverified ?? [];
    assert.equal(items.length, EXPECTED_UNVERIFIED_COUNTS[route.id ?? ''], (route.id ?? '?') + ': unverified 条数与期望不一致（删/增一条必须先更新 EXPECTED_UNVERIFIED_COUNTS）');
    assert.equal(new Set(items).size, items.length, (route.id ?? '?') + ': unverified 条目重复');
  }
});

T('selectable 均为布尔，且仅 kmp-cmp-reuse 为 false', () => {
  for (const route of routes()) {
    assert.equal(typeof route.selectable, 'boolean', (route.id ?? '?') + ': selectable 必须是布尔');
  }
  const unselectable = routes().filter(r => r.selectable === false).map(r => r.id);
  assert.deepEqual(unselectable, ['kmp-cmp-reuse']);
});

T('evidenceLevel / verificationDepth 取值合法，repo-read 仅 self 可用', () => {
  for (const route of routes()) {
    const level = route.evidenceLevel ?? '';
    assert.ok(EVIDENCE_LEVELS.includes(level), (route.id ?? '?') + ': 非法 evidenceLevel ' + level);
    if (level !== 'self') {
      assert.ok(DEPTHS.includes(route.verificationDepth ?? ''), (route.id ?? '?') + ': 非 self 必须有合法 verificationDepth');
    } else if (route.verificationDepth !== undefined) {
      assert.ok(DEPTHS.includes(route.verificationDepth), (route.id ?? '?') + ': 非法 verificationDepth');
    }
    if (route.verificationDepth === 'repo-read') assert.equal(level, 'self');
  }
});

T('非 self 条目至少有一条 http(s) 证据链接；self 条目证据指向仓库内产物', () => {
  for (const route of routes()) {
    const evidence = route.evidence ?? [];
    assert.ok(evidence.length >= 1, (route.id ?? '?') + ': evidence 不得为空');
    if (route.evidenceLevel === 'self') {
      assert.ok(evidence.some(e => !/^https?:\/\//.test(e)), (route.id ?? '?') + ': self 证据须指向仓库内产物');
    } else {
      assert.ok(evidence.some(e => /^https?:\/\//.test(e)), (route.id ?? '?') + ': 非 self 须有 http 证据链接');
    }
  }
});

T('lastVerified 是合法 YYYY-MM-DD，且不晚于今天', () => {
  const today = new Date();
  const todayKey = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (const route of routes()) {
    assert.ok(isIsoDate(route.lastVerified), (route.id ?? '?') + ': lastVerified 非法 ' + String(route.lastVerified));
    const [y, m, d] = String(route.lastVerified).split('-').map(Number);
    assert.ok(Date.UTC(y, m - 1, d) <= todayKey, (route.id ?? '?') + ': lastVerified 不得是未来日期');
  }
});

T('detect / preconditions / verify 结构符合契约', () => {
  for (const route of routes()) {
    const detect = route.detect ?? {};
    const source = detect.source ?? [];
    const apk = detect.apk ?? [];
    assert.ok(source.length >= 1, (route.id ?? '?') + ': detect.source 至少 1 条');
    for (const item of [...source, ...apk]) {
      assert.ok((item.id ?? '').trim().length > 0, (route.id ?? '?') + ': detect 项缺 id');
      assert.ok((item.check ?? '').trim().length > 0, (route.id ?? '?') + ': detect 项缺 check');
      assert.ok(Array.isArray(item.evidenceRefs) && (item.evidenceRefs ?? []).length >= 1, (route.id ?? '?') + ': detect 项缺 evidenceRefs');
    }
    if (apk.length === 0) {
      assert.ok((detect.apkUnavailableReason ?? '').trim().length > 0, (route.id ?? '?') + ': detect.apk 为空时必须有 apkUnavailableReason');
    }
    const pre = route.preconditions ?? [];
    assert.ok(pre.length >= 1, (route.id ?? '?') + ': preconditions 至少 1 条');
    for (const p of pre) {
      assert.ok((p.check ?? '').trim().length > 0, (route.id ?? '?') + ': precondition 缺 check');
      assert.equal(typeof p.blocking, 'boolean', (route.id ?? '?') + ': precondition.blocking 必须是布尔');
    }
    const verify = route.verify ?? [];
    assert.ok(verify.length >= 1, (route.id ?? '?') + ': verify 至少 1 条');
    for (const v of verify) assert.ok(v.trim().length > 0);
  }
});

T('每条 precondition 都有非空 passCriteria，且不得与 check 全文相同（migration-route/3）', () => {
  let total = 0;
  for (const route of routes()) {
    for (const p of route.preconditions ?? []) {
      total += 1;
      const pass = p.passCriteria;
      assert.equal(typeof pass, 'string', (route.id ?? '?') + '/' + String(p.id) + ': precondition 缺 passCriteria');
      assert.ok((pass ?? '').trim().length > 0, (route.id ?? '?') + '/' + String(p.id) + ': passCriteria 为空');
      assert.notEqual(pass, p.check, (route.id ?? '?') + '/' + String(p.id) + ': passCriteria 不得与 check 全文相同');
    }
  }
  assert.ok(total >= ROUTE_IDS.length, 'passCriteria 总数异常：' + total);
});

T('passCriteria 条数与 check 条数相等（逐路线与全局）', () => {
  let checks = 0;
  let passes = 0;
  for (const route of routes()) {
    const pre = route.preconditions ?? [];
    const passCount = pre.filter(p => typeof p.passCriteria === 'string' && (p.passCriteria ?? '').trim().length > 0).length;
    assert.equal(passCount, pre.length, (route.id ?? '?') + ': passCriteria 条数 !== check 条数（' + passCount + '/' + pre.length + '）');
    checks += pre.length;
    passes += passCount;
  }
  assert.equal(passes, checks, '全局 passCriteria 条数与 check 条数不相等：' + passes + '/' + checks);
});

T('handoff 的 kind 与 exitCode 绑定一致，none 仅用于 cannot-recover', () => {
  for (const route of routes()) {
    const handoff = route.handoff;
    assert.ok(handoff && typeof handoff === 'object', (route.id ?? '?') + ': handoff 必须是对象');
    const kind = handoff?.kind ?? '';
    assert.ok(Object.prototype.hasOwnProperty.call(HANDOFF_EXIT, kind), (route.id ?? '?') + ': 非法 handoff.kind ' + kind);
    assert.equal(handoff?.exitCode, HANDOFF_EXIT[kind], (route.id ?? '?') + ': handoff.exitCode 与 kind 不匹配');
    if (kind === 'external') assert.equal(handoff?.packSchema, PACK_SCHEMA);
    if (kind === 'none') assert.equal(route.id, 'cannot-recover');
    assert.ok(Array.isArray(handoff?.steps), (route.id ?? '?') + ': handoff.steps 必须是数组');
  }
});

T('packSchema 与 docs/contracts/handoff-pack.md 头部契约版本一致（防版本漂移）', () => {
  const expected = packSchemaFromDoc();
  assert.equal(PACK_SCHEMA, expected, '测试里钉死的 PACK_SCHEMA 与 handoff-pack 契约版本不一致');
  let checked = 0;
  for (const route of routes()) {
    const schema = route.handoff?.packSchema;
    if (schema === undefined) continue;
    checked += 1;
    assert.equal(schema, expected, (route.id ?? '?') + ': packSchema 必须等于 handoff-pack/<契约版本>（当前 ' + expected + '）');
  }
  const external = routes().filter(r => r.handoff?.kind === 'external').length;
  assert.equal(checked, external, '每条 external 路线都必须带 packSchema');
});

T('schemaVersion 与 docs/contracts/migration-route.md 头部契约版本一致（防升版漏跟）', () => {
  const expected = schemaVersionFromContractDoc();
  const actual = readRegistry().schemaVersion;
  assert.equal(actual, expected, '注册表 schemaVersion=' + String(actual) + '，契约文档头部版本=' + expected);
  assert.equal(SCHEMA_VERSION, expected, '测试常量 SCHEMA_VERSION=' + SCHEMA_VERSION + '，契约文档头部版本=' + expected);
});

T('id 集合与 docs/migration-routes.md §4 路线总表一致', () => {
  const doc = readFileSync(ROUTES_DOC, 'utf8');
  const docIds = [...doc.matchAll(/^\|\s*\d+\s*\|\s*\[([a-z0-9-]+)\]\(#[^)]*\)/gm)].map(m => m[1]);
  assert.equal(docIds.length, ROUTE_IDS.length);
  assert.deepEqual([...docIds].sort(), [...ROUTE_IDS].sort());
});

T('kmp 两条路线的 limits 覆盖 HarmonyOS target / 未核实语义', () => {
  for (const id of ['kmp-logic-reuse', 'kmp-cmp-reuse']) {
    const text = (byId(id).limits ?? []).map(l => l.text ?? '').join('\n');
    assert.match(text, /HarmonyOS target|未核实/);
  }
});
