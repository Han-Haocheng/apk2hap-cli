#!/usr/bin/env node
// 兼容 wrapper：实现位于 src/transcription/transcribe-pack.ts（CLI 契约保持不变）。
import { isMain } from '../src/cli-main.ts';
import { main } from '../src/transcription/transcribe-pack.ts';
export * from '../src/transcription/transcribe-pack.ts';
const invokedDirectly = isMain(import.meta.url);
if (invokedDirectly) {
  main();
}
