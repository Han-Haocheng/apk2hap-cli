/**
 * 构建标识读取：build-info.json 是「这一份产物由哪次构建产出」的唯一真源
 * （scripts/build-dist.mjs 写出；bin/apk2hap.mjs 与 doctor 都只读它，不改写）。
 *
 * 为什么不能只看 gitSha（issue #35）：它只是构建机上 HEAD 的短 sha。若构建时 HEAD 是本地或
 * 未推送提交（或合流时被 squash 改写），这个 sha 在仓历史里就查无此提交。所以构建时把另外三个
 * 事实一起记下来——gitBranch / commitDate / pushed（pushed=false 明确表示「不在任何远端分支上」）——
 * 使用者离线也能判定「这份包是哪个提交、脏不脏、能不能对到上游」。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface BuildInfo {
  name: string;
  version: string;
  gitSha: string;
  dirty: boolean;
  gitBranch: string | null;
  commitDate: string | null;
  pushed: boolean | null;
}

/** 构建标识来源：dist = 读到了构建产物；source = 源码树直跑（未构建）。 */
export type BuildSource = 'dist' | 'source';

export interface BuildReport extends BuildInfo {
  /** 构建标识所在目录：dist 形态是包根，源码树是 <pkg>/dist。 */
  prefix: string;
  source: BuildSource;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 版本号：package.json 优先；安装形态的 dist 里没有 package.json，退到构建标识，再兜底 0.0.0。 */
function versionOf(pkgRoot: string, info: BuildInfo | null): string {
  const file = join(pkgRoot, 'package.json');
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown };
      const version = asString(parsed.version).trim();
      if (version !== '') return version;
    } catch {
      // 元数据坏掉不影响版本输出，继续往下兜底
    }
  }
  if (info !== null && info.version.trim() !== '') return info.version.trim();
  return '0.0.0';
}

/**
 * 读 build-info.json：两处布局都认 —— 源码树 <pkgRoot>/dist/build-info.json、
 * dist 形态 <pkgRoot>/build-info.json（dist/bin 的上一级就是 dist）。读不到返回 null。
 */
export function readBuildInfo(pkgRoot: string): { info: BuildInfo; prefix: string } | null {
  for (const dir of [pkgRoot, join(pkgRoot, 'dist')]) {
    const file = join(dir, 'build-info.json');
    if (!existsSync(file)) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      continue;
    }
    const sha = asString(parsed.gitSha).trim();
    const branch = asString(parsed.gitBranch);
    const date = asString(parsed.commitDate);
    return {
      prefix: dir,
      info: {
        name: asString(parsed.name),
        version: asString(parsed.version),
        gitSha: sha === '' ? 'unknown' : sha,
        dirty: parsed.dirty === true,
        gitBranch: branch === '' ? null : branch,
        commitDate: date === '' ? null : date,
        pushed: typeof parsed.pushed === 'boolean' ? parsed.pushed : null,
      },
    };
  }
  return null;
}

/**
 * doctor 与 --version --json 共用的构建段。源码树未构建时字段也齐全（source='source'、
 * gitSha='unknown'、其余对账字段 null），调用方不必再判空。
 */
export function describeBuild(pkgRoot: string): BuildReport {
  const found = readBuildInfo(pkgRoot);
  if (found === null) {
    return {
      name: 'apk2hap-cli',
      version: versionOf(pkgRoot, null),
      prefix: pkgRoot,
      source: 'source',
      gitSha: 'unknown',
      dirty: false,
      gitBranch: null,
      commitDate: null,
      pushed: null,
    };
  }
  const name = found.info.name.trim() === '' ? 'apk2hap-cli' : found.info.name.trim();
  return {
    ...found.info,
    name,
    version: versionOf(pkgRoot, found.info),
    prefix: found.prefix,
    source: 'dist',
  };
}
