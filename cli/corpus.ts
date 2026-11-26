#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/golden/corpus.ts（CLI 契约保持不变）。
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, UsageError } from '../src/golden/corpus.ts';
export * from '../src/golden/corpus.ts';

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write('错误：' + message + '\n');
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
}
