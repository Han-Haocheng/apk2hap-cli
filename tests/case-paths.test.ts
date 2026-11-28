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
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { codeRoot, locateCodeRoot } from '../src/repo-root.ts';

interface TestHooks {
  after(fn: () => void): void;
}

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRootModule = join(repoRoot, 'src', 'repo-root.ts');

interface Stage {
  name: string;
  status: string;
  exitCode: number | null;
  logPath: string;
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
  "mkdirSync('out/case/cwd-demo/ets', { recursive: true });",
  "writeFileSync('out/case/cwd-demo/ets/Probe.ets', 'export const PROBE = 1;' + String.fromCharCode(10));",
  "console.log(JSON.stringify({ files: 1, pass: true }));",
  '',
].join('\n');

/** 假校验器：像 cli/diff-gate.ts 那样直接按 out/case/<id>/ets 读产物，缺了就失败。 */
const FAKE_CHECK = [
  "import { existsSync, readFileSync } from 'node:fs';",
  "const target = 'out/case/cwd-demo/ets/Probe.ets';",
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
  for (const rel of ['cli/case.ts', 'src/orchestration/case.ts', 'src/repo-root.ts', 'src/exit-codes.ts']) {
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
      { name: 'emit', title: '写产物', argv: ['node', 'fixtures/fake-emit.mjs'], stdoutFile: 'out/case/cwd-demo/actual.json', optional: false },
      { name: 'check', title: '读产物', argv: ['node', 'fixtures/fake-check.mjs'], optional: false },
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

  // 换 cwd 前先清掉产物，证明「不产出」不是因为旧文件还在
  rmSync(join(root, 'out', 'case'), { recursive: true, force: true });
  assert.equal(existsSync(join(root, PRODUCED)), false, '清场后不应还有产物');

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
  assert.equal(readFileSync(join(root, PRODUCED), 'utf8'), producedAtRoot, '产物内容必须一致');
  assert.ok(existsSync(join(root, 'out', 'case', 'cwd-demo', 'actual.json')), 'stdoutFile 必须落在代码包根下');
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
