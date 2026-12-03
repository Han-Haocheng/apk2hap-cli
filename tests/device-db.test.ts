import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * #60 数据库三件套契约测试：全部用假 hdc + 假 sqlite3，不依赖真机。
 * 覆盖：db-pull 正常三件套 / 缺 -wal / 远端缺失 / 主库 0 字节 / recv 进程失败 /
 * db-assert 通过 / 断言失败 / 无 sqlite3。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(repoRoot, 'cli', 'device-test.ts');
const NL = String.fromCharCode(10);
const TARGET = '127.0.0.1:5555';
const BUNDLE = 'com.demo.app';
const RDB = '/data/app/el2/100/database/' + BUNDLE + '/entry/rdb';

interface TestHooks {
  after(fn: () => void): void;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface FakeAction {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  sleepMs?: number;
  writeLastArg?: string;
}

const FAKE_HDC_SCRIPT = [
  '#!/usr/bin/env node',
  'const fs = require("node:fs");',
  'const argv = process.argv.slice(2);',
  'const joined = argv.join(" ");',
  'if (process.env.FAKE_HDC_LOG) fs.appendFileSync(process.env.FAKE_HDC_LOG, JSON.stringify({ argv, joined }) + String.fromCharCode(10));',
  'const config = JSON.parse(fs.readFileSync(process.env.FAKE_HDC_CONFIG, "utf8"));',
  'const entries = Object.entries(config.commands || {}).sort((a, b) => b[0].length - a[0].length);',
  'for (const [key, action] of entries) {',
  '  if (!joined.includes(key)) continue;',
  '  if (action.writeLastArg !== undefined) fs.writeFileSync(argv[argv.length - 1], action.writeLastArg);',
  '  if (action.sleepMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, action.sleepMs);',
  '  if (action.stdout) process.stdout.write(action.stdout);',
  '  if (action.stderr) process.stderr.write(action.stderr);',
  '  process.exit(action.exitCode === undefined ? 0 : action.exitCode);',
  '}',
  'process.exit(0);',
  '',
].join(NL);

const FAKE_SQLITE3_SCRIPT = [
  '#!/usr/bin/env node',
  'const args = process.argv.slice(2);',
  'if (args.includes("-version")) { process.stdout.write("3.99.0"); process.exit(0); }',
  'if (process.env.FAKE_SQLITE3_LOG) require("node:fs").appendFileSync(process.env.FAKE_SQLITE3_LOG, args.join(" ") + String.fromCharCode(10));',
  'if (process.env.FAKE_SQLITE3_EXIT) process.exit(Number(process.env.FAKE_SQLITE3_EXIT));',
  'const value = process.env.FAKE_SQLITE3_OUT === undefined ? "0" : process.env.FAKE_SQLITE3_OUT;',
  'process.stdout.write(value + String.fromCharCode(10));',
  '',
].join(NL);

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'apk2hap-db-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExe(dir: string, name: string, script: string): string {
  const path = join(dir, name);
  writeFileSync(path, script, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

function makeFakeHdc(t: TestHooks): { dir: string; path: string; config: string; log: string } {
  const dir = makeTmp(t);
  const path = writeExe(dir, 'hdc', FAKE_HDC_SCRIPT);
  const config = join(dir, 'config.json');
  const log = join(dir, 'calls.ndjson');
  writeFileSync(config, JSON.stringify({ commands: {} }), 'utf8');
  writeFileSync(log, '', 'utf8');
  process.env.FAKE_HDC_CONFIG = config;
  process.env.FAKE_HDC_LOG = log;
  return { dir, path, config, log };
}

function setCommands(fake: { config: string }, commands: Record<string, FakeAction>): void {
  writeFileSync(fake.config, JSON.stringify({ commands }), 'utf8');
}

function runCli(args: string[], cwd: string, env: Record<string, string> = {}): RunResult {
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    ARKTS_DEVICE_TEST_WAIT_MS: '0',
    ...env,
  };
  delete childEnv.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    env: childEnv,
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function modeLine(name: string, size: number, mode = '-rw-r--r--'): string {
  return mode + ' 1 20020063 20020063 ' + size + ' 2026-12-01 22:40 ' + name + NL;
}

const DIR_LINE = 'drwxrwx--- 1 20020063 20020063 4096 2026-12-01 22:40 ' + RDB + NL;

function dbPullCommands(files: string[], actions: Record<string, FakeAction> = {}): Record<string, FakeAction> {
  const commands: Record<string, FakeAction> = {
    ['shell ls -ld ' + RDB]: { stdout: DIR_LINE },
    ['shell ls -l ' + RDB]: { stdout: files.map((name) => modeLine(name, 4096)).join('') },
  };
  for (const name of files) commands['shell ls -ld ' + RDB + '/' + name] = { stdout: modeLine(name, 4096) };
  commands['file recv'] = { writeLastArg: 'SQLITE_BYTES' };
  return { ...commands, ...actions };
}

test('db-pull 正常：db/-wal/-shm 三件套逐个拉取，exit 0 且落盘非空', (t) => {
  const fake = makeFakeHdc(t);
  setCommands(fake, dbPullCommands(['demo.db', 'demo.db-wal', 'demo.db-shm']));
  const out = join(fake.dir, 'db');
  const res = runCli(['--db-pull', '--target', TARGET, '--bundle', BUNDLE, '--out', out, '--hdc', fake.path, '--json'], fake.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.mode, 'db-pull');
  assert.equal(report.remoteDir, RDB, '必须命中正确层级 entry/rdb');
  assert.deepEqual(report.files.map((file: any) => file.name), ['demo.db', 'demo.db-wal', 'demo.db-shm']);
  assert.deepEqual(report.files.map((file: any) => file.status), ['pulled', 'pulled', 'pulled']);
  for (const file of report.files) assert.ok(file.bytes > 0, file.name + ' 字节数应 > 0');
  assert.equal(statSync(join(out, 'demo.db')).size, Buffer.byteLength('SQLITE_BYTES'));
  assert.equal(existsSync(join(out, 'demo.db-wal')), true);
});

test('db-pull 缺 -wal/-shm：不静默跳过，报告写明「无 -wal」「无 -shm」，主库成功仍 exit 0', (t) => {
  const fake = makeFakeHdc(t);
  setCommands(fake, dbPullCommands(['demo.db']));
  const out = join(fake.dir, 'db');
  const res = runCli(['--db-pull', '--target', TARGET, '--bundle', BUNDLE, '--out', out, '--hdc', fake.path, '--json'], fake.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.files[0].status, 'pulled');
  assert.equal(report.files[1].status, 'absent');
  assert.equal(report.files[2].status, 'absent');
  assert.ok(report.notes.includes('无 -wal'), JSON.stringify(report.notes));
  assert.ok(report.notes.includes('无 -shm'), JSON.stringify(report.notes));
});

test('db-pull 远端缺失：三层探测都没有 rdb 目录 → exit 1 且说明探测数', (t) => {
  const fake = makeFakeHdc(t);
  setCommands(fake, {});
  const out = join(fake.dir, 'db');
  const res = runCli(['--db-pull', '--target', TARGET, '--bundle', BUNDLE, '--out', out, '--hdc', fake.path, '--json'], fake.dir);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.remoteDir, null);
  assert.equal(report.files.length, 0);
  assert.ok(report.probes.length >= 2, '必须留下逐层探测记录');
  assert.match(String(report.notes.join(' ')), /未找到 rdb 目录/);
});

test('db-pull 主库 0 字节：必须 exit 1、写「0 字节」并删除半成品（#59 三条件）', (t) => {
  const fake = makeFakeHdc(t);
  setCommands(fake, dbPullCommands(['demo.db'], { 'file recv': { writeLastArg: '' } }));
  const out = join(fake.dir, 'db');
  const res = runCli(['--db-pull', '--target', TARGET, '--bundle', BUNDLE, '--out', out, '--hdc', fake.path, '--json'], fake.dir);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.files[0].status, 'failed');
  assert.match(String(report.files[0].message), /0 字节/);
  assert.equal(existsSync(join(out, 'demo.db')), false, '0 字节半成品必须删除');
});

test('db-pull recv 进程失败（rc!=0）：必须 exit 1 且写「hdc 失败」', (t) => {
  const fake = makeFakeHdc(t);
  // recv 退出码非 0 但本地留下半截文件：旧判定只看大小会误判成功
  setCommands(fake, dbPullCommands(['demo.db'], { 'file recv': { writeLastArg: 'PARTIAL_BYTES', exitCode: 1 } }));
  const out = join(fake.dir, 'db');
  const res = runCli(['--db-pull', '--target', TARGET, '--bundle', BUNDLE, '--out', out, '--hdc', fake.path, '--json'], fake.dir);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.match(String(report.files[0].message), /hdc 失败/);
  assert.equal(existsSync(join(out, 'demo.db')), false, 'rc!=0 时半截文件必须删除');
});

test('db-assert 通过：执行 SQL 取回整数并与 --expect-min 比较，exit 0', (t) => {
  const fake = makeFakeHdc(t);
  const sqlite = writeExe(fake.dir, 'sqlite3', FAKE_SQLITE3_SCRIPT);
  const out = join(fake.dir, 'db');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'demo.db'), 'SQLITE_BYTES', 'utf8');
  const res = runCli([
    '--db-assert', '--out', out, '--sql', 'select count(*) from chapters',
    '--expect-min', '1', '--sqlite3', sqlite, '--json',
  ], fake.dir, { FAKE_SQLITE3_OUT: '766' });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.value, 766);
  assert.equal(report.ok, true);
});

test('db-assert 断言失败：0 < --expect-min 1 → exit 1', (t) => {
  const fake = makeFakeHdc(t);
  const sqlite = writeExe(fake.dir, 'sqlite3', FAKE_SQLITE3_SCRIPT);
  const out = join(fake.dir, 'db');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'demo.db'), 'SQLITE_BYTES', 'utf8');
  const res = runCli([
    '--db-assert', '--out', out, '--sql', 'select count(*) from chapters',
    '--expect-min', '1', '--sqlite3', sqlite, '--json',
  ], fake.dir, { FAKE_SQLITE3_OUT: '0' });
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout) as Record<string, any>;
  assert.equal(report.value, 0);
  assert.match(String(report.message), /断言失败/);
});

test('db-assert 无 sqlite3：PATH 里没有、也没给 --sqlite3 → exit 2 且说明缺什么', (t) => {
  const fake = makeFakeHdc(t);
  const out = join(fake.dir, 'db');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'demo.db'), 'SQLITE_BYTES', 'utf8');
  const emptyBin = join(fake.dir, 'empty-bin');
  mkdirSync(emptyBin, { recursive: true });
  const res = runCli([
    '--db-assert', '--out', out, '--sql', 'select count(*) from chapters', '--expect-min', '1',
  ], fake.dir, { PATH: emptyBin, SQLITE3: '' });
  assert.equal(res.code, 2, res.stdout + res.stderr);
  assert.match(res.stderr, /缺少 sqlite3/);
});
