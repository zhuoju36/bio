import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { resolvePluginEntry } from './manifest.ts'

export interface PackageJsonMeta {
  readonly name?: string
  readonly version?: string
  readonly description?: string
  readonly bioPlugin?: unknown
  readonly bioBundle?: unknown
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

/** 判断规范化后的目标路径是否严格位于基准目录之内。 */
export function isPathInside(baseRealPath: string, targetRealPath: string): boolean {
  const rel = relative(baseRealPath, targetRealPath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function readJsonFile(
  filePath: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    const raw = readFileSync(filePath, 'utf8')
    return { ok: true, value: JSON.parse(raw) as unknown }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export function resolveEnvOrAppDir(
  envKey: string,
  subDirName: string,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  const override = env[envKey]?.trim()
  if (override) return resolvePath(override)

  if (platform === 'win32') {
    const appData = env['APPDATA']?.trim()
    if (appData) return join(appData, 'BiO', subDirName)
    return join(home, 'AppData', 'Roaming', 'BiO', subDirName)
  }
  return join(home, '.bio', subDirName)
}

export function parsePackageJsonMeta(dir: string): {
  meta?: PackageJsonMeta
  error?: string
} {
  const pkgPath = join(dir, 'package.json')
  if (!isExistingFile(pkgPath)) return {}
  const parsed = readJsonFile(pkgPath)
  if (!parsed.ok) {
    return { error: `解析 package.json 失败：${parsed.error}` }
  }
  if (!isRecord(parsed.value)) {
    return { error: 'package.json 顶层必须是 JSON 对象' }
  }
  const obj = parsed.value
  return {
    meta: {
      ...(typeof obj['name'] === 'string' ? { name: obj['name'] } : {}),
      ...(typeof obj['version'] === 'string' ? { version: obj['version'] } : {}),
      ...(typeof obj['description'] === 'string' ? { description: obj['description'] } : {}),
      ...(obj['bioPlugin'] !== undefined ? { bioPlugin: obj['bioPlugin'] } : {}),
      ...(obj['bioBundle'] !== undefined ? { bioBundle: obj['bioBundle'] } : {}),
    },
  }
}

function pickExportsTarget(value: unknown, depth = 0): string | undefined {
  if (typeof value === 'string') return value
  if (!isRecord(value) || depth > 3) return undefined
  if (value['.'] !== undefined) {
    return pickExportsTarget(value['.'], depth + 1)
  }
  for (const key of ['import', 'node', 'default', 'require']) {
    if (value[key] !== undefined) {
      const hit = pickExportsTarget(value[key], depth + 1)
      if (hit !== undefined) return hit
    }
  }
  return undefined
}

function resolvePackageDefaultEntry(realRoot: string): string | undefined {
  const pkgPath = join(realRoot, 'package.json')
  const parsed = readJsonFile(pkgPath)
  if (!parsed.ok || !isRecord(parsed.value)) return undefined
  const obj = parsed.value
  const exportTarget = obj['exports'] !== undefined ? pickExportsTarget(obj['exports']) : undefined
  if (exportTarget !== undefined) {
    return resolvePath(realRoot, exportTarget)
  }
  if (typeof obj['main'] === 'string' && obj['main'].trim() !== '') {
    return resolvePath(realRoot, obj['main'].trim())
  }
  const indexJs = join(realRoot, 'index.js')
  if (isExistingFile(indexJs)) return indexJs
  return undefined
}

/** 解析并校验包内入口，保证解析后位于包自身根目录之内，返回 file:// URL。 */
export function resolveContainedEntry(
  rawEntry: string,
  realRoot: string,
  packageName: string | undefined,
  hasPackageJson: boolean,
  label = '插件',
): string {
  let resolvedPath: string
  if (rawEntry.startsWith('file:')) {
    resolvedPath = fileURLToPath(rawEntry)
  } else if (isAbsolute(rawEntry)) {
    resolvedPath = rawEntry
  } else if (rawEntry === '.' || (packageName !== undefined && rawEntry === packageName)) {
    if (!hasPackageJson) {
      throw new Error(`入口为 "${rawEntry}" 但目录缺少 package.json`)
    }
    const candidate = resolvePackageDefaultEntry(realRoot)
    if (candidate === undefined) {
      try {
        resolvedPath = createRequire(join(realRoot, 'package.json')).resolve(realRoot)
      } catch {
        throw new Error(`无法解析包 ${packageName ?? realRoot} 的默认入口 "${rawEntry}"`)
      }
    } else {
      resolvedPath = candidate
    }
  } else if (rawEntry.startsWith('./') || rawEntry.startsWith('../')) {
    const resolvedUrl = resolvePluginEntry(rawEntry, realRoot)
    resolvedPath = fileURLToPath(resolvedUrl)
  } else {
    throw new Error(
      `外部${label}入口必须是包自身相对路径或 "."（收到 ${JSON.stringify(rawEntry)}）`,
    )
  }

  if (!isExistingFile(resolvedPath)) {
    throw new Error(`${label}入口文件不存在或不是文件：${resolvedPath}`)
  }
  const realEntry = realpathSync(resolvedPath)
  if (!isPathInside(realRoot, realEntry)) {
    throw new Error(`${label}入口越界（禁止逃逸${label}目录）：${rawEntry}`)
  }
  return pathToFileURL(realEntry).href
}

export function safeReaddir(dir: string): readonly string[] {
  try {
    return readdirSync(dir).sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

export function collectNodeModulesCandidates(rootDir: string): readonly string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const nodeModulesDir = join(rootDir, 'node_modules')
  if (!existsSync(nodeModulesDir)) return candidates

  const addCandidate = (dir: string) => {
    try {
      const real = realpathSync(dir)
      if (!seen.has(real) && lstatSync(real).isDirectory()) {
        seen.add(real)
        candidates.push(dir)
      }
    } catch {
      // 忽略坏软链，后续扫描若在 dependencies 显式声明再报错
    }
  }

  const rootPkgPath = join(rootDir, 'package.json')
  const resolvedNodeModulesDir = resolvePath(nodeModulesDir)
  if (isExistingFile(rootPkgPath)) {
    const parsed = readJsonFile(rootPkgPath)
    if (parsed.ok && isRecord(parsed.value) && isRecord(parsed.value['dependencies'])) {
      for (const depName of Object.keys(parsed.value['dependencies']).sort((a, b) =>
        a.localeCompare(b),
      )) {
        if (
          depName === '' ||
          depName.startsWith('/') ||
          depName.includes('..') ||
          depName.includes('\\') ||
          isAbsolute(depName)
        ) {
          continue
        }
        const depDir = join(nodeModulesDir, ...depName.split('/'))
        const relToNodeModules = relative(resolvedNodeModulesDir, resolvePath(depDir))
        if (
          relToNodeModules === '' ||
          relToNodeModules.startsWith('..') ||
          isAbsolute(relToNodeModules)
        ) {
          continue
        }
        if (existsSync(depDir)) {
          addCandidate(depDir)
        } else {
          candidates.push(depDir)
        }
      }
    }
  }

  for (const entry of safeReaddir(nodeModulesDir)) {
    if (entry.startsWith('.')) continue
    const entryPath = join(nodeModulesDir, entry)
    if (entry.startsWith('@')) {
      for (const scoped of safeReaddir(entryPath)) {
        if (scoped.startsWith('.')) continue
        addCandidate(join(entryPath, scoped))
      }
    } else {
      addCandidate(entryPath)
    }
  }

  return candidates
}

/** 按 `node_modules` 显式依赖 + 顶层 drop-in 目录收集去重候选目录。 */
export function scanPackageOrDropinDir<TEntry, TError extends { location: string; id?: string }>(
  rootDir: string,
  inspectCandidate: (
    candidateDir: string,
    source: 'user-package' | 'user-dropin',
  ) => { entry?: TEntry; error?: TError } | null,
  getId: (entry: TEntry) => string,
  onDuplicateId: (location: string, id: string) => TError,
): {
  readonly normalizedDir: string
  readonly exists: boolean
  readonly entries: readonly TEntry[]
  readonly errors: readonly TError[]
} {
  const normalizedDir = resolvePath(rootDir)
  if (!existsSync(normalizedDir)) {
    return { normalizedDir, exists: false, entries: [], errors: [] }
  }

  const entries: TEntry[] = []
  const errors: TError[] = []
  const seenRoots = new Set<string>()
  const seenIds = new Set<string>()

  const visit = (dir: string, source: 'user-package' | 'user-dropin') => {
    try {
      const real = realpathSync(dir)
      if (seenRoots.has(real)) return
      seenRoots.add(real)
    } catch {
      // 目录不存在或坏软链，交给 inspectCandidate 记录错误
    }

    const outcome = inspectCandidate(dir, source)
    if (outcome === null) return
    if (outcome.error !== undefined) {
      errors.push(outcome.error)
      return
    }
    if (outcome.entry !== undefined) {
      const id = getId(outcome.entry)
      if (seenIds.has(id)) {
        errors.push(onDuplicateId(dir, id))
        return
      }
      seenIds.add(id)
      entries.push(outcome.entry)
    }
  }

  for (const pkgDir of collectNodeModulesCandidates(normalizedDir)) {
    visit(pkgDir, 'user-package')
  }

  for (const name of safeReaddir(normalizedDir)) {
    if (name === 'node_modules' || name === 'package.json' || name === 'package-lock.json') {
      continue
    }
    if (name.startsWith('.')) continue
    const candidate = join(normalizedDir, name)
    try {
      const stat = lstatSync(candidate)
      if (!stat.isDirectory() && !stat.isSymbolicLink()) continue
    } catch {
      continue
    }
    visit(candidate, 'user-dropin')
  }

  return { normalizedDir, exists: true, entries, errors }
}
