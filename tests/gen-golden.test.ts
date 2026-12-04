import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** 直接测仓库里的 cli/gen-golden.ts；默认用假 kotlinc/kotlin（PATH 注入），真实编译器用例会自动 t.skip。 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const genGoldenPath = join(repoRoot, 'cli', 'gen-golden.ts');

/**
 * 子进程上限。两个 spawnSync 原来都没有 timeout：同步阻塞期间事件循环被钉死，
 * node:test 的 --test-timeout 是同一线程里的定时器，根本不会触发（实测 500ms 限时下
 * 3.1s 同步阻塞仍报 PASS），于是任何一次 kotlinc/kotlin 卡住都变成无限挂起。
 * 这里给显式上限，把「无限挂起」换成「有诊断的失败」。可用环境变量压低，便于测试。
 */
const RUN_GEN_TIMEOUT_MS = msFromEnv('APK2HAP_GEN_GOLDEN_TIMEOUT_MS', 180_000);
/**
 * 探活上限 60s（原 15s）。依据：2026-12-04 release run 47253517948 上该用例以 15007.6ms 判红
 * （差 7ms 就过线），而同一提交的 PR test job 是绿的——判为冷启动/负载抖动，不是必然挂起。
 * 语义不变：超时仍然 assert.fail 判红，不降级成 skip；仍可用 APK2HAP_KOTLINC_PROBE_TIMEOUT_MS 压低复现。
 */
const KOTLINC_PROBE_TIMEOUT_MS = msFromEnv('APK2HAP_KOTLINC_PROBE_TIMEOUT_MS', 60_000);

function msFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

interface TestHooks {
  after(fn: () => void): void;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface GenReport {
  ok: boolean;
  stage: string;
  message: string;
  lang: string;
  src: string | null;
  main: string | null;
  package: string | null;
  mainClass: string | null;
  classesDir: string | null;
  goldenPath: string | null;
  runs: number;
  stable: boolean;
  compile: { exitCode: number | null; durationMs: number };
  run: { exitCode: number | null; durationMs: number };
  warnings: string[];
  logPath: string | null;
  goldenSha256?: string | null;
  goldenBytes?: number | null;
  goldenFormat?: 'json' | 'text';
  goldenContract?: { expected: string; example: string; error: string };
  skeletonPath?: string;
  skeletonSource?: string;
  runDurations?: number[];
  nodeVersion?: string | null;
  javaFiles?: number;
  kotlinFiles?: number;
  javaCommand?: string;
  compileCommands?: string[];
  classpath?: string[];
  compilePasses?: Array<{ compiler: string; command: string; exitCode: number | null; durationMs: number }>;
  runCommand?: string;
}

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-golden-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 假工具链：kotlinc 可控退出码；kotlin 支持 stable/unstable/timestamp 三种输出模式。 */
function makeFakeToolchain(t: TestHooks): string {
  const bin = join(makeTmp(t), 'bin');
  mkdirSync(bin, { recursive: true });
  const kotlinc = [
    '#!/bin/sh',
    'echo "fake-kotlinc $@"',
    'if [ -n "$FAKE_KOTLINC_STDERR" ]; then echo "$FAKE_KOTLINC_STDERR" >&2; fi',
    'if [ -z "$FAKE_KOTLINC_EXIT" ]; then FAKE_KOTLINC_EXIT=0; fi',
    'exit $FAKE_KOTLINC_EXIT',
    '',
  ].join('\n');
  const kotlin = [
    '#!/bin/sh',
    'if [ -n "$FAKE_KOTLIN_ARGS" ]; then printf "%s" "$*" > "$FAKE_KOTLIN_ARGS"; fi',
    'if [ -n "$FAKE_KOTLIN_MODE" ]; then mode=$FAKE_KOTLIN_MODE; else mode=stable; fi',
    'if [ "$mode" = "unstable" ]; then',
    '  n=0',
    '  if [ -f "$FAKE_COUNTER" ]; then n=$(cat "$FAKE_COUNTER"); fi',
    '  n=$((n+1))',
    '  printf "%s" "$n" > "$FAKE_COUNTER"',
    '  printf "run-%s" "$n"',
    'elif [ "$mode" = "timestamp" ]; then',
    '  printf "%s" \'[{"scenario":"s1","pages":[{"text":"builtAt 2026-11-09T18:30:00"}]}]\'',
    'elif [ -n "$FAKE_KOTLIN_STDOUT" ]; then',
    '  printf "%s" "$FAKE_KOTLIN_STDOUT"',
    'else',
    '  printf "%s" \'[{"scenario":"s1","pages":[{"text":"hello"}]}]\'',
    'fi',
    'if [ -n "$FAKE_KOTLIN_STDERR" ]; then echo "$FAKE_KOTLIN_STDERR" >&2; fi',
    'if [ -z "$FAKE_KOTLIN_EXIT" ]; then FAKE_KOTLIN_EXIT=0; fi',
    'exit $FAKE_KOTLIN_EXIT',
    '',
  ].join('\n');
  writeFileSync(join(bin, 'kotlinc'), kotlinc, 'utf8');
  writeFileSync(join(bin, 'kotlin'), kotlin, 'utf8');
  chmodSync(join(bin, 'kotlinc'), 0o755);
  chmodSync(join(bin, 'kotlin'), 0o755);
  return bin;
}

function makeFixture(t: TestHooks, mainSource: string, mainFileName = 'Main.kt') {
  const root = makeTmp(t);
  const src = join(root, 'src');
  mkdirSync(src, { recursive: true });
  const main = join(src, mainFileName);
  writeFileSync(main, mainSource, 'utf8');
  return { root, src, main, out: join(root, 'out'), logs: join(root, 'logs') };
}

function runGen(
  args: string[],
  cwd: string,
  envOverride: Record<string, string> = {},
): RunResult {
  const res = spawnSync(process.execPath, [genGoldenPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...envOverride },
    timeout: RUN_GEN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  return {
    code: res.status,
    stdout: res.stdout ?? '',
    // 超时/被信号杀掉时补一行诊断：既有断言都拼 res.stdout + res.stderr，红的时候直接看得见原因，
    // 而不是 code=null + 空 stderr。
    stderr: (res.stderr ?? '') + spawnFailureNote(res, RUN_GEN_TIMEOUT_MS),
  };
}

/** 把 spawnSync 的超时/信号终止翻译成一行可读诊断；正常结束返回空串。 */
function spawnFailureNote(res: { error?: { code?: string } | null; signal?: string | null }, limitMs: number): string {
  if (res.error !== undefined && res.error !== null && res.error.code === 'ETIMEDOUT') {
    return '\n[runGen] 超过 ' + limitMs + 'ms 未结束，已用 ' + String(res.signal ?? 'SIGKILL') + ' 终止（工具链挂起或在等 IO）\n';
  }
  if (res.signal !== undefined && res.signal !== null) {
    return '\n[runGen] 被信号 ' + res.signal + ' 终止（未触发超时）\n';
  }
  return '';
}

function fakeEnv(toolchainBin: string, extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: toolchainBin + ':' + (process.env.PATH ?? ''), ...extra };
}

function baseArgs(fixture: { src: string; main: string; out: string; logs: string }): string[] {
  return [
    '--lang', 'jvm',
    '--src', fixture.src,
    '--main', fixture.main,
    '--out', fixture.out,
    '--logs', fixture.logs,
  ];
}

function readJson(path: string): GenReport {
  return JSON.parse(readFileSync(path, 'utf8')) as GenReport;
}

function humanLines(stdout: string): string[] {
  return stdout.split('\n').filter((line) => line.trim() !== '');
}

function logOf(fixtureRoot: string, report: GenReport): string {
  const path = String(report.logPath);
  return isAbsolute(path) ? path : join(fixtureRoot, path);
}

const TOP_LEVEL_MAIN = [
  'package fixture',
  '',
  'fun main() {',
  '    println("hello")',
  '}',
  '',
].join('\n');

const OBJECT_MAIN = [
  'package fixture',
  '',
  'object Main {',
  '    @JvmStatic',
  '    fun main(args: Array<String>) {',
  '        println("hello")',
  '    }',
  '}',
  '',
].join('\n');

// ---------------------------------------------------------------------------
// 参数校验 / 缺 harness
// ---------------------------------------------------------------------------

test('参数校验：缺 --lang、非 jvm、缺 --src、目录不存在、未知参数 → exit 2', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const badArgs: string[][] = [
    [],
    ['--lang', 'dart', '--src', fixture.src],
    ['--lang', 'jvm'],
    ['--lang', 'jvm', '--src', join(fixture.root, 'nope')],
    ['--lang', 'jvm', '--src', fixture.src, '--bogus'],
    ['--lang', 'jvm', '--src', fixture.src, '--main'],
    ['--lang', 'jvm', '--src', fixture.src, '--main', fixture.main, '--timeout', 'abc'],
  ];
  for (const args of badArgs) {
    const res = runGen(args, fixture.root);
    assert.equal(res.code, 2, '应报用法错误：' + JSON.stringify(args));
    assert.match(res.stderr, /gen-golden: /);
  }
});

test('越界防护：--out 在 --src 内 / 等于 --src / --logs 在 --src 内 → exit 2 且不写文件', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const before = readdirSync(fixture.src).sort();
  const cases: string[][] = [
    ['--out', join(fixture.src, 'generated'), '--logs', fixture.logs],
    ['--out', fixture.src, '--logs', fixture.logs],
    ['--out', fixture.out, '--logs', join(fixture.src, 'logs')],
  ];
  for (const extra of cases) {
    const res = runGen(['--lang', 'jvm', '--src', fixture.src, '--main', fixture.main, ...extra], fixture.root);
    assert.equal(res.code, 2, '越界应 exit 2：' + JSON.stringify(extra) + '\n' + res.stdout + res.stderr);
    assert.match(res.stderr, /不能等于或位于 --src 内|不能位于 --src 内/);
  }
  assert.deepEqual(readdirSync(fixture.src).sort(), before, '--src 目录内容不得变化');
  assert.equal(existsSync(join(fixture.src, 'generated')), false);
  assert.equal(existsSync(join(fixture.src, 'logs')), false);
});

test('越界防护优先于缺 harness：--out 在 --src 内时 exit 2、不写骨架', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const res = runGen(
    ['--lang', 'jvm', '--src', fixture.src, '--out', join(fixture.src, 'out'), '--logs', fixture.logs],
    fixture.root,
  );
  assert.equal(res.code, 2, res.stdout + res.stderr);
  assert.equal(existsSync(join(fixture.src, 'out', 'Main.kt')), false);
});

test('--src . 时默认 --out 落在 src 内 → exit 2；显式指到外部才可运行', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);

  const blocked = runGen(
    ['--lang', 'jvm', '--src', '.', '--main', fixture.main, '--logs', fixture.logs],
    fixture.root,
  );
  assert.equal(blocked.code, 2, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /--out 不能等于或位于 --src 内/);

  // --src . 时 src 覆盖整个 cwd，out/logs 必须显式指到 cwd 之外
  const outside = makeTmp(t);
  const allowed = runGen(
    ['--lang', 'jvm', '--src', '.', '--main', fixture.main,
      '--out', join(outside, 'out'), '--logs', join(outside, 'logs')],
    fixture.root,
    fakeEnv(toolchain),
  );
  assert.equal(allowed.code, 0, allowed.stdout + allowed.stderr);
});

test('缺 harness：exit 4，复制骨架到 <out>/Main.kt，未生成 golden', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const reportPath = join(fixture.root, 'report.json');
  const res = runGen(
    ['--lang', 'jvm', '--src', fixture.src, '--out', fixture.out, '--logs', fixture.logs, '--json', '--report', reportPath],
    fixture.root,
  );
  assert.equal(res.code, 4, res.stdout + res.stderr);

  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'harness');
  assert.equal(report.goldenPath, null);
  assert.ok(report.skeletonPath !== undefined && report.skeletonPath.endsWith(join('out', 'Main.kt')));
  assert.ok(existsSync(join(fixture.out, 'Main.kt')), '骨架应复制到 <out>/Main.kt');
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
  assert.deepEqual(readJson(reportPath), report);
  assert.match(readFileSync(join(fixture.out, 'Main.kt'), 'utf8'), /object Main|fun main/);
});

test('缺 harness（人类输出）：exit 4 且给出骨架路径与 TODO', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const missingMain = join(fixture.src, 'NotThere.kt');
  const res = runGen(
    ['--lang', 'jvm', '--src', fixture.src, '--main', missingMain, '--out', fixture.out, '--logs', fixture.logs],
    fixture.root,
    fakeEnv(makeFakeToolchain(t)),
  );
  assert.equal(res.code, 4, res.stdout + res.stderr);
  assert.match(res.stdout, /harness/);
  assert.match(res.stdout, /TODO/);
  assert.match(res.stdout, /HARNESS/);
  assert.ok(existsSync(join(fixture.out, 'Main.kt')));
});

test('--main 必须在 --src 内：src 内成功；src 外 exit 2 fail-fast，不写骨架/golden', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const inside = runGen(baseArgs(fixture), fixture.root, fakeEnv(toolchain));
  assert.equal(inside.code, 0, inside.stdout + inside.stderr);

  const outsideMain = join(fixture.root, 'MainOutside.kt');
  writeFileSync(outsideMain, TOP_LEVEL_MAIN, 'utf8');
  const outsideOut = join(fixture.root, 'out-outside');
  const outsideLogs = join(fixture.root, 'logs-outside');
  const outside = runGen([
    '--lang', 'jvm',
    '--src', fixture.src,
    '--main', outsideMain,
    '--out', outsideOut,
    '--logs', outsideLogs,
  ], fixture.root, fakeEnv(toolchain));
  assert.equal(outside.code, 2, outside.stdout + outside.stderr);
  assert.match(outside.stderr, /--main 必须位于 --src 目录内/);
  assert.match(outside.stderr, /找不到主类/);
  assert.equal(existsSync(join(outsideOut, 'Main.kt')), false, '不得写骨架');
  assert.equal(existsSync(join(outsideOut, 'golden.json')), false, '不得写 golden');
});

// ---------------------------------------------------------------------------
// 成功路径 / 报告字段 / golden 字节
// ---------------------------------------------------------------------------

test('成功：exit 0，报告字段完整，golden 与 stdout 逐字节一致', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const reportPath = join(fixture.root, 'report.json');
  const expectedOutput = '[{"scenario":"s1","pages":[{"text":"hello"}]}]';
  const argsPath = join(fixture.root, 'kotlin-args.txt');

  const res = runGen(
    [...baseArgs(fixture), '--json', '--report', reportPath],
    fixture.root,
    fakeEnv(toolchain, {
      FAKE_KOTLIN_STDOUT: expectedOutput,
      FAKE_KOTLIN_ARGS: argsPath,
    }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);

  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, true);
  assert.equal(report.lang, 'jvm');
  assert.equal(report.package, 'fixture');
  assert.equal(report.mainClass, 'MainKt');
  assert.equal(report.runs, 2);
  assert.equal(report.stable, true);
  assert.equal(report.compile.exitCode, 0);
  assert.equal(typeof report.compile.durationMs, 'number');
  assert.equal(report.run.exitCode, 0);
  assert.equal(typeof report.run.durationMs, 'number');
  assert.deepEqual(report.warnings, []);
  assert.equal(typeof report.classesDir, 'string');
  assert.equal(typeof report.goldenPath, 'string');
  assert.equal(report.goldenFormat, 'json', '契约通过时 goldenFormat=json');
  assert.equal(report.goldenBytes, Buffer.byteLength(expectedOutput));
  assert.equal(typeof report.goldenSha256, 'string');
  assert.match(String(report.logPath), /gen-golden\.log$/);
  assert.ok(existsSync(join(fixture.out, 'golden.json')));
  assert.equal(readFileSync(join(fixture.out, 'golden.json'), 'utf8'), expectedOutput);

  // 主类名按 Kotlin 约定推出（顶层 fun main → MainKt）
  assert.match(readFileSync(argsPath, 'utf8'), /fixture\.MainKt/);

  // 日志落盘：编译 + 两次运行
  const log = readFileSync(logOf(fixture.root, report), 'utf8');
  assert.match(log, /# 编译（kotlinc）/);
  assert.match(log, /# 运行 #1（kotlin）/);
  assert.match(log, /# 运行 #2（kotlin）/);

  // --json 与 --report 是同一份
  assert.deepEqual(readJson(reportPath), report);
});

test('成功（人类输出）：≤10 行，含包名/耗时/一致/golden/日志', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const res = runGen(baseArgs(fixture), fixture.root, fakeEnv(toolchain));
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const lines = humanLines(res.stdout);
  assert.ok(lines.length <= 10, '人类摘要应 ≤10 行，实际 ' + lines.length);
  assert.match(res.stdout, /fixture\.MainKt/);
  assert.match(res.stdout, /编译\s+kotlinc/);
  assert.match(res.stdout, /运行\s+kotlin 两次/);
  assert.match(res.stdout, /逐字节一致/);
  assert.match(res.stdout, /golden/);
  assert.match(res.stdout, /日志/);
  assert.match(res.stdout, /结果: OK/);
});

test('object Main：主类名是 Main（不是 MainKt）', (t) => {
  const fixture = makeFixture(t, OBJECT_MAIN);
  const toolchain = makeFakeToolchain(t);
  const res = runGen([...baseArgs(fixture), '--json'], fixture.root, fakeEnv(toolchain));
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.mainClass, 'Main');
});

test('--package 覆盖 Main.kt 里的 package', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const argsPath = join(fixture.root, 'kotlin-args.txt');
  const res = runGen(
    [...baseArgs(fixture), '--package', 'other.pkg', '--json'],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_ARGS: argsPath }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.package, 'other.pkg');
  assert.match(readFileSync(argsPath, 'utf8'), /other\.pkg\.MainKt/);
});

// ---------------------------------------------------------------------------
// golden 契约（jvm 与 transcribe-pack --golden / verify-fidelity 一致）
// ---------------------------------------------------------------------------

test('golden 契约：jvm stdout 不是 [{scenario,pages:[{text}]}] → exit 1，报形状+最小示例且不写 golden', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const reportPath = join(fixture.root, 'report.json');
  const res = runGen(
    [...baseArgs(fixture), '--json', '--report', reportPath],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_STDOUT: 's1 g1|root|0|true' }),
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'golden');
  assert.equal(report.goldenFormat, 'json');
  assert.equal(report.goldenPath, null, '契约不符不得写 golden');
  assert.match(report.message, /golden 契约/);
  assert.match(report.message, /\[\{ "scenario"/, '错误信息必须给出契约形状：' + report.message);
  assert.equal(report.goldenContract?.example, '[{"scenario":"s1","pages":[{"text":"a"}]}]', '错误信息必须给出最小示例');
  assert.match(String(report.goldenContract?.error), /不是合法 JSON/);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
  assert.equal(existsSync(join(fixture.out, 'golden.txt')), false);
  assert.match(readFileSync(logOf(fixture.root, report), 'utf8'), /契约不符/);
  assert.deepEqual(readJson(reportPath), report);

  // 旧式顶层对象（jvm harness 常见写法）同样被拒，并点明「必须是数组」
  const objectCase = runGen(
    [...baseArgs(fixture), '--json'],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_STDOUT: '{"scenario":"s1","pages":[]}' }),
  );
  assert.equal(objectCase.code, 1);
  assert.match(JSON.parse(objectCase.stdout).goldenContract.error, /顶层必须是 JSON 数组/);
});

test('--allow-text：纯文本 golden 显式放行 → exit 0，写 golden.txt 且 goldenFormat=text（不伪装成 json）', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const reportPath = join(fixture.root, 'report.json');
  const text = 's1 g1|root|0|true';
  const res = runGen(
    [...baseArgs(fixture), '--allow-text', '--json', '--report', reportPath],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_STDOUT: text }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, true);
  assert.equal(report.goldenFormat, 'text');
  assert.match(String(report.goldenPath), /golden\.txt$/);
  assert.equal(readFileSync(join(fixture.out, 'golden.txt'), 'utf8'), text);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false, '不得把纯文本伪装成 json');
  assert.ok(report.warnings.some((warning) => warning.startsWith('golden-text：')), 'text 口径必须留 warning：' + JSON.stringify(report.warnings));
  assert.match(readFileSync(logOf(fixture.root, report), 'utf8'), /--allow-text 放行/);
  assert.deepEqual(readJson(reportPath), report);
});

test('--allow-text 只放行纯文本：stdout 已符合契约时仍写 golden.json（goldenFormat=json）', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const res = runGen(
    [...baseArgs(fixture), '--allow-text', '--json'],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_STDOUT: '[{"scenario":"s1","pages":[{"text":"a"}]}]' }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.goldenFormat, 'json');
  assert.ok(existsSync(join(fixture.out, 'golden.json')));
  assert.equal(existsSync(join(fixture.out, 'golden.txt')), false);
});

test('--allow-text 仅 jvm：js-ts 传该参数 exit 2', (t) => {
  const f = makeJsFixture(t, STABLE_JS);
  const res = runGen([...jsArgs(f), '--allow-text'], f.root);
  assert.equal(res.code, 2, res.stdout + res.stderr);
  assert.match(res.stderr, /仅 --lang jvm 支持/);
});

// ---------------------------------------------------------------------------
// 失败路径：不稳定 / 运行失败 / 编译失败 / 旧 golden 清理
// ---------------------------------------------------------------------------

test('输出不稳定：exit 3，两次不一致，不写 golden', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const counter = join(fixture.root, 'counter.txt');
  const reportPath = join(fixture.root, 'report.json');
  const res = runGen(
    [...baseArgs(fixture), '--json', '--report', reportPath],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_MODE: 'unstable', FAKE_COUNTER: counter }),
  );
  assert.equal(res.code, 3, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'stability');
  assert.equal(report.stable, false);
  assert.equal(report.runs, 2);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
  assert.deepEqual(readJson(reportPath), report);
});

test('运行失败：exit 1，报告 stage=run 且 run.exitCode 可见，stderr 进日志', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const res = runGen(
    [...baseArgs(fixture), '--json'],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_EXIT: '7', FAKE_KOTLIN_STDERR: 'boom-from-kotlin' }),
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'run');
  assert.equal(report.run.exitCode, 7);
  assert.equal(report.runs, 1);
  const log = readFileSync(logOf(fixture.root, report), 'utf8');
  assert.match(log, /boom-from-kotlin/);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

test('编译失败：exit 1，stage=compile，日志保留编译器输出', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const res = runGen(
    [...baseArgs(fixture), '--json'],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLINC_EXIT: '2', FAKE_KOTLINC_STDERR: 'expected ; at line 3' }),
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.stage, 'compile');
  assert.equal(report.compile.exitCode, 2);
  assert.equal(report.runs, 0);
  const log = readFileSync(logOf(fixture.root, report), 'utf8');
  assert.match(log, /expected ; at line 3/);
  assert.match(report.message, /退出码 2/);

  // 人类输出也要说清「编译失败 + 日志路径」
  const human = runGen(
    baseArgs(fixture),
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLINC_EXIT: '2', FAKE_KOTLINC_STDERR: 'expected ; at line 3' }),
  );
  assert.equal(human.code, 1);
  assert.match(human.stdout, /编译失败/);
  assert.match(human.stdout, /日志\s+logs\/gen-golden\.log/);
  assert.match(human.stdout, /结果: FAIL/);
});

test('旧 golden 不冒充新结果：先有 golden.json，编译失败后应被清掉', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  mkdirSync(fixture.out, { recursive: true });
  writeFileSync(join(fixture.out, 'golden.json'), 'stale-golden', 'utf8');
  const res = runGen(
    baseArgs(fixture),
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLINC_EXIT: '1' }),
  );
  assert.equal(res.code, 1);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

// ---------------------------------------------------------------------------
// WARN（不阻塞）
// ---------------------------------------------------------------------------

test('输出含时间戳特征：WARN 但不失败（exit 0）', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const reportPath = join(fixture.root, 'report.json');
  const res = runGen(
    [...baseArgs(fixture), '--json', '--report', reportPath],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_MODE: 'timestamp' }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, true);
  assert.ok(report.warnings.length >= 1, '应检测到时间戳特征');
  assert.match(report.warnings.join('；'), /时间戳/);
  assert.deepEqual(readJson(reportPath), report);
});

// ---------------------------------------------------------------------------
// 真实 kotlinc（无工具链时跳过；不依赖 .refs）
// ---------------------------------------------------------------------------

test('真实 kotlinc：小 fixture 编译跑两次并产出 golden', (t) => {
  const probe = spawnSync('kotlinc', ['-version'], {
    encoding: 'utf8',
    timeout: KOTLINC_PROBE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (probe.error !== undefined && probe.error !== null && (probe.error as { code?: string }).code === 'ETIMEDOUT') {
    // 「探活都超时」说明工具链挂起，不是「没装」：判红并写明，不能静默 skip 掉真实编译覆盖。
    assert.fail(
      'kotlinc -version 超过 ' + KOTLINC_PROBE_TIMEOUT_MS + 'ms 未返回（已用 '
      + String(probe.signal ?? 'SIGKILL') + ' 终止）：工具链挂起，不当成「没装 kotlinc」跳过',
    );
  }
  if (probe.error || probe.status !== 0) {
    t.skip('环境里没有 kotlinc，跳过真实编译用例');
    return;
  }
  const fixture = makeFixture(t, OBJECT_MAIN);
  const reportPath = join(fixture.root, 'report.json');
  const res = runGen(
    [...baseArgs(fixture), '--json', '--report', reportPath, '--allow-text'],
    fixture.root,
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = readJson(reportPath);
  assert.equal(report.ok, true);
  assert.equal(report.stable, true);
  assert.equal(report.mainClass, 'Main');
  assert.equal(report.package, 'fixture');
  // 真实 harness 打印的是纯文本 → 契约校验拒绝写成 json，必须显式 --allow-text 落到 golden.txt
  assert.equal(report.goldenFormat, 'text');
  assert.match(String(report.goldenPath), /golden\.txt$/);
  assert.equal(readFileSync(join(fixture.out, 'golden.txt'), 'utf8'), 'hello\n');
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

test('工具链挂起时子套件快速失败并给出超时诊断（不再无限等待）', (t) => {
  // 用一个「探活就挂住」的 kotlinc 模拟真实故障（JVM 冷启动卡死 / 守护进程锁 / IO 停摆）。
  // 子进程跑本套件、只挑真实 kotlinc 那条用例，断言它在探测超时后立刻判红并写明原因：
  // 这是「可见的失败优于无限挂起」的回归钉子——若有人再去掉 timeout，这条会挂到 60s 上限并红。
  const bin = join(makeTmp(t), 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'kotlinc'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  const childEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PATH: bin + ':' + (process.env.PATH ?? ''),
    APK2HAP_KOTLINC_PROBE_TIMEOUT_MS: '300',
  };
  delete childEnv.NODE_TEST_CONTEXT;
  const startedAt = Date.now();
  const res = spawnSync(
    process.execPath,
    ['--test', '--test-name-pattern=真实 kotlinc', 'tests/gen-golden.test.ts'],
    { cwd: repoRoot, encoding: 'utf8', env: childEnv, timeout: 60_000, killSignal: 'SIGKILL' },
  );
  const elapsedMs = Date.now() - startedAt;
  const out = (res.stdout ?? '') + (res.stderr ?? '');
  assert.notEqual(res.status, 0, '挂起的 kotlinc 必须让子套件判红，而不是挂住：\n' + out.slice(0, 3000));
  assert.match(out, /超过 300ms 未返回/, '红的原因必须是可见的超时诊断：\n' + out.slice(0, 3000));
  assert.ok(elapsedMs < 30_000, '子套件应在探测超时后立刻结束，实际 ' + elapsedMs + 'ms');
});

// ---------------------------------------------------------------------------
// issue #72：四个 spawnSync 调用点都要有上限（挂死 → 有诊断的失败，而不是无限等待）
// ---------------------------------------------------------------------------

/** 造「调用即挂住」的假工具链；sleep 秒数故意小，保证「没有超时」时也能自行收尾，用例不会永久卡住。 */
function makeHangingToolchain(t: TestHooks, binaries: string[], sleepSeconds = 5): string {
  const bin = join(makeTmp(t), 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of binaries) {
    writeFileSync(join(bin, name), '#!/bin/sh\nsleep ' + sleepSeconds + '\n', { mode: 0o755 });
  }
  return bin;
}

test('issue #72 编译挂起：300ms 判超时并写明 SIGKILL，不无限等待', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const bin = makeHangingToolchain(t, ['kotlinc']);
  const startedAt = Date.now();
  const res = runGen([...baseArgs(fixture), '--json'], fixture.root, {
    PATH: bin + ':' + (process.env.PATH ?? ''),
    APK2HAP_GEN_GOLDEN_COMPILE_TIMEOUT_MS: '300',
  });
  const elapsedMs = Date.now() - startedAt;
  const out = res.stdout + res.stderr;
  assert.equal(res.code, 1, out);
  assert.match(out, /超过 300ms 未返回，已用 SIGKILL 终止/);
  assert.match(out, /编译/);
  assert.ok(elapsedMs < 10_000, '超时后应立即返回，实际 ' + elapsedMs + 'ms');
});

test('issue #72 main 运行挂起：run 上限 300ms 判超时', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const bin = join(makeTmp(t), 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'kotlinc'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'kotlin'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
  const startedAt = Date.now();
  const res = runGen([...baseArgs(fixture), '--json'], fixture.root, {
    PATH: bin + ':' + (process.env.PATH ?? ''),
    APK2HAP_GEN_GOLDEN_RUN_TIMEOUT_MS: '300',
  });
  const elapsedMs = Date.now() - startedAt;
  const out = res.stdout + res.stderr;
  assert.equal(res.code, 1, out);
  assert.match(out, /超过 300ms 未返回，已用 SIGKILL 终止/);
  assert.match(out, /运行 main/);
  assert.ok(elapsedMs < 10_000, '超时后应立即返回，实际 ' + elapsedMs + 'ms');
});

test('issue #72 js-ts node 探活：1ms 上限也能判超时而不是挂住', (t) => {
  const f = makeJsFixture(t, STABLE_JS);
  const res = runGen([...jsArgs(f), '--json'], f.root, { APK2HAP_GEN_GOLDEN_PROBE_TIMEOUT_MS: '1' });
  const out = res.stdout + res.stderr;
  assert.equal(res.code, 1, out);
  assert.match(out, /超过 1ms 未返回，已用 SIGKILL 终止/);
  assert.match(out, /node --version/);
});

test('issue #72 js-ts harness 挂起：run 上限 300ms 判超时', (t) => {
  const f = makeJsFixture(t, 'setInterval(() => {}, 1000);\n');
  const startedAt = Date.now();
  const res = runGen([...jsArgs(f), '--json'], f.root, { APK2HAP_GEN_GOLDEN_RUN_TIMEOUT_MS: '300' });
  const elapsedMs = Date.now() - startedAt;
  const out = res.stdout + res.stderr;
  assert.equal(res.code, 1, out);
  assert.match(out, /超过 300ms 未返回，已用 SIGKILL 终止/);
  assert.ok(elapsedMs < 10_000, '超时后应立即返回，实际 ' + elapsedMs + 'ms');
});


// ---------------------------------------------------------------------------
// js-ts：node harness（无需编译；--main 所在目录作为源根做越界守卫）
// ---------------------------------------------------------------------------

interface JsFixture {
  root: string;
  harnessDir: string;
  main: string;
  out: string;
  logs: string;
}

function makeJsFixture(t: TestHooks, harnessSource: string, name = 'harness.mjs'): JsFixture {
  const root = makeTmp(t);
  const harnessDir = join(root, 'harness');
  mkdirSync(harnessDir, { recursive: true });
  const main = join(harnessDir, name);
  writeFileSync(main, harnessSource, 'utf8');
  return { root, harnessDir, main, out: join(root, 'out'), logs: join(root, 'logs') };
}

function jsArgs(f: JsFixture): string[] {
  return ['--lang', 'js-ts', '--main', f.main, '--out', f.out, '--logs', f.logs];
}

const STABLE_JS = [
  "const scenarios = [{ name: 's1', input: { n: 3 } }];",
  'const out = scenarios.map((s) => ({ scenario: s.name, results: [{ case: "double", value: s.input.n * 2 }] }));',
  'console.log(JSON.stringify(out));',
  '',
].join('\n');
const STABLE_JS_BYTES = '[{"scenario":"s1","results":[{"case":"double","value":6}]}]\n';

test('js-ts 参数校验：--src/--package/越界 out/logs/坏 timeout/未知参数 → exit 2', (t) => {
  const f = makeJsFixture(t, STABLE_JS);
  const cases: string[][] = [
    ['--lang', 'js-ts', '--main', f.main, '--src', f.harnessDir],
    ['--lang', 'js-ts', '--main', f.main, '--package', 'x'],
    ['--lang', 'js-ts', '--main', f.main, '--out', join(f.harnessDir, 'out')],
    ['--lang', 'js-ts', '--main', f.main, '--logs', join(f.harnessDir, 'logs')],
    ['--lang', 'js-ts', '--main', f.main, '--timeout', 'abc'],
    ['--lang', 'js-ts', '--main', f.main, '--bogus'],
    ['--lang', 'js-ts', '--main'],
  ];
  for (const args of cases) {
    const res = runGen(args, f.root);
    assert.equal(res.code, 2, '应 exit 2：' + JSON.stringify(args) + '\n' + res.stdout + res.stderr);
    assert.match(res.stderr, /gen-golden: /);
  }
  assert.equal(existsSync(join(f.harnessDir, 'out')), false, '越界不得写 --out');
  assert.equal(existsSync(join(f.harnessDir, 'logs')), false, '越界不得写 --logs');
});

test('js-ts 稳定输出：exit 0，golden 与 stdout 逐字节一致，报告字段完整', (t) => {
  const f = makeJsFixture(t, STABLE_JS);
  const reportPath = join(f.root, 'report.json');
  const res = runGen([...jsArgs(f), '--json', '--report', reportPath], f.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, true);
  assert.equal(report.lang, 'js-ts');
  assert.equal(report.src, null);
  assert.equal(report.main, join('harness', 'harness.mjs'));
  assert.equal(report.package, null);
  assert.equal(report.mainClass, null);
  assert.equal(report.classesDir, null);
  assert.match(String(report.nodeVersion), /^v\d+\./);
  assert.equal(report.runs, 2);
  assert.equal(report.stable, true);
  assert.equal(report.compile.exitCode, 0);
  assert.equal(typeof report.compile.durationMs, 'number');
  assert.equal(report.run.exitCode, 0);
  assert.equal(typeof report.run.durationMs, 'number');
  assert.ok(Array.isArray(report.runDurations) && report.runDurations.length === 2);
  assert.equal(report.goldenBytes, Buffer.byteLength(STABLE_JS_BYTES));
  assert.match(String(report.goldenPath), /golden\.json$/);
  assert.equal(readFileSync(join(f.out, 'golden.json'), 'utf8'), STABLE_JS_BYTES);
  assert.equal(readFileSync(join(f.out, 'golden.json')).length, Buffer.byteLength(STABLE_JS_BYTES));
  assert.equal(typeof report.goldenSha256, 'string');
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(readJson(reportPath), report);
  assert.deepEqual(readdirSync(f.harnessDir), ['harness.mjs'], '不得往 harness 源根写文件');
  const log = readFileSync(logOf(f.root, report), 'utf8');
  assert.match(log, /# 运行环境（node --version）/);
  assert.match(log, /# 运行 #1（node）/);
  assert.match(log, /# 运行 #2（node）/);
});

test('js-ts golden 契约：纯文本/顶层对象/缺 items 数组 → exit 1，报形状且不写 golden', (t) => {
  const cases: { source: string; match: RegExp }[] = [
    { source: "console.log('s1 g1|root|0|true');\n", match: /不是合法 JSON/ },
    { source: 'console.log(JSON.stringify({ scenario: "s1", results: [] }));\n', match: /顶层必须是 JSON 数组/ },
    { source: 'console.log(JSON.stringify([{ scenario: "s1", result: 6 }]));\n', match: /缺 items 数组/ },
  ];
  for (const item of cases) {
    const f = makeJsFixture(t, item.source);
    const res = runGen([...jsArgs(f), '--json'], f.root);
    assert.equal(res.code, 1, item.source + res.stdout + res.stderr);
    const report = JSON.parse(res.stdout) as GenReport;
    assert.equal(report.ok, false);
    assert.equal(report.stage, 'golden');
    assert.equal(report.goldenFormat, 'json');
    assert.equal(report.goldenPath, null);
    assert.match(report.message, /golden 契约/);
    assert.match(report.message, /results/, '错误信息必须给出 js-ts 形状');
    assert.match(String(report.goldenContract?.expected), /pages/);
    assert.match(String(report.goldenContract?.error), item.match);
    assert.equal(existsSync(join(f.out, 'golden.json')), false);
    assert.match(readFileSync(logOf(f.root, report), 'utf8'), /契约不符/);
  }
});

test('js-ts golden 契约：pages[] 兼容保留 → exit 0，但 stderr 必须有一行弃用警告（不静默通过）', (t) => {
  const warning = '警告：js-ts golden 使用 pages[]，规范形状为 results[{case,value}]；兼容保留，建议迁移';
  const legacy = makeJsFixture(t, 'console.log(JSON.stringify([{ scenario: "s1", pages: [{ text: "a" }] }]));\n');
  const res = runGen([...jsArgs(legacy), '--json'], legacy.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.ok(res.stderr.includes(warning), '兼容形状必须打 stderr 警告：' + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, true);
  assert.equal(report.goldenFormat, 'json');
  assert.ok(existsSync(join(legacy.out, 'golden.json')));
  assert.match(readFileSync(logOf(legacy.root, report), 'utf8'), /兼容保留，建议迁移/);

  // 规范 results[] 不应出现该警告
  const canonical = makeJsFixture(t, 'console.log(JSON.stringify([{ scenario: "s1", results: [{ case: "c", value: 1 }] }]));\n');
  const ok = runGen([...jsArgs(canonical), '--json'], canonical.root);
  assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  assert.ok(!ok.stderr.includes(warning), '规范形状不得打兼容警告：' + ok.stderr);
});

test('golden 契约：items 为空数组 → exit 1（jvm pages[] / js-ts results[] 同口径）', (t) => {
  const js = makeJsFixture(t, 'console.log(JSON.stringify([{ scenario: "s1", results: [] }]));\n');
  const jsRes = runGen([...jsArgs(js), '--json'], js.root);
  assert.equal(jsRes.code, 1, jsRes.stdout + jsRes.stderr);
  const jsReport = JSON.parse(jsRes.stdout) as GenReport;
  assert.equal(jsReport.stage, 'golden');
  assert.match(String(jsReport.goldenContract?.error), /items 数组不能为空/);
  assert.equal(existsSync(join(js.out, 'golden.json')), false);

  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeToolchain(t);
  const jvmRes = runGen(
    [...baseArgs(fixture), '--json'],
    fixture.root,
    fakeEnv(toolchain, { FAKE_KOTLIN_STDOUT: '[{"scenario":"s1","pages":[]}]' }),
  );
  assert.equal(jvmRes.code, 1, jvmRes.stdout + jvmRes.stderr);
  const jvmReport = JSON.parse(jvmRes.stdout) as GenReport;
  assert.ok(String(jvmReport.goldenContract?.error).includes('pages[] 不能为空'), String(jvmReport.goldenContract?.error));
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

test('js-ts 人类输出：≤10 行，含 node/耗时/一致/golden/日志', (t) => {
  const f = makeJsFixture(t, STABLE_JS);
  const res = runGen(jsArgs(f), f.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const lines = humanLines(res.stdout);
  assert.ok(lines.length <= 10, '人类摘要应 ≤10 行，实际 ' + lines.length);
  assert.match(res.stdout, /lang=js-ts/);
  assert.match(res.stdout, /node v\d+\./);
  assert.match(res.stdout, /运行\s+node 两次/);
  assert.match(res.stdout, /逐字节一致/);
  assert.match(res.stdout, /golden/);
  assert.match(res.stdout, /日志/);
  assert.match(res.stdout, /结果: OK/);
});

test('js-ts 支持 .js harness（CommonJS 亦可）', (t) => {
  const f = makeJsFixture(t, "console.log(JSON.stringify([{ scenario: 's1', results: [{ case: 'c', value: 'ok' }] }]));\n", 'harness.js');
  const res = runGen(jsArgs(f), f.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(readFileSync(join(f.out, 'golden.json'), 'utf8'), '[{"scenario":"s1","results":[{"case":"c","value":"ok"}]}]\n');
});

test('js-ts 输出不稳定：exit 3，两次不一致，不写 golden', (t) => {
  const f = makeJsFixture(t, "console.log(JSON.stringify([{ scenario: 's1', results: [{ case: 'r', value: Math.random() }] }]));\n");
  const reportPath = join(f.root, 'report.json');
  const res = runGen([...jsArgs(f), '--json', '--report', reportPath], f.root);
  assert.equal(res.code, 3, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'stability');
  assert.equal(report.stable, false);
  assert.equal(report.runs, 2);
  assert.equal(existsSync(join(f.out, 'golden.json')), false);
  assert.deepEqual(readJson(reportPath), report);
});

test('js-ts 语法错误：exit 1，stage=run，日志保留 SyntaxError，不写 golden', (t) => {
  const f = makeJsFixture(t, "console.log('oops'\n");
  const res = runGen([...jsArgs(f), '--json'], f.root);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'run');
  assert.notEqual(report.run.exitCode, 0);
  assert.equal(report.runs, 1);
  assert.equal(existsSync(join(f.out, 'golden.json')), false);
  const log = readFileSync(logOf(f.root, report), 'utf8');
  assert.match(log, /SyntaxError|Unexpected/);
});

test('js-ts 缺 harness：exit 4，骨架复制到 <out>/harness.mjs，未生成 golden', (t) => {
  const f = makeJsFixture(t, STABLE_JS);
  const reportPath = join(f.root, 'report.json');
  const res = runGen(
    ['--lang', 'js-ts', '--out', f.out, '--logs', f.logs, '--json', '--report', reportPath],
    f.root,
  );
  assert.equal(res.code, 4, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'harness');
  assert.equal(report.goldenPath, null);
  assert.match(String(report.skeletonPath), /harness\.mjs$/);
  assert.equal(typeof report.skeletonSource, 'string');
  assert.ok(existsSync(join(f.out, 'harness.mjs')));
  assert.equal(existsSync(join(f.out, 'golden.json')), false);
  assert.match(readFileSync(join(f.out, 'harness.mjs'), 'utf8'), /console\.log\(JSON\.stringify\(out\)\)/);
  assert.deepEqual(readJson(reportPath), report);

  const human = runGen(['--lang', 'js-ts', '--out', join(f.root, 'out2'), '--logs', f.logs], f.root);
  assert.equal(human.code, 4);
  assert.match(human.stdout, /TODO/);
  assert.match(human.stdout, /HARNESS/);
});

test('js-ts 缺 harness（--main 不存在）→ exit 4；越界优先 → exit 2 且不写骨架', (t) => {
  const f = makeJsFixture(t, STABLE_JS);
  const missing = join(f.harnessDir, 'Nope.mjs');
  const ok = runGen(['--lang', 'js-ts', '--main', missing, '--out', f.out, '--logs', f.logs, '--json'], f.root);
  assert.equal(ok.code, 4, ok.stdout + ok.stderr);
  assert.ok(existsSync(join(f.out, 'harness.mjs')));

  const blocked = runGen(
    ['--lang', 'js-ts', '--main', missing, '--out', join(f.harnessDir, 'out'), '--logs', f.logs],
    f.root,
  );
  assert.equal(blocked.code, 2, blocked.stdout + blocked.stderr);
  assert.equal(existsSync(join(f.harnessDir, 'out', 'harness.mjs')), false);
});

test('js-ts 旧 golden 不冒充新结果：运行失败后应被清掉', (t) => {
  const f = makeJsFixture(t, "throw new Error('boom');\n");
  mkdirSync(f.out, { recursive: true });
  writeFileSync(join(f.out, 'golden.json'), 'stale-golden', 'utf8');
  const res = runGen(jsArgs(f), f.root);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.equal(existsSync(join(f.out, 'golden.json')), false);
});

test('js-ts 输出含时间戳：WARN 但不失败（exit 0）', (t) => {
  const f = makeJsFixture(t, "console.log(JSON.stringify([{ scenario: 's1', results: [{ case: 'builtAt', value: '2026-11-09T18:30:00' }] }]));\n");
  const res = runGen([...jsArgs(f), '--json'], f.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.ok(report.warnings.length >= 1, '应检测到时间戳特征');
  assert.match(report.warnings.join('；'), /时间戳/);
});

test('js-ts 真实 node：3 行 harness 导入 .ts 纯逻辑并产出 golden', (t) => {
  const root = makeTmp(t);
  const srcDir = join(root, 'src');
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(join(srcDir, 'math.ts'), 'export const double = (n: number): number => n * 2;\n', 'utf8');
  const harnessDir = join(root, 'harness');
  mkdirSync(harnessDir, { recursive: true });
  const main = join(harnessDir, 'harness.mjs');
  writeFileSync(main, [
    "import { double } from '../src/math.ts';",
    'const input = 21;',
    "console.log(JSON.stringify([{ scenario: 's1', results: [{ case: 'double', value: double(input) }] }]));",
    '',
  ].join('\n'), 'utf8');
  const out = join(root, 'out');
  const res = runGen(['--lang', 'js-ts', '--main', main, '--out', out, '--logs', join(root, 'logs')], root);
  if (res.code !== 0 && /type stripp|Unknown file extension|ERR_UNKNOWN_FILE_EXTENSION|ERR_UNSUPPORTED/i.test(res.stdout + res.stderr)) {
    t.skip('当前 node 不支持直接 import .ts（需 Node >=22.18 默认 type stripping）');
    return;
  }
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(readFileSync(join(out, 'golden.json'), 'utf8'), '[{"scenario":"s1","results":[{"case":"double","value":42}]}]\n');
});


// ---------------------------------------------------------------------------
// manualExtractions：boundary 符号 → stub / 替换片段（jvm）
// ---------------------------------------------------------------------------

interface BoundaryFixture {
  root: string;
  src: string;
  main: string;
  out: string;
  logs: string;
  manualPath: string;
}

/** 假 kotlinc：按 FAKE_BOUNDARY_MODE 模拟 boundary 未解析/已被 stub/替换修复。 */
function makeBoundaryToolchain(t: TestHooks): string {
  const bin = join(makeTmp(t), 'bin');
  mkdirSync(bin, { recursive: true });
  const script = [
    '#!/bin/sh',
    'src="$1"',
    'mode="$FAKE_BOUNDARY_MODE"',
    'if [ "$mode" = "always-unresolved" ]; then',
    '  echo "$src/app/Use.kt:3:20: error: unresolved reference \'AppLog\'." >&2',
    '  echo "$src/app/Use.kt:4:24: error: unresolved reference \'BuildConfig\'." >&2',
    '  exit 1',
    'fi',
    'if [ "$mode" = "partial" ]; then',
    '  if [ ! -f "$src/stub/AppLog.kt" ]; then',
    '    echo "$src/app/Use.kt:3:20: error: unresolved reference \'AppLog\'." >&2',
    '  fi',
    '  echo "$src/app/Use.kt:4:24: error: unresolved reference \'BuildConfig\'." >&2',
    '  exit 1',
    'fi',
    'if [ "$mode" = "stub" ]; then',
    '  if [ ! -f "$src/stub/AppLog.kt" ]; then',
    '    echo "$src/app/Use.kt:3:20: error: unresolved reference \'AppLog\'." >&2',
    '    exit 1',
    '  fi',
    '  exit 0',
    'fi',
    'if [ "$mode" = "replacement" ]; then',
    '  if ! grep -q "val debug = false" "$src/app/Use.kt"; then',
    '    echo "$src/app/Use.kt:4:24: error: unresolved reference \'BuildConfig\'." >&2',
    '    exit 1',
    '  fi',
    '  exit 0',
    'fi',
    'exit 0',
    '',
  ].join('\n');
  const kotlin = [
    '#!/bin/sh',
    'printf \'[{"scenario":"s1","pages":[{"text":"ok"}]}]\'',
    '',
  ].join('\n');
  writeFileSync(join(bin, 'kotlinc'), script, 'utf8');
  writeFileSync(join(bin, 'kotlin'), kotlin, 'utf8');
  chmodSync(join(bin, 'kotlinc'), 0o755);
  chmodSync(join(bin, 'kotlin'), 0o755);
  return bin;
}

function makeBoundaryFixture(t: TestHooks): BoundaryFixture {
  const root = makeTmp(t);
  const src = join(root, 'src');
  mkdirSync(join(src, 'app'), { recursive: true });
  const main = join(src, 'Main.kt');
  writeFileSync(main, 'package fixture\nfun main() { println("{}") }\n', 'utf8');
  writeFileSync(join(src, 'app', 'Use.kt'), [
    'package fixture.app',
    'object Use {',
    '  val log = AppLog',
    '  val debug = BuildConfig.DEBUG',
    '}',
    '',
  ].join('\n'), 'utf8');
  return { root, src, main, out: join(root, 'out'), logs: join(root, 'logs'), manualPath: join(root, 'manual.json') };
}

function writeManual(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function boundaryArgs(fixture: BoundaryFixture): string[] {
  return ['--lang', 'jvm', '--src', fixture.src, '--main', fixture.main,
    '--out', fixture.out, '--logs', fixture.logs, '--json'];
}

test('manualExtractions stub：临时副本应用后编译通过，原 src 不被污染', (t) => {
  const fixture = makeBoundaryFixture(t);
  const toolchain = makeBoundaryToolchain(t);
  writeManual(fixture.manualPath, {
    version: 1,
    boundarySymbols: ['AppLog'],
    stubs: [{ symbol: 'AppLog', path: 'stub/AppLog.kt', content: 'package fixture.stub\nobject AppLog\n' }],
  });
  const res = runGen([...boundaryArgs(fixture), '--manual-extractions', fixture.manualPath], fixture.root,
    fakeEnv(toolchain, { FAKE_BOUNDARY_MODE: 'stub' }));
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.ok, true);
  assert.equal(report.manualExtractions?.failClosed, false);
  assert.equal(report.manualExtractions?.stubsApplied.length, 1);
  assert.equal(report.manualExtractions?.stubsApplied[0].path, 'stub/AppLog.kt');
  assert.ok(existsSync(join(fixture.out, '.src-manual', 'stub', 'AppLog.kt')));
  assert.equal(existsSync(join(fixture.src, 'stub')), false, '原 --src 不得出现 stub');
  assert.equal(readFileSync(join(fixture.src, 'app', 'Use.kt'), 'utf8').includes('AppLog'), true);
  assert.ok(existsSync(join(fixture.out, 'golden.json')));
  const log = readFileSync(logOf(fixture.root, report), 'utf8');
  assert.match(log, /# manualExtractions/);
  assert.match(log, /# stub {2}stub\/AppLog\.kt/);
});

test('manualExtractions replacements：替换片段应用到临时副本后编译通过', (t) => {
  const fixture = makeBoundaryFixture(t);
  const toolchain = makeBoundaryToolchain(t);
  writeManual(fixture.manualPath, {
    version: 1,
    replacements: [{ symbol: 'BuildConfig', file: 'app/Use.kt', find: 'BuildConfig.DEBUG', replace: 'false', count: 1 }],
  });
  const res = runGen([...boundaryArgs(fixture), '--manual-extractions', fixture.manualPath], fixture.root,
    fakeEnv(toolchain, { FAKE_BOUNDARY_MODE: 'replacement' }));
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.manualExtractions?.replacementsApplied.length, 1);
  assert.equal(report.manualExtractions?.replacementsApplied[0].occurrences, 1);
  assert.match(readFileSync(join(fixture.out, '.src-manual', 'app', 'Use.kt'), 'utf8'), /val debug = false/);
  assert.match(readFileSync(join(fixture.src, 'app', 'Use.kt'), 'utf8'), /BuildConfig\.DEBUG/);
  assert.ok(existsSync(join(fixture.out, 'golden.json')));
});

test('manualExtractions 外部 stub 文件：复制进临时副本并编译通过', (t) => {
  const fixture = makeBoundaryFixture(t);
  const toolchain = makeBoundaryToolchain(t);
  const stubDir = join(fixture.root, 'stub-files');
  mkdirSync(stubDir, { recursive: true });
  writeFileSync(join(stubDir, 'AppLog.kt'), 'package fixture.stub\nobject AppLog\n', 'utf8');
  writeManual(fixture.manualPath, {
    version: 1,
    stubs: [{ symbol: 'AppLog', path: 'stub/AppLog.kt', stub: 'stub-files/AppLog.kt' }],
  });
  const res = runGen([...boundaryArgs(fixture), '--manual-extractions', fixture.manualPath], fixture.root,
    fakeEnv(toolchain, { FAKE_BOUNDARY_MODE: 'stub' }));
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.manualExtractions?.stubsApplied[0].source, 'file');
});

test('未解析引用 fail-closed：无 manual 也输出精确 file:line:col + symbol 清单', (t) => {
  const fixture = makeBoundaryFixture(t);
  const toolchain = makeBoundaryToolchain(t);
  const res = runGen(boundaryArgs(fixture), fixture.root, fakeEnv(toolchain, { FAKE_BOUNDARY_MODE: 'always-unresolved' }));
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.stage, 'compile');
  assert.equal(report.unresolvedReferences?.length, 2);
  const first = report.unresolvedReferences?.[0];
  assert.equal(first?.file, 'app/Use.kt');
  assert.equal(first?.line, 3);
  assert.equal(first?.column, 20);
  assert.equal(first?.symbol, 'AppLog');
  assert.equal(report.unresolvedReferences?.[1].symbol, 'BuildConfig');
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
  assert.match(report.message, /fail-closed/);
  const human = runGen(boundaryArgs(fixture).slice(0, -1), fixture.root, fakeEnv(toolchain, { FAKE_BOUNDARY_MODE: 'always-unresolved' }));
  assert.equal(human.code, 1);
  assert.match(human.stdout, /fail-closed/);
  assert.match(human.stdout, /unresolvedReferences/);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

test('manualExtractions 部分覆盖：剩余引用仍 fail-closed 并保留精确清单', (t) => {
  const fixture = makeBoundaryFixture(t);
  const toolchain = makeBoundaryToolchain(t);
  writeManual(fixture.manualPath, {
    version: 1,
    stubs: [{ symbol: 'AppLog', path: 'stub/AppLog.kt', content: 'package fixture.stub\nobject AppLog\n' }],
  });
  const res = runGen([...boundaryArgs(fixture), '--manual-extractions', fixture.manualPath], fixture.root,
    fakeEnv(toolchain, { FAKE_BOUNDARY_MODE: 'partial' }));
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.manualExtractions?.stubsApplied.length, 1);
  assert.equal(report.manualExtractions?.failClosed, true);
  assert.equal(report.manualExtractions?.unresolved.length, 1);
  assert.equal(report.manualExtractions?.unresolved[0].symbol, 'BuildConfig');
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

test('manualExtractions 配置错误：缺失/坏 JSON/未知字段/越界/覆盖源码/重复路径/未命中 → exit 2', (t) => {
  const fixture = makeBoundaryFixture(t);
  const toolchain = makeBoundaryToolchain(t);
  const base = [...boundaryArgs(fixture), '--manual-extractions'];
  const cases: Array<{ label: string; setup: () => string; match: RegExp }> = [
    {
      label: '文件不存在',
      setup: () => join(fixture.root, 'missing.json'),
      match: /文件不存在/,
    },
    {
      label: '坏 JSON',
      setup: () => {
        const path = join(fixture.root, 'bad.json');
        writeFileSync(path, '{oops', 'utf8');
        return path;
      },
      match: /不是合法 JSON/,
    },
    {
      label: '未知字段',
      setup: () => {
        writeManual(fixture.manualPath, { version: 1, mystery: true });
        return fixture.manualPath;
      },
      match: /未知字段：mystery/,
    },
    {
      label: 'stub 路径越界',
      setup: () => {
        writeManual(fixture.manualPath, { version: 1, stubs: [{ path: '../evil.kt', content: 'x' }] });
        return fixture.manualPath;
      },
      match: /越界/,
    },
    {
      label: 'stub 覆盖已有源码',
      setup: () => {
        writeManual(fixture.manualPath, { version: 1, stubs: [{ path: 'app/Use.kt', content: 'x' }] });
        return fixture.manualPath;
      },
      match: /冲突[\s\S]*stub 只能放 --manual-extractions 的 content\/stub[\s\S]*闭包必须干净/,
    },
    {
      label: '重复 stub 路径',
      setup: () => {
        writeManual(fixture.manualPath, {
          version: 1,
          stubs: [{ path: 'stub/A.kt', content: 'x' }, { path: 'stub/A.kt', content: 'y' }],
        });
        return fixture.manualPath;
      },
      match: /重复 stub 路径/,
    },
    {
      label: 'replace 未命中',
      setup: () => {
        writeManual(fixture.manualPath, {
          version: 1,
          replacements: [{ file: 'app/Use.kt', find: 'NoSuchToken', replace: 'x' }],
        });
        return fixture.manualPath;
      },
      match: /未命中/,
    },
  ];
  for (const item of cases) {
    const path = item.setup();
    const res = runGen([...base, path], fixture.root, fakeEnv(toolchain, { FAKE_BOUNDARY_MODE: 'stub' }));
    assert.equal(res.code, 2, item.label + ' 应 exit 2：' + res.stdout + res.stderr);
    assert.match(res.stderr, item.match, item.label);
    assert.equal(existsSync(join(fixture.out, 'golden.json')), false, item.label + ' 不得写 golden');
  }
});

test('--manual-extractions 仅 jvm：js-ts 传该参数 exit 2', (t) => {
  const fixture = makeBoundaryFixture(t);
  const toolchain = makeFakeToolchain(t);
  const harness = join(fixture.root, 'harness.mjs');
  writeFileSync(harness, 'console.log("ok")\n', 'utf8');
  writeManual(fixture.manualPath, { version: 1, stubs: [] });
  const res = runGen(['--lang', 'js-ts', '--main', harness, '--out', fixture.out, '--logs', fixture.logs,
    '--manual-extractions', fixture.manualPath], fixture.root, fakeEnv(toolchain));
  assert.equal(res.code, 2);
  assert.match(res.stderr, /仅 --lang jvm 支持/);
});


// ---------------------------------------------------------------------------
// jvm Java：纯 Java / Java+Kotlin 两遍 / 工具缺失 / 真实编译
// ---------------------------------------------------------------------------

interface JavaToolchain {
  bin: string;
  marker: string;
  counter: string;
  custom: string;
}

function makeFakeJavaToolchain(t: TestHooks): JavaToolchain {
  const bin = join(makeTmp(t), 'java-bin');
  mkdirSync(bin, { recursive: true });
  const marker = join(bin, 'kotlinc-calls.log');
  const counter = join(bin, 'javac-counter.txt');
  const custom = join(bin, 'custom-javac');
  const script = (lines: string[]): string => lines.join('\n');
  writeFileSync(join(bin, 'kotlinc'), script([
    '#!/bin/sh',
    'if [ -n "$FAKE_KOTLINC_MARKER" ]; then echo "kotlinc $@" >> "$FAKE_KOTLINC_MARKER"; fi',
    'echo "fake-kotlinc $@"',
    'if [ -n "$FAKE_KOTLINC_EXIT" ]; then exit "$FAKE_KOTLINC_EXIT"; fi',
    'exit 0',
    '',
  ]), 'utf8');
  writeFileSync(join(bin, 'kotlin'), script([
    '#!/bin/sh',
    'if [ -n "$FAKE_KOTLIN_EXIT" ]; then exit "$FAKE_KOTLIN_EXIT"; fi',
    'printf \'[{"scenario":"java","pages":[{"text":"value 1"}]}]\'',
    '',
  ]), 'utf8');
  writeFileSync(join(bin, 'javac'), script([
    '#!/bin/sh',
    'if [ -n "$FAKE_JAVAC_MARKER" ]; then echo "javac $@" >> "$FAKE_JAVAC_MARKER"; fi',
    'if [ -n "$FAKE_JAVAC_COUNTER" ]; then',
    '  n=0',
    '  if [ -f "$FAKE_JAVAC_COUNTER" ]; then n=$(cat "$FAKE_JAVAC_COUNTER"); fi',
    '  n=$((n+1))',
    '  printf "%s" "$n" > "$FAKE_JAVAC_COUNTER"',
    '  if [ -n "$FAKE_JAVAC_FAIL_FIRST" ] && [ "$n" -eq 1 ]; then',
    '    echo "javac: Kotlin dependency missing" >&2',
    '    exit 1',
    '  fi',
    'fi',
    'if [ -n "$FAKE_JAVAC_STDERR" ]; then echo "$FAKE_JAVAC_STDERR" >&2; fi',
    'if [ -n "$FAKE_JAVAC_EXIT" ]; then exit "$FAKE_JAVAC_EXIT"; fi',
    'exit 0',
    '',
  ]), 'utf8');
  writeFileSync(join(bin, 'java'), script([
    '#!/bin/sh',
    'if [ -n "$FAKE_JAVA_EXIT" ]; then exit "$FAKE_JAVA_EXIT"; fi',
    'if [ -n "$FAKE_JAVA_STDOUT" ]; then printf "%s" "$FAKE_JAVA_STDOUT"; else printf \'[{"scenario":"java","pages":[{"text":"value 1"}]}]\'; fi',
    '',
  ]), 'utf8');
  writeFileSync(custom, script([
    '#!/bin/sh',
    'if [ -n "$FAKE_CUSTOM_JAVAC_LOG" ]; then echo "$@" >> "$FAKE_CUSTOM_JAVAC_LOG"; fi',
    'exit 0',
    '',
  ]), 'utf8');
  for (const name of ['kotlinc', 'kotlin', 'javac', 'java', 'custom-javac']) {
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, marker, counter, custom };
}

const JAVA_MAIN = [
  'package fixture;',
  '',
  'public class Main {',
  '    public static void main(String[] args) {',
  '        System.out.println("{\\"scenario\\":\\"java\\",\\"value\\":1}");',
  '    }',
  '}',
  '',
].join('\n');

function writeSource(path: string, lines: string[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join('\n') + '\n', 'utf8');
}

test('纯 Java（fake javac/java）：出 golden，报告 javac 命令与 java classpath', (t) => {
  const fixture = makeFixture(t, JAVA_MAIN, 'Main.java');
  writeSource(join(fixture.src, 'Helper.java'), [
    'package fixture;',
    'public final class Helper { public static int two() { return 2; } }',
  ]);
  const toolchain = makeFakeJavaToolchain(t);
  const argsPath = join(fixture.root, 'javac-args.txt');
  const res = runGen(
    [...baseArgs(fixture), '--json', '--report', join(fixture.root, 'report.json')],
    fixture.root,
    fakeEnv(toolchain.bin, { FAKE_JAVAC_MARKER: argsPath }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = readJson(join(fixture.root, 'report.json'));
  assert.equal(report.javaFiles, 2);
  assert.equal(report.kotlinFiles, 0);
  assert.equal(report.runCommand?.startsWith('java '), true);
  assert.match(String(report.compileCommands?.[0]), /^javac /);
  assert.match(readFileSync(argsPath, 'utf8'), /Helper\.java/);
  assert.ok((report.classpath ?? []).length >= 1);
  assert.ok(existsSync(join(fixture.out, 'golden.json')));
});

test('Java+Kotlin 两遍：javac 失败 → 回退 kotlinc→javac，passes 顺序可审计', (t) => {
  const fixture = makeFixture(t, JAVA_MAIN, 'Main.java');
  writeSource(join(fixture.src, 'Util.kt'), [
    'package fixture',
    'object Util { @JvmStatic fun hello(): String = "hi" }',
  ]);
  const toolchain = makeFakeJavaToolchain(t);
  const res = runGen(
    [...baseArgs(fixture), '--json'],
    fixture.root,
    fakeEnv(toolchain.bin, {
      FAKE_JAVAC_FAIL_FIRST: '1',
      FAKE_JAVAC_COUNTER: toolchain.counter,
    }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.javaFiles, 1);
  assert.equal(report.kotlinFiles, 1);
  assert.deepEqual((report.compilePasses ?? []).map((pass) => pass.compiler + ':' + pass.exitCode),
    ['javac:1', 'kotlinc:0', 'javac:0']);
  assert.equal((report.compileCommands ?? []).length, 3);
  assert.equal(report.runCommand?.startsWith('java '), true);
});

test('纯 Kotlin 不回归：有 --java 工具链也不调用 javac', (t) => {
  const fixture = makeFixture(t, TOP_LEVEL_MAIN);
  const toolchain = makeFakeJavaToolchain(t);
  const javacLog = join(fixture.root, 'javac-calls.log');
  const res = runGen(
    [...baseArgs(fixture), '--json'],
    fixture.root,
    fakeEnv(toolchain.bin, { FAKE_JAVAC_MARKER: javacLog }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.javaFiles, 0);
  assert.equal(report.kotlinFiles, 1);
  assert.equal(existsSync(javacLog), false, '纯 Kotlin 不应调用 javac');
  assert.match(String(report.compileCommands?.[0]), /^kotlinc /);
});

test('javac 缺失：纯 Java → stage=compile、exit 1，命令可见', (t) => {
  const fixture = makeFixture(t, JAVA_MAIN, 'Main.java');
  const emptyBin = makeTmp(t);
  const res = runGen([...baseArgs(fixture), '--json'], fixture.root, { PATH: emptyBin });
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.stage, 'compile');
  assert.match(String(report.message), /javac|找不到命令/);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

test('javac 编译失败：stage=compile，命令/错误进日志，不写 golden', (t) => {
  const fixture = makeFixture(t, JAVA_MAIN, 'Main.java');
  const toolchain = makeFakeJavaToolchain(t);
  const res = runGen([...baseArgs(fixture), '--json'], fixture.root,
    fakeEnv(toolchain.bin, { FAKE_JAVAC_EXIT: '2', FAKE_JAVAC_STDERR: 'javac-boom: expected ;' }));
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.equal(report.stage, 'compile');
  assert.match(String(report.message), /退出码 2/);
  const log = readFileSync(logOf(fixture.root, report), 'utf8');
  assert.match(log, /javac-boom/);
  assert.match(log, /# 编译命令:/);
  assert.equal(existsSync(join(fixture.out, 'golden.json')), false);
});

test('--java / --java-args 覆盖：命令与参数进入 compileCommands', (t) => {
  const fixture = makeFixture(t, JAVA_MAIN, 'Main.java');
  const toolchain = makeFakeJavaToolchain(t);
  const customLog = join(fixture.root, 'custom-javac.log');
  const res = runGen(
    [...baseArgs(fixture), '--java', toolchain.custom, '--java-args', '-encoding UTF-8', '--json'],
    fixture.root,
    fakeEnv(toolchain.bin, { FAKE_CUSTOM_JAVAC_LOG: customLog }),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.match(String(report.compileCommands?.[0]), /custom-javac/);
  assert.match(String(report.compileCommands?.[0]), /-encoding UTF-8/);
  assert.match(readFileSync(customLog, 'utf8'), /-encoding UTF-8/);
});

test('真实纯 Java：javac + java 两次稳定 golden', (t) => {
  const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
  const java = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (javac.error || java.error) {
    t.skip('环境里没有 javac/java，跳过真实纯 Java 用例');
    return;
  }
  const fixture = makeFixture(t, JAVA_MAIN, 'Main.java');
  const reportPath = join(fixture.root, 'report.json');
  const first = runGen([...baseArgs(fixture), '--json', '--report', reportPath, '--allow-text'], fixture.root);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const report = readJson(reportPath);
  assert.equal(report.javaFiles, 1);
  assert.equal(report.kotlinFiles, 0);
  assert.match(String(report.compileCommands?.[0]), /^javac /);
  assert.equal(report.runCommand?.startsWith('java '), true);
  const golden1 = readFileSync(join(fixture.out, 'golden.txt'));
  const second = runGen([...baseArgs(fixture), '--json', '--allow-text'], fixture.root);
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.deepEqual(readFileSync(join(fixture.out, 'golden.txt')), golden1);
});

test('真实混合：Kotlin 依赖 Java（javac→kotlinc）出 golden', (t) => {
  const kotlinc = spawnSync('kotlinc', ['-version'], { encoding: 'utf8' });
  const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
  if (kotlinc.error || javac.error) {
    t.skip('环境里没有 kotlinc/javac，跳过真实混合用例');
    return;
  }
  const fixture = makeFixture(t, [
    'package fixture',
    'fun main() { println("{\\"greet\\":\\"" + Greeter.greet() + "\\"}") }',
    '',
  ].join('\n'), 'Main.kt');
  writeSource(join(fixture.src, 'Greeter.java'), [
    'package fixture;',
    'public final class Greeter { public static String greet() { return "hello"; } }',
  ]);
  const res = runGen([...baseArgs(fixture), '--json', '--allow-text'], fixture.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.deepEqual((report.compilePasses ?? []).map((pass) => pass.compiler), ['javac', 'kotlinc']);
  assert.ok(existsSync(join(fixture.out, 'golden.txt')));
});

test('真实混合：Java 依赖 Kotlin（javac 失败→kotlinc→javac）出 golden', (t) => {
  const kotlinc = spawnSync('kotlinc', ['-version'], { encoding: 'utf8' });
  const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
  if (kotlinc.error || javac.error) {
    t.skip('环境里没有 kotlinc/javac，跳过真实混合用例');
    return;
  }
  const fixture = makeFixture(t, [
    'package fixture;',
    '',
    'public class Main {',
    '    public static void main(String[] args) {',
    '        System.out.println(Util.hello());',
    '    }',
    '}',
    '',
  ].join('\n'), 'Main.java');
  writeSource(join(fixture.src, 'Util.kt'), [
    'package fixture',
    'object Util { @JvmStatic fun hello(): String = "hi" }',
  ]);
  const res = runGen([...baseArgs(fixture), '--json', '--allow-text'], fixture.root);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as GenReport;
  assert.deepEqual((report.compilePasses ?? []).map((pass) => pass.compiler), ['javac', 'kotlinc', 'javac']);
  assert.ok((report.classpath ?? []).some((entry) => /kotlin-stdlib\.jar$/.test(entry)));
  assert.ok(existsSync(join(fixture.out, 'golden.txt')));
});
