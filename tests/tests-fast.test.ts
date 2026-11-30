/**
 * scripts/tests-fast.mjs 的契约测试：四种映射、六条升级触发器、退出码 0/1/2、输出稳定性。
 *
 * 原则：
 *   - 映射/升级/参数解析直接调纯函数，不需要真 git；
 *   - 端到端行为在 os.tmpdir 里自建「假包 + 真 git 仓库」跑子进程，绝不在这里真跑本仓全量测试；
 *   - 临时目录用 after 钩子统一删，失败也不留垃圾。
 *
 * 跑法：node --test tests/tests-fast.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyDocOnly,
  DOC_ALLOW_REASON,
  docOnlyRule,
  mapChange,
  parseArgs,
  parseGitStatus,
  selectTests,
  toPackagePaths,
} from '../scripts/tests-fast.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCRIPT = join(ROOT, 'scripts', 'tests-fast.mjs');
const GIT_READY = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const TEMP_DIRS: string[] = [];

after(() => {
  for (const dir of TEMP_DIRS) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 纯映射层

test('映射一：tests/X.test.ts 选中自身', () => {
  const tests = ['tests/alpha.test.ts', 'tests/arkts-query.test.ts'];
  assert.deepEqual(mapChange('tests/alpha.test.ts', tests, {}), ['tests/alpha.test.ts']);
  assert.deepEqual(mapChange('tests/arkts-query.test.ts', tests, {}), ['tests/arkts-query.test.ts']);
});

test('映射二：cli/Y.ts 选中内容含 cli/Y 的测试，外加同名测试', () => {
  const tests = ['tests/alpha.test.ts', 'tests/args.test.ts', 'tests/unrelated.test.ts'];
  const fileContents = {
    'tests/alpha.test.ts': '// 入口契约：cli/args.ts（spawn 分发器）',
    'tests/args.test.ts': '// 同名测试，内容不提路径',
    'tests/unrelated.test.ts': '// 无关',
  };
  assert.deepEqual(mapChange('cli/args.ts', tests, fileContents), [
    'tests/alpha.test.ts',
    'tests/args.test.ts',
  ]);
  // 只有同名测试时，靠 tests/Y.test.ts 保底命中
  assert.deepEqual(mapChange('cli/args.ts', ['tests/args.test.ts'], {}), ['tests/args.test.ts']);
});

test('映射三：src/... 选中引用该相对路径的测试，再加同域命名启发', () => {
  const tests = ['tests/alpha.test.ts', 'tests/arkts-query.test.ts', 'tests/repo-root.test.ts'];
  const fileContents = {
    'tests/alpha.test.ts': 'import { query } from "../src/arkts/query.ts";',
    'tests/arkts-query.test.ts': '// 同域命名命中（文件名含 arkts）',
    'tests/repo-root.test.ts': 'import { projectRoot } from "../src/repo-root.ts";',
  };
  assert.deepEqual(mapChange('src/arkts/query.ts', tests, fileContents), [
    'tests/alpha.test.ts',
    'tests/arkts-query.test.ts',
  ]);
  assert.deepEqual(mapChange('src/repo-root.ts', tests, fileContents), ['tests/repo-root.test.ts']);
});

test('映射四：scripts/Z.mjs 选中内容含 scripts/Z 的测试', () => {
  const tests = ['tests/scripts-run.test.ts', 'tests/unrelated.test.ts'];
  const fileContents = {
    'tests/scripts-run.test.ts': 'const SCRIPT = "scripts/stage-case.mjs";',
    'tests/unrelated.test.ts': '// 无关',
  };
  assert.deepEqual(mapChange('scripts/stage-case.mjs', tests, fileContents), ['tests/scripts-run.test.ts']);
});

// ------------------------------------------------------ 六条升级触发器

const TRIGGER_CASES: Array<[string, string]> = [
  ['tests/fixtures/scope/case.json', 'tests/fixtures/'],
  ['cases/js-ts/run.mjs', 'cases/'],
  ['templates/basic/entry/src/main/module.json5', 'templates/'],
  ['scripts/stage-case.mjs', 'scripts/'],
  ['bin/apk2hap.mjs', 'bin/'],
  ['package.json', 'package.json'],
];

for (const [changedFile, label] of TRIGGER_CASES) {
  test('升级触发器：' + label + ' 放弃选择并写明原因', () => {
    const tests = ['tests/alpha.test.ts', 'tests/beta.test.ts'];
    const result = selectTests({ changed: [changedFile], tests, fileContents: {} });
    assert.equal(result.escalated, true);
    assert.deepEqual(result.selected, ['tests/alpha.test.ts', 'tests/beta.test.ts']);
    assert.match(result.reason, new RegExp(label.replace('/', '\\/') + '（'));
  });
}

test('升级触发器优先于映射：同一次改动里既有可映射文件也有触发器，仍然升级', () => {
  const tests = ['tests/alpha.test.ts'];
  const result = selectTests({
    changed: ['tests/alpha.test.ts', 'bin/apk2hap.mjs'],
    tests,
    fileContents: {},
  });
  assert.equal(result.escalated, true);
  assert.match(result.reason, /bin\//);
});

test('无升级时按并集选中，且去重排序稳定', () => {
  const tests = ['tests/beta.test.ts', 'tests/alpha.test.ts'];
  const fileContents = {
    'tests/alpha.test.ts': 'cli/args',
    'tests/beta.test.ts': 'cli/args',
  };
  const result = selectTests({ changed: ['cli/args.ts'], tests, fileContents });
  assert.equal(result.escalated, false);
  assert.deepEqual(result.selected, ['tests/alpha.test.ts', 'tests/beta.test.ts']);
});

// ------------------------------------------------- git 状态解析（纯函数）

test('git 解析：-z 下重命名两侧都取，包外路径被过滤', () => {
  const stdout = [
    'R  apk2hap-cli/cli/a.ts',
    'apk2hap-cli/cli/old.ts',
    '?? apk2hap-cli/tests/x.test.ts',
    ' M docs/a.md',
    '',
  ].join('\u0000');
  const entries = parseGitStatus(stdout);
  assert.deepEqual(
    entries.map((entry) => [entry.status, entry.path, entry.origPath]),
    [
      ['R ', 'apk2hap-cli/cli/a.ts', 'apk2hap-cli/cli/old.ts'],
      ['??', 'apk2hap-cli/tests/x.test.ts', null],
      [' M', 'docs/a.md', null],
    ],
  );
  assert.deepEqual(toPackagePaths(entries, 'apk2hap-cli'), [
    'cli/a.ts',
    'cli/old.ts',
    'tests/x.test.ts',
  ]);
  assert.deepEqual(toPackagePaths(entries, ''), [
    'apk2hap-cli/cli/a.ts',
    'apk2hap-cli/cli/old.ts',
    'apk2hap-cli/tests/x.test.ts',
    'docs/a.md',
  ]);
  assert.deepEqual(
    toPackagePaths(parseGitStatus(' M file.ts\n?? dir/other.ts\n'), ''),
    ['dir/other.ts', 'file.ts'],
  );
});

// ------------------------------------------------------------- 参数解析

test('参数解析：模式三选一、help 优先、未知参数报错、--allow-doc-only 是独立开关', () => {
  assert.deepEqual(parseArgs(['--print']), { ok: true, mode: 'print', allowDocOnly: false });
  assert.deepEqual(parseArgs(['--json']), { ok: true, mode: 'json', allowDocOnly: false });
  assert.deepEqual(parseArgs(['--json', '--allow-doc-only']), { ok: true, mode: 'json', allowDocOnly: true });
  assert.deepEqual(parseArgs(['--help']), { ok: true, mode: 'help', allowDocOnly: false });
  assert.deepEqual(parseArgs(['--run', '--help']), { ok: true, mode: 'help', allowDocOnly: false });
  assert.equal(parseArgs([]).ok, false);
  assert.equal(parseArgs(['--run', '--json']).ok, false);
  assert.equal(parseArgs(['--nope']).ok, false);
  // 只给开关不给模式仍是用法错误：不能靠开关单独「跑起来」
  assert.equal(parseArgs(['--allow-doc-only']).ok, false);
});

// ------------------------------------------------- 端到端（临时假仓库）

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'git ' + args.join(' ') + ' 失败: ' + String(result.stderr));
}

function writeFileAt(base: string, rel: string, content: string): void {
  const abs = join(base, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

/**
 * 造一个「外层 git 仓库 + pkg/ 子包」的临时世界：pkg 下放脚本副本、tests、package.json，
 * 全部提交一次，之后任何写入都是真实改动，供端到端断言使用。
 */
function tempRepo(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'tests-fast-'));
  TEMP_DIRS.push(dir);
  const pkg = join(dir, 'pkg');
  mkdirSync(join(pkg, 'scripts'), { recursive: true });
  mkdirSync(join(pkg, 'tests'), { recursive: true });
  // 脚本用 ../src/cli-main.ts 的 isMain 判入口（软链安全），临时仓要还原同样的相对布局：
  // 只复制脚本本体会让复制体 import 兄弟目录失败（rc=1、stdout 全空）。守卫的单真源不能复制，只能照搬布局。
  mkdirSync(join(pkg, 'src'), { recursive: true });
  cpSync(SCRIPT, join(pkg, 'scripts', 'tests-fast.mjs'));
  cpSync(join(ROOT, 'src', 'cli-main.ts'), join(pkg, 'src', 'cli-main.ts'));
  writeFileAt(pkg, 'package.json', '{"name":"pkg","private":true,"type":"module"}\n');
  writeFileAt(pkg, 'tests/dummy.test.ts', [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("dummy", () => { assert.equal(1, 1); });',
    '',
  ].join('\n'));
  for (const [rel, content] of Object.entries(files)) writeFileAt(pkg, rel, content);
  git(dir, ['init', '-q']);
  git(dir, ['add', '-A']);
  git(dir, ['-c', 'user.name=tests-fast', '-c', 'user.email=tests-fast@example.com', 'commit', '-qm', 'init']);
  return dir;
}

function touch(dir: string, rel: string, content: string): void {
  writeFileAt(join(dir, 'pkg'), rel, content);
}

function runFast(dir: string, args: string[]) {
  const result = spawnSync(process.execPath, [join(dir, 'pkg', 'scripts', 'tests-fast.mjs'), ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('无改动：exit 0，不跑测试，json 里 changed/selected 都为空', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  const human = runFast(dir, ['--run']);
  assert.equal(human.code, 0, String(human.stderr));
  assert.match(human.stdout, /改动（0）：无/);
  assert.match(human.stdout, /无改动：不跑测试/);

  const json = runFast(dir, ['--json']);
  assert.equal(json.code, 0, String(json.stderr));
  const report = JSON.parse(json.stdout);
  assert.deepEqual(report.changed, []);
  assert.deepEqual(report.selected, []);
  assert.equal(report.escalated, false);
  assert.equal(report.exitCode, 0);
});

test('有改动但选不出：exit 2、打印改动清单、不静默通过', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  touch(dir, 'rules/unknown.json', '{}\n');

  const human = runFast(dir, ['--run']);
  assert.equal(human.code, 2);
  const humanOut = String(human.stdout) + String(human.stderr);
  assert.match(humanOut, /rules\/unknown\.json/, '改动清单必须可见');
  assert.match(humanOut, /不静默通过|选不出测试/);

  const json = runFast(dir, ['--json']);
  assert.equal(json.code, 2);
  const report = JSON.parse(json.stdout);
  assert.deepEqual(report.changed, ['rules/unknown.json']);
  assert.deepEqual(report.selected, []);
  assert.equal(report.escalated, false);
  assert.equal(report.exitCode, 2);
});

test('包外改动视为无改动：exit 0 且 --print 无输出', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  writeFileAt(dir, 'other/x.ts', '// 包外\n');
  const printed = runFast(dir, ['--print']);
  assert.equal(printed.code, 0, String(printed.stderr));
  assert.equal(String(printed.stdout).trim(), '');
});

test('--print 输出稳定：两次逐字节相同且只列命中测试', { skip: !GIT_READY }, () => {
  const dir = tempRepo({
    'cli/args.ts': 'export const ARGS = 1;\n',
    'tests/args.test.ts': 'import test from "node:test";\n// 覆盖 cli/args\ntest("args", () => {});\n',
  });
  touch(dir, 'cli/args.ts', 'export const ARGS = 2;\n');
  const first = runFast(dir, ['--print']);
  const second = runFast(dir, ['--print']);
  assert.equal(first.code, 0, String(first.stderr));
  assert.equal(first.stdout, second.stdout);
  assert.deepEqual(String(first.stdout).trim().split('\n'), ['tests/args.test.ts']);
});

test('--json：命中一条映射并跑单个测试，退出码 0，字段齐全', { skip: !GIT_READY }, () => {
  const dir = tempRepo({
    'cli/args.ts': 'export const ARGS = 1;\n',
    'tests/args.test.ts': 'import test from "node:test";\n// 覆盖 cli/args\nimport assert from "node:assert/strict";\ntest("args", () => { assert.equal(1, 1); });\n',
  });
  touch(dir, 'cli/args.ts', 'export const ARGS = 2;\n');
  const json = runFast(dir, ['--json']);
  assert.equal(json.code, 0, String(json.stderr));
  const report = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(report), ['changed', 'escalated', 'reason', 'selected', 'exitCode']);
  assert.deepEqual(report.changed, ['cli/args.ts']);
  assert.deepEqual(report.selected, ['tests/args.test.ts']);
  assert.equal(report.escalated, false);
  assert.equal(report.exitCode, 0);
});

test('升级触发器端到端：--print 列出全量测试且不执行', { skip: !GIT_READY }, () => {
  const dir = tempRepo({ 'tests/other.test.ts': 'import test from "node:test";\ntest("other", () => {});\n' });
  touch(dir, 'tests/fixtures/scope/case.json', '{}\n');
  const printed = runFast(dir, ['--print']);
  assert.equal(printed.code, 0, String(printed.stderr));
  assert.deepEqual(String(printed.stdout).trim().split('\n'), [
    'tests/dummy.test.ts',
    'tests/other.test.ts',
  ]);
});

test('--help：退出码 0，覆盖四种映射、六条触发器与退出码口径', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  const help = runFast(dir, ['--help']);
  assert.equal(help.code, 0, String(help.stderr));
  const text = String(help.stdout);
  for (const needle of [
    'tests/X.test.ts',
    'cli/Y.ts',
    'src/.../*.ts',
    'scripts/Z.mjs',
    'tests/fixtures/',
    'cases/',
    'templates/',
    'scripts/',
    'bin/',
    'package.json',
    '2  用法错误',
    '不是提交判据',
  ]) {
    assert.ok(text.includes(needle), '帮助缺少：' + needle);
  }
});

test('用法错误一律 exit 2：缺模式、模式互斥、未知参数', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  for (const args of [[], ['--run', '--print'], ['--nope']]) {
    const result = runFast(dir, args);
    assert.equal(result.code, 2, '参数 ' + JSON.stringify(args) + ' 应 exit 2');
  }
});

test('--run 透传失败退出码 1：选中一个必失败的测试', { skip: !GIT_READY }, () => {
  const dir = tempRepo({
    'cli/fail-cmd.ts': 'export const FAIL = 1;\n',
    'tests/fail-cmd.test.ts': 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("fails", () => { assert.equal(1, 2); });\n',
  });
  touch(dir, 'cli/fail-cmd.ts', 'export const FAIL = 2;\n');
  const result = runFast(dir, ['--run']);
  assert.equal(result.code, 1, String(result.stderr));
  assert.match(String(result.stdout), /选中（1）/);
  assert.match(String(result.stdout), /tests\/fail-cmd\.test\.ts/);
});

// --------------------------------------------- 纯文档豁免（--allow-doc-only）

test('纯文档集合：docs/contracts 与 skills/rules/templates 下即使 .md 也不算文档', () => {
  for (const file of [
    'docs/contracts/handoff-pack.md',
    'docs/migration-routes.md',
    'skills/apk2hap/SKILL.md',
    'rules/ui-arkui-patterns.md',
    'templates/basic/README.md',
    'tests/fixtures/README.md',
    'src/demo/README.md',
  ]) {
    assert.equal(docOnlyRule(file), null, file + ' 不应算纯文档（有测试断言或被代码路径引用）');
  }
  for (const file of ['README.md', 'README.zh-CN.md', 'AGENTS.md', 'LICENSE', 'docs/guide.md', 'docs/contracts.md']) {
    assert.ok(docOnlyRule(file) !== null, file + ' 应算纯文档');
  }
  const mixed = classifyDocOnly(['README.md', 'src/demo/thing.ts']);
  assert.equal(mixed.docOnly, false);
  assert.deepEqual(mixed.nonDoc, ['src/demo/thing.ts']);
  assert.deepEqual(mixed.files, [{ file: 'README.md', label: '*.md 正文' }]);
});

test('默认开关关闭：只有 md 改动仍然 exit 2（默认没被放宽）', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  touch(dir, 'README.md', '# readme\n');
  touch(dir, 'docs/guide.md', '# guide\n');
  const human = runFast(dir, ['--run']);
  assert.equal(human.code, 2, String(human.stdout) + String(human.stderr));
  assert.match(String(human.stdout) + String(human.stderr), /不静默通过|选不出测试/);
  const json = runFast(dir, ['--json']);
  assert.equal(json.code, 2);
  assert.equal(JSON.parse(json.stdout).exitCode, 2);
});

test('--allow-doc-only：只有 md/License 改动时 exit 0 且逐条打印依据', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  touch(dir, 'README.md', '# readme\n');
  touch(dir, 'docs/guide.md', '# guide\n');
  touch(dir, 'LICENSE', 'MIT\n');
  const human = runFast(dir, ['--run', '--allow-doc-only']);
  assert.equal(human.code, 0, String(human.stdout) + String(human.stderr));
  const out = String(human.stdout);
  for (const file of ['README.md', 'docs/guide.md', 'LICENSE']) {
    assert.ok(out.includes(file), '必须逐条列出 ' + file + '：\n' + out);
  }
  assert.match(out, /仅文档改动，无被测物，按 --allow-doc-only 放行/);
  // --print 的 stdout 只放测试文件名：放行依据走 stderr，不污染机器读输出
  const printed = runFast(dir, ['--print', '--allow-doc-only']);
  assert.equal(printed.code, 0, String(printed.stderr));
  assert.equal(String(printed.stdout).trim(), '');
  assert.match(String(printed.stderr), /仅文档改动，无被测物/);
  const json = runFast(dir, ['--json', '--allow-doc-only']);
  assert.equal(json.code, 0, String(json.stderr));
  const report = JSON.parse(json.stdout);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.selected, []);
  assert.equal(report.reason, DOC_ALLOW_REASON);
  assert.deepEqual(report.changed, ['LICENSE', 'README.md', 'docs/guide.md']);
});

test('--allow-doc-only：混进未映射的 src 文件仍 exit 2 并点名', { skip: !GIT_READY }, () => {
  const dir = tempRepo();
  touch(dir, 'README.md', '# readme\n');
  touch(dir, 'src/demo/thing.ts', 'export const X = 1;\n');
  const human = runFast(dir, ['--run', '--allow-doc-only']);
  assert.equal(human.code, 2, String(human.stdout) + String(human.stderr));
  const out = String(human.stdout) + String(human.stderr);
  assert.match(out, /src\/demo\/thing\.ts/, '必须点名未映射文件：\n' + out);
  assert.match(out, /不属于纯文档集合/);
  const json = runFast(dir, ['--json', '--allow-doc-only']);
  assert.equal(json.code, 2);
  assert.match(JSON.parse(json.stdout).reason, /src\/demo\/thing\.ts/);
});

test('--allow-doc-only：md 与已映射改动混合时走正常选测，不因 md 失败', { skip: !GIT_READY }, () => {
  const dir = tempRepo({
    'cli/args.ts': 'export const ARGS = 1;\n',
    'tests/args.test.ts': 'import test from "node:test";\n// 覆盖 cli/args\ntest("args", () => {});\n',
  });
  touch(dir, 'cli/args.ts', 'export const ARGS = 2;\n');
  touch(dir, 'README.md', '# readme\n');
  const printed = runFast(dir, ['--print', '--allow-doc-only']);
  assert.equal(printed.code, 0, String(printed.stderr));
  assert.deepEqual(String(printed.stdout).trim().split('\n'), ['tests/args.test.ts']);
  const human = runFast(dir, ['--run', '--allow-doc-only']);
  assert.equal(human.code, 0, String(human.stdout) + String(human.stderr));
  assert.match(String(human.stdout), /选中（1）/);
  assert.doesNotMatch(String(human.stdout), /文档豁免/, '有映射时不打印文档豁免，避免误读成放行');
});
