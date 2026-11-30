import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * --dry-run / --explain 的对外契约（issue #1）：
 *   ① 只解析不执行：零 spawn、不写 out/、不写报告；
 *   ② 与真实执行同一套解析：工具脚本源码树 cli/*.ts / 安装形态 dist/cli/*.js；
 *   ③ --cases-dir 反映在 casesSource 与 cases/… 的解析基准；
 *   ④ 解析失败 → exit 1，原因是可读的（不是空串）；
 *   ⑤ --json 字段固定齐全（逐键断言），--explain 与 --dry-run 等价。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const casePath = join(repoRoot, 'cli', 'case.ts');

/** 关掉宿主机上可能存在的解析变量，避免结果随环境漂。 */
const NO_ENV: Record<string, string | undefined> = {
  OHOS_BASE_SDK_HOME: undefined,
  HVIGOR_HOME: undefined,
  APK2HAP_CASES_DIR: undefined,
  APK2HAP_CODE_ROOT: undefined,
  APK2HAP_PROJECT_ROOT: undefined,
  ARKTS_PORT_CASE_REFS: undefined,
};

interface TestHooks {
  after(fn: () => void): void;
}

interface DryRunStage {
  name: string;
  status: string;
  optional: boolean;
  argv: string[];
  exePath: string;
  cwd: string;
  env: Record<string, string>;
  logPath: string;
  stdoutFile: string | null;
  reportPath: string | null;
  expectExit: number;
  skipReason: string | null;
  failReason: string | null;
}

interface DryRunExternal {
  path: string | null;
  source: string | null;
  attempts: string[];
  note: string | null;
}

interface DryRunReport {
  dryRun: boolean;
  explain: boolean;
  case: string;
  title: string;
  lang: string;
  mode: string;
  requested: string[];
  cwd: string;
  codeRoot: string;
  caseDir: string;
  casesSource: string;
  casesDir: string | null;
  caseAttempts: string[];
  external: { refs: DryRunExternal; sdk: DryRunExternal; hvigor: DryRunExternal };
  env: Record<string, string>;
  stages: DryRunStage[];
  counts: { run: number; skip: number; fail: number };
  warnings: string[];
  wouldFail: boolean;
  exitCode: number;
}

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-dry-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function runCase(args: string[], cwd: string, envOverride: Record<string, string | undefined> = NO_ENV): { code: number | null; stdout: string; stderr: string } {
  const sandboxCopy = join(cwd, 'cli', 'case.ts');
  const script = existsSync(sandboxCopy) ? sandboxCopy : casePath;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  for (const [key, value] of Object.entries(envOverride)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const res = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function reportOf(stdout: string): DryRunReport {
  return JSON.parse(stdout) as DryRunReport;
}

function stageOf(report: DryRunReport, name: string): DryRunStage {
  const found = report.stages.find((stage) => stage.name === name);
  assert.ok(found, '报告里应有 stage：' + name);
  return found;
}

function stageDef(name: string, argv: string[]): Record<string, unknown> {
  return { name, title: name + ' title', argv };
}

/** 最小沙箱：cli/case.ts + 三个 src 依赖 + 自造 cases（与 tests/case.test.ts 同一套复制口径）。 */
function makeSandbox(t: TestHooks): string {
  const root = makeTmp(t);
  write(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'cli'), { recursive: true });
  cpSync(casePath, join(root, 'cli', 'case.ts'));
  mkdirSync(join(root, 'src', 'orchestration'), { recursive: true });
  cpSync(join(repoRoot, 'src', 'orchestration', 'case.ts'), join(root, 'src', 'orchestration', 'case.ts'));
  cpSync(join(repoRoot, 'src', 'repo-root.ts'), join(root, 'src', 'repo-root.ts'));
  cpSync(join(repoRoot, 'src', 'exit-codes.ts'), join(root, 'src', 'exit-codes.ts'));

  // ① 会写标记的 stage：真实执行一定落 marker.txt，dry-run 必须一个都不落
  write(join(root, 'mark.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('marker.txt', 'ran');\nconsole.log(JSON.stringify({ ok: true }));\n");
  write(join(root, 'cases', 'dry-marker', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'dry-marker', title: 'marker fixture', lang: 'jvm', mode: 'stages',
    stages: [stageDef('mark', ['node', join(root, 'mark.mjs')])],
  }, null, 2));

  // ② 工具脚本解析：src stage 走 cli/*.ts；dist stage 只有 dist/cli/*.js 这一份
  write(join(root, 'dist', 'cli', 'probe.js'), "console.log(JSON.stringify({ ok: true }));\n");
  write(join(root, 'cases', 'dry-tool', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'dry-tool', title: 'tool script fixture', lang: 'jvm', mode: 'stages',
    stages: [
      stageDef('src', ['node', 'cli/case.ts', '--list']),
      stageDef('dist', ['node', 'cli/probe.ts']),
    ],
  }, null, 2));

  // ④ 解析失败：脚本既不在源码树也不在 dist
  write(join(root, 'cases', 'dry-missing', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'dry-missing', title: 'missing script fixture', lang: 'jvm', mode: 'stages',
    stages: [stageDef('scan', ['cli/missing-analyzer.ts'])],
  }, null, 2));

  // ②b 多 stage：人类可读输出超过上限时必须保住「结果」行
  const manyStages: Array<Record<string, unknown>> = [];
  for (let i = 1; i <= 10; i += 1) {
    manyStages.push(stageDef('m' + String(i).padStart(2, '0'), ['node', 'cli/case.ts', '--list']));
  }
  write(join(root, 'cases', 'dry-many', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'dry-many', title: 'many stages fixture', lang: 'jvm', mode: 'stages',
    stages: manyStages,
  }, null, 2));

  // ③b runner 模式：干跑同样要经过 planRunnerInvocations（整案一次委托）
  write(join(root, 'run.mjs'), "console.log(JSON.stringify({ pass: true, gates: [] }));\n");
  write(join(root, 'cases', 'dry-runner', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'dry-runner', title: 'runner fixture', lang: 'js-ts', mode: 'runner',
    runner: { cmd: ['node', join(root, 'run.mjs')], stageFlag: '--stage', stages: ['g1', 'g2'] },
  }, null, 2));

  // ④b 干跑不落盘：stdoutFile 与 --report 目标都必须不生成
  write(join(root, 'cases', 'dry-output', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'dry-output', title: 'stdoutFile fixture', lang: 'jvm', mode: 'stages',
    stages: [Object.assign(stageDef('emit', ['node', join(root, 'mark.mjs')]), { stdoutFile: 'out/a.json', reportPath: 'out/a-report.json' })],
  }, null, 2));

  return root;
}

test('① dry-run 零 spawn：会写标记的 stage 不落标记、不建 out/', (t) => {
  const root = makeSandbox(t);
  const dry = runCase(['--case', 'dry-marker', '--dry-run', '--json'], root);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const report = reportOf(dry.stdout);
  assert.equal(report.stages.length, 1);
  assert.equal(stageOf(report, 'mark').status, 'RUN');
  assert.equal(existsSync(join(root, 'marker.txt')), false, 'dry-run 不许 spawn 子进程（标记文件不应出现）');
  assert.equal(existsSync(join(root, 'out')), false, 'dry-run 不许写 out/（日志与产物都不许落盘）');

  // 对照：同一条 case 真实执行会落标记，证明上面的 marker 断言不是永远为真
  const real = runCase(['--case', 'dry-marker', '--json'], root);
  assert.equal(real.code, 0, real.stdout + real.stderr);
  assert.equal(readFileSync(join(root, 'marker.txt'), 'utf8'), 'ran');
});

test('② dry-run 的 argv 与真实执行同源：源码树 cli/*.ts、安装形态 dist/cli/*.js', (t) => {
  const root = makeSandbox(t);
  const dry = runCase(['--case', 'dry-tool', '--dry-run', '--json'], root);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const report = reportOf(dry.stdout);
  assert.equal(stageOf(report, 'src').argv[1], join(root, 'cli', 'case.ts'), '源码树命中 cli/*.ts');
  assert.equal(stageOf(report, 'dist').argv[1], join(root, 'dist', 'cli', 'probe.js'), '安装形态回落到 dist/cli/*.js');
  assert.equal(stageOf(report, 'src').argv[0], 'node');

  // 真实执行的日志首行「# 命令:」必须与 dry-run 报出的脚本路径一致
  const realSrc = runCase(['--case', 'dry-tool', '--stage', 'src', '--json'], root);
  assert.equal(realSrc.code, 0, realSrc.stdout + realSrc.stderr);
  const srcLog = readFileSync(join(root, 'out', 'logs', 'case-dry-tool-src.log'), 'utf8');
  assert.ok(srcLog.includes(join(root, 'cli', 'case.ts')), '真实执行日志应使用 dry-run 报出的同一路径：' + srcLog);

  const realDist = runCase(['--case', 'dry-tool', '--stage', 'dist', '--json'], root);
  assert.equal(realDist.code, 0, realDist.stdout + realDist.stderr);
  const distLog = readFileSync(join(root, 'out', 'logs', 'case-dry-tool-dist.log'), 'utf8');
  assert.ok(distLog.includes(join(root, 'dist', 'cli', 'probe.js')), '真实执行日志应使用 dist 产物：' + distLog);
});

test('③ --cases-dir 反映在 casesSource、caseDir 与 cases/… 解析基准', (t) => {
  const root = makeSandbox(t);
  const extDir = join(root, 'ext-cases');
  write(join(extDir, 'dry-ext', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'dry-ext', title: 'external fixture', lang: 'jvm', mode: 'stages',
    stages: [stageDef('probe', ['node', 'cases/dry-ext/probe.mjs'])],
  }, null, 2));
  write(join(extDir, 'dry-ext', 'probe.mjs'), "console.log(JSON.stringify({ ok: true }));\n");

  const dry = runCase(['--case', 'dry-ext', '--cases-dir', extDir, '--dry-run', '--json'], root);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const report = reportOf(dry.stdout);
  assert.equal(report.casesSource, 'cases-dir');
  assert.equal(report.casesDir, extDir);
  assert.equal(report.caseDir, join(extDir, 'dry-ext'));
  assert.deepEqual(report.caseAttempts, [join(extDir, 'dry-ext')]);
  assert.equal(stageOf(report, 'probe').argv[1], join(extDir, 'dry-ext', 'probe.mjs'), 'cases/… 必须按语料根解析');
});

test('④ 解析失败 → exit 1 + 可读原因（不 spawn、不写 out/）', (t) => {
  const root = makeSandbox(t);
  const dry = runCase(['--case', 'dry-missing', '--dry-run', '--json'], root);
  assert.equal(dry.code, 1, dry.stdout + dry.stderr);
  const report = reportOf(dry.stdout);
  assert.equal(report.wouldFail, true);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.counts, { run: 0, skip: 0, fail: 1 });
  const stage = stageOf(report, 'scan');
  assert.equal(stage.status, 'FAIL');
  assert.match(String(stage.failReason), /工具脚本缺失/);
  assert.ok(String(stage.failReason).includes('missing-analyzer.ts'), '原因要点名那个脚本：' + String(stage.failReason));
  assert.equal(existsSync(join(root, 'out')), false);

  // 真实执行同一判据、同一退出码
  const real = runCase(['--case', 'dry-missing', '--json'], root);
  assert.equal(real.code, 1);
  assert.equal(stageOf(reportOf(real.stdout), 'scan').status, 'FAIL');
});

test('人类可读输出：逐 stage 一行且不带 JSON 包装', (t) => {
  const root = makeSandbox(t);
  const res = runCase(['--case', 'dry-marker', '--dry-run'], root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(res.stdout.trim().startsWith('{'), false, '不加 --json 时不许输出 JSON');
  assert.match(res.stdout, /dry-run\s+case dry-marker/);
  assert.match(res.stdout, /RUN\s+mark/);
  assert.match(res.stdout, /exit 0/);
  assert.equal(existsSync(join(root, 'marker.txt')), false);
});

test('②b 十个 stage 时人类可读输出仍保住结论行（截断只裁 stage 明细）', (t) => {
  const root = makeSandbox(t);
  const human = runCase(['--case', 'dry-many', '--dry-run'], root);
  assert.equal(human.code, 0, human.stdout + human.stderr);
  const lines = human.stdout.trim().split('\n');
  assert.ok(lines.length <= 15, '人类可读输出应 ≤15 行，实际 ' + lines.length + ' 行：' + human.stdout);
  assert.match(lines[lines.length - 1], /^结果: .*→ exit 0$/, '结论行必须是最后一行：' + human.stdout);
  assert.match(human.stdout, /还有 \d+ 个 stage 未列出/, '被截断时应给出提示：' + human.stdout);
  assert.equal(existsSync(join(root, 'out')), false);

  // --json 不做截断：十个 stage 全在
  const dry = runCase(['--case', 'dry-many', '--dry-run', '--json'], root);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.equal(reportOf(dry.stdout).stages.length, 10);
});

test('③b runner 模式 dry-run：整案一次委托、argv 带 --out-root、不建 out/', (t) => {
  const root = makeSandbox(t);
  const res = runCase(['--case', 'dry-runner', '--dry-run', '--json'], root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = reportOf(res.stdout);
  assert.equal(report.mode, 'runner');
  assert.deepEqual(report.requested, ['g1', 'g2']);
  assert.equal(report.stages.length, 1, '默认 --stage all → 整案一次委托');
  const stage = report.stages[0];
  assert.equal(stage.name, 'all');
  assert.equal(stage.status, 'RUN');
  assert.equal(stage.argv[1], join(root, 'run.mjs'));
  assert.ok(stage.argv.includes('--out-root'), 'runner argv 必须带 --out-root：' + stage.argv.join(' '));
  assert.equal(stage.argv[stage.argv.indexOf('--out-root') + 1], root);
  assert.equal(stage.exePath, process.execPath);
  assert.equal(stage.cwd, root);
  assert.equal(stage.logPath, 'out/logs/case-dry-runner-all.log');
  assert.equal(stage.failReason, null);
  assert.equal(report.exitCode, 0);
  assert.equal(existsSync(join(root, 'out')), false, 'runner 干跑也不许建 out/');

  // 逐 stage 委托：--stage g1 → 计划名就是 g1（不是 all）
  const one = runCase(['--case', 'dry-runner', '--stage', 'g1', '--dry-run', '--json'], root);
  assert.equal(one.code, 0, one.stdout + one.stderr);
  assert.equal(reportOf(one.stdout).stages[0].name, 'g1');
});

test('④b 干跑不落盘：stdoutFile 与 --report 目标都不生成', (t) => {
  const root = makeSandbox(t);
  const res = runCase(['--case', 'dry-output', '--dry-run', '--json', '--report', 'out/dry-report.json'], root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = reportOf(res.stdout);
  assert.equal(report.stages[0].stdoutFile, 'out/a.json');
  assert.equal(report.stages[0].reportPath, 'out/a-report.json');
  assert.equal(existsSync(join(root, 'out', 'a.json')), false, 'stage.stdoutFile 不许在干跑时生成');
  assert.equal(existsSync(join(root, 'out', 'a-report.json')), false);
  assert.equal(existsSync(join(root, 'out', 'dry-report.json')), false, '--report 目标不许在干跑时生成');
  assert.equal(existsSync(join(root, 'out')), false);

  // 对照：同一条 case 真实执行会落 stdoutFile，证明上面的「不生成」不是空转
  const real = runCase(['--case', 'dry-output', '--json'], root);
  assert.equal(real.code, 0, real.stdout + real.stderr);
  assert.equal(existsSync(join(root, 'out', 'a.json')), true, '真实执行应落 stdoutFile：' + real.stderr);
});


test('⑤ --json 字段齐全（逐键断言）；--explain 是等价别名', (t) => {
  const root = makeSandbox(t);
  const refs = join(root, 'refs');
  mkdirSync(refs, { recursive: true });
  const res = runCase(['--case', 'dry-tool', '--dry-run', '--json', '--refs', refs], root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = reportOf(res.stdout);

  assert.equal(report.dryRun, true);
  assert.equal(report.explain, false);
  assert.equal(report.case, 'dry-tool');
  assert.equal(report.title, 'tool script fixture');
  assert.equal(report.lang, 'jvm');
  assert.equal(report.mode, 'stages');
  assert.deepEqual(report.requested, ['src', 'dist']);
  assert.equal(report.cwd, root);
  assert.equal(report.codeRoot, root);
  assert.equal(report.caseDir, join(root, 'cases', 'dry-tool'));
  assert.equal(report.casesSource, 'cwd');
  assert.equal(report.casesDir, null);
  assert.deepEqual(report.caseAttempts, [join(root, 'cases', 'dry-tool')]);

  assert.equal(report.external.refs.path, refs);
  assert.equal(report.external.refs.source, '--refs');
  assert.deepEqual(report.external.refs.attempts, ['--refs=' + refs]);
  assert.equal(report.external.refs.note, null);
  for (const key of ['sdk', 'hvigor']) {
    const entry = report.external[key];
    assert.deepEqual(Object.keys(entry).sort(), ['attempts', 'note', 'path', 'source'], key + ' 字段是固定集合');
    assert.ok(Array.isArray(entry.attempts), key + '.attempts 必须是数组');
    assert.equal(typeof entry.note === 'string' || entry.note === null, true);
  }

  assert.equal(typeof report.env.PATH, 'string');
  assert.equal(report.env.ARKTS_PORT_CASE_REFS, refs);

  assert.equal(report.stages.length, 2);
  for (const stage of report.stages) {
    assert.deepEqual(Object.keys(stage).sort(), [
      'argv', 'cwd', 'env', 'exePath', 'expectExit', 'failReason', 'logPath', 'name',
      'optional', 'reportPath', 'skipReason', 'status', 'stdoutFile',
    ], 'stage 字段是固定集合，新增字段必须先改文档与这条断言');
    assert.equal(typeof stage.name, 'string');
    assert.equal(stage.status, 'RUN');
    assert.equal(stage.optional, false);
    assert.equal(stage.argv[0], 'node');
    assert.equal(stage.exePath, process.execPath);
    assert.equal(stage.cwd, root);
    assert.equal(stage.env.ARKTS_PORT_CASE_REFS, refs);
    assert.equal(stage.logPath, 'out/logs/case-dry-tool-' + stage.name + '.log');
    assert.equal(stage.stdoutFile, null);
    assert.equal(stage.reportPath, null);
    assert.equal(stage.expectExit, 0);
    assert.equal(stage.skipReason, null);
    assert.equal(stage.failReason, null);
  }

  assert.deepEqual(report.counts, { run: 2, skip: 0, fail: 0 });
  assert.deepEqual(report.warnings, []);
  assert.equal(report.wouldFail, false);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(Object.keys(report).sort(), [
    'case', 'caseAttempts', 'caseDir', 'casesDir', 'casesSource', 'codeRoot', 'counts', 'cwd',
    'dryRun', 'env', 'exitCode', 'explain', 'external', 'lang', 'mode', 'requested', 'stages',
    'title', 'warnings', 'wouldFail',
  ], '顶层字段是固定集合，新增字段必须先改文档与这条断言');

  const alias = runCase(['--case', 'dry-tool', '--explain', '--json', '--refs', refs], root);
  assert.equal(alias.code, 0, alias.stdout + alias.stderr);
  const aliasReport = reportOf(alias.stdout);
  assert.equal(aliasReport.dryRun, true);
  assert.equal(aliasReport.explain, true);
  assert.deepEqual(aliasReport.stages.map((stage) => stage.argv), report.stages.map((stage) => stage.argv), '--explain 必须与 --dry-run 走同一套解析');
});
