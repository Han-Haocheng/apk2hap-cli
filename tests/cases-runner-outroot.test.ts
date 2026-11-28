import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * runner 模式的 --out-root 契约（T-20261128170838）：
 * - 两个 case runner 支持 --out-root <dir>：产物写 <dir>/out/<case>，缺省仍是仓库根（开发直跑行为不变）；
 * - 传给子进程的 out/ 路径一律绝对路径，不依赖子进程 cwd 解析字面量 out/…；
 * - cli/case.ts 的 runner 分支把调用者 cwd 当 out-root，并按同一基准读回 evidence。
 * 断言以真跑为准：产物落在 <tmp> 下，且包根 out/ 不新增文件。
 */

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const JS_TS_RUNNER = join(repoRoot, 'cases', 'js-ts', 'run.mjs');
const YOGA_STAGE = join(repoRoot, 'cases', 'js-ts-yoga', 'stage.mjs');
const YOGA_REPLAY = join(repoRoot, 'cases', 'js-ts-yoga', 'replay.mjs');
const CASE_CLI = join(repoRoot, 'cli', 'case.ts');
const PACKAGE_JS_TS_OUT = join(repoRoot, 'out', 'js-ts');
const PACKAGE_YOGA_OUT = join(repoRoot, 'out', 'js-ts-yoga');

/** 上游源码不入库：与 run.mjs 的候选一致，缺一个就 SKIP。 */
const JS_TS_SOURCES = [
  '/mnt/d/Project/legado-with-MD3/.refs/js-ts/src/utils/chapterProgress.ts',
  '/mnt/d/Project/legado-with-MD3/modules/web/src/utils/chapterProgress.ts',
];
const YOGA_SOURCE = '/mnt/d/Project/dsh-TUI/src/native-ts/yoga-layout';

function hasJsTsSource() {
  return JS_TS_SOURCES.some((path) => existsSync(path));
}

function makeTmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-outroot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 递归列相对文件路径（正斜杠）：只比路径集合，避开并发用例改写同一文件的 mtime。 */
function listFiles(root) {
  const found = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(relative(root, full).split(sep).join('/'));
    }
  };
  walk(root);
  return found.sort();
}

function createdFiles(root, before) {
  return listFiles(root).filter((path) => !before.includes(path));
}

function spawnNode(argv, cwd) {
  const res = spawnSync(process.execPath, argv, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

test('js-ts runner --out-root：产物落 <tmp>/out/js-ts，包根 out/ 不新增', (t) => {
  if (!hasJsTsSource()) {
    t.skip('缺少 js-ts 上游 source');
    return;
  }
  const tmp = makeTmp(t);
  const before = listFiles(PACKAGE_JS_TS_OUT);
  const res = spawnNode([JS_TS_RUNNER, '--stage', 'g1', '--json', '--out-root', tmp], tmp);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const evidence = JSON.parse(res.stdout);
  assert.equal(evidence.pass, true);
  assert.equal(evidence.gates[0].status, 'PASS');
  // 产物确实写进 out-root（子进程 cwd 仍是仓库根，能落这里只可能是因为跑的是绝对路径）
  assert.ok(existsSync(join(tmp, 'out', 'js-ts', 'golden', 'golden.json')), 'golden 应落 <out-root>/out/js-ts');
  assert.ok(existsSync(join(tmp, 'out', 'js-ts', 'closure.json')), 'closure.json 应落 <out-root>/out/js-ts');
  assert.ok(existsSync(join(tmp, 'out', 'js-ts', 'closure', 'src', 'utils', 'chapterProgress.ts')), 'closure 副本应落 out-root');
  assert.ok(existsSync(join(tmp, 'out', 'js-ts', 'evidence.json')), 'evidence 应落 <out-root>/out/js-ts');
  // 展示路径以 out-root 为基准：与默认直跑同一串，不出现 <tmp> 绝对路径
  assert.equal(evidence.gates[0].metrics.goldenPath, 'out/js-ts/golden/golden.json');
  // 包根 out/js-ts 不新增任何文件；也不写另一个 case 的目录
  assert.deepEqual(createdFiles(PACKAGE_JS_TS_OUT, before), []);
  assert.equal(existsSync(join(tmp, 'out', 'js-ts-yoga')), false);
});

test('js-ts runner 缺省 out-root：产物仍落包根（开发直跑行为不变）', (t) => {
  if (!hasJsTsSource()) {
    t.skip('缺少 js-ts 上游 source');
    return;
  }
  const tmp = makeTmp(t);
  // cwd 故意换成临时目录：缺省产物根与 cwd 无关，仍是包根
  const res = spawnNode([JS_TS_RUNNER, '--stage', 'g1', '--json'], tmp);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(JSON.parse(res.stdout).pass, true);
  assert.ok(existsSync(join(PACKAGE_JS_TS_OUT, 'golden', 'golden.json')), '缺省应写包根 out/js-ts');
  assert.equal(existsSync(join(tmp, 'out')), false, '缺省不应往调用者 cwd 写产物');
});

test('cli/case.ts runner 模式：--out-root = 调用者 cwd，evidence 落 cwd', (t) => {
  if (!hasJsTsSource()) {
    t.skip('缺少 js-ts 上游 source');
    return;
  }
  const tmp = makeTmp(t);
  const before = listFiles(PACKAGE_JS_TS_OUT);
  const res = spawnNode([CASE_CLI, '--case', 'js-ts', '--stage', 'g1', '--json'], tmp);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.pass, true);
  const g1 = report.stages.find((stage) => stage.name === 'g1');
  assert.ok(g1, '报告里应有 g1');
  assert.equal(g1.status, 'PASS');
  // 展示路径相对调用者 cwd
  assert.equal(g1.reportPath, 'out/js-ts/evidence.json');
  assert.equal(g1.logPath, 'out/logs/case-js-ts-g1.log');
  // 真凭据：runner 子进程 cwd 仍是包根，只有收到 --out-root 才可能把 evidence 写进这里
  const evidencePath = join(tmp, 'out', 'js-ts', 'evidence.json');
  assert.ok(existsSync(evidencePath), 'evidence 应落调用者 cwd：' + evidencePath);
  assert.equal(JSON.parse(readFileSync(evidencePath, 'utf8')).case, 'js-ts-chapter-progress');
  assert.ok(existsSync(join(tmp, 'out', 'logs', 'case-js-ts-g1.log')), '日志应落调用者 cwd');
  assert.deepEqual(createdFiles(PACKAGE_JS_TS_OUT, before), []);
});

test('yoga stage/replay --out-root：staged、stage.json 与重放入口都走 out-root', (t) => {
  if (!existsSync(YOGA_SOURCE)) {
    t.skip('缺少 yoga 上游 source：' + YOGA_SOURCE);
    return;
  }
  const tmp = makeTmp(t);
  const before = listFiles(PACKAGE_YOGA_OUT);
  const staged = spawnNode([YOGA_STAGE, '--out-root', tmp, '--json'], tmp);
  assert.equal(staged.code, 0, staged.stderr);
  const outDir = join(tmp, 'out', 'js-ts-yoga');
  assert.ok(existsSync(join(outDir, 'src', 'yoga', 'index.ts')), 'staged index.ts 应落 out-root');
  assert.ok(existsSync(join(outDir, 'src', 'yoga', 'enums.ts')), 'staged enums.ts 应落 out-root');
  assert.ok(existsSync(join(outDir, 'stage.json')), 'stage.json 应落 out-root');
  // --check 也必须按同一 out-root 找 manifest 与 staged 文件
  const checked = spawnNode([YOGA_STAGE, '--check', '--out-root', tmp, '--json'], tmp);
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
  assert.equal(JSON.parse(checked.stdout).ok, true);
  // replay 从 <out-root>/out/js-ts-yoga/src/yoga/index.ts 取入口
  const replay = spawnNode([YOGA_REPLAY, '--out-root', tmp], tmp);
  assert.equal(replay.code, 0, replay.stderr);
  const actual = JSON.parse(replay.stdout);
  assert.equal(Array.isArray(actual), true);
  assert.equal(actual.length, 4, 'yoga 场景应为 4 组');
  assert.deepEqual(createdFiles(PACKAGE_YOGA_OUT, before), []);
});
