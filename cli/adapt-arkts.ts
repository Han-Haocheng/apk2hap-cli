#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/adapters/adapt-arkts.ts（CLI 契约保持不变）。
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/adapters/adapt-arkts.ts';
export * from '../src/adapters/adapt-arkts.ts';
const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exitCode = main();
}
