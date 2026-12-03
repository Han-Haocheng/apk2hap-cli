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
 * 阳性对照专用假 hvigor：用 hvigor 目录里的调用计数区分两轮——
 * 第 1 次（主轮）给成功日志；第 2 次（--self-test 注入轮）按 selfTestReports
 * 决定「报出 SelfTest.ets 的类型错误」还是「照旧成功」（模拟编译器根本没编到注入文件）。
 */
function writeSelfTestHvigor(hvigor: string, selfTestReports: boolean): void {
  const successLog = '> hvigor Finished :entry:default@CompileArkTS... after 5 s\nBUILD SUCCESSFUL in 1 ms\n';
  const injectedLog = [
    '> hvigor ERROR: Failed :entry:default@CompileArkTS...',
    "Error Message: Type 'string' is not assignable to type 'number' At File: /tmp/arkts-probe-selftest/entry/src/main/ets/__reachability__/SelfTest.ets:2:45",
    '',
  ].join('\n') + '\n';
  const script = [
    "const { readFileSync, writeFileSync } = require('node:fs');",
    "const marker = __dirname + '/invocations.txt';",
    'let count = 0;',
    'try { count = Number(readFileSync(marker, "utf8")); } catch (error) {}',
    'count += 1;',
    'writeFileSync(marker, String(count));',
    'if (count === 1) {',
    '  process.stdout.write(' + JSON.stringify(successLog) + ');',
    '  process.exit(0);',
    '}',
    selfTestReports
      ? '  process.stdout.write(' + JSON.stringify(injectedLog) + ');\n  process.exit(1);'
      : '  process.stdout.write(' + JSON.stringify(successLog) + ');\n  process.exit(0);',
    '',
  ].join('\n');
  writeFileSync(join(hvigor, '@ohos', 'hvigor', 'bin', 'hvigor.js'), script, 'utf8');
}

/** 写一份带 signingConfigs（profile 指向不存在的 .p7b）的 build-profile.json5：v2 反馈 P1-5 的现场。 */
function writeBuildProfile(project: string): void {
  writeFileSync(join(project, 'build-profile.json5'), [
    '{',
    '  "app": {',
    '    "signingConfigs": [',
    '      {',
    '        "name": "default",',
    '        "type": "HarmonyOS",',
    '        "material": {',
    '          "profile": "./sign/auto_ohos_debug.p7b",',
    '          "storeFile": "./sign/default.p12",',
    '        },',
    '      },',
    '    ],',
    '    "products": [ { "name": "default", "signingConfig": "default" } ],',
    '  },',
    '  "modules": [ { "name": "entry", "srcPath": "./entry" } ],',
    '}',
    '',
  ].join('\n'), 'utf8');
}

/**
 * 签名感知的假 hvigor：副本 build-profile.json5 还带 signingConfigs 就报
 * 「Invalid profile value … .p7b」并退出 1，剥离后构建成功——模拟真实行为
 * （tempdir 里的 .p7b 不被接受），不跑真构建。
 */
function writeSignAwareHvigor(hvigor: string): void {
  const log = [
    '> hvigor ERROR: Failed :entry:default@SignHap...',
    "Error Message: Invalid profile value: 'auto_ohos_debug.p7b' is not a valid profile file.",
  ].join('\n');
  const script = [
    "const { readFileSync } = require('node:fs');",
    "let text = '';",
    "try { text = readFileSync(process.cwd() + '/build-profile.json5', 'utf8'); } catch {}",
    'if (/signingConfigs/.test(text)) {',
    '  process.stdout.write(' + JSON.stringify(log) + ');',
    '  process.exit(1);',
    '}',
    "process.stdout.write('> hvigor Finished :entry:default@CompileArkTS... after 5 s\\n');",
    "process.stdout.write('BUILD SUCCESSFUL');",
    '',
  ].join('\n');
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
  // 真实 hvigor 会逐任务打印完成行；阶段回执（issue #53）靠它判断 ArkTS 是否真的跑过。
  writeFakeHvigor(hvigor, '> hvigor Finished :entry:default@CompileArkTS... after 5 s\nBUILD SUCCESSFUL in 1 ms\n', 0);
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

test('reachability-probe: --strip-signing 后副本无 signingConfigs，签名类失败消失', (t) => {
  const env = makeEnv(t);
  writeBuildProfile(env.project);
  writeSignAwareHvigor(env.hvigor);

  const help = runProbe(['--help'], repoRoot);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--strip-signing/);

  const { res, json } = runKeptJson(t, env, ['--strip-signing']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(json.signing.stripped, true);
  assert.match(String(json.signing.reason), /signingConfigs/);
  assert.equal(json.signingErrors, 0, '剥离后不应再出现签名错误');
  assert.equal(json.arktsErrors, 0);
  assert.deepEqual(json.errors, []);
  assert.equal(json.pass, true);

  const copyProfile = readFileSync(join(json.workDir, 'build-profile.json5'), 'utf8');
  assert.doesNotMatch(copyProfile, /signingConfig/, '副本应已剥离 signingConfigs 与其引用');
  const sourceProfile = readFileSync(join(env.project, 'build-profile.json5'), 'utf8');
  assert.match(sourceProfile, /signingConfigs/, '产品树配置不应被改写');
});

test('reachability-probe: 未开 --strip-signing 时签名类失败进 signingErrors 而非 arktsErrors', (t) => {
  const env = makeEnv(t);
  writeBuildProfile(env.project);
  writeFakeHvigor(env.hvigor, [
    'Error Message: Use explicit types instead of "any" (arkts-no-any-unknown) At File: /tmp/probe/entry/src/main/ets/model/Extra.ets:1:2',
    '> hvigor ERROR: Failed :entry:default@SignHap...',
    "Error Message: Invalid profile value: 'auto_ohos_debug.p7b' is not a valid profile file.",
    '',
  ].join('\n'), 1);

  const { res, json } = runKeptJson(t, env);
  assert.equal(res.code, 1, '有错误时退出码仍非 0');
  assert.equal(json.signing.stripped, false);
  assert.equal(json.signingErrors, 1, '签名失败应单列');
  assert.equal(json.arktsErrors, 1, '真实 ArkTS 违规仍计入，签名失败被扣除');
  assert.equal(json.errors.length, 2, 'errors[] 保留全部条目（向后兼容）');
  assert.equal(json.pass, false);
  assert.ok(json.hints.some((hint: string) => /--strip-signing/.test(hint)));
  assert.match(readFileSync(join(json.workDir, 'build-profile.json5'), 'utf8'), /signingConfigs/, '未开开关时副本配置不改写');
});

test('reachability-probe: 仅含 build-profile.json5 的配置错误不算签名类', (t) => {
  const env = makeEnv(t);
  writeBuildProfile(env.project);
  writeFakeHvigor(env.hvigor, [
    '> hvigor ERROR: Failed :entry:default@CompileArkTS...',
    "Error Message: Cannot read property 'products' of undefined At File: /tmp/probe/build-profile.json5:5:3",
    '',
  ].join('\n'), 1);

  const { res, json } = runKeptJson(t, env);
  assert.equal(res.code, 1);
  assert.equal(json.signingErrors, 0, '仅有配置路径的错误不得归签名桶');
  assert.equal(json.arktsErrors, 1, '仍留在 ArkTS 桶，不被静默降级');
  assert.equal(json.errors.length, 1);
  assert.equal(json.signing.stripped, false);
});

// ---------------------------------------------------------------------------
// issue #4 / #6 / #7：按文件探针、已移除参数的迁移提示、注入面文件清单
// ---------------------------------------------------------------------------

test('reachability-probe #4：--files 只把选中文件拉进可达图（相对 --project 或 --src，可重复）', (t) => {
  const env = makeEnv(t);
  // 多一个模块，确保「未选中」的文件确实不在探针 import 里
  writeFileSync(join(env.project, ETS, 'model', 'Unused.ets'), 'export const unused = 1;\n', 'utf8');
  const extra = ETS_POSIX + '/model/Extra.ets';
  const unused = ETS_POSIX + '/model/Unused.ets';

  const help = runProbe(['--help'], repoRoot);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--files <a,b>/, '--files 必须进 --help');

  const picked = runKeptJson(t, env, ['--files', extra]);
  assert.equal(picked.res.code, 0, picked.res.stdout + picked.res.stderr);
  assert.equal(picked.json.probeModules, 1, '只 import 选中文件');
  assert.deepEqual(picked.json.probeFiles, [extra]);
  assert.deepEqual(picked.json.skippedFiles, [unused], '其余文件回显在 skippedFiles');
  const probeText = readFileSync(join(picked.json.workDir, ETS, '__reachability__', 'Probe.ets'), 'utf8');
  assert.match(probeText, /model\/Extra/);
  assert.doesNotMatch(probeText, /model\/Unused/, '未被选中的文件不得出现在探针 import 里');

  // 相对 --src 的写法 + 可重复 --files 累加
  const srcRelative = runKeptJson(t, env, ['--files', 'model/Extra.ets']);
  assert.deepEqual(srcRelative.json.probeFiles, [extra], '相对 --src 也能解析');
  const both = runKeptJson(t, env, ['--files', 'pages/Index.ets', '--files', 'model/Extra.ets']);
  assert.equal(both.json.probeModules, 1, '入口页仍是宿主，不重复 import');
  assert.deepEqual(both.json.probeFiles, [extra, ETS_POSIX + '/pages/Index.ets'].sort());
  assert.deepEqual(both.json.skippedFiles, [unused]);

  const plain = runProbe(probeArgs(env, ['--files', extra]), env.dir);
  assert.equal(plain.code, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /探针文件（--files）: 1 个/, '文本输出回显探针范围');
});

test('reachability-probe #4：--files 写错 exit 2，并按相近名给可选项', (t) => {
  const env = makeEnv(t);
  const typo = runProbe(probeArgs(env, ['--files', 'Extra.ets']), env.dir);
  assert.equal(typo.code, 2, '找不到文件属用法错误');
  assert.match(typo.stderr, /--files 找不到：Extra\.ets/);
  assert.match(typo.stderr, /相近：entry\/src\/main\/ets\/model\/Extra\.ets/);

  const notEts = runProbe(probeArgs(env, ['--files', 'model/Extra.ts']), env.dir);
  assert.equal(notEts.code, 2);
  assert.match(notEts.stderr, /--files 只接受 \.ets：model\/Extra\.ts/);
});

test('reachability-probe #6：--product-tree 报错给替代口径（--include-oh-modules + --strip-signing）', (t) => {
  const env = makeEnv(t);
  const help = runProbe(['--help'], repoRoot);
  assert.match(help.stdout, /已移除\/改名参数/);
  assert.match(help.stdout, /--product-tree\s+已移除/);

  for (const flag of ['--product-tree', '--product-tree=1']) {
    const res = runProbe([flag, ...probeArgs(env)], env.dir);
    assert.equal(res.code, 2, flag + ' 应保持用法错误退出码');
    assert.match(res.stderr, /--product-tree 已移除/);
    assert.match(res.stderr, /--include-oh-modules/);
    assert.match(res.stderr, /--strip-signing/);
  }
});

test('reachability-probe #7：injectedList 给文件清单，injectedFiles 仍是兼容数字', (t) => {
  const env = makeEnv(t);
  const { res, json } = runKeptJson(t, env);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(typeof json.injectedFiles, 'number', 'injectedFiles 保持数字（向后兼容）');
  assert.equal(json.injectedCount, json.injectedFiles);
  assert.equal(json.injectedTruncated, false);
  assert.deepEqual(json.injectedList, [
    ETS_POSIX + '/model/Extra.ets',
    ETS_POSIX + '/pages/Index.ets',
  ], '注入面必须可按文件核对，不再只有数字');
});
/** issue #53：阶段回执。没跑的阶段必须自己说没跑，而不是靠 arktsErrors=0 推绿。 */
test('reachability-probe #53：ArkTS 阶段没跑时 pass=false（假绿的核心回归）', (t) => {
  const env = makeEnv(t);
  // 假 hvigor 只报一个无关任务、退出码 0、零错误——旧逻辑会判 pass=true。
  writeFakeHvigor(env.hvigor, '> hvigor Finished :entry:default@BuildJS... after 1 s\nBUILD SUCCESSFUL in 1 ms\n', 0);

  const { res, json } = runKeptJson(t, env);
  assert.equal(json.arktsErrors, 0, '计数确实是 0——这正是「看起来干净」的来源');
  assert.equal(json.stages.arkts.status, 'skipped', 'ArkTS 任务没出现 = 没跑');
  assert.equal(json.stages.arkts.required, true, 'ArkTS 阶段是必需阶段');
  assert.equal(json.pass, false, '阶段没跑时不得判绿');
  assert.equal(res.code, 1, '人类可读形态的退出码也要非 0');
  assert.ok(json.blockers.some((b: string) => /arkts=skipped/.test(b)), '阻断原因要点名 arkts=skipped：' + JSON.stringify(json.blockers));
  const plain = runProbe(probeArgs(env), env.dir);
  assert.equal(plain.code, 1, '人类可读形态退出码同样非 0');
  assert.match(plain.stdout, /阶段: .*arkts=skipped/, '人类可读形态也要标出阶段状态');
});

test('reachability-probe #53：ArkTS 真跑过且零错误时 pass=true，且不把 cmake 当必需', (t) => {
  const env = makeEnv(t);
  const { res, json } = runKeptJson(t, env);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(json.stages.arkts.status, 'ran');
  assert.deepEqual(json.blockers, [], '零阻断');
  assert.equal(json.pass, true);
  assert.ok(!json.requiredStages.includes('cmake'), '工程里没有 CMakeLists.txt 时 cmake 不是必需阶段');
  assert.equal(json.stages.cmake.required, false);
});

test('reachability-probe #53：CMake 阶段失败时单列 cmake=failed 并阻断', (t) => {
  const env = makeEnv(t);
  writeFileSync(join(env.project, 'CMakeLists.txt'), 'project(demo)\n', 'utf8');
  writeFakeHvigor(env.hvigor, [
    '> hvigor ERROR: Failed :entry:default@ConfigureCmake...',
    '> hvigor Finished :entry:default@CompileArkTS... after 5 s',
    '',
  ].join('\n'), 1);

  const { res, json } = runKeptJson(t, env);
  assert.equal(json.stages.cmake.status, 'failed', 'CMake 任务失败要单列');
  assert.equal(json.stages.cmake.required, true, '有 CMakeLists.txt 时 cmake 是必需阶段');
  assert.equal(json.stages.arkts.status, 'ran', 'ArkTS 任务确实出现过');
  assert.equal(json.pass, false, 'CMake 失败必须阻断');
  assert.equal(res.code, 1);
  assert.ok(json.blockers.some((b: string) => /cmake=failed/.test(b)), '阻断原因点名 cmake：' + JSON.stringify(json.blockers));
});
/** issue #51：位置拿不到与确实没有是两件事；原始日志必须留一份可查。 */
test('reachability-probe #51：错误带位置时 attribution=parsed', (t) => {
  const env = makeEnv(t);
  writeFakeHvigor(env.hvigor, [
    'Error Message: Use explicit types instead of "any" (arkts-no-any-unknown) At File: /tmp/probe-copy/entry/src/main/ets/model/Extra.ets:1:2',
    '> hvigor Finished :entry:default@CompileArkTS... after 5 s',
    '',
  ].join('\n'), 1);

  const { json } = runKeptJson(t, env);
  const error = json.errors.find((item: any) => item.file !== '?');
  assert.equal(error.attribution, 'parsed', '有位置就是 parsed');
  assert.equal(error.attributionReason, null);
  assert.equal(json.unattributed, 0);
});

test('reachability-probe #51：错误没有位置时 attribution=unavailable 且给原因', (t) => {
  const env = makeEnv(t);
  writeFakeHvigor(env.hvigor, [
    'Error Message: something exploded with no location (arkts-no-any-unknown)',
    '> hvigor Finished :entry:default@CompileArkTS... after 5 s',
    '',
  ].join('\n'), 1);

  const { json } = runKeptJson(t, env);
  assert.equal(json.errors.length, 1);
  assert.equal(json.errors[0].attribution, 'unavailable');
  assert.match(String(json.errors[0].attributionReason), /没有 At File/, '原因要说清缺什么');
  assert.equal(json.unattributed, 1);

  const plain = runProbe(probeArgs(env), env.dir);
  assert.match(plain.stdout, /归因不可用: 1 条/, '人类可读形态要能看出有未归因错误');
});
/** issue #52：规模不同的两次探测没有可比性，工具必须拒绝比较而不是让人自己算。 */
test('reachability-probe #52：报告给出 comparability 四个计数且两次一致', (t) => {
  const env = makeEnv(t);
  const a = runKeptJson(t, env).json;
  const b = runKeptJson(t, env).json;
  assert.deepEqual(Object.keys(a.comparability).sort(),
    ['injectedFiles', 'missingCount', 'probeModules', 'totalEts'], '四个计数缺一不可');
  assert.equal(a.comparability.totalEts, a.totalEts);
  assert.equal(a.comparability.injectedFiles, a.injectedFiles);
  assert.equal(a.comparability.probeModules, a.probeModules);
  assert.equal(a.comparability.missingCount, a.missing.length);
  assert.deepEqual(a.comparability, b.comparability, '同一工程两次探测必须可比');
});

test('reachability-probe #52：--baseline 计数不同即 exit 2，并点名哪个计数', (t) => {
  const env = makeEnv(t);
  const baseline = join(env.dir, 'baseline.json');
  writeFileSync(baseline, JSON.stringify({
    comparability: { totalEts: 999, injectedFiles: 2, probeModules: 1, missingCount: 0 },
  }), 'utf8');

  const res = runProbe(probeArgs(env, ['--json', '--baseline', baseline]), env.dir);
  assert.equal(res.code, 2, '不可比必须是用法级拒绝，不是 FAIL（不是「代码有问题」）');
  assert.match(res.stderr, /不可比 totalEts：999 → 2/, '要点名是哪个计数不同：' + res.stderr);
  assert.match(res.stderr, /--allow-incomparable/, '要给出放行办法');
});

test('reachability-probe #52：--allow-incomparable 放行但明确标「不可信」', (t) => {
  const env = makeEnv(t);
  const baseline = join(env.dir, 'baseline.json');
  writeFileSync(baseline, JSON.stringify({
    comparability: { totalEts: 999, injectedFiles: 2, probeModules: 1, missingCount: 0 },
  }), 'utf8');

  const res = runProbe(probeArgs(env, ['--json', '--baseline', baseline, '--allow-incomparable']), env.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.match(res.stderr, /本次对比不可信/, '放行不等于认可');
  const json = parseJson(res.stdout);
  assert.equal(json.comparability.totalEts, 2);
});

test('reachability-probe #51：原始 hvigor 日志落盘并给 logPath，durationMs 非空', (t) => {
  const env = makeEnv(t);
  writeFakeHvigor(env.hvigor, '> hvigor Finished :entry:default@CompileArkTS... after 5 s\nBUILD SUCCESSFUL in 1 ms\n', 0);

  const { json } = runKeptJson(t, env);
  assert.equal(typeof json.logPath, 'string', 'logPath 必须有值');
  assert.ok(existsSync(String(json.logPath)), '日志文件应真实存在：' + String(json.logPath));
  assert.match(readFileSync(String(json.logPath), 'utf8'), /BUILD SUCCESSFUL/, '落盘的是原始 hvigor 输出');
  assert.equal(typeof json.durationMs, 'number');
  assert.ok(json.durationMs >= 0, 'durationMs 是数字且非负：' + String(json.durationMs));
});

// ---------------------------------------------------------------------------
// issue #62：--self-test 阳性对照（默认关）。注入轮单列在 selfTest，不污染 arktsErrors。
// ---------------------------------------------------------------------------

test('reachability-probe #62：--self-test 注入的确定错误被报告 → detected=true，主轮 arktsErrors 不被污染', (t) => {
  const env = makeEnv(t);
  writeSelfTestHvigor(env.hvigor, true);

  const help = runProbe(['--help'], repoRoot);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--self-test/, '--self-test 必须进 --help');
  assert.match(help.stdout, /selfTest/, '注入轮单列在 selfTest，--help 要写清');

  const { res, json } = runKeptJson(t, env, ['--self-test']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(json.selfTest.enabled, true);
  assert.match(String(json.selfTest.injected), /__reachability__\/SelfTest\.ets/);
  assert.equal(json.selfTest.detected, true, '注入的确定错误必须被检出');
  assert.equal(json.selfTest.pass, true);
  assert.equal(json.selfTest.arktsErrors, 1, '注入轮单独计数');
  assert.equal(json.arktsErrors, 0, '注入的错误不得污染主轮 arktsErrors');
  assert.deepEqual(json.errors, [], '主轮 errors 不含注入错误');
  assert.equal(json.pass, true, '主轮干净 + 阳性对照通过 = pass');
});

test('reachability-probe #62：反向注入（编译器不报错）→ detected=false、selfTest.pass=false 且整体不判绿', (t) => {
  const env = makeEnv(t);
  writeSelfTestHvigor(env.hvigor, false);

  const { res, json } = runKeptJson(t, env, ['--self-test']);
  assert.equal(json.selfTest.detected, false, '没检出就是没检出，不许乐观');
  assert.equal(json.selfTest.pass, false);
  assert.equal(json.pass, false, '阳性对照没通过时整体 pass 必须 false');
  assert.equal(res.code, 1);
  assert.ok(json.blockers.some((item: string) => /self-test/.test(item)), JSON.stringify(json.blockers));

  const plain = runProbe(probeArgs(env, ['--self-test']), env.dir);
  assert.match(plain.stdout, /阳性对照: 未通过/, '人类可读形态要能看出阳性对照没通过');
});

test('reachability-probe #62：默认关——报告无 selfTest 字段，行为与之前一致', (t) => {
  const env = makeEnv(t);
  const { res, json } = runKeptJson(t, env);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal('selfTest' in json, false, '默认关时不得出现 selfTest 字段');
  assert.equal(json.arktsErrors, 0);
  assert.equal(json.pass, true);
});
