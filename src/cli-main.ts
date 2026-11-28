/**
 * 入口判定：argv[1] 与模块自身 URL 两侧都先 realpath 再比较。
 *
 * 原写法 `resolve(argv[1]) === fileURLToPath(import.meta.url)` 在经软链调用时必然为 false：
 * import.meta.url 已经是 realpath，而 argv[1] 保留软链路径，于是 main() 不执行，
 * 表现为 rc=0、stdout 全空（静默不工作）。
 *
 * 两侧各自 try/catch：任何一侧解析失败（文件不存在、无权限、不是 file: URL、argv[1] 缺失）
 * 一律按「不相等」处理 —— 宁可判成非入口，也不从判定函数里抛。
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** argv[1] 侧：缺失、空串、相对路径、不存在，任一失败返回 null。 */
function entryRealPath(argv1: string | undefined): string | null {
  if (typeof argv1 !== 'string' || argv1.length === 0) return null;
  try {
    return realpathSync(resolve(argv1));
  } catch {
    return null;
  }
}

/** metaUrl 侧：不是合法 file: URL 或路径不可 realpath，均返回 null。 */
function selfRealPath(metaUrl: string): string | null {
  if (typeof metaUrl !== 'string' || metaUrl.length === 0) return null;
  try {
    return realpathSync(fileURLToPath(metaUrl));
  } catch {
    return null;
  }
}

/**
 * 当前模块是否被当作脚本入口直接执行（含经软链调用）。
 * @param metaUrl 调用方传 `import.meta.url`。
 */
export function isMain(metaUrl: string): boolean {
  const entry = entryRealPath(process.argv[1]);
  if (entry === null) return false;
  const self = selfRealPath(metaUrl);
  if (self === null) return false;
  return entry === self;
}
