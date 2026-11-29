import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * issue #16：lint-arkts 只统计「编译图内」的 .ets，孤儿文件是覆盖盲区。
 * 修复口径：不改判绿条件，但报告必须显式声明覆盖面（uncheckedFiles / totalEts / checkedEts / coverageMethod），
 * 让「0 ERROR」不再被读成「全绿」。
 *
 * 判据两条来源取并集（源码见 src/arkts/lint-arkts-coverage.ts）：
 * - build-inventory：构建产物 sourceMaps 的 sources[]（假 hvigor 在测试里写这份清单，等价于真 hvigor 的产物）；
 * - static-reachability：从 main_pages.json 的入口沿相对 import 的可达闭包。
 * 用例 1 用「清单只含 Index.ets、helper 靠 import 可达」验证并集，用例 2 验证全覆盖不干扰 PASS，
 * 用例 3 验证两条来源都拿不到时不得静默当成全覆盖。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const lintPath = join(repoRoot, 'cli', 'lint-arkts.ts');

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

const INDEX_REL = 'entry/src/main/ets/pages/Index.ets';
const HELPER_REL = 'entry/src/main/ets/common/helper.ets';
const ORPHAN_REL = 'entry/src/main/ets/pages/OrphanBad.ets';

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-lint-coverage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface EnvOptions {
  orphan?: boolean;
  /** 写 main_pages.json（静态可达性的入口）；false 时入口为空。 */
  entries?: boolean;
}

function makeEnv(t: TestHooks, options: EnvOptions = {}): Env {
  const dir = makeTmp(t);
  const project = join(dir, 'project');
  const ets = join(project, 'entry', 'src', 'main', 'ets');
  mkdirSync(join(ets, 'pages'), { recursive: true });
  mkdirSync(join(ets, 'common'), { recursive: true });
  mkdirSync(join(project, 'entry', 'src', 'main', 'resources', 'base', 'profile'), { recursive: true });
  writeFileSync(
    join(project, 'build-profile.json5'),
    JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }, null, 2),
    'utf8',
  );
  if (options.entries !== false) {
    writeFileSync(
      join(project, 'entry', 'src', 'main', 'resources', 'base', 'profile', 'main_pages.json'),
      JSON.stringify({ src: ['pages/Index'] }, null, 2),
      'utf8',
    );
  }
  // Index 用相对 import 拉 helper：helper 不在构建产物清单里，只能靠静态可达性认定「已检查」
  writeFileSync(join(project, INDEX_REL), "import { helper } from '../common/helper';\nexport const index = helper;\n", 'utf8');
  writeFileSync(join(project, HELPER_REL), 'export const helper = 1;\n', 'utf8');
  if (options.orphan === true) {
    // 孤儿：不被任何入口 import，且含明显错误（未定义符号 + 类型不匹配）
    writeFileSync(
      join(project, ORPHAN_REL),
      'export function orphanTotal(): number {\n  const mismatch: string = 42;\n  return undefinedVariable + mismatch.length;\n}\n',
      'utf8',
    );
  }
  const sdk = join(dir, 'sdk');
  mkdirSync(join(sdk, '26.0.0', 'ets'), { recursive: true });
  const hvigor = join(dir, 'hvigor');
  mkdirSync(join(hvigor, '@ohos', 'hvigor', 'bin'), { recursive: true });
  return { dir, project, sdk, hvigor };
}

function runLint(env: Env, extra: string[] = []): RunResult {
  const res = spawnSync(
    process.execPath,
    [lintPath, '--project', env.project, '--sdk', env.sdk, '--hvigor', env.hvigor, ...extra],
    { cwd: env.dir, encoding: 'utf8', timeout: 120000 },
  );
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/**
 * 假 hvigor：模拟真 hvigor 的「只有编译图内文件才会编译」——
 * 它只把 Index.ets 写进构建产物清单（sourceMaps.json），对孤儿文件一无所知。
 * withInventory=false 时不写任何产物（模拟构建在 CompileArkTS 之前就挂了）。
 */
function writeFakeHvigor(env: Env, withInventory = true): void {
  const script = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    'const project = ' + JSON.stringify(env.project) + ';',
    withInventory
      ? [
          "const out = path.join(project, 'entry', 'build', 'default', 'cache', 'default', 'default@CompileArkTS', 'esmodule', 'debug', 'sourceMaps.json');",
          'fs.mkdirSync(path.dirname(out), { recursive: true });',
          'fs.writeFileSync(out, JSON.stringify({',
          "  'entry|entry|1.0.0|src/main/ets/pages/Index.ts': { sources: [" + JSON.stringify(INDEX_REL) + "] },",
          '}));',
        ].join('\n')
      : '// 不写构建产物清单',
    "process.stdout.write('BUILD SUCCESSFUL in 1 ms\\n');",
    'process.exit(0);',
  ].join('\n');
  writeFileSync(join(env.hvigor, '@ohos', 'hvigor', 'bin', 'hvigor.js'), script + '\n', 'utf8');
}

test('lint-arkts: 孤儿 .ets 进 uncheckedFiles，且 0 ERROR 判定不变（issue #16 回归）', (t) => {
  const env = makeEnv(t, { orphan: true });
  writeFakeHvigor(env);

  const jsonRun = runLint(env, ['--json']);
  assert.equal(jsonRun.code, 0, jsonRun.stdout + jsonRun.stderr);
  const json = JSON.parse(jsonRun.stdout) as Record<string, any>;
  // 判绿条件不变：孤儿文件不会让 arktsErrors 变化，也不会提及它
  assert.equal(json.arktsErrors, 0);
  assert.equal(json.pass, true);
  assert.doesNotMatch(JSON.stringify(json.errors), /OrphanBad/);
  // 但覆盖面必须显式声明
  assert.equal(json.totalEts, 3);
  assert.equal(json.checkedEts, 2);
  assert.equal(json.uncheckedCount, 1);
  assert.deepEqual(json.uncheckedFiles, [ORPHAN_REL], 'uncheckedFiles 必须精确点到孤儿文件');
  assert.equal(json.coverageMethod, 'build-inventory+static-reachability');
  assert.ok(
    json.checkedFiles.includes(INDEX_REL) && json.checkedFiles.includes(HELPER_REL),
    '清单（Index）与静态 import（helper）两条来源应取并集：' + JSON.stringify(json.checkedFiles),
  );

  const human = runLint(env);
  assert.equal(human.code, 0, human.stdout + human.stderr);
  assert.match(human.stdout, /未被检查/);
  assert.match(human.stdout, /未覆盖文件/);
  assert.ok(human.stdout.includes(ORPHAN_REL), '人类输出必须点名孤儿文件：' + human.stdout);
  assert.match(human.stdout, /门禁: PASS/);
});

test('lint-arkts: 全覆盖时 uncheckedFiles 为空，报告声明全覆盖且不干扰 PASS', (t) => {
  const env = makeEnv(t);
  writeFakeHvigor(env);

  const jsonRun = runLint(env, ['--json']);
  assert.equal(jsonRun.code, 0, jsonRun.stdout + jsonRun.stderr);
  const json = JSON.parse(jsonRun.stdout) as Record<string, any>;
  assert.equal(json.arktsErrors, 0);
  assert.equal(json.pass, true);
  assert.equal(json.totalEts, 2);
  assert.equal(json.checkedEts, 2);
  assert.equal(json.uncheckedCount, 0);
  assert.deepEqual(json.uncheckedFiles, [], '全覆盖时 uncheckedFiles 必须是空数组');
  assert.doesNotMatch(jsonRun.stdout, /未覆盖文件/);

  const human = runLint(env);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /全部 2 个 \.ets 均在编译图内/);
  assert.match(human.stdout, /门禁: PASS/);
});

test('lint-arkts: 构建清单与入口都拿不到时 coverageMethod=none，不得静默当全覆盖', (t) => {
  const env = makeEnv(t, { orphan: true, entries: false });
  writeFakeHvigor(env, false);

  const jsonRun = runLint(env, ['--json']);
  const json = JSON.parse(jsonRun.stdout) as Record<string, any>;
  assert.equal(json.coverageMethod, 'none', '两条来源都缺失时必须显式 none');
  // 无法判定时全部候选都算「未覆盖」，不留 fail-open 口子
  assert.equal(json.uncheckedCount, json.totalEts);
  assert.equal(json.checkedEts, 0);
  assert.ok(json.uncheckedFiles.includes(ORPHAN_REL));

  const human = runLint(env);
  assert.match(human.stdout, /无法判定/);
});

test('lint-arkts: --help 声明覆盖语义（孤儿文件不被检查，不作为出包判据）', (t) => {
  const help = runLint({ dir: repoRoot, project: repoRoot, sdk: repoRoot, hvigor: repoRoot }, ['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /覆盖/);
  assert.match(help.stdout, /uncheckedFiles/);
  assert.match(help.stdout, /reachability-probe/);
});

