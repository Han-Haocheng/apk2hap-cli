#!/usr/bin/env node
/**
 * apk2hap ui-check 契约测试（不需要真机）。
 *
 * 覆盖：
 *   - 纯函数：dumpLayout JSON 解析、时钟子树剔除、归一化 diff、Text 计数；
 *   - png-lite：自造全黑/全白/半屏白 PNG（node:zlib），5 种行过滤还原、亮度采样与全黑判据、非法形态报错；
 *   - 五条判据各自的 PASS/FAIL 与退出码 0/1/3：用 tests/fixtures/ui-check/fake-hdc.mjs 按场景回放
 *     （420B 空树 / 92 节点正常树 / 全黑截图 / 偏暗截图 / 时钟变化 / 动作后变化 / hilog 命中）；
 *   - --cold 冷启动：注入假 Emulator（不碰真实模拟器），覆盖「实例不存在 → 5s 内 fail-fast、exit 2、
 *     message 给 Emulator -create」与「实例在跑但 dump 始终为空 → 仍按超时 exit 3」；
 *   - 分发器契约：--list 出现 ui-check、--help 用法写 apk2hap ui-check 且源码树说明恰好 1 行；
 *   - 真机 smoke：只在 APK2HAP_DEVICE 给定时跑（不硬编码 127.0.0.1:5555）。
 *
 * 跑法：node --test tests/ui-check.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import {
  appInfo,
  diffLayouts,
  isClockText,
  layoutSignature,
  nodeCount,
  normalizeLayout,
  parseLayoutText,
} from '../src/device/ui-check.ts';
import { decodePng, isBlackSample, sampleLuma } from '../src/device/png-lite.ts';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), '..');
const CLI = join(REPO_ROOT, 'cli', 'ui-check.ts');
const BIN = join(REPO_ROOT, 'bin', 'apk2hap.mjs');
const FIXTURES = join(REPO_ROOT, 'tests', 'fixtures', 'ui-check');

const tmpDirs: string[] = [];
function makeTmp(prefix = 'apk2hap-ui-check-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// PNG 夹具构造（只用 node:zlib，零依赖）
// ---------------------------------------------------------------------------

function crc32(input: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input[i];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function channelsOfColorType(colorType: number): number {
  if (colorType === 0) return 1;
  if (colorType === 2) return 3;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  throw new Error('测试夹具不支持的颜色类型 ' + colorType);
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const dl = Math.abs(estimate - left);
  const du = Math.abs(estimate - up);
  const dul = Math.abs(estimate - upLeft);
  if (dl <= du && dl <= dul) return left;
  if (du <= dul) return up;
  return upLeft;
}

interface PngOptions {
  width: number;
  height: number;
  colorType?: number;
  pixel: (x: number, y: number) => number[];
  filters?: number[];
  bitDepth?: number;
  interlace?: number;
}

function makePng(options: PngOptions): Buffer {
  const width = options.width;
  const height = options.height;
  const colorType = options.colorType === undefined ? 6 : options.colorType;
  const channels = channelsOfColorType(colorType);
  const filters = options.filters === undefined ? [0] : options.filters;
  const rows: Buffer[] = [];
  let prev: Buffer | null = null;
  for (let y = 0; y < height; y++) {
    const raw = Buffer.alloc(width * channels);
    for (let x = 0; x < width; x++) {
      const px = options.pixel(x, y);
      for (let c = 0; c < channels; c++) raw[x * channels + c] = px[c];
    }
    const filter = filters[y % filters.length];
    const encoded = Buffer.alloc(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const left = i >= channels ? raw[i - channels] : 0;
      const up = prev === null ? 0 : prev[i];
      const upLeft = prev === null || i < channels ? 0 : prev[i - channels];
      const pred = filter === 0 ? 0
        : filter === 1 ? left
          : filter === 2 ? up
            : filter === 3 ? Math.floor((left + up) / 2)
              : paeth(left, up, upLeft);
      encoded[i] = (raw[i] - pred) & 0xff;
    }
    rows.push(Buffer.concat([Buffer.from([filter]), encoded]));
    prev = raw;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = options.bitDepth === undefined ? 8 : options.bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = options.interlace === undefined ? 0 : options.interlace;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function solid(png: Buffer, width: number, height: number, rgba: number[], colorType = 6): Buffer {
  return makePng({ width, height, colorType, pixel: () => rgba });
}

const BLACK_PNG = solid(Buffer.alloc(0), 64, 64, [0, 0, 0, 255]);
const WHITE_PNG = solid(Buffer.alloc(0), 64, 64, [255, 255, 255, 255]);
const WHITE_RGB_PNG = makePng({ width: 32, height: 16, colorType: 2, pixel: () => [255, 255, 255] });
const HALF_PNG = makePng({
  width: 100, height: 100, colorType: 6,
  pixel: (x) => (x < 50 ? [255, 255, 255, 255] : [0, 0, 0, 255]),
});

// ---------------------------------------------------------------------------
// png-lite
// ---------------------------------------------------------------------------

test('png-lite：全黑截图判全黑，全白截图判亮屏', () => {
  const black = sampleLuma(BLACK_PNG, 4);
  assert.equal(black.mean, 0);
  assert.equal(black.litPct, 0);
  assert.equal(isBlackSample(black), true, '全黑必须判全黑');

  const white = sampleLuma(WHITE_PNG, 4);
  assert.equal(white.mean, 255);
  assert.equal(white.litPct, 100);
  assert.equal(isBlackSample(white), false, '全白不能判全黑');

  const rgb = sampleLuma(WHITE_RGB_PNG, 1);
  assert.equal(rgb.mean, 255, 'RGB（colorType 2）也要能解');
  assert.equal(rgb.width, 32);
  assert.equal(rgb.height, 16);
});

test('png-lite：半屏白 litPct 约 50%，采样步长生效', () => {
  const sample = sampleLuma(HALF_PNG, 4);
  assert.ok(sample.litPct > 45 && sample.litPct < 55, '半屏白应约 50%，实际 ' + sample.litPct);
  assert.equal(sample.step, 4);
  assert.equal(sample.sampled, 25 * 25, '100x100 按 4 采样应为 25x25 个点');
});

test('png-lite：5 种行过滤还原出的像素一致', () => {
  const pixel = (x: number, y: number): number[] => [(x * 7) % 256, (y * 11) % 256, (x + y) % 256, 255];
  const plain = makePng({ width: 17, height: 9, colorType: 6, pixel, filters: [0] });
  const filtered = makePng({ width: 17, height: 9, colorType: 6, pixel, filters: [1, 2, 3, 4, 0] });
  assert.deepEqual(Array.from(decodePng(filtered).pixels), Array.from(decodePng(plain).pixels), '去过滤后必须逐字节相同');
});

test('png-lite：非法形态明确报错（非 PNG / 16-bit / 隔行）', () => {
  assert.throws(() => sampleLuma(Buffer.from('not a png'), 4), /不是 PNG/);
  const deep = makePng({ width: 8, height: 8, pixel: () => [0, 0, 0, 255], bitDepth: 16 });
  assert.throws(() => decodePng(deep), /位深不支持/);
  const interlaced = makePng({ width: 8, height: 8, pixel: () => [0, 0, 0, 255], interlace: 1 });
  assert.throws(() => decodePng(interlaced), /隔行/);
});

// ---------------------------------------------------------------------------
// 布局解析 / 归一化 / diff
// ---------------------------------------------------------------------------

const OK_TEXT = readFileSync(join(FIXTURES, 'layout-ok.json'), 'utf8');
const CLOCK_TEXT = readFileSync(join(FIXTURES, 'layout-clock.json'), 'utf8');
const AFTER_TEXT = readFileSync(join(FIXTURES, 'layout-after.json'), 'utf8');

test('布局解析：跳过 dumpLayout 提示行，取到 92 节点与根 child[0] 的应用信息', () => {
  const root = parseLayoutText('DumpLayout successfully, saved at /data/local/tmp/x.json\n' + OK_TEXT);
  assert.equal(nodeCount(root), 92);
  const info = appInfo(root);
  assert.equal(info.bundleName, 'com.example.uitest');
  assert.equal(info.abilityName, 'EntryAbility');
  assert.equal(info.pagePath, 'pages/Index');
  assert.equal(root.children[0].children.length, 2, '合成根下应只有应用节点');
});

test('布局解析：数组形态（-i 窗口列表）与缺 JSON 都明确报错', () => {
  assert.throws(() => parseLayoutText('[{"attributes":{}}]'), /数组/);
  assert.throws(() => parseLayoutText('no json here'), /找不到 {/);
  assert.throws(() => parseLayoutText('{"attributes":'), /不完整/);
});

test('时钟子树剔除：只有时钟 text 变化时签名相同、diff 为空', () => {
  assert.equal(isClockText('12:34'), true);
  assert.equal(isClockText('12:34:56'), true);
  assert.equal(isClockText('下午 12:34'), true);
  assert.equal(isClockText('条目 12:34'), false);

  const ok = parseLayoutText(OK_TEXT);
  const clock = parseLayoutText(CLOCK_TEXT);
  assert.equal(normalizeLayout(ok).length, 91, '92 节点里 1 个时钟 Text 被剔除');
  assert.equal(layoutSignature(ok), layoutSignature(clock), '时钟变化不得影响归一化签名');
  assert.equal(diffLayouts(ok, clock).length, 0, '时钟变化不得产生 diff');
});

test('归一化 diff：动作后新增 Text 与 pagePath 变化都能量到', () => {
  const before = parseLayoutText(OK_TEXT);
  const afterLayout = parseLayoutText(AFTER_TEXT);
  const changes = diffLayouts(before, afterLayout);
  assert.ok(changes.length > 0, 'diff 不应为空');
  assert.ok(changes.some((change) => change.type === 'Text'), '新增 Text 节点应被计入');
  assert.equal(appInfo(afterLayout).pagePath, 'pages/Detail');
});

// ---------------------------------------------------------------------------
// fake hdc 场景执行
// ---------------------------------------------------------------------------

interface Sandbox {
  dir: string;
  fake: string;
  scenario: string;
  state: string;
}

function makeSandbox(): Sandbox {
  const dir = makeTmp();
  const fake = join(dir, 'fake-hdc');
  copyFileSync(join(FIXTURES, 'fake-hdc.mjs'), fake);
  chmodSync(fake, 0o755);
  return { dir, fake, scenario: join(dir, 'scenario.json'), state: join(dir, 'state.json') };
}

interface Scenario {
  layouts?: string[];
  screens?: string[];
  hilog?: string[];
  aaStartStdout?: string;
  aaStartExitCode?: number;
  installStdout?: string;
  installExitCode?: number;
  dumpPrompt?: string;
}

function setScenario(box: Sandbox, scenario: Scenario): void {
  writeFileSync(box.scenario, JSON.stringify(scenario) + '\n', 'utf8');
  writeFileSync(box.state, '{}\n', 'utf8');
}

function writeJson(box: Sandbox, name: string, value: unknown): string {
  const path = join(box.dir, name);
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
  return path;
}

function writeScenarioPng(box: Sandbox, name: string, png: Buffer): string {
  writeFileSync(join(box.dir, name), png);
  return name;
}

interface RunOut {
  code: number | null;
  stdout: string;
  stderr: string;
  json: Record<string, any> | null;
}

function runCli(box: Sandbox, args: string[], extraEnv: Record<string, string | undefined> = {}): RunOut {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  env.FAKE_HDC_SCENARIO = box.scenario;
  env.FAKE_HDC_STATE = box.state;
  env.APK2HAP_UI_CHECK_TAP_WAIT_MS = '0';
  env.APK2HAP_UI_CHECK_START_WAIT_MS = '0';
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: box.dir, encoding: 'utf8', env, timeout: 120000 });
  let json: Record<string, any> | null = null;
  try {
    json = JSON.parse(res.stdout) as Record<string, any>;
  } catch {
    json = null;
  }
  return { code: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

function baseArgs(box: Sandbox, extra: string[], target = '127.0.0.1:5555'): string[] {
  return [
    '--target', target,
    '--bundle', 'com.example.uitest',
    '--hdc', box.fake,
    '--snapshots', join(box.dir, 'snaps'),
    '--json',
    ...extra,
  ];
}

function assertionNamed(report: Record<string, any>, name: string): Record<string, any> | null {
  for (const route of report.routes as unknown[]) {
    const list = (route as Record<string, any>).assertions as Array<Record<string, any>>;
    const hit = list.find((assertion) => assertion.name === name);
    if (hit !== undefined) return hit;
  }
  return null;
}

function expectAllPass(report: Record<string, any>): void {
  const health = report.health as Record<string, any>;
  assert.ok(health.ok, '健康前置应 PASS');
  for (const assertion of health.assertions as Array<Record<string, any>>) {
    assert.equal(assertion.status, 'PASS', '健康断言 ' + assertion.name + ' 应 PASS：' + JSON.stringify(assertion));
  }
  for (const route of report.routes as Array<Record<string, any>>) {
    assert.equal(route.status, 'PASS', 'route ' + String(route.route) + ' 应 PASS');
    for (const assertion of route.assertions as Array<Record<string, any>>) {
      if (assertion.status !== 'PASS') assert.fail('断言 ' + assertion.name + ' FAIL：' + JSON.stringify(assertion));
    }
  }
}

const EXPECT_INDEX = {
  index: {
    minNodes: 20,
    pagePath: 'pages/Index',
    mustContainTypes: ['Text'],
    minTextNodes: 3,
    litPct: 1.0,
    forbidLog: ['JS_ERROR', 'TypeError', 'FATAL'],
  },
};

test('判据 2/3/5：健康 + 成功 + 渲染 + 日志全 PASS，exit 0 且每步都有快照', () => {
  const box = makeSandbox();
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-ok.json')],
    screens: [writeScenarioPng(box, 'bright.png', WHITE_PNG)],
    hilog: ['11-29 12:00:00.000 100 200 I A0/com.example.uitest: page shown'],
  });
  const routes = writeJson(box, 'routes.json', [{ route: 'pages/Index', expectKey: 'index' }]);
  const expectPath = writeJson(box, 'expect.json', EXPECT_INDEX);
  const run = runCli(box, baseArgs(box, ['--routes', routes, '--expect', expectPath]));
  assert.equal(run.code, 0, '全 PASS 应 exit 0；stderr=' + run.stderr);
  assert.ok(run.json !== null, '--json 必须输出可解析 JSON');
  const report = run.json as Record<string, any>;
  assert.equal(report.ok, true);
  assert.equal(report.exitCode, 0);
  expectAllPass(report);
  for (const name of ['success.nodes', 'success.bundle', 'success.ability', 'success.pagePath', 'render.litPct', 'render.textNodes', 'log.forbidden']) {
    const assertion = assertionNamed(report, name);
    assert.ok(assertion !== null, '缺少断言 ' + name);
    assert.equal(assertion.status, 'PASS', name + ' 应 PASS');
  }
  const nodes = assertionNamed(report, 'success.nodes') as Record<string, any>;
  assert.ok(typeof nodes.snapshot === 'string', 'PASS 断言也要带快照路径');
  assert.ok(existsSync(join(box.dir, nodes.snapshot as string)), '快照文件应真实存在：' + String(nodes.snapshot));
  assert.equal(report.routes[0].pagePath, 'pages/Index');
  assert.ok(report.logPath !== null && report.logPath.endsWith('ui-check.log'), '日志默认落 out/logs/ui-check.log');
});

test('判据 1（空树）：force-stop 后的 420B 空树必须整批 ENV_UNUSABLE、exit 3，不逐 route 判红', () => {
  const box = makeSandbox();
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-empty.json')],
    screens: [writeScenarioPng(box, 'bright.png', WHITE_PNG)],
  });
  const routes = writeJson(box, 'routes.json', [{ route: 'pages/Index', expectKey: 'index' }]);
  const expectPath = writeJson(box, 'expect.json', EXPECT_INDEX);
  const run = runCli(box, baseArgs(box, ['--routes', routes, '--expect', expectPath]));
  assert.equal(run.code, 3, '环境不可用应 exit 3；实际 ' + String(run.code));
  const report = run.json as Record<string, any>;
  assert.equal(report.exitCode, 3);
  assert.equal(report.health.ok, false);
  const envNodes = (report.health.assertions as Array<Record<string, any>>).find((item) => item.name === 'env.nodes') as Record<string, any>;
  assert.equal(envNodes.status, 'FAIL');
  assert.deepEqual(report.routes, [], '健康前置失败时不得逐 route 判红');
});

test('判据 1（全黑截图）：节点够但截图全黑同样 ENV_UNUSABLE、exit 3', () => {
  const box = makeSandbox();
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-ok.json')],
    screens: [writeScenarioPng(box, 'black.png', BLACK_PNG)],
  });
  const run = runCli(box, baseArgs(box, []));
  assert.equal(run.code, 3, '全黑应 exit 3；实际 ' + String(run.code));
  const report = run.json as Record<string, any>;
  const envRender = (report.health.assertions as Array<Record<string, any>>).find((item) => item.name === 'env.render') as Record<string, any>;
  assert.equal(envRender.status, 'FAIL');
  assert.match(String(envRender.detail), /全黑/);
  assert.ok(typeof envRender.snapshot === 'string' && existsSync(join(box.dir, envRender.snapshot as string)), '全黑快照应落盘');
});

test('判据 3（渲染）：健康通过但页面偏暗，render.litPct FAIL、exit 1', () => {
  const box = makeSandbox();
  const dim = makePng({ width: 100, height: 100, colorType: 6, pixel: (x) => (x < 10 ? [255, 255, 255, 255] : [0, 0, 0, 255]) });
  writeScenarioPng(box, 'dim.png', dim);
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-ok.json')],
    screens: [writeScenarioPng(box, 'bright.png', WHITE_PNG), 'dim.png'],
  });
  const expectPath = writeJson(box, 'expect.json', { index: { ...EXPECT_INDEX.index, litPct: 50 } });
  const routes = writeJson(box, 'routes.json', [{ route: 'pages/Index', expectKey: 'index' }]);
  const run = runCli(box, baseArgs(box, ['--routes', routes, '--expect', expectPath]));
  assert.equal(run.code, 1, '渲染不达标应 exit 1；实际 ' + String(run.code));
  const report = run.json as Record<string, any>;
  const lit = assertionNamed(report, 'render.litPct') as Record<string, any>;
  assert.equal(lit.status, 'FAIL');
  assert.match(String(lit.detail), /litPct=/);
  assert.ok(typeof lit.snapshot === 'string' && existsSync(join(box.dir, lit.snapshot as string)), 'FAIL 必须给存在的快照路径');
});

test('判据 4（动作无效果）：只有时钟变化时 diff 为空 → ACTION_NO_EFFECT、exit 1', () => {
  const box = makeSandbox();
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-ok.json'), join(FIXTURES, 'layout-ok.json'), join(FIXTURES, 'layout-clock.json')],
    screens: [writeScenarioPng(box, 'bright.png', WHITE_PNG), 'bright.png'],
  });
  const routes = writeJson(box, 'routes.json', [{ route: 'pages/Index', enter: { type: 'tap', x: 100, y: 200 }, expectKey: 'index' }]);
  const expectPath = writeJson(box, 'expect.json', EXPECT_INDEX);
  const run = runCli(box, baseArgs(box, ['--routes', routes, '--expect', expectPath]));
  assert.equal(run.code, 1, '动作无效果应 exit 1；实际 ' + String(run.code));
  const report = run.json as Record<string, any>;
  const action = assertionNamed(report, 'action.effect') as Record<string, any>;
  assert.equal(action.status, 'FAIL');
  assert.match(String(action.detail), /ACTION_NO_EFFECT/);
  assert.match(String(action.detail), /diff 为空/);
});

test('判据 4（动作有效）：进详情页后新增 Text → action.effect PASS、exit 0', () => {
  const box = makeSandbox();
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-ok.json'), join(FIXTURES, 'layout-ok.json'), join(FIXTURES, 'layout-after.json')],
    screens: [writeScenarioPng(box, 'bright.png', WHITE_PNG), 'bright.png'],
    hilog: ['11-29 12:00:01.000 100 200 I A0/com.example.uitest: detail'],
  });
  const routes = writeJson(box, 'routes.json', [{ route: 'pages/Detail', enter: { type: 'tap', x: 100, y: 200 }, expectKey: 'detail' }]);
  const expectPath = writeJson(box, 'expect.json', {
    detail: { ...EXPECT_INDEX.index, pagePath: 'pages/Detail' },
  });
  const run = runCli(box, baseArgs(box, ['--routes', routes, '--expect', expectPath]));
  assert.equal(run.code, 0, '动作有效应 exit 0；实际 ' + String(run.code) + ' stderr=' + run.stderr);
  const report = run.json as Record<string, any>;
  const action = assertionNamed(report, 'action.effect') as Record<string, any>;
  assert.equal(action.status, 'PASS', JSON.stringify(action));
  assert.equal(report.routes[0].pagePath, 'pages/Detail');
  expectAllPass(report);
});

test('判据 5（稳定性）：hilog 命中 forbidLog → LOG_ERROR、exit 1', () => {
  const box = makeSandbox();
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-ok.json')],
    screens: [writeScenarioPng(box, 'bright.png', WHITE_PNG)],
    hilog: ['11-29 12:00:02.000 100 200 E A0/JS_ERROR: cannot read property x of undefined'],
  });
  const routes = writeJson(box, 'routes.json', [{ route: 'pages/Index', expectKey: 'index' }]);
  const expectPath = writeJson(box, 'expect.json', EXPECT_INDEX);
  const run = runCli(box, baseArgs(box, ['--routes', routes, '--expect', expectPath]));
  assert.equal(run.code, 1, '日志命中应 exit 1；实际 ' + String(run.code));
  const report = run.json as Record<string, any>;
  const forbid = assertionNamed(report, 'log.forbidden') as Record<string, any>;
  assert.equal(forbid.status, 'FAIL');
  assert.match(String(forbid.detail), /LOG_ERROR/);
  assert.match(String(forbid.detail), /JS_ERROR/);
  assert.ok(typeof forbid.snapshot === 'string' && existsSync(join(box.dir, forbid.snapshot as string)), 'LOG_ERROR 也要给存在的 hilog 快照');
});

test('安装失败：install 不成功即 FAIL、exit 1，且不继续跑 route', () => {
  const box = makeSandbox();
  writeFileSync(join(box.dir, 'app.hap'), 'fake hap');
  setScenario(box, {
    layouts: [join(FIXTURES, 'layout-ok.json')],
    screens: [writeScenarioPng(box, 'bright.png', WHITE_PNG)],
    installStdout: '[Fail]install failed, error code 9568320\n',
  });
  const run = runCli(box, baseArgs(box, ['--hap', join(box.dir, 'app.hap'), '--install']));
  assert.equal(run.code, 1, '安装失败应 exit 1；实际 ' + String(run.code));
  const report = run.json as Record<string, any>;
  assert.equal(report.install.ok, false);
  assert.deepEqual(report.routes, []);
});

test('用法/前置：缺 --target、未知参数、--cold 缺实例、实例名非法、hdcPort 越界一律 exit 2', () => {
  const box = makeSandbox();
  const cases: string[][] = [
    ['--bundle', 'com.x'],
    ['--target', '127.0.0.1:5555', '--bundle', 'com.x', '--bogus'],
    ['--target', '127.0.0.1:5555', '--bundle', 'com.x', '--cold'],
    ['--target', '127.0.0.1:5555', '--bundle', 'com.x', '--cold', '--emulator-instance', 'bad/name'],
    ['--target', '127.0.0.1:9999', '--bundle', 'com.x', '--cold', '--emulator-instance', 'ok'],
    ['--target', '127.0.0.1:5555', '--bundle', 'com.x', '--hap', 'nope.hap', '--install'],
    ['--target', '127.0.0.1:5555', '--bundle', 'com.x', '--emulator-instance', 'ok'],
  ];
  for (const args of cases) {
    const run = runCli(box, args);
    assert.equal(run.code, 2, '应 exit 2：' + args.join(' ') + '（实际 ' + String(run.code) + '）');
    assert.match(run.stderr, /ui-check: /, 'stderr 应有 ui-check 前缀：' + args.join(' '));
  }
});

// ---------------------------------------------------------------------------
// --cold 冷启动：注入假 Emulator（不创建真实实例）
// ---------------------------------------------------------------------------

/** --cold 的 target 端口必须落在 hdcPort 区间（10000-16555）内，否则先被用法检查挡掉。 */
const COLD_TARGET = '127.0.0.1:10500';

/** 假 Emulator 的公共前缀：把收到的 argv 落盘，测试据此断言 -start 的参数形态没被改掉。 */
const FAKE_EMULATOR_ARGV = [
  "import { writeFileSync } from 'node:fs'",
  "writeFileSync(process.env.FAKE_EMULATOR_ARGV, JSON.stringify(process.argv.slice(2)))",
  '',
].join('\n');

/** 驻留型假 Emulator：父进程（ui-check）一退出就跟着退，避免测试留下孤儿进程。 */
const FAKE_EMULATOR_STAY = [
  'const originPpid = process.ppid',
  'setInterval(() => { if (process.ppid !== originPpid) process.exit(0) }, 100)',
  'setTimeout(() => { process.exit(0) }, 30000)',
  '',
].join('\n');

function makeFakeEmulator(box: Sandbox, body: string): string {
  const path = join(box.dir, 'fake-emulator');
  writeFileSync(path, '#!/usr/bin/env node\n' + body, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

function coldEnv(box: Sandbox, emulator: string, extra: Record<string, string> = {}): Record<string, string | undefined> {
  return {
    DEVECO_EMULATOR: emulator,
    // 删掉 SDK 根：断言 message 里的 -imageRoot 用的是实测默认值
    OHOS_BASE_SDK_HOME: undefined,
    FAKE_EMULATOR_ARGV: join(box.dir, 'emulator-argv.json'),
    ...extra,
  };
}

test('--cold（实例不存在）：Emulator -start 立刻非 0 → 5s 内 fail-fast、exit 2，message 给可执行的 Emulator -create', () => {
  const box = makeSandbox();
  setScenario(box, { layouts: [], screens: [] });
  const emulator = makeFakeEmulator(box, FAKE_EMULATOR_ARGV + [
    "process.stderr.write('Panda 90 Pro is not found. Please create the device(folder) with the same name first.\\n')",
    'process.exit(1)',
    '',
  ].join('\n'));
  const startedAt = Date.now();
  const run = runCli(box, baseArgs(box, ['--cold', '--emulator-instance', 'Panda 90 Pro'], COLD_TARGET), coldEnv(box, emulator));
  const elapsedMs = Date.now() - startedAt;
  assert.equal(run.code, 2, '实例不存在是前置缺失，应 exit 2；实际 ' + String(run.code) + ' stderr=' + run.stderr);
  assert.ok(elapsedMs < 5000, '必须 fail-fast（<5000ms），实际 ' + String(elapsedMs) + 'ms');
  const report = run.json as Record<string, any>;
  const cold = report.cold as Record<string, any>;
  assert.equal(cold.ok, false);
  assert.equal(cold.exitCode, 2, 'report.cold.exitCode 要写明 2');
  const message = String(cold.message);
  assert.match(message, /is not found/, 'message 要带上 Emulator 的原始报错');
  assert.match(message, /Emulator -create "Panda 90 Pro"/, 'message 要给可直接执行的建实例命令');
  assert.match(message, /-deviceType phone/);
  assert.match(message, /-osVersion "HarmonyOS 7\.0\.0\(26\.0\.0\)"/);
  assert.match(message, /-imageRoot \/opt\/deveco-sdk/, '-imageRoot 要给实测默认值');
  assert.match(message, /-instancePath /, '要说明 -instancePath 建的实例 -start 找不到');
  assert.equal(report.health, null, '冷启动失败不进入健康前置');
  assert.deepEqual(report.routes, [], '冷启动失败不逐 route 判红');
  assert.deepEqual(
    JSON.parse(readFileSync(join(box.dir, 'emulator-argv.json'), 'utf8')),
    ['-start', 'Panda 90 Pro', '-noWindow', '-hdcPort', '10500'],
    '仍只调 Emulator -start（--cold 不创建实例）',
  );
  console.log('# --cold 实例不存在 fail-fast 耗时 ' + String(elapsedMs) + 'ms');
});

test('--cold（启动即崩但不是缺实例）：同样 fail-fast，按环境不可用 exit 3，不误给 -create', () => {
  const box = makeSandbox();
  setScenario(box, { layouts: [], screens: [] });
  const emulator = makeFakeEmulator(box, FAKE_EMULATOR_ARGV + [
    "process.stderr.write('qemu: could not allocate memory for the guest\\n')",
    'process.exit(3)',
    '',
  ].join('\n'));
  const startedAt = Date.now();
  const run = runCli(box, baseArgs(box, ['--cold', '--emulator-instance', 'Panda 90 Pro'], COLD_TARGET), coldEnv(box, emulator));
  const elapsedMs = Date.now() - startedAt;
  assert.equal(run.code, 3, '启动崩属环境不可用，应 exit 3；实际 ' + String(run.code) + ' stderr=' + run.stderr);
  assert.ok(elapsedMs < 5000, '必须 fail-fast（<5000ms），实际 ' + String(elapsedMs) + 'ms');
  const cold = (run.json as Record<string, any>).cold as Record<string, any>;
  assert.equal(cold.ok, false);
  assert.equal(cold.exitCode, 3);
  const message = String(cold.message);
  assert.match(message, /退出码 3/);
  assert.match(message, /could not allocate memory/, '要带上 Emulator 的输出');
  assert.doesNotMatch(message, /Emulator -create/, '不是缺实例时不得建议建实例');
  console.log('# --cold 启动崩 fail-fast 耗时 ' + String(elapsedMs) + 'ms');
});

test('--cold（实例在跑但 dump 始终为空）：保留原超时语义，exit 3 且报文带等待上限', () => {
  const box = makeSandbox();
  setScenario(box, { layouts: [], screens: [] });
  const emulator = makeFakeEmulator(box, FAKE_EMULATOR_ARGV + FAKE_EMULATOR_STAY);
  const startedAt = Date.now();
  const run = runCli(box, baseArgs(box, ['--cold', '--emulator-instance', 'Panda 90 Pro'], COLD_TARGET), coldEnv(box, emulator, {
    APK2HAP_UI_CHECK_COLD_TIMEOUT_MS: '1500',
    APK2HAP_UI_CHECK_COLD_POLL_MS: '150',
  }));
  const elapsedMs = Date.now() - startedAt;
  assert.equal(run.code, 3, '实例没就绪是环境不可用，应 exit 3；实际 ' + String(run.code) + ' stderr=' + run.stderr);
  const cold = (run.json as Record<string, any>).cold as Record<string, any>;
  assert.equal(cold.ok, false);
  assert.equal(cold.exitCode, 3);
  const message = String(cold.message);
  assert.match(message, /超时/);
  assert.match(message, /1500ms/, '超时报文要带实际等待上限');
  assert.doesNotMatch(message, /Emulator -create/);
  assert.ok(elapsedMs >= 1400, '没到上限不应提前结束，实际 ' + String(elapsedMs) + 'ms');
  assert.ok(elapsedMs < 20000, '应在注入的 1500ms 上限附近结束，实际 ' + String(elapsedMs) + 'ms');
  console.log('# --cold 空 dump 超时用例耗时 ' + String(elapsedMs) + 'ms');
});

// ---------------------------------------------------------------------------
// 分发器契约（--list / --help）
// ---------------------------------------------------------------------------

test('分发器：--list 出现 ui-check 且 description 是用途而不是路径', () => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  delete env.APK2HAP_TOOLS_SPEC;
  const res = spawnSync(process.execPath, [BIN, '--list'], { cwd: REPO_ROOT, encoding: 'utf8', env });
  assert.equal(res.status, 0, '--list 应 exit 0：' + res.stderr);
  const list = JSON.parse(res.stdout) as Array<{ name: string; description: string; file: string }>;
  assert.equal(list.length, 34, '--list 子命令数应为 34（原 33 + tools），实际 ' + list.length);
  const entry = list.find((item) => item.name === 'ui-check');
  assert.ok(entry !== undefined, '--list 必须包含 ui-check');
  assert.equal(entry?.file, 'cli/ui-check.ts');
  assert.ok((entry?.description ?? '').trim().length > 0, 'description 不能为空');
  assert.doesNotMatch(entry?.description ?? '', /兼容 wrapper|实现位于|用途说明尚未登记/);
});

test('分发器：ui-check --help 用法写 apk2hap ui-check，源码树说明恰好 1 行', () => {
  const res = spawnSync(process.execPath, [BIN, 'ui-check', '--help'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const output = res.stdout + res.stderr;
  assert.equal(res.status, 0);
  assert.match(output, /apk2hap ui-check/);
  const notes = output.split('\n').filter((row) => /源码树：/.test(row));
  assert.equal(notes.length, 1, '源码树说明行应恰好 1 行，实际 ' + notes.length);
  const offenders = output.split('\n').filter((row) => row.includes('node cli/ui-check.ts')).filter((row) => !/源码树：/.test(row));
  assert.deepEqual(offenders, [], '裸源码态命令只允许出现在源码树说明行');
});

// ---------------------------------------------------------------------------
// 真机 smoke（需要 APK2HAP_DEVICE，不硬编码 127.0.0.1:5555）
// ---------------------------------------------------------------------------

test('真机 smoke：APK2HAP_DEVICE 给定时跑一次首屏核查', { skip: process.env.APK2HAP_DEVICE === undefined }, () => {
  const target = process.env.APK2HAP_DEVICE as string;
  const bundle = process.env.APK2HAP_BUNDLE ?? 'com.example.helloworld';
  const dir = makeTmp('apk2hap-ui-check-device-');
  const res = spawnSync(process.execPath, [CLI, '--target', target, '--bundle', bundle, '--json', '--snapshots', join(dir, 'snaps'), '--timeout', '120000'], {
    cwd: dir, encoding: 'utf8', timeout: 240000,
  });
  assert.ok([0, 1, 3].indexOf(res.status ?? -1) !== -1, '真机核查应给出 0/1/3，实际 ' + String(res.status) + ' stderr=' + res.stderr);
});
