#!/usr/bin/env node
/**
 * cases/_shared/tool-script.mjs —— 案例脚本解析「工具 CLI 入口」（源码树与安装形态统一）。
 *
 * 为什么放在 cases/ 下：npm 包的 files 只发 dist/ 与 cases/（外加 rules/templates/adapters/skills），
 * 不带 cli/、src/ 与 scripts/。案例脚本（各 case 目录下的 run.mjs）在安装形态里必须解析到
 * dist/cli/<name>.js，否则子进程直接 MODULE_NOT_FOUND——cli/case.ts 的 resolveToolScript 只覆盖
 * 它自己 spawn 的 argv，管不到案例脚本内部再 spawn 的 cli 路径。
 *
 * 契约：
 *   - 候选顺序：<root>/cli/<name>.ts → <root>/dist/cli/<name>.js（源码树命中源码，安装形态命中 dist）；
 *   - 都不存在则 fail-closed 抛错，报文列出两个候选并提示「安装形态只发 dist/」；
 *   - 纯函数、零依赖（只用 node:fs / node:path），root 缺省从本文件位置上溯两级 = 包根。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 包根：cases/_shared/ 上溯两级。调用方也可显式传 root。 */
export const packageRoot = fileURLToPath(new URL('../../', import.meta.url));

/** 工具 CLI 的两个候选路径，顺序即优先级。 */
export function cliCandidates(name, root = packageRoot) {
  return [join(root, 'cli', name + '.ts'), join(root, 'dist', 'cli', name + '.js')];
}

/** 解析工具 CLI 脚本：源码树命中 cli/<name>.ts，安装形态命中 dist/cli/<name>.js。 */
export function cliScript(name, root = packageRoot) {
  const candidates = cliCandidates(name, root);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    'tool-script: 找不到工具 CLI ' + name + '；已尝试：' + candidates.join(' → ') +
      '；npm 安装形态只发 dist/（不含 cli/ 与 src/），说明 dist 产物缺失或不完整，' +
      '请重装该包，或在源码树里先跑 npm run build:dist',
  );
}
