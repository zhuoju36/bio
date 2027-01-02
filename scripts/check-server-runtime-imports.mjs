#!/usr/bin/env node
/**
 * 服务端运行时静态导入边界门禁（Layer 1）。
 *
 * 背景：`@building-in-one/bio-server`（`examples/bio-demo-web`）在桌面端打包
 * （`pnpm deploy --prod`）与独立 npm 安装时，只会安装 `package.json` 的
 * `dependencies`，不会安装 `devDependencies`（Bundle 与可选插件都在
 * `devDependencies` 中，运行时通过 Bundle/插件机制按需加载）。
 *
 * 一旦 `server.ts` 或其静态依赖的任意子模块出现对非 `dependencies` 包的顶层
 * 静态 `import` / `export ... from`，桌面端 `.exe` / `.dmg` 与独立 npm 安装
 * 就会在 ESM 链接阶段立刻报 `ERR_MODULE_NOT_FOUND` 崩溃退出。
 *
 * 本脚本从服务端运行时入口（`server.ts` / `solve-worker.ts` / `solve-sidecar.ts`
 * 以及编译产物 `dist/server.js` / `dist/src/solve-worker.js` / `dist/src/solve-sidecar.js`）
 * 递归追踪所有相对静态导入，断言全部外部裸包名都声明在 `dependencies` 中。
 *
 * 用法：
 *   node scripts/check-server-runtime-imports.mjs [--require-dist] [--root <repo-root>]
 *
 * 退出码：0 = 通过；1 = 发现违规或缺失编译产物；2 = 参数错误。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SOURCE_ENTRIES = [
  'examples/bio-demo-web/server.ts',
  'examples/bio-demo-web/src/solve-worker.ts',
  'examples/bio-demo-web/src/solve-sidecar.ts',
]

const DIST_ENTRIES = [
  'examples/bio-demo-web/dist/server.js',
  'examples/bio-demo-web/dist/src/solve-worker.js',
  'examples/bio-demo-web/dist/src/solve-sidecar.js',
]

/**
 * 剥离 JS/TS 注释与普通字符串外的噪声，避免注释中的示例代码触发误报。
 * 保留引号内容本身以便提取 import/export 的模块说明符。
 */
export function stripComments(source) {
  let out = ''
  let i = 0
  const n = source.length
  while (i < n) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i += 1
      while (i < n) {
        const cur = source[i]
        out += cur
        if (cur === '\\' && i + 1 < n) {
          out += source[i + 1]
          i += 2
          continue
        }
        i += 1
        if (cur === quote) break
      }
      continue
    }
    if (ch === '/' && next === '/') {
      i += 2
      while (i < n && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

/**
 * 提取文件中的顶层静态运行时 `import` / `export ... from` 说明符（跳过 `import type` / `export type`）。
 */
export function extractStaticRuntimeSpecifiers(source, isTypeScript) {
  const cleaned = stripComments(source)
  const specifiers = []

  // 1. import ... from 'spec' / export ... from 'spec'
  // 严格限定合法的 ESM 绑定子句（默认 / 命名空间 / 花括号列表及其组合），
  // 绝不跨越语句或函数体把 `export function ... payload['from']` 误判成 `export ... from`。
  const bindingClause =
    '(?:\\*(?:\\s+as\\s+[A-Za-z_$][\\w$]*)?|\\{[^};=()\\[\\]]*\\}|[A-Za-z_$][\\w$]*(?:\\s*,\\s*(?:\\*\\s+as\\s+[A-Za-z_$][\\w$]*|\\{[^};=()\\[\\]]*\\}))?)'
  const fromPattern = new RegExp(
    `(?:^|[\\n;])\\s*(import|export)\\s+(?!type(?:\\s*\\{|\\s+\\*|\\s+[A-Za-z_$]))(${bindingClause})\\s+from\\s*['"]([^'"\\r\\n]+)['"]`,
    'g',
  )
  for (const match of cleaned.matchAll(fromPattern)) {
    const clause = match[2] ?? ''
    const spec = match[3]
    if (!spec) continue
    // TS 中 `import { type Foo, type Bar } from 'pkg'` 也会被完全擦除。
    if (isTypeScript && isAllTypeNamedClause(clause)) continue
    specifiers.push(spec)
  }

  // 2. 副作用导入：import 'spec'
  const sideEffectPattern = /(?:^|[\n;])\s*import\s*['"]([^'"\r\n]+)['"]/g
  for (const match of cleaned.matchAll(sideEffectPattern)) {
    const spec = match[1]
    if (spec) specifiers.push(spec)
  }

  return specifiers
}

function isAllTypeNamedClause(clause) {
  const trimmed = clause.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false
  const inner = trimmed.slice(1, -1).trim()
  if (inner === '') return true
  const items = inner
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
  return items.length > 0 && items.every((item) => /^type\s+/.test(item))
}

/** 将裸包说明符归一为 npm 包名；相对/绝对/`node:` 返回 null。 */
export function packageNameOf(specifier) {
  if (
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('node:') ||
    specifier.startsWith('file:')
  ) {
    return null
  }
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier
  }
  return parts[0] ?? null
}

function resolveRelativeFile(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier)
  const candidates = [base]
  const ext = extname(base)
  if (ext === '.js' && extname(fromFile) === '.ts') {
    candidates.push(base.slice(0, -3) + '.ts')
  }
  if (ext === '') {
    candidates.push(`${base}.ts`, `${base}.js`, `${base}.mjs`, join(base, 'index.ts'), join(base, 'index.js'))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * 从指定入口列表递归检查静态运行时导入闭包。
 */
export function checkRuntimeImportGraph({ repoRoot, entryRelativePaths, dependencies, devDependencies }) {
  const visited = new Set()
  const violations = []
  const queue = []

  for (const rel of entryRelativePaths) {
    const abs = join(repoRoot, rel)
    if (!existsSync(abs)) continue
    queue.push({ file: abs, chain: [rel] })
  }

  while (queue.length > 0) {
    const current = queue.shift()
    if (visited.has(current.file)) continue
    visited.add(current.file)

    const source = readFileSync(current.file, 'utf8')
    const isTs = extname(current.file) === '.ts'
    const specifiers = extractStaticRuntimeSpecifiers(source, isTs)

    for (const spec of specifiers) {
      if (spec.startsWith('.')) {
        const target = resolveRelativeFile(current.file, spec)
        if (target !== null && !visited.has(target)) {
          queue.push({
            file: target,
            chain: [...current.chain, relative(repoRoot, target).replaceAll('\\', '/')],
          })
        }
        continue
      }
      const pkgName = packageNameOf(spec)
      if (pkgName === null) continue
      if (!dependencies.has(pkgName)) {
        violations.push({
          specifier: spec,
          packageName: pkgName,
          inDevDependencies: devDependencies.has(pkgName),
          chain: current.chain,
        })
      }
    }
  }

  return { visitedCount: visited.size, violations }
}

function main() {
  const argv = process.argv.slice(2)
  const requireDist = argv.includes('--require-dist')
  const rootIndex = argv.indexOf('--root')
  if (rootIndex !== -1 && argv[rootIndex + 1] === undefined) {
    console.error('[server-imports] --root 需要一个目录参数')
    process.exit(2)
  }
  const repoRoot = resolve(
    rootIndex === -1 ? fileURLToPath(new URL('..', import.meta.url)) : argv[rootIndex + 1],
  )

  const pkgPath = join(repoRoot, 'examples', 'bio-demo-web', 'package.json')
  if (!existsSync(pkgPath)) {
    console.error(`[server-imports] 找不到 ${pkgPath}`)
    process.exit(2)
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const dependencies = new Set(Object.keys(pkg.dependencies ?? {}))
  const devDependencies = new Set(Object.keys(pkg.devDependencies ?? {}))

  const srcResult = checkRuntimeImportGraph({
    repoRoot,
    entryRelativePaths: SOURCE_ENTRIES,
    dependencies,
    devDependencies,
  })

  const hasDist = existsSync(join(repoRoot, DIST_ENTRIES[0]))
  if (requireDist && !hasDist) {
    console.error(`[server-imports] 缺少编译产物 ${DIST_ENTRIES[0]}，请先执行 pnpm run build。`)
    process.exit(1)
  }

  const distResult = hasDist
    ? checkRuntimeImportGraph({
        repoRoot,
        entryRelativePaths: DIST_ENTRIES,
        dependencies,
        devDependencies,
      })
    : null

  const allViolations = [
    ...srcResult.violations.map((v) => ({ phase: 'src', ...v })),
    ...(distResult ? distResult.violations.map((v) => ({ phase: 'dist', ...v })) : []),
  ]

  if (allViolations.length > 0) {
    console.error(
      `[server-imports] ❌ 发现 ${allViolations.length} 处不在 @building-in-one/bio-server dependencies 中的静态运行时导入：`,
    )
    for (const v of allViolations) {
      const origin = v.inDevDependencies ? '位于 devDependencies（可选插件/Bundle）' : '未在 package.json 声明'
      console.error(`  - [${v.phase}] ${v.chain.join(' -> ')} -> ${v.specifier}（${v.packageName}：${origin}）`)
    }
    console.error(
      '\n修复方向：若该包为服务端必需依赖，加入 examples/bio-demo-web/package.json 的 dependencies；' +
        '若为可选 Bundle 插件，改为运行期按需动态 import()（并优先通过激活 profile 清单解析）。',
    )
    process.exit(1)
  }

  const distSummary = distResult
    ? `，dist 运行时图 ${distResult.visitedCount} 个文件`
    : '（未检测到 dist，仅检查了源码图；构建后自动覆盖 dist）'
  console.log(
    `[server-imports] ✓ 源码运行时图 ${srcResult.visitedCount} 个文件${distSummary}：全部静态外部导入均在 dependencies 内。`,
  )
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
