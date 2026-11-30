/**
 * 外部语料 / 工具链的便携发现（issue #28）。
 *
 * 背景：案例数据（case.json / prepare.mjs / run.mjs）里曾写死作者机器的绝对检出路径，
 * 别人装上工具后必然找不到，报错还指向一个不存在的目录。
 * 这里统一换成「探测」，顺序由调用方决定（显式 flag → env → 本模块），本模块只做最后一步：
 * 从给定起点逐级向上，按「同一工作根下的兄弟检出」约定查找，命中返回绝对路径，否则返回 null。
 *
 * 约定示例（作者机器与别人把语料放在自己工作根下时都成立）：
 *   <workroot>/legado-with-MD3/.refs
 *   <workroot>/dsh-TUI/src/native-ts/yoga-layout
 * 探测不到就返回 null，由调用方按 SKIP / 可行动报错处理 —— 绝不回落到任何写死的绝对路径。
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** 探测深度：cases/<id>/x.mjs 到工作根只差 3~5 级；6 级足够，又不会跑到无关目录。 */
const MAX_DEPTH = 6;

/** 从 start 向上逐级找 <dir>/<...segments>，命中即返回绝对路径，否则 null。 */
export function findUp(start, segments) {
  let dir = resolve(start);
  for (let i = 0; i < MAX_DEPTH; i += 1) {
    const candidate = join(dir, ...segments);
    if (existsSync(candidate)) return candidate;
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** 上游 refs 根（与 --refs / $ARKTS_PORT_CASE_REFS 同义，仅作最后兜底）。 */
export function findRefs(start) {
  return findUp(start, ['legado-with-MD3', '.refs']);
}

/** legado 检出根（上游 JVM 源码 / .ohos-* 工具链所在）。 */
export function findLegado(start) {
  return findUp(start, ['legado-with-MD3']);
}

/** yoga-layout 源目录（dsh-TUI 里的 index.ts + enums.ts）。 */
export function findYoga(start) {
  return findUp(start, ['dsh-TUI', 'src', 'native-ts', 'yoga-layout']);
}

/** DevEco SDK 的常见位置（与 refs 同一个工作根）。 */
export function findSdk(start) {
  return findUp(start, ['legado-with-MD3', '.ohos-sdk', 'linux']);
}

/** hvigor 的常见位置（DevEco 工程的本地工具目录）。 */
export function findHvigor(start) {
  return findUp(start, ['legado-with-MD3', '.ohos-tools', 'node_modules']);
}
