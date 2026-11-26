#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/closure/extract-closure.ts（CLI 契约保持不变）。
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/closure/extract-closure.ts';
export * from '../src/closure/extract-closure.ts';
const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main();
}
