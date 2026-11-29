#!/usr/bin/env node
/**
 * tests/cli-help-form.test.ts —— 帮助文本形态反回退（卡 T-20261129110355）。
 *
 * 契约：用户从 apk2hap 入口进来，--help 的用法必须写 apk2hap <cmd>；
 * 源码树形态（node cli/<cmd>.ts）只允许出现在单独一行「源码树：…（参数同上）」里。
 *
 * 对 bin/apk2hap.mjs --list 返回的全部子命令逐个跑 --help，断言：
 *   (a) 退出码 0 且输出非空；
 *   (b) 输出包含 `apk2hap <name>`；
 *   (c) 除源码树说明行外，不得出现 `node cli/<name>.ts`。
 * 失败时打印实际命令与输出首行原文。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = resolve(PKG_ROOT, 'bin/apk2hap.mjs')

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd: PKG_ROOT, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function firstLineOf(output: string): string {
  const line = output.split('\n').find((row) => row.trim() !== '')
  return line === undefined ? '<空输出>' : line.trim()
}

const listed = run(['--list'])
const commands = JSON.parse(listed.stdout) as { name: string; file: string }[]

test('--list 返回 34 个子命令，且全部由 cli/*.ts 承载', () => {
  assert.equal(listed.status, 0, 'bin/apk2hap.mjs --list 退出码 ' + listed.status + '：' + listed.stderr.trim())
  assert.equal(commands.length, 34, '--list 子命令数应为 34，实际 ' + commands.length)
  for (const command of commands) {
    assert.match(command.file, /^cli\/[^/]+\.ts$/, command.name + ' 的 file 字段不是 cli/*.ts：' + command.file)
  }
})

for (const { name } of commands) {
  test(name + ' --help：用法写 apk2hap ' + name + '，源码树写法只出现在说明行', () => {
    const help = run([name, '--help'])
    const command = 'node bin/apk2hap.mjs ' + name + ' --help'
    const output = help.stdout + help.stderr
    const firstLine = firstLineOf(output)

    // (a) 退出码 0 且输出非空
    assert.equal(help.status, 0, command + ' 退出码 ' + help.status + '\n首行：' + firstLine + '\nstderr：' + help.stderr.trim())
    assert.notEqual(output.trim(), '', command + ' 输出为空')

    // (b) 用法写发布态入口
    assert.ok(
      output.includes('apk2hap ' + name),
      command + ' 输出缺少 「apk2hap ' + name + '」\n首行：' + firstLine,
    )

    // (c) 源码树形态只允许出现在说明行
    const offenders = output
      .split('\n')
      .filter((row) => row.includes('node cli/' + name + '.ts'))
      .filter((row) => !/源码树：|Source tree:/.test(row))
    assert.deepEqual(
      offenders,
      [],
      command + ' 出现裸源码态命令（应改为 apk2hap ' + name + '）：\n' + offenders.join('\n') + '\n首行：' + firstLine,
    )

    const notes = output.split('\n').filter((row) => /源码树：|Source tree:/.test(row))
    assert.equal(notes.length, 1, command + ' 的源码树说明行应恰好 1 行，实际 ' + notes.length + ' 行\n首行：' + firstLine)
  })
}
