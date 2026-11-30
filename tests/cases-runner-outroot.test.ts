import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliCandidates, cliScript } from '../cases/_shared/tool-script.mjs';

/**
 * runner 模式的 --out-root 契约（T-20261128170838）：
 * - 两个 case runner 支持 --out-root <dir>：产物写 <dir>/out/<case>，缺省仍是仓库根（开发直跑行为不变）；
 * - 传给子进程的 out/ 路径一律绝对路径，不依赖子进程 cwd 解析字面量 out/…；
 * - cli/case.ts 的 runner 分支把调用者 cwd 当 out-root，并按同一基准读回 evidence。
 * 断言以真跑为准：产物落在 <tmp> 下，且包根 out/ 不新增文件。
 * 安装形态用例的 dist 也在用例内用 build-dist --out 现构建，不读仓内 dist/（并发重建会拿到半成品）。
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

function spawnNode(argv, cwd, extraEnv) {
  const env = extraEnv === undefined ? process.env : Object.assign({}, process.env, extraEnv);
  const res = spawnSync(process.execPath, argv, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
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
  // 子进程 cwd = out-root：gen-golden 的默认日志 out/logs/gen-golden.log 也必须落这里，而不是包根
  assert.ok(existsSync(join(tmp, 'out', 'logs', 'gen-golden.log')), '子进程默认日志应落 <out-root>/out/logs');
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

test('cliScript：源码树命中 cli/*.ts，安装形态（只有 dist/）命中 dist/cli/*.js', (t) => {
  // 源码树：本仓 cli/ 在，命中 .ts
  assert.equal(cliScript('gen-golden'), join(repoRoot, 'cli', 'gen-golden.ts'));
  // 安装形态：没有 cli/、只有 dist/cli/ —— 临时树模拟
  const tmp = makeTmp(t);
  mkdirSync(join(tmp, 'dist', 'cli'), { recursive: true });
  writeFileSync(join(tmp, 'dist', 'cli', 'gen-golden.js'), '// install-form stub\n');
  const resolved = cliScript('gen-golden', tmp);
  assert.equal(resolved, join(tmp, 'dist', 'cli', 'gen-golden.js'));
  assert.equal(existsSync(resolved), true);
  assert.deepEqual(cliCandidates('gen-golden', tmp), [
    join(tmp, 'cli', 'gen-golden.ts'),
    join(tmp, 'dist', 'cli', 'gen-golden.js'),
  ]);
});

test('cliScript：两个候选都不存在 → fail-closed 报错含两候选与安装形态提示', (t) => {
  const tmp = makeTmp(t);
  assert.throws(
    () => cliScript('no-such-tool', tmp),
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /cli[\\/]no-such-tool\.ts/);
      assert.match(message, /dist[\\/]cli[\\/]no-such-tool\.js/);
      assert.match(message, /安装形态只发 dist\//);
      return true;
    },
  );
});

/**
 * 安装形态用例自带上游（issue #49）：合成一份 9 行 chapterProgress 夹具当 refs 根，
 * 与 g1 的闭包口径（1 文件 / 9 行）一致。用例不再依赖作者机器路径或 .refs，
 * 因此在 CI / 别人机器上也会真正跑到断言，而不是 skip。
 */
const SYNTHETIC_SOURCE = [
  '/** 合成夹具（issue #49）：上游由用例自带，不读作者机器路径。 */',
  'export const paragraphAtPosition = (',
  '  paragraphs: ReadonlyArray<{ start: number; endExclusive: number }>,',
  '  position: number,',
  '): number => {',
  '  let hit = -1',
  '  for (let i = 0; i < paragraphs.length; i += 1) if (paragraphs[i].endExclusive > position) { hit = i; break }',
  '  return hit >= 0 ? hit : paragraphs.length - 1',
  '}',
  '',
].join('\n');

/** 在临时树里造 refs 根：<root>/refs/js-ts/src/utils/chapterProgress.ts（run.mjs 的候选位置）。 */
function putSyntheticRefs(root) {
  const refs = join(root, 'refs');
  const utilsDir = join(refs, 'js-ts', 'src', 'utils');
  mkdirSync(utilsDir, { recursive: true });
  const source = join(utilsDir, 'chapterProgress.ts');
  writeFileSync(source, SYNTHETIC_SOURCE);
  return { refs, source };
}

test('安装形态模拟：只带 dist/ + cases/ 的临时树里 runner g1 仍 PASS（上游由夹具自带）', (t) => {
  const tree = makeTmp(t);
  const pkg = join(tree, 'pkg');
  // 输入自给自足：本次用 --out 构建一份临时 dist，不读仓内 dist/。
  // 仓内 dist/ 会被 tests/dist-build.test.ts 并发重建，「先删再重建」期间复制它就会拿到半成品
  // （全量跑 2/7 随机红的真因），所以这里自己构建，也不再对 <repo>/dist 做前置判断。
  const built = join(tree, 'built-dist');
  const buildRes = spawnNode([join(repoRoot, 'scripts', 'build-dist.mjs'), '--out', built], repoRoot);
  assert.equal(buildRes.code, 0, '构建临时 dist 失败：' + (buildRes.stderr || buildRes.stdout));
  assert.ok(existsSync(join(built, 'cli', 'gen-golden.js')), '临时 dist 应含 cli/gen-golden.js');
  // 按 package.json 的 files 复制（与 npm pack 同口径：cases/ rules/ templates/ adapters/ skills/ bin/），
  // dist/ 用上面这份临时构建产物，不复制仓内 dist/。
  mkdirSync(pkg, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  for (const entry of manifest.files) {
    if (String(entry).replace(/\/$/, '') === 'dist') continue;
    const from = join(repoRoot, entry);
    if (existsSync(from)) cpSync(from, join(pkg, entry), { recursive: true });
  }
  cpSync(built, join(pkg, 'dist'), { recursive: true });
  // npm 安装形态一定带 package.json（harmonySupportRole 是安装形态认「包根」的标记）
  cpSync(join(repoRoot, 'package.json'), join(pkg, 'package.json'));
  const cwd = join(tree, 'cwd');
  mkdirSync(cwd, { recursive: true });
  // 上游自给自足（issue #49）：夹具就在本用例的临时树里，绝不读 .refs 或作者机器路径。
  const fixture = putSyntheticRefs(tree);
  assert.ok(existsSync(fixture.source), '合成 refs 夹具应已就位：' + fixture.source);
  // 安装形态没有 cli/：runner 内部的 gen-golden / extract-closure 只能走 dist/cli/*.js
  assert.equal(existsSync(join(pkg, 'cli')), false);
  const res = spawnNode([join(pkg, 'cases', 'js-ts', 'run.mjs'), '--stage', 'g1', '--json', '--out-root', cwd], cwd, { ARKTS_PORT_CASE_REFS: fixture.refs });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const evidence = JSON.parse(res.stdout);
  assert.equal(evidence.skipped, undefined, '不得走「上游缺失 → skip」分支：' + res.stdout);
  assert.equal(evidence.pass, true);
  // 分支自证（issue #49）：这行会出现在 TAP 输出里，证明真的跑了 gate 而不是 skip 返回
  t.diagnostic('runner 分支：pass=' + String(evidence.pass) + ' skipped=' + String(evidence.skipped) +
    ' refs=' + fixture.refs + ' gates=' + evidence.gates.map((gate) => gate.gate + ':' + gate.status).join(','));
  assert.ok(existsSync(join(cwd, 'out', 'js-ts', 'golden', 'golden.json')), '产物应落 <out-root>/out/js-ts');
  const closureCopy = join(cwd, 'out', 'js-ts', 'closure', 'src', 'utils', 'chapterProgress.ts');
  assert.equal(existsSync(closureCopy), true);
  // 闭包内容必须就是本用例的合成夹具：这证明上游解析走的是 refs 夹具，而不是什么作者机器目录
  assert.equal(readFileSync(closureCopy, 'utf8'), SYNTHETIC_SOURCE, '闭包必须来自用例自带夹具');
  // 门禁口径：安装包根连 out/ 都不应出现（不是「没新增文件」）
  assert.equal(existsSync(join(pkg, 'out')), false, '安装包根不应出现 out/：' + join(pkg, 'out'));
});
