#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/closure/pack-context.ts（CLI 契约保持不变）。
import { isMain } from '../src/cli-main.ts';
import { main } from '../src/closure/pack-context.ts';
export * from '../src/closure/pack-context.ts';
const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  main();
}
