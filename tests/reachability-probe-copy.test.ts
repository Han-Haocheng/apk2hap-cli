import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COPY_SKIP_NAMES, copyProjectTree } from '../src/arkts/probe-copy.ts';

function makeSource(): string {
  const root = mkdtempSync(join(tmpdir(), 'pc-src-'));
  mkdirSync(join(root, 'entry', 'src'), { recursive: true });
  writeFileSync(join(root, 'entry', 'src', 'Index.ets'), 'export const a = 1;\n');
  mkdirSync(join(root, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  symlinkSync(join('entry', 'src', 'Index.ets'), join(root, 'Linked.ets'));
  symlinkSync(join('entry', 'src'), join(root, 'LinkedDir'));
  return root;
}

test('copyProjectTree：符号链接按原样保留（不解引用）', () => {
  const source = makeSource();
  const dest = join(mkdtempSync(join(tmpdir(), 'pc-dst-')), 'copy');
  try {
    copyProjectTree(source, dest);
    assert.ok(existsSync(join(dest, 'entry', 'src', 'Index.ets')), '实体文件应被复制');
    const link = lstatSync(join(dest, 'Linked.ets'));
    assert.equal(link.isSymbolicLink(), true, '文件符号链接必须仍是符号链接');
    assert.equal(readlinkSync(join(dest, 'Linked.ets')), join('entry', 'src', 'Index.ets'), '链接目标应原样保留');
    const dirLink = lstatSync(join(dest, 'LinkedDir'));
    assert.equal(dirLink.isSymbolicLink(), true, '目录符号链接也必须保留');
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(join(dest, '..'), { recursive: true, force: true });
  }
});

test('copyProjectTree：默认跳过构建产物与依赖', () => {
  const source = makeSource();
  const dest = join(mkdtempSync(join(tmpdir(), 'pc-dst2-')), 'copy');
  try {
    copyProjectTree(source, dest);
    assert.equal(existsSync(join(dest, 'node_modules')), false, 'node_modules 不应被复制');
    assert.ok(COPY_SKIP_NAMES.includes('node_modules'));
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(join(dest, '..'), { recursive: true, force: true });
  }
});

test('copyProjectTree：skipNames 可覆盖（--include-oh-modules）', () => {
  const source = mkdtempSync(join(tmpdir(), 'pc-src3-'));
  const dest = join(mkdtempSync(join(tmpdir(), 'pc-dst3-')), 'copy');
  try {
    mkdirSync(join(source, 'oh_modules', 'x'), { recursive: true });
    writeFileSync(join(source, 'oh_modules', 'x', 'a.ets'), 'export {};\n');
    copyProjectTree(source, dest, { skipNames: COPY_SKIP_NAMES.filter((n) => n !== 'oh_modules') });
    assert.ok(existsSync(join(dest, 'oh_modules', 'x', 'a.ets')), '覆盖名单后 oh_modules 应被复制');
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(join(dest, '..'), { recursive: true, force: true });
  }
});
