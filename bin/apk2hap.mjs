#!/usr/bin/env node
/**
 * apk2hap-cli 分发器（零依赖，约 60 行）
 *
 * 用法：
 *   apk2hap --list              以 JSON 列出全部子命令（name / description / file）
 *   apk2hap --help              打印可用子命令表
 *   apk2hap <cmd> [...args]     转发到同包 cli/<cmd>.ts，透传参数与退出码
 *
 * 约定：子命令集合由 cli/*.ts 的文件名动态决定，新增一个 cli 入口即自动获得子命令，
 * 本文件不列举命令、不复制任何业务逻辑，只做参数转发。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(pkgRoot, 'cli')

/** 取 cli/*.ts 头部注释里的第一行说明（跳过 shebang 与块注释标记） */
function describe(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return ''
  }
  for (const raw of text.split('\n').slice(0, 14)) {
    const line = raw.trim()
    if (!line || line.startsWith('#!') || line === '/**' || line === '*/') continue
    if (line.startsWith('//')) {
      const body = line.replace(/^\/\/+\s*/, '').trim()
      if (body) return body.replace(/（CLI 契约保持不变）。?$/, '').trim()
      continue
    }
    if (line.startsWith('*')) {
      const body = line.replace(/^\*+\s*/, '').trim()
      if (body && !body.startsWith('/')) return body
      continue
    }
    if (/^(import|export|const|let|type|interface)\b/.test(line)) break
  }
  return ''
}

function commands() {
  return readdirSync(cliDir)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => ({ name: f.slice(0, -3), description: describe(join(cliDir, f)), file: 'cli/' + f }))
}

function printHelp(list) {
  const width = list.reduce((w, c) => Math.max(w, c.name.length), 0)
  const lines = [
    'apk2hap — 源码级 APK→HAP 迁移流水线',
    '',
    '用法：',
    '  apk2hap <cmd> [...args]   执行子命令（等价于 node cli/<cmd>.ts ...）',
    '  apk2hap --list            以 JSON 列出全部子命令',
    '  apk2hap --help            打印本帮助',
    '',
    '子命令（' + list.length + '）：',
  ]
  for (const c of list) lines.push('  ' + c.name.padEnd(width) + '  ' + (c.description || '（无说明）'))
  return lines.join('\n')
}

const [first, ...rest] = process.argv.slice(2)
const list = commands()

if (first === '--list') {
  process.stdout.write(JSON.stringify(list, null, 2) + '\n')
  process.exit(0)
}

if (first === '--help' || first === '-h' || first === undefined) {
  process.stdout.write(printHelp(list) + '\n')
  process.exit(0)
}

const target = list.find((c) => c.name === first)
if (!target) {
  process.stderr.write('apk2hap: 未知子命令 "' + first + '"\n\n' + printHelp(list) + '\n')
  process.exit(2)
}

const result = spawnSync(process.execPath, [join(cliDir, target.name + '.ts'), ...rest], {
  stdio: 'inherit',
  cwd: process.cwd(),
})
process.exit(result.status ?? 1)
