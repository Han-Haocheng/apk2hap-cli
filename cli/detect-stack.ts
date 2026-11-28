#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/inventory/detect-stack.ts（CLI 契约保持不变）。
import { isMain } from '../src/cli-main.ts';
import { main } from '../src/inventory/detect-stack.ts';
export * from '../src/inventory/detect-stack.ts';

const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  main();
}
