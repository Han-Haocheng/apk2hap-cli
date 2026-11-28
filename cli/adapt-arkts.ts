#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/adapters/adapt-arkts.ts（CLI 契约保持不变）。
import { isMain } from '../src/cli-main.ts';
import { main } from '../src/adapters/adapt-arkts.ts';
export * from '../src/adapters/adapt-arkts.ts';
const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  process.exitCode = main();
}
