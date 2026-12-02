import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * cli/check.ts 契约测试：
 * 用 fake 工程 + fake hvigor 驱动真实 build-hap.ts / reachability-probe.ts 子进程，
 * 覆盖 normal build PASS/FAIL、UP-TO-DATE 假绿、probe FAIL、未 import 清单、timeout、JSON/help/usage。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const checkPath = join(repoRoot, 'cli', 'check.ts');
const NL = String.fromCharCode(10);

interface TestHooks {
  after(fn: () => void): void;
}

interface Fixture {
  root: string;
  project: string;
  projectAbs: string;
  sdk: string;
  hvigor: string;
  report: string;
}

function makeTmp(t: TestHooks, prefix = 'arkts-check-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(path: string, lines: string[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join(NL) + NL, 'utf8');
}

function fakeHvigor(): string {
  return [
    "const fs = require('fs');",
    "const path = require('path');",
    "const isProbe = process.cwd() !== process.env.FAKE_PROJECT_ROOT;",
    "const sleep = Number(process.env.FAKE_HVIGOR_SLEEP_MS || '0');",
    'if (sleep > 0) { const sab = new SharedArrayBuffer(4); Atomics.wait(new Int32Array(sab), 0, 0, sleep); }',
    "const emit = (s) => process.stdout.write(s + '\\n');",
    'if (isProbe) {',
    "  if (process.env.FAKE_PROBE_FAIL === '1') {",
    "    emit(\"Error Message: unresolved reference 'Missing' At File: \" + path.join(process.cwd(), 'entry/src/main/ets/model/New.ets') + ':3:5');",
    "    emit('BUILD FAILED');",
    '    process.exit(1);',
    '  }',
    "  emit('> hvigor Finished :entry:default@CompileArkTS... after 5 s');",
    "  emit('BUILD SUCCESSFUL');",
    '  process.exit(0);',
    '}',
    "if (process.env.FAKE_BUILD_FAIL === '1') {",
    '  emit("Error Message: build broken At File: entry/src/main/ets/pages/Index.ets:1:1");',
    "  emit('BUILD FAILED');",
    '  process.exit(1);',
    '}',
    "if (process.env.FAKE_BUILD_UP_TO_DATE === '1') {",
    "  emit('> hvigor UP-TO-DATE :entry:default@CompileArkTS...');",
    "  emit('> hvigor UP-TO-DATE :entry:default@PackageHap...');",
    "  emit('BUILD SUCCESSFUL');",
    '  process.exit(0);',
    '}',
    "emit('> hvigor Finished :entry:default@CompileArkTS...');",
    "emit('BUILD SUCCESSFUL');",
    'process.exit(0);',
    '',
  ].join(NL);
}

function makeFixture(t: TestHooks): Fixture {
  const root = makeTmp(t);
  const project = join(root, 'project');
  const src = join(project, 'entry', 'src', 'main', 'ets');
  writeFile(join(src, 'pages', 'Index.ets'), [
    "import { A } from '../model/A';",
    'export const index = A;',
  ]);
  writeFile(join(src, 'model', 'A.ets'), ['export const A = 1;']);
  writeFile(join(src, 'model', 'New.ets'), ['export const New = 2;']);
  writeFile(join(src, 'pages', 'Other.ets'), ['export const Other = 3;']);
  mkdirSync(join(root, 'sdk', '26.0.0', 'ets'), { recursive: true });
  const hvigor = join(root, 'hvigor');
  const hvigorJs = join(hvigor, '@ohos', 'hvigor', 'bin', 'hvigor.js');
  mkdirSync(dirname(hvigorJs), { recursive: true });
  writeFileSync(hvigorJs, fakeHvigor(), 'utf8');
  return {
    root,
    project: 'project',
    projectAbs: resolve(project),
    sdk: 'sdk',
    hvigor: 'hvigor',
    report: join(root, 'report.json'),
  };
}

interface CheckReport {
  ok: boolean;
  exitCode: number;
  message: string;
  project: string;
  src: string;
  entry: string;
  normalBuild: {
    status: string;
    exitCode: number | null;
    durationMs: number;
    timedOut: boolean;
    upToDate: boolean;
    upToDateEvidence: string[];
    logPath: string;
    output: string;
  };
  probe: {
    status: string;
    exitCode: number | null;
    timedOut: boolean;
    probeModules: number | null;
    arktsErrors: number | null;
    warnArktsErrors: number | null;
    errors: Array<{ level: string; message: string; file: string; line: number; col: number }>;
    reportPath: string;
  };
  sourceFiles: string[];
  entryReachable: string[];
  unreachable: string[];
  warnings: string[];
}

function checkArgs(fixture: Fixture): string[] {
  return ['--project', fixture.project, '--sdk', fixture.sdk, '--hvigor', fixture.hvigor];
}

function runCheck(fixture: Fixture, args: string[], extraEnv: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, [checkPath, ...args], {
    cwd: fixture.root,
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_PROJECT_ROOT: fixture.projectAbs,
      ...extraEnv,
    },
    timeout: 120000,
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function readReport(path: string): CheckReport {
  return JSON.parse(readFileSync(path, 'utf8')) as CheckReport;
}

function snapshotProject(fixture: Fixture): Map<string, string> {
  const result = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else result.set(full, readFileSync(full, 'utf8'));
    }
  };
  walk(join(fixture.root, fixture.project));
  return result;
}

test('help / 参数校验：缺 project/sdk/hvigor、坏 src/entry、未知参数、坏 timeout、report 在 project 内 → exit 2', (t) => {
  const fixture = makeFixture(t);
  assert.equal(runCheck(fixture, ['--help']).code, 0);
  assert.match(runCheck(fixture, ['--help']).stdout, /正常 build-hap \+ reachability-probe/);
  const bad: string[][] = [
    [],
    ['--project', fixture.project, '--sdk', fixture.sdk],
    ['--project', fixture.project, '--hvigor', fixture.hvigor],
    [...checkArgs(fixture), '--src', 'nope'],
    [...checkArgs(fixture), '--entry', 'pages/Nope.ets'],
    [...checkArgs(fixture), '--bogus'],
    [...checkArgs(fixture), '--timeout', 'abc'],
    [...checkArgs(fixture), '--report', join(fixture.project, 'report.json')],
  ];
  for (const args of bad) {
    const res = runCheck(fixture, args);
    assert.equal(res.code, 2, '应 exit 2：' + JSON.stringify(args) + NL + res.stdout + res.stderr);
    assert.match(res.stderr, /check: /);
  }
});

test('成功：normal PASS + probe PASS，输出 sourceFiles/entryReachable/unreachable，JSON 与 report 一致', (t) => {
  const fixture = makeFixture(t);
  const before = snapshotProject(fixture);
  const res = runCheck(fixture, [...checkArgs(fixture), '--json', '--report', fixture.report]);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as CheckReport;
  assert.deepEqual(readReport(fixture.report), report);
  assert.equal(report.ok, true);
  assert.equal(report.exitCode, 0);
  assert.equal(report.normalBuild.status, 'PASS');
  assert.equal(report.normalBuild.exitCode, 0);
  assert.equal(report.probe.status, 'PASS');
  assert.equal(report.probe.probeModules, 3);
  assert.equal(report.probe.arktsErrors, 0);
  assert.deepEqual(report.sourceFiles, [
    'entry/src/main/ets/model/A.ets',
    'entry/src/main/ets/model/New.ets',
    'entry/src/main/ets/pages/Index.ets',
    'entry/src/main/ets/pages/Other.ets',
  ]);
  assert.deepEqual(report.entryReachable, [
    'entry/src/main/ets/model/A.ets',
    'entry/src/main/ets/pages/Index.ets',
  ]);
  assert.deepEqual(report.unreachable, [
    'entry/src/main/ets/model/New.ets',
    'entry/src/main/ets/pages/Other.ets',
  ]);
  assert.ok(report.warnings.some((warning) => /未被入口 import/.test(warning)));

  // check 自身不经手工程源码：fake build 不写工程，probe 用临时副本
  const after = snapshotProject(fixture);
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  for (const [file, content] of before) assert.equal(after.get(file), content, file);
});

test('UP-TO-DATE 假绿 + probe PASS：整体 PASS，normalBuild.upToDate=true 且 warning 明确', (t) => {
  const fixture = makeFixture(t);
  const res = runCheck(fixture, [...checkArgs(fixture), '--json'], { FAKE_BUILD_UP_TO_DATE: '1' });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as CheckReport;
  assert.equal(report.ok, true);
  assert.equal(report.normalBuild.status, 'PASS');
  assert.equal(report.normalBuild.upToDate, true);
  assert.ok(report.normalBuild.upToDateEvidence.some((entry) => /CompileArkTS=UP-TO-DATE/.test(entry)));
  assert.ok(report.warnings.includes('normal build 未实际编译（UP-TO-DATE），以 probe 为准'));

  const human = runCheck(fixture, checkArgs(fixture), { FAKE_BUILD_UP_TO_DATE: '1' });
  assert.equal(human.code, 0);
  assert.match(human.stdout, /UP-TO-DATE/);
  assert.match(human.stdout, /normal build 未实际编译，以 probe 为准/);
});

test('normal PASS + probe FAIL：整体 FAIL，输出 probe 错误清单与精确文件位置', (t) => {
  const fixture = makeFixture(t);
  const res = runCheck(fixture, [...checkArgs(fixture), '--json', '--report', fixture.report], { FAKE_PROBE_FAIL: '1' });
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = readReport(fixture.report);
  assert.equal(report.ok, false);
  assert.equal(report.normalBuild.status, 'PASS');
  assert.equal(report.probe.status, 'FAIL');
  assert.equal(report.probe.arktsErrors, 1);
  assert.equal(report.probe.errors.length, 1);
  assert.equal(report.probe.errors[0].file, 'entry/src/main/ets/model/New.ets');
  assert.equal(report.probe.errors[0].line, 3);
  assert.match(report.probe.errors[0].message, /Missing/);
  assert.match(report.message, /整体 FAIL/);
});

test('normal FAIL + probe PASS：整体 FAIL（正常构建门禁不放过）', (t) => {
  const fixture = makeFixture(t);
  const res = runCheck(fixture, [...checkArgs(fixture), '--json'], { FAKE_BUILD_FAIL: '1' });
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as CheckReport;
  assert.equal(report.ok, false);
  assert.equal(report.normalBuild.status, 'FAIL');
  assert.equal(report.probe.status, 'PASS');
});

test('--timeout：子进程超时 → exit 1，normalBuild/probe timedOut=true', (t) => {
  const fixture = makeFixture(t);
  const res = runCheck(fixture, [...checkArgs(fixture), '--json', '--timeout', '200'], { FAKE_HVIGOR_SLEEP_MS: '1200' });
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as CheckReport;
  assert.equal(report.ok, false);
  assert.equal(report.normalBuild.timedOut, true);
  assert.equal(report.probe.timedOut, true);
});
