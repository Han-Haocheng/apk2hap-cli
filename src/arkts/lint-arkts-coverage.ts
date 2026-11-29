#!/usr/bin/env node
/**
 * lint-arkts 的覆盖率统计：声明「本次判据覆盖了哪些 .ets」。
 *
 * 为什么需要（issue #16）：lint-arkts 的判据完全来自一次 hvigor 构建日志，
 * 而 **不在编译图（入口不可达）的 .ets 根本不会被 hvigor 编译**，日志里不会出现它的诊断，
 * 于是 arktsErrors=0 / pass=true —— 孤儿文件是覆盖盲区，不是「已通过」。
 * 本模块把盲区变成可声明的字段：uncheckedFiles[] + totalEts/checkedEts + coverageMethod。
 *
 * 判据（两条独立来源取并集，宁可少报「未覆盖」也不误报）：
 * 1) build-inventory：hvigor 构建产物里的 sourceMaps（<module>/build/<…>/sourceMaps.json 或 .map）
 *    的 sources[] 就是**实际参与编译**的源文件清单（实测含 entry/src/main/ets/**.ets）；
 * 2) static-reachability：从入口（main_pages.json 的 pages、module.json5 的 srcEntry）出发，
 *    沿相对 import/export/import()/require 的静态可达闭包。
 * 两条都拿不到时 coverageMethod='none'：报告必须显式说「无法判定」，不得当成「全覆盖」。
 *
 * 只统计 <module>/src/main/ets 与其它非测试 source set 的 .ets；
 * ohosTest/test 这类 source set 本来就不进 hap 编译图，计入会变成噪音。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/** 遍历时跳过的目录：依赖、构建产物、缓存。 */
const SKIP_DIRS = new Set([
  'node_modules', 'oh_modules', '.git', '.hvigor', 'build', '.preview', '.test', 'out', 'dist',
]);

/** 不进 hap 编译图的 source set：测试专用，统计它们只会制造噪音。 */
const TEST_SOURCE_SETS = new Set(['ohosTest', 'test', 'androidTest']);

/** 静态可达性要扫的引用形态（ArkTS/TS 常见的四种）。 */
const SPECIFIER_PATTERNS = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

export type CoverageMethod =
  | 'build-inventory+static-reachability'
  | 'build-inventory'
  | 'static-reachability'
  | 'none';

export interface CoverageReport {
  /** 判据来源；'none' 表示两条来源都没拿到，禁止当成「全覆盖」。 */
  method: CoverageMethod;
  /** 工程内候选 .ets 总数（<module>/src/<非测试 source set>/ets）。 */
  totalEts: number;
  /** 被判据覆盖的 .ets 数。 */
  checkedEts: number;
  /** 不在编译图内、本次没被检查的 .ets（相对工程根，posix 分隔符），已排序。 */
  uncheckedFiles: string[];
  /** 被判据覆盖的 .ets（相对工程根），已排序；用于自检与对照。 */
  checkedFiles: string[];
  /** 静态可达性使用的入口（相对工程根），已排序。 */
  entries: string[];
  /** 扫描到的模块目录（相对工程根），已排序。 */
  modules: string[];
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function toRel(project: string, abs: string): string {
  return relative(project, abs).split(sep).join('/');
}

function walkEts(dir: string, out: string[]): string[] {
  let entries: ReturnType<typeof readdirSync>;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkEts(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ets')) {
      out.push(full);
    }
  }
  return out;
}

/** 模块目录：优先 build-profile.json5 的 srcPath，兜底「depth-1 目录且有 src/main/ets」。 */
function listModules(project: string): string[] {
  const found = new Set<string>();
  try {
    const profile = readFileSync(join(project, 'build-profile.json5'), 'utf8');
    for (const match of profile.matchAll(/srcPath\s*:\s*['"]([^'"]+)['"]/g)) {
      found.add(resolve(project, match[1]));
    }
  } catch {
    // 没有 build-profile.json5：走下面的目录兜底
  }
  try {
    for (const entry of readdirSync(project, { withFileTypes: true })) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      if (existsSync(join(project, entry.name, 'src', 'main', 'ets'))) {
        found.add(join(project, entry.name));
      }
    }
  } catch {
    // 扫描失败就只返回已知模块
  }
  return [...found].filter((dir) => isDirectory(dir)).sort();
}

/** 模块下参与编译的 ets 源根：<module>/src/<source set>/ets，排除测试 source set。 */
function etsRoots(moduleDir: string): string[] {
  const roots: string[] = [];
  let sets: ReturnType<typeof readdirSync>;
  try {
    sets = readdirSync(join(moduleDir, 'src'), { withFileTypes: true });
  } catch {
    return roots;
  }
  for (const set of sets) {
    if (!set.isDirectory() || TEST_SOURCE_SETS.has(set.name)) continue;
    const ets = join(moduleDir, 'src', set.name, 'ets');
    if (isDirectory(ets)) roots.push(ets);
  }
  return roots.sort();
}

function addIfFile(target: Set<string>, path: string): void {
  try {
    if (statSync(path).isFile() && path.endsWith('.ets')) target.add(path);
  } catch {
    // 不存在就忽略
  }
}

/**
 * 入口：main_pages.json 的 pages[]、module.json5 的 srcEntry、
 * profile 里声明的其它 json（只认 <module>/src/main/resources/base/profile/*.json 的 src[]）。
 */
function collectEntries(project: string, moduleDir: string, roots: string[]): Set<string> {
  const entries = new Set<string>();
  const resources = join(moduleDir, 'src', 'main', 'resources', 'base', 'profile');
  const pagesProfile = join(resources, 'main_pages.json');
  const parsePages = (abs: string): void => {
    let text = '';
    try {
      text = readFileSync(abs, 'utf8');
    } catch {
      return;
    }
    for (const match of text.matchAll(/"([^"]*\.ets|[^"]+)"\s*[,}\]]/g)) {
      const value = match[1];
      if (value.includes('$') || value.includes('/profile/')) continue;
      const name = value.replace(/\.ets$/, '');
      if (!/^[A-Za-z0-9_./-]+$/.test(name)) continue;
      for (const root of roots) {
        for (const candidate of [
          join(root, name + '.ets'),
          join(root, name, 'Index.ets'),
          join(root, name, 'index.ets'),
        ]) addIfFile(entries, candidate);
      }
    }
  };
  if (existsSync(pagesProfile)) parsePages(pagesProfile);
  else {
    // 没有 main_pages.json：把 profile 目录下所有 json 都当页面表尝试（保守，多认不算错）
    let names: string[] = [];
    try {
      names = readdirSync(resources).filter((name) => name.endsWith('.json'));
    } catch {
      names = [];
    }
    for (const name of names) parsePages(join(resources, name));
  }

  const moduleJson = join(moduleDir, 'src', 'main', 'module.json5');
  let moduleText = '';
  try {
    moduleText = readFileSync(moduleJson, 'utf8');
  } catch {
    moduleText = '';
  }
  const etsRootOfModule = roots[0] ?? join(moduleDir, 'src', 'main', 'ets');
  for (const match of moduleText.matchAll(/"srcEntry"\s*:\s*"([^"]+)"/g)) {
    const raw = match[1];
    const abs = raw.startsWith('.')
      ? resolve(moduleDir, 'src', 'main', raw)
      : /^(entry|lib|src)\//.test(raw) ? resolve(project, raw) : resolve(etsRootOfModule, raw);
    addIfFile(entries, abs);
    addIfFile(entries, resolve(etsRootOfModule, raw.replace(/^\.\//, '')));
  }
  return entries;
}

const RESOLVE_SUFFIXES = ['', '.ets', '.ts', '/index.ets', '/index.ts'];

function resolveSpecifier(fromFile: string, spec: string): string[] {
  if (!spec.startsWith('.')) return [];
  const base = resolve(dirname(fromFile), spec);
  const stripped = base.replace(/\.(ets|ts|js)$/, '');
  const out: string[] = [];
  for (const suffix of RESOLVE_SUFFIXES) out.push(stripped + suffix);
  return out;
}

/** 从入口出发，沿相对 import/export/import()/require 做静态可达闭包。 */
function staticReachable(entries: Set<string>): Set<string> {
  const reached = new Set<string>();
  const queue = [...entries];
  for (const entry of queue) reached.add(entry);
  while (queue.length > 0) {
    const file = queue.pop() as string;
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const pattern of SPECIFIER_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        for (const candidate of resolveSpecifier(file, match[1])) {
          if (!candidate.endsWith('.ets') && (candidate.endsWith('.ts'))) {
            // 只有 .ets 进候选；.ts 说明是转写中间物，不参与 .ets 覆盖统计
            continue;
          }
          if (reached.has(candidate) || !existsSync(candidate)) continue;
          try {
            if (!statSync(candidate).isFile()) continue;
          } catch {
            continue;
          }
          reached.add(candidate);
          queue.push(candidate);
        }
      }
    }
  }
  return reached;
}

/** 构建产物里的 sourceMaps：sources[] 即「实际参与编译」的源文件。 */
function collectBuildInventory(project: string, modules: string[]): Set<string> {
  const compiled = new Set<string>();
  const cacheNames = new Set(['sourceMaps.json', 'sourceMaps.map']);
  const visit = (dir: string, depth: number): void => {
    if (depth > 8) return;
    let entries: ReturnType<typeof readdirSync>;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, depth + 1);
      } else if (entry.isFile() && cacheNames.has(entry.name)) {
        ingest(full);
      }
    }
  };
  const ingest = (abs: string): void => {
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(abs, 'utf8'));
    } catch {
      return;
    }
    const pulls = (value: unknown): void => {
      if (value === null || typeof value !== 'object') return;
      const sources = (value as { sources?: unknown }).sources;
      if (Array.isArray(sources)) {
        for (const source of sources) {
          if (typeof source !== 'string' || !source.endsWith('.ets')) continue;
          const file = source.startsWith('/') ? source : resolve(project, source);
          try {
            if (statSync(file).isFile()) compiled.add(file);
          } catch {
            // 生成物里的临时文件忽略
          }
        }
      }
      for (const child of Object.values(value as Record<string, unknown>)) {
        if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
          if (Array.isArray((child as { sources?: unknown }).sources)) pulls(child);
        }
      }
    };
    pulls(data);
  };
  for (const moduleDir of modules) {
    const build = join(moduleDir, 'build');
    if (isDirectory(build)) visit(build, 0);
  }
  return compiled;
}

/**
 * 统计本次 lint 判据的覆盖面。任何异常都退化成 method='none'（不抛），
 * 由调用方在报告里显式声明「无法判定」，绝不静默当成全覆盖。
 */
export function collectCoverage(project: string): CoverageReport {
  const empty: CoverageReport = {
    method: 'none', totalEts: 0, checkedEts: 0, uncheckedFiles: [], checkedFiles: [], entries: [], modules: [],
  };
  try {
    const modules = listModules(project);
    const candidates = new Set<string>();
    const entries = new Set<string>();
    for (const moduleDir of modules) {
      const roots = etsRoots(moduleDir);
      for (const root of roots) walkEts(root, []).forEach((file) => candidates.add(file));
      for (const entry of collectEntries(project, moduleDir, roots)) {
        if (candidates.has(entry)) entries.add(entry);
      }
    }
    if (candidates.size === 0) {
      return { ...empty, modules: modules.map((dir) => toRel(project, dir)) };
    }
    const inventory = collectBuildInventory(project, modules);
    const reachable = staticReachable(entries);
    const checked = new Set<string>();
    for (const file of candidates) {
      if (inventory.has(file) || reachable.has(file)) checked.add(file);
    }
    const hasInventory = inventory.size > 0;
    const hasReachability = entries.size > 0;
    const method: CoverageMethod = hasInventory && hasReachability
      ? 'build-inventory+static-reachability'
      : hasInventory ? 'build-inventory' : hasReachability ? 'static-reachability' : 'none';
    const uncheckedFiles = [...candidates].filter((file) => !checked.has(file))
      .map((file) => toRel(project, file)).sort();
    return {
      method,
      totalEts: candidates.size,
      checkedEts: checked.size,
      uncheckedFiles,
      checkedFiles: [...checked].map((file) => toRel(project, file)).sort(),
      entries: [...entries].map((file) => toRel(project, file)).sort(),
      modules: modules.map((dir) => toRel(project, dir)),
    };
  } catch {
    return empty;
  }
}
