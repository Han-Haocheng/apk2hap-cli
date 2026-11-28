/**
 * 路径解析契约：工具内路径 vs 用户输入。
 *
 * 背景（T-20261128160318-02）：src/orchestration/case.ts 曾把 case.json 里的「工具数据」
 * （upstream.paths、产物目录）按 process.cwd() 解析，导致同一条 case 换个 cwd 判定就变
 * （同一个 sandbox：cwd=包根 PASS / cwd=/tmp → 上游缺失 SKIP exit 3）。
 * 这里把契约钉死：
 *   1) case 判定与产物不受 cwd 影响（两个 cwd 结果逐字段一致）；
 *   2) --case 的 id 与前缀形式在任意 cwd 都能发现；
 *   3) codeRoot() 不依赖 env / cwd，从模块位置上溯即可定位本仓；
 *   4) 定位失败时报错必须列出全部尝试路径并点名 APK2HAP_CODE_ROOT。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { codeRoot, locateCodeRoot } from '../src/repo-root.ts';
import { isToolScriptPath, resolveToolScript } from '../src/tool-script.ts';

interface TestHooks {
  after(fn: () => void): void;
}

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRootModule = join(repoRoot, 'src', 'repo-root.ts');

interface Stage {
  name: string;
  status: string;
  exitCode: number | null;
  summary: string;
  logPath: string;
  metrics?: Record<string, unknown>;
}

interface Report {
  case: string;
  pass: boolean;
  counts: { pass: number; warn: number; fail: number; skip: number };
  stages: Stage[];
  reportPath: string;
}

const baseEnv: NodeJS.ProcessEnv = Object.assign({}, process.env);
delete baseEnv.APK2HAP_CODE_ROOT;
delete baseEnv.APK2HAP_PROJECT_ROOT;

function madeTmp(t: TestHooks, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** 假 CLI：像 cli/adapt-arkts.ts 那样把产物写到「工具内相对路径」out/case/<id>/ets 下。 */
const FAKE_EMIT = [
  "import { mkdirSync, writeFileSync } from 'node:fs';",
  "const argv = process.argv.slice(2);",
  "const out = argv[argv.indexOf('--out') + 1];",
  "mkdirSync(out, { recursive: true });",
  "writeFileSync(out + '/Probe.ets', 'export const PROBE = 1;' + String.fromCharCode(10));",
  "console.log(JSON.stringify({ files: 1, pass: true }));",
  '',
].join('\n');

/** 假校验器：像 cli/diff-gate.ts 那样直接按 out/case/<id>/ets 读产物，缺了就失败。 */
const FAKE_CHECK = [
  "import { existsSync, readFileSync } from 'node:fs';",
  "const argv = process.argv.slice(2);",
  "const target = argv[argv.indexOf('--in') + 1] + '/Probe.ets';",
  "if (!existsSync(target)) { console.error('产物缺失：' + target); process.exit(1); }",
  "if (!readFileSync(target, 'utf8').includes('PROBE')) { console.error('产物内容不符'); process.exit(1); }",
  "console.log(JSON.stringify({ probe: true }));",
  '',
].join('\n');

/**
 * 独立 sandbox：拷贝 case.ts 与它依赖的 src 文件，自带 package.json / cli/ / src/ / cases/，
 * 于是 repo-root 从模块位置上溯就认这个 sandbox 为代码包根（与真实检出同形）。
 */
function makeSandbox(t: TestHooks): string {
  const root = madeTmp(t, 'apk2hap-case-paths-');
  put(join(root, 'package.json'), JSON.stringify({ name: 'case-paths-sandbox', type: 'module' }));
  for (const rel of ['cli/case.ts', 'src/orchestration/case.ts', 'src/repo-root.ts', 'src/tool-script.ts', 'src/exit-codes.ts']) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    cpSync(join(repoRoot, rel), join(root, rel));
  }
  put(join(root, 'fixtures', 'fake-emit.mjs'), FAKE_EMIT);
  put(join(root, 'fixtures', 'fake-check.mjs'), FAKE_CHECK);
  put(join(root, 'fixtures', 'upstream', 'Upstream.kt'), 'class Upstream\n');
  put(join(root, 'cases', 'cwd-demo', 'case.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'cwd-demo',
    title: 'cwd 无关 fixture（上游路径为工具数据、产物为工具内路径）',
    lang: 'jvm',
    mode: 'stages',
    upstream: { paths: ['fixtures/upstream'] },
    stages: [
      { name: 'emit', title: '写产物', argv: ['node', 'fixtures/fake-emit.mjs', '--out', 'out/case/cwd-demo/ets'], stdoutFile: 'out/case/cwd-demo/actual.json', optional: false },
      { name: 'check', title: '读产物', argv: ['node', 'fixtures/fake-check.mjs', '--in', 'out/case/cwd-demo/ets'], optional: false },
    ],
  }, null, 2) + '\n');
  return root;
}

function runCase(root: string, cwd: string, args: string[]): { code: number | null; report: Report; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [join(root, 'cli', 'case.ts'), ...args], { cwd, encoding: 'utf8', env: baseEnv });
  const stdout = res.stdout ?? '';
  let report: Report;
  try {
    report = JSON.parse(stdout) as Report;
  } catch {
    throw new Error('报告无法解析：cwd=' + cwd + ' rc=' + String(res.status) + '\nstdout=' + stdout.slice(0, 400) + '\nstderr=' + (res.stderr ?? '').slice(0, 400));
  }
  return { code: res.status, report, stdout, stderr: res.stderr ?? '' };
}

const PRODUCED = join('out', 'case', 'cwd-demo', 'ets', 'Probe.ets');

test('cwd 无关：两个不同的 cwd 下判定与产物逐字段一致', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');
  // --report 特意用「相对」路径：传绝对路径时两个 cwd 下 report.reportPath 按构造必然相同，
  // 断言就退化成恒真。这里要守的真实性质是：报告里的展示路径（logPath / reportPath）在两个 cwd 下
  // 都是相对形态、指向同一相对位置，而不是一个相对、另一个退化成绝对路径；并且报告文件真的
  // 落在各自 cwd 的同一相对位置上。
  const reportRel = join('out', 'case-report.json');
  const reportFileAt = (cwd: string) => join(cwd, reportRel);

  const fromRoot = runCase(root, root, ['--case', 'cwd-demo', '--json', '--report', reportRel]);
  assert.equal(fromRoot.code, 0, fromRoot.stdout + fromRoot.stderr);
  const producedAtRoot = readFileSync(join(root, PRODUCED), 'utf8');
  assert.equal(fromRoot.report.reportPath, reportRel, '--report 相对路径按相对形态展示');
  assert.ok(existsSync(reportFileAt(root)), '报告应落在 cwd 下的相对位置：' + reportFileAt(root));

  // 换 cwd 前把包根下的产物整块删掉：产物本来就该跟 cwd 走，第二个 cwd 不该再往包根写
  rmSync(join(root, 'out'), { recursive: true, force: true });
  assert.equal(existsSync(join(root, 'out')), false, '清场后包根不应有 out/');

  const fromElsewhere = runCase(root, elsewhere, ['--case', 'cwd-demo', '--json', '--report', reportRel]);
  assert.equal(fromElsewhere.code, 0, fromElsewhere.stdout + fromElsewhere.stderr);
  assert.ok(existsSync(reportFileAt(elsewhere)), '另一个 cwd 下报告也要落在同一相对位置：' + reportFileAt(elsewhere));

  assert.equal(fromElsewhere.report.pass, fromRoot.report.pass, '判定必须一致');
  assert.deepEqual(fromElsewhere.report.counts, fromRoot.report.counts);
  assert.deepEqual(
    fromElsewhere.report.stages.map((stage) => [stage.name, stage.status, stage.exitCode, stage.logPath]),
    fromRoot.report.stages.map((stage) => [stage.name, stage.status, stage.exitCode, stage.logPath]),
    'stage 判定与日志路径必须一致',
  );
  // logPath 指向代码包根下的工具内产物：两个 cwd 都必须展示成相对形态
  //（修前外部 cwd 下会退化成 /mnt/... 绝对路径，这条断言即为此设）
  for (const stage of [...fromRoot.report.stages, ...fromElsewhere.report.stages]) {
    assert.equal(isAbsolute(stage.logPath), false, 'logPath 不应退化成绝对路径：' + stage.logPath);
    assert.ok(stage.logPath.startsWith(join('out', 'logs')), 'logPath 应是代码包根相对路径：' + stage.logPath);
  }
  assert.equal(fromElsewhere.report.reportPath, reportRel, '两个 cwd 下 --report 展示形态一致（相对）');
  const strip = (report: Report) => JSON.stringify({
    pass: report.pass,
    counts: report.counts,
    reportPath: report.reportPath,
    stages: report.stages.map((stage) => [stage.name, stage.status, stage.exitCode, stage.logPath]),
  });
  assert.equal(strip(fromElsewhere.report), strip(fromRoot.report), '两次运行的报告除 durationMs 外应逐字段一致');
  // 产物一律落「本次调用的 cwd」，不再是代码包根
  assert.equal(readFileSync(join(elsewhere, PRODUCED), 'utf8'), producedAtRoot, '另一个 cwd 下产物内容必须一致');
  assert.ok(existsSync(join(elsewhere, 'out', 'case', 'cwd-demo', 'actual.json')), 'stdoutFile 必须落在 cwd 下');
  assert.equal(existsSync(join(root, 'out')), false, '外部 cwd 跑完也不应往包根写 out/');
  for (const stage of fromElsewhere.report.stages) {
    assert.ok(existsSync(join(elsewhere, stage.logPath)), '日志应按 cwd 可解析：' + stage.logPath);
  }
});

test('--case 的 id 与前缀形式在任意 cwd 都能发现', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');
  for (const value of ['cwd-demo', 'cases/cwd-demo']) {
    const res = runCase(root, elsewhere, ['--case', value, '--json']);
    assert.equal(res.code, 0, value + '：' + res.stdout + res.stderr);
    assert.deepEqual(res.report.stages.map((stage) => stage.name), ['emit', 'check']);
  }
});

test('codeRoot()：无 env、任意 cwd 也从模块位置上溯定位本仓', (t) => {
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');
  const script = 'import { codeRoot } from ' + JSON.stringify(repoRootModule) + '; process.stdout.write(codeRoot());';
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: elsewhere, encoding: 'utf8', env: baseEnv });
  assert.equal(res.status, 0, String(res.stderr));
  assert.equal((res.stdout ?? '').trim(), repoRoot, '应定位到本仓代码包根：' + repoRoot);
  assert.equal(process.env.APK2HAP_CODE_ROOT, undefined, '本用例依赖「无 env」前提');
  assert.equal(locateCodeRoot(repoRoot), repoRoot, '同一包根再上溯应幂等');
});

test('不可发现时报错：列出全部尝试路径并点名 APK2HAP_CODE_ROOT', (t) => {
  const base = madeTmp(t, 'apk2hap-nowhere-');
  const nested = join(base, 'a', 'b');
  mkdirSync(nested, { recursive: true });
  let message = '';
  try {
    locateCodeRoot(nested);
    assert.fail('没有 package.json 时不应返回包根');
  } catch (error) {
    message = String((error as Error).message);
  }
  assert.match(message, /已尝试：/, '报错要列出尝试路径');
  assert.match(message, /APK2HAP_CODE_ROOT/, '报错要点名 env');
  for (const tried of [nested, join(base, 'a'), base]) {
    assert.ok(message.includes(tried), '尝试路径应包含 ' + tried);
  }
});

test('APK2HAP_CODE_ROOT 指向非包根：报错点名 env、路径与「已尝试」清单（override 只有单一候选）', (t) => {
  const bogus = madeTmp(t, 'apk2hap-bogus-root-');
  const script = 'import { codeRoot } from ' + JSON.stringify(repoRootModule) + '; process.stdout.write(codeRoot());';
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: bogus, encoding: 'utf8', env: Object.assign({}, baseEnv, { APK2HAP_CODE_ROOT: bogus }),
  });
  assert.notEqual(res.status, 0, '非包根应失败');
  const stderr = res.stderr ?? '';
  assert.match(stderr, /APK2HAP_CODE_ROOT/);
  assert.ok(stderr.includes(bogus), '报错应包含该路径：' + bogus);
  // 显式 override 是唯一候选：清单与上溯失败同形，但只含这一项（差异写死，别让两处报文再分叉）
  assert.match(stderr, /已尝试：/, 'override 失败也要给「已尝试」清单');
  const triedLine = stderr.split('已尝试：')[1] ?? '';
  assert.ok(triedLine.includes(bogus), '清单应含 override 路径：' + triedLine.trim());
  assert.equal(/已尝试：[^\n]*→/.test(triedLine), false, '单一候选不应出现上溯箭头链');
});

// ---------------------------------------------------------------------------
// 安装形态：只发 dist/，不含 cli/ 与 src/
// ---------------------------------------------------------------------------

/** 与 scripts/build-dist.mjs 同规则的最小实现：擦类型 + 把相对 .ts 说明符改写成 .js。 */
function transpile(from: string, to: string): void {
  const code = stripTypeScriptTypes(readFileSync(from, 'utf8'), { mode: 'strip' })
    .replace(/(\bfrom\s*|\bimport\s*|\bimport\(\s*)(['"])(\.{1,2}\/[^'"\n]+)\.ts\2/g, (_m, keyword: string, quote: string, spec: string) => keyword + quote + spec + '.js' + quote);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, code, 'utf8');
}

function walkFiles(dir: string, base = dir): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...walkFiles(full, base));
    else if (name.endsWith('.ts')) found.push(relative(base, full));
  }
  return found;
}

/**
 * 造一个「安装形态」sandbox：cli/ 与 src/ 全部擦类型到 dist/，然后删掉 cli/ 与 src/，
 * 只留 package.json（带 harmonySupportRole）+ dist/ + cases/。跑的是 dist/cli/case.js。
 */
function makeDistOnlySandbox(t: TestHooks, cases: Record<string, unknown>): string {
  const root = madeTmp(t, 'apk2hap-dist-only-');
  put(join(root, 'package.json'), JSON.stringify({ name: 'dist-only-sandbox', type: 'module', harmonySupportRole: 'cli' }));
  for (const tree of ['cli', 'src']) {
    for (const rel of walkFiles(join(repoRoot, tree))) {
      transpile(join(repoRoot, tree, rel), join(root, 'dist', tree, rel.replace(/\.ts$/, '.js')));
    }
  }
  for (const [id, manifest] of Object.entries(cases)) {
    put(join(root, 'cases', id, 'case.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  rmSync(join(root, 'cli'), { recursive: true, force: true });
  rmSync(join(root, 'src'), { recursive: true, force: true });
  assert.equal(existsSync(join(root, 'cli')), false, '安装形态不应有 cli/');
  assert.equal(existsSync(join(root, 'src')), false, '安装形态不应有 src/');
  assert.ok(existsSync(join(root, 'dist', 'cli', 'case.js')), 'dist 里应有 case.js');
  return root;
}

function runDistCase(root: string, cwd: string, args: string[]): { code: number | null; report: Report; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [join(root, 'dist', 'cli', 'case.js'), ...args], { cwd, encoding: 'utf8', env: baseEnv });
  const stdout = res.stdout ?? '';
  let report: Report;
  try {
    report = JSON.parse(stdout) as Report;
  } catch {
    throw new Error('报告无法解析：rc=' + String(res.status) + '\nstdout=' + stdout.slice(0, 400) + '\nstderr=' + (res.stderr ?? '').slice(0, 400));
  }
  return { code: res.status, report, stdout, stderr: res.stderr ?? '' };
}

test('resolveToolScript：源码树命中源码、安装形态命中 dist、用户输入不动', (t) => {
  const root = madeTmp(t, 'apk2hap-resolver-');
  put(join(root, 'cli', 'probe.ts'), 'export {};\n');
  assert.equal(resolveToolScript('cli/probe.ts', root), join(root, 'cli', 'probe.ts'), '源码存在时命中源码');
  rmSync(join(root, 'cli'), { recursive: true, force: true });
  put(join(root, 'dist', 'cli', 'probe.js'), 'console.log(1);\n');
  assert.equal(resolveToolScript('cli/probe.ts', root), join(root, 'dist', 'cli', 'probe.js'), '无源码时回落到 dist');
  for (const value of ['fixtures/fake-emit.mjs', 'cases/demo/run.mjs', '/abs/cli/x.ts', 'cli/probe.ts.bak', 'out/case/x/ets']) {
    assert.equal(isToolScriptPath(value), false, '不是工具内脚本：' + value);
  }
  assert.equal(isToolScriptPath('scripts/stage-case.mjs'), true);
});

test('安装形态（只有 dist/）：stage 脚本命中 dist/cli/*.js，不再 MODULE_NOT_FOUND', (t) => {
  const root = makeDistOnlySandbox(t, {
    'dist-demo': {
      schemaVersion: 1, id: 'dist-demo', title: 'dist 形态 fixture', lang: 'jvm', mode: 'stages',
      stages: [{ name: 'probe', title: '跑 dist 产物', argv: ['node', 'cli/probe.ts'], optional: false }],
    },
  });
  put(join(root, 'dist', 'cli', 'probe.js'), "console.log(JSON.stringify({ dist: true }));\n");
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');
  const res = runDistCase(root, elsewhere, ['--case', 'dist-demo', '--stage', 'probe', '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const stage = res.report.stages[0];
  assert.equal(stage.status, 'PASS');
  assert.equal((res.stdout + res.stderr).includes('MODULE_NOT_FOUND'), false, '不应再出现 MODULE_NOT_FOUND');
  // 命中的是 dist 产物而不是源码路径：日志首行的命令即实际 spawn 的目标
  const log = readFileSync(join(elsewhere, stage.logPath), 'utf8');
  const commandLine = log.split('\n').find((line) => line.startsWith('# 命令:')) ?? '';
  assert.equal(commandLine.includes(join('dist', 'cli', 'probe.js')), true, '实际 spawn 应是 dist 产物：' + commandLine);
  assert.equal(commandLine.includes(join('cli', 'probe.ts')), false, '不应再 spawn 源码路径：' + commandLine);
  // 日志/产物是本工具的运行产物 → 落调用者 cwd；包根（安装形态可能只读）不应被写
  assert.ok(existsSync(join(elsewhere, stage.logPath)), '日志应落在 cwd 下并可解析：' + stage.logPath);
  assert.equal(existsSync(join(root, stage.logPath)), false, '日志不应写进包根');
  assert.equal(existsSync(join(root, 'out')), false, '包根不应出现 out/');
});

test('包根不可写（0555）：不往包根写任何东西，日志与产物落 cwd 且报告路径可解析', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-readonly-');
  chmodSync(root, 0o555);
  try {
    const res = runCase(root, elsewhere, ['--case', 'cwd-demo', '--json']);
    assert.equal(res.code, 0, res.stdout + res.stderr);
    assert.equal(res.report.pass, true);
    // (a) 包根一个文件都没写
    assert.equal(existsSync(join(root, 'out')), false, '包根不应出现 out/（只读安装形态的核心约束）');
    // (b) 日志与产物都在 cwd
    assert.ok(existsSync(join(elsewhere, PRODUCED)), '产物应在 cwd 下');
    assert.ok(existsSync(resolve(elsewhere, 'out', 'case', 'cwd-demo', 'actual.json')), 'stdoutFile 应在 cwd 下');
    for (const stage of res.report.stages) {
      assert.ok(existsSync(join(elsewhere, stage.logPath)), '日志应在 cwd 下：' + stage.logPath);
    }
    // (c) 报告里的展示路径是相对形态，且按 cwd 解析得到真实文件
    const first = res.report.stages[0];
    assert.equal(isAbsolute(first.logPath), false, 'logPath 应是相对形态');
    assert.ok(existsSync(resolve(elsewhere, first.logPath)), 'logPath 按 cwd 必须解析到真实文件');
    assert.equal(res.report.reportPath, join('out', 'case-report.json'));
    assert.ok(existsSync(resolve(elsewhere, res.report.reportPath)), 'reportPath 按 cwd 必须解析到真实文件');
  } finally {
    chmodSync(root, 0o755);
  }
});

test('安装形态缺 dist 产物：fail-closed，报文列出两个候选并提示安装形态', (t) => {
  const root = makeDistOnlySandbox(t, {
    'dist-ghost': {
      schemaVersion: 1, id: 'dist-ghost', title: '缺产物 fixture', lang: 'jvm', mode: 'stages',
      stages: [{ name: 'ghost', title: '缺脚本', argv: ['node', 'cli/ghost.ts'], optional: false }],
    },
  });
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');
  const res = runDistCase(root, elsewhere, ['--case', 'dist-ghost', '--stage', 'ghost', '--json']);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const stage = res.report.stages[0];
  assert.equal(stage.status, 'FAIL');
  assert.equal(stage.exitCode, null, '不应真的 spawn 一个不存在的文件');
  const summary = String(stage.summary);
  for (const candidate of [join(root, 'cli', 'ghost.ts'), join(root, 'dist', 'cli', 'ghost.js')]) {
    assert.ok(summary.includes(candidate), '报文应列出候选：' + candidate);
  }
  assert.match(summary, /安装形态/);
  assert.equal((res.stdout + res.stderr).includes('MODULE_NOT_FOUND'), false);
  assert.ok(existsSync(join(elsewhere, stage.logPath)), 'fail-closed 也要留日志（按 cwd）：' + stage.logPath);
  assert.equal(existsSync(join(root, 'out')), false, 'fail-closed 也不应往包根写');
});

// ---------------------------------------------------------------------------
// 子进程 cwd = 调用者 cwd（argv 里的工具数据要绝对化）
// ---------------------------------------------------------------------------

test('stage 子进程 cwd = 调用者 cwd（不再是代码包根）', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-child-cwd-');
  put(join(root, 'fixtures', 'cwd-probe.mjs'), "console.log(JSON.stringify({ cwd: process.cwd() }));\n");
  put(join(root, 'cases', 'cwd-probe', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'cwd-probe', title: '子进程 cwd', lang: 'jvm', mode: 'stages',
    stages: [{ name: 'probe', title: '打印 cwd', argv: ['node', 'fixtures/cwd-probe.mjs'], optional: false }],
  }, null, 2) + '\n');
  const res = runCase(root, elsewhere, ['--case', 'cwd-probe', '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const stage = res.report.stages[0];
  assert.equal(stage.status, 'PASS');
  assert.equal((stage.metrics as Record<string, unknown> | undefined)?.cwd, elsewhere, '子进程 cwd 应是调用者 cwd');
  assert.notEqual((stage.metrics as Record<string, unknown> | undefined)?.cwd, root, '子进程 cwd 不该是代码包根');
});

test('argv 里的工具只读数据（cases/…）改写成包根绝对路径，外部 cwd 也能读到', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-data-read-');
  put(join(root, 'fixtures', 'read-data.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "const target = process.argv[2];",
    "console.log(JSON.stringify({ content: readFileSync(target, 'utf8'), target }));",
    '',
  ].join('\n'));
  put(join(root, 'cases', 'data-read', 'data.txt'), 'package-root-data\n');
  put(join(root, 'cases', 'data-read', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'data-read', title: '只读数据', lang: 'jvm', mode: 'stages',
    stages: [{ name: 'read', title: '读包根数据', argv: ['node', 'fixtures/read-data.mjs', 'cases/data-read/data.txt'], optional: false }],
  }, null, 2) + '\n');
  const res = runCase(root, elsewhere, ['--case', 'data-read', '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const metrics = res.report.stages[0].metrics as Record<string, unknown> | undefined;
  assert.equal(metrics?.content, 'package-root-data\n', '脚本应按改写后的路径读到包根数据');
  assert.equal(metrics?.target, join(root, 'cases', 'data-read', 'data.txt'), 'argv 应被改写为包根绝对路径');
});

// ---------------------------------------------------------------------------
// P0-3：stage argv 里的 cases/… 必须按「语料根」解析，不许被工具自带同名 case 抢走
// ---------------------------------------------------------------------------

test('P0-3 cases/… 的 stage 脚本按语料根解析：外置同名 case 不再被工具自带的那份抢走', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-ext-root-');
  const externalCases = join(elsewhere, 'cases');

  /** 造一份「同名 case + 自带 prepare.mjs」；脚本打印 marker，日志首行记录实际 spawn 的命令。 */
  const makePrepareCase = (casesDir: string, marker: string): string => {
    const dir = join(casesDir, 'dup-prepare');
    put(join(dir, 'case.json'), JSON.stringify({
      schemaVersion: 1, id: 'dup-prepare', title: 'cases/ argv 解析', lang: 'jvm', mode: 'stages',
      stages: [{ name: 'prepare', title: '跑 prepare', argv: ['node', 'cases/dup-prepare/prepare.mjs'], optional: false }],
    }, null, 2) + '\n');
    put(join(dir, 'prepare.mjs'), "console.log(JSON.stringify({ marker: '" + marker + "' }));" + '\n');
    return dir;
  };

  const externalDir = makePrepareCase(externalCases, 'EXTERNAL');
  // 工具自带同名 case：旧行为（toolDataPath 只认代码包根）会跑到这份，日志首行是 <codeRoot>/cases/…
  makePrepareCase(join(root, 'cases'), 'TOOL');

  const check = (res: { code: number | null; report: Report; stdout: string; stderr: string }, label: string) => {
    assert.equal(res.code, 0, label + '：' + res.stdout + res.stderr);
    const stage = res.report.stages[0];
    assert.equal(stage.status, 'PASS', label);
    assert.equal((stage.metrics as Record<string, unknown> | undefined)?.marker, 'EXTERNAL', label + '：跑的必须是外置语料那份');
    const log = readFileSync(join(root, stage.logPath), 'utf8');
    const commandLine = log.split('\n').find((line) => line.startsWith('# 命令:')) ?? '';
    assert.ok(commandLine.includes(join(externalDir, 'prepare.mjs')), label + '：实际 spawn 应是外置语料脚本：' + commandLine);
    assert.equal(commandLine.includes(join(root, 'cases', 'dup-prepare', 'prepare.mjs')), false,
      label + '：不应 spawn 工具自带同名 case：' + commandLine);
  };

  // (a) --case <绝对路径>：语料根由案例目录推导（<root>/cases/<id> → <root>/cases）
  check(runCase(root, root, ['--case', externalDir, '--json']), '--case 绝对路径');
  // (b) --cases-dir：显式语料根优先于 cwd 语料（root/cases 里就有同名 case 做对照）
  check(runCase(root, root, ['--case', 'dup-prepare', '--cases-dir', externalCases, '--json']), '--cases-dir');
});

// ---------------------------------------------------------------------------
// P1-4：stage FAIL 的 summary 要带真因，不能只留栈首帧
// ---------------------------------------------------------------------------

test('P1-4 stage FAIL 的 summary 带 stderr 末 3 行与日志绝对路径（总长 ≤ 200）', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-fail-');
  put(join(root, 'fixtures', 'boom.mjs'), [
    "console.error('BOOM-L1');",
    "console.error('BOOM-L2');",
    "console.error('BOOM-L3');",
    "console.error('BOOM-L4');",
    "console.error('BOOM-L5');",
    'process.exit(1);',
    '',
  ].join('\n'));
  put(join(root, 'cases', 'fail-shot', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'fail-shot', title: '必败 stage', lang: 'jvm', mode: 'stages',
    stages: [{ name: 'fail', title: '必败', argv: ['node', 'fixtures/boom.mjs'], optional: false }],
  }, null, 2) + '\n');

  const res = runCase(root, elsewhere, ['--case', 'fail-shot', '--json']);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const stage = res.report.stages[0];
  assert.equal(stage.status, 'FAIL');
  const summary = String(stage.summary);
  const absLog = join(elsewhere, 'out', 'logs', 'case-fail-shot-fail.log');
  assert.ok(summary.includes(absLog), '摘要必须给出日志绝对路径：' + summary);
  assert.ok(summary.startsWith('exit 1：BOOM-L1'), '既有形态保留：exit <code> + 首条有效输出：' + summary);
  // 「末尾 3 行」只对 stderr 段成立：基础部分本来就带首条有效输出（BOOM-L1）
  const tailSection = summary.split('；stderr：')[1] ?? '';
  for (const line of ['BOOM-L3', 'BOOM-L4', 'BOOM-L5']) {
    assert.ok(tailSection.includes(line), 'stderr 段应含末 3 行中的 ' + line + '：' + summary);
  }
  assert.equal(tailSection.includes('BOOM-L1'), false, 'stderr 段只带末 3 行，不该含最早的 L1：' + summary);
  assert.equal(tailSection.includes('BOOM-L2'), false, 'stderr 段只带末 3 行，不该含最早的 L2：' + summary);
  assert.ok(summary.length <= 200, '总长仍受既有 200 上限约束，实际 ' + summary.length + '：' + summary);
  assert.ok(existsSync(absLog), '日志应真的落在摘要给出的绝对路径上：' + absLog);
  // 摘要之外的完整真因仍在日志里
  assert.match(readFileSync(absLog, 'utf8'), /BOOM-L1/);
});


