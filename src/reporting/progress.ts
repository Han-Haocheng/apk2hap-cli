#!/usr/bin/env node
/**
 * progress — 转换进度报告：只 join 已有产物，绝不重新扫描源码。
 *
 * 为什么只 join：analyze / port / assess 的三个分母今天刚统一；如果 progress 自己再扫一遍源码，
 * 它就会成为第四个分母。本工具只读已有报告 JSON，缺什么就标 unavailable + reason，
 * 不静默跳过、不自行补扫。
 *
 * 输入（全部可选，缺则对应表不可用）：
 *   --project <dir>     工程根（用于相对路径显示；默认当前目录）
 *   --analyze <path>    analyze-coupling --json 报告，或 port 报告里的 analyze 段
 *   --pack <path>       transcribe-pack 的 transcription-task.json（含 files/editPlan/manualPoints/harnessFiles）
 *   --case <dir>        案例目录（可重复）：含 golden/golden.json、actual.json、fidelity/acceptance 报告
 *   --fidelity <path>   verify-fidelity 报告 JSON（仅配 1 个 --case）
 *   --json | --md       输出格式（默认 md 摘要到 stdout；--json 输出完整结构）
 *   --all-packages      perPackage 全量（默认 Top20，按 loc 降序）
 *
 * 输出三张表 + 配对段（schema 1）：
 *   perModule  模块结构覆盖：files/loc 与 slots 并排，matched/unmatched/blocked 按行口径
 *   perPackage 包结构覆盖：默认 Top20
 *   perCase    案例等价覆盖（fidelity）；status = verified | partial | unpaired | stale | unavailable
 *   pairing    { paired, unpaired[], staleSha[], reason? }
 *   unavailable[{ input, reason }]
 *
 * 五条硬约束（实现位置见各函数注释）：
 *   1. 不产出任何“总进度百分比”：本文件没有跨模块求和/相乘的百分比字段或摘要；
 *      结构覆盖（loc/slots）与等价覆盖（fidelity）并排呈现，不合并、不求和、不相乘。
 *   2. 配对 fail-closed：golden sha 声明缺失 → unpaired；声明与当前文件不一致 → stale；
 *      闭包 sha 缺失 → unpaired；与 pack 来源闭包 sha 不一致 → stale；stale/unpaired 不计入 paired。
 *   3. 每个数字带单位口径：perModule.matchedPctBase = "loc" | "slots"（null = 不可用）；
 *      md 每行写 matched X%（按 loc|slots）。
 *   4. sources[] 可复算：每个数字标出来自哪个产物文件；sha256 = 产物文件字节的 sha256
 *      （可直接 sha256sum <path> 复算）；文件读不到时 sha256 = null 并写 unavailable。
 *      产物自带 sha 声明（closureSha256/goldenSha256）时以声明为准并做一致性校验。
 *   5. 全部输入缺失：exit 0 + 「无可 join 的产物（尚未开始）」提示，不是错误。
 *
 * 退出码：0 = 报告完成（含全部缺失、含 stale/unpaired）；1 = 读取/JSON 解析失败；2 = 用法错误。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { EXIT_OK, EXIT_READ, EXIT_USAGE } from '../exit-codes.ts';

const SCHEMA_VERSION = 1;

const TOP_PACKAGES = 20;

const USAGE = [
  '用法：',
  '  apk2hap progress [--project <dir>] [--analyze <report.json>] [--pack <transcription-task.json>]',
  '       [--case <dir>]... [--fidelity <report.json>] [--all-packages] [--json|--md] [--help]',
  '  源码树：node cli/progress.ts …（参数同上）',
  '',
  '转换进度报告：只 join 已有产物，不扫源码、不联网、零 AI。',
  '',
  '输入（全部可选）：',
  '  --project <dir>     工程根，用于相对路径显示（默认当前目录）',
  '  --analyze <path>    analyze-coupling --json 报告，或 port 报告里的 analyze 段',
  '  --pack <path>       transcribe-pack 的 transcription-task.json',
  '  --case <dir>        案例目录，可重复；找 golden/golden.json、actual.json、fidelity/acceptance 报告',
  '  --fidelity <path>   verify-fidelity 报告 JSON（只能配 1 个 --case）',
  '',
  '输出（schema 1）：perModule / perPackage / perCase / pairing / unavailable。',
  '',
  '口径（每个数字自带单位）：',
  '  perModule.matchedPctBase = "slots"：pack 行。slots = edit.auto+agent+blocked；',
  '      matched = auto（deterministic 规则命中）、unmatched = agent（需 AI）、blocked = blocked；',
  '      matchedPct = matched / slots。',
  '  perModule.matchedPctBase = "loc"：仅 analyze 有该模块（不在 pack 闭包内）。',
  '      matched = 未耦合原平台行数 = loc*(100-couplingPct)/100；unmatched = 耦合行数；blocked = null；',
  '      matchedPct = 100-couplingPct。',
  '  perPackage.matched/unmatched 与 perModule 同一单位（pack 行=slots，analyze 行=loc），不混算。',
  '  perCase.fidelityPass/Total/Pct 来自 verify-fidelity 或 acceptance replay 段的同一组数。',
  '',
  'fail-closed 配对（按名字配 case 后校验 sha）：',
  '  - golden sha 声明（gen-golden 报告 / acceptance golden 段）缺失 → unpaired；',
  '  - 声明与当前 golden 文件 sha 不一致 → stale，列入 pairing.staleSha，不进 paired；',
  '  - 闭包 sha 声明（closure 报告 / acceptance closure 段）缺失 → unpaired；',
  '  - 闭包 sha 与 --pack 来源闭包（pack.source.closureDir 下的 closure.json）不一致 → stale；',
  '  - 只有 golden/actual、没有 fidelity 报告 → unpaired（不自行重算等价性）。',
  '',
  'sources[].sha256 = 产物文件字节 sha256（sha256sum <path> 可复算）；读不到时为 null 并进 unavailable。',
  '',
  '全部输入缺失：exit 0，输出「无可 join 的产物（尚未开始）」，不是错误。',
  '退出码：0 = 报告完成（含全部缺失、含 stale/unpaired）；1 = 读取/JSON 解析失败；2 = 用法错误',
].join('\n');

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------

interface CliArgs {
  help: boolean;
  json: boolean;
  md: boolean;
  allPackages: boolean;
  project: string | null;
  analyze: string | null;
  pack: string | null;
  fidelity: string | null;
  cases: string[];
}

const VALUE_OPTS = new Set(['project', 'analyze', 'pack', 'fidelity', 'case']);
const LIST_OPTS = new Set(['case']);
const BOOL_OPTS = new Set(['json', 'md', 'all-packages', 'help']);

function failUsage(message: string): never {
  console.error('progress: ' + message);
  console.error('用法见：apk2hap progress --help');
  process.exit(EXIT_USAGE);
}

function takeValue(raw: Record<string, string | string[] | boolean>, key: string, value: string): void {
  if (LIST_OPTS.has(key)) {
    const list = Array.isArray(raw[key]) ? (raw[key] as string[]) : [];
    list.push(value);
    raw[key] = list;
    return;
  }
  if (typeof raw[key] === 'string') failUsage('参数 --' + key + ' 重复');
  raw[key] = value;
}

function parseArgs(argv: string[]): CliArgs {
  const raw: Record<string, string | string[] | boolean> = {};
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
      takeValue(raw, key, value);
      continue;
    }
    const key = token.slice(2);
    if (BOOL_OPTS.has(key)) {
      if (raw[key] === true) failUsage('参数 --' + key + ' 重复');
      raw[key] = true;
      continue;
    }
    if (!VALUE_OPTS.has(key)) failUsage('未知参数：--' + key);
    const next = argv[i + 1];
    if (next === undefined || next === '' || next.startsWith('--')) failUsage('参数 --' + key + ' 缺少取值');
    takeValue(raw, key, next);
    i++;
  }
  const text = (key: string): string | null => (typeof raw[key] === 'string' ? (raw[key] as string) : null);
  return {
    help: raw.help === true,
    json: raw.json === true,
    md: raw.md === true,
    allPackages: raw['all-packages'] === true,
    project: text('project'),
    analyze: text('analyze'),
    pack: text('pack'),
    fidelity: text('fidelity'),
    cases: Array.isArray(raw.case) ? (raw.case as string[]) : [],
  };
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** matchedPct 的唯一算法：part/total*100，保留 1 位小数；total=0 → null（不是 0%，避免误导） */
function pctOf(part: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((part * 1000) / total) / 10;
}

function sha256File(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function firstExisting(paths: string[]): string | null {
  for (const path of paths) if (isFile(path)) return path;
  return null;
}

/** 相对 --project 的显示路径；project 外保留绝对路径 */
function displayPath(projectRoot: string, absolutePath: string): string {
  const rel = relative(projectRoot, absolutePath);
  if (rel === '') return '.';
  if (rel.startsWith('..')) return absolutePath.split(sep).join('/');
  return rel.split(sep).join('/');
}

function readJsonFile(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error('无法读取 ' + path + '：' + (error instanceof Error ? error.message : String(error)));
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error('JSON 解析失败 ' + path + '：' + (error instanceof Error ? error.message : String(error)));
  }
}

function shortSha(sha: string | null): string {
  return sha === null ? '—' : sha.slice(0, 12) + '…';
}

function fmtNum(value: number | null): string {
  if (value === null) return '—';
  return value.toLocaleString('en-US');
}

// ---------------------------------------------------------------------------
// 数据结构（输出 schema 1；字段名即契约）
// ---------------------------------------------------------------------------

interface SourceRef {
  path: string;
  sha256: string | null;
}

interface ModuleRow {
  module: string;
  files: number | null;
  loc: number | null;
  slots: number | null;
  matched: number | null;
  unmatched: number | null;
  blocked: number | null;
  matchedPct: number | null;
  matchedPctBase: 'loc' | 'slots' | null;
  sources: SourceRef[];
}

interface PackageRow {
  pkg: string;
  files: number | null;
  loc: number | null;
  matched: number | null;
  unmatched: number | null;
}

type CaseStatus = 'verified' | 'partial' | 'unpaired' | 'stale' | 'unavailable';

interface CaseRow {
  case: string;
  closureSha256: string | null;
  goldenSha256: string | null;
  entries: number | null;
  fidelityPass: number | null;
  fidelityTotal: number | null;
  fidelityPct: number | null;
  status: CaseStatus;
}

interface Pairing {
  paired: number;
  unpaired: string[];
  staleSha: string[];
  reason?: string;
}

interface UnavailableEntry {
  input: string;
  reason: string;
}

interface Report {
  schema: number;
  generatedAt: string;
  project: string;
  perModule: ModuleRow[];
  perPackage: PackageRow[];
  perCase: CaseRow[];
  pairing: Pairing;
  unavailable: UnavailableEntry[];
}

// ---------------------------------------------------------------------------
// analyze 报告归一（两种形状：analyze-coupling --json / port 报告的 analyze 段）
// ---------------------------------------------------------------------------

interface AnalyzeModule {
  files: number | null;
  loc: number | null;
  couplingPct: number | null;
}

interface AnalyzeInfo {
  modules: Map<string, AnalyzeModule>;
  hasTopModules: boolean;
  topCoveredFiles: number;
  totalFiles: number | null;
  totalLoc: number | null;
  truncated: boolean;
  shape: 'analyze' | 'port';
}

function normalizeAnalyze(raw: unknown): AnalyzeInfo | null {
  let obj = asObject(raw);
  if (obj === null) return null;
  const nested = asObject(obj.analyze);
  if (nested !== null) obj = nested;

  const stages = Array.isArray(obj.stages) ? obj.stages : null;
  if (stages !== null) {
    let stage: Record<string, unknown> | null = null;
    for (const item of stages) {
      const candidate = asObject(item);
      if (candidate !== null && str(candidate.name) === 'analyze') { stage = candidate; break; }
    }
    if (stage === null) return null;
    const metrics = asObject(stage.metrics) ?? {};
    return {
      modules: new Map(),
      hasTopModules: false,
      topCoveredFiles: 0,
      totalFiles: num(metrics.files),
      totalLoc: num(metrics.totalLoc),
      truncated: false,
      shape: 'port',
    };
  }

  const top = Array.isArray(obj.topModules) ? obj.topModules : null;
  if (top === null) {
    if (num(obj.files) === null && num(obj.totalLoc) === null) return null;
    return {
      modules: new Map(),
      hasTopModules: false,
      topCoveredFiles: 0,
      totalFiles: num(obj.files),
      totalLoc: num(obj.totalLoc),
      truncated: false,
      shape: 'analyze',
    };
  }

  const modules = new Map<string, AnalyzeModule>();
  let topCoveredFiles = 0;
  for (const entry of top) {
    const row = asObject(entry);
    if (row === null) continue;
    const pkg = str(row.pkg) ?? '(root)';
    const files = num(row.files);
    if (files !== null) topCoveredFiles += files;
    modules.set(pkg, { files, loc: num(row.loc), couplingPct: num(row.couplingPct) });
  }
  const totalFiles = num(obj.files);
  return {
    modules,
    hasTopModules: true,
    topCoveredFiles,
    totalFiles,
    totalLoc: num(obj.totalLoc),
    truncated: totalFiles !== null && topCoveredFiles < totalFiles,
    shape: 'analyze',
  };
}

// ---------------------------------------------------------------------------
// pack 归一（transcribe-pack transcription-task.json；也容忍 editPlan.files 形状）
// ---------------------------------------------------------------------------

interface PackFile {
  path: string;
  loc: number | null;
  pkg: string;
  auto: number | null;
  agent: number | null;
  blocked: number | null;
}

interface PackInfo {
  files: PackFile[];
  declaredClosureDir: string | null;
  hasEditPlan: boolean;
}

function editCount(value: unknown): number | null {
  const direct = num(value);
  if (direct !== null) return direct;
  if (Array.isArray(value)) return value.length;
  return null;
}

function normalizePack(raw: unknown): PackInfo | null {
  const obj = asObject(raw);
  if (obj === null) return null;
  const editPlan = asObject(obj.editPlan);
  const filesRaw = Array.isArray(obj.files)
    ? obj.files
    : editPlan !== null && Array.isArray(editPlan.files)
      ? editPlan.files
      : null;
  if (filesRaw === null) return null;
  const files: PackFile[] = [];
  for (const item of filesRaw) {
    const row = asObject(item);
    if (row === null) continue;
    const edit = asObject(row.edit);
    const lines = asObject(row.lines);
    const pkg = str(row.package) ?? str(row.pkg) ?? '(root)';
    files.push({
      path: str(row.path) ?? '',
      loc: num(row.loc) ?? (lines !== null ? num(lines.loc) : null),
      pkg,
      auto: edit !== null ? editCount(edit.auto) : null,
      agent: edit !== null ? editCount(edit.agent) : null,
      blocked: edit !== null ? editCount(edit.blocked) : null,
    });
  }
  const source = asObject(obj.source);
  return {
    files,
    declaredClosureDir: source !== null ? str(source.closureDir) : null,
    hasEditPlan: editPlan !== null,
  };
}

// ---------------------------------------------------------------------------
// case 归一：golden / fidelity / closure sha 声明
// ---------------------------------------------------------------------------

interface FidelityInfo {
  pass: number;
  total: number;
  pct: number | null;
  source: string;
  verdict: string | null;
}

interface ShaDeclaration {
  sha: string;
  source: string;
}

interface CaseEval {
  row: CaseRow;
  kind: 'paired' | 'unpaired' | 'stale' | 'unavailable';
  reason: string;
}

function normalizeFidelity(raw: unknown, source: string): FidelityInfo | null {
  const obj = asObject(raw);
  if (obj === null) return null;
  const pass = num(obj.sameItems);
  const total = num(obj.totalItems) ?? num(obj.fidelityTotal);
  if (pass === null || total === null) return null;
  return {
    pass,
    total,
    pct: num(obj.fidelityPct),
    source,
    verdict: str(obj.verdict),
  };
}

function goldenEntries(goldenPath: string): number | null {
  const raw = readJsonFile(goldenPath);
  if (Array.isArray(raw)) return raw.length;
  const obj = asObject(raw);
  if (obj !== null && Array.isArray(obj.scenarios)) return obj.scenarios.length;
  return null;
}

function discoverGoldenSha(caseDir: string): ShaDeclaration | null {
  const candidates: { path: string; extract: (obj: Record<string, unknown>) => string | null }[] = [
    { path: join(caseDir, 'golden', 'report.json'), extract: (obj) => str(obj.goldenSha256) },
    { path: join(caseDir, 'gen-golden.json'), extract: (obj) => str(obj.goldenSha256) },
    { path: join(caseDir, 'golden-report.json'), extract: (obj) => str(obj.goldenSha256) },
  ];
  for (const candidate of candidates) {
    if (!isFile(candidate.path)) continue;
    const obj = asObject(readJsonFile(candidate.path));
    if (obj === null) continue;
    const sha = candidate.extract(obj);
    if (sha !== null) return { sha, source: candidate.path };
  }
  const acceptancePath = join(caseDir, 'acceptance.json');
  if (isFile(acceptancePath)) {
    const obj = asObject(readJsonFile(acceptancePath));
    const stages = obj !== null && Array.isArray(obj.stages) ? obj.stages : null;
    if (stages !== null) {
      for (const item of stages) {
        const stage = asObject(item);
        if (stage === null || str(stage.name) !== 'golden') continue;
        const metrics = asObject(stage.metrics) ?? {};
        const sha = str(metrics.goldenSha256) ?? str(metrics.expectedSha256);
        if (sha !== null) return { sha, source: acceptancePath + '#golden' };
      }
    }
  }
  return null;
}

function discoverFidelity(caseDir: string, global: FidelityInfo | null, singleCase: boolean): FidelityInfo | null {
  for (const name of ['fidelity.json', 'fidelity-report.json', 'verify-fidelity.json']) {
    const path = join(caseDir, name);
    if (!isFile(path)) continue;
    const info = normalizeFidelity(readJsonFile(path), path);
    if (info !== null) return info;
  }
  const acceptancePath = join(caseDir, 'acceptance.json');
  if (isFile(acceptancePath)) {
    const obj = asObject(readJsonFile(acceptancePath));
    const stages = obj !== null && Array.isArray(obj.stages) ? obj.stages : null;
    if (stages !== null) {
      for (const item of stages) {
        const stage = asObject(item);
        if (stage === null || str(stage.name) !== 'replay') continue;
        const metrics = asObject(stage.metrics) ?? {};
        const pass = num(metrics.sameItems);
        const total = num(metrics.totalItems);
        if (pass === null || total === null) continue;
        return {
          pass,
          total,
          pct: num(metrics.fidelityPct),
          source: acceptancePath + '#replay',
          verdict: null,
        };
      }
    }
  }
  return singleCase ? global : null;
}

function discoverClosureSha(caseDir: string): ShaDeclaration | null {
  for (const name of ['closure.json', 'closure-report.json']) {
    const path = join(caseDir, name);
    if (!isFile(path)) continue;
    const obj = asObject(readJsonFile(path));
    if (obj === null) continue;
    const sha = str(obj.closureSha256);
    if (sha !== null) return { sha, source: path };
  }
  const acceptancePath = join(caseDir, 'acceptance.json');
  if (isFile(acceptancePath)) {
    const obj = asObject(readJsonFile(acceptancePath));
    const stages = obj !== null && Array.isArray(obj.stages) ? obj.stages : null;
    if (stages !== null) {
      for (const item of stages) {
        const stage = asObject(item);
        if (stage === null || str(stage.name) !== 'closure') continue;
        const metrics = asObject(stage.metrics) ?? {};
        const sha = str(metrics.closureSha256);
        if (sha !== null) return { sha, source: acceptancePath + '#closure' };
      }
    }
  }
  return null;
}

interface CaseOptions {
  projectRoot: string;
  caseDir: string;
  globalFidelity: FidelityInfo | null;
  singleCase: boolean;
  packClosureSha: string | null;
  packClosureSource: string | null;
}

function emptyCaseRow(name: string): CaseRow {
  return {
    case: name,
    closureSha256: null,
    goldenSha256: null,
    entries: null,
    fidelityPass: null,
    fidelityTotal: null,
    fidelityPct: null,
    status: 'unavailable',
  };
}

/**
 * 配对 fail-closed：只有 sha 声明齐全且与当前产物一致、且 fidelity 齐全才算 paired。
 * 缺声明 → unpaired；声明不一致 → stale；两者都不并入 paired（约束 2）。
 */
function evaluateCase(options: CaseOptions): CaseEval {
  const caseDir = resolve(options.caseDir);
  const name = basename(caseDir);
  if (!isDir(caseDir)) {
    return {
      row: emptyCaseRow(name),
      kind: 'unavailable',
      reason: '案例目录不存在：' + displayPath(options.projectRoot, caseDir),
    };
  }

  const goldenPath = firstExisting([join(caseDir, 'golden.json'), join(caseDir, 'golden', 'golden.json')]);
  const goldenSha = goldenPath !== null ? sha256File(goldenPath) : null;
  const declaration = discoverGoldenSha(caseDir);
  const fidelity = discoverFidelity(caseDir, options.globalFidelity, options.singleCase);
  const closure = discoverClosureSha(caseDir);
  const entries = goldenPath !== null ? goldenEntries(goldenPath) : (fidelity !== null ? fidelity.total : null);

  const row: CaseRow = {
    case: name,
    closureSha256: closure !== null ? closure.sha : null,
    goldenSha256: goldenSha,
    entries,
    fidelityPass: fidelity !== null ? fidelity.pass : null,
    fidelityTotal: fidelity !== null ? fidelity.total : null,
    fidelityPct: fidelity !== null ? fidelity.pct : null,
    status: 'unpaired',
  };

  const unpair = (reason: string): CaseEval => {
    row.status = 'unpaired';
    return { row, kind: 'unpaired', reason };
  };
  const stale = (reason: string): CaseEval => {
    row.status = 'stale';
    return { row, kind: 'stale', reason };
  };

  if (goldenPath === null) return unpair('缺 golden（golden.json 或 golden/golden.json）');
  if (declaration === null) return unpair('无 golden sha 声明（缺 gen-golden/acceptance 报告）');
  if (goldenSha === null) return unpair('golden 文件读不到，无法计算 sha256');
  if (declaration.sha !== goldenSha) {
    return stale('golden sha 不一致：声明 ' + shortSha(declaration.sha) + '（' + displayPath(options.projectRoot, declaration.source) +
      '）≠ 当前 golden ' + shortSha(goldenSha));
  }
  if (options.packClosureSha !== null && closure !== null && closure.sha !== options.packClosureSha) {
    return stale('闭包 sha 与 --pack 来源闭包不一致：案例 ' + shortSha(closure.sha) + ' ≠ pack ' +
      shortSha(options.packClosureSha) + '（' + (options.packClosureSource !== null ? displayPath(options.projectRoot, options.packClosureSource) : 'pack.source.closureDir') + '）');
  }
  if (fidelity === null) return unpair('缺 fidelity 报告（fidelity.json / acceptance replay 段 / --fidelity）');
  if (closure === null) return unpair('缺闭包 sha 声明（closure.json / acceptance closure 段）');
  if (fidelity.total === 0) {
    row.status = 'partial';
    return { row, kind: 'paired', reason: 'fidelity NO_ITEMS（0 items 可比较）：配对成立，但等价性未证明' };
  }
  if (fidelity.pass !== fidelity.total) {
    row.status = 'partial';
    return { row, kind: 'paired', reason: 'fidelity 未全等：' + fidelity.pass + '/' + fidelity.total };
  }
  row.status = 'verified';
  return { row, kind: 'paired', reason: 'golden sha 与闭包 sha 均一致，fidelity ' + fidelity.pass + '/' + fidelity.total };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function moduleRows(analyze: AnalyzeInfo | null, analyzeRef: SourceRef | null, pack: PackInfo | null, packRef: SourceRef | null): ModuleRow[] {
  const byPkg = new Map<string, PackFile[]>();
  if (pack !== null) {
    for (const file of pack.files) {
      const list = byPkg.get(file.pkg) ?? [];
      list.push(file);
      byPkg.set(file.pkg, list);
    }
  }
  const names = new Set<string>();
  if (analyze !== null) for (const name of analyze.modules.keys()) names.add(name);
  for (const name of byPkg.keys()) names.add(name);

  const rows: ModuleRow[] = [];
  for (const module of names) {
    const analyzeModule = analyze !== null ? analyze.modules.get(module) ?? null : null;
    const packFiles = byPkg.get(module) ?? [];
    const sources: SourceRef[] = [];
    if (analyzeModule !== null && analyzeRef !== null) sources.push(analyzeRef);
    if (packFiles.length > 0 && packRef !== null) sources.push(packRef);

    let files: number | null = null;
    let loc: number | null = null;
    if (analyzeModule !== null) {
      files = analyzeModule.files;
      loc = analyzeModule.loc;
    } else if (packFiles.length > 0) {
      files = packFiles.length;
      let sum = 0;
      let allKnown = true;
      for (const file of packFiles) {
        if (file.loc === null) { allKnown = false; break; }
        sum += file.loc;
      }
      loc = allKnown ? sum : null;
    }

    let slots: number | null = null;
    let matched: number | null = null;
    let unmatched: number | null = null;
    let blocked: number | null = null;
    let matchedPct: number | null = null;
    let matchedPctBase: 'loc' | 'slots' | null = null;

    if (packFiles.length > 0 && packFileSlotsKnown(packFiles)) {
      slots = 0;
      matched = 0;
      unmatched = 0;
      blocked = 0;
      for (const file of packFiles) {
        slots += (file.auto ?? 0) + (file.agent ?? 0) + (file.blocked ?? 0);
        matched += file.auto ?? 0;
        unmatched += file.agent ?? 0;
        blocked += file.blocked ?? 0;
      }
      matchedPctBase = 'slots';
      matchedPct = pctOf(matched, slots);
    } else if (analyzeModule !== null) {
      matchedPctBase = 'loc';
      if (analyzeModule.loc !== null && analyzeModule.couplingPct !== null) {
        loc = analyzeModule.loc;
        matched = Math.round((analyzeModule.loc * (100 - analyzeModule.couplingPct)) / 100);
        unmatched = analyzeModule.loc - matched;
        matchedPct = round1(100 - analyzeModule.couplingPct);
      }
    }

    rows.push({ module, files, loc, slots, matched, unmatched, blocked, matchedPct, matchedPctBase, sources });
  }
  rows.sort((a, b) => {
    const locA = a.loc ?? -1;
    const locB = b.loc ?? -1;
    if (locA !== locB) return locB - locA;
    return a.module < b.module ? -1 : a.module > b.module ? 1 : 0;
  });
  return rows;
}

function packFileSlotsKnown(files: PackFile[]): boolean {
  for (const file of files) {
    if (file.auto === null || file.agent === null || file.blocked === null) return false;
  }
  return true;
}

function packageRows(modules: ModuleRow[], all: boolean): PackageRow[] {
  const rows: PackageRow[] = modules.map((row) => ({
    pkg: row.module,
    files: row.files,
    loc: row.loc,
    matched: row.matched,
    unmatched: row.unmatched,
  }));
  rows.sort((a, b) => {
    const locA = a.loc ?? -1;
    const locB = b.loc ?? -1;
    if (locA !== locB) return locB - locA;
    return a.pkg < b.pkg ? -1 : a.pkg > b.pkg ? 1 : 0;
  });
  return all ? rows : rows.slice(0, TOP_PACKAGES);
}

function buildPairing(cases: CaseEval[], noCases: boolean): Pairing {
  if (noCases) {
    return { paired: 0, unpaired: [], staleSha: [], reason: '未提供 --case：等价覆盖（fidelity）不可用' };
  }
  const paired = cases.filter((item) => item.kind === 'paired').length;
  const unpaired: string[] = [];
  const staleSha: string[] = [];
  const counts = { verified: 0, partial: 0, unpaired: 0, stale: 0, unavailable: 0 };
  for (const item of cases) {
    counts[item.row.status] += 1;
    if (item.kind === 'stale') staleSha.push(item.row.case);
    else if (item.kind !== 'paired') unpaired.push(item.row.case);
  }
  const reason = 'case ' + cases.length + '：verified ' + counts.verified + ' / partial ' + counts.partial +
    ' / unpaired ' + counts.unpaired + ' / stale ' + counts.stale + ' / unavailable ' + counts.unavailable +
    '；只把 verified + partial 计入 paired，stale 与 unpaired/unavailable 不进统计（fail-closed）';
  return { paired, unpaired, staleSha, reason };
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

function fmtPctCell(row: ModuleRow): string {
  if (row.matchedPct === null || row.matchedPctBase === null) return '—';
  return row.matchedPct.toFixed(1) + '%（按 ' + row.matchedPctBase + '）';
}

function renderModuleTable(rows: ModuleRow[]): string[] {
  if (rows.length === 0) return ['（无模块表：缺 --analyze 与 --pack 的模块级产物）'];
  const lines = [
    '| module | files | loc | slots | matched | unmatched | blocked | matchedPct |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const row of rows) {
    lines.push('| ' + row.module + ' | ' + fmtNum(row.files) + ' | ' + fmtNum(row.loc) + ' | ' + fmtNum(row.slots) +
      ' | ' + fmtNum(row.matched) + ' | ' + fmtNum(row.unmatched) + ' | ' + fmtNum(row.blocked) +
      ' | ' + fmtPctCell(row) + ' |');
  }
  return lines;
}

function renderPackageTable(rows: PackageRow[], all: boolean): string[] {
  if (rows.length === 0) return ['（无包表：缺 --analyze 与 --pack 的模块级产物）'];
  const lines = [
    '| pkg | files | loc | matched | unmatched |',
    '| --- | ---: | ---: | ---: | ---: |',
  ];
  for (const row of rows) {
    lines.push('| ' + row.pkg + ' | ' + fmtNum(row.files) + ' | ' + fmtNum(row.loc) + ' | ' +
      fmtNum(row.matched) + ' | ' + fmtNum(row.unmatched) + ' |');
  }
  lines.push('');
  lines.push(all ? '全量（--all-packages）：' + rows.length + ' 个包，按 loc 降序。' : '默认 Top' + TOP_PACKAGES + '（按 loc 降序）；--all-packages 全量。');
  lines.push('matched/unmatched 单位随来源：pack 行=slots（auto/agent），analyze 行=loc（未耦合/耦合行数），不混算。');
  return lines;
}

function renderCaseTable(rows: CaseRow[]): string[] {
  if (rows.length === 0) return ['（无案例表：未提供 --case）'];
  const lines = [
    '| case | entries | fidelity | fidelityPct | golden sha256 | closure sha256 | status |',
    '| --- | ---: | --- | ---: | --- | --- | --- |',
  ];
  for (const row of rows) {
    const fidelity = row.fidelityPass === null || row.fidelityTotal === null ? '—' : row.fidelityPass + '/' + row.fidelityTotal;
    const pct = row.fidelityPct === null ? '—' : row.fidelityPct.toFixed(2) + '%';
    lines.push('| ' + row.case + ' | ' + fmtNum(row.entries) + ' | ' + fidelity + ' | ' + pct + ' | ' +
      shortSha(row.goldenSha256) + ' | ' + shortSha(row.closureSha256) + ' | ' + row.status + ' |');
  }
  return lines;
}

function renderMarkdown(report: Report): string {
  const lines: string[] = [];
  lines.push('# progress（转换进度报告）');
  lines.push('');
  lines.push('> 只 join 已有产物（analyze / transcribe-pack / 案例 fidelity），不扫源码、不联网、零 AI。');
  lines.push('> 结构覆盖（loc / slots）与等价覆盖（fidelity）并排，永不合并、不求和、不相乘；本报告不含任何「总进度百分比」。');
  lines.push('');
  lines.push('project: ' + (report.project === '' ? '.' : report.project));
  lines.push('generatedAt: ' + report.generatedAt);
  lines.push('');

  const empty = report.perModule.length === 0 && report.perCase.length === 0;
  if (empty) {
    lines.push('无可 join 的产物（尚未开始；exit 0）。');
    lines.push('');
    lines.push('注：这不是错误。等 analyze / transcribe-pack / 案例报告产出后，用 --analyze / --pack / --case 指向它们即可。');
    lines.push('');
  }

  lines.push('## 模块结构覆盖（loc 与 slots 并排）');
  lines.push('');
  lines.push(...renderModuleTable(report.perModule));
  lines.push('');
  if (report.perModule.length > 0) {
    lines.push('口径（逐模块；单位不同，不相加）：');
    for (const row of report.perModule) {
      lines.push('- ' + row.module + '：matched ' + (row.matchedPct === null ? '—' : row.matchedPct.toFixed(1) + '%（按 ' + row.matchedPctBase + '）') +
        (row.sources.length > 0 ? '；来源 ' + row.sources.map((source) => source.path + (source.sha256 === null ? '' : '@' + shortSha(source.sha256))).join('、') : ''));
    }
    lines.push('');
    const totalLoc = report.perModule.reduce((sum, row) => sum + (row.loc ?? 0), 0);
    const totalSlots = report.perModule.reduce((sum, row) => sum + (row.slots ?? 0), 0);
    lines.push('- 模块 ' + report.perModule.length + ' 个；loc 合计 ' + fmtNum(totalLoc) + ' 行；slots 合计 ' + fmtNum(totalSlots) +
      ' 个（两种单位，不求和、不换算、不折算成单一百分比）。');
    lines.push('- matchedPct 逐行计算并标注口径；本报告不计算跨模块总分比（那会成为第四个分母）。');
    lines.push('');
  }

  lines.push('## 包结构覆盖');
  lines.push('');
  lines.push(...renderPackageTable(report.perPackage, false));
  lines.push('');

  lines.push('## 案例等价覆盖（fidelity）');
  lines.push('');
  lines.push(...renderCaseTable(report.perCase));
  lines.push('');

  lines.push('## 配对（fail-closed）');
  lines.push('');
  lines.push('- paired: ' + report.pairing.paired);
  lines.push('- unpaired: ' + (report.pairing.unpaired.length === 0 ? '（无）' : report.pairing.unpaired.join(', ')));
  lines.push('- staleSha: ' + (report.pairing.staleSha.length === 0 ? '（无）' : report.pairing.staleSha.join(', ')));
  if (report.pairing.reason !== undefined) lines.push('- reason: ' + report.pairing.reason);
  lines.push('');
  lines.push('配对规则：按 case 名配对后校验 sha（golden 声明 vs 当前 golden；案例闭包 vs pack 来源闭包）。');
  lines.push('sha 缺失 → unpaired；sha 不一致 → stale；两者都不并入 paired（fail-closed）。');
  lines.push('');

  lines.push('## 不可用输入');
  lines.push('');
  if (report.unavailable.length === 0) lines.push('（无：所需产物齐全）');
  else for (const item of report.unavailable) lines.push('- ' + item.input + '：' + item.reason);
  lines.push('');
  lines.push('只读报告 JSON；不读源码正文；缺失只标 unavailable + reason，不静默跳过、不自行补扫。');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); process.exit(EXIT_OK); }

  const cwd = process.cwd();
  const projectRoot = args.project !== null ? resolve(cwd, args.project) : cwd;
  if (args.project !== null && !isDir(projectRoot)) failUsage('--project 不是目录：' + args.project);

  const unavailable: UnavailableEntry[] = [];
  const analyzePath = args.analyze !== null ? resolve(cwd, args.analyze) : null;
  const packPath = args.pack !== null ? resolve(cwd, args.pack) : null;

  // ---- analyze ----
  let analyze: AnalyzeInfo | null = null;
  let analyzeRef: SourceRef | null = null;
  if (args.analyze !== null) {
    if (!isFile(analyzePath as string)) {
      unavailable.push({ input: 'analyze', reason: '文件不存在：' + displayPath(projectRoot, analyzePath as string) });
    } else {
      const raw = readJsonFile(analyzePath as string);
      analyze = normalizeAnalyze(raw);
      if (analyze === null) {
        unavailable.push({ input: 'analyze', reason: '不是 analyze-coupling 报告或 port 报告的 analyze 段：' + displayPath(projectRoot, analyzePath as string) });
      } else {
        analyzeRef = { path: displayPath(projectRoot, analyzePath as string), sha256: sha256File(analyzePath as string) };
        if (analyzeRef.sha256 === null) {
          unavailable.push({ input: 'analyze.sha256', reason: '产物文件读不到，sources[].sha256 记 null：' + analyzeRef.path });
        }
        if (analyze.shape === 'port' || !analyze.hasTopModules) {
          analyze.modules = new Map();
          unavailable.push({
            input: 'analyze.topModules',
            reason: '报告只有 analyze 阶段汇总（无 topModules）：perModule 的 files/loc 回退到 pack，不自行为你重扫源码',
          });
        }
        if (analyze.truncated) {
          unavailable.push({
            input: 'analyze.topModules',
            reason: '--top 截断：topModules 覆盖 ' + analyze.topCoveredFiles + '/' + (analyze.totalFiles ?? '?') +
              ' 文件；未覆盖的模块不出现在 perModule（不自行补扫）',
          });
        }
      }
    }
  } else {
    unavailable.push({ input: 'analyze', reason: '未提供 --analyze：perModule 的 loc/files 口径不可用（仅 pack 行可用）' });
  }

  // ---- pack ----
  let pack: PackInfo | null = null;
  let packRef: SourceRef | null = null;
  let packClosureSha: string | null = null;
  let packClosureSource: string | null = null;
  if (args.pack !== null) {
    if (!isFile(packPath as string)) {
      unavailable.push({ input: 'pack', reason: '文件不存在：' + displayPath(projectRoot, packPath as string) });
    } else {
      const raw = readJsonFile(packPath as string);
      pack = normalizePack(raw);
      if (pack === null) {
        unavailable.push({ input: 'pack', reason: '不是 transcribe-pack 任务包（缺 files[] / editPlan.files[]）：' + displayPath(projectRoot, packPath as string) });
      } else {
        packRef = { path: displayPath(projectRoot, packPath as string), sha256: sha256File(packPath as string) };
        if (packRef.sha256 === null) {
          unavailable.push({ input: 'pack.sha256', reason: '产物文件读不到，sources[].sha256 记 null：' + packRef.path });
        }
        if (!pack.hasEditPlan) {
          unavailable.push({ input: 'pack.editPlan', reason: '任务包没有 editPlan（可能只是 pack-context 报告）：slots/matched/blocked 不可用' });
        }
        if (pack.files.length === 0) {
          unavailable.push({ input: 'pack.files', reason: '任务包 files[] 为空：perModule 无 slots 口径' });
        }
        // pack 的来源 sha：pack.source.closureDir 下的 closure.json（约束 2）
        if (pack.declaredClosureDir !== null) {
          const closureDir = resolve(cwd, pack.declaredClosureDir);
          const closurePath = firstExisting([join(closureDir, 'closure.json'), join(closureDir, 'closure-report.json')]);
          if (closurePath === null) {
            unavailable.push({
              input: 'pack.source',
              reason: 'pack.source.closureDir 下未找到 closure.json：pack 来源 sha 不可校验（' + displayPath(projectRoot, closureDir) + '）',
            });
          } else {
            const closureObj = asObject(readJsonFile(closurePath));
            const sha = closureObj !== null ? str(closureObj.closureSha256) : null;
            if (sha === null) {
              unavailable.push({ input: 'pack.source', reason: 'pack 来源 closure 报告未声明 closureSha256：' + displayPath(projectRoot, closurePath) });
            } else {
              packClosureSha = sha;
              packClosureSource = closurePath;
            }
          }
        }
      }
    }
  } else {
    unavailable.push({ input: 'pack', reason: '未提供 --pack：slots/matched/unmatched/blocked 口径不可用（仅 analyze 行可用）' });
  }

  // ---- 全局 fidelity ----
  let globalFidelity: FidelityInfo | null = null;
  if (args.fidelity !== null) {
    const fidelityPath = resolve(cwd, args.fidelity);
    if (!isFile(fidelityPath)) {
      unavailable.push({ input: 'fidelity', reason: '文件不存在：' + displayPath(projectRoot, fidelityPath) });
    } else {
      globalFidelity = normalizeFidelity(readJsonFile(fidelityPath), displayPath(projectRoot, fidelityPath));
      if (globalFidelity === null) {
        unavailable.push({ input: 'fidelity', reason: '不是 verify-fidelity 报告（缺 sameItems/totalItems）：' + displayPath(projectRoot, fidelityPath) });
      } else if (args.cases.length !== 1) {
        unavailable.push({
          input: 'fidelity',
          reason: '--fidelity 只能配 1 个 --case（当前 ' + args.cases.length + ' 个），未套用',
        });
        globalFidelity = null;
      }
    }
  }

  // ---- cases ----
  const singleCase = args.cases.length === 1;
  const evaluated: CaseEval[] = [];
  for (const caseDir of args.cases) {
    const item = evaluateCase({
      projectRoot,
      caseDir,
      globalFidelity: singleCase ? globalFidelity : null,
      singleCase: singleCase && globalFidelity !== null,
      packClosureSha,
      packClosureSource,
    });
    evaluated.push(item);
    if (item.kind === 'unavailable') {
      unavailable.push({ input: 'case:' + item.row.case, reason: item.reason });
    }
  }

  // ---- 组装 ----
  const perModule = moduleRows(analyze, analyzeRef, pack, packRef);
  const perPackage = packageRows(perModule, args.allPackages);
  const perCase = evaluated.map((item) => item.row);
  const pairing = buildPairing(evaluated, args.cases.length === 0);

  const allMissing = args.analyze === null && args.pack === null && args.cases.length === 0 && args.fidelity === null;
  if (allMissing) {
    pairing.reason = '无可 join 的产物（尚未开始；exit 0）';
    unavailable.push({ input: 'all', reason: '未提供任何产物：这不是错误，是尚未开始' });
  }

  const report: Report = {
    schema: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    project: projectRoot.split(sep).join('/'),
    perModule,
    perPackage,
    perCase,
    pairing,
    unavailable,
  };

  const jsonText = JSON.stringify(report, null, 2) + '\n';
  const mdText = renderMarkdown(report);
  if (args.json) process.stdout.write(jsonText);
  else process.stdout.write(mdText);
  process.exitCode = EXIT_OK;
}

try {
  main();
} catch (error) {
  console.error('progress: 读取/解析失败：' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = EXIT_READ;
}
