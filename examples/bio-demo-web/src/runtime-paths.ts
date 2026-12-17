/**
 * 运行时路径解析（同时兼容源码直跑 `node server.ts`、构建产物 `node dist/server.js`
 * 与未来独立 npm 分发包形态）。
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_PACKAGE_ROOT_ASCENT = 6

function findPackageRootUpward(startDir: string): string | undefined {
  let current = resolve(startDir)
  for (let depth = 0; depth < MAX_PACKAGE_ROOT_ASCENT; depth++) {
    if (existsSync(join(current, 'package.json'))) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

/**
 * 从调用方 `import.meta.url` 向上定位包含 `package.json` 的包根目录。
 *
 * 无论是 `examples/bio-demo-web/server.ts`、`examples/bio-demo-web/dist/server.js`，
 * 还是 `src/*.ts` / `dist/src/*.js`，均解析到同一个应用包根目录。
 */
export function resolvePackageRoot(fromUrl: string): string {
  const startDir = dirname(fileURLToPath(fromUrl))
  const found = findPackageRootUpward(startDir)
  if (found !== undefined) return found
  throw new Error(`无法从 ${startDir} 向上定位应用包根目录（未找到 package.json）。`)
}

/**
 * 解析同目录兄弟脚本（如 Worker / Sidecar 入口）。
 *
 * `tsc` 的 `rewriteRelativeImportExtensions` 只改写静态 `import`/`export`，
 * 不会改写 `new URL('./foo.ts', import.meta.url)`；本函数保证源码直跑加载 `.ts`，
 * 编译到 `dist/` 后加载同名 `.js`。
 */
export function resolveSiblingScript(fromUrl: string, stem: string): URL {
  const prefersTs = fileURLToPath(fromUrl).endsWith('.ts')
  const candidates = prefersTs ? [`./${stem}.ts`, `./${stem}.js`] : [`./${stem}.js`, `./${stem}.ts`]
  for (const rel of candidates) {
    const candidate = new URL(rel, fromUrl)
    if (existsSync(fileURLToPath(candidate))) {
      return candidate
    }
  }
  return new URL(candidates[0]!, fromUrl)
}

/**
 * 通过 Node 包解析定位依赖包根目录，找不到且提供了 monorepo 回退路径时才回退。
 */
export function resolvePackageRootByName(
  pkgName: string,
  fromUrl: string,
  monorepoFallback?: string,
): string {
  try {
    const require = createRequire(fromUrl)
    const entryDir = dirname(require.resolve(pkgName))
    const found = findPackageRootUpward(entryDir)
    if (found !== undefined) return found
  } catch {
    // 尝试回退路径（例如测试夹具未显式声明在当前包依赖中时）
  }
  if (monorepoFallback !== undefined && existsSync(monorepoFallback)) {
    return resolve(monorepoFallback)
  }
  throw new Error(`无法解析依赖包 ${pkgName} 的根目录。`)
}

/**
 * 解析内部依赖包编译产物目录（`<pkgRoot>/dist`）。
 */
export function resolvePackageDistDir(
  pkgName: string,
  fromUrl: string,
  monorepoFallback?: string,
): string {
  return join(resolvePackageRootByName(pkgName, fromUrl, monorepoFallback), 'dist')
}

/**
 * 解析随包或仓库文档资源目录（`ai-tools` / `ai-rules` 等）。
 *
 * 查找顺序：显式环境变量 → 包内 `assets/<subpath>` → monorepo `../../docs/<subpath>`。
 */
export function resolveBundledOrDocsDir(
  packageRoot: string,
  subpath: string,
  envVar?: string,
): string {
  if (envVar !== undefined) {
    const configured = process.env[envVar]?.trim()
    if (configured) return resolve(configured)
  }
  const bundled = join(packageRoot, 'assets', subpath)
  if (existsSync(bundled)) return bundled
  return resolve(packageRoot, '../../docs', subpath)
}

/**
 * 尝试通过 Node 包解析定位可选依赖的入口文件绝对路径（如随包分发的 WASM 包）。
 * 包未安装或导出不存在时返回 `undefined`，不抛异常。
 */
export function resolveOptionalPackageEntry(
  specifier: string,
  fromUrl: string,
): string | undefined {
  try {
    const require = createRequire(fromUrl)
    const resolved = require.resolve(specifier)
    return existsSync(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}

/**
 * 按给定安装目录解析可选包（如 `~/.bio/suites/node_modules` 里的套件内核）。
 * 与 `resolveOptionalPackageEntry` 同口径：找不到时返回 `undefined`，不抛异常。
 */
export function resolveOptionalPackageEntryFromDir(
  specifier: string,
  dir: string,
): string | undefined {
  try {
    const require = createRequire(join(dir, 'package.json'))
    const resolved = require.resolve(specifier)
    return existsSync(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}

/**
 * 解析内置 CAD 示例图纸目录（优先包内 `assets/draft-fixtures`，其次 `@building-in-one/bio-draft/test-fixtures`）。
 */
export function resolveDraftFixturesDir(packageRoot: string, fromUrl: string): string {
  const bundled = join(packageRoot, 'assets', 'draft-fixtures')
  if (existsSync(bundled)) return bundled
  const draftRoot = resolvePackageRootByName(
    '@building-in-one/bio-draft',
    fromUrl,
    resolve(packageRoot, '../../packages/bio-draft'),
  )
  return join(draftRoot, 'test-fixtures')
}
