#!/usr/bin/env node
/**
 * apk2hap MCP 薄包装（零依赖，JSON-RPC over stdio，newline-delimited JSON）。
 *
 * 目标：把现有 CLI 暴露成 MCP 工具，agent 直接调用；本文件只做参数映射与进程转发，
 * 不复制任何门禁/适配/分析逻辑（全部 spawn 现有 cli/*.ts 与 scripts/*.mjs）。
 *
 * 用法：
 *   apk2hap mcp-server [--cwd <dir>] [--allow <tool,...>] [--timeout <ms>] [--help]
 *
 * 协议（MCP 1.x）：
 *   initialize / notifications/initialized / ping / tools/list / tools/call
 *   消息按行分隔（每行一个 JSON-RPC 2.0 对象），响应同样一行一个。
 *
 * 安全：
 *   - 只暴露白名单工具；--allow 进一步收窄，且未知工具名是用法错误；
 *   - 子进程 cwd 固定为 --cwd（默认当前目录），不拼 shell（spawn + argv 数组）；
 *   - 未知参数直接报错（不做静默忽略），缺必填参数返回 isError；
 *   - 单次调用有超时（默认 10 分钟）。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 清单里的声明式参数联动校验规则（数据在 tools-spec.json，不在这里写死）。 */
interface ValidateRule {
  kind: 'require-arg' | 'forbid-arg' | 'enum-arg';
  arg: string;
  when?: Record<string, string>;
  values?: string[];
  allowAbsent?: boolean;
  message: string;
}

interface ArgSpec {
  name: string;
  flag: string;
  type: 'string' | 'number' | 'boolean' | 'strings';
  required?: boolean;
  description: string;
}

interface ToolSpec {
  name: string;
  script: string;
  description: string;
  args: ArgSpec[];
  rules: ValidateRule[];
}

interface CliOptions {
  cwd: string;
  allow: string[] | null;
  timeoutMs: number;
}

const PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const DEFAULT_PROTOCOL = '2024-11-05';
const DEFAULT_TIMEOUT_MS = 600000;

// ---------------------------------------------------------------------------
// 工具清单：唯一真源
// ---------------------------------------------------------------------------
//
// 工具定义（名字 / 描述 / 对应 CLI / 参数 / 参数联动规则）不再写在本文件里，而是读同包
// <包根>/tools-spec.json（唯一真源随 CLI 走）—— DSH 插件（dsh-apk2hap）通过进程边界
// `apk2hap tools --spec` 读的是同一份。本文件只保留「怎么把清单喂给 MCP 协议」。
// 改工具面 = 改那份 JSON；两处是否漂移由 tests/spec-alignment.test.ts 断言：
// spec 的工具名集合 == tools/list 的名字集合。

const SPEC_ENV = 'APK2HAP_TOOLS_SPEC';
const ARG_TYPES = ['string', 'number', 'boolean', 'strings'];
const RULE_KINDS = ['require-arg', 'forbid-arg', 'enum-arg'];

interface RawSpecFile {
  specVersion?: unknown;
  mcp?: { serverName?: unknown; serverVersion?: unknown; textLimitChars?: unknown };
  tools?: unknown;
}

function asStringField(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '') failUsage('工具清单字段无效：' + what + ' 必须是非空字符串');
  return value;
}

/**
 * 清单路径：APK2HAP_TOOLS_SPEC（覆盖，测试注入口）> 同包 <包根>/tools-spec.json。
 * 不再猜同级 workspace 包目录：清单真源随本包走，拆仓后兄弟目录不一定存在；
 * 设了 APK2HAP_TOOLS_SPEC 就只读它（读不出直接报错，不静默回落）。
 */
function specCandidates(): string[] {
  const env = process.env[SPEC_ENV];
  if (typeof env === 'string' && env.trim() !== '') return [resolve(env.trim())];
  return [resolve(repoRoot, 'tools-spec.json')];
}

function readSpecFile(): RawSpecFile {
  const tried: string[] = [];
  for (const candidate of specCandidates()) {
    tried.push(candidate);
    let text: string;
    try {
      text = readFileSync(candidate, 'utf8');
    } catch {
      continue;
    }
    try {
      return JSON.parse(text) as RawSpecFile;
    } catch (error) {
      failUsage('工具清单不是合法 JSON：' + candidate + '（' + (error instanceof Error ? error.message : String(error)) + '）');
    }
  }
  failUsage('工具清单缺失（同包 tools-spec.json）；已尝试：' + tried.join(' → ') + '；可用 ' + SPEC_ENV + ' 显式指定');
}

function normalizeRule(raw: unknown, toolName: string, argNames: Set<string>): ValidateRule {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    failUsage('工具清单字段无效：' + toolName + '.validate 的元素必须是对象');
  }
  const record = raw as Record<string, unknown>;
  const kind = asStringField(record['kind'], toolName + '.validate.kind');
  if (RULE_KINDS.indexOf(kind) < 0) failUsage('工具清单字段无效：' + toolName + '.validate.kind 不支持 ' + kind);
  const argName = asStringField(record['arg'], toolName + '.validate.arg');
  if (!argNames.has(argName)) failUsage('工具清单字段无效：' + toolName + '.validate.arg 引用了未声明的参数 ' + argName);
  const rule: ValidateRule = { kind: kind as ValidateRule['kind'], arg: argName, message: asStringField(record['message'], toolName + '.validate.message') };
  if (kind === 'enum-arg') {
    const values = record['values'];
    if (!Array.isArray(values) || values.length === 0) failUsage('工具清单字段无效：' + toolName + '.validate.values 必须是非空数组');
    rule.values = values.map((entry) => String(entry));
    if (typeof record['allowAbsent'] === 'boolean') rule.allowAbsent = record['allowAbsent'];
    return rule;
  }
  const when = record['when'];
  if (when === null || typeof when !== 'object' || Array.isArray(when)) {
    failUsage('工具清单字段无效：' + toolName + '.validate.when 必须是对象');
  }
  const map: Record<string, string> = {};
  for (const key of Object.keys(when as Record<string, unknown>)) {
    if (!argNames.has(key)) failUsage('工具清单字段无效：' + toolName + '.validate.when 引用了未声明的参数 ' + key);
    map[key] = String((when as Record<string, unknown>)[key]);
  }
  rule.when = map;
  return rule;
}

function normalizeTools(raw: RawSpecFile): ToolSpec[] {
  const list = raw.tools;
  if (!Array.isArray(list) || list.length === 0) failUsage('工具清单字段无效：tools 必须是非空数组');
  const seen = new Set<string>();
  const tools: ToolSpec[] = [];
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) failUsage('工具清单字段无效：tools 的元素必须是对象');
    const tool = entry as Record<string, unknown>;
    const name = asStringField(tool['name'], 'tools[].name');
    if (seen.has(name)) failUsage('工具清单字段无效：工具名重复 ' + name);
    seen.add(name);
    const rawArgs = tool['args'];
    if (!Array.isArray(rawArgs)) failUsage('工具清单字段无效：' + name + '.args 必须是数组');
    const args: ArgSpec[] = [];
    const argNames = new Set<string>();
    for (const rawArg of rawArgs) {
      if (rawArg === null || typeof rawArg !== 'object' || Array.isArray(rawArg)) failUsage('工具清单字段无效：' + name + '.args 的元素必须是对象');
      const record = rawArg as Record<string, unknown>;
      const argName = asStringField(record['name'], name + '.args[].name');
      if (argNames.has(argName)) failUsage('工具清单字段无效：' + name + ' 的参数重复 ' + argName);
      argNames.add(argName);
      const type = asStringField(record['type'], name + '.' + argName + '.type');
      if (ARG_TYPES.indexOf(type) < 0) failUsage('工具清单字段无效：' + name + '.' + argName + '.type 不支持 ' + type);
      const flag = asStringField(record['flag'], name + '.' + argName + '.flag');
      if (!flag.startsWith('--')) failUsage('工具清单字段无效：' + name + '.' + argName + '.flag 必须以 -- 开头');
      const arg: ArgSpec = { name: argName, flag: flag, type: type as ArgSpec['type'], description: asStringField(record['description'], name + '.' + argName + '.description') };
      if (record['required'] === true) arg.required = true;
      args.push(arg);
    }
    const rawRules = tool['validate'];
    const rules: ValidateRule[] = [];
    if (rawRules !== undefined) {
      if (!Array.isArray(rawRules)) failUsage('工具清单字段无效：' + name + '.validate 必须是数组');
      for (const rawRule of rawRules) rules.push(normalizeRule(rawRule, name, argNames));
    }
    tools.push({ name: name, script: asStringField(tool['cli'], name + '.cli'), description: asStringField(tool['description'], name + '.description'), args: args, rules: rules });
  }
  return tools;
}

/** 施加清单里的声明式联动校验；返回错误文本表示 isError（在必填/类型校验之后、spawn 之前执行）。 */
function applyRules(rules: ValidateRule[], args: Record<string, unknown>): string | null {
  for (const rule of rules) {
    const value = args[rule.arg];
    if (rule.kind === 'require-arg') {
      const absent = value === undefined || value === null;
      if (absent && rule.when !== undefined && matchesWhen(rule.when, args)) return rule.message;
      continue;
    }
    if (rule.kind === 'forbid-arg') {
      const present = Object.prototype.hasOwnProperty.call(args, rule.arg) && value !== undefined && value !== null;
      if (present && rule.when !== undefined && matchesWhen(rule.when, args)) return rule.message;
      continue;
    }
    if (rule.allowAbsent === true && (value === undefined || value === null || value === '')) continue;
    if (value === undefined || value === null) return rule.message.split('{value}').join('(未提供)');
    const text = typeof value === 'string' ? value : String(value);
    if ((rule.values ?? []).indexOf(text) < 0) return rule.message.split('{value}').join(text);
  }
  return null;
}

function matchesWhen(when: Record<string, string>, args: Record<string, unknown>): boolean {
  for (const key of Object.keys(when)) {
    const value = args[key];
    if (value === undefined || value === null) return false;
    if (String(value) !== when[key]) return false;
  }
  return true;
}

const SPEC_FILE = readSpecFile();
const TOOLS: ToolSpec[] = normalizeTools(SPEC_FILE);
const SERVER_NAME = typeof SPEC_FILE.mcp?.serverName === 'string' ? SPEC_FILE.mcp.serverName : 'apk2hap';
const SERVER_VERSION = typeof SPEC_FILE.mcp?.serverVersion === 'string' ? SPEC_FILE.mcp.serverVersion : '0.1.0';
const MAX_TEXT_CHARS =
  typeof SPEC_FILE.mcp?.textLimitChars === 'number' && Number.isInteger(SPEC_FILE.mcp.textLimitChars) && SPEC_FILE.mcp.textLimitChars > 0
    ? SPEC_FILE.mcp.textLimitChars
    : 12000;

// ---------------------------------------------------------------------------
// 工具名归一化：连字符与下划线等价
// ---------------------------------------------------------------------------
//
// 清单里的名字是唯一真源，统一用连字符（与 CLI 子命令、--list、README 同形）。
// 但 MCP 客户端、DSH 插件（dshName = 前缀 + name.replace(/-/g, '_')）与既有脚本习惯下划线，
// 同一个工具曾被迫记两套名字。这里把 `-` 与 `_` 视为同一写法：--allow 与 tools/call 都接受两种，
// tools/list 仍只输出清单里的规范名。清单里若出现归一化后撞名（同时有 a-b 与 a_b）视为清单歧义，fail-closed。

function normalizeToolName(name: string): string {
  return name.replace(/_/g, '-');
}

const TOOL_BY_NAME = new Map<string, ToolSpec>();
for (const tool of TOOLS) {
  const key = normalizeToolName(tool.name);
  const clash = TOOL_BY_NAME.get(key);
  if (clash !== undefined && clash.name !== tool.name) {
    failUsage('工具清单字段无效：' + clash.name + ' 与 ' + tool.name + ' 归一化后同名（- 与 _ 等价，清单里只能留一个）');
  }
  TOOL_BY_NAME.set(key, tool);
  TOOL_BY_NAME.set(tool.name, tool);
}

/** 按任意等价写法找工具；找不到返回 undefined（调用方负责报错并列出可接受名单）。 */
function findTool(name: string): ToolSpec | undefined {
  return TOOL_BY_NAME.get(name) ?? TOOL_BY_NAME.get(normalizeToolName(name));
}

/** 可接受名单：按 76 列折行，错误信息里一次给全，不用去翻 --help。 */
function acceptedToolNamesText(): string {
  const lines: string[] = [];
  let current = '';
  for (const tool of TOOLS) {
    const next = current === '' ? tool.name : current + ', ' + tool.name;
    if (next.length > 76 && current !== '') {
      lines.push(current + ',');
      current = tool.name;
      continue;
    }
    current = next;
  }
  if (current !== '') lines.push(current);
  return lines.map((line) => '  ' + line).join('\n');
}

function acceptedToolNamesHint(): string {
  return '可接受的工具名（- 与 _ 等价，共 ' + TOOLS.length + ' 个）：\n' +
    acceptedToolNamesText() + '\n例如 --allow arkts-query 与 --allow arkts_query 等价';
}

function unknownToolUsage(name: string): string {
  return '未知工具：' + name + '\n' + acceptedToolNamesHint();
}

const USAGE = [
  '用法：',
  '  apk2hap mcp-server [--cwd <dir>] [--allow <tool,...>] [--timeout <ms>] [--help]',
  '  源码树：node cli/mcp-server.ts …（参数同上）',
  '',
  'MCP 薄包装：JSON-RPC 2.0 over stdio（每行一个 JSON），只转发到现有 CLI，不复制逻辑。',
  '支持 initialize / notifications/initialized / ping / tools/list / tools/call。',
  '',
  '参数：',
  '  --cwd <dir>       子进程工作目录（默认当前目录；必须是已存在目录）',
  '  --allow <a,b>     只暴露这些工具（逗号分隔；必须是已知工具名；- 与 _ 两种写法等价）',
  '  --timeout <ms>    单次工具调用超时（默认 ' + DEFAULT_TIMEOUT_MS + '）',
  '  --help, -h        打印本帮助',
  '',
  '暴露的工具（' + TOOLS.length + ' 个）：' + TOOLS.map((tool) => tool.name).join(', '),
  '工具名写法：清单与 tools/list 用连字符（如 arkts-query）；--allow 与 tools/call 同时接受下划线写法（arkts_query），两种写法等价。',
].join('\n');

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

const VALUE_OPTS = new Set(['cwd', 'allow', 'timeout']);
const BOOL_OPTS = new Set(['help']);

function failUsage(message: string): never {
  console.error('mcp-server: ' + message);
  console.error('用法见：apk2hap mcp-server --help');
  process.exit(2);
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const raw: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      raw.help = true;
      continue;
    }
    if (!token.startsWith('--')) failUsage('无法识别的参数：' + token);
    const eq = token.indexOf('=');
    if (eq > 2) {
      const key = token.slice(2, eq);
      const value = token.slice(eq + 1);
      if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
      if (value === '') failUsage('参数 --' + key + ' 不能为空');
      raw[key] = value;
      continue;
    }
    const key = token.slice(2);
    if (BOOL_OPTS.has(key)) {
      raw[key] = true;
      continue;
    }
    if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
    const next = argv[i + 1];
    if (next === undefined || next === '' || next.startsWith('--')) failUsage('参数 --' + key + ' 缺少取值');
    raw[key] = next;
    i++;
  }
  return raw;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function buildOptions(raw: Record<string, string | boolean>): CliOptions {
  const cwdRaw = typeof raw.cwd === 'string' ? raw.cwd : '.';
  const cwd = resolve(process.cwd(), cwdRaw);
  if (!isDirectory(cwd)) failUsage('--cwd 目录不存在：' + cwdRaw);
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (typeof raw.timeout === 'string') {
    const parsed = Number(raw.timeout);
    if (!Number.isInteger(parsed) || parsed <= 0) failUsage('--timeout 必须是正整数（毫秒）：' + raw.timeout);
    timeoutMs = parsed;
  }
  let allow: string[] | null = null;
  if (typeof raw.allow === 'string') {
    const names = raw.allow.split(',').map((name) => name.trim()).filter((name) => name !== '');
    if (names.length === 0) failUsage('--allow 不能为空');
    const resolved: string[] = [];
    for (const name of names) {
      const tool = findTool(name);
      // 归一化后再查：arkts-query 与 arkts_query 都落到清单里的规范名；仍查不到才报错并给全名单。
      if (tool === undefined) failUsage('--allow 里有未知工具：' + name + '\n' + acceptedToolNamesHint());
      if (resolved.indexOf(tool.name) < 0) resolved.push(tool.name);
    }
    allow = resolved;
  }
  return { cwd: cwd, allow: allow, timeoutMs: timeoutMs };
}

function allowedTools(options: CliOptions): ToolSpec[] {
  if (options.allow === null) return TOOLS;
  const set = new Set(options.allow);
  return TOOLS.filter((tool) => set.has(tool.name));
}

// ---------------------------------------------------------------------------
// MCP 协议
// ---------------------------------------------------------------------------

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function schemaOf(tool: ToolSpec): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const item of tool.args) {
    if (item.type === 'boolean') {
      properties[item.name] = { type: 'boolean', description: item.description };
    } else if (item.type === 'number') {
      properties[item.name] = { type: 'number', description: item.description };
    } else if (item.type === 'strings') {
      properties[item.name] = { type: 'array', items: { type: 'string' }, description: item.description };
    } else {
      properties[item.name] = { type: 'string', description: item.description };
    }
    if (item.required === true) required.push(item.name);
  }
  const schema: Record<string, unknown> = { type: 'object', properties: properties, additionalProperties: false };
  if (required.length > 0) schema.required = required;
  return schema;
}

function errorResponse(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: code, message: message } };
}

function okResponse(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, result: result };
}

function truncate(text: string): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return text.slice(0, MAX_TEXT_CHARS) + '\n…（已截断 ' + (text.length - MAX_TEXT_CHARS) + ' 字符；完整输出见 CLI 日志）';
}

function textResult(text: string, isError: boolean): Record<string, unknown> {
  return { content: [{ type: 'text', text: truncate(text) }], isError: isError };
}

function callTool(options: CliOptions, tool: ToolSpec, rawArgs: unknown): Record<string, unknown> | Record<string, unknown> {
  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (!isObject(args)) return textResult('工具参数必须是对象', true);
  const specByName = new Map<string, ArgSpec>();
  for (const item of tool.args) specByName.set(item.name, item);
  const unknownKeys = Object.keys(args).filter((key) => !specByName.has(key));
  if (unknownKeys.length > 0) {
    return textResult('未知参数：' + unknownKeys.join(', ') + '（' + tool.name + ' 支持：' +
      tool.args.map((item) => item.name).join(', ') + '）', true);
  }

  // help=true 只是看用法，不要求业务必填参数（否则 --help 也需要 target/src 等）
  const helpRequested = args.help === true;
  const argv: string[] = [];
  const missing: string[] = [];
  for (const item of tool.args) {
    const value = args[item.name];
    if (item.required === true && !helpRequested && (value === undefined || value === null)) {
      missing.push(item.name + '（' + item.flag + '）');
      continue;
    }
    if (value === undefined || value === null) continue;
    if (item.type === 'boolean') {
      if (typeof value !== 'boolean') return textResult('参数 ' + item.name + ' 必须是 boolean', true);
      if (value === true) argv.push(item.flag);
      continue;
    }
    if (item.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return textResult('参数 ' + item.name + ' 必须是 number', true);
      argv.push(item.flag, String(value));
      continue;
    }
    if (item.type === 'strings') {
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        return textResult('参数 ' + item.name + ' 必须是 string 数组', true);
      }
      for (const entry of value) argv.push(item.flag, String(entry));
      continue;
    }
    if (typeof value !== 'string') return textResult('参数 ' + item.name + ' 必须是 string', true);
    argv.push(item.flag, value);
  }
  if (missing.length > 0) {
    return textResult('缺少必填参数：' + missing.join(', '), true);
  }
  if (!helpRequested && tool.rules.length > 0) {
    const validation = applyRules(tool.rules, args);
    if (validation !== null) return textResult(validation, true);
  }

  const scriptPath = join(repoRoot, tool.script);
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, [scriptPath, ...argv], {
    cwd: options.cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs,
    env: process.env,
  });
  const durationMs = Date.now() - startedAt;
  const stdout = typeof res.stdout === 'string' ? res.stdout : '';
  const stderr = typeof res.stderr === 'string' ? res.stderr : '';
  const timedOut = res.error !== undefined && res.error !== null && (res.error as { code?: string }).code === 'ETIMEDOUT';
  const spawnError = res.error !== undefined && res.error !== null && !timedOut
    ? String((res.error as { message?: string }).message ?? res.error)
    : null;
  const exitCode = res.status;

  let text = stdout.trim();
  if (text === '') text = stderr.trim();
  const isError = timedOut || spawnError !== null || exitCode !== 0;
  if (isError) {
    if (timedOut) text = '工具调用超时（' + options.timeoutMs + 'ms）：' + (stderr.trim() || stdout.trim());
    else if (spawnError !== null) text = '无法启动 CLI：' + spawnError;
    else if (stderr.trim() !== '' && text !== stderr.trim()) text += '\n[stderr]\n' + stderr.trim();
    text += '\n[exit ' + String(exitCode) + ']';
  }
  return { content: [{ type: 'text', text: truncate(text) }], isError: isError };
}

function handleInitialize(params: unknown): Record<string, unknown> {
  const requested = isObject(params) && typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
  const protocolVersion = PROTOCOL_VERSIONS.indexOf(requested) >= 0 ? requested : DEFAULT_PROTOCOL;
  return {
    protocolVersion: protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    instructions: 'apk2hap 薄包装：只转发 CLI；优先用 --json 拿结构化结果，避免回读长日志。',
  };
}

function handleToolsCall(options: CliOptions, params: unknown): Record<string, unknown> {
  if (!isObject(params) || typeof params.name !== 'string' || params.name === '') {
    return errorResponse(undefined, -32602, 'tools/call 缺少 name');
  }
  const tool = findTool(params.name);
  if (tool === undefined) return errorResponse(undefined, -32602, unknownToolUsage(params.name));
  if (options.allow !== null && options.allow.indexOf(tool.name) < 0) {
    return errorResponse(undefined, -32602, '工具未在 --allow 白名单内：' + tool.name);
  }
  const result = callTool(options, tool, params.arguments);
  return okResponse(undefined, result);
}

function dispatch(options: CliOptions, message: unknown): Record<string, unknown> | null {
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return errorResponse(undefined, -32600, 'Invalid Request');
  }
  const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== null;
  const method = message.method;
  const params = message.params;
  if (!hasId) {
    // notifications/initialized 等通知：无响应
    return null;
  }
  const id = message.id;
  try {
    if (method === 'initialize') return okResponse(id, handleInitialize(params));
    if (method === 'ping') return okResponse(id, {});
    if (method === 'tools/list') {
      return okResponse(id, {
        tools: allowedTools(options).map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: schemaOf(tool),
        })),
      });
    }
    if (method === 'tools/call') {
      const handled = handleToolsCall(options, params);
      if (handled['error'] !== undefined) {
        // 把 name 校验错误挂回请求 id
        return { jsonrpc: '2.0', id: id, error: handled['error'] };
      }
      return { jsonrpc: '2.0', id: id, result: handled['result'] };
    }
    return errorResponse(id, -32601, '未知 method：' + method);
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    return errorResponse(id, -32603, '内部错误：' + messageText);
  }
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

function main(): void {
  const raw = parseArgs(process.argv.slice(2));
  if (raw.help === true) {
    console.log(USAGE);
    process.exit(0);
  }
  const options = buildOptions(raw);

  process.stdin.setEncoding('utf8');
  let buffer = '';
  const write = (payload: unknown): void => {
    process.stdout.write(JSON.stringify(payload) + '\n');
  };
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const index = buffer.indexOf('\n');
      if (index < 0) break;
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      if (line.trim() === '') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        write(errorResponse(undefined, -32700, 'Parse error'));
        continue;
      }
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const response = dispatch(options, item);
          if (response !== null) write(response);
        }
        continue;
      }
      const response = dispatch(options, parsed);
      if (response !== null) write(response);
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

main();
