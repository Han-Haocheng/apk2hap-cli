import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * analyze 的扫描范围必须与 detect-stack 的 scope 一致（唯一真相）。
 * port 把 gate 算出的 scope 传给 analyze：--include=scope.modules，--exclude=scope.excluded；
 * analyze 自身只按路径执行，不重新解析 settings.gradle。
 * 报告并列两口径：analyzeScope（scope.modules，整工程）与 analyzeScopeResidual（residual.modules）。
 *
 * 夹具 android-scope：
 *   app/**                         include ':app' 的模块（3 个 .kt，105 条平台 import）
 *   app/vendor/legacy              deny-segment:vendor（detect 判 excluded，analyze 必须不扫）
 *   baselineprofile/**             include ':baselineprofile'，com.android.test → cannot-recover（进 scope 分母，不进 residual）
 *   harmony/**                     not-in-include-closure（不在 include 闭包，必须不扫）
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const portPath = join(repoRoot, 'cli', 'port.ts');
const analyzePath = join(repoRoot, 'cli', 'analyze-coupling.ts');
const detectPath = join(repoRoot, 'cli', 'detect-stack.ts');
const fixture = join(repoRoot, 'tests', 'fixtures', 'stack-gate', 'android-scope');

interface TestHooks {
  after(fn: () => void): void;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-analyze-scope-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(scriptPath: string, args: string[], cwd: string): RunResult {
  const res = spawnSync(process.execPath, [scriptPath, ...args], { cwd, encoding: 'utf8' });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** 按 analyze-coupling 的行数口径（src.split('\n').length）统计 .kt 文件。 */
function ktRows(dir: string): Array<{ rel: string; loc: number }> {
  const rows: Array<{ rel: string; loc: number }> = [];
  const visit = (abs: string): void => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const p = join(abs, entry.name);
      if (statSync(p).isDirectory()) {
        visit(p);
        continue;
      }
      if (!/\.kt$/.test(entry.name)) continue;
      rows.push({ rel: relative(dir, p).replace(/\\/g, '/'), loc: readFileSync(p, 'utf8').split('\n').length });
    }
  };
  visit(dir);
  return rows;
}

function totals(rows: Array<{ loc: number }>): { files: number; loc: number } {
  return { files: rows.length, loc: rows.reduce((sum, row) => sum + row.loc, 0) };
}

function fixtureTotals(): { scope: { files: number; loc: number }; residual: { files: number; loc: number }; vendor: number; harmony: number } {
  const appRows = ktRows(join(fixture, 'app')).filter((row) => !row.rel.startsWith('vendor/'));
  const vendorRows = ktRows(join(fixture, 'app')).filter((row) => row.rel.startsWith('vendor/'));
  const baselineRows = ktRows(join(fixture, 'baselineprofile'));
  const harmonyRows = ktRows(join(fixture, 'harmony'));
  return {
    scope: totals([...appRows, ...baselineRows]),
    residual: totals(appRows),
    vendor: vendorRows.length,
    harmony: harmonyRows.length,
  };
}

// ---------------------------------------------------------------------------
// port --stages analyze：只扫 detect scope，并同时给两个口径
// ---------------------------------------------------------------------------

test('analyze 扫描范围与 detect scope 一致：不含 harmony/ 与 deny 路径，且两口径并列', (t) => {
  const dir = makeTmp(t);
  const expected = fixtureTotals();
  assert.ok(expected.vendor > 0, '夹具应含 deny 路径下的 .kt');
  assert.ok(expected.harmony > 0, '夹具应含 not-in-include-closure 的 .kt');
  assert.ok(expected.scope.files > expected.residual.files, '夹具应让 scope 比 residual 多一个 cannot-recover 模块');

  const res = runCli(portPath, ['--src', fixture, '--stages', 'analyze', '--json'], dir);
  assert.equal(res.code, 0, 'analyze 应 PASS：\n' + res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, unknown>;
  const stages = report.stages as Array<Record<string, unknown>>;
  assert.equal(stages[0].name, 'analyze');
  assert.equal(stages[0].status, 'PASS');
  const metrics = stages[0].metrics as Record<string, unknown>;

  // 口径一：scope.modules（整工程，含 cannot-recover 的 baselineprofile）
  assert.deepEqual({ files: metrics.files, loc: metrics.totalLoc }, expected.scope);
  assert.equal(metrics.autoConvertiblePct, 4.8);
  const scopeInfo = metrics.analyzeScope as Record<string, unknown>;
  assert.equal(scopeInfo.scopeApplied, true);
  assert.deepEqual(scopeInfo.modules, ['app', 'baselineprofile']);
  assert.deepEqual(scopeInfo.residualModules, ['app']);

  // 口径二：residual.modules（真正会转写的 app，不含 baselineprofile）
  const residual = metrics.analyzeScopeResidual as Record<string, unknown>;
  assert.equal(residual.modules, 'app');
  assert.equal(residual.files, expected.residual.files);
  assert.equal(residual.totalLoc, expected.residual.loc);
  assert.equal(residual.autoConvertiblePct, 0);
  assert.equal((report.stackGate as Record<string, unknown>).inputSource, '--src');
});

// ---------------------------------------------------------------------------
// detect 的 excluded 与 analyze 的排除一致（同一份 scope 两种传法结果相同）
// ---------------------------------------------------------------------------

test('detect excluded 与 analyze 排除一致：--include/--exclude 组合复现 port 口径', (t) => {
  const dir = makeTmp(t);
  const expected = fixtureTotals();

  const detect = runCli(detectPath, ['--root', fixture, '--json'], dir);
  assert.equal(detect.code, 0, detect.stderr);
  const verdict = JSON.parse(detect.stdout) as Record<string, unknown>;
  const scope = verdict.scope as { modules: Array<{ name: string; path: string }>; excluded: Array<{ path: string; reason: string }> };
  assert.deepEqual(scope.modules.map((module) => module.path), ['app', 'baselineprofile']);
  const moduleRoutes = verdict.moduleRoutes as Array<{ module: string; route: string }>;
  assert.equal(moduleRoutes.find((route) => route.module === 'baselineprofile')?.route, 'cannot-recover');
  assert.deepEqual((verdict.residual as { modules: string[] }).modules, ['app']);
  const excludedPaths = scope.excluded.map((entry) => entry.path).sort();
  assert.deepEqual(excludedPaths, ['app/vendor', 'harmony']);
  assert.match(String(scope.excluded.find((entry) => entry.path === 'app/vendor')?.reason), /deny-segment/);
  assert.equal(scope.excluded.find((entry) => entry.path === 'harmony')?.reason, 'not-in-include-closure');

  // 只给 include：deny 路径仍会被扫到 → 证明 --exclude 必须一起传
  const includeOnly = runCli(analyzePath, ['--root', fixture, '--include', 'app', '--include', 'baselineprofile', '--json'], dir);
  assert.equal(includeOnly.code, 0, includeOnly.stderr);
  assert.equal((JSON.parse(includeOnly.stdout) as { files: number }).files, expected.scope.files + expected.vendor);

  // detect 的 scope（modules + excluded）原样传回 analyze：与 port 口径逐字一致
  const args = ['--root', fixture, '--json'];
  for (const modulePath of scope.modules.map((module) => module.path)) args.push('--include', modulePath);
  for (const excludedPath of excludedPaths) args.push('--exclude', excludedPath);
  const scoped = runCli(analyzePath, args, dir);
  assert.equal(scoped.code, 0, scoped.stderr);
  const scopedReport = JSON.parse(scoped.stdout) as { files: number; totalLoc: number; includeStats: Array<{ path: string; files: number; totalLoc: number }> };
  assert.deepEqual({ files: scopedReport.files, loc: scopedReport.totalLoc }, expected.scope);
  const appStat = scopedReport.includeStats.find((entry) => entry.path === 'app');
  assert.ok(appStat !== undefined, 'includeStats 应含 app 分桶');
  assert.equal(appStat.files, expected.residual.files);
  assert.equal(appStat.totalLoc, expected.residual.loc);

  // 不给 scope 时保持旧行为（扫整根，只受 SKIP_DIRS 限制）：证明收窄来自 detect scope
  const legacy = runCli(analyzePath, ['--root', fixture, '--json'], dir);
  assert.equal(legacy.code, 0, legacy.stderr);
  assert.equal((JSON.parse(legacy.stdout) as { files: number }).files,
    expected.scope.files + expected.vendor + expected.harmony);
});

// ---------------------------------------------------------------------------
// --stack-input 与 --src 不同树：不套用 scope，但必须警告 + 报告 scopeApplied=false
// ---------------------------------------------------------------------------

test('--stack-input 与 --src 不同树：stderr 警告 + analyzeScope.scopeApplied=false', (t) => {
  const dir = makeTmp(t);
  const tsDir = join(dir, 'ts-src');
  mkdirSync(tsDir);
  writeFileSync(join(tsDir, 'a.ts'), 'export const a = 1;\n', 'utf8');
  const res = runCli(portPath, [
    '--src', tsDir,
    '--stack-input', fixture,
    '--stages', 'analyze',
    '--json',
  ], dir);

  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.match(res.stderr, /warning: --stack-input 指向的树与 --src 不同，analyze 按 --src 整根扫描（未套用栈判定作用域）/);
  const report = JSON.parse(res.stdout) as Record<string, unknown>;
  const stages = report.stages as Array<Record<string, unknown>>;
  const metrics = stages[0].metrics as Record<string, unknown>;
  const scopeInfo = metrics.analyzeScope as Record<string, unknown>;
  assert.equal(scopeInfo.scopeApplied, false);
  assert.match(String(scopeInfo.reason), /--stack-input/);
  assert.equal(metrics.analyzeScopeResidual, undefined, '未套用 scope 时不给 residual 口径');
  assert.equal(metrics.files, 1, 'analyze 应按 --src 整根扫描（只有 a.ts）');
});

// ---------------------------------------------------------------------------
// --include 越界（绝对路径 / ../）→ exit 2
// ---------------------------------------------------------------------------

test('analyze --include 越出 --root → exit 2', (t) => {
  const dir = makeTmp(t);
  for (const bad of ['../outside', join(fixture, 'app')]) {
    const res = runCli(analyzePath, ['--root', fixture, '--include', bad, '--json'], dir);
    assert.equal(res.code, 2, '应拒绝越界路径：' + bad);
    assert.match(res.stderr, /必须是 --root 内的相对路径/);
  }
});
