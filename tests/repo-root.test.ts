/**
 * src/repo-root.ts 的包根识别单测。
 *
 * 覆盖拆分后新出现的形态：插件包（apk2hap-plugin-kit / dsh-apk2hap）只有 package.json + index.js，
 * 既没有 cli/ 也没有 src/，靠 package.json 的 harmonySupportRole 被认成包根；
 * 同时守住旧行为（cli/ 或 src/ 优先、无 package.json 不算、坏 JSON 不抛）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isCodeRootDir } from '../src/repo-root.ts';

const cliRoot = fileURLToPath(new URL('..', import.meta.url));
const projectRoot = fileURLToPath(new URL('../..', import.meta.url));

function fixture(files: Record<string, string>, dirs: string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), 'apk2hap-coderoot-'));
  for (const dir of dirs) mkdirSync(join(root, dir), { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
}

test('有 cli/ 或 src/ 时是包根（旧行为不变）', () => {
  const withCli = fixture({ 'package.json': '{"name":"a"}' }, ['cli']);
  const withSrc = fixture({ 'package.json': '{"name":"a"}' }, ['src']);
  try {
    assert.equal(isCodeRootDir(withCli), true);
    assert.equal(isCodeRootDir(withSrc), true);
  } finally {
    rmSync(withCli, { recursive: true, force: true });
    rmSync(withSrc, { recursive: true, force: true });
  }
});

test('只有 package.json（无 cli/src）不是包根', () => {
  const dir = fixture({ 'package.json': '{"name":"a"}' });
  try {
    assert.equal(isCodeRootDir(dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('package.json 声明 harmonySupportRole 即认作包根（插件包形态）', () => {
  const dir = fixture({ 'package.json': '{"name":"kit","harmonySupportRole":"plugin-kit"}', 'index.js': 'export {}' });
  try {
    assert.equal(isCodeRootDir(dir), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('标记为空串/非字符串/坏 JSON 都不算包根，也不抛', () => {
  const empty = fixture({ 'package.json': '{"harmonySupportRole":""}' });
  const wrongType = fixture({ 'package.json': '{"harmonySupportRole":42}' });
  const broken = fixture({ 'package.json': '{oops' });
  const notObject = fixture({ 'package.json': '[]' });
  try {
    for (const dir of [empty, wrongType, broken, notObject]) assert.equal(isCodeRootDir(dir), false);
  } finally {
    for (const dir of [empty, wrongType, broken, notObject]) rmSync(dir, { recursive: true, force: true });
  }
});

test('没有 package.json 时，即使有 cli/ 也不是包根', () => {
  const dir = fixture({}, ['cli']);
  try {
    assert.equal(isCodeRootDir(dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('真实仓库：三个包根都被认出，项目根与 docs 不是', () => {
  assert.equal(isCodeRootDir(cliRoot), true, 'apk2hap-cli：有 cli/ 与 src/');
  assert.equal(isCodeRootDir(join(projectRoot, 'apk2hap-plugin-kit')), true, 'apk2hap-plugin-kit：只有 src/ + 标记');
  assert.equal(isCodeRootDir(join(projectRoot, 'dsh-apk2hap')), true, 'dsh-apk2hap：无 cli//src/，只有标记');
  assert.equal(isCodeRootDir(projectRoot), false, '项目根只是容器，不是包根');
  assert.equal(isCodeRootDir(join(projectRoot, 'docs')), false);
});
