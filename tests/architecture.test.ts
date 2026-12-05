// 架构门禁测试：只测真实实现（scripts/check-architecture.mjs），用虚拟源文件 map 覆盖规则正例与失败用例。
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

type Violation = { rule: string; file: string; line: number; message: string; from?: string; to?: string; specifier?: string }
type Edge = { from: string; to: string; specifier: string; line: number; typeOnly: boolean; dynamic: boolean; kind: string }
type Analysis = { ok: boolean; violations: Violation[]; modules: string[]; edges: Edge[]; cycles: { path: string[]; line: number }[] }
type Sources = Map<string, string> | Record<string, string>
type Architecture = {
  analyzeSources: (sources: Sources, options?: { existingFiles?: Iterable<string> }) => Analysis
  collectProjectSources: (rootDir: string) => { sources: Map<string, string>; existingFiles: string[] }
  RULE: Record<string, string>
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(ROOT, 'scripts', 'check-architecture.mjs')
// 脚本是无声明文件的 .mjs：走运行时动态 import（路径放在变量里，类型检查不尝试解析它）。
const SCRIPT_SPECIFIER = '../scripts/check-architecture.mjs'

const architecture = (await import(SCRIPT_SPECIFIER)) as unknown as Architecture
const { analyzeSources, collectProjectSources, RULE } = architecture

const virtual = (files: Record<string, string>) => new Map(Object.entries(files))
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|vue)$/
const violationsOf = (result: Analysis, rule: string) => result.violations.filter(violation => violation.rule === rule)
const rulesOf = (result: Analysis) => result.violations.map(violation => violation.rule)

const SUPABASE = [
  "import { createClient } from '@supabase/supabase-js'",
  'export function rpc<K extends string>(name: K): Promise<unknown> { return Promise.resolve(name) }',
  '',
].join('\n')

describe('合法分层', () => {
  it('App → features → lib、同 feature 内部引用、样式资源都通过', () => {
    const result = analyzeSources(virtual({
      'src/main.ts': "import App from './App.vue'\nimport './style.css'\n",
      'src/style.css': '',
      'src/App.vue': '<template><Workspace /></template>\n<script setup lang="ts">\nimport Workspace from \'./Workspace.vue\'\nimport { rpc } from \'./lib/supabase\'\nimport type { Space } from \'./lib/types\'\n</script>\n',
      'src/Workspace.vue': '<script setup lang="ts">\nimport ReviewCard from \'./features/review/ReviewCard.vue\'\nimport { makeQueue } from \'./features/review/queue\'\n</script>\n',
      'src/features/review/ReviewCard.vue': '<script setup lang="ts">\nimport { renderMarkdown } from \'../../lib/markdown\'\nimport { orderedItems } from \'./queue\'\n</script>\n',
      'src/features/review/queue.ts': "import type { TodayItem } from '../../lib/types'\nexport const orderedItems = (items: TodayItem[]) => items\n",
      'src/lib/types.ts': 'export type Space = { id: string }\nexport type TodayItem = { id: string }\n',
      'src/lib/markdown.ts': 'export const renderMarkdown = (input: string) => input\n',
      'src/lib/supabase.ts': SUPABASE,
    }))

    expect(result.violations).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.modules).toContain('src/features/review/ReviewCard.vue')
    // 资源文件（css）只要求存在，不进依赖图。
    expect(result.modules).not.toContain('src/style.css')
  })

  it('features 可以继续用共享传输层 lib/supabase 与 lib/types', () => {
    const result = analyzeSources(virtual({
      'src/features/questions/parser.ts': "import { rpc } from '../../lib/supabase'\nimport type { Question } from '../../lib/types'\nexport const load = () => rpc('space_library')\nexport type { Question }\n",
      'src/lib/types.ts': 'export type Question = { id: string }\n',
      'src/lib/supabase.ts': SUPABASE,
    }))
    expect(result.violations).toEqual([])
  })
})

describe('跨 feature 依赖', () => {
  it('静态 import 直接失败，且行号指向 .vue 的 script 行', () => {
    const result = analyzeSources(virtual({
      'src/features/questions/QuestionLibrary.vue': '<template><div /></template>\n<script setup lang="ts">\nimport { queued } from \'../review/queue\'\n</script>\n',
      'src/features/review/queue.ts': 'export const queued = 1\n',
    }))

    expect(rulesOf(result)).toEqual([RULE.crossFeature])
    expect(result.violations[0]).toMatchObject({
      file: 'src/features/questions/QuestionLibrary.vue',
      line: 3,
      from: 'src/features/questions/QuestionLibrary.vue',
      to: 'src/features/review/queue.ts',
    })
    expect(result.violations[0]!.message).toContain('features/questions')
    expect(result.violations[0]!.message).toContain('features/review')
  })

  it('type-only 引用同样进入依赖图（跨 feature 也不允许）', () => {
    const result = analyzeSources(virtual({
      'src/features/calendar/schedule.ts': "import type { Question } from '../questions/parser'\nexport type Local = Question\n",
      'src/features/questions/parser.ts': 'export type Question = { id: string }\n',
    }))

    expect(result.edges).toHaveLength(1)
    expect(result.edges[0]).toMatchObject({ typeOnly: true, dynamic: false, specifier: '../questions/parser' })
    expect(rulesOf(result)).toEqual([RULE.crossFeature])
  })

  it('动态字面量 import() 与 re-export 同样算依赖', () => {
    const dynamic = analyzeSources(virtual({
      'src/features/calendar/StudyCalendar.vue': '<script setup lang="ts">\nconst mod = await import(\'../questions/parser\')\n</script>\n',
      'src/features/questions/parser.ts': 'export const parse = 1\n',
    }))
    expect(dynamic.edges[0]).toMatchObject({ dynamic: true, kind: 'dynamic-import', specifier: '../questions/parser' })
    expect(rulesOf(dynamic)).toEqual([RULE.crossFeature])

    const reexport = analyzeSources(virtual({
      'src/features/questions/index.ts': "export { parse } from '../review/queue'\n",
      'src/features/review/queue.ts': 'export const parse = 1\n',
    }))
    expect(reexport.edges[0]).toMatchObject({ kind: 'export', specifier: '../review/queue' })
    expect(rulesOf(reexport)).toEqual([RULE.crossFeature])
  })
})

describe('lib 反向依赖', () => {
  it('lib 导入 features 或应用组件都失败', () => {
    const result = analyzeSources(virtual({
      'src/lib/bridge.ts': "import { queued } from '../features/review/queue'\nimport App from '../App.vue'\nexport const wired = [queued, App]\n",
      'src/features/review/queue.ts': 'export const queued = 1\n',
      'src/App.vue': '<template><div /></template>\n',
    }))

    expect(rulesOf(result).sort()).toEqual([RULE.libToApp, RULE.libToFeature])
    expect(violationsOf(result, RULE.libToFeature)[0]).toMatchObject({ file: 'src/lib/bridge.ts', to: 'src/features/review/queue.ts', line: 1 })
    expect(violationsOf(result, RULE.libToApp)[0]).toMatchObject({ file: 'src/lib/bridge.ts', to: 'src/App.vue', line: 2 })
  })

  it('lib → lib 不算反向依赖', () => {
    const result = analyzeSources(virtual({
      'src/lib/session.ts': "import { rpc } from './supabase'\nimport type { Space } from './types'\nexport const open = () => rpc('space_open') as Space\n",
      'src/lib/types.ts': 'export type Space = { id: string }\n',
      'src/lib/supabase.ts': SUPABASE,
    }))
    expect(result.violations).toEqual([])
  })
})

describe('循环依赖', () => {
  it('feature 内部 a → b → a 报一次并给出完整路径', () => {
    const result = analyzeSources(virtual({
      'src/features/review/a.ts': "import { b } from './b'\nexport const a = () => b\n",
      'src/features/review/b.ts': "import { a } from './a'\nexport const b = () => a\n",
    }))

    const cycles = violationsOf(result, RULE.cycle)
    expect(cycles).toHaveLength(1)
    expect(cycles[0]!.message).toContain('src/features/review/a.ts -> src/features/review/b.ts -> src/features/review/a.ts')
    expect(result.cycles[0]!.path).toEqual(['src/features/review/a.ts', 'src/features/review/b.ts', 'src/features/review/a.ts'])
    expect(result.ok).toBe(false)
  })

  it('动态 import 形成的环、三节点环与自引用环都能发现', () => {
    const viaDynamic = analyzeSources(virtual({
      'src/features/calendar/StudyCalendar.vue': '<script setup lang="ts">\nconst back = await import(\'./schedule\')\n</script>\n',
      'src/features/calendar/schedule.ts': "export const schedule = async () => import('./StudyCalendar.vue')\n",
    }))
    expect(violationsOf(viaDynamic, RULE.cycle)).toHaveLength(1)

    const three = analyzeSources(virtual({
      'src/lib/a.ts': "export { b } from './b'\n",
      'src/lib/b.ts': "export { c } from './c'\n",
      'src/lib/c.ts': "export { a } from './a'\n",
    }))
    expect(three.cycles[0]!.path).toEqual(['src/lib/a.ts', 'src/lib/b.ts', 'src/lib/c.ts', 'src/lib/a.ts'])

    const self = analyzeSources(virtual({ 'src/lib/self.ts': "import { me } from './self'\nexport const me = 1\n" }))
    expect(violationsOf(self, RULE.cycle)).toHaveLength(1)
  })
})

describe('本地引用解析', () => {
  it('解析不到的本地引用立即报错', () => {
    const result = analyzeSources(virtual({
      'src/lib/x.ts': "import { y } from './missing'\nexport const x = y\n",
    }))
    expect(rulesOf(result)).toEqual([RULE.missing])
    expect(result.violations[0]).toMatchObject({ file: 'src/lib/x.ts', line: 1, specifier: './missing' })
    expect(result.violations[0]!.message).toContain('./missing')
  })

  it('目录 index、显式 .js 指向 .ts、扩展名补全都按解析规则处理', () => {
    const result = analyzeSources(virtual({
      'src/lib/x.ts': "import { y } from './nested'\nimport { z } from './explicit.js'\nimport { w } from '../lib'\nexport const all = [y, z, w]\n",
      'src/lib/nested/index.ts': 'export const y = 1\n',
      'src/lib/explicit.ts': 'export const z = 2\n',
      'src/lib/index.ts': 'export const w = 3\n',
    }))
    expect(result.violations).toEqual([])
    expect(result.edges.map(edge => edge.to)).toEqual(['src/lib/nested/index.ts', 'src/lib/explicit.ts', 'src/lib/index.ts'])
  })

  it('根路径引用也按项目根解析', () => {
    const ok = analyzeSources(virtual({
      'src/main.ts': "import { render } from '/src/lib/markdown'\nrender('x')\n",
      'src/lib/markdown.ts': 'export const render = (input: string) => input\n',
    }))
    expect(ok.violations).toEqual([])

    const broken = analyzeSources(virtual({ 'src/main.ts': "import { nope } from '/src/lib/none'\n" }))
    expect(rulesOf(broken)).toEqual([RULE.missing])
  })
})

describe('rpc 显式泛型', () => {
  it('rpc<T>(…) 报错；按函数名推导的 rpc(…) 通过', () => {
    const bad = analyzeSources(virtual({
      'src/App.vue': '<script setup lang="ts">\nimport { rpc } from \'./lib/supabase\'\nconst space = await rpc<Space>(\'space_open\', { p_key: key })\n</script>\n',
      'src/lib/supabase.ts': SUPABASE,
    }))
    expect(rulesOf(bad)).toEqual([RULE.rpcGeneric])
    expect(bad.violations[0]).toMatchObject({ file: 'src/App.vue', line: 3 })
    expect(bad.violations[0]!.message).toContain('typed function map')

    const good = analyzeSources(virtual({
      'src/App.vue': '<script setup lang="ts">\nimport { rpc } from \'./lib/supabase\'\nconst space = await rpc(\'space_open\', { p_key: key })\n</script>\n',
      'src/lib/supabase.ts': SUPABASE,
    }))
    expect(good.violations).toEqual([])
  })

  it('泛型函数声明本身不算违规，写成值（instantiation）或嵌套多行参数都算', () => {
    const result = analyzeSources(virtual({
      'src/features/calendar/StudyCalendar.vue': '<script setup lang="ts">\nconst data = await rpc<Schedule[]>(\'space_schedules\', {\n  p_space: props.spaceId,\n})\nconst partial = rpc<Schedule>\n</script>\n',
      'src/lib/supabase.ts': SUPABASE,
    }))
    expect(violationsOf(result, RULE.rpcGeneric)).toHaveLength(2)
    // 声明 rpc<K extends string> 不报错：上面 SUPABASE 里的声明行不在违规列表。
    expect(result.violations.some(violation => violation.file === 'src/lib/supabase.ts')).toBe(false)
  })
})

describe('Supabase SDK 边界', () => {
  it('只有 src/lib/supabase.ts 能引入 SDK；其他位置静态、动态、type-only 都失败', () => {
    const direct = analyzeSources(virtual({
      'src/features/review/queue.ts': "import { createClient } from '@supabase/supabase-js'\nexport const client = createClient\n",
      'src/lib/supabase.ts': SUPABASE,
    }))
    expect(rulesOf(direct)).toEqual([RULE.sdkImport])
    expect(direct.violations[0]).toMatchObject({ file: 'src/features/review/queue.ts', line: 1, specifier: '@supabase/supabase-js' })

    const sneaky = analyzeSources(virtual({
      'src/lib/session.ts': "export async function load() {\n  const sdk = await import('@supabase/supabase-js')\n  return sdk\n}\n",
      'src/App.vue': '<script setup lang="ts">\nimport type { Session } from \'@supabase/supabase-js\'\nconst session: Session | null = null\n</script>\n',
      'src/lib/supabase.ts': SUPABASE,
    }))
    expect(sneaky.violations.map(violation => violation.file).sort()).toEqual(['src/App.vue', 'src/lib/session.ts'])
    expect(rulesOf(sneaky)).toEqual([RULE.sdkImport, RULE.sdkImport])

    const deep = analyzeSources(virtual({ 'src/lib/client.ts': "import { SupabaseClient } from '@supabase/supabase-js'\n" }))
    expect(rulesOf(deep)).toEqual([RULE.sdkImport])
  })
})

describe('禁止绕过 RPC 传输', () => {
  it('直接调用、索引访问和保存 SDK rpc 方法均被拦截，传输入口除外', () => {
    for (const expression of ["client.rpc('space_open', {})", "client['rpc']('space_open', {})", 'const bypass = client.rpc']) {
      const result = analyzeSources(virtual({ 'src/lib/other.ts': expression }))
      expect(violationsOf(result, RULE.sdkImport)).toHaveLength(1)
    }
    expect(analyzeSources(virtual({ 'src/lib/supabase.ts': "client.rpc('space_open', {})" })).ok).toBe(true)
  })
})

describe('真实仓库与 CLI', () => {
  it('真实 src 的所有架构规则均通过，无迁移豁免', () => {
    const { sources, existingFiles } = collectProjectSources(ROOT)
    const result = analyzeSources(sources, { existingFiles })
    expect(result.violations).toEqual([])
    expect(result.modules).toContain('src/lib/supabase.ts')
    expect(result.modules.every(module => SOURCE_EXTENSIONS.test(module))).toBe(true)
  })

  it('node scripts/check-architecture.mjs 成功退出 0，发现违规退出 1', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-arch-cli-'))
    try {
      fs.mkdirSync(path.join(root, 'src', 'features', 'a'), { recursive: true })
      fs.mkdirSync(path.join(root, 'src', 'features', 'b'), { recursive: true })
      const entry = path.join(root, 'src', 'features', 'a', 'x.ts')
      fs.writeFileSync(entry, "import { y } from '../b/y'\nexport const x = y\n")
      fs.writeFileSync(path.join(root, 'src', 'features', 'b', 'y.ts'), 'export const y = 1\n')

      const failed = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })
      expect(failed.status).toBe(1)
      expect(failed.stdout).toContain(RULE.crossFeature)
      expect(failed.stdout).toContain('src/features/a/x.ts:1')

      fs.writeFileSync(entry, 'export const x = 1\n')
      const passed = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })
      expect(passed.status).toBe(0)
      expect(passed.stdout).not.toContain('✗')

      const json = spawnSync(process.execPath, [SCRIPT, '--root', root, '--json'], { encoding: 'utf8' })
      expect(json.status).toBe(0)
      expect(JSON.parse(json.stdout).modules).toEqual(['src/features/a/x.ts', 'src/features/b/y.ts'])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})