#!/usr/bin/env node
// 架构边界检查（无新依赖，只用 TypeScript AST + Node 内置模块）：
// 1. 扫描 src 下 .ts/.vue（.vue 只取 <script> 块，不引入 @vue/compiler-sfc），
//    建立本地依赖图：静态 import / export ... from / 动态字面量 import() / require()。
// 2. 禁止循环依赖；禁止 features/<A> 导入 features/<B>；禁止 lib 导入 features 或应用组件（src/*.vue）。
// 3. 本地相对/根路径引用必须能解析到真实文件，否则报错。
// 4. 禁止 rpc 调用写显式泛型（结果类型改由 typed function map 按函数名推导）。
// 5. 禁止 src/lib/supabase.ts 之外引入 @supabase/supabase-js（SDK 直连绕过）。
// 用法：node scripts/check-architecture.mjs [--root <dir>] [--json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const SDK_MODULE = '@supabase/supabase-js'
export const SDK_ALLOWED_FILE = 'src/lib/supabase.ts'
export const RPC_NAME = 'rpc'
// 只有这些扩展名会进入依赖图节点；其余（.css/.json 等）仍算“存在的文件”。
export const SOURCE_PATTERN = /\.(?:ts|tsx|mts|vue)$/i
const MODULE_SUFFIXES = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.json', '.css', '.d.ts']
const INDEX_SUFFIXES = ['index.ts', 'index.tsx', 'index.mts', 'index.vue', 'index.js', 'index.mjs', 'index.json']
const JS_TO_TS = new Map([['.js', '.ts'], ['.jsx', '.tsx'], ['.mjs', '.mts'], ['.cjs', '.cts']])
const MAX_CYCLES = 20

export const RULE = {
  missing: 'dependency/missing-module',
  cycle: 'dependency/cycle',
  crossFeature: 'boundary/cross-feature-import',
  libToFeature: 'boundary/lib-imports-feature',
  libToApp: 'boundary/lib-imports-app-component',
  rpcGeneric: 'rpc/explicit-generic',
  sdkImport: 'supabase/restricted-sdk-import',
}

function normalizePath(file) {
  return String(file).replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/{2,}/g, '/')
}

function toEntries(sources) {
  const entries = []
  if (!sources) return entries
  if (typeof sources[Symbol.iterator] === 'function') {
    for (const entry of sources) entries.push([entry[0], entry[1]])
  } else if (typeof sources === 'object') {
    for (const entry of Object.entries(sources)) entries.push(entry)
  } else {
    throw new TypeError('analyzeSources 需要 Map<string, string> 或对象形式的虚拟源文件')
  }
  return entries
}

function isExternalSpecifier(specifier) {
  return !specifier.startsWith('.') && !specifier.startsWith('/')
}

function isSdkSpecifier(specifier) {
  return specifier === SDK_MODULE || specifier.startsWith(`${SDK_MODULE}/`)
}

function featureOf(file) {
  const match = /^src\/features\/([^/]+)\//.exec(file)
  return match ? match[1] : null
}

function isUnderLib(file) {
  return file.startsWith('src/lib/')
}

// 应用组件：src 根目录下的 .vue（App.vue、Workspace.vue 等），lib 不得反向依赖。
function isAppComponent(file) {
  return /^src\/[^/]+\.vue$/.test(file)
}

function resolveLocal(specifier, fromFile, existingFiles) {
  let base
  if (specifier.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier))
  else if (specifier.startsWith('/')) base = normalizePath(specifier)
  else return null
  if (!base || base.startsWith('..')) return null
  const candidates = []
  const jsMatch = /\.(?:js|jsx|mjs|cjs)$/.exec(base)
  if (jsMatch && JS_TO_TS.has(jsMatch[0])) candidates.push(base.slice(0, -jsMatch[0].length) + JS_TO_TS.get(jsMatch[0]))
  candidates.push(base)
  for (const suffix of MODULE_SUFFIXES) candidates.push(base + suffix)
  for (const suffix of INDEX_SUFFIXES) candidates.push(`${base}/${suffix}`)
  return candidates.find(candidate => existingFiles.has(candidate)) ?? null
}

const VUE_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script>/gi

function extractScriptBlocks(source) {
  const blocks = []
  VUE_SCRIPT.lastIndex = 0
  let match
  while ((match = VUE_SCRIPT.exec(source)) !== null) {
    const contentStart = match.index + match[0].indexOf('>') + 1
    blocks.push({ content: match[1], startLine: source.slice(0, contentStart).split('\n').length })
  }
  return blocks
}

function walk(node, visit) {
  visit(node)
  node.forEachChild(child => walk(child, visit))
}

function isTypeOnlyImport(node) {
  const clause = node.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  const bindings = clause.namedBindings
  if (bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0) {
    return bindings.elements.every(element => element.isTypeOnly)
  }
  return false
}

function isTypeOnlyExport(node) {
  if (node.isTypeOnly) return true
  const clause = node.exportClause
  if (clause && ts.isNamedExports(clause) && clause.elements.length > 0) {
    return clause.elements.every(element => element.isTypeOnly)
  }
  return false
}

// 抽出一个文件的全部依赖记录与 rpc 显式泛型调用；行号是相对整个源文件（含 .vue 内的偏移）。
export function inspectSource(file, source) {
  const blocks = file.toLowerCase().endsWith('.vue')
    ? extractScriptBlocks(source)
    : [{ content: source, startLine: 1 }]
  const dependencies = []
  const rpcGenerics = []
  const rpcBypasses = []
  for (const block of blocks) {
    if (!block.content.trim()) continue
    const scriptFile = ts.createSourceFile(file, block.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const lineOf = node => block.startLine + scriptFile.getLineAndCharacterOfPosition(node.getStart(scriptFile)).line
    walk(scriptFile, node => {
      if ((ts.isPropertyAccessExpression(node) && node.name.text === RPC_NAME)
        || (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === RPC_NAME)) {
        rpcBypasses.push({ line: lineOf(node) })
      }
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
        dependencies.push({ specifier: node.moduleSpecifier.text, line: lineOf(node), typeOnly: isTypeOnlyImport(node), dynamic: false, kind: 'import' })
        return
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        dependencies.push({ specifier: node.moduleSpecifier.text, line: lineOf(node), typeOnly: isTypeOnlyExport(node), dynamic: false, kind: 'export' })
        return
      }
      if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression)) {
        dependencies.push({ specifier: node.moduleReference.expression.text, line: lineOf(node), typeOnly: Boolean(node.isTypeOnly), dynamic: false, kind: 'import-equals' })
        return
      }
      if (ts.isCallExpression(node)) {
        const isDynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword
        const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
        if ((isDynamic || isRequire) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) {
          dependencies.push({ specifier: node.arguments[0].text, line: lineOf(node), typeOnly: false, dynamic: true, kind: isDynamic ? 'dynamic-import' : 'require' })
          return
        }
        // 只认本地 rpc 包装函数：结果类型由函数名推导，调用点不得再写显式泛型。
        if (ts.isIdentifier(node.expression) && node.expression.text === RPC_NAME && node.typeArguments?.length) {
          rpcGenerics.push({ line: lineOf(node), text: node.getText(scriptFile) })
          return
        }
      }
      if (ts.isExpressionWithTypeArguments(node) && ts.isIdentifier(node.expression) && node.expression.text === RPC_NAME) {
        rpcGenerics.push({ line: lineOf(node), text: node.getText(scriptFile) })
      }
    })
  }
  return { dependencies, rpcGenerics, rpcBypasses }
}

function canonicalCycle(cycle) {
  const nodes = cycle.slice(0, -1)
  let best = 0
  for (let index = 1; index < nodes.length; index++) {
    if (nodes[index] < nodes[best]) best = index
  }
  return [...nodes.slice(best), ...nodes.slice(0, best)]
}

function findCycles(graph, edges) {
  const cycles = []
  const seen = new Set()
  const color = new Map()
  const stack = []
  const visit = node => {
    color.set(node, 1)
    stack.push(node)
    for (const dep of graph.get(node) ?? []) {
      if (cycles.length >= MAX_CYCLES) break
      if (color.get(dep) === 1) {
        const loop = stack.slice(stack.indexOf(dep))
        const key = canonicalCycle([...loop, dep]).join(' -> ')
        if (seen.has(key)) continue
        seen.add(key)
        const closed = canonicalCycle([...loop, dep])
        const line = edges.find(edge => edge.from === closed[0] && edge.to === closed[1])?.line ?? 0
        cycles.push({ path: [...closed, closed[0]], line })
      } else if (!color.has(dep)) {
        visit(dep)
      }
    }
    stack.pop()
    color.set(node, 2)
  }
  for (const node of [...graph.keys()].sort()) {
    if (!color.has(node)) visit(node)
  }
  return cycles
}

/**
 * 纯函数入口：虚拟源文件 map → 依赖图检查结果。
 * @param {Map<string,string>|Record<string,string>} sources 键为相对项目根的 posix 路径，例如 'src/App.vue'
 * @param {{ existingFiles?: Iterable<string> }} [options] 额外“存在的文件”（css/json 等非图节点）
 * @returns {{
 *   ok: boolean,
 *   violations: { rule: string, file: string, line: number, message: string, from?: string, to?: string, specifier?: string }[],
 *   modules: string[],
 *   edges: { from: string, to: string, specifier: string, line: number, typeOnly: boolean, dynamic: boolean, kind: string }[],
 *   cycles: { path: string[], line: number }[],
 * }}
 */
export function analyzeSources(sources, options = {}) {
  const modules = new Map()
  const existingFiles = new Set()
  for (const [file, code] of toEntries(sources)) {
    const normalized = normalizePath(file)
    if (!normalized) continue
    existingFiles.add(normalized)
    if (SOURCE_PATTERN.test(normalized)) modules.set(normalized, String(code ?? ''))
  }
  for (const file of options.existingFiles ?? []) existingFiles.add(normalizePath(file))

  const violations = []
  const seenViolations = new Set()
  const report = violation => {
    const key = `${violation.rule}|${violation.file}|${violation.line}|${violation.message}`
    if (seenViolations.has(key)) return
    seenViolations.add(key)
    violations.push(violation)
  }

  const edges = []
  const graph = new Map()
  for (const file of [...modules.keys()].sort()) {
    const { dependencies, rpcGenerics, rpcBypasses } = inspectSource(file, modules.get(file))
    if (file !== SDK_ALLOWED_FILE) for (const access of rpcBypasses) {
      report({ rule: RULE.sdkImport, file, line: access.line,
        message: `禁止绕过类型契约访问 .rpc；只有 ${SDK_ALLOWED_FILE} 可以访问 SDK RPC。` })
    }
    const deps = new Set()
    for (const dependency of dependencies) {
      if (isExternalSpecifier(dependency.specifier)) {
        if (isSdkSpecifier(dependency.specifier) && file !== SDK_ALLOWED_FILE) {
          report({
            rule: RULE.sdkImport,
            file,
            line: dependency.line,
            specifier: dependency.specifier,
            message: `只有 ${SDK_ALLOWED_FILE} 可以引入 ${SDK_MODULE}；请改用 src/lib/supabase.ts 导出的封装。`,
          })
        }
        continue
      }
      const target = resolveLocal(dependency.specifier, file, existingFiles)
      if (!target) {
        report({
          rule: RULE.missing,
          file,
          line: dependency.line,
          specifier: dependency.specifier,
          message: `无法解析本地引用 '${dependency.specifier}'（相对 ${file}）。`,
        })
        continue
      }
      if (!modules.has(target)) continue // css/json 等资源文件只要求存在
      edges.push({ from: file, to: target, specifier: dependency.specifier, line: dependency.line, typeOnly: dependency.typeOnly, dynamic: dependency.dynamic, kind: dependency.kind })
      deps.add(target)
    }
    graph.set(file, [...deps].sort())
    for (const rpcGeneric of rpcGenerics) {
      report({
        rule: RULE.rpcGeneric,
        file,
        line: rpcGeneric.line,
        message: `禁止 rpc 调用写显式泛型（${rpcGeneric.text.slice(0, 80)}）；结果类型由 typed function map 按函数名推导。`,
      })
    }
  }

  for (const edge of edges) {
    const sourceFeature = featureOf(edge.from)
    const targetFeature = featureOf(edge.to)
    if (sourceFeature && targetFeature && sourceFeature !== targetFeature) {
      report({
        rule: RULE.crossFeature,
        file: edge.from,
        line: edge.line,
        from: edge.from,
        to: edge.to,
        specifier: edge.specifier,
        message: `features/${sourceFeature} 不得依赖 features/${targetFeature}（${edge.to}）；共享逻辑请下沉到 src/lib。`,
      })
    }
    if (isUnderLib(edge.from)) {
      if (targetFeature) {
        report({
          rule: RULE.libToFeature,
          file: edge.from,
          line: edge.line,
          from: edge.from,
          to: edge.to,
          specifier: edge.specifier,
          message: `src/lib 不得依赖 features/${targetFeature}（${edge.to}）；依赖方向只能 features → lib。`,
        })
      }
      if (isAppComponent(edge.to)) {
        report({
          rule: RULE.libToApp,
          file: edge.from,
          line: edge.line,
          from: edge.from,
          to: edge.to,
          specifier: edge.specifier,
          message: `src/lib 不得依赖应用组件 ${edge.to}；组件应调用 lib，而不是被 lib 引用。`,
        })
      }
    }
  }

  const cycles = findCycles(graph, edges)
  for (const cycle of cycles) {
    report({
      rule: RULE.cycle,
      file: cycle.path[0],
      line: cycle.line,
      message: `存在循环依赖：${cycle.path.join(' -> ')}。`,
    })
  }

  violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule))
  return { ok: violations.length === 0, violations, modules: [...modules.keys()].sort(), edges, cycles }
}

/**
 * 读取真实项目的 src 目录：返回虚拟 map（.ts/.vue 内容）与全部存在文件（用于解析 css/json 等）。
 */
export function collectProjectSources(rootDir) {
  const root = path.resolve(rootDir)
  const srcDir = path.join(root, 'src')
  if (!fs.existsSync(srcDir)) throw new Error(`找不到源码目录：${srcDir}`)
  const sources = new Map()
  const existingFiles = []
  const visitDir = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        visitDir(full)
        continue
      }
      if (!entry.isFile()) continue
      const relative = normalizePath(path.relative(root, full).split(path.sep).join('/'))
      existingFiles.push(relative)
      if (SOURCE_PATTERN.test(relative)) sources.set(relative, fs.readFileSync(full, 'utf8'))
    }
  }
  visitDir(srcDir)
  return { sources, existingFiles }
}

export function formatViolation(violation) {
  const location = violation.line > 0 ? `${violation.file}:${violation.line}` : violation.file
  return `${location}  [${violation.rule}] ${violation.message}`
}

export function formatReport(result) {
  const lines = [`架构检查：${result.modules.length} 个模块，${result.edges.length} 条本地依赖。`]
  for (const violation of result.violations) lines.push(`  ✗ ${formatViolation(violation)}`)
  if (result.ok) lines.push('通过：分层边界、循环依赖、悬空引用、rpc 泛型与 Supabase SDK 边界均符合约定。')
  else lines.push(`失败：${result.violations.length} 处架构违规。`)
  return lines.join('\n')
}

function parseArgs(argv) {
  const options = { root: null, json: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--json') options.json = true
    else if (arg === '--root') {
      options.root = argv[index + 1]
      index++
    } else if (arg.startsWith('--root=')) options.root = arg.slice('--root='.length)
    else throw new Error(`未知参数：${arg}`)
  }
  return options
}

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  const root = options.root ? path.resolve(options.root) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const { sources, existingFiles } = collectProjectSources(root)
  const result = analyzeSources(sources, { existingFiles })
  if (options.json) console.log(JSON.stringify(result, null, 2))
  else console.log(formatReport(result))
  return result.ok ? 0 : 1
}

const entry = process.argv[1]
if (entry && path.resolve(entry).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(`架构检查无法执行：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 2
  }
}