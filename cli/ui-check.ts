#!/usr/bin/env node
// 设备 UI 核查：dumpLayout 组件树 + 截图非全黑 + 动作前后 diff + hilog 稳定性，fail-closed 出报告。
import { isMain } from '../src/cli-main.ts';
import { main } from '../src/device/ui-check.ts';
export * from '../src/device/ui-check.ts';

const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  main();
}
