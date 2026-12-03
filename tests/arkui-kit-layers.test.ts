import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const KIT_ROOT = resolve(import.meta.dirname, '..', 'templates', 'arkui-kit')
const LAYERS = ['atoms', 'molecules', 'organisms'] as const
type Layer = (typeof LAYERS)[number]

/** 允许的依赖方向：atoms 只能 atoms+theme；molecules 可 atoms；organisms 可 atoms/molecules。 */
const ALLOWED: Record<Layer, Layer[]> = {
  atoms: ['atoms'],
  molecules: ['atoms', 'molecules'],
  organisms: ['atoms', 'molecules', 'organisms'],
}

function walkEts(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkEts(full, out)
    } else if (entry.name.endsWith('.ets')) {
      out.push(full)
    }
  }
}

function layerOf(absPath: string): Layer | 'theme' | 'other' {
  const rel = relative(KIT_ROOT, absPath).split('\\').join('/')
  const first = rel.split('/')[0]
  if ((LAYERS as readonly string[]).includes(first)) {
    return first as Layer
  }
  if (first === 'theme') {
    return 'theme'
  }
  return 'other'
}

interface ImportRef {
  line: number
  spec: string
}

function importsOf(source: string): ImportRef[] {
  const refs: ImportRef[] = []
  const patterns = [
    /import\s+(?:type\s+)?[^'"\n]*?from\s+['"]([^'"]+)['"]/g,
    /import\s+['"]([^'"]+)['"]/g,
    /export\s+[^'"\n]*?from\s+['"]([^'"]+)['"]/g,
  ]
  for (const pattern of patterns) {
    for (const m of source.matchAll(pattern)) {
      const index = m.index ?? 0
      const line = source.slice(0, index).split('\n').length
      refs.push({ line, spec: m[1] })
    }
  }
  return refs
}

test('arkui-kit 三层目录都存在且非空', () => {
  const counts: string[] = []
  for (const layer of LAYERS) {
    const dir = join(KIT_ROOT, layer)
    const files: string[] = []
    walkEts(dir, files)
    counts.push(layer + '=' + files.length)
    assert.ok(files.length > 0, '层目录为空：templates/arkui-kit/' + layer + ' 下没有任何 .ets')
  }
  assert.match(counts.join(' '), /atoms=\d+ molecules=\d+ organisms=\d+/)
})

test('arkui-kit 依赖方向：atoms/molecules/organisms 不得反向 import', () => {
  const violations: string[] = []
  let checked = 0
  for (const layer of LAYERS) {
    const files: string[] = []
    walkEts(join(KIT_ROOT, layer), files)
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      for (const ref of importsOf(source)) {
        if (!ref.spec.startsWith('.')) {
          continue
        }
        checked += 1
        const target = layerOf(resolve(dirname(file), ref.spec))
        const rel = relative(KIT_ROOT, file).split('\\').join('/')
        if (target === 'theme') {
          continue
        }
        if (target === 'other') {
          violations.push(rel + ':' + ref.line + ' 非法 import \'' + ref.spec + '\'（' + layer + ' → 层外文件，只能用 theme/ 与同层/下层）')
          continue
        }
        if (!ALLOWED[layer].includes(target)) {
          violations.push(rel + ':' + ref.line + ' 非法 import \'' + ref.spec + '\'（' + layer + ' → ' + target + '，违反依赖方向）')
        }
      }
    }
  }
  assert.ok(checked > 0, '没有扫描到任何相对 import，守卫形同虚设')
  assert.deepEqual(violations, [], '发现依赖方向违规：\n' + violations.join('\n'))
})
