#!/usr/bin/env node
/**
 * mutants —— self-check 的「朴素实现」变异体集合：证明每个假绿 fixture 确实能骗过朴素实现。
 *
 * 每个变异体只复刻朴素/常见写法在该类上的判据（不看 .agents 卡里的正确口径）：
 *   no-items  只比较两边都存在的场景；交集为空 → 0 差异 → 判绿（NO_ITEMS 假 PASS）
 *   lint      只统计 (arkts-*) 规则命中；规则名缺失 → 0 违规 → 判绿（lint fail-open）
 *   buckets   只把 arkts-* 形态的 rule 进桶，未知/"? 静默丢弃，且不校验守恒（rule="?" 不进桶）
 *   symlink   statSync 跟随符号链接，把链接目标当普通文件（跟随复制当成正常文件）
 *   stub      把所有 include 文件计为「已解析」，没有桩概念（预置桩混进已解析）
 *
 * 用法：
 *   node scripts/fixtures/self-check/mutants.mjs no-items <golden.json> <actual.json>
 *   node scripts/fixtures/self-check/mutants.mjs lint <hvigor.log>
 *   node scripts/fixtures/self-check/mutants.mjs buckets <violations.json>
 *   node scripts/fixtures/self-check/mutants.mjs symlink <root>
 *   node scripts/fixtures/self-check/mutants.mjs stub <root> <entry.kt> <threshold>
 *
 * 退出码：0 = 朴素实现判绿（fixture 骗过了它）；1 = 朴素实现判红；2 = 用法错误。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const USAGE = [
  '用法：',
  '  node scripts/fixtures/self-check/mutants.mjs no-items <golden.json> <actual.json>',
  '  node scripts/fixtures/self-check/mutants.mjs lint <hvigor.log>',
  '  node scripts/fixtures/self-check/mutants.mjs buckets <violations.json>',
  '  node scripts/fixtures/self-check/mutants.mjs symlink <root>',
  '  node scripts/fixtures/self-check/mutants.mjs stub <root> <entry.kt> <threshold>',
  '',
  '每个变异体打印一行 naive 判定；exit 0 表示「朴素实现认为绿」。',
  '退出码：0 = 朴素判绿；1 = 朴素判红；2 = 用法错误。',
].join('\n');

function failUsage(message) {
  console.error('mutants: ' + message);
  console.error('用法见：node scripts/fixtures/self-check/mutants.mjs --help');
  process.exit(2);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    failUsage('无法读取 ' + path + '：' + errorMessage(error));
  }
}

function readJson(path) {
  try {
    return JSON.parse(readText(path));
  } catch (error) {
    if (error instanceof SyntaxError) failUsage(path + ' 不是合法 JSON：' + error.message);
    throw error;
  }
}

function walk(dir, out, follow) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    failUsage('无法读取目录 ' + dir + '：' + errorMessage(error));
  }
  for (const name of names.sort()) {
    const abs = join(dir, name);
    let stat;
    try {
      stat = statSync(abs); // 朴素实现一律 statSync：软链被跟随，链接目标当作普通文件
    } catch {
      continue;
    }
    if (stat.isDirectory()) walk(abs, out, follow);
    else if (stat.isFile() && name.endsWith('.kt')) out.push(abs);
  }
}

function naiveNoItems(goldenPath, actualPath) {
  const golden = readJson(goldenPath);
  const actual = readJson(actualPath);
  const goldenList = Array.isArray(golden) ? golden : [];
  const actualList = Array.isArray(actual) ? actual : [];
  const byKey = new Map(actualList.map((row) => [String(row.scenario), row]));
  let compared = 0;
  let diffs = 0;
  for (const expected of goldenList) {
    const row = byKey.get(String(expected.scenario));
    if (row === undefined) continue; // 朴素：缺失场景不参与比较
    compared++;
    const left = Array.isArray(expected.pages) ? expected.pages : [];
    const right = Array.isArray(row.pages) ? row.pages : [];
    if (left.length !== right.length) diffs++;
    const length = Math.max(left.length, right.length);
    for (let i = 0; i < length; i++) {
      if (left[i]?.text !== right[i]?.text) {
        diffs++;
        break;
      }
    }
  }
  console.log('mutant no-items: compared=' + compared + ' diffs=' + diffs + ' verdict=' + (diffs === 0 ? 'GREEN' : 'RED'));
  return diffs === 0 ? 0 : 1;
}

function naiveLint(logPath) {
  const hits = (readText(logPath).match(/\(arkts-[a-z-]+\)/g) ?? []).length;
  console.log('mutant lint: ruleHits=' + hits + ' verdict=' + (hits === 0 ? 'GREEN' : 'RED'));
  return hits === 0 ? 0 : 1;
}

function naiveBuckets(inputPath) {
  const parsed = readJson(inputPath);
  const violations = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.violations) ? parsed.violations : []);
  const buckets = {};
  for (const violation of violations) {
    const rule = typeof violation?.rule === 'string' ? violation.rule.trim() : '';
    if (/^arkts-[a-z-]+$/.test(rule)) buckets[rule] = (buckets[rule] ?? 0) + 1;
  }
  const known = Object.values(buckets).reduce((acc, count) => acc + count, 0);
  console.log('mutant buckets: ' + JSON.stringify(buckets) + ' knownViolations=' + known +
    ' verdict=' + (known === 0 ? 'GREEN' : 'RED'));
  return known === 0 ? 0 : 1;
}

function naiveSymlink(root) {
  const files = [];
  walk(resolve(root), files, true);
  console.log('mutant symlink: followedKt=' + files.length + ' symlinkDetected=false verdict=GREEN');
  return 0;
}

function naiveStub(root, entry, threshold) {
  const files = [];
  walk(resolve(root), files, true);
  const entryAbs = resolve(entry);
  const includes = files.filter((file) => file !== entryAbs);
  console.log('mutant stub: resolvedIncludes=' + includes.length + ' stubs=0 threshold=' + String(threshold) +
    ' verdict=GREEN');
  return 0;
}

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
  process.stdout.write(USAGE + '\n');
  process.exit(0);
}
const [mutant, ...rest] = argv;
let code;
if (mutant === 'no-items') {
  if (rest.length < 2) failUsage('no-items 需要 <golden.json> <actual.json>');
  code = naiveNoItems(rest[0], rest[1]);
} else if (mutant === 'lint') {
  if (rest.length < 1) failUsage('lint 需要 <hvigor.log>');
  code = naiveLint(rest[0]);
} else if (mutant === 'buckets') {
  if (rest.length < 1) failUsage('buckets 需要 <violations.json>');
  code = naiveBuckets(rest[0]);
} else if (mutant === 'symlink') {
  if (rest.length < 1) failUsage('symlink 需要 <root>');
  code = naiveSymlink(rest[0]);
} else if (mutant === 'stub') {
  if (rest.length < 3) failUsage('stub 需要 <root> <entry.kt> <threshold>');
  code = naiveStub(rest[0], rest[1], rest[2]);
} else {
  failUsage('未知变异体：' + mutant);
}
process.exitCode = code;
