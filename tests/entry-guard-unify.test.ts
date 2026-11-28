/**
 * 入口守卫统一后的回归契约（循环覆盖，不再逐个手写）。
 *
 * 覆盖对象由扫描发现，共三类：
 *   1) cli/*.ts 全部门面 —— AGENTS.md 契约「每个文件一个 CLI」，软链调用必须真执行；
 *   2) src/**\/*.ts 里调用 isMain 的模块 —— 可独立执行的实现本体；
 *   3) scripts/*.mjs 里调用 isMain 的脚本。
 * 每个入口跑两次 --help：直连 + /tmp 软链，断言 rc=0、stdout 字节数 > 0、两者逐字节相同；
 * 再对「带守卫」的入口加反向断言：被独立 importer 文件 import 时不得执行 main。
 *
 * 为什么必须循环而非取样：上一轮只给 cli/extract-closure.ts 做了 E2E，
 * 另外 7 个 src 实现的守卫仍静默失效（软链调用 rc=0、stdout 0 行）没被发现。
 *
 * 反向断言的坑：不能用 `node -e "import(...)"` 代替 importer 文件 —— 那时 argv[1] 缺失，
 * 守卫在「argv[1] 取不到」处短路返回 false，恒真型缺陷会假通过。必须让导入方是真文件。
 *
 * 写域提示：scripts/tests-fast.mjs:481 仍是旧式守卫（本卡写域外，另行处理），
 * 所以旧式守卫扫描只覆盖 cli/ 与 src/（这两处当前零残留）。
 *
 * 跑法：node --test tests/entry-guard-unify.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** 统一后的唯一判定写法；扫描靠它认「这个文件是入口」。 */
const GUARD = 'isMain(import.meta.url)';
/** --help 输出必含其一（用法行/帮助开关）。 */
const USAGE_MARKER = /--help|-h\b|用法/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', '.agents', '.dsh-ops', 'fixtures']);

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-unify-guard-'));
  tmpDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function walkFiles(dir: string, ext: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      found.push(...walkFiles(abs, ext));
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      found.push(abs);
    }
  }
  return found;
}

/** 相对包根的 POSIX 风格路径（断言失败时好看，也便于比对）。 */
function relPath(abs: string): string {
  return relative(repoRoot, abs).split('\\').join('/');
}

function sourceOf(abs: string): string {
  return readFileSync(abs, 'utf8');
}

const CLI_ENTRIES = walkFiles(join(repoRoot, 'cli'), '.ts').map(relPath).sort();
const GUARDED_SRC = walkFiles(join(repoRoot, 'src'), '.ts')
  .filter((abs) => sourceOf(abs).includes(GUARD)).map(relPath).sort();
const GUARDED_SCRIPTS = walkFiles(join(repoRoot, 'scripts'), '.mjs')
  .filter((abs) => sourceOf(abs).includes(GUARD)).map(relPath).sort();

/** 带守卫的入口：可以做「被 import 时不得执行 main」的反向断言。 */
const GUARDED_ENTRIES = [
  ...CLI_ENTRIES.filter((rel) => sourceOf(join(repoRoot, rel)).includes(GUARD)),
  ...GUARDED_SRC,
  ...GUARDED_SCRIPTS,
];
/** 软链/直连等价断言的覆盖面：全部门面 + 全部带守卫的实现/脚本。 */
const LINK_ENTRIES = [...CLI_ENTRIES, ...GUARDED_SRC, ...GUARDED_SCRIPTS];

interface Run {
  rc: number | null;
  stdout: string;
  stderr: string;
}

function runNode(entry: string, args: string[]): Run {
  const result = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', cwd: repoRoot });
  return { rc: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** 在临时目录里建一条指向真实入口的软链（扩展名保持一致，加载器才按 .ts/.mjs 处理）。 */
function linkTo(tmpDir: string, rel: string): string {
  const link = join(tmpDir, 'link-' + basename(rel));
  symlinkSync(join(repoRoot, rel), link);
  return link;
}

test('发现基线：门面与带守卫入口的数量不低于本卡基线（防静默漏扫）', () => {
  assert.ok(CLI_ENTRIES.length >= 32, 'cli/*.ts 门面应 >= 32 个，实际 ' + CLI_ENTRIES.length);
  assert.ok(GUARDED_SRC.length >= 7, '带守卫的 src 可执行模块应 >= 7 个，实际 ' + GUARDED_SRC.length);
  assert.ok(GUARDED_SCRIPTS.length >= 5, '带守卫的 scripts 应 >= 5 个，实际 ' + GUARDED_SCRIPTS.length);
  assert.ok(GUARDED_ENTRIES.length >= 19, '带守卫入口合计应 >= 19 个，实际 ' + GUARDED_ENTRIES.length);
});

for (const rel of LINK_ENTRIES) {
  test(`软链调用 ${rel} --help：rc=0、有输出，且与直连逐字节一致`, () => {
    const direct = runNode(rel, ['--help']);
    assert.equal(direct.rc, 0, `直连 rc 应为 0，实际 ${String(direct.rc)}；stderr=${direct.stderr}`);
    assert.ok(Buffer.byteLength(direct.stdout) > 0, '直连 stdout 不应为空（对照组）');
    assert.match(direct.stdout, USAGE_MARKER, '直连 stdout 应是用法帮助');

    const linked = runNode(linkTo(makeTmp(), rel), ['--help']);
    assert.equal(linked.rc, 0, `软链 rc 应为 0，实际 ${String(linked.rc)}；stderr=${linked.stderr}`);
    assert.ok(
      Buffer.byteLength(linked.stdout) > 0,
      '软链调用 stdout 不应为空（守卫失效时实测 rc=0、0 字节，静默不干活）',
    );
    assert.match(linked.stdout, USAGE_MARKER, '软链 stdout 应是用法帮助');
    assert.equal(linked.stdout, direct.stdout, '软链与直连的 stdout 应逐字节相同');
  });
}

for (const rel of GUARDED_ENTRIES) {
  test(`被 import 时 ${rel} 不得执行 main`, () => {
    const dir = makeTmp();
    const importer = join(dir, 'importer.mjs');
    writeFileSync(
      importer,
      `import(${JSON.stringify(pathToFileURL(join(repoRoot, rel)).href)})` +
        `.then(() => console.log('IMPORTED'))\n`,
      'utf8',
    );
    const run = runNode(importer, []);
    assert.equal(run.rc, 0, `import 应成功，rc 实际 ${String(run.rc)}；stderr=${run.stderr}`);
    assert.equal(run.stdout, 'IMPORTED\n', '被 import 时不应有任何额外 stdout（有输出即说明 main 被误执行）');
  });
}

test('cli/ 与 src/ 里不再有旧式入口守卫（真源只有 src/cli-main.ts）', () => {
  // 旧式写法在软链调用下必然为 false，或（SELF 互比那种）恒真导致 import 也跑 main。
  const LEGACY_PATTERNS: Array<[RegExp, string]> = [
    [/process\.argv\[1\][^;\n]*===[^;\n]*fileURLToPath\(import\.meta\.url\)/, 'argv[1] 与 fileURLToPath(import.meta.url) 直接比较'],
    [/fileURLToPath\(import\.meta\.url\) === resolve\(/, 'fileURLToPath(import.meta.url) === resolve(argv1)'],
    [/pathToFileURL\(resolve\([^);]*argv[^);]*\)\)\.href === import\.meta\.url/, 'pathToFileURL(resolve(argv1)).href === import.meta.url'],
    [/pathToFileURL\(resolve\(process\.argv\[1\]\)\)\.href === pathToFileURL\(SELF\)\.href/, 'SELF 互比（相同来源两侧比较）'],
  ];
  const files = [
    ...CLI_ENTRIES,
    ...walkFiles(join(repoRoot, 'src'), '.ts').map(relPath).sort(),
  ].filter((rel) => rel !== 'src/cli-main.ts'); // 真源本身的注释里写着旧写法，不算残留

  const hits: string[] = [];
  for (const rel of files) {
    sourceOf(join(repoRoot, rel)).split('\n').forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return; // 注释不算代码
      for (const [pattern, label] of LEGACY_PATTERNS) {
        if (pattern.test(line)) hits.push(`${rel}:${index + 1} ${label}`);
      }
    });
  }
  assert.deepEqual(hits, [], '仍有旧式入口守卫：\n' + hits.join('\n'));
});
