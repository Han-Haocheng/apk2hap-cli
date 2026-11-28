/**
 * case --digest 契约（外部用户实测需求）。
 *
 * 背景：消费方的门禁缓存键是「case 内容 sha + 工具 sha + 闭包内容 sha」自己拼的，工具侧没有摘要入口，
 * 于是每个消费方各写一套、口径不一。这里把 `--digest` 钉成只读、确定、可复算的摘要入口：
 *   - 只算摘要，不执行任何 stage（不产生 out/，也不写报告）；
 *   - caseSha = caseDir 下条目按相对路径排序后流式 sha256(`relpath\0sha256(content)`)，排除
 *     out/ .git/ node_modules/，软链不跟随（按 `relpath\0link\0target` 参与）；
 *   - toolSha = dist/build-info.json 的 gitSha，源码树没有该文件时为 'source'；
 *   - digest = sha256("case:<caseSha>\ntool:<toolSha>\nversion:<toolVersion>")，无时间戳、无绝对路径。
 * 沙箱形态与 tests/case-resolution.test.ts 一致：把 cli/case.ts + 固定 src 依赖拷进临时包根。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

interface TestHooks {
  after(fn: () => void): void;
}

interface DigestJson {
  caseId: string;
  caseDir: string;
  casesSource: string;
  caseSha: string;
  caseFileCount: number;
  toolSha: string;
  toolVersion: string;
  digest: string;
}

const baseEnv: NodeJS.ProcessEnv = Object.assign({}, process.env);
delete baseEnv.APK2HAP_CODE_ROOT;
delete baseEnv.APK2HAP_PROJECT_ROOT;
delete baseEnv.APK2HAP_CASES_DIR;

/** 假 stage：若被真的执行，会在 cwd 留下 marker.txt —— 「没执行 stage」的直接物证。 */
const MARK_FIXTURE = "import { writeFileSync } from 'node:fs';" + String.fromCharCode(10) +
  "writeFileSync('marker.txt', 'stage-ran', 'utf8');" + String.fromCharCode(10);

function madeTmp(t: TestHooks, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** 独立沙箱：与真实检出同形（package.json / cli / src / fixtures），于是它就是被测的 codeRoot。 */
function makeSandbox(t: TestHooks): string {
  const root = madeTmp(t, 'apk2hap-case-digest-');
  put(join(root, 'package.json'), JSON.stringify({ name: 'case-digest-sandbox', version: '0.2.0', type: 'module' }, null, 2));
  for (const rel of ['cli/case.ts', 'src/orchestration/case.ts', 'src/repo-root.ts', 'src/tool-script.ts', 'src/exit-codes.ts']) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    cpSync(join(repoRoot, rel), join(root, rel));
  }
  put(join(root, 'fixtures', 'mark.mjs'), MARK_FIXTURE);
  return root;
}

/** 一只有效 case：stages 模式；argv 指向会留痕的 fixture（被跑就能看出来）。 */
function putCase(casesDir: string, id: string): string {
  const dir = join(casesDir, id);
  put(join(dir, 'case.json'), JSON.stringify({
    schemaVersion: 1,
    id,
    title: id + ' fixture',
    lang: 'jvm',
    mode: 'stages',
    stages: [{ name: 'only', title: 'only', argv: ['node', 'fixtures/mark.mjs'], optional: false }],
  }, null, 2) + String.fromCharCode(10));
  return dir;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  json: DigestJson | null;
}

function runDigest(root: string, cwd: string, args: string[]): RunResult {
  const res = spawnSync(process.execPath, [join(root, 'cli', 'case.ts'), ...args], { cwd, encoding: 'utf8', env: baseEnv });
  const stdout = res.stdout ?? '';
  let json: DigestJson | null = null;
  if (stdout.trim() !== '') {
    try {
      json = JSON.parse(stdout) as DigestJson;
    } catch {
      json = null;
    }
  }
  return { code: res.status, stdout, stderr: res.stderr ?? '', json };
}

function digestJson(root: string, cwd: string, caseDir: string): DigestJson {
  const run = runDigest(root, cwd, ['--case', caseDir, '--digest', '--json']);
  assert.equal(run.code, 0, '摘要模式应 exit 0：' + run.stdout + run.stderr);
  assert.ok(run.json, 'stdout 必须是合法 JSON：' + run.stdout);
  return run.json as DigestJson;
}

test('--digest --json：exit 0，不产生 out/ 也不执行 stage（无 marker.txt）', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-digest-corpus-');
  const caseDir = putCase(corpus, 'plain');
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const run = runDigest(root, cwd, ['--case', caseDir, '--digest', '--json']);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.ok(run.json, 'stdout 只应是摘要 JSON：' + run.stdout);
  assert.equal(existsSync(join(cwd, 'out')), false, '--digest 不得写 out/（运行产物）');
  assert.equal(existsSync(join(cwd, 'marker.txt')), false, '--digest 不得执行任何 stage');
  assert.equal(existsSync(join(caseDir, 'out')), false, 'case 目录不得被写脏');
  assert.equal(existsSync(join(cwd, 'out', 'case-report.json')), false, '--digest 不写默认报告');
});

test('确定性：同一输入两次输出逐字节相同', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-digest-corpus-');
  const caseDir = putCase(corpus, 'stable');
  put(join(caseDir, 'data', 'a.txt'), 'alpha');
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const first = runDigest(root, cwd, ['--case', caseDir, '--digest', '--json']);
  const second = runDigest(root, cwd, ['--case', caseDir, '--digest', '--json']);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.equal(first.stdout, second.stdout, '两次 stdout 必须逐字节相同（无时间戳/随机值）');
  assert.deepEqual(first.json, second.json);
});

test('改一个文件内容：caseSha 变，digest 变，caseFileCount 不变', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-digest-corpus-');
  const caseDir = putCase(corpus, 'mutate');
  put(join(caseDir, 'payload', 'a.txt'), 'one');
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const before = digestJson(root, cwd, caseDir);
  put(join(caseDir, 'payload', 'a.txt'), 'two');
  const after = digestJson(root, cwd, caseDir);

  assert.notEqual(after.caseSha, before.caseSha, '内容变了 caseSha 必须变');
  assert.notEqual(after.digest, before.digest, '内容变了 digest 必须变');
  assert.equal(after.caseFileCount, before.caseFileCount, '条目数没变');
  assert.match(before.caseSha, /^[0-9a-f]{64}$/);
});

test('新增一个文件：caseSha 变，caseFileCount +1', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-digest-corpus-');
  const caseDir = putCase(corpus, 'append');
  put(join(caseDir, 'payload', 'a.txt'), 'one');
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const before = digestJson(root, cwd, caseDir);
  put(join(caseDir, 'payload', 'b.txt'), '');
  const after = digestJson(root, cwd, caseDir);

  assert.notEqual(after.caseSha, before.caseSha, '新增文件（即使空）必须改变 caseSha');
  assert.equal(after.caseFileCount, before.caseFileCount + 1);
});

test('软链不跟随：目标内容变而 link 文本不变时 caseSha 不变；删掉软链才变', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-digest-corpus-');
  const caseDir = putCase(corpus, 'links');
  put(join(caseDir, 'payload', 'a.txt'), 'stable');
  // 软链指向 case 之外的目标：目标内容变化不属于 case 内容变化
  const outer = madeTmp(t, 'apk2hap-digest-target-');
  const target = join(outer, 'target.txt');
  put(target, 'TARGET-A');
  symlinkSync(target, join(caseDir, 'payload', 'link.txt'));
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const before = digestJson(root, cwd, caseDir);
  put(target, 'TARGET-B');
  const afterTargetChange = digestJson(root, cwd, caseDir);
  assert.equal(afterTargetChange.caseSha, before.caseSha, '软链目标内容变了但 link 文本没变：caseSha 必须不变（不跟随）');
  assert.equal(afterTargetChange.digest, before.digest);

  // 反证：软链本身确实参与摘要（删掉它就变），不是「被忽略」
  rmSync(join(caseDir, 'payload', 'link.txt'));
  const afterRemove = digestJson(root, cwd, caseDir);
  assert.notEqual(afterRemove.caseSha, before.caseSha, '软链是摘要的一部分，删掉必须改变 caseSha');
  assert.equal(afterRemove.caseFileCount, before.caseFileCount - 1);
});

test('--json 字段集齐全，digest 可由 caseSha/toolSha/toolVersion 复算', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-digest-corpus-');
  const caseDir = putCase(corpus, 'fields');
  put(join(caseDir, 'payload', 'a.txt'), 'one');
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const json = digestJson(root, cwd, caseDir);
  assert.deepEqual(Object.keys(json).sort(), [
    'caseDir', 'caseFileCount', 'caseId', 'caseSha', 'casesSource', 'digest', 'toolSha', 'toolVersion',
  ], '字段集合固定（多一个少一个都算契约变更）');
  assert.equal(json.caseId, 'fields');
  assert.equal(json.caseDir, caseDir, 'caseDir 必须是绝对路径');
  assert.equal(json.casesSource, 'explicit');
  assert.equal(typeof json.caseFileCount, 'number');
  // 沙箱没有 dist/build-info.json：toolSha 必须是明示的 'source'，版本读沙箱 package.json
  assert.equal(json.toolSha, 'source');
  assert.equal(json.toolVersion, '0.2.0');
  const recomputed = createHash('sha256')
    .update('case:' + json.caseSha + String.fromCharCode(10) + 'tool:' + json.toolSha +
      String.fromCharCode(10) + 'version:' + json.toolVersion)
    .digest('hex');
  assert.equal(json.digest, recomputed, 'digest 必须由三个分量复算得出');
  assert.match(json.digest, /^[0-9a-f]{64}$/);
});

test('人读模式：打印 case/caseDir/caseSha/tool build/digest 五行', (t) => {
  const root = makeSandbox(t);
  const corpus = madeTmp(t, 'apk2hap-digest-corpus-');
  const caseDir = putCase(corpus, 'human');
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const json = digestJson(root, cwd, caseDir);
  const run = runDigest(root, cwd, ['--case', caseDir, '--digest']);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const lines = run.stdout.trim().split(String.fromCharCode(10));
  assert.equal(lines[0], 'case human');
  assert.equal(lines[1], 'caseDir ' + caseDir);
  assert.ok(lines[2].startsWith('caseSha ' + json.caseSha), 'caseSha 行应与 JSON 一致：' + lines[2]);
  assert.equal(lines[3], 'tool build source, version 0.2.0');
  assert.equal(lines[4], 'digest ' + json.digest);
  assert.equal(lines.length, 5, '人读模式固定五行：' + run.stdout);
});

test('用法错误仍 exit 2：未知 case、缺少 --case', (t) => {
  const root = makeSandbox(t);
  const cwd = madeTmp(t, 'apk2hap-digest-cwd-');

  const unknown = runDigest(root, cwd, ['--case', 'ghost', '--digest', '--json']);
  assert.equal(unknown.code, 2, unknown.stdout + unknown.stderr);
  assert.equal(unknown.stdout, '', '失败时 stdout 不得有 JSON');
  assert.match(unknown.stderr, /未知 case/);

  const missing = runDigest(root, cwd, ['--digest', '--json']);
  assert.equal(missing.code, 2, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /--case/);
});
