#!/usr/bin/env node
/**
 * apk2hap tools —— 工具清单门面：把同包 tools-spec.json 原样打印到 stdout。
 *
 * 用法：
 *   apk2hap tools [--spec|--json] [--help]
 *   源码树：node cli/tools.ts …（参数同上）
 *
 * 为什么有这个子命令：工具清单的唯一真源归本包（<包根>/tools-spec.json）。
 *   - MCP 服务器（cli/mcp-server.ts）直接读同包文件；
 *   - DSH 插件（dsh-apk2hap）走进程边界：spawn `apk2hap tools --spec` 读 stdout，
 *     不 import 本包源码、也不猜目录 —— 发布形态下兄弟目录不一定存在。
 *
 * 行为（对外契约）：
 *   --spec / --json / 不带参数：把清单原文写到 stdout（末尾保证换行），exit 0；
 *   --help, -h：打印本帮助，exit 0；
 *   未知参数：stderr 报错 + 指向 --help，exit 2（不静默忽略）；
 *   清单读不到或 JSON 非法：exit 1（fail-closed，不输出半截清单）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 清单路径按本文件位置推导（同包根），不依赖 cwd。 */
const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_FILE = join(pkgRoot, 'tools-spec.json');

const USAGE = [
  '用法：',
  '  apk2hap tools [--spec|--json] [--help]',
  '  源码树：node cli/tools.ts …（参数同上）',
  '',
  '打印工具清单（' + SPEC_FILE + '）原文：name / cli / description / args / validate。',
  '清单唯一真源随本包走，DSH 插件与 MCP 服务器都从它取，不再猜兄弟包目录。',
  '',
  '参数：',
  '  --spec, --json    打印清单 JSON（缺省行为与 --spec 相同）',
  '  --help, -h        打印本帮助',
].join('\n');

function failUsage(message: string): never {
  console.error('tools: ' + message);
  console.error('用法见：apk2hap tools --help');
  process.exit(2);
}

function main(): void {
  const argv: string[] = process.argv.slice(2);
  for (const token of argv) {
    if (token === '--help' || token === '-h') {
      process.stdout.write(USAGE + '\n');
      process.exit(0);
    }
    if (token === '--spec' || token === '--json') continue;
    failUsage('无法识别的参数：' + token);
  }
  let text: string;
  try {
    text = readFileSync(SPEC_FILE, 'utf8');
  } catch (error) {
    console.error('tools: 工具清单读不到：' + SPEC_FILE + '（' + (error instanceof Error ? error.message : String(error)) + '）');
    process.exit(1);
  }
  // 原样输出：只校验能解析，不改写内容（不重排、不追加字段），末尾缺换行才补一个。
  try {
    JSON.parse(text);
  } catch (error) {
    console.error('tools: 工具清单不是合法 JSON：' + SPEC_FILE + '（' + (error instanceof Error ? error.message : String(error)) + '）');
    process.exit(1);
  }
  process.stdout.write(text.endsWith('\n') ? text : text + '\n');
  process.exit(0);
}

main();
