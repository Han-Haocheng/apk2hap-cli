import test from 'node:test';
import assert from 'node:assert/strict';
import * as codes from '../src/exit-codes.ts';

/**
 * 退出码数值契约。src/exit-codes.ts 是单一真源，判定语义见
 * docs/contracts/gate-exit-codes.md。改动任一码的数值 = 契约变更：
 * 先改契约与本表，再改实现；只改实现不改本表必须让本文件变红。
 */

/** 全量导出与数值的钉死表（导出集合变化必须同步本表，第一条断言会拦）。 */
const EXPECTED: Record<string, number> = {
  EXIT_OK: 0,
  EXIT_PASS: 0,
  EXIT_FAIL: 1,
  EXIT_READ: 1,
  EXIT_MISMATCH: 1,
  EXIT_DIFF: 1,
  EXIT_ERROR: 1,
  EXIT_TRANSFORM: 1,
  EXIT_RUNTIME: 1,
  EXIT_USAGE: 2,
  EXIT_UNJUDGEABLE: 2,
  EXIT_RESIDUAL: 3,
  EXIT_UNSTABLE: 3,
  EXIT_NEEDS_REVIEW: 3,
  EXIT_NOT_READY: 3,
  EXIT_HARNESS: 4,
  EXIT_STACK_EXTERNAL: 5,
  EXIT_EXTERNAL: 5,
  EXIT_STACK_TERMINAL: 6,
  EXIT_TERMINAL: 6,
};

const exported = codes as unknown as Record<string, number>;

/** 取某个数值对应的全部导出名（升序），用于断言语义归属而不是逐个名字点抄。 */
function namesWith(value: number): string[] {
  return Object.keys(exported)
    .filter((name) => exported[name] === value)
    .sort();
}

test('导出集合与数值：每个常量都等于契约表里的值', () => {
  assert.deepEqual(
    Object.keys(exported).sort(),
    Object.keys(EXPECTED).sort(),
    '导出集合变化必须同步本契约表',
  );
  for (const [name, value] of Object.entries(EXPECTED)) {
    assert.equal(
      exported[name],
      value,
      name + ' 的数值被改成 ' + String(exported[name]) + '，契约要求 ' + String(value),
    );
  }
});

test('3 只给四个工具特定结果，且是四个不同的常量名', () => {
  assert.deepEqual(namesWith(3), [
    'EXIT_NEEDS_REVIEW',
    'EXIT_NOT_READY',
    'EXIT_RESIDUAL',
    'EXIT_UNSTABLE',
  ]);
});

test('4 独属 gen-golden（EXIT_HARNESS），5/6 只属栈判定', () => {
  assert.deepEqual(namesWith(4), ['EXIT_HARNESS']);
  assert.deepEqual(namesWith(5), ['EXIT_EXTERNAL', 'EXIT_STACK_EXTERNAL']);
  assert.deepEqual(namesWith(6), ['EXIT_STACK_TERMINAL', 'EXIT_TERMINAL']);
});

test('所有导出都是 0..6 的整数', () => {
  for (const [name, value] of Object.entries(exported)) {
    assert.equal(Number.isInteger(value), true, name + ' 必须是整数');
    assert.ok(value >= 0 && value <= 6, name + ' 落在 0..6 之外：' + String(value));
  }
});
