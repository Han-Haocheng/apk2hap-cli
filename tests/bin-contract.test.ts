import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * 分发器契约（bin/apk2hap.mjs）：--list / --help / 未知子命令是对外契约，这里逐条钉死。
 * - --list 的条目集合必须等于 cli/*.ts 的文件集合（新增一个 cli 入口即自动获得子命令）
 * - 每条 description 必须是「用途」：非空、且不得回落到拆包留下的 wrapper 路径文本
 * - 未知子命令 exit 2，stdout 空、stderr 有提示；裸调用与 --help 都 exit 0
 * 只 spawn bin/apk2hap.mjs 本身，不触达真实 SDK / 工程，也不写任何文件。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const binPath = join(repoRoot, 'bin', 'apk2hap.mjs');
const cliDir = join(repoRoot, 'cli');

/** 拆包后 30/32 个 cli 文件头被改写成这类文本：这是路径，不是用途。 */
const DEGRADED_MARKERS = ['兼容 wrapper', '实现位于'];

/** bin 的兜底文案前缀：三层都取不到用途时才会出现，出现即说明解析链全废。 */
const FALLBACK_MARK = '用途说明尚未登记';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface CommandRecord {
  name: string;
  description: string;
  file: string;
}

function runBin(args: string[]): RunResult {
  // 显式剔除 spec 路径覆盖：本地/CI 的 APK2HAP_TOOLS_SPEC 会改掉 --list 输出，断言只认仓内默认路径。
  const env = { ...process.env };
  delete env.APK2HAP_TOOLS_SPEC;
  const res = spawnSync(process.execPath, [binPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 15000,
    env,
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function cliFiles(): string[] {
  return readdirSync(cliDir)
    .filter((f) => f.endsWith('.ts'))
    .sort();
}

function listCommands(): CommandRecord[] {
  const res = runBin(['--list']);
  assert.equal(res.code, 0, '--list 必须 exit 0，stderr：' + res.stderr.slice(0, 400));
  const parsed: unknown = JSON.parse(res.stdout);
  assert.ok(Array.isArray(parsed), '--list 必须输出 JSON 数组');
  return parsed as CommandRecord[];
}

test('--list：exit 0，条目集合与 cli/*.ts 文件集合一一对应', () => {
  const list = listCommands();
  const files = cliFiles();
  assert.ok(files.length > 0, 'cli/ 下应有子命令入口');
  assert.equal(list.length, files.length, '--list 条目数必须等于 cli/*.ts 文件数');
  assert.deepEqual(
    list.map((c) => c.name),
    files.map((f) => f.slice(0, -3)),
  );
  assert.deepEqual(
    list.map((c) => c.file),
    files.map((f) => 'cli/' + f),
  );
  for (const cmd of list) {
    assert.equal(typeof cmd.name, 'string', 'name 必须是字符串');
    assert.equal(typeof cmd.description, 'string', cmd.name + ' 的 description 必须是字符串');
    assert.equal(typeof cmd.file, 'string', 'file 必须是字符串');
  }
});

test('--list：每条 description 都是用途描述（非空、不含拆包 wrapper 标记、不落兜底文案）', () => {
  const binSource = readFileSync(binPath, 'utf8');
  assert.ok(
    binSource.includes(FALLBACK_MARK),
    '兜底文案基线漂移：bin 已不含「' + FALLBACK_MARK + '」，同步更新本断言',
  );

  const list = listCommands();
  assert.ok(list.length > 0);
  for (const cmd of list) {
    const description = cmd.description.trim();
    assert.notEqual(description, '', cmd.name + ' 的 description 不能为空');
    for (const marker of DEGRADED_MARKERS) {
      assert.equal(
        description.includes(marker),
        false,
        cmd.name + ' 的 description 退化为路径（含「' + marker + '」）：' + description,
      );
    }
    assert.doesNotMatch(
      description,
      /^(?:\.{0,2}\/)?(?:src|cli)\/\S+\.(?:ts|mjs|js)$/,
      cmd.name + ' 的 description 只剩一个文件路径：' + description,
    );
    assert.equal(
      description.startsWith(FALLBACK_MARK),
      false,
      cmd.name + ' 的 description 落到兜底文案（spec/cli/src 三层全废）：' + description,
    );
  }
});

test('未知子命令：exit 2，stdout 空、stderr 非空', () => {
  const res = runBin(['apk2hap-no-such-subcommand']);
  assert.equal(res.code, 2, '未知子命令必须 exit 2');
  assert.equal(res.stdout, '', '未知子命令不得往 stdout 写内容');
  assert.notEqual(res.stderr.trim(), '', '未知子命令必须在 stderr 给出提示');
  assert.ok(res.stderr.includes('未知子命令'), 'stderr 应说明是未知子命令，实际：' + res.stderr.slice(0, 200));
  for (const cmd of listCommands()) {
    assert.ok(res.stderr.includes(cmd.name), 'stderr 的帮助里应列出子命令 ' + cmd.name);
  }
});

test('未知子命令 gate：exit 2，stderr 指向 flow gate run precommit 且不带绝对路径', () => {
  const res = runBin(['gate']);
  assert.equal(res.code, 2, 'gate 不是本工具子命令，必须 exit 2');
  assert.equal(res.stdout, '', 'gate 不得往 stdout 写内容');
  assert.ok(res.stderr.includes('未知子命令'), 'stderr 应说明是未知子命令，实际：' + res.stderr.slice(0, 200));
  const hintLine =
    res.stderr.split('\n').find((line) => line.includes('flow gate run precommit')) ?? '';
  assert.notEqual(
    hintLine,
    '',
    'stderr 应给出一行替代命令 flow gate run precommit；首行：' + res.stderr.split('\n')[0],
  );
  assert.doesNotMatch(
    hintLine,
    /\/(?:mnt|home|Users|usr|opt|root|tmp)\//,
    '提示行不得含绝对路径：' + hintLine,
  );
});

test('未知子命令非外部工具域：exit 2，不给替代命令提示', () => {
  const res = runBin(['bogus']);
  assert.equal(res.code, 2, '未知子命令必须 exit 2');
  assert.ok(res.stderr.includes('未知子命令'), 'stderr 应说明是未知子命令，实际：' + res.stderr.slice(0, 200));
  assert.equal(
    res.stderr.includes('flow gate run precommit'),
    false,
    '非外部工具域不得出现替代命令提示',
  );
});

test('裸调用与 --help：均 exit 0 且打印完整子命令表', () => {
  const list = listCommands();
  for (const args of [[], ['--help']]) {
    const label = args.length === 0 ? '裸调用' : '--help';
    const res = runBin(args);
    assert.equal(res.code, 0, label + ' 必须 exit 0');
    assert.equal(res.stderr, '', label + ' 不应往 stderr 写内容');
    assert.ok(
      res.stdout.includes('子命令（' + list.length + '）'),
      label + ' 的表头应给出子命令条数 ' + list.length,
    );
    for (const cmd of list) {
      const escaped = cmd.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(
        res.stdout,
        new RegExp('^ {2}' + escaped + ' {2,}\\S', 'm'),
        label + ' 应列出子命令 ' + cmd.name + ' 及其说明',
      );
    }
  }
});
