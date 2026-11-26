import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * reachability-probe 的 legado 实跑缺陷回归（夹具，不跑真构建）：
 * - #5 默认排除 oh_modules；--include-oh-modules 时一并复制
 * - #5 CMake 报 was not found 失败时给出 --include-oh-modules 绕行提示
 * - #6 报告注入覆盖面：injectedFiles / totalEts / missing[] 与摘要行「注入 N/M」
 * 全部用临时工程 + 假 hvigor（写一段日志就退出），不依赖真实 SDK / 工程。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(repoRoot, 'cli', 'reachability-probe.ts');
const ETS = join('entry', 'src', 'main', 'ets');
const ETS_POSIX = ETS.split('\\').join('/');

interface TestHooks {
  after(fn: () => void): void;
}

interface Env {
  dir: string;
  project: string;
  sdk: string;
  hvigor: string;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function makeTmp(t: TestHooks, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runProbe(args: string[], cwd: string): RunResult {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 120000 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function parseJson(text: string): Record<string, any> {
  return JSON.parse(text) as Record<string, any>;
}

function writeFakeHvigor(hvigor: string, stdout: string, exitCode = 0): void {
  const script = 'process.stdout.write(' + JSON.stringify(stdout) + ');\n' +
    'process.exit(' + exitCode + ');\n';
  writeFileSync(join(hvigor, '@ohos', 'hvigor', 'bin', 'hvigor.js'), script, 'utf8');
}

/**
 * 最小工程：入口页 + 一个普通模块 + 工程根 oh_modules/@cpf-kmp-cmp/compose
 * （composeConfig.cmake 是 compose::skikobridge 的替身）+ 假 SDK 26.0.0/ets + 假 hvigor。
 */
function makeEnv(t: TestHooks, prefix = 'arkts-probe-fix-'): Env {
  const dir = makeTmp(t, prefix);
  const project = join(dir, 'project');
  const ets = join(project, ETS);
  mkdirSync(join(ets, 'pages'), { recursive: true });
  writeFileSync(join(ets, 'pages', 'Index.ets'), 'export const index = 1;\n', 'utf8');
  mkdirSync(join(ets, 'model'), { recursive: true });
  writeFileSync(join(ets, 'model', 'Extra.ets'), 'export const extra = 1;\n', 'utf8');

  const compose = join(project, 'oh_modules', '@cpf-kmp-cmp', 'compose');
  mkdirSync(compose, { recursive: true });
  writeFileSync(join(compose, 'composeConfig.cmake'), '# compose::skikobridge\n', 'utf8');

  const sdk = join(dir, 'sdk');
  mkdirSync(join(sdk, '26.0.0', 'ets'), { recursive: true });
  const hvigor = join(dir, 'hvigor');
  mkdirSync(join(hvigor, '@ohos', 'hvigor', 'bin'), { recursive: true });
  writeFakeHvigor(hvigor, 'BUILD SUCCESSFUL in 1 ms\n', 0);
  return { dir, project, sdk, hvigor };
}

function probeArgs(env: Env, extra: string[] = []): string[] {
  return ['--project', env.project, '--sdk', env.sdk, '--hvigor', env.hvigor, ...extra];
}

/** 跑一次 --json --keep，返回报告并登记副本清理（--keep 的副本在 tmpdir，不属于 env.dir）。 */
function runKeptJson(t: TestHooks, env: Env, extra: string[] = []): { res: RunResult; json: Record<string, any> } {
  const res = runProbe(probeArgs(env, ['--json', '--keep', ...extra]), env.dir);
  const json = parseJson(res.stdout);
  const workDir = json.workDir;
  if (typeof workDir === 'string' && workDir !== '') {
    t.after(() => rmSync(workDir, { recursive: true, force: true }));
  }
  return { res, json };
}

test('reachability-probe: 默认排除 oh_modules（副本不含依赖缓存，摘要行自证注入数）', (t) => {
  const env = makeEnv(t);
  const help = runProbe(['--help'], repoRoot);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--include-oh-modules/);

  const { res, json } = runKeptJson(t, env);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(json.ohModulesIncluded, false);
  assert.equal(json.totalEts, 2);
  assert.equal(json.injectedFiles, 2);
  assert.deepEqual(json.missing, []);
  assert.equal(existsSync(join(json.workDir, 'oh_modules')), false, '默认副本不应复制工程根 oh_modules');
  assert.equal(existsSync(join(json.workDir, ETS, 'oh_modules')), false);
  assert.ok(existsSync(join(json.workDir, ETS, 'model', 'Extra.ets')));
  assert.ok(existsSync(join(json.workDir, ETS, 'pages', 'Index.ets')));

  const plain = runProbe(probeArgs(env), env.dir);
  assert.equal(plain.code, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /注入 2\/2/);
  assert.doesNotMatch(plain.stdout, /试用 --include-oh-modules/, '成功时不应出现绕行提示');
});

test('reachability-probe: --include-oh-modules 复制 oh_modules 并提升注入覆盖', (t) => {
  const env = makeEnv(t);
  const vendor = join(env.project, ETS, 'oh_modules', 'vendor', 'Vendor.ets');
  mkdirSync(dirname(vendor), { recursive: true });
  writeFileSync(vendor, 'export const vendor = 1;\n', 'utf8');
  const missingVendor = ETS_POSIX + '/oh_modules/vendor/Vendor.ets';

  const excluded = runKeptJson(t, env);
  assert.equal(excluded.res.code, 0, excluded.res.stdout + excluded.res.stderr);
  assert.equal(excluded.json.totalEts, 3);
  assert.equal(excluded.json.injectedFiles, 2);
  assert.deepEqual(excluded.json.missing, [missingVendor]);
  assert.equal(existsSync(join(excluded.json.workDir, 'oh_modules')), false);
  assert.equal(existsSync(join(excluded.json.workDir, ETS, 'oh_modules')), false);

  const included = runKeptJson(t, env, ['--include-oh-modules']);
  assert.equal(included.res.code, 0, included.res.stdout + included.res.stderr);
  assert.equal(included.json.ohModulesIncluded, true);
  assert.equal(included.json.totalEts, 3);
  assert.equal(included.json.injectedFiles, 3);
  assert.deepEqual(included.json.missing, []);
  assert.ok(
    existsSync(join(included.json.workDir, 'oh_modules', '@cpf-kmp-cmp', 'compose', 'composeConfig.cmake')),
    '开启后应复制工程根 oh_modules',
  );
  assert.ok(existsSync(join(included.json.workDir, ETS, 'oh_modules', 'vendor', 'Vendor.ets')));
  const probe = readFileSync(join(included.json.workDir, ETS, '__reachability__', 'Probe.ets'), 'utf8');
  assert.match(probe, /oh_modules\/vendor\/Vendor/);

  const plain = runProbe(probeArgs(env, ['--include-oh-modules']), env.dir);
  assert.equal(plain.code, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /注入 3\/3/);
});

test('reachability-probe: injectedFiles/totalEts/missing[] 对未复制文件给出清单', (t) => {
  const env = makeEnv(t);
  const generated = join(env.project, ETS, 'build', 'Generated.ets');
  mkdirSync(dirname(generated), { recursive: true });
  writeFileSync(generated, 'export const generated = 1;\n', 'utf8');
  const missingGenerated = ETS_POSIX + '/build/Generated.ets';

  const { res, json } = runKeptJson(t, env);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(json.totalEts, 3);
  assert.equal(json.injectedFiles, 2);
  assert.deepEqual(json.missing, [missingGenerated]);
  assert.equal(json.probeModules, 1, '副本里只有非入口模块被 import，build/ 被过滤');

  const plain = runProbe(probeArgs(env), env.dir);
  assert.equal(plain.code, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /注入 2\/3/);
  assert.match(plain.stdout, /未注入文件（1）/);
  assert.match(plain.stdout, /entry\/src\/main\/ets\/build\/Generated\.ets/);
});

test('reachability-probe: CMake was-not-found 失败时给出 --include-oh-modules 绕行提示', (t) => {
  const env = makeEnv(t);
  writeFakeHvigor(env.hvigor, [
    '> hvigor ERROR: Failed :entry:default@ConfigureCmake...',
    'CMake Error at /tmp/probe-copy/entry/src/main/cpp/CMakeLists.txt:12 (add_executable):',
    '  Target "entry" links to: compose::skikobridge but the target was not found.',
    '',
  ].join('\n'), 1);

  const plain = runProbe(probeArgs(env), env.dir);
  assert.equal(plain.code, 1);
  assert.match(plain.stdout, /门禁: FAIL/);
  assert.match(plain.stdout, /该 target 可能由 oh_modules 注入，试用 --include-oh-modules/);

  const jsonRun = runProbe(probeArgs(env, ['--json']), env.dir);
  const json = parseJson(jsonRun.stdout);
  assert.equal(json.pass, false);
  assert.equal(json.hints.length, 1);
  assert.match(json.hints[0], /该 target 可能由 oh_modules 注入，试用 --include-oh-modules/);
});
