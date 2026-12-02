import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { TRUST_LEVELS, satisfies } from '@building-in-one/bio-core'
import type { PluginManifest, TrustLevel } from '@building-in-one/bio-core'

import { CONTRACT_VERSION } from './services.ts'
import type { Host } from './host.ts'

/** 插件加载结果。 */
export interface PluginLoadOutcome {
  readonly id: string
  readonly status: 'loaded' | 'skipped' | 'failed'
  /** 未加载或失败的原因。成功时为 `undefined`。 */
  readonly reason?: string
  readonly trustLevel: TrustLevel
  /**
   * 降级说明：`recommends` 中未能满足的依赖。
   *
   * 插件仍然装载成功，但功能是裁剪的。**必须如实报告**——
   * 静默降级会让用户以为"提取图纸构件"这个功能坏了。
   */
  readonly degraded?: readonly string[]
}

/** 清单校验结果。 */
export type ManifestValidation =
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验一份插件清单。
 *
 * 校验失败**必须**显式失败并给出原因——一份写错的清单若被静默接受，
 * 会在很久之后以"插件行为异常"的形式暴露出来，那已经太晚了。
 */
export function validateManifest(input: unknown): ManifestValidation {
  if (!isRecord(input)) {
    return { ok: false, reason: '清单必须是对象' }
  }

  const id = input['id']
  if (typeof id !== 'string' || id.trim() === '') {
    return { ok: false, reason: '清单缺少合法的 id' }
  }

  const entry = input['entry']
  if (typeof entry !== 'string' || entry.trim() === '') {
    return { ok: false, reason: `插件 ${id} 缺少合法的 entry` }
  }

  const trust = input['trustLevel']
  if (trust !== undefined && !TRUST_LEVELS.includes(trust as TrustLevel)) {
    return {
      ok: false,
      reason: `插件 ${id} 的 trustLevel 非法：${JSON.stringify(trust)}（可选：${TRUST_LEVELS.join(' / ')}）`,
    }
  }

  const sdkRange = input['sdkRange']
  if (sdkRange !== undefined && typeof sdkRange !== 'string') {
    return { ok: false, reason: `插件 ${id} 的 sdkRange 必须是字符串` }
  }

  const requires = input['requires']
  if (requires !== undefined && (!Array.isArray(requires) || requires.some((r) => typeof r !== 'string'))) {
    return { ok: false, reason: `插件 ${id} 的 requires 必须是字符串数组` }
  }

  const recommends = input['recommends']
  if (
    recommends !== undefined &&
    (!Array.isArray(recommends) || recommends.some((r) => typeof r !== 'string'))
  ) {
    return { ok: false, reason: `插件 ${id} 的 recommends 必须是字符串数组` }
  }

  const capabilities = input['capabilities']
  if (
    capabilities !== undefined &&
    (!Array.isArray(capabilities) || capabilities.some((c) => typeof c !== 'string'))
  ) {
    return { ok: false, reason: `插件 ${id} 的 capabilities 必须是字符串数组` }
  }

  const provides = input['provides']
  if (
    provides !== undefined &&
    (!Array.isArray(provides) || provides.some((p) => typeof p !== 'string'))
  ) {
    return { ok: false, reason: `插件 ${id} 的 provides 必须是字符串数组` }
  }

  const config = input['config']
  if (config !== undefined && !isRecord(config)) {
    return { ok: false, reason: `插件 ${id} 的 config 必须是对象` }
  }

  const client = input['client']
  if (client !== undefined && (typeof client !== 'string' || client.trim() === '')) {
    return { ok: false, reason: `插件 ${id} 的 client 必须是非空字符串` }
  }

  const manifest: PluginManifest = {
    id,
    entry,
    ...(typeof input['name'] === 'string' ? { name: input['name'] } : {}),
    ...(typeof sdkRange === 'string' ? { sdkRange } : {}),
    ...(trust !== undefined ? { trustLevel: trust as TrustLevel } : {}),
    ...(capabilities !== undefined ? { capabilities: capabilities as string[] } : {}),
    ...(provides !== undefined ? { provides: provides as string[] } : {}),
    ...(requires !== undefined ? { requires: requires as string[] } : {}),
    ...(recommends !== undefined ? { recommends: recommends as string[] } : {}),
    ...(typeof client === 'string' ? { client } : {}),
    ...(config !== undefined ? { config: config as Record<string, unknown> } : {}),
    ...(input['disabled'] === true ? { disabled: true } : {}),
  }

  return { ok: true, manifest }
}

/**
 * 按 `requires` 做拓扑排序。
 *
 * 依赖缺失或存在环时**显式失败**——静默改变加载顺序会让插件在
 * 不可预测的时刻拿到未就绪的依赖。
 */
export function orderManifests(manifests: readonly PluginManifest[]): {
  ordered: PluginManifest[]
  error?: string
} {
  const byId = new Map<string, PluginManifest>()
  for (const manifest of manifests) {
    if (byId.has(manifest.id)) {
      return { ordered: [], error: `插件 id 重复：${manifest.id}` }
    }
    byId.set(manifest.id, manifest)
  }

  const ordered: PluginManifest[] = []
  const state = new Map<string, 'visiting' | 'done'>()

  const visit = (manifest: PluginManifest, trail: string[]): string | undefined => {
    const current = state.get(manifest.id)
    if (current === 'done') return undefined
    if (current === 'visiting') {
      return `插件依赖存在环：${[...trail, manifest.id].join(' → ')}`
    }
    state.set(manifest.id, 'visiting')
    for (const dependency of manifest.requires ?? []) {
      const target = byId.get(dependency)
      if (!target) {
        return `插件 ${manifest.id} 依赖的 ${dependency} 不在清单中`
      }
      const error = visit(target, [...trail, manifest.id])
      if (error) return error
    }
    // 软依赖：存在时也参与排序（保证被推荐者先就绪），缺失不报错
    for (const recommended of manifest.recommends ?? []) {
      const target = byId.get(recommended)
      if (!target) continue
      const error = visit(target, [...trail, manifest.id])
      if (error) return error
    }
    state.set(manifest.id, 'done')
    ordered.push(manifest)
    return undefined
  }

  for (const manifest of manifests) {
    const error = visit(manifest, [])
    if (error) return { ordered: [], error }
  }

  return { ordered }
}

/**
 * 把清单里的 `entry` 解析成可 `import` 的 URL。
 *
 * **两锚点解析**（ADR-0012 §六）：按 `pluginRoots` 顺序尝试，
 * 先命中的胜出。典型顺序是 **profile 目录 → 应用根目录**——
 * profile 可以带着自己的插件包（院级定制），但同一个包名仍能从应用根解析。
 *
 * 规则：
 *  - 绝对路径 / `file:` URL → 原样使用；
 *  - `./` 或 `../` 开头 → 相对**每个**锚点依次尝试，取第一个存在的；
 *  - 其余视为包名 → 用 `createRequire(锚点)` 解析。
 *
 * 全部锚点都失败时给出**可操作的**错误信息（列出试过哪些锚点），
 * 而不是把 Node 的底层报错抛出去。
 */
export function resolvePluginEntry(entry: string, pluginRoots: string | readonly string[]): string {
  const roots = typeof pluginRoots === 'string' ? [pluginRoots] : [...pluginRoots]
  if (roots.length === 0) throw new Error('解析插件入口时至少需要一个锚点目录')

  if (entry.startsWith('file:') || isAbsolute(entry)) return entry

  const attempts: string[] = []

  if (entry.startsWith('./') || entry.startsWith('../')) {
    for (const root of roots) {
      const candidate = resolvePath(root, entry)
      if (existsSync(candidate)) return pathToFileURL(candidate).href
      attempts.push(candidate)
    }
    throw new Error(
      `无法解析插件入口 ${JSON.stringify(entry)}。已尝试：\n` +
        attempts.map((path) => `  - ${path}`).join('\n'),
    )
  }

  for (const root of roots) {
    try {
      const require = createRequire(join(root, '__bio_plugin_resolver__.cjs'))
      return pathToFileURL(require.resolve(entry)).href
    } catch {
      attempts.push(root)
    }
  }

  throw new Error(
    `无法解析插件入口 ${JSON.stringify(entry)}（两锚点均失败）。已尝试的基准：\n` +
      attempts.map((path) => `  - ${path}`).join('\n') +
      `\n请确认该插件已安装在其中之一的依赖中。`,
  )
}

/**
 * 按清单加载插件。
 *
 * 加载顺序由 `requires` 的拓扑序决定；单个插件失败**不**中断其余插件，
 * 但失败原因会被如实报告——把"某个插件没起来"藏起来比失败更糟。
 */
export async function loadPlugins(
  host: Host,
  manifests: readonly unknown[],
): Promise<PluginLoadOutcome[]> {
  const outcomes: PluginLoadOutcome[] = []
  const validated: PluginManifest[] = []

  for (const input of manifests) {
    const result = validateManifest(input)
    if (!result.ok) {
      outcomes.push({
        id: isRecord(input) && typeof input['id'] === 'string' ? input['id'] : '<unknown>',
        status: 'failed',
        reason: result.reason,
        trustLevel: 'experimental',
      })
      continue
    }
    validated.push(result.manifest)
  }

  const { ordered, error } = orderManifests(validated)
  if (error) {
    for (const manifest of validated) {
      outcomes.push({
        id: manifest.id,
        status: 'failed',
        reason: error,
        trustLevel: manifest.trustLevel ?? 'community',
      })
    }
    return outcomes
  }

  const loadedIds = new Set<string>()
  for (const manifest of ordered) {
    const trustLevel = manifest.trustLevel ?? 'community'

    if (manifest.disabled) {
      outcomes.push({ id: manifest.id, status: 'skipped', reason: '已被禁用', trustLevel })
      continue
    }

    if (manifest.sdkRange && !satisfies(CONTRACT_VERSION, manifest.sdkRange)) {
      outcomes.push({
        id: manifest.id,
        status: 'skipped',
        reason: `契约版本 ${CONTRACT_VERSION} 不满足 ${manifest.sdkRange}`,
        trustLevel,
      })
      continue
    }

    const degraded = (manifest.recommends ?? []).filter(
      (id) => !loadedIds.has(id),
    )

    try {
      const specifier = resolvePluginEntry(manifest.entry, host.pluginRoot)
      const module = (await import(specifier)) as Record<string, unknown>
      const component = (module['default'] ?? module) as never
      const use = host.use as (c: unknown, config?: unknown) => PromiseLike<unknown>
      const fiber = use(component, manifest.config)
      await fiber

      host.bio.plugins.register({
        id: manifest.id,
        name: manifest.name ?? manifest.id,
        entry: manifest.entry,
        trustLevel,
        capabilities: manifest.capabilities ?? [],
        provides: manifest.provides ?? [],
        requires: manifest.requires ?? [],
        recommends: manifest.recommends ?? [],
      })

      loadedIds.add(manifest.id)
      outcomes.push({
        id: manifest.id,
        status: 'loaded',
        trustLevel,
        ...(degraded.length > 0 ? { degraded } : {}),
      })
    } catch (error) {
      outcomes.push({
        id: manifest.id,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
        trustLevel,
      })
    }
  }

  return outcomes
}


function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function isPackageRootMarker(pkgPath: string): boolean {
  if (!isExistingFile(pkgPath)) return false
  try {
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as unknown
    if (!isRecord(raw)) return false
    return (
      typeof raw['name'] === 'string' ||
      raw['bioPlugin'] !== undefined ||
      raw['exports'] !== undefined ||
      typeof raw['main'] === 'string' ||
      typeof raw['version'] === 'string'
    )
  } catch {
    return false
  }
}

/**
 * 解析插件的客户端模块到**文件路径**。
 *
 * `manifest.client` 相对**插件包根**（不是应用根）——它属于插件自己的产物。
 * 做法是先按两锚点解析 `entry` 找到插件包，再向上找 `package.json` 确定包根。
 *
 * 之所以不直接 join(应用根, client)：插件的客户端文件在它自己的包里，
 * 应用根下根本没有那个文件。这条与 `resolvePluginEntry` 的两锚点同源。
 */
export function resolvePluginClient(
  manifest: PluginManifest,
  pluginRoots: string | readonly string[],
): string | undefined {
  if (manifest.client === undefined) return undefined
  const roots = typeof pluginRoots === 'string' ? [pluginRoots] : [...pluginRoots]

  const entryUrl = resolvePluginEntry(manifest.entry, roots)
  let current = dirname(fileURLToPath(entryUrl))
  // 向上找包根（最多 6 层，避免异常目录结构下无限上溯）
  for (let depth = 0; depth < 6; depth++) {
    if (
      isExistingFile(join(current, 'bio.plugin.json')) ||
      isPackageRootMarker(join(current, 'package.json'))
    ) {
      return resolvePath(current, manifest.client)
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  throw new Error(
    `无法定位插件 ${manifest.id} 的包根（entry ${JSON.stringify(manifest.entry)}），` +
      `因此解析不了客户端模块 ${JSON.stringify(manifest.client)}。`,
  )
}
