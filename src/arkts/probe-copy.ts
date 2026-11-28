/**
 * 探针整树拷贝的唯一实现（reachability-probe 与单测共用）。
 *
 * 为什么要 verbatimSymlinks：默认 cpSync 会把符号链接**解引用**成实体副本，
 * 副本里的 importer 因此变成实体文件、importee 仍指向产品树的绝对路径，
 * 在开启 useNormalizedOHMUrl 的工程上表现为「OhmUrl 解析失败」的假阳性。
 * 保持链接原样后，副本内的相对链接仍指向副本内部，结构与产品树一致。
 *
 * 本模块只导出纯函数：不读 argv、不写 stdout、无副作用（除了对 dest 的写入）。
 */
import { cpSync, rmSync } from 'node:fs';
import { sep } from 'node:path';

/** 复制工程时跳过的目录名（构建产物与依赖）。 */
export const COPY_SKIP_NAMES: readonly string[] = ['build', '.hvigor', 'node_modules', 'oh_modules', '.git', '.idea'];

export interface CopyProjectTreeOptions {
  /** 覆盖默认跳过名单（例如 --include-oh-modules 时去掉 oh_modules）。 */
  skipNames?: readonly string[];
}

/** 清空 dest 后递归复制 source；符号链接按原样保留，不解引用、不跟随。 */
export function copyProjectTree(source: string, dest: string, options: CopyProjectTreeOptions = {}): void {
  const skipNames = options.skipNames ?? COPY_SKIP_NAMES;
  rmSync(dest, { recursive: true, force: true });
  cpSync(source, dest, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      const name = src.split(sep).pop() ?? '';
      return !skipNames.includes(name);
    },
  });
}
