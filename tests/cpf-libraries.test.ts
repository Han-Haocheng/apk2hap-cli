import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LANG_VALUES, SCHEMA, parseManifest } from '../scripts/gen-cpf-index.mjs';

/**
 * 校验 rules/cpf-libraries.json —— 该文件由 scripts/gen-cpf-index.mjs 从 CPF 清单快照生成，不手写。
 * 本套件只读本地、不联网：不跑生成脚本、不调 ohpm API、不写任何文件。
 *
 * 断言的是契约里的不变约束：schema 版本、条目规模、包名唯一、必填字段非空、
 * lang 归一取值合法、source.sha256 与本地快照逐字节对应。
 * 条数与 lang 分布按快照钉死：清单或解析规则变化时必须先改这里（属语义变更，不是随手改数字）。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const ARTIFACT = join(repoRoot, 'rules', 'cpf-libraries.json');
const SNAPSHOT = join(repoRoot, 'out', 'research', 'tpc', 'README.md');

const EXPECTED_ENTRIES = 667;
const EXPECTED_LANGS: Record<string, number> = { arkts: 307, 'c-cpp': 349, unknown: 11 };
const REQUIRED_TEXT_FIELDS = ['pkg', 'lang', 'category', 'desc', 'repoUrl'] as const;
const snapshotExists = existsSync(SNAPSHOT);
const missingSnapshot = snapshotExists ? false : '本地快照 out/research/tpc/README.md 不存在（out/ 不入库，仅本地生成时可校验）';

const doc = JSON.parse(readFileSync(ARTIFACT, 'utf8'));

test('顶层结构：schema=1、generatedAt 为 ISO 时间、source 三字段齐备', () => {
  assert.equal(doc.schema, SCHEMA);
  assert.equal(doc.schema, 1);
  assert.equal(typeof doc.generatedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(doc.generatedAt)), `generatedAt 不可解析: ${doc.generatedAt}`);
  assert.equal(new Date(doc.generatedAt).toISOString(), doc.generatedAt, 'generatedAt 必须是 toISOString 形式');
  assert.ok(doc.source && typeof doc.source === 'object');
  assert.match(doc.source.url, /^https:\/\//);
  assert.match(doc.source.sha256, /^[0-9a-f]{64}$/);
  assert.equal(typeof doc.source.entries, 'number');
  assert.ok(Array.isArray(doc.libs));
});

test('规模：libs >= 600 条且与 source.entries 一致（当前快照 667 条）', () => {
  assert.ok(doc.libs.length >= 600, `libs 只有 ${doc.libs.length} 条，低于 600`);
  assert.equal(doc.libs.length, doc.source.entries);
  assert.equal(doc.libs.length, EXPECTED_ENTRIES);
});

test('唯一键：pkg 非空、互不重复、且已剥掉 markdown 链接括号', () => {
  const seen = new Map<string, number>();
  doc.libs.forEach((lib: Record<string, unknown>, index: number) => {
    const pkg = lib.pkg;
    assert.equal(typeof pkg, 'string', `#${index} pkg 不是字符串`);
    assert.ok((pkg as string).trim().length > 0, `#${index} pkg 为空`);
    assert.ok(!/[][()]/.test(pkg as string), `#${index} pkg 仍是 markdown 链接: ${pkg}`);
    assert.ok(!seen.has(pkg as string), `pkg 重复: ${pkg}（第 ${seen.get(pkg as string)} 与第 ${index} 条）`);
    seen.set(pkg as string, index);
  });
  assert.equal(seen.size, doc.libs.length);
});

test('必填字段非空：pkg/lang/category/desc/repoUrl，repoUrl 为 http(s)', () => {
  doc.libs.forEach((lib: Record<string, unknown>, index: number) => {
    for (const field of REQUIRED_TEXT_FIELDS) {
      const value = lib[field];
      assert.equal(typeof value, 'string', `#${index} ${field} 不是字符串`);
      assert.ok((value as string).trim().length > 0, `#${index} ${field} 为空`);
    }
    assert.match(lib.repoUrl as string, /^https?:\/\//, `#${index} repoUrl 非 http(s): ${lib.repoUrl}`);
    assert.ok(!(lib.desc as string).includes('\n'), `#${index} desc 含换行`);
  });
});

test('可选字段形状：upstreamName 为 null 或非空字符串；ohpm 为 null 或三项对象', () => {
  doc.libs.forEach((lib: Record<string, unknown>, index: number) => {
    const upstream = lib.upstreamName;
    assert.ok(upstream === null || (typeof upstream === 'string' && upstream.trim().length > 0),
      `#${index} upstreamName 非法: ${JSON.stringify(upstream)}`);
    const ohpm = lib.ohpm;
    if (ohpm === null) return;
    assert.equal(typeof ohpm, 'object', `#${index} ohpm 非法: ${JSON.stringify(ohpm)}`);
    const record = ohpm as Record<string, unknown>;
    assert.ok('version' in record && 'publishedAt' in record && 'license' in record,
      `#${index} ohpm 缺字段: ${Object.keys(record).join(',')}`);
    assert.ok([record.version, record.publishedAt, record.license].some((value) => typeof value === 'string' && value.trim()),
      `#${index} ohpm 三项全空`);
  });
});

test('lang 归一取值合法且分布固定（arkts 307 / c-cpp 349 / unknown 11）', () => {
  const counts: Record<string, number> = {};
  doc.libs.forEach((lib: Record<string, unknown>, index: number) => {
    assert.ok(LANG_VALUES.includes(lib.lang as string), `#${index} 非法 lang: ${String(lib.lang)}`);
    const key = lib.lang as string;
    counts[key] = (counts[key] ?? 0) + 1;
  });
  assert.deepEqual(counts, EXPECTED_LANGS);
});

test('source.sha256 与本地快照逐字节一致', { skip: missingSnapshot }, () => {
  const sha256 = createHash('sha256').update(readFileSync(SNAPSHOT)).digest('hex');
  assert.equal(doc.source.sha256, sha256, '生成物记录的 sha256 与本地快照不一致：快照已变但未重新生成');
});

test('解析器回归：对本地快照复现 667 条、0 解析失败、lang 分布一致', { skip: missingSnapshot }, () => {
  const parsed = parseManifest(readFileSync(SNAPSHOT, 'utf8')) as {
    libs: Array<Record<string, unknown>>;
    errors: Array<{ line: number; reason: string }>;
    stats: { entries: number; langsNormalized: Array<[string, number]> };
  };
  assert.deepEqual(parsed.errors, [], '解析器对快照报出了失败条目');
  assert.equal(parsed.libs.length, EXPECTED_ENTRIES);
  assert.equal(parsed.stats.entries, EXPECTED_ENTRIES);
  assert.deepEqual(Object.fromEntries(parsed.stats.langsNormalized), EXPECTED_LANGS);
  assert.deepEqual(parsed.libs.map((lib) => lib.pkg), doc.libs.map((lib: Record<string, unknown>) => lib.pkg),
    '生成物条目顺序/包名与解析器重新解析的结果不一致');
});
