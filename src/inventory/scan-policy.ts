#!/usr/bin/env node
/**
 * scan-policy —— 三个扫描入口（detect-stack / analyze-coupling / triage-boundary /
 * assess-conversion）共用的「是否跳过」判定，避免同一事实多处存。
 *
 * 规则顺序（契约 stack-input 2.6 / Lead 2026-11-22 共享扫描策略）：
 *   a. 隐藏目录（'.' 开头；根不适用）一律跳过；
 *   b. 默认 deny 段：.git .gradle .worktrees .refs out build dist coverage node_modules
 *      vendor third_party Pods（vendor/third_party/Pods 可被 includeVendor 放宽，hidden 永不放宽）；
 *   c. .gitignore（含 '!' 取反；详见 gitignore.ts）；
 *   d. 调用方追加的 include/exclude scope（analyze 的 --include/--exclude 走这一层）。
 *
 * 注意：detect-stack 既有 excluded 的 reason 必须保持逐项不变，因此显式 deny 段
 * （.refs/.gradle/vendor/...）先于隐藏判定，只有非显式段的点目录才记 'deny-segment:hidden'。
 */
import type { GitignoreMatcher } from './gitignore.ts';

export const DENY_SEGMENTS = new Set([
  // 注意：'.git' 不列入显式 deny 段——它在引入 gitignore 前是 hidden（reason=deny-segment:hidden），
  // 为保持既有 excluded 逐项不变，仍由隐藏目录规则处理。
  '.gradle',
  '.worktrees',
  '.refs',
  'out',
  'build',
  'dist',
  'coverage',
  'node_modules',
  'vendor',
  'third_party',
  'Pods',
]);

export const VENDOR_SEGMENTS = new Set(['vendor', 'third_party', 'Pods']);

export type SkipLayer = 'hidden' | 'deny' | 'gitignore' | 'scope';

export interface SkipDecision {
  layer: SkipLayer;
  /** 写入 scope.excluded[].reason：deny-segment:<seg> 或 gitignore:<pattern> */
  reason: string;
  /** layer=gitignore 时的原始模式串 */
  pattern?: string;
  /** layer=hidden/deny 时的目录段名 */
  segment?: string;
}

export interface ScanPolicyOptions {
  /** detect-stack --include-vendor：只放宽 vendor/third_party/Pods */
  includeVendor?: boolean;
  /** 增量 .gitignore 匹配器（调用方在下降过程中按目录 addFile） */
  gitignore?: GitignoreMatcher | null;
  /** 调用方追加的排除路径（相对扫描根；analyze 的 --exclude） */
  exclude?: string[];
  /** 调用方专属的额外 deny 段（如 analyze 的 test/androidTest/ohosTest/__tests__） */
  extraDenySegments?: string[];
}

/** 目录段相对 deny 判定：返回 reason 或 null（layer 由调用处区分 hidden/deny）。 */
function denySegmentReason(name: string, opts: ScanPolicyOptions): SkipDecision | null {
  if (VENDOR_SEGMENTS.has(name)) {
    if (opts.includeVendor === true) return null;
    return { layer: 'deny', reason: 'deny-segment:' + name, segment: name };
  }
  if (DENY_SEGMENTS.has(name)) return { layer: 'deny', reason: 'deny-segment:' + name, segment: name };
  if (opts.extraDenySegments !== undefined && opts.extraDenySegments.includes(name)) {
    return { layer: 'deny', reason: 'deny-segment:' + name, segment: name };
  }
  return null;
}

function isExcludedRel(relPath: string, exclude: string[] | undefined): boolean {
  if (exclude === undefined || exclude.length === 0) return false;
  return exclude.some((ex) => relPath === ex || relPath.startsWith(ex + '/'));
}

/** 目录是否跳过。顺序：显式 deny 段 → 隐藏 → .gitignore → 调用方 exclude。 */
export function shouldSkipDir(relPath: string, name: string, opts: ScanPolicyOptions): SkipDecision | null {
  const deny = denySegmentReason(name, opts);
  if (deny !== null) return deny;
  if (name.startsWith('.')) return { layer: 'hidden', reason: 'deny-segment:hidden', segment: name };
  if (opts.gitignore !== undefined && opts.gitignore !== null) {
    const hit = opts.gitignore.isIgnored(relPath, true);
    if (hit !== null) return { layer: 'gitignore', reason: 'gitignore:' + hit.raw, pattern: hit.raw };
  }
  if (isExcludedRel(relPath, opts.exclude)) return { layer: 'scope', reason: 'scope-exclude' };
  return null;
}

/** 文件是否跳过：隐藏/deny 不作用于文件（保持 detect-stack 既有文件计数口径），只看 .gitignore 与调用方 exclude。 */
export function shouldSkipFile(relPath: string, opts: ScanPolicyOptions): SkipDecision | null {
  if (opts.gitignore !== undefined && opts.gitignore !== null) {
    const hit = opts.gitignore.isIgnored(relPath, false);
    if (hit !== null) return { layer: 'gitignore', reason: 'gitignore:' + hit.raw, pattern: hit.raw };
  }
  if (isExcludedRel(relPath, opts.exclude)) return { layer: 'scope', reason: 'scope-exclude' };
  return null;
}

/** 按层计数（triage-boundary 的 skippedByPolicy 用；也可供其它入口上报）。 */
export class PolicyStats {
  hidden = 0;
  deny = 0;
  gitignore = 0;
  scope = 0;

  mark(decision: SkipDecision | null): void {
    if (decision === null) return;
    if (decision.layer === 'hidden') this.hidden += 1;
    else if (decision.layer === 'deny') this.deny += 1;
    else if (decision.layer === 'gitignore') this.gitignore += 1;
    else this.scope += 1;
  }

  get total(): number {
    return this.hidden + this.deny + this.gitignore + this.scope;
  }

  toJSON(): { hidden: number; deny: number; gitignore: number; scope: number; total: number } {
    return { hidden: this.hidden, deny: this.deny, gitignore: this.gitignore, scope: this.scope, total: this.total };
  }
}
