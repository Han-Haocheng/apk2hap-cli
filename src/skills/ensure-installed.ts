/**
 * 惰性技能补装：给分发器用的一次性检查。
 *
 * 为什么需要：npm 12 起默认拦 install scripts，`postinstall` 在用户机器上可能根本没执行，
 * 只靠钩子时「安装时技能落到技能目录」这条需求不成立。所以分发器每次启动都查一次标记，
 * 缺标记或版本不同就静默整拷一次（复用 install-skills 的安装逻辑，不复制一份）。
 *
 * 该模块只做判定与调用，不写 stdout；异常吞成 error 结果，由调用方按 APK2HAP_SKILLS_DEBUG 决定是否出声。
 */
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { installSkills, readInstallMarker, resolveSkillsTarget, SKIP_ENV } from './install-skills.ts';

export type EnsureStatus = 'installed' | 'up-to-date' | 'skipped' | 'error';

export interface EnsureResult {
  status: EnsureStatus;
  /** 当前包版本（与标记里的 version 比对用）。 */
  version: string;
  /** 实际技能目录；跳过/失败时为 null。 */
  targetDir: string | null;
  /** 跳过或失败的原因（成功时为 null）。 */
  message: string | null;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** 源码树是 <pkgRoot>/skills；安装形态分发器在 dist/bin，包根是其上一级。 */
function locateSource(pkgRoot: string): string | null {
  for (const root of [pkgRoot, dirname(pkgRoot)]) {
    const candidate = join(root, 'skills', 'apk2hap');
    if (isDirectory(candidate)) return candidate;
  }
  return null;
}

/**
 * 判定 + 必要时安装。语义：
 * - `APK2HAP_SKIP_SKILL_INSTALL=1` → skipped，绝不碰盘；
 * - 标记存在且 version 与当前包一致 → up-to-date，不碰盘；
 * - 否则整拷覆盖（install-skills 内部先删 <target>/apk2hap）。
 */
export function ensureSkillsInstalled(options: {
  pkgRoot: string;
  version: string;
  env?: Record<string, string | undefined>;
  home?: string;
}): EnsureResult {
  const env = options.env ?? {};
  const skipped = (message: string): EnsureResult => ({ status: 'skipped', version: options.version, targetDir: null, message });
  try {
    if (env[SKIP_ENV] === '1') return skipped('APK2HAP_SKIP_SKILL_INSTALL=1');
    const home = options.home !== undefined && options.home !== '' ? options.home : (env.HOME ?? homedir());
    if (home === '') return skipped('拿不到 home');
    const sourceDir = locateSource(options.pkgRoot);
    if (sourceDir === null) return skipped('包里没有 skills/apk2hap');
    const target = resolveSkillsTarget({ home, env });
    const marker = readInstallMarker(target.dir);
    if (marker !== null && marker.version === options.version) {
      return { status: 'up-to-date', version: options.version, targetDir: join(target.dir, 'apk2hap'), message: null };
    }
    installSkills({ sourceDir, target: target.dir, version: options.version });
    return { status: 'installed', version: options.version, targetDir: join(target.dir, 'apk2hap'), message: null };
  } catch (error) {
    return {
      status: 'error',
      version: options.version,
      targetDir: null,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
