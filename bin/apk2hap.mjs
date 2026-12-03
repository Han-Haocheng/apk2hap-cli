#!/usr/bin/env node
/**
 * apk2hap-cli 分发器（零依赖，约 150 行）
 *
 * 用法：
 *   apk2hap --list              以 JSON 列出全部子命令（name / description / file）
 *   apk2hap --version           打印版本、安装路径与构建标识
 *                               （首行 apk2hap-cli <version> (<path>)，次行 build <gitSha>）
 *   apk2hap --version --json    机器可读版本/构建载荷（脚本与 CI 对账用）
 *   apk2hap --help              打印可用子命令表
 *   apk2hap <cmd> [...args]     转发到同包 cli/<cmd>.ts，透传参数与退出码
 *
 * 约定：子命令集合由 cli/*.ts 的文件名动态决定，新增一个 cli 入口即自动获得子命令，
 * 本文件不列举命令、不复制任何业务逻辑，只做参数转发。
 *
 * description 解析链（按优先级，逐层兜底，绝不返回路径或空串）：
 *   1. 同包 tools-spec.json（<包根>/tools-spec.json，唯一真源随本包走）的 description
 *      （APK2HAP_TOOLS_SPEC 设了就只用它：该路径读不出也不回落包内文件，避免环境变量静默改掉 --list 输出）
 *   2. cli/<cmd>.ts 头部注释的第一条说明（前提是它不是拆包留下的 wrapper 标记）
 *   3. wrapper 头注释 `实现位于 src/...` 指向的真实实现文件头部注释（同名 .ts 读不到时按 .js 读，
 *      安装形态只有 dist/*.js，认死 .ts 会让这一层在 dist 里整层失效）
 *   4. 明确兜底文案：说明用途尚未登记并指向 `apk2hap <cmd> --help`
 * 拆包时 30/32 个 cli 文件头被改写成「兼容 wrapper：实现位于 src/...」，
 * 这类文本是路径而不是用途，describe() 一律拒绝；三层（含 spec）走同一判定，任何层命中都继续往下落。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(pkgRoot, 'cli')

/**
 * --version 用的版本号与安装/代码路径：版本读 pkgRoot/package.json；读不出时用构建标识里的
 * version（安装形态的 dist/ 里没有 package.json），再兜底 0.0.0 —— 版本输出不能因为元数据坏掉而失败。
 */
function version(fallback) {
  try {
    const parsed = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))
    if (parsed && typeof parsed.version === 'string' && parsed.version.trim() !== '') return parsed.version.trim()
  } catch {}
  if (typeof fallback === 'string' && fallback.trim() !== '') return fallback.trim()
  return '0.0.0'
}

/**
 * 构建标识：scripts/build-dist.mjs 写出的 build-info.json
 * （{ name, version, gitSha, dirty, gitBranch, commitDate, pushed }，与 src/build/build-info.ts 同一契约）。
 * 两处布局都认：源码树的 <pkgRoot>/dist/build-info.json 与 dist 形态的 <pkgRoot>/build-info.json
 * （dist/bin 的上一级就是 dist）。读不到返回 null，不报错、不影响退出码。
 */
function buildInfo() {
  for (const file of [join(pkgRoot, 'dist', 'build-info.json'), join(pkgRoot, 'build-info.json')]) {
    let parsed
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    if (parsed && typeof parsed === 'object') return parsed
  }
  return null
}

/** --version 第二行：build <gitSha>（工作树有改动）；没有构建标识时直说这是源码树。 */
function buildLine(info) {
  if (info === null) return 'build source（未构建）'
  const sha = typeof info.gitSha === 'string' && info.gitSha.trim() !== '' ? info.gitSha.trim() : 'unknown'
  return 'build ' + sha + (info.dirty === true ? '（工作树有改动）' : '')
}

/**
 * 第三行提示：只在「能判定该提交不在任何远端分支上」时说。
 * pushed=false 的包在仓历史里很可能查无此提交（本地/未推送提交；合流时被 squash 也会改写 sha），
 * 这正是 issue #35 的现场：sha 打出来了，但没人能拿它对到上游提交。
 */
function buildHint(info) {
  if (info === null || info.pushed !== false) return ''
  return '提示：该 build 的提交不在任何远端分支上（本地或未推送提交），合流后 SHA 可能改写，在仓历史里可能查无此提交；要可追溯请从远端提交构建\n'
}

/** --version --json 的载荷：脚本/CI 对账用，字段与 doctor 的 build 段同源（build-info.json）。 */
function versionReport(info) {
  const declared = info !== null && typeof info.version === 'string' ? info.version : ''
  const name = info !== null && typeof info.name === 'string' && info.name !== '' ? info.name : 'apk2hap-cli'
  const build =
    info === null
      ? { source: 'source', gitSha: 'unknown', dirty: false, gitBranch: null, commitDate: null, pushed: null }
      : {
          source: 'dist',
          gitSha: typeof info.gitSha === 'string' && info.gitSha.trim() !== '' ? info.gitSha.trim() : 'unknown',
          dirty: info.dirty === true,
          gitBranch: typeof info.gitBranch === 'string' && info.gitBranch !== '' ? info.gitBranch : null,
          commitDate: typeof info.commitDate === 'string' && info.commitDate !== '' ? info.commitDate : null,
          pushed: typeof info.pushed === 'boolean' ? info.pushed : null,
        }
  return { name, version: version(declared), prefix: pkgRoot, build }
}

const SPEC_ENV = 'APK2HAP_TOOLS_SPEC'

/** 拆包后的 wrapper 标记：命中即视为「路径不是用途」，该层作废继续回落。 */
const DEGRADED_MARKERS = ['兼容 wrapper', '实现位于']

/** 注释里的「cli/doctor.ts —— 环境预检」「doctor —— 环境预检」这类标题前缀，剥掉才是用途描述。 */
const FILE_TITLE_PREFIX = /^[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:ts|tsx|mts|cts|mjs|cjs|js|json|md)\s*[—–-]{1,2}\s*/
const NAME_TITLE_PREFIX = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\s*[—–-]{1,2}\s*/

function isDegraded(text) {
  return DEGRADED_MARKERS.some((marker) => text.includes(marker))
}

/** 取文件头部注释的第一条说明（跳过 shebang 与块注释标记）；空串 = 没有可用说明。 */
function headerNote(file) {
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
      const body = line.replace(/^\/+\s*/, '').trim()
      if (body) return body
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

/** wrapper 头注释里 `实现位于 src/x/y.ts` 指向的真实实现（相对包根，可能为空）。 */
function implementationOf(note) {
  const matched = /(?:src\/)[A-Za-z0-9_./-]+\.ts/.exec(note)
  return matched ? matched[0] : ''
}

/**
 * 读实现文件头注释。源码树里是 .ts，dist 产物里是 .js（build-dist 只擦类型并改名，注释原样保留）。
 * 头注释里写的永远是 .ts，所以先按原路径读，读不到再换成同名 .js；只认 .ts 会让安装形态这一层必然落空，
 * 30 个 wrapper 子命令就退化成兜底文案（issue #34）。
 */
function implementationNote(relativePath) {
  const note = headerNote(join(pkgRoot, relativePath))
  if (note) return note
  return headerNote(join(pkgRoot, relativePath.replace(/\.ts$/, '.js')))
}

/** 去掉「（CLI 契约保持不变）」尾巴与「cli/x.ts —— 」标题前缀。 */
function purpose(text) {
  return text
    .replace(/（CLI 契约保持不变）。?$/, '')
    .replace(FILE_TITLE_PREFIX, '')
    .replace(NAME_TITLE_PREFIX, '')
    .trim()
}

/** 读一个 specs 文件并解析成 name -> description；文件缺失/不可解析时返回空表，不影响 --list。 */
function readSpec(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return new Map()
  }
  try {
    const parsed = JSON.parse(text)
    const table = new Map()
    const tools = Array.isArray(parsed && parsed.tools) ? parsed.tools : []
    for (const tool of tools) {
      if (!tool || typeof tool.name !== 'string' || typeof tool.description !== 'string') continue
      const name = tool.name.replace(/_/g, '-')
      const description = tool.description.trim()
      if (description && !table.has(name)) table.set(name, description)
    }
    return table
  } catch {
    return new Map()
  }
}

/**
 * tools-spec.json 的 name -> description 表。
 * APK2HAP_TOOLS_SPEC 是覆盖而不是「优先尝试」：设了就只读该路径，读不出也返回空表、不回落包内文件；
 * 未设时只读同包 <包根>/tools-spec.json（清单真源已随本包走，不再猜兄弟包目录）。
 */
function specDescriptions() {
  const env = process.env[SPEC_ENV]
  const file =
    typeof env === 'string' && env.trim() !== ''
      ? resolve(env.trim())
      : resolve(pkgRoot, 'tools-spec.json')
  return readSpec(file)
}

/** 解析链见文件头；任何情况都返回非空、且不含 wrapper 标记的说明。 */
function describe(name, file, spec) {
  const declared = spec.get(name)
  if (typeof declared === 'string' && declared) {
    const text = purpose(declared)
    if (text && !isDegraded(text)) return text
  }

  const note = headerNote(file)
  if (note && !isDegraded(note)) {
    const text = purpose(note)
    if (text) return text
  }

  const implementation = implementationOf(note)
  if (implementation) {
    const text = purpose(implementationNote(implementation))
    if (text && !isDegraded(text)) return text
  }

  return '用途说明尚未登记（运行 apk2hap ' + name + ' --help 查看参数）'
}

function commands() {
  const spec = specDescriptions()
  return readdirSync(cliDir)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => {
      const name = f.slice(0, -3)
      const file = join(cliDir, f)
      return { name, description: describe(name, file, spec), file: 'cli/' + f }
    })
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
    '  apk2hap --version         打印版本、安装路径与构建标识（次行 build <gitSha>）',
    '  apk2hap --version --json  同上，机器可读 JSON（含 gitSha/dirty/gitBranch/commitDate/pushed）',
    '',
    '子命令（' + list.length + '）：',
  ]
  for (const c of list) lines.push('  ' + c.name.padEnd(width) + '  ' + (c.description || '（无说明）'))
  return lines.join('\n')
}

/**
 * 「外部工具域」→ 替代命令：这些名字不属于本工具，而由别处的 CLI 管理。
 * 只登记确实存在的一条（gate 归 project-flow），不为将来可能出现的域写空壳。
 * 提示只写命令形态，不写本机绝对路径——绝对路径会把作者机器路径焊进 bin/（#26/#28）。
 */
const EXTERNAL_TOOL_COMMANDS = new Map([['gate', 'flow gate run precommit']])

const [first, ...rest] = process.argv.slice(2)

/**
 * 惰性技能补装兜底（npm 12 起默认拦 install scripts，postinstall 可能根本没跑）：
 * 任何一次启动都查一次 <target>/apk2hap/.install.json，缺标记或 version 与当前包不同就静默整拷一次。
 * 硬约束：不写 stdout（--version/--list 的 JSON 必须保持纯净可解析）；成功完全静默；
 * 失败只在 APK2HAP_SKILLS_DEBUG=1 时打一行 stderr；同一进程只尝试一次；任何异常都不影响命令本身。
 * 测试进程（NODE_TEST_CONTEXT）默认不写盘，避免 npm test 污染开发者真实 ~/.agents/skills。
 */
async function ensureSkillsOnLaunch() {
  if (process.env.NODE_TEST_CONTEXT !== undefined) return
  try {
    // 源码树只有 src/*.ts，安装形态只有 dist/src/*.js；两条都认，都失败就安静放弃。
    const candidates = [
      join(pkgRoot, 'src', 'skills', 'ensure-installed.js'),
      join(pkgRoot, 'src', 'skills', 'ensure-installed.ts'),
    ]
    let module = null
    for (const candidate of candidates) {
      try {
        module = await import(pathToFileURL(candidate).href)
        break
      } catch {}
    }
    if (module === null) return
    const info = buildInfo()
    const declared = info !== null && typeof info.version === 'string' ? info.version : ''
    const result = module.ensureSkillsInstalled({
      pkgRoot,
      version: version(declared),
      env: process.env,
      home: process.env.HOME,
    })
    if (result !== null && result.status === 'error' && process.env.APK2HAP_SKILLS_DEBUG === '1') {
      process.stderr.write('apk2hap: 技能补装失败已跳过：' + (result.message ?? 'unknown') + '\n')
    }
  } catch {}
}

await ensureSkillsOnLaunch()

// --version 在分发器里显式处理：不处理就会被当成未知子命令 exit 2。
// 先把 commands() 推迟到版本分支之后：安装形态可能只有 dist/ 没有 cli/，读它不该拦住版本输出。
// 第二行是构建标识：dist 装出来的包靠它自报「哪一版」，源码树直跑则是 build source（未构建）。
if (first === '--version' || first === '-v') {
  const info = buildInfo()
  if (rest.includes('--json')) {
    process.stdout.write(JSON.stringify(versionReport(info), null, 2) + '\n')
    process.exit(0)
  }
  const declared = info !== null && typeof info.version === 'string' ? info.version : ''
  process.stdout.write(
    'apk2hap-cli ' + version(declared) + ' (' + pkgRoot + ')\n' + buildLine(info) + '\n' + buildHint(info),
  )
  process.exit(0)
}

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
  const external = EXTERNAL_TOOL_COMMANDS.get(first)
  const hint = external ? '外部工具域：' + first + ' 由 project-flow 管理，替代命令：' + external + '\n' : ''
  process.stderr.write('apk2hap: 未知子命令 "' + first + '"\n' + hint + '\n' + printHelp(list) + '\n')
  process.exit(2)
}

const result = spawnSync(process.execPath, [join(cliDir, target.name + '.ts'), ...rest], {
  stdio: 'inherit',
  cwd: process.cwd(),
})
process.exit(result.status ?? 1)
