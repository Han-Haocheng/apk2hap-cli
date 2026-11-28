#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/closure/extract-closure.ts（CLI 契约保持不变）。
import { isMain } from '../src/cli-main.ts';
import { main } from '../src/closure/extract-closure.ts';
export * from '../src/closure/extract-closure.ts';
const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  main();
}
