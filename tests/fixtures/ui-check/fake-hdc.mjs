#!/usr/bin/env node
/**
 * 假 hdc（ui-check 契约测试专用回放器，不做任何真实设备操作）。
 *
 * 行为完全来自 FAKE_HDC_SCENARIO 指定的 JSON：
 *   layouts: dumpLayout 依次回放的布局 JSON（相对场景文件目录；最后一个重复）
 *   screens: screenCap 依次回放的 PNG（同上）
 *   hilog:   hilog -x 的输出行
 *   aaStartStdout / aaStartExitCode / installStdout / installExitCode / dumpPrompt
 * 调用计数落 FAKE_HDC_STATE（默认与场景同目录的 state.json）；FAKE_HDC_LOG 追加调用记录。
 * 远程路径一律映射到 <场景目录>/remote/ 下，绝不写宿主 /data/local/tmp。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const REMOTE = '/data/local/tmp'
const scenarioPath = process.env.FAKE_HDC_SCENARIO
if (!scenarioPath) {
  process.stderr.write('fake-hdc: 缺 FAKE_HDC_SCENARIO\n')
  process.exit(2)
}
const scenarioFile = resolve(scenarioPath)
const scenarioDir = dirname(scenarioFile)
const scenario = JSON.parse(readFileSync(scenarioFile, 'utf8'))
const statePath = process.env.FAKE_HDC_STATE ?? join(scenarioDir, 'state.json')
const logPath = process.env.FAKE_HDC_LOG ?? ''

function readState() {
  let parsed = {}
  try { parsed = JSON.parse(readFileSync(statePath, 'utf8')) } catch { parsed = {} }
  const asCount = (value) => (Number.isInteger(value) && value >= 0 ? value : 0)
  return { dumps: asCount(parsed.dumps), shots: asCount(parsed.shots), taps: asCount(parsed.taps) }
}
function saveState(state) { writeFileSync(statePath, JSON.stringify(state), 'utf8') }
function mapRemote(remote) {
  return remote.startsWith(REMOTE) ? join(scenarioDir, 'remote', remote.slice(REMOTE.length)) : remote
}
function pick(list, index) {
  if (!Array.isArray(list) || list.length === 0) return null
  const safe = Math.min(index, list.length - 1)
  return list[safe] === undefined ? null : list[safe]
}

function stripTarget(argv) {
  const out = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-t' || argv[i] === '--target') { i += 1; continue }
    out.push(argv[i])
  }
  return out
}

const argv = stripTarget(process.argv.slice(2))
const head = argv[0]

if (logPath !== '') writeFileSync(logPath, JSON.stringify({ argv: process.argv.slice(2) }) + '\n', { flag: 'a' })

if (head === '-v') {
  process.stdout.write('Ver: 3.2.0f\n')
  process.exit(0)
}
if (head === 'tconn' || head === 'list') {
  process.exit(0)
}
if (head === 'install') {
  process.stdout.write(scenario.installStdout ?? 'install bundle successfully\n')
  process.exit(scenario.installExitCode ?? 0)
}
if (head === 'file') {
  // file recv <remote> <local>
  const remote = argv[2]
  const local = argv[3]
  const src = mapRemote(remote)
  if (typeof local !== 'string' || !existsSync(src)) {
    process.stderr.write('fake-hdc: 远程文件不存在 ' + String(remote) + '\n')
    process.exit(1)
  }
  mkdirSync(dirname(resolve(local)), { recursive: true })
  copyFileSync(src, local)
  process.exit(0)
}
if (head === 'shell') {
  const script = argv.slice(1).join(' ')
  const state = readState()
  if (script.includes('dumpLayout')) {
    const file = pick(scenario.layouts, state.dumps)
    state.dumps += 1
    saveState(state)
    process.stdout.write(scenario.dumpPrompt ?? 'DumpLayout successfully, saved at ' + REMOTE + '\n')
    if (file !== null) process.stdout.write(readFileSync(resolve(scenarioDir, file), 'utf8') + '\n')
    process.exit(0)
  }
  if (script.includes('screenCap')) {
    const matched = /-p\s+(\S+)/.exec(script)
    const remote = matched === null ? null : matched[1]
    const file = pick(scenario.screens, state.shots)
    state.shots += 1
    saveState(state)
    if (remote !== null && file !== null) {
      const dest = mapRemote(remote)
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(resolve(scenarioDir, file), dest)
    }
    process.exit(0)
  }
  if (script.includes('hilog')) {
    const lines = Array.isArray(scenario.hilog) ? scenario.hilog : []
    if (lines.length > 0) process.stdout.write(lines.join('\n') + '\n')
    process.exit(0)
  }
  if (script.includes('aa start')) {
    process.stdout.write(scenario.aaStartStdout ?? 'start ability successfully.\n')
    process.exit(scenario.aaStartExitCode ?? 0)
  }
  if (script.includes('uiInput')) {
    state.taps = (state.taps ?? 0) + 1
    saveState(state)
    process.exit(0)
  }
  process.exit(0)
}
process.exit(0)
