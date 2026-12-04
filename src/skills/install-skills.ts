/**
 * 安装期技能落盘：把随包发布的 skills/apk2hap 放到 agent 技能目录。
 *
 * 位置规则（用户口径，不得改）：
 *   1) APK2HAP_SKILLS_DIR 显式覆盖（支持 ~ 展开）；
 *   2) 若 <home>/cc-switch/skills 存在，用它；
 *   3) 否则 <home>/.agents/skills。
 *
 * 纯逻辑 + 零依赖：只用 node 内置模块，home/env 全部由调用方注入（单测不碰真实 ~）。
 * 幂等：每次先删 <target>/apk2hap 再整目录拷贝，升级不残留旧文件。
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SKILL_NAME = 'apk2hap';
export const MARKER_FILE = '.install.json';
/** 显式跳过开关：npm 生命周期里置 1 即完全不碰盘（pack-install-check / CI 自检用）。 */
export const SKIP_ENV = 'APK2HAP_SKIP_SKILL_INSTALL';
/** 显式位置覆盖（支持 ~）。 */
export const DIR_ENV = 'APK2HAP_SKILLS_DIR';

export interface SkillsTarget {
  /** 技能根目录（其下放 apk2hap/）。 */
  dir: string;
  /** <dir>/apk2hap。 */
  skillDir: string;
  /** 命中哪条规则：env > cc-switch > default。 */
  reason: 'env' | 'cc-switch' | 'default';
  /** base 目录。 */
  configured: string | null;
}

export interface InstallMarker {
  package: 'apk2hap';
  version: string;
  installedAt: string;
  sourceDir: string;
}

export interface InstallReport {
  package: 'apk2hap';
  version: string;
  sourceDir: string;
  /** <target>。 */
  skillsRoot: string;
  /** <target>/apk2hap。 */
  targetDir: string;
  installed: boolean;
  dryRun: boolean;
  removedPrevious: boolean;
  files: number;
  marker: InstallMarker;
}

export interface InstallOutcome {
  skipped: boolean;
  skipReason: 'skip-env' | 'no-source' | null;
  sourceDir: string;
  target: SkillsTarget | null;
  report: InstallReport | null;
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** 只展开开头的 ~ 或 ~/：~user 这种交给调用方自己处理（不做猜测）。 */
export function expandHome(value: string, home: string): string {
  if (value === '~') return home;
  if (value.startsWith('~/')) return join(home, value.slice(2));
  return value;
}

/** 优先级：APK2HAP_SKILLS_DIR > 已存在的 <home>/cc-switch/skills > <home>/.agents/skills。 */
export function resolveSkillsTarget(input: { home: string; env?: Record<string, string | undefined> }): SkillsTarget {
  const env = input.env ?? {};
  const configured = (env[DIR_ENV] ?? '').trim();
  if (configured !== '') {
    const dir = expandHome(configured, input.home);
    return { dir, skillDir: join(dir, SKILL_NAME), reason: 'env', configured };
  }
  const ccSwitch = join(input.home, 'cc-switch', 'skills');
  if (isDirectory(ccSwitch)) {
    return { dir: ccSwitch, skillDir: join(ccSwitch, SKILL_NAME), reason: 'cc-switch', configured: null };
  }
  const fallback = join(input.home, '.agents', 'skills');
  return { dir: fallback, skillDir: join(fallback, SKILL_NAME), reason: 'default', configured: null };
}

/** 递归数文件（dryRun 报告用，不落盘）。 */
function countFiles(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    total += entry.isDirectory() ? countFiles(join(dir, entry.name)) : 1;
  }
  return total;
}

/** 递归拷目录；返回拷贝的文件数。 */
function copyTree(source: string, dest: string): number {
  mkdirSync(dest, { recursive: true });
  let total = 0;
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) total += copyTree(from, to);
    else {
      copyFileSync(from, to);
      total += 1;
    }
  }
  return total;
}

/**
 * 装一份技能到 <target>/apk2hap：先删旧目录再整拷（升级不残留），最后写 .install.json。
 * dryRun 只统计与算 marker，不碰盘。
 */
export function installSkills(options: {
  sourceDir: string;
  target: string;
  version: string;
  dryRun?: boolean;
  now?: () => Date;
}): InstallReport {
  if (!isDirectory(options.sourceDir)) throw new Error('技能源目录不存在：' + options.sourceDir);
  const dryRun = options.dryRun === true;
  const targetDir = join(options.target, SKILL_NAME);
  const removedPrevious = isDirectory(targetDir);
  const marker: InstallMarker = {
    package: 'apk2hap',
    version: options.version,
    installedAt: (options.now ?? (() => new Date()))().toISOString(),
    sourceDir: options.sourceDir,
  };
  let files = 0;
  if (dryRun) {
    files = countFiles(options.sourceDir);
  } else {
    // 先删整个技能目录再整拷：升级不残留旧版本的文件（removedPrevious 记录删之前是否存在）
    rmSync(targetDir, { recursive: true, force: true });
    files = copyTree(options.sourceDir, targetDir);
  }
  if (!dryRun) {
    writeFileSync(join(targetDir, MARKER_FILE), JSON.stringify(marker, null, 2) + '\n', 'utf8');
  }
  return {
    package: 'apk2hap',
    version: options.version,
    sourceDir: options.sourceDir,
    skillsRoot: options.target,
    targetDir,
    installed: !dryRun,
    dryRun,
    removedPrevious,
    files,
    marker,
  };
}

function readVersion(pkgRoot: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * postinstall 口径：source 缺失或 SKIP_ENV=1 时安静跳过（调用方 exit 0），绝不抛错。
 * 版本取 <pkgRoot>/package.json（装出来的包里就在包根）。
 */
export function installSkillsFromPackage(options: {
  pkgRoot: string;
  home: string;
  env?: Record<string, string | undefined>;
  dryRun?: boolean;
  now?: () => Date;
}): InstallOutcome {
  const env = options.env ?? {};
  const sourceDir = join(options.pkgRoot, 'skills', SKILL_NAME);
  if (env[SKIP_ENV] === '1') return { skipped: true, skipReason: 'skip-env', sourceDir, target: null, report: null };
  if (!isDirectory(sourceDir)) return { skipped: true, skipReason: 'no-source', sourceDir, target: null, report: null };
  const target = resolveSkillsTarget({ home: options.home, env });
  const report = installSkills({
    sourceDir,
    target: target.dir,
    version: readVersion(options.pkgRoot),
    dryRun: options.dryRun === true,
    now: options.now,
  });
  return { skipped: false, skipReason: null, sourceDir, target, report };
}

/** 状态查询：读 <target>/apk2hap/.install.json；缺失或坏掉都返回 null（不抛）。 */
export function readInstallMarker(target: string): InstallMarker | null {
  try {
    const parsed = JSON.parse(readFileSync(join(target, SKILL_NAME, MARKER_FILE), 'utf8')) as Partial<InstallMarker> | null;
    if (parsed === null || typeof parsed !== 'object') return null;
    if (parsed.package !== 'apk2hap') return null;
    return {
      package: 'apk2hap',
      version: typeof parsed.version === 'string' ? parsed.version : '',
      installedAt: typeof parsed.installedAt === 'string' ? parsed.installedAt : '',
      sourceDir: typeof parsed.sourceDir === 'string' ? parsed.sourceDir : '',
    };
  } catch {
    return null;
  }
}
