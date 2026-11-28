#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/inventory/triage-boundary.ts（CLI 契约保持不变）。
import { isMain } from '../src/cli-main.ts';
import { main } from '../src/inventory/triage-boundary.ts';
export * from '../src/inventory/triage-boundary.ts';
const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
