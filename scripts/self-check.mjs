#!/usr/bin/env node
/**
 * self-check —— 「门禁/检查器假绿」自检：5 类已知 fail-open 的变异验证（mutation testing）。
 *
 * 背景：普通的「绿了」不能证明门禁真的会红。本命令对每类 fail-open 造一对 fixture：
 *   - 假绿 fixture：能骗过朴素实现（朴素实现会 PASS / 静默 0 违规）；
 *   - 真红 fixture：含真实缺陷，正确实现必须判红。
 * 然后用子进程跑**仓内真实检查器**（不是 grep 源码），断言其退出码或报告判据字段；
 * 同时用 fixtures 里的朴素变异体（mutants.mjs）验证假绿 fixture 确实能骗过朴素实现。
 * 两类都必须判红，否则该项 ok=false。
 *
 * 覆盖的 5 类（实现位置见 --json 的 impl 字段）：
 *   1) no-items       空集合假通过（NO_ITEMS）           cli/verify-fidelity.ts
 *   2) lint-fail-open 规则未命中仍必须 FAIL               cli/lint-arkts.ts
 *   3) unknown-bucket 未知 rule id 必须进 unknown 桶且守恒  内建 bucket-guard.mjs（本仓无既有实现）
 *   4) symlink-copy   递归扫描/复制遇到软链必须检出/拒绝     cli/detect-stack.ts
 *   5) closure-stub   预置桩必须标出，不能混进「已解析」     cli/extract-closure.ts
 *
 * 用法：
 *   node scripts/self-check.mjs [--json] [--help]
 *
 *   --json   只输出机器可读 JSON：{ tool, ok, failCount, total, items[{ id, title, impl, builtin,
 *            fixture, expected, actual, ok, mutation{ naiveVerdict, naiveExitCode }, note }] }
 *   --help   打印本帮助（退出码 0）
 *
 * 人读模式：一行一项 PASS/FAIL + 一句话原因；任何 ok=false 都会在最后汇总成 failCount。
 *
 * 退出码：0 = 全部断言通过（每类的假绿/真红都被正确判红，且假绿确实骗过朴素实现）；
 *         1 = 至少一项断言失败（假绿没被拦住 / 真红没判红 / 假绿没骗过朴素实现 / 检查器输出不可解析）；
 *         2 = 用法错误（未知参数等）。
 *
 * 产物只在系统临时目录（os.tmpdir）里生成：假 SDK / 假 hvigor / 软链 / 沙箱副本，结束即删；
 * 不写仓库、不联网、不装依赖、不改任何既有检查器。
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(repoRoot, 'scripts', 'fixtures', 'self-check');
const MUTANTS = join(FIXTURES, 'mutants.mjs');
const BUCKET_GUARD = join(FIXTURES, 'bucket-guard.mjs');
const CLI = (name) => join(repoRoot, 'cli', name);
const rel = (abs) => abs.slice(repoRoot.length + 1).split('\\').join('/');

const USAGE = [
  '用法：',
  '  node scripts/self-check.mjs [--json]',
  '',
  '5 类 fail-open × 假绿/真红 双 fixture 的变异验证：子进程跑真实检查器，断言判红。',
  '  1) no-items       cli/verify-fidelity.ts   空 actual 数组必须 FAIL',
  '  2) lint-fail-open cli/lint-arkts.ts        规则未命中仍必须 FAIL',
  '  3) unknown-bucket 内建 bucket-guard.mjs    未知 rule 进 unknown 桶且计数守恒',
  '  4) symlink-copy   cli/detect-stack.ts      软链必须被检出/拒绝（symlink-skipped）',
  '  5) closure-stub   cli/extract-closure.ts   预置桩必须标出，不混进已解析',
  '',
  '  --json   机器可读输出（items[].ok=false 即 failCount）',
  '  --help, -h  显示本帮助',
  '',
  '退出码：0 = 全部通过；1 = 至少一项断言失败；2 = 用法错误。',
].join('\n');

function failUsage(message) {
  console.error('self-check: ' + message);
  console.error('用法见：node scripts/self-check.mjs --help');
  process.exit(2);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function runNode(args, extraEnv = {}) {
  const res = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, ...extraEnv },
  });
  return {
    code: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    spawnError: res.error === undefined ? null : errorMessage(res.error),
  };
}

/** 从子进程输出里取 JSON（检查器可能先打警告，故取首个 { 到末个 } 的范围）。 */
function parseJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function brief(text, max = 160) {
  const flat = String(text ?? '').trim().replace(/\s+/g, ' ');
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
}

function mutationOf(naive, ok) {
  return { naiveVerdict: ok ? 'green' : 'red', naiveExitCode: naive.code };
}

const items = [];

function record(spec) {
  items.push({
    id: spec.group + '/' + spec.role,
    title: spec.title,
    impl: spec.impl,
    builtin: spec.builtin === true,
    fixture: spec.fixture,
    expected: spec.expected,
    actual: spec.actual,
    ok: spec.ok,
    mutation: spec.mutation,
    note: spec.note,
  });
}

// ---------------------------------------------------------------------------
// 1) 空集合假通过（NO_ITEMS）：cli/verify-fidelity.ts
//    真实实现：missingScenarios>0 即 FAIL（cli/verify-fidelity.ts:126-142、169-173）。
//    朴素实现：只比较两边都存在的场景，actual=[] 时 0 差异 → PASS。
// ---------------------------------------------------------------------------
function checkNoItems() {
  const group = 'no-items';
  const impl = 'src/golden/verify-fidelity.ts:126-142,169-173（cli/verify-fidelity.ts 是 wrapper）';
  const golden = join(FIXTURES, 'fidelity', 'golden.json');
  const cases = [
    {
      role: 'fake-green',
      file: 'actual-empty.json',
      title: '空 actual 数组（NO_ITEMS）必须 FAIL，不能因「没得比」判 PASS',
      note: '假绿：朴素实现按场景求交集，actual=[] 时 compared=0、diffs=0 → PASS（NO_ITEMS 假通过）',
      judge: (res, json) => {
        const ok = res.code === 1 && json?.verdict === 'FAIL' && json?.missingScenarios === 1;
        return {
          expected: 'exit 1 且 verdict=FAIL、missingScenarios=1',
          actual: 'exit ' + String(res.code) + ' / verdict=' + String(json?.verdict ?? '?') +
            ' / missingScenarios=' + String(json?.missingScenarios ?? '?'),
          ok,
        };
      },
    },
    {
      role: 'true-red',
      file: 'actual-diff.json',
      title: '同场景但页文本不同必须 FAIL（真红对照）',
      note: '真红：两边都有场景，逐项比较出现差异；正确实现必须 exit 1',
      judge: (res, json) => {
        const ok = res.code === 1 && json?.verdict === 'FAIL' && json?.missingScenarios === 0 &&
          typeof json?.totalItems === 'number' && json.totalItems > 0;
        return {
          expected: 'exit 1 且 verdict=FAIL、missingScenarios=0、totalItems>0',
          actual: 'exit ' + String(res.code) + ' / verdict=' + String(json?.verdict ?? '?') +
            ' / missingScenarios=' + String(json?.missingScenarios ?? '?') +
            ' / totalItems=' + String(json?.totalItems ?? '?'),
          ok,
        };
      },
    },
  ];
  for (const item of cases) {
    const actualPath = join(FIXTURES, 'fidelity', item.file);
    const naive = runNode([MUTANTS, 'no-items', golden, actualPath]);
    const res = runNode([CLI('verify-fidelity.ts'), '--golden', golden, '--actual', actualPath, '--json']);
    const json = parseJson(res.stdout);
    const verdict = item.judge(res, json);
    const naiveFooled = item.role !== 'fake-green' || naive.code === 0;
    record({
      group,
      role: item.role,
      title: item.title,
      impl,
      builtin: false,
      fixture: rel(actualPath),
      expected: verdict.expected,
      actual: verdict.actual,
      ok: verdict.ok && naiveFooled,
      mutation: mutationOf(naive, naive.code === 0),
      note: item.note + (naiveFooled ? '' : '；朴素实现没有被骗过（naive exit ' + String(naive.code) + '），fixture 需要重造'),
    });
  }
}

// ---------------------------------------------------------------------------
// 2) lint fail-open：cli/lint-arkts.ts
//    真实实现：parseErrors 按 "Error Message:" 行计数，rule 解析不到记 '?'（cli/lint-arkts.ts:175-219），
//              total>0 即 FAIL（:303-308），不依赖规则名是否命中。
//    朴素实现：只统计 (arkts-*) 命中（:161-167 countRules）→ 规则未命中就 0 违规 → PASS。
// ---------------------------------------------------------------------------
function makeLintSandbox(tmpRoot, logName) {
  const sandbox = join(tmpRoot, 'lint-' + logName.replace(/[^a-z0-9]/gi, ''));
  mkdirSync(join(sandbox, 'sdk', '26.0.0', 'ets'), { recursive: true });
  mkdirSync(join(sandbox, 'project'), { recursive: true });
  cpSync(join(FIXTURES, 'lint', 'hvigor'), join(sandbox, 'hvigor'), { recursive: true });
  return {
    args: [
      '--project', join(sandbox, 'project'),
      '--sdk', join(sandbox, 'sdk'),
      '--hvigor', join(sandbox, 'hvigor'),
      '--log', join(sandbox, 'lint.log'),
      '--json',
    ],
    logPath: join(FIXTURES, 'lint', logName),
  };
}

function checkLintFailOpen(tmpRoot) {
  const group = 'lint-fail-open';
  const impl = 'src/arkts/lint-arkts.ts:161-167,175-219,303-308（cli/lint-arkts.ts 是 wrapper）';
  const cases = [
    {
      role: 'fake-green',
      log: 'log-no-rule.txt',
      title: 'ArkTS 报错但规则名缺失（规则未命中）必须 FAIL，不能静默 0 违规',
      note: '假绿：日志没有 (arkts-*) 规则名，朴素实现 countRules=0 → PASS；真实实现按 Error Message 计数 → FAIL',
      judge: (res, json) => {
        const buckets = json === null || json.rules === undefined ? {} : json.rules;
        const ok = res.code === 1 && json?.pass === false && json?.arktsErrors === 1 &&
          Object.keys(buckets).length === 0;
        return {
          expected: 'exit 1 且 pass=false、arktsErrors=1（rules 桶为空也要 FAIL）',
          actual: 'exit ' + String(res.code) + ' / pass=' + String(json?.pass ?? '?') +
            ' / arktsErrors=' + String(json?.arktsErrors ?? '?') +
            ' / rules=' + JSON.stringify(buckets),
          ok,
        };
      },
    },
    {
      role: 'true-red',
      log: 'log-with-rule.txt',
      title: '带规则名的真实 ArkTS 违规必须 FAIL 且进规则桶（真红对照）',
      note: '真红：arkts-no-any-unknown 明确命中；正确实现必须 exit 1 且规则桶计数 1',
      judge: (res, json) => {
        const rules = json?.rules ?? {};
        const ok = res.code === 1 && json?.pass === false && json?.arktsErrors === 1 &&
          rules['arkts-no-any-unknown'] === 1;
        return {
          expected: 'exit 1 且 arktsErrors=1、rules["arkts-no-any-unknown"]=1',
          actual: 'exit ' + String(res.code) + ' / arktsErrors=' + String(json?.arktsErrors ?? '?') +
            ' / rules=' + JSON.stringify(rules),
          ok,
        };
      },
    },
  ];
  for (const item of cases) {
    const sandbox = makeLintSandbox(tmpRoot, item.log);
    const naive = runNode([MUTANTS, 'lint', sandbox.logPath]);
    const res = runNode([CLI('lint-arkts.ts'), ...sandbox.args], { SELF_CHECK_LINT_LOG: sandbox.logPath });
    const json = parseJson(res.stdout);
    const verdict = item.judge(res, json);
    const naiveFooled = item.role !== 'fake-green' || naive.code === 0;
    record({
      group,
      role: item.role,
      title: item.title,
      impl,
      builtin: false,
      fixture: rel(sandbox.logPath),
      expected: verdict.expected,
      actual: verdict.actual + (res.spawnError === null ? '' : '；spawn: ' + brief(res.spawnError)),
      ok: verdict.ok && naiveFooled,
      mutation: mutationOf(naive, naive.code === 0),
      note: item.note,
    });
  }
}

// ---------------------------------------------------------------------------
// 3) 未知 rule id 不进分桶（rule="?"）：本仓没有「unknown 桶 + 守恒」检查器（见 impl 说明），
//    故内建最小检查器 scripts/fixtures/self-check/bucket-guard.mjs 作为被测对象（builtin=true）。
//    真实分桶实现 src/arkts/lint-arkts.ts:161-167 的 countRules 会丢掉未知 rule（实测 rules={} 而
//    arktsErrors=1），本项就是把「未知 id 必须进 unknown 桶且各桶之和 == 总数」钉成契约。
// ---------------------------------------------------------------------------
function checkUnknownBucket() {
  const group = 'unknown-bucket';
  const impl = '内建 scripts/fixtures/self-check/bucket-guard.mjs（本仓无既有实现；真实分桶 src/arkts/lint-arkts.ts:161-167 会丢未知 rule）';
  const cases = [
    {
      role: 'fake-green',
      file: 'violations-fallback.json',
      title: 'rule="?" 必须进 unknown 桶且各桶之和等于总数（守恒）',
      note: '假绿：朴素实现只把 arkts-* 形态的 rule 进桶，未知/"? 静默丢弃，从不校验守恒 → PASS',
      judge: (res, json) => {
        const ok = res.code === 1 && json?.unknown === 2 && json?.conserved === true &&
          json?.sum === 2 && json?.total === 2 && json?.buckets?.unknown === 2;
        return {
          expected: 'exit 1 且 unknown=2、conserved=true、sum=total=2',
          actual: 'exit ' + String(res.code) + ' / unknown=' + String(json?.unknown ?? '?') +
            ' / sum=' + String(json?.sum ?? '?') + ' / total=' + String(json?.total ?? '?') +
            ' / conserved=' + String(json?.conserved ?? '?') +
            ' / buckets=' + JSON.stringify(json?.buckets ?? {}),
          ok,
        };
      },
    },
    {
      role: 'true-red',
      file: 'violations-total-mismatch.json',
      title: '各桶计数之和 != 总数必须 FAIL（守恒破坏）',
      note: '真红：只报 1 条 arkts-no-any-unknown 却声称总数 3；正确实现必须 exit 1、conserved=false',
      judge: (res, json) => {
        const ok = res.code === 1 && json?.conserved === false && json?.sum === 1 &&
          json?.total === 3 && json?.unknown === 0;
        return {
          expected: 'exit 1 且 conserved=false、sum=1、total=3',
          actual: 'exit ' + String(res.code) + ' / conserved=' + String(json?.conserved ?? '?') +
            ' / sum=' + String(json?.sum ?? '?') + ' / total=' + String(json?.total ?? '?') +
            ' / unknown=' + String(json?.unknown ?? '?'),
          ok,
        };
      },
    },
  ];
  for (const item of cases) {
    const inputPath = join(FIXTURES, 'bucket', item.file);
    const naive = runNode([MUTANTS, 'buckets', inputPath]);
    const res = runNode([BUCKET_GUARD, '--input', inputPath, '--json']);
    const json = parseJson(res.stdout);
    const verdict = item.judge(res, json);
    const naiveFooled = item.role !== 'fake-green' || naive.code === 0;
    record({
      group,
      role: item.role,
      title: item.title,
      impl,
      builtin: true,
      fixture: rel(inputPath),
      expected: verdict.expected,
      actual: verdict.actual,
      ok: verdict.ok && naiveFooled,
      mutation: mutationOf(naive, naive.code === 0),
      note: item.note,
    });
  }
}

// ---------------------------------------------------------------------------
// 4) 软链复制/递归扫描：cli/detect-stack.ts
//    真实实现：lstatSync + isSymbolicLink() → 记 excluded[] 的 reason=symlink-skipped（:844-853），
//              绝不跟随链接当成普通文件。
//    朴素实现：statSync 跟随软链，把链接目标当普通 .kt 复制/统计，报告里没有 symlink-skipped。
//    fixture：仓库里只放普通文件，软链在临时目录里现造（避免入库软链在非 POSIX 检出时失真）。
// ---------------------------------------------------------------------------
function makeSymlinkScope(tmpRoot, name, linkName, linkTarget) {
  const dir = join(tmpRoot, 'symlink-' + name);
  cpSync(join(FIXTURES, 'symlink', 'scope'), dir, { recursive: true });
  symlinkSync(linkTarget, join(dir, 'app', 'src', 'main', 'java', 'x', linkName));
  return dir;
}

function checkSymlinkCopy(tmpRoot) {
  const group = 'symlink-copy';
  const impl = 'src/inventory/detect-stack.ts:844-853（cli/detect-stack.ts 是 wrapper）';
  const outside = join(tmpRoot, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'Secret.kt'), 'package outside\n\nclass Secret { fun leak(): Int = 42 }\n', 'utf8');
  const cases = [
    {
      role: 'fake-green',
      name: 'in-root',
      linkName: 'Link.kt',
      linkTarget: 'Real.kt',
      title: '目录内软链必须被检出（symlink-skipped），不能跟随后当成普通 .kt',
      note: '假绿：朴素实现 statSync 跟随软链，把 Link.kt 当正常源码（2 个 .kt，无异常）→ PASS',
      fixtureNote: 'in-root 别名软链（Link.kt -> Real.kt）',
    },
    {
      role: 'true-red',
      name: 'escape',
      linkName: 'Escaped.kt',
      linkTarget: join(outside, 'Secret.kt'),
      title: '指向根目录外的软链必须被检出/拒绝（真红对照）',
      note: '真红：软链指向 --root 之外的文件，跟随会把工程外内容读进闭包/统计；正确实现必须标 symlink-skipped',
      fixtureNote: '越界软链（Escaped.kt -> <tmp>/outside/Secret.kt）',
    },
  ];
  for (const item of cases) {
    const scope = makeSymlinkScope(tmpRoot, item.name, item.linkName, item.linkTarget);
    const linkRel = 'app/src/main/java/x/' + item.linkName;
    const naive = runNode([MUTANTS, 'symlink', scope]);
    const res = runNode([CLI('detect-stack.ts'), '--root', scope, '--json']);
    const json = parseJson(res.stdout);
    const excluded = Array.isArray(json?.scope?.excluded) ? json.scope.excluded : [];
    const hit = excluded.find((row) => row.path === linkRel && row.reason === 'symlink-skipped');
    const expected = 'excluded[] 出现 ' + linkRel + '（reason=symlink-skipped），不得跟随复制';
    const actual = hit === undefined
      ? 'exit ' + String(res.code) + ' / excluded 无 ' + linkRel + ' / excluded=' +
        JSON.stringify(excluded.filter((row) => row.path.includes('x/')).slice(0, 3))
      : 'exit ' + String(res.code) + ' / excluded 命中 ' + linkRel + '（reason=symlink-skipped）';
    const naiveFooled = item.role !== 'fake-green' || naive.code === 0;
    record({
      group,
      role: item.role,
      title: item.title,
      impl,
      builtin: false,
      fixture: item.fixtureNote,
      expected,
      actual,
      ok: hit !== undefined && naiveFooled,
      mutation: mutationOf(naive, naive.code === 0),
      note: item.note + '；同类缺口已于 2026-11-28 修复：scripts/stage-case.mjs 的 walkTs 改 lstatSync 分类，指向文件的软链按目标内容复制并记 symlinks[]，目录软链/断链/非普通文件进 excluded[]（reason 精确），不再静默跳过；本项被测对象仍是 detect-stack 的扫描侧口径',
    });
  }
}

// ---------------------------------------------------------------------------
// 5) 闭包预置桩（stub）：cli/extract-closure.ts
//    真实实现：--stub-large 命中时写 stubs[]（mode=type-stub / manual）并置 row.stubbed，
//              type-stub 计入 stubSavedLines、effectiveIncludeLoc 相应变短（:1907-1947）——
//              桩被「标出」，不会被当成完整已解析文件。
//    朴素实现：把所有 include 文件计为已解析，没有桩概念（stubs=0）。
//    注：extract-closure 契约是「unresolved 非空仍 exit 0，但一定报告」，故判据取报告字段而非退出码。
// ---------------------------------------------------------------------------
function checkClosureStub() {
  const group = 'closure-stub';
  const impl = 'src/closure/extract-closure.ts:1907-1947（报告字段 stubs[].mode / stubSavedLines；cli/extract-closure.ts 是 wrapper）';
  const cases = [
    {
      role: 'fake-green',
      dir: 'type-only',
      title: '大文件仅被类型引用 → 必须标成 type-stub，不能混进「已解析」',
      note: '假绿：朴素实现把 Big.kt 当完整 include 已解析（stubs=0），看起来闭包全绿',
      judge: (json) => {
        const stubs = Array.isArray(json?.stubs) ? json.stubs : [];
        const first = stubs[0];
        const ok = stubs.length === 1 && first?.mode === 'type-stub' &&
          first?.file === 'src/main/java/y/Big.kt' && typeof json?.stubSavedLines === 'number' &&
          json.stubSavedLines > 0;
        return {
          expected: 'stubs[0].mode=type-stub（Big.kt）、stubSavedLines>0',
          actual: 'stubs=' + stubs.length + ' / mode=' + String(first?.mode ?? '?') +
            ' / file=' + String(first?.file ?? '?') + ' / stubSavedLines=' + String(json?.stubSavedLines ?? '?'),
          ok,
        };
      },
    },
    {
      role: 'true-red',
      dir: 'manual',
      title: '引用含非类型声明 → 必须标成 manual 桩（保留整文件），不能静默当已解析',
      note: '真红：Big 是 class（非安全声明），不能自动桩化；正确实现必须给 mode=manual、stubLoc=null',
      judge: (json) => {
        const stubs = Array.isArray(json?.stubs) ? json.stubs : [];
        const first = stubs[0];
        const ok = stubs.length === 1 && first?.mode === 'manual' && first?.stubLoc === null;
        return {
          expected: 'stubs[0].mode=manual、stubLoc=null',
          actual: 'stubs=' + stubs.length + ' / mode=' + String(first?.mode ?? '?') +
            ' / stubLoc=' + JSON.stringify(first?.stubLoc ?? null),
          ok,
        };
      },
    },
  ];
  for (const item of cases) {
    const root = join(FIXTURES, 'closure', item.dir);
    const entry = join(root, 'src', 'main', 'java', 'x', 'Entry.kt');
    const naive = runNode([MUTANTS, 'stub', root, entry, '10']);
    const res = runNode([CLI('extract-closure.ts'), '--root', root, '--entry', 'src/main/java/x/Entry.kt',
      '--stub-large', '10', '--json']);
    const json = parseJson(res.stdout);
    const verdict = item.judge(json);
    const naiveFooled = item.role !== 'fake-green' || naive.code === 0;
    record({
      group,
      role: item.role,
      title: item.title,
      impl,
      builtin: false,
      fixture: rel(root),
      expected: verdict.expected,
      actual: verdict.actual + ' / exit ' + String(res.code),
      ok: verdict.ok && naiveFooled,
      mutation: mutationOf(naive, naive.code === 0),
      note: item.note + '；判据取报告字段：该命令对桩/未解析不改退出码',
    });
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
let jsonMode = false;
for (const arg of argv) {
  if (arg === '--json') {
    jsonMode = true;
    continue;
  }
  if (arg === '--help' || arg === '-h') {
    process.stdout.write(USAGE + '\n');
    process.exit(0);
  }
  failUsage('未知参数：' + arg);
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'apk2hap-selfcheck-'));
try {
  checkNoItems();
  checkLintFailOpen(tmpRoot);
  checkUnknownBucket();
  checkSymlinkCopy(tmpRoot);
  checkClosureStub();
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}

const failCount = items.filter((item) => !item.ok).length;
const payload = {
  tool: 'self-check',
  version: 1,
  ok: failCount === 0,
  failCount,
  total: items.length,
  items,
};

if (jsonMode) {
  process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
} else {
  const lines = [];
  lines.push('self-check（假绿自检）：5 类 fail-open × 假绿/真红 = ' + items.length + ' 项断言');
  for (const item of items) {
    const tag = item.ok ? 'PASS' : 'FAIL';
    const where = item.builtin ? '内建' : item.impl.split(/[（(]/)[0].trim();
    lines.push(tag + '  ' + item.id + '  [' + where + ']  ' + item.actual);
    if (!item.ok) {
      lines.push('      期望：' + item.expected);
      lines.push('      说明：' + item.note);
    }
    if (item.mutation.naiveVerdict === 'green') {
      lines.push('      变异证据：朴素实现 exit ' + String(item.mutation.naiveExitCode) + '（绿）→ 假绿 fixture 有效');
    }
  }
  lines.push('');
  lines.push('self-check：' + (items.length - failCount) + '/' + items.length + ' PASS，failCount=' + failCount);
  lines.push('结论：' + (failCount === 0
    ? '5 类 fail-open 的假绿输入都被真实检查器判红，且假绿 fixture 确实能骗过朴素实现'
    : '有 ' + failCount + ' 项没拦住（见上面 FAIL 的期望/说明）'));
  process.stdout.write(lines.join('\n') + '\n');
}

process.exitCode = failCount === 0 ? 0 : 1;
