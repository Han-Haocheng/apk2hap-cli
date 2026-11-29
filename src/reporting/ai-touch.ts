#!/usr/bin/env node
/**
 * ai-touch —— 用 deterministic / agent / blocked 行数与 AI 次数代替“manual 百分比”。
 *
 * 只读报告 JSON（不读源码正文、不联网、零 AI）：
 *   --transcription <task.json>  transcribe-pack 任务包（可重复）
 *   --deps <worklist.json>       dependency-advisor worklist（可重复）
 *   --resource <report.json>     resource-map 报告（可重复）
 *   --ui <mapping.json>          ui-skeleton mapping（可重复）
 *
 * 输出 ai-touch.json + ai-touch.md（--out）；缺输入给 warning，不编造。
 * 退出码：0 = 成功（含 warning）；1 = 读取/JSON 解析失败；2 = 用法错误。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { EXIT_OK, EXIT_READ, EXIT_USAGE } from '../exit-codes.ts';

const TOOL_VERSION = '1.0.0';

const TOKENS_PER_AGENT_LINE = 8;
const TOKENS_PER_AI_CALL = 1200;
const SOURCES = ['transcription', 'dependencies', 'resource', 'ui'] as const;
type SourceName = (typeof SOURCES)[number];

const USAGE = [
  '用法：',
  '  apk2hap ai-touch [--transcription <task.json>]... [--deps <worklist.json>]...',
  '       [--resource <report.json>]... [--ui <mapping.json>]...',
  '       [--out <dir>] [--json] [--md] [--help]',
  '  源码树：node cli/ai-touch.ts …（参数同上）',
  '',
  '从 transcribe-pack / dependency-advisor / resource-map / ui-mapping 报告计算：',
  '  deterministicLines（auto/自动生成）、agentLines（agentSlots+manualPoints+agentActions+manual deps usageLines）、',
  '  blockedLines、agentSlotCount、aiBatches（每切片 1）、aiCallsEstimate、tokensEstimate；按来源/模块分组。',
  '',
  '只读报告 JSON，不读源码正文、不联网、零 AI；缺输入只 warning，不编造。',
  '--out 写 <dir>/ai-touch.json 与 <dir>/ai-touch.md；--json / --md 打到 stdout。',
  '退出码：0 = 成功（含 warning）；1 = 读取/JSON 解析失败；2 = 用法错误',
].join('\n');

interface RawCli {
  [key: string]: string | string[] | boolean;
}

interface Metrics {
  deterministicLines: number;
  agentLines: number;
  blockedLines: number;
  agentSlotCount: number;
  aiBatches: number;
  aiCallsEstimate: number;
  tokensEstimate: number;
}

interface InputState {
  path: string;
  ok: boolean;
  warning?: string;
}

interface SourceRecord {
  source: SourceName;
  path: string;
  module: string;
  metrics: Metrics;
  details: Record<string, number>;
  warning?: string;
}

const VALUE_OPTS = new Set(['transcription', 'deps', 'resource', 'ui', 'out']);
const LIST_OPTS = new Set(['transcription', 'deps', 'resource', 'ui']);
const BOOL_OPTS = new Set(['json', 'md', 'help']);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failUsage(message: string): never {
  console.error('ai-touch: ' + message);
  console.error('用法见：apk2hap ai-touch --help');
  process.exit(EXIT_USAGE);
}

function parseArgs(argv: string[]): RawCli {
  const raw: RawCli = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') { raw.help = true; continue; }
    if (!token.startsWith('--')) failUsage('无法识别的参数：' + token);
    const eq = token.indexOf('=');
    if (eq > 2) {
      const key = token.slice(2, eq);
      const value = token.slice(eq + 1);
      if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
      if (value === '') failUsage('参数 --' + key + ' 不能为空');
      if (LIST_OPTS.has(key)) {
        const list = Array.isArray(raw[key]) ? (raw[key] as string[]) : [];
        list.push(value);
        raw[key] = list;
      } else {
        raw[key] = value;
      }
      continue;
    }
    const key = token.slice(2);
    if (BOOL_OPTS.has(key)) { raw[key] = true; continue; }
    if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
    const next = argv[i + 1];
    if (next === undefined || next === '' || next.startsWith('--')) failUsage('参数 --' + key + ' 缺少取值');
    if (LIST_OPTS.has(key)) {
      const list = Array.isArray(raw[key]) ? (raw[key] as string[]) : [];
      list.push(next);
      raw[key] = list;
    } else {
      raw[key] = next;
    }
    i++;
  }
  return raw;
}

function listOf(raw: RawCli, key: string): string[] {
  const value = raw[key];
  return Array.isArray(value) ? value : [];
}

function relPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  if (rel === '' || rel.startsWith('..') || rel.startsWith('/')) return path.split(sep).join('/');
  return rel.split(sep).join('/');
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function firstNumber(values: unknown[]): number | null {
  for (const value of values) {
    const parsed = asNumber(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function baseMetrics(): Metrics {
  return {
    deterministicLines: 0,
    agentLines: 0,
    blockedLines: 0,
    agentSlotCount: 0,
    aiBatches: 0,
    aiCallsEstimate: 0,
    tokensEstimate: 0,
  };
}

function addMetrics(target: Metrics, source: Metrics): void {
  target.deterministicLines += source.deterministicLines;
  target.agentLines += source.agentLines;
  target.blockedLines += source.blockedLines;
  target.agentSlotCount += source.agentSlotCount;
  target.aiBatches += source.aiBatches;
  target.aiCallsEstimate += source.aiCallsEstimate;
  target.tokensEstimate += source.tokensEstimate;
}

function moduleFor(data: Record<string, unknown>, path: string): string {
  const moduleValue = data.module;
  if (typeof moduleValue === 'string' && moduleValue !== '') return moduleValue;
  const project = data.project;
  if (typeof project === 'string' && project !== '') return basename(project);
  const root = data.root;
  if (typeof root === 'string' && root !== '') return basename(root);
  const source = data.source;
  if (typeof source === 'object' && source !== null) {
    const sourceRoot = (source as Record<string, unknown>).root;
    if (typeof sourceRoot === 'string' && sourceRoot !== '') return basename(sourceRoot);
    const closureDir = (source as Record<string, unknown>).closureDir;
    if (typeof closureDir === 'string' && closureDir !== '') return basename(closureDir);
  }
  const src = data.src;
  if (typeof src === 'string' && src !== '') return basename(dirname(src));
  const batch = data.batchId;
  if (typeof batch === 'string' && batch !== '') return batch;
  const name = basename(path);
  const ext = extname(name);
  return ext === '' ? name : name.slice(0, -ext.length);
}

function makeMetrics(deterministic: number, agent: number, blocked: number, slots: number, batches: number, calls: number, tokens: number): Metrics {
  return {
    deterministicLines: deterministic,
    agentLines: agent,
    blockedLines: blocked,
    agentSlotCount: slots,
    aiBatches: batches,
    aiCallsEstimate: calls,
    tokensEstimate: tokens,
  };
}

function fallbackTokens(agentLines: number, calls: number): number {
  return agentLines * TOKENS_PER_AGENT_LINE + calls * TOKENS_PER_AI_CALL;
}

function transcriptionMetrics(data: Record<string, unknown>): { metrics: Metrics; details: Record<string, number>; warning?: string } {
  const summary = typeof data.summary === 'object' && data.summary !== null ? data.summary as Record<string, unknown> : {};
  const deterministic = firstNumber([summary.autoLines, summary.deterministicLines, data.autoLines]);
  const agent = firstNumber([summary.agentLines, data.agentLines]);
  const blocked = firstNumber([summary.blockedLines, data.blockedLines]);
  const slots = firstNumber([summary.agentSlots, summary.agentSlotCount, data.agentSlots]);
  const manualPoints = Array.isArray(data.manualPoints) ? data.manualPoints.length : 0;
  const warnings: string[] = [];
  if (deterministic === null) warnings.push('transcription 缺 summary.autoLines');
  if (agent === null) warnings.push('transcription 缺 summary.agentLines');
  if (blocked === null) warnings.push('transcription 缺 summary.blockedLines');
  if (slots === null) warnings.push('transcription 缺 summary.agentSlots');
  const det = deterministic ?? 0;
  const ag = agent ?? 0;
  const bl = blocked ?? 0;
  const sl = slots ?? manualPoints;
  const tokenBudget = typeof data.tokenBudget === 'object' && data.tokenBudget !== null ? data.tokenBudget as Record<string, unknown> : {};
  const providedTokens = firstNumber([tokenBudget.totalTokens, tokenBudget.promptTokens]);
  const calls = ag > 0 || sl > 0 ? 1 : 0;
  return {
    metrics: makeMetrics(det, ag, bl, sl, 1, calls, providedTokens ?? fallbackTokens(ag, calls)),
    details: {
      files: Array.isArray(data.files) ? data.files.length : 0,
      manualPoints,
      auto: firstNumber([summary.auto]) ?? 0,
      agent: firstNumber([summary.agent]) ?? 0,
      blocked: firstNumber([summary.blocked]) ?? 0,
      tokenBudget: providedTokens ?? 0,
    },
    warning: warnings.length === 0 ? undefined : warnings.join('；'),
  };
}

function dependencyMetrics(data: Record<string, unknown>): { metrics: Metrics; details: Record<string, number>; warning?: string } {
  const dependencies = Array.isArray(data.dependencies) ? data.dependencies : [];
  if (dependencies.length === 0) {
    return {
      metrics: makeMetrics(0, 0, 0, 0, 1, 0, 0),
      details: { dependencies: 0, auto: 0, partial: 0, manual: 0, none: 0, blocked: 0 },
      warning: 'dependencies 报告缺 dependencies 数组',
    };
  }
  let deterministic = 0;
  let agent = 0;
  let blocked = 0;
  let agentSlots = 0;
  const counts: Record<string, number> = { auto: 0, partial: 0, manual: 0, none: 0, blocked: 0 };
  for (const entry of dependencies) {
    if (typeof entry !== 'object' || entry === null) continue;
    const dep = entry as Record<string, unknown>;
    const usage = typeof dep.usage === 'object' && dep.usage !== null ? dep.usage as Record<string, unknown> : {};
    const lines = firstNumber([usage.usageLines, usage.lines]) ?? 0;
    const status = typeof dep.status === 'string' ? dep.status : 'unknown';
    const isBlocked = dep.blocked === true;
    if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status]++;
    if (isBlocked) {
      blocked += lines;
      counts.blocked++;
      continue;
    }
    if (status === 'auto') {
      deterministic += lines;
    } else if (status === 'partial' || status === 'manual' || status === 'none' || status === 'unknown') {
      agent += lines;
      agentSlots++;
    }
  }
  const calls = agent > 0 || agentSlots > 0 ? 1 : 0;
  return {
    metrics: makeMetrics(deterministic, agent, blocked, agentSlots, 1, calls, fallbackTokens(agent, calls)),
    details: {
      dependencies: dependencies.length,
      auto: counts.auto,
      partial: counts.partial,
      manual: counts.manual,
      none: counts.none,
      blocked: counts.blocked,
    },
  };
}

function resourceMetrics(data: Record<string, unknown>): { metrics: Metrics; details: Record<string, number>; warning?: string } {
  const manual = Array.isArray(data.manual) ? data.manual.length : null;
  const actions = Array.isArray(data.agentActions) ? data.agentActions.length : null;
  const summary = typeof data.summary === 'object' && data.summary !== null ? data.summary as Record<string, unknown> : {};
  if (manual === null && actions === null) {
    return {
      metrics: makeMetrics(0, 0, 0, 0, 1, 0, 0),
      details: { manual: 0, agentActions: 0 },
      warning: 'resource 报告缺 manual/agentActions',
    };
  }
  const manualCount = manual ?? firstNumber([summary.manual]) ?? 0;
  const actionCount = actions ?? firstNumber([summary.agentActions]) ?? 0;
  const agent = manualCount + actionCount;
  const slots = manualCount + actionCount;
  const calls = agent > 0 ? 1 : 0;
  return {
    metrics: makeMetrics(0, agent, 0, slots, 1, calls, fallbackTokens(agent, calls)),
    details: {
      manual: manualCount,
      agentActions: actionCount,
      strings: firstNumber([summary.strings]) ?? 0,
      colors: firstNumber([summary.colors]) ?? 0,
      drawables: firstNumber([summary.drawables]) ?? 0,
      layouts: firstNumber([summary.layouts]) ?? 0,
    },
  };
}

function uiMetrics(data: Record<string, unknown>): { metrics: Metrics; details: Record<string, number>; warning?: string } {
  const deterministic = firstNumber([data.autoLines, data.generatedLines]);
  const slotLines = firstNumber([data.agentSlotLines]) ?? 0;
  const stubLines = firstNumber([data.stubLines]) ?? 0;
  const manualLines = firstNumber([data.manualLinesEstimate]) ?? 0;
  // stubLines 与 manualLinesEstimate 在 ui-skeleton 报告里可能表示同一批人工行，取 max 避免双计
  const stubOrManual = Math.max(stubLines, manualLines);
  const compileFix = firstNumber([data.compileFixLinesEstimate]) ?? 0;
  const slots = Array.isArray(data.agentSlots) ? data.agentSlots.length : null;
  const manualPoints = Array.isArray(data.manualPoints) ? data.manualPoints.length : null;
  const warnings: string[] = [];
  if (deterministic === null) warnings.push('ui mapping 缺 autoLines/generatedLines');
  const det = deterministic ?? 0;
  const agent = slotLines + stubOrManual + compileFix;
  const sl = (slots ?? 0) + (manualPoints ?? 0);
  const calls = agent > 0 || sl > 0 ? 1 : 0;
  return {
    metrics: makeMetrics(det, agent, 0, sl, 1, calls, fallbackTokens(agent, calls)),
    details: {
      autoLines: det,
      agentSlotLines: slotLines,
      stubLines,
      compileFixLines: compileFix,
      agentSlots: slots ?? 0,
      manualPoints: manualPoints ?? 0,
      components: Array.isArray(data.components) ? data.components.length : 0,
      unmapped: Array.isArray(data.unmapped) ? data.unmapped.length : 0,
    },
    warning: warnings.length === 0 ? undefined : warnings.join('；'),
  };
}

function loadJson(pathAbs: string, pathArg: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(pathAbs, 'utf8');
  } catch (error) {
    throw new Error('读取 ' + pathArg + ' 失败：' + errorMessage(error));
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error('解析 ' + pathArg + ' 失败：' + errorMessage(error));
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('报告 JSON 顶层必须是对象：' + pathArg);
  }
  return data as Record<string, unknown>;
}

function collectSource(
  source: SourceName,
  paths: string[],
  cwd: string,
  inputStates: InputState[],
  records: SourceRecord[],
  warnings: string[],
): void {
  if (paths.length === 0) {
    warnings.push('未提供 --' + (source === 'dependencies' ? 'deps' : source) + '（可缺省；该来源计 0）');
    return;
  }
  const sorted = [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const pathArg of sorted) {
    const pathAbs = resolve(cwd, pathArg);
    inputStates.push({ path: pathArg, ok: existsSync(pathAbs) });
    if (!existsSync(pathAbs)) {
      const warning = '输入不存在，跳过：' + pathArg;
      warnings.push(warning);
      inputStates[inputStates.length - 1].warning = warning;
      continue;
    }
    const data = loadJson(pathAbs, pathArg);
    let result: { metrics: Metrics; details: Record<string, number>; warning?: string };
    if (source === 'transcription') result = transcriptionMetrics(data);
    else if (source === 'dependencies') result = dependencyMetrics(data);
    else if (source === 'resource') result = resourceMetrics(data);
    else result = uiMetrics(data);
    if (result.warning !== undefined) warnings.push(source + ' ' + pathArg + '：' + result.warning);
    records.push({
      source,
      path: pathArg,
      module: moduleFor(data, pathArg),
      metrics: result.metrics,
      details: result.details,
      warning: result.warning,
    });
  }
}

function aggregateBySource(records: SourceRecord[]): Array<{ source: string; inputs: number; metrics: Metrics; warnings: number }> {
  const out: Array<{ source: string; inputs: number; metrics: Metrics; warnings: number }> = [];
  for (const source of SOURCES) {
    const matching = records.filter((record) => record.source === source);
    if (matching.length === 0) continue;
    const metrics = baseMetrics();
    let warnings = 0;
    for (const record of matching) {
      addMetrics(metrics, record.metrics);
      if (record.warning !== undefined) warnings++;
    }
    out.push({ source, inputs: matching.length, metrics, warnings });
  }
  return out;
}

function aggregateByModule(records: SourceRecord[]): Array<{ module: string; sources: string[]; metrics: Metrics }> {
  const groups = new Map<string, { module: string; sources: Set<string>; metrics: Metrics }>();
  for (const record of records) {
    let group = groups.get(record.module);
    if (group === undefined) {
      group = { module: record.module, sources: new Set<string>(), metrics: baseMetrics() };
      groups.set(record.module, group);
    }
    group.sources.add(record.source);
    addMetrics(group.metrics, record.metrics);
  }
  return [...groups.values()]
    .sort((a, b) => (a.module < b.module ? -1 : a.module > b.module ? 1 : 0))
    .map((group) => ({ module: group.module, sources: [...group.sources].sort(), metrics: group.metrics }));
}

function fmt(n: number): string {
  return String(n);
}

function renderHuman(report: Record<string, any>): string {
  const lines: string[] = [];
  lines.push('ai-touch  确定性/agent/blocked 行数与 AI 次数估算');
  lines.push('  deterministicLines=' + fmt(report.deterministicLines) +
    '  agentLines=' + fmt(report.agentLines) + '  blockedLines=' + fmt(report.blockedLines));
  lines.push('  agentSlotCount=' + fmt(report.agentSlotCount) + '  aiBatches=' + fmt(report.aiBatches) +
    '  aiCallsEstimate=' + fmt(report.aiCallsEstimate) + '  tokensEstimate=' + fmt(report.tokensEstimate));
  lines.push('按来源：');
  for (const source of report.bySource) {
    lines.push('  ' + String(source.source).padEnd(13) + ' inputs=' + source.inputs +
      ' det=' + source.metrics.deterministicLines + ' agent=' + source.metrics.agentLines +
      ' blocked=' + source.metrics.blockedLines + ' slots=' + source.metrics.agentSlotCount +
      ' calls=' + source.metrics.aiCallsEstimate);
  }
  if (report.byModule.length > 0) {
    lines.push('按模块：');
    for (const module of report.byModule) {
      lines.push('  ' + module.module + '  det=' + module.metrics.deterministicLines +
        ' agent=' + module.metrics.agentLines + ' blocked=' + module.metrics.blockedLines);
    }
  }
  if (report.warnings.length > 0) {
    lines.push('WARN：');
    for (const warning of report.warnings) lines.push('  - ' + warning);
  }
  lines.push('说明：只读报告 JSON；零 AI/零网络；缺输入只 warning，不编造。');
  return lines.join('\n');
}

function renderMarkdown(report: Record<string, any>): string {
  const lines: string[] = [];
  lines.push('# AI-touch 度量（ai-touch）');
  lines.push('');
  lines.push('- 版本：' + report.version);
  lines.push('- 输入：' + report.inputs.map((input: any) => input.source + '=' + input.path + (input.ok ? '' : ' (missing)')).join('；'));
  lines.push('');
  lines.push('## 总览');
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('|---|---:|');
  for (const key of ['deterministicLines', 'agentLines', 'blockedLines', 'agentSlotCount', 'aiBatches', 'aiCallsEstimate', 'tokensEstimate']) {
    lines.push('| ' + key + ' | ' + report[key] + ' |');
  }
  lines.push('');
  lines.push('## 按来源');
  lines.push('');
  lines.push('| source | inputs | deterministic | agent | blocked | agentSlots | batches | calls | tokens |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const source of report.bySource) {
    const m = source.metrics;
    lines.push('| ' + source.source + ' | ' + source.inputs + ' | ' + m.deterministicLines + ' | ' + m.agentLines +
      ' | ' + m.blockedLines + ' | ' + m.agentSlotCount + ' | ' + m.aiBatches + ' | ' + m.aiCallsEstimate + ' | ' + m.tokensEstimate + ' |');
  }
  lines.push('');
  if (report.byModule.length > 0) {
    lines.push('## 按模块');
    lines.push('');
    lines.push('| module | sources | deterministic | agent | blocked | slots | tokens |');
    lines.push('|---|---|---:|---:|---:|---:|---:|');
    for (const module of report.byModule) {
      const m = module.metrics;
      lines.push('| ' + module.module + ' | ' + module.sources.join(',') + ' | ' + m.deterministicLines + ' | ' + m.agentLines +
        ' | ' + m.blockedLines + ' | ' + m.agentSlotCount + ' | ' + m.tokensEstimate + ' |');
    }
    lines.push('');
  }
  lines.push('## 公式');
  lines.push('');
  lines.push('- deterministicLines：transcription summary.autoLines + dependency auto usageLines + ui autoLines；资源生成条目单列，不混入源码行。');
  lines.push('- agentLines：transcription summary.agentLines + (manual/partial/none 且未 blocked) dependency usageLines + resource(manual+agentActions) + ui(agentSlotLines+stubLines+compileFixLines)。');
  lines.push('- blockedLines：dependency blocked=true 的 usageLines（transcription.blockedLines 如报告提供则累加）。');
  lines.push('- agentSlotCount：transcription.agentSlots + dependency 需 agent 的依赖数 + resource(manual+agentActions) + ui(agentSlots+manualPoints)。');
  lines.push('- aiBatches：每个非缺失输入切片计 1；aiCallsEstimate：切片有 agent 工作时计 1（否则 0）。');
  lines.push('- tokensEstimate：优先 transcription tokenBudget.totalTokens/promptTokens；否则 agentLines×' + TOKENS_PER_AGENT_LINE + ' + calls×' + TOKENS_PER_AI_CALL + '。');
  lines.push('');
  lines.push('## warning');
  lines.push('');
  for (const warning of report.warnings) lines.push('- ' + warning);
  lines.push('');
  lines.push('只读报告 JSON；零 AI/零网络；不读源码正文，不编造缺失输入。');
  lines.push('');
  return lines.join('\n');
}

function main(): void {
  const raw = parseArgs(process.argv.slice(2));
  if (raw.help === true) { console.log(USAGE); process.exit(0); }
  const cwd = process.cwd();
  const inputStates: InputState[] = [];
  const records: SourceRecord[] = [];
  const warnings: string[] = [];
  const paths: Record<SourceName, string[]> = {
    transcription: listOf(raw, 'transcription'),
    dependencies: listOf(raw, 'deps'),
    resource: listOf(raw, 'resource'),
    ui: listOf(raw, 'ui'),
  };
  try {
    for (const source of SOURCES) collectSource(source, paths[source], cwd, inputStates, records, warnings);
  } catch (error) {
    console.error('ai-touch: 读取失败：' + errorMessage(error));
    process.exitCode = EXIT_READ;
    return;
  }

  const totals = baseMetrics();
  for (const record of records) addMetrics(totals, record.metrics);
  const bySource = aggregateBySource(records);
  const byModule = aggregateByModule(records);
  const report: Record<string, any> = {
    tool: 'ai-touch',
    version: TOOL_VERSION,
    ...totals,
    totals: { ...totals },
    agentSlotCount: totals.agentSlotCount,
    aiBatches: totals.aiBatches,
    aiCallsEstimate: totals.aiCallsEstimate,
    tokensEstimate: totals.tokensEstimate,
    bySource,
    byModule,
    inputs: inputStates.map((state) => ({ source: '', ...state })),
    records: records.map((record) => ({
      source: record.source,
      path: record.path,
      module: record.module,
      metrics: record.metrics,
      details: record.details,
      warning: record.warning ?? null,
    })),
    warnings,
    formula: {
      tokensPerAgentLine: TOKENS_PER_AGENT_LINE,
      tokensPerAiCall: TOKENS_PER_AI_CALL,
      aiBatches: '每个非缺失输入切片计 1',
      deterministicLines: 'transcription.autoLines + dependency.auto usageLines + ui.autoLines',
      agentLines: 'transcription.agentLines + dependency(manual/partial/none 非 blocked).usageLines + resource(manual+agentActions) + ui(agentSlotLines+stubLines+compileFixLines)',
      blockedLines: 'dependency.blocked usageLines',
      agentSlotCount: 'transcription.agentSlots + dependency agent deps + resource(manual+agentActions) + ui(agentSlots+manualPoints)',
    },
    notes: [
      '只读报告 JSON，不读源码正文；零 AI/零网络。',
      '资源字符串/颜色生成条目单列 details，不混入源码行 deterministicLines。',
      '缺输入只 warning；不编造缺失来源的行数。',
    ],
  };
  // inputs 的 source 字段补上，保持稳定顺序
  report.inputs = [];
  for (const source of SOURCES) {
    for (const pathArg of paths[source]) {
      const found = inputStates.find((state) => state.path === pathArg);
      if (found !== undefined) report.inputs.push({ source, ...found });
    }
  }

  const jsonText = JSON.stringify(report, null, 2) + '\n';
  const mdText = renderMarkdown(report);
  const outArg = typeof raw.out === 'string' ? raw.out : null;
  if (outArg !== null) {
    const outDir = resolve(cwd, outArg);
    try {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'ai-touch.json'), jsonText, 'utf8');
      writeFileSync(join(outDir, 'ai-touch.md'), mdText, 'utf8');
    } catch (error) {
      console.error('ai-touch: 写出失败：' + errorMessage(error));
      process.exitCode = EXIT_READ;
      return;
    }
  }
  if (raw.json === true) process.stdout.write(jsonText);
  else if (raw.md === true) process.stdout.write(mdText);
  else console.log(renderHuman(report));
}

main();
