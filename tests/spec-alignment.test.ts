/**
 * 工具清单（apk2hap-plugin-kit/tools-spec.json）与 MCP 服务器（cli/mcp-server.ts）的一致性门禁。
 *
 * 这是「唯一真源」的守护测试：清单改名/加参数/删工具而 mcp-server 没跟上，或反过来，
 * 这里必须红。断言三件事：
 *   1. spec 的工具名集合 == tools/list 的名字集合（顺序也一致，便于人读 diff）；
 *   2. 每个工具的描述、参数名、参数类型、必填集合逐一相同（不只是名字集合）；
 *   3. 清单自身的完整性：cli 文件真实存在、DSH 工具名唯一、validate 规则引用已声明参数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliRoot = fileURLToPath(new URL('..', import.meta.url));
const serverScript = join(cliRoot, 'cli', 'mcp-server.ts');
const specPath = process.env['APK2HAP_TOOLS_SPEC'] !== undefined && process.env['APK2HAP_TOOLS_SPEC'].trim() !== ''
  ? process.env['APK2HAP_TOOLS_SPEC'].trim()
  : join(cliRoot, '..', 'apk2hap-plugin-kit', 'tools-spec.json');

interface SpecArg {
  name: string;
  flag: string;
  type: 'string' | 'number' | 'boolean' | 'strings';
  required?: boolean;
  description: string;
}

interface SpecTool {
  name: string;
  cli: string;
  description: string;
  args: SpecArg[];
  validate?: { kind: string; arg: string; message: string; when?: Record<string, string>; values?: string[] }[];
}

interface Spec {
  specVersion: number;
  mcp?: { serverName?: string; serverVersion?: string; textLimitChars?: number };
  dsh?: { toolNamePrefix?: string; toolNameRule?: string };
  tools: SpecTool[];
}

interface ListedTool {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, { type: string; description?: string; items?: { type: string } }>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

function loadSpec(): Spec {
  return JSON.parse(readFileSync(specPath, 'utf8')) as Spec;
}

function listTools(): ListedTool[] {
  const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n';
  const result = spawnSync(process.execPath, [serverScript], { input: payload, cwd: cliRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, 'mcp-server 启动失败：' + (result.stderr ?? ''));
  const first = (result.stdout ?? '').trim().split('\n')[0] ?? '';
  const parsed = JSON.parse(first) as { result?: { tools?: ListedTool[] } };
  const tools = parsed.result?.tools;
  assert.ok(Array.isArray(tools), 'tools/list 没有返回 tools 数组');
  return tools;
}

const spec = loadSpec();
const listed = listTools();

test('spec 工具名集合 == tools/list 名字集合（顺序一致）', () => {
  const specNames = spec.tools.map((tool) => tool.name);
  const listedNames = listed.map((tool) => tool.name);
  assert.equal(new Set(specNames).size, specNames.length, 'spec 里有重复工具名');
  assert.deepEqual([...listedNames].sort(), [...specNames].sort(), '名字集合不一致');
  assert.deepEqual(listedNames, specNames, '顺序不一致（不影响功能，但会让 diff 噪音变大）');
  assert.equal(listed.length, 18);
});

test('每个工具的描述与参数逐个一致（名字、类型、必填、flag 覆盖）', () => {
  const byName = new Map(listed.map((tool) => [tool.name, tool]));
  for (const tool of spec.tools) {
    const entry = byName.get(tool.name);
    assert.ok(entry !== undefined, 'tools/list 缺工具：' + tool.name);
    assert.equal(entry.description, tool.description, tool.name + ' 描述不一致');
    assert.equal(entry.inputSchema.type, 'object');
    assert.equal(entry.inputSchema.additionalProperties, false);
    assert.deepEqual(Object.keys(entry.inputSchema.properties), tool.args.map((arg) => arg.name), tool.name + ' 参数名/顺序不一致');
    for (const arg of tool.args) {
      const property = entry.inputSchema.properties[arg.name];
      const expectedType = arg.type === 'strings' ? 'array' : arg.type;
      assert.equal(property.type, expectedType, tool.name + '.' + arg.name + ' 类型不一致');
      if (arg.type === 'strings') assert.deepEqual(property.items, { type: 'string' }, tool.name + '.' + arg.name);
      assert.equal(property.description, arg.description, tool.name + '.' + arg.name + ' 描述不一致');
    }
    const expectedRequired = tool.args.filter((arg) => arg.required === true).map((arg) => arg.name);
    assert.deepEqual(entry.inputSchema.required ?? [], expectedRequired, tool.name + ' 必填集合不一致');
  }
});

test('清单自身完整：cli 文件存在、工具名/参数名/flag 唯一、validate 引用已声明参数', () => {
  assert.equal(spec.specVersion, 1);
  for (const tool of spec.tools) {
    assert.match(tool.name, /^[a-z][a-z0-9_-]*$/);
    assert.ok(tool.cli.startsWith('cli/') || tool.cli.startsWith('scripts/'), tool.name + ' 的 cli 路径不合法');
    assert.equal(existsSync(join(cliRoot, tool.cli)), true, tool.name + ' 的 cli 不存在：' + tool.cli);
    const argNames = new Set<string>();
    const flags = new Set<string>();
    for (const arg of tool.args) {
      assert.equal(argNames.has(arg.name), false, tool.name + ' 参数名重复：' + arg.name);
      assert.equal(flags.has(arg.flag), false, tool.name + ' flag 重复：' + arg.flag);
      assert.match(arg.flag, /^--/);
      argNames.add(arg.name);
      flags.add(arg.flag);
    }
    for (const rule of tool.validate ?? []) {
      assert.ok(['require-arg', 'forbid-arg', 'enum-arg'].includes(rule.kind), tool.name + ' 未知规则 ' + rule.kind);
      assert.equal(argNames.has(rule.arg), true, tool.name + ' 规则引用了未声明参数 ' + rule.arg);
      for (const key of Object.keys(rule.when ?? {})) {
        assert.equal(argNames.has(key), true, tool.name + ' 规则的 when 引用了未声明参数 ' + key);
      }
    }
  }
});

test('DSH 工具名由 spec 派生且唯一（插件与 MCP 一一对应）', () => {
  const prefix = spec.dsh?.toolNamePrefix ?? '';
  assert.equal(prefix, 'apk2hap_');
  const names = spec.tools.map((tool) => prefix + tool.name.replace(/-/g, '_'));
  assert.equal(new Set(names).size, names.length);
  assert.equal(spec.dsh?.toolNameRule, "dshName = toolNamePrefix + name.replace(/-/g, '_')");
});
