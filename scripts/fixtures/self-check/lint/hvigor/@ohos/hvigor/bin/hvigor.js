#!/usr/bin/env node
/**
 * 假 hvigor（self-check 夹具）：只把 SELF_CHECK_LINT_LOG 指向的日志原样打到 stdout。
 *
 * 用法：SELF_CHECK_LINT_LOG=<log> node hvigor.js（由 cli/lint-arkts.ts 以子进程方式调用）
 * 退出码：0 = 日志已打印；2 = 未提供 SELF_CHECK_LINT_LOG
 */
import { readFileSync } from 'node:fs';

const logPath = process.env.SELF_CHECK_LINT_LOG;
if (logPath === undefined || logPath === '') {
  console.error('假 hvigor：缺少 SELF_CHECK_LINT_LOG');
  process.exit(2);
}
try {
  process.stdout.write(readFileSync(logPath, 'utf8'));
} catch (error) {
  console.error('假 hvigor：无法读取日志 ' + logPath + '：' + String(error));
  process.exit(2);
}
process.exit(0);
