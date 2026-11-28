#!/usr/bin/env node
/**
 * bucket-guard —— self-check 内建的最小「规则分桶」检查器（本仓没有对应实现，见 self-check 报告）。
 *
 * 契约（与 .agents 卡「5 类 fail-open」第 3 类一致）：
 *   1) 每条违规必须落进一个桶；rule id 不在 rules/arkts-restrictions.md 的规则表里（含解析出的 "?"）
 *      一律进 unknown 桶，不能静默丢弃；
 *   2) 各桶计数之和必须等于总数（守恒），不等即 FAIL；
 *   3) unknown 桶非空即 FAIL —— 未知规则名本身就是不可判定项，不能算「0 违规」。
 *
 * 用法：
 *   node scripts/fixtures/self-check/bucket-guard.mjs --input <violations.json> [--rules <rules.md>] [--json]
 *
 * 输入 JSON：{ "total"?: number, "violations": [{ "id"?: string, "rule": string }] }
 *   （也可直接给 violations 数组；缺 total 时以 violations.length 为总数）
 * 输出：--json 打 { ok, total, sum, conserved, unknown, buckets, unknownIds }；默认人类摘要。
 *
 * 退出码：0 = 分桶守恒且无未知规则；1 = 有未知规则或计数不守恒；2 = 用法/输入错误。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DEFAULT_RULES = join(repoRoot, 'rules', 'arkts-restrictions.md');
const UNKNOWN_BUCKET = 'unknown';

const USAGE = [
  '用法：',
  '  node scripts/fixtures/self-check/bucket-guard.mjs --input <violations.json> [--rules <rules.md>] [--json]',
  '',
  '把违规按 rule id 分桶：已知 id 进同名桶，未知 id（含 "?"）进 unknown 桶；',
  '并校验「各桶计数之和 == 总数」。unknown 非空或守恒不成立都 FAIL。',
  '',
  '退出码：0 = 守恒且无未知规则；1 = 有未知规则或计数不守恒；2 = 用法/输入错误。',
].join('\n');

function failUsage(message) {
  console.error('bucket-guard: ' + message);
  console.error('用法见：node scripts/fixtures/self-check/bucket-guard.mjs --help');
  process.exit(2);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function parseArgs(argv) {
  const options = { input: null, rules: DEFAULT_RULES, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      options.help = true;
      continue;
    }
    if (token === '--json') {
      options.json = true;
      continue;
    }
    if (token === '--input' || token === '--rules') {
      const value = argv[++i];
      if (value === undefined || value === '' || value.startsWith('--')) failUsage('参数 ' + token + ' 缺少取值');
      if (token === '--input') options.input = value;
      else options.rules = value;
      continue;
    }
    failUsage('未知参数：' + token);
  }
  return options;
}

/** 从 rules/arkts-restrictions.md 的规则表取已知 rule id（表格第 2 列是 `arkts-*`）。 */
function loadKnownRules(rulesPath) {
  let text = '';
  try {
    text = readFileSync(rulesPath, 'utf8');
  } catch (error) {
    failUsage('无法读取规则表 ' + rulesPath + '：' + errorMessage(error));
  }
  const known = new Set();
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    const rule = /^`(arkts-[a-z-]+)`$/.exec(cells[1] ?? '');
    if (!rule) continue;
    known.add(rule[1]);
  }
  if (known.size === 0) failUsage('规则表里没有解析出任何 arkts-* 规则：' + rulesPath);
  return known;
}

function readInput(inputPath) {
  let text = '';
  try {
    text = readFileSync(inputPath, 'utf8');
  } catch (error) {
    failUsage('无法读取 --input ' + inputPath + '：' + errorMessage(error));
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    failUsage('--input 不是合法 JSON：' + inputPath + '（' + errorMessage(error) + '）');
  }
  const violations = Array.isArray(parsed) ? parsed : parsed?.violations;
  if (!Array.isArray(violations)) failUsage('--input 结构不认识（期望 [{rule}] 或 {total?,violations:[{rule}]}）');
  const declaredTotal = Array.isArray(parsed) ? undefined : parsed.total;
  if (declaredTotal !== undefined && (!Number.isInteger(declaredTotal) || declaredTotal < 0)) {
    failUsage('--input 的 total 必须是非负整数：' + String(declaredTotal));
  }
  return { violations, declaredTotal };
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  process.stdout.write(USAGE + '\n');
  process.exit(0);
}
if (options.input === null) failUsage('缺少 --input（违规清单 JSON）');

const known = loadKnownRules(options.rules);
const { violations, declaredTotal } = readInput(options.input);
const buckets = new Map();
const unknownIds = [];
for (const violation of violations) {
  const rule = typeof violation?.rule === 'string' ? violation.rule.trim() : '';
  if (known.has(rule)) buckets.set(rule, (buckets.get(rule) ?? 0) + 1);
  else {
    buckets.set(UNKNOWN_BUCKET, (buckets.get(UNKNOWN_BUCKET) ?? 0) + 1);
    unknownIds.push(rule === '' ? '<empty>' : rule);
  }
}
const total = declaredTotal === undefined ? violations.length : declaredTotal;
const sum = [...buckets.values()].reduce((acc, count) => acc + count, 0);
const unknown = buckets.get(UNKNOWN_BUCKET) ?? 0;
const conserved = sum === total;
const ok = unknown === 0 && conserved;
const result = {
  ok,
  total,
  sum,
  conserved,
  unknown,
  buckets: Object.fromEntries([...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))),
  unknownIds: unknownIds.sort(),
};

if (options.json) {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} else {
  const lines = [];
  lines.push('bucket-guard：违规 ' + violations.length + ' 条，总数 ' + total);
  for (const [bucket, count] of Object.entries(result.buckets)) lines.push('  ' + String(count).padStart(4) + '  ' + bucket);
  lines.push('守恒: ' + (conserved ? 'OK（' + sum + ' == ' + total + '）' : 'FAIL（' + sum + ' != ' + total + '）'));
  if (unknown > 0) lines.push('未知规则: ' + unknownIds.join(', ') + '（必须进 unknown 桶，不能当作 0 违规）');
  lines.push('门禁: ' + (ok ? 'PASS' : 'FAIL'));
  process.stdout.write(lines.join('\n') + '\n');
}
process.exitCode = ok ? 0 : 1;
