/**
 * 运行时路径解析（同时兼容源码直跑 `node server.ts`、构建产物 `node dist/server.js`
 * 与未来独立 npm 分发包形态）。
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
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
 * 读取应用包根 `package.json` 的 `version`。
 *
 * 为什么不用 `createRequire(import.meta.url)('./package.json')`：源码直跑
 * （`server.ts`）时它恰好落在包根，但发布后的入口是 `<pkg>/dist/server.js`，
 * 相对路径会解析到 `dist/package.json`（不存在），于是 `/api/health` 与更新
 * 检查静默回退到写死的旧版本号。包根由 {@link resolvePackageRoot} 从入口
 * 向上定位，源码与 `dist/` 产物得到同一个答案。
 *
 * 读不到 / 解析失败 / `version` 不是非空字符串时**显式抛错**：启动失败比
 * 更新检查拿着一个假版本号更难排查，也不再静默回退。
 */
export function readPackageVersion(packageRoot: string): string {
  const file = join(packageRoot, 'package.json')
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`应用包根 package.json 必须是对象：${file}`)
  }
  const version = (parsed as { readonly version?: unknown }).version
  if (typeof version !== 'string' || version.trim() === '') {
    throw new Error(`应用包根 package.json 缺少可用的 version：${file}`)
  }
  return version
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

interface PackageManifestFromDisk {
  readonly main?: unknown
  readonly exports?: unknown
}

/**
 * 直接读盘取 package.json。
 *
 * 不能用 `createRequire(...).resolve()` / `Module._readPackage()`：Node 会把
 * package.json 的读取结果缓存在进程内，连"不存在"也会被记住。Bundle 是在服务端
 * **运行期**才安装到 `~/.bio/bundles` 的，启动时先查过一次的 `@building-in-one/fem-wasm`
 * 与 `@building-in-one/draft-wasm/*` 会一直命中"不存在"，切换到新装的 struct/cad 时
 * 求解器 fiber 构造失败。这里绕开 Node 的包缓存，始终以磁盘当前内容为准。
 */
function readPackageManifestFromDisk(pkgRoot: string): PackageManifestFromDisk | undefined {
  let text: string
  try {
    text = readFileSync(join(pkgRoot, 'package.json'), 'utf8')
  } catch {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return parsed as PackageManifestFromDisk
  } catch {
    return undefined
  }
}

/** 在 exports 条件对象中选出 CommonJS 可用的目标（忽略 types 等非运行时条件）。 */
function pickExportTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = pickExportTarget(item)
      if (target !== undefined) return target
    }
    return undefined
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const condition of ['node', 'require', 'default', 'import']) {
      if (!Object.hasOwn(record, condition)) continue
      const target = pickExportTarget(record[condition])
      if (target !== undefined) return target
    }
  }
  return undefined
}

function resolveExportedSubpath(exportsValue: unknown, subpath: string): string | undefined {
  if (typeof exportsValue === 'string' || Array.isArray(exportsValue)) {
    return subpath === '.' ? pickExportTarget(exportsValue) : undefined
  }
  if (exportsValue === null || typeof exportsValue !== 'object') return undefined
  const record = exportsValue as Record<string, unknown>
  const hasSubpathKeys = Object.keys(record).some((key) => key.startsWith('.'))
  if (!hasSubpathKeys) return subpath === '.' ? pickExportTarget(record) : undefined
  if (!Object.hasOwn(record, subpath)) return undefined
  return pickExportTarget(record[subpath])
}

function findExistingFile(basePath: string): string | undefined {
  const candidates = [
    basePath,
    `${basePath}.js`,
    `${basePath}.cjs`,
    `${basePath}.mjs`,
    `${basePath}.json`,
    `${basePath}.node`,
    join(basePath, 'index.js'),
    join(basePath, 'index.cjs'),
    join(basePath, 'index.mjs'),
    join(basePath, 'index.json'),
    join(basePath, 'index.node'),
  ]
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // 继续尝试下一个候选
    }
  }
  return undefined
}

/**
 * 绕开 Node 进程内包缓存、按 Node 的 node_modules 查找顺序和 exports/main
 * 规则从磁盘解析包入口。只支持本仓库需要的形式：普通/作用域包、精确子路径
 * （`.`, `./io`, `./geom`）与字符串/条件对象 exports。
 */
function resolveOptionalPackageEntryFromDisk(
  specifier: string,
  dir: string,
): string | undefined {
  const segments = specifier.split('/')
  const scoped = specifier.startsWith('@')
  const nameSegmentCount = scoped ? 2 : 1
  if (segments.length < nameSegmentCount) return undefined
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return undefined
  }
  const nameSegments = segments.slice(0, nameSegmentCount)
  const subpathSegments = segments.slice(nameSegmentCount)
  const subpath = subpathSegments.length === 0 ? '.' : `./${subpathSegments.join('/')}`

  let current = resolve(dir)
  for (;;) {
    const pkgRoot = join(current, 'node_modules', ...nameSegments)
    const manifest = readPackageManifestFromDisk(pkgRoot)
    if (manifest !== undefined) {
      let target: string | undefined
      if (manifest.exports !== undefined) {
        target = resolveExportedSubpath(manifest.exports, subpath)
      } else if (subpath === '.') {
        const mainValue = manifest.main
        const main =
          typeof mainValue === 'string' && mainValue.trim() !== '' ? mainValue.trim() : 'index.js'
        target = main.startsWith('./') ? main : `./${main}`
      } else {
        target = subpath
      }
      if (target !== undefined && target.startsWith('./')) {
        const basePath = resolve(pkgRoot, target)
        const within = relative(pkgRoot, basePath)
        if (within !== '' && !within.startsWith('..') && !within.startsWith(`..${sep}`)) {
          const found = findExistingFile(basePath)
          if (found !== undefined) {
            try {
              return realpathSync(found)
            } catch {
              return found
            }
          }
        }
      }
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/**
 * 按给定安装目录解析可选包（如 `~/.bio/bundles/node_modules` 里的 Bundle 内核）。
 * 与 `resolveOptionalPackageEntry` 同口径：找不到时返回 `undefined`，不抛异常。
 *
 * 先走 Node 解析（保持既有行为），失败后按磁盘内容再解析一次。后者是运行期
 * 安装 Bundle 所必需的：Node 会缓存"package.json 不存在"，而 Bundle 恰是在进程启动后
 * 才被 npm 装进来的。
 */
export function resolveOptionalPackageEntryFromDir(
  specifier: string,
  dir: string,
): string | undefined {
  try {
    const require = createRequire(join(dir, 'package.json'))
    const resolved = require.resolve(specifier)
    if (existsSync(resolved)) return resolved
  } catch {
    // Node 解析失败（含进程内 package.json 负缓存）时走磁盘兜底。
  }
  return resolveOptionalPackageEntryFromDisk(specifier, dir)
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
