/**
 * --case 解析顺序契约（卡 T-20261128193000）。
 *
 * 背景（外部用户实测反馈）：把工具装到 ~/.local/lib/node_modules/apk2hap-cli、语料放在
 * <repo>/harmony/cases/，用 --case cases/progress-manager 却跑的是「工具自带的同名 case」，
 * 门禁因此出现 26 条假红/假绿，只能伪造一个 code root（toolroot + 软链 cases）来绕。
 *
 * 这里把解析顺序钉死：
 *   a) 绝对路径 → 直接用（必须含 case.json，缺了就报错点名该路径，不回落同名 id）
 *   b) --cases-dir / $APK2HAP_CASES_DIR → <dir>/<value>
 *   c) <cwd>/cases/<value> → <cwd>/<value>
 *   d) 兜底 <codeRoot>/cases/<value>：命中时必须往 stderr 提示，且 JSON casesSource=codeRoot
 * 全部未命中 → exit 2，stderr 列出所有尝试过的路径，并提示 --list / --cases-dir。
 * 另含 apk2hap --version 的格式、退出码、安装路径与次行构建标识。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

interface TestHooks {
  after(fn: () => void): void;
}

interface Report {
  case: string;
  pass: boolean;
  casesSource: string;
  caseDir: string;
  stages: Array<{ name: string; status: string; exitCode?: number | null; summary?: string; logPath?: string }>;
}

const baseEnv: NodeJS.ProcessEnv = Object.assign({}, process.env);
delete baseEnv.APK2HAP_CODE_ROOT;
delete baseEnv.APK2HAP_PROJECT_ROOT;
delete baseEnv.APK2HAP_CASES_DIR;

/** stage 只证明「这条 manifest 真的跑到了」，不碰真实工具链。 */
const OK_FIXTURE = 'console.log(JSON.stringify({ ok: true }));' + String.fromCharCode(10);

function madeTmp(t: TestHooks, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function putCase(casesDir: string, id: string, stages: string[]): string {
  const dir = join(casesDir, id);
  put(join(dir, 'case.json'), JSON.stringify({
    schemaVersion: 1,
    id,
    title: id + ' fixture',
    lang: 'jvm',
    mode: 'stages',
    stages: stages.map((name) => ({ name, title: name, argv: ['node', 'fixtures/ok.mjs'], optional: false })),
  }, null, 2) + String.fromCharCode(10));
  return dir;
}

/**
 * 独立 sandbox：与真实检出同形（package.json / cli/ / src/ / cases/ / fixtures/），
 * 于是 repo-root 从模块位置上溯就把它当代码包根 —— 即被测的 codeRoot。
 */
function makeSandbox(t: TestHooks): string {
  const root = madeTmp(t, 'apk2hap-case-resolution-');
  put(join(root, 'package.json'), JSON.stringify({ name: 'case-resolution-sandbox', type: 'module' }));
  for (const rel of ['cli/case.ts', 'src/orchestration/case.ts', 'src/repo-root.ts', 'src/tool-script.ts', 'src/exit-codes.ts']) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    cpSync(join(repoRoot, rel), join(root, rel));
  }
  put(join(root, 'fixtures', 'ok.mjs'), OK_FIXTURE);
  // 工具自带语料：tool-only 只在 codeRoot 里有；dup-case 与外部语料同名，用来证明「谁优先」。
  putCase(join(root, 'cases'), 'tool-only', ['tool-hit']);
  putCase(join(root, 'cases'), 'dup-case', ['tool-hit']);
  return root;
}

/** 外部语料根（用户自己的 corpus），带与工具自带同名的 dup-case。 */
function makeExternalCorpus(t: TestHooks): string {
  const dir = madeTmp(t, 'apk2hap-ext-cases-');
  putCase(dir, 'dup-case', ['ext-hit']);
  putCase(dir, 'ext-only', ['ext-hit']);
  return dir;
}

/** 调用者 cwd 下的语料（<cwd>/cases/<id>）。 */
function makeCwdCorpus(t: TestHooks): string {
  const dir = madeTmp(t, 'apk2hap-cwd-corpus-');
  putCase(join(dir, 'cases'), 'dup-case', ['cwd-hit']);
  putCase(join(dir, 'cases'), 'cwd-only', ['cwd-hit']);
  return dir;
}

function runCase(root: string, cwd: string, args: string[], env: NodeJS.ProcessEnv = baseEnv) {
  const res = spawnSync(process.execPath, [join(root, 'cli', 'case.ts'), ...args], { cwd, encoding: 'utf8', env });
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  let report: Report | null = null;
  if (stdout.trim() !== '') {
    try {
      report = JSON.parse(stdout) as Report;
    } catch {
      report = null;
    }
  }
  return { code: res.status, stdout, stderr, report };
}

function namesOf(report: Report | null): string[] {
  assert.ok(report, '报告应为 JSON');
  return report.stages.map((stage) => stage.name);
}

test('a) 绝对路径优先：外部同名 case 直接命中，不回落到工具自带语料', (t) => {
  const root = makeSandbox(t);
  const external = makeExternalCorpus(t);
  const absolute = join(external, 'dup-case');

  const res = runCase(root, root, ['--case', absolute, '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.deepEqual(namesOf(res.report), ['ext-hit'], '跑的必须是绝对路径那条，而不是工具自带同名 case');
  assert.equal(res.report?.casesSource, 'explicit');
  assert.equal(res.report?.caseDir, absolute);
  assert.equal(res.stderr, '', '绝对路径精确命中时不该有任何提示');
});

test('c) cwd 优先于 codeRoot：--case <id> 与 --case cases/<id> 都先看 cwd', (t) => {
  const root = makeSandbox(t);
  const cwd = makeCwdCorpus(t);

  for (const value of ['dup-case', 'cases/dup-case']) {
    const res = runCase(root, cwd, ['--case', value, '--json']);
    assert.equal(res.code, 0, value + '：' + res.stdout + res.stderr);
    assert.deepEqual(namesOf(res.report), ['cwd-hit'], value + ' 必须跑 cwd 下那份');
    assert.equal(res.report?.casesSource, 'cwd');
    assert.equal(res.report?.caseDir, join(cwd, 'cases', 'dup-case'));
    assert.ok(!res.stderr.includes('工具自带语料'), '走 cwd 时不得出现「工具自带语料」提示：' + res.stderr);
  }
});

test('b) --cases-dir 生效且优先于 cwd 与工具自带同名 case', (t) => {
  const root = makeSandbox(t);
  const external = makeExternalCorpus(t);

  const res = runCase(root, root, ['--case', 'dup-case', '--cases-dir', external, '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.deepEqual(namesOf(res.report), ['ext-hit'], '--cases-dir 指定的语料必须赢过 cwd 与工具自带');
  assert.equal(res.report?.casesSource, 'cases-dir');
  assert.equal(res.report?.caseDir, join(external, 'dup-case'));
});

test('b) $APK2HAP_CASES_DIR 与 --cases-dir 等价', (t) => {
  const root = makeSandbox(t);
  const external = makeExternalCorpus(t);
  const env = Object.assign({}, baseEnv, { APK2HAP_CASES_DIR: external });

  const only = runCase(root, root, ['--case', 'ext-only', '--json'], env);
  assert.equal(only.code, 0, only.stdout + only.stderr);
  assert.deepEqual(namesOf(only.report), ['ext-hit']);
  assert.equal(only.report?.casesSource, 'cases-dir');

  const dup = runCase(root, root, ['--case', 'dup-case', '--json'], env);
  assert.equal(dup.code, 0, dup.stdout + dup.stderr);
  assert.deepEqual(namesOf(dup.report), ['ext-hit'], 'env 指定的语料根同样要赢过工具自带同名 case');
});

test('d) 兜底 codeRoot：stderr 必须提示，JSON casesSource=codeRoot 且 caseDir 为绝对路径', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');

  const res = runCase(root, elsewhere, ['--case', 'tool-only', '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.deepEqual(namesOf(res.report), ['tool-hit']);
  assert.equal(res.report?.casesSource, 'codeRoot');
  assert.equal(res.report?.caseDir, join(root, 'cases', 'tool-only'));
  assert.match(res.stderr, /工具自带语料/, '命中 codeRoot 必须在 stderr 说明是工具自带语料：' + res.stderr);
  assert.ok(res.stderr.includes(join(root, 'cases', 'tool-only')), 'stderr 必须给出实际解析出的绝对路径：' + res.stderr);
});

test('全未命中：exit 2，报错列出所有尝试过的路径并提示 --list / --cases-dir', (t) => {
  const root = makeSandbox(t);
  const external = makeExternalCorpus(t);
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');

  const res = runCase(root, elsewhere, ['--case', 'ghost', '--cases-dir', external, '--json']);
  assert.equal(res.code, 2, res.stdout + res.stderr);
  for (const candidate of [
    join(external, 'ghost'),
    join(elsewhere, 'cases', 'ghost'),
    join(elsewhere, 'ghost'),
    join(root, 'cases', 'ghost'),
  ]) {
    assert.ok(res.stderr.includes(candidate), 'stderr 应列出尝试过的路径 ' + candidate + '：' + res.stderr);
  }
  assert.match(res.stderr, /未知 case/);
  assert.match(res.stderr, /--list/);
  assert.match(res.stderr, /--cases-dir/);

  // 绝对路径缺 case.json：只报这个路径，不回落到同名 id
  const empty = madeTmp(t, 'apk2hap-no-manifest-');
  const absolute = runCase(root, elsewhere, ['--case', empty, '--json']);
  assert.equal(absolute.code, 2, absolute.stdout + absolute.stderr);
  assert.ok(absolute.stderr.includes(empty), '必须点名那个绝对路径：' + absolute.stderr);
  assert.ok(absolute.stderr.includes('case.json'), '报错应说明缺 case.json：' + absolute.stderr);
});

test('--version：exit 0，首行 apk2hap-cli <version> (<安装路径>)，次行 build 标识', () => {
  const res = spawnSync(process.execPath, [join(repoRoot, 'bin', 'apk2hap.mjs'), '--version'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: baseEnv,
  });
  assert.equal(res.status, 0, String(res.stderr));
  const version = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
  const lines = (res.stdout ?? '').trim().split('\n');
  // 首行钉格式；次行只看「存在 build 行」，不写死 sha —— 它随每次提交变化，写死就等于每次提交都得改断言。
  const line = lines[0] ?? '';
  assert.equal(line, 'apk2hap-cli ' + version + ' (' + repoRoot + ')');
  assert.ok(line.startsWith('apk2hap-cli '), '应以 apk2hap-cli 开头：' + line);
  assert.ok(line.endsWith(' (' + repoRoot + ')'), '应以 (<安装路径>) 结尾：' + line);
  assert.ok(lines.length >= 2, '--version 应有次行构建标识：' + JSON.stringify(lines));
  assert.match(lines[1] ?? '', /^build (?:source（未构建）|[0-9a-f]{12,40}|unknown)(?:（工作树有改动）)?$/,
    '次行应是 build <gitSha> / build source（未构建）：' + String(lines[1]));
  assert.equal(res.stderr, '', '--version 不应往 stderr 写内容');
});

test('--list --cases-dir：列出外部语料，JSON 条目带绝对 dir', (t) => {
  const root = makeSandbox(t);
  const external = makeExternalCorpus(t);

  const res = runCase(root, root, ['--list', '--json', '--cases-dir', external]);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const payload = JSON.parse(res.stdout) as { schemaVersion: number; cases: Array<{ id: string; dir: string }> };
  assert.equal(payload.schemaVersion, 1);
  assert.deepEqual(payload.cases.map((entry) => entry.id), ['dup-case', 'ext-only']);
  for (const entry of payload.cases) {
    assert.equal(entry.dir, join(external, entry.id), 'JSON 条目必须带绝对 dir');
  }
});
test('c) <cwd>/<value>（无 cases/ 前缀）同样按 cwd 命中', (t) => {
  const root = makeSandbox(t);
  const cwd = madeTmp(t, 'apk2hap-flat-corpus-');
  putCase(cwd, 'dup-case', ['flat-hit']);

  const res = runCase(root, cwd, ['--case', 'dup-case', '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.deepEqual(namesOf(res.report), ['flat-hit'], '<cwd>/<value> 必须优先于工具自带同名 case');
  assert.equal(res.report?.casesSource, 'cwd');
  assert.equal(res.report?.caseDir, join(cwd, 'dup-case'));
});

test('--cases-dir 指向不存在的目录：exit 2，报错点名该目录且排候选第一', (t) => {
  const root = makeSandbox(t);
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');
  const missing = join(madeTmp(t, 'apk2hap-missing-parent-'), 'not-here');

  const res = runCase(root, elsewhere, ['--case', 'ghost', '--cases-dir', missing, '--json']);
  assert.equal(res.code, 2, res.stdout + res.stderr);
  const expected = join(missing, 'ghost');
  assert.ok(res.stderr.includes(expected), '报错必须点名 --cases-dir 下的候选：' + res.stderr);
  const errLines = res.stderr.split(String.fromCharCode(10));
  const lineOf = (needle: string) => errLines.findIndex((line) => line.includes(needle));
  const firstIdx = lineOf(expected);
  assert.ok(firstIdx >= 0, 'cases-dir 候选应出现在候选清单里：' + res.stderr);
  assert.ok(firstIdx < lineOf(join(elsewhere, 'cases', 'ghost')), 'cases-dir 候选必须排在 cwd 候选之前');
  assert.ok(firstIdx < lineOf(join(root, 'cases', 'ghost')), 'cases-dir 候选必须排在 codeRoot 候选之前');
});

// ---------------------------------------------------------------------------
// P0-4：环境错误必须报到 stderr（不许 rc=1 且全空）
// ---------------------------------------------------------------------------

test('P0-4 $APK2HAP_CODE_ROOT 配错：exit 2，stderr 非空且点名 env 与「已尝试」', (t) => {
  const elsewhere = madeTmp(t, 'apk2hap-bad-env-');
  const bogus = join(madeTmp(t, 'apk2hap-not-a-root-'), 'nowhere');
  const env = Object.assign({}, baseEnv, { APK2HAP_CODE_ROOT: bogus });

  const res = runCase(repoRoot, elsewhere, ['--case', 'ghost', '--json'], env);
  assert.equal(res.code, 2, '环境/用法类错误应是 exit 2（事故里是 1）：' + res.stdout + res.stderr);
  assert.notEqual(res.stderr.trim(), '', 'stderr 不能是空的（这正是 P0-4 的事故形态）');
  assert.match(res.stderr, /APK2HAP_CODE_ROOT/, 'stderr 要点名 env：' + res.stderr);
  assert.match(res.stderr, /已尝试/, 'stderr 要带「已尝试」清单：' + res.stderr);
  assert.ok(res.stderr.includes(bogus), 'stderr 要点名配错的路径：' + res.stderr);
  assert.equal(res.stdout.trim(), '', '环境错误不该往 stdout 吐报告');
});

// ---------------------------------------------------------------------------
// P0-3 兜底：cases/ 项哪里都不存在 → fail-closed，并列出四种候选基准
// ---------------------------------------------------------------------------

test('P0-3 兜底 cases/ 项全不存在：fail-closed，报错列 cwd/--case 目录/casesDir/codeRoot 四候选', (t) => {
  const root = makeSandbox(t);
  const external = madeTmp(t, 'apk2hap-ext-root-');
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-');
  put(join(external, 'ghost-script', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'ghost-script', title: '缺 cases/ 脚本', lang: 'jvm', mode: 'stages',
    stages: [{ name: 'prepare', title: '缺脚本', argv: ['node', 'cases/ghost-script/prepare.mjs'], optional: false }],
  }, null, 2) + String.fromCharCode(10));

  const res = runCase(root, elsewhere, ['--case', 'ghost-script', '--cases-dir', external, '--json']);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const stage = res.report.stages[0];
  assert.equal(stage.status, 'FAIL');
  assert.equal(stage.exitCode, null, '路径解析不出来时不该真的 spawn 一个不存在的文件');
  const log = readFileSync(join(elsewhere, String(stage.logPath)), 'utf8');
  assert.match(log, /stage 路径无法解析/, '日志要说明是 stage 路径解析失败：' + log);
  const candidates: Array<[string, string]> = [
    ['cwd', join(elsewhere, 'cases', 'ghost-script', 'prepare.mjs')],
    ['--case 目录', join(external, 'ghost-script', 'ghost-script', 'prepare.mjs')],
    ['casesDir', join(external, 'ghost-script', 'prepare.mjs')],
    ['codeRoot', join(root, 'cases', 'ghost-script', 'prepare.mjs')],
  ];
  for (const [label, path] of candidates) {
    assert.ok(log.includes(path), '日志应列出候选 ' + label + '：' + path + String.fromCharCode(10) + log);
  }
});

test('--list 多根发现：<cwd>/cases 被识别，条目与 sources 回显来源根', (t) => {
  const root = makeSandbox(t);
  const cwd = makeCwdCorpus(t);

  const res = runCase(root, cwd, ['--list', '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const payload = JSON.parse(res.stdout) as {
    schemaVersion: number;
    sources: Array<{ dir: string; source: string; cases: number }>;
    cases: Array<{ id: string; dir: string; casesSource: string }>;
    shadowed: Array<{ id: string; dir: string; casesSource: string }>;
  };
  assert.equal(payload.schemaVersion, 1);
  const byId = new Map(payload.cases.map((entry) => [entry.id, entry]));
  assert.deepEqual([...byId.keys()].sort(), ['cwd-only', 'dup-case', 'tool-only'], 'cwd 语料与工具自带语料都要在清单里：' + res.stdout);

  const cwdOnly = byId.get('cwd-only');
  assert.equal(cwdOnly?.dir, join(cwd, 'cases', 'cwd-only'), 'cwd 语料条目必须带绝对 dir');
  assert.equal(cwdOnly?.casesSource, 'cwd');
  const toolOnly = byId.get('tool-only');
  assert.equal(toolOnly?.dir, join(root, 'cases', 'tool-only'));
  assert.equal(toolOnly?.casesSource, 'codeRoot');

  assert.deepEqual(payload.sources, [
    { dir: join(cwd, 'cases'), source: 'cwd', cases: 2 },
    { dir: join(root, 'cases'), source: 'codeRoot', cases: 2 },
  ], 'sources 必须按优先级列出每个根与条数');

  // 同 id 冲突：cwd 根（优先级更高）胜出，工具自带那份进 shadowed，不静默丢弃
  assert.equal(byId.get('dup-case')?.dir, join(cwd, 'cases', 'dup-case'));
  assert.equal(byId.get('dup-case')?.casesSource, 'cwd');
  assert.deepEqual(payload.shadowed, [
    { id: 'dup-case', dir: join(root, 'cases', 'dup-case'), casesSource: 'codeRoot' },
  ], '落败的同名 case 必须出现在 shadowed');
});

test('--list 纯文本回显来源根与条数，并标出被覆盖的同名 case', (t) => {
  const root = makeSandbox(t);
  const cwd = makeCwdCorpus(t);

  const res = runCase(root, cwd, ['--list']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const lines = res.stdout.trim().split(String.fromCharCode(10));
  assert.equal(lines[0], '# source: ' + join(cwd, 'cases') + ' (2 cases, source=cwd)', '首行应回显 cwd 语料根与条数：' + res.stdout);
  assert.ok(res.stdout.includes('# source: ' + join(root, 'cases') + ' (2 cases, source=codeRoot)'), '工具自带根也要回显：' + res.stdout);
  assert.match(res.stdout, /^cwd-only\s/m, '清单里必须有 cwd 语料条目：' + res.stdout);
  assert.match(res.stdout, /# shadowed: dup-case 在 .+（被更高优先级的同名 case 覆盖）/, '被覆盖的同名 case 必须可见：' + res.stdout);
});

test('--list --cases-dir：来源钉为 cases-dir，不被 cwd/工具自带语料稀释', (t) => {
  const root = makeSandbox(t);
  const external = makeExternalCorpus(t);
  const cwd = makeCwdCorpus(t);

  const res = runCase(root, cwd, ['--list', '--json', '--cases-dir', external]);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const payload = JSON.parse(res.stdout) as {
    sources: Array<{ dir: string; source: string; cases: number }>;
    cases: Array<{ id: string; casesSource: string }>;
    shadowed: unknown[];
  };
  assert.deepEqual(payload.sources, [{ dir: external, source: 'cases-dir', cases: 2 }], '--cases-dir 独占发现根');
  assert.deepEqual(payload.cases.map((entry) => entry.id), ['dup-case', 'ext-only']);
  for (const entry of payload.cases) {
    assert.equal(entry.casesSource, 'cases-dir', '--cases-dir 命中的条目来源必须是 cases-dir：' + entry.id);
  }
  assert.deepEqual(payload.shadowed, [], '--cases-dir 独占时不会产生冲突');
});

test('--list --cases-dir 指向不存在的目录：exit 2 且点名该目录', (t) => {
  const root = makeSandbox(t);
  const missing = join(madeTmp(t, 'apk2hap-missing-list-'), 'not-here');

  const res = runCase(root, root, ['--list', '--cases-dir', missing]);
  assert.equal(res.code, 2, res.stdout + res.stderr);
  assert.match(res.stderr, /cases 目录不存在/, res.stderr);
  assert.ok(res.stderr.includes(missing), '报错要点名该目录：' + res.stderr);
});

test('内置案例数据不含作者机器路径（issue #28 回归护栏）', () => {
  const casesDir = join(repoRoot, 'cases');
  // 只查入库的案例数据：ts/（外部证据）、out/（产物）、隐藏目录都不入库
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'ts' || entry.name === 'out' || entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!path.endsWith('.json') && !path.endsWith('.mjs')) continue;
      if (readFileSync(path, 'utf8').includes('/mnt/d/Project')) offenders.push(relative(repoRoot, path));
    }
  };
  walk(casesDir);
  assert.deepEqual(offenders, [], '案例数据不得写死作者机器路径（用 --refs/env 或 <工作根> 下的兄弟检出约定）：' + offenders.join(', '));
});

test('--list：上游不可达的 case 标 needsExternal，且不标 ready（issue #28）', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-needs-ext-');
  put(join(corpus, 'ghost-upstream', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'ghost-upstream', title: '上游不可达', lang: 'jvm', mode: 'stages',
    upstream: { paths: [join(corpus, 'no-such-source')], license: 'GPL-3.0', inRepo: false },
    stages: [{ name: 'run', title: '跑', argv: ['node', '-e', OK_FIXTURE], optional: false }],
  }, null, 2) + String.fromCharCode(10));

  const res = runCase(root, root, ['--list', '--json', '--cases-dir', corpus]);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const payload = JSON.parse(res.stdout) as { cases: Array<{ id: string; ready: boolean; needsExternal: boolean; reason: string | null }> };
  const row = payload.cases.find((entry) => entry.id === 'ghost-upstream');
  assert.ok(row, '合成 case 必须在清单里：' + res.stdout);
  assert.equal(row?.ready, false, '上游不可达不能标 ready');
  assert.equal(row?.needsExternal, true, '依赖外部语料的 case 必须标 needsExternal');
  assert.match(String(row?.reason), /上游源码缺失/, '原因要点明上游缺失：' + String(row?.reason));
});

test('--list：authorLocal 的 case 回显出处，且不计入可直接跑（issue #28）', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-author-local-');
  const note = 'author-local: 依赖作者机器上的 legado-with-MD3 检出';
  put(join(corpus, 'author-only', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'author-only', title: '只跑作者机器', lang: 'jvm', mode: 'stages',
    authorLocal: true, authorLocalNote: note,
    stages: [{ name: 'run', title: '跑', argv: ['node', '-e', OK_FIXTURE], optional: false }],
  }, null, 2) + String.fromCharCode(10));

  const human = runCase(root, root, ['--list', '--cases-dir', corpus]);
  assert.equal(human.code, 0, human.stdout + human.stderr);
  assert.ok(human.stdout.includes(note), '纯文本必须带出处：' + human.stdout);
  assert.match(human.stdout, /LOCAL/, '纯文本要标 LOCAL：' + human.stdout);

  const res = runCase(root, root, ['--list', '--json', '--cases-dir', corpus]);
  const payload = JSON.parse(res.stdout) as {
    cases: Array<{ id: string; ready: boolean; needsExternal: boolean; authorLocal: boolean; reason: string | null }>;
  };
  const row = payload.cases.find((entry) => entry.id === 'author-only');
  assert.equal(row?.ready, false, 'authorLocal 不能算可直接跑');
  assert.equal(row?.authorLocal, true);
  assert.equal(row?.needsExternal, true);
  assert.equal(row?.reason, note, 'JSON reason 也要是那句出处');
});

test('refsDefault 按代码包根解析，不按 cwd（issue #28 的 cwd 陷阱）', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-refs-default-');
  const refsDir = join(root, 'relRefs');
  mkdirSync(refsDir, { recursive: true });
  put(join(corpus, 'rel-refs', 'case.json'), JSON.stringify({
    schemaVersion: 1, id: 'rel-refs', title: '相对 refsDefault', lang: 'jvm', mode: 'stages',
    external: { refsEnv: 'CASE_REL_REFS', refsDefault: 'relRefs' },
    stages: [{ name: 'run', title: '用 refs', argv: ['node', '-e', OK_FIXTURE], optional: false }],
  }, null, 2) + String.fromCharCode(10));
  const elsewhere = madeTmp(t, 'apk2hap-elsewhere-refs-');

  const res = runCase(root, elsewhere, ['--case', 'rel-refs', '--cases-dir', corpus, '--dry-run', '--json']);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const payload = JSON.parse(res.stdout) as { external: { refs: { path: string | null; source: string | null } } };
  assert.equal(payload.external.refs.path, refsDir, 'refsDefault 必须相对 codeRoot 解析，而不是相对 cwd 的 relRefs');
  assert.equal(payload.external.refs.source, 'case.json refsDefault');
});



