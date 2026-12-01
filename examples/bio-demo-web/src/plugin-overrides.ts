/**
 * **插件开关**（按 profile 持久化的禁用集合）与纯函数。
 *
 * ## 为什么是 profile 之外的一层，而不是改 `profiles.ts`
 *
 * profile 是**代码里的命名组合**（ADR-0012），它回答"这套工作环境该装什么"；
 * 插件开关是**实例数据**（这台机器 / 这个用户把其中哪些关掉了）。把开关写回
 * `profiles.ts` 会让"改代码"和"用户偏好"混在一起：升级 profile 定义时要么
 * 覆盖用户选择，要么必须猜哪些是被用户改过的。
 *
 * 所以这里只保存**禁用 id 列表**，按 profile id 分组：
 *
 * ```json
 * { "version": 1, "profiles": { "struct": ["bio-plugin-ai"] } }
 * ```
 *
 * 存储的是 id 而不是整个清单：与 `active-profile.json` 同一条约定——数据文件
 * 不复制代码里的定义，profile 改了（新增/删除插件）之后数据仍然可解释。
 *
 * ## 启用语义
 *
 * 装配时把禁用项从清单里**过滤掉**再交给 runtime（而不是写
 * `manifest.disabled`）：runtime 对空层没有额外语义，过滤后也不会在装配报告
 * 里留下"被禁用"的噪声——`GET /api/plugins` 自己给出完整的开关表（含禁用项），
 * 那是唯一权威清单。
 *
 * ## 不变量（由 `cascadeDisable` / `setDisabled` / `normalizeOverrides` 维护）
 *
 * 1. **至少保留一个启用插件**：不允许把最后一个关掉（runtime 装不出空 profile）；
 * 2. **硬依赖闭包**：禁用 P 时，所有（传递）`requires` 含 P 的插件一起禁用；
 * 3. **文件里的禁用集合必须是闭包**：手工编辑/旧版本文件可能不闭合，读入时
 *    由 {@link normalizeOverrides} 补全并报告，而不是让启动装配失败。
 */

import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import type { BioProfile, PluginManifest, ProfileLayer } from '@building-in-one/bio-core'
import type { ApplyReport } from '@building-in-one/bio-host'

/** 持久化文件名（在 `DATA_DIR` 下）。 */
export const PLUGIN_OVERRIDES_FILE = 'plugin-overrides.json'

/** 当前文件格式版本；未知版本按"空覆盖"处理（见 `readPluginOverrides`）。 */
export const PLUGIN_OVERRIDES_VERSION = 1

/**
 * 持久化的插件开关。
 *
 * `profiles` 的值是**该 profile 被禁用的插件 id**（顺序与 profile 清单一致）。
 * 不存启用列表：默认全部启用，只记"关掉了什么"，新增插件不会被历史数据误关。
 */
export interface PluginOverrides {
  readonly version: typeof PLUGIN_OVERRIDES_VERSION
  readonly profiles: Readonly<Record<string, readonly string[]>>
}

/** 空覆盖：所有 profile 全部启用。 */
export const EMPTY_PLUGIN_OVERRIDES: PluginOverrides = {
  version: PLUGIN_OVERRIDES_VERSION,
  profiles: {},
}

/** `readPluginOverrides` 的告警出口（读坏文件不抛异常，但必须让人知道）。 */
export interface ReadPluginOverridesOptions {
  readonly warn?: (message: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 读 `DATA_DIR/plugin-overrides.json`。
 *
 * 缺文件是正常启动路径（全部启用）；坏 JSON / 未知版本 / 字段畸形一律返回
 * **空覆盖**并 warning——这是可恢复的用户数据，不能让服务起不来（与
 * `active-profile.json` 的损坏处理同口径）。
 */
export function readPluginOverrides(
  dataDir: string,
  options: ReadPluginOverridesOptions = {},
): PluginOverrides {
  const warn = options.warn ?? (() => {})
  const path = join(dataDir, PLUGIN_OVERRIDES_FILE)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    // 只有"文件不存在"是正常路径；权限/IO 错误要报告，而不是当成"没配过"。
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_PLUGIN_OVERRIDES
    warn(
      `读取 ${path} 失败（${error instanceof Error ? error.message : String(error)}）；` +
        '本次按"全部插件启用"处理。',
    )
    return EMPTY_PLUGIN_OVERRIDES
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    warn(
      `${path} 不是合法 JSON；本次按"全部插件启用"处理。` +
        '（下次在设置页改插件开关会覆盖它。）',
    )
    return EMPTY_PLUGIN_OVERRIDES
  }
  if (!isRecord(parsed)) {
    warn(`${path} 顶层必须是 JSON 对象；本次按"全部插件启用"处理。`)
    return EMPTY_PLUGIN_OVERRIDES
  }
  if (parsed['version'] !== PLUGIN_OVERRIDES_VERSION) {
    warn(
      `${path} 的 version 是 ${String(parsed['version'])}；` +
        `只认识 ${PLUGIN_OVERRIDES_VERSION}，本次按"全部插件启用"处理。`,
    )
    return EMPTY_PLUGIN_OVERRIDES
  }
  const rawProfiles = parsed['profiles']
  if (!isRecord(rawProfiles)) {
    warn(`${path} 缺少 profiles 对象；本次按"全部插件启用"处理。`)
    return EMPTY_PLUGIN_OVERRIDES
  }

  const profiles: Record<string, readonly string[]> = {}
  for (const [profileId, rawIds] of Object.entries(rawProfiles)) {
    if (profileId.trim() === '') {
      warn(`${path} 里有空的 profile id，已忽略该条。`)
      continue
    }
    if (!Array.isArray(rawIds)) {
      warn(`${path} 里 profile「${profileId}」的值不是数组，已忽略该条。`)
      continue
    }
    const ids: string[] = []
    const seen = new Set<string>()
    let dropped = 0
    for (const item of rawIds) {
      if (typeof item !== 'string' || item.trim() === '') {
        dropped += 1
        continue
      }
      const id = item.trim()
      if (seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
    if (dropped > 0) {
      warn(`${path} 里 profile「${profileId}」有 ${dropped} 个空/非字符串 id，已忽略。`)
    }
    profiles[profileId] = ids
  }
  return { version: PLUGIN_OVERRIDES_VERSION, profiles }
}

/**
 * 原子写 `DATA_DIR/plugin-overrides.json`（临时文件 + rename）。
 *
 * 失败**抛可操作错误**：调用方必须把"开关已生效但没保存"如实报告出来，
 * 而不是让界面显示成功、重启后又恢复（那是更难诊断的假成功）。
 */
export function writePluginOverrides(dataDir: string, overrides: PluginOverrides): void {
  const path = join(dataDir, PLUGIN_OVERRIDES_FILE)
  try {
    mkdirSync(dataDir, { recursive: true })
  } catch (error) {
    throw new Error(
      `创建数据目录 ${dataDir} 失败（${messageOf(error)}）；插件开关没有保存。` +
        '请检查 BIO_DATA_DIR 是否可写。',
    )
  }
  // profile 键排序：同一份内容每次写出同一顺序，评审/备份时 diff 才有意义。
  const profiles: Record<string, readonly string[]> = {}
  for (const key of Object.keys(overrides.profiles).sort()) {
    profiles[key] = [...(overrides.profiles[key] ?? [])]
  }
  const body = `${JSON.stringify({ version: PLUGIN_OVERRIDES_VERSION, profiles }, null, 2)}\n`
  const temporary = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, body, 'utf8')
    renameSync(temporary, path)
  } catch (error) {
    // 写一半失败时清掉临时文件；清理失败不能掩盖原始错误。
    try {
      rmSync(temporary, { force: true })
    } catch {
      // 忽略：临时文件残留不影响正确性，下次写入会覆盖。
    }
    throw new Error(
      `写入 ${path} 失败（${messageOf(error)}）；插件开关没有保存。` +
        '请检查数据目录是否可写。',
    )
  }
}

/** 某个 profile 被禁用的 id（读不到就是空数组）。 */
export function disabledIdsForProfile(
  overrides: PluginOverrides,
  profileId: string,
): readonly string[] {
  return overrides.profiles[profileId] ?? []
}

/**
 * profile 里的插件 id（按清单层顺序去重）。
 *
 * 同 id 出现在后层时位置仍是第一次出现的位置——与 `composeProfile` 的
 * `Map.set` 保留插入序一致；顺序稳定让按钮/表格不随装配报告抖动。
 */
export function profilePluginIds(profile: BioProfile): readonly string[] {
  return [...manifestsById(profile).keys()]
}

function manifestsById(profile: BioProfile): Map<string, PluginManifest> {
  const byId = new Map<string, PluginManifest>()
  for (const layer of profile.layers) {
    for (const manifest of layer.manifests) byId.set(manifest.id, manifest)
  }
  return byId
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把输入规范化到该 profile 的已知 id：去空、去重、按清单顺序。
 *
 * 未知 id 单独返回，由调用方决定"warning 还是丢弃"——本模块的契约是
 * **不让拼写错误永久留在文件里**（否则用户下次看到一个永远关不掉的幽灵项）。
 */
function normalizeDisabledIds(
  profile: BioProfile,
  disabledIds: readonly string[],
): { readonly disabled: readonly string[]; readonly unknown: readonly string[] } {
  const byId = manifestsById(profile)
  const wanted = new Set<string>()
  const unknown: string[] = []
  const seenUnknown = new Set<string>()
  for (const raw of disabledIds) {
    const id = raw.trim()
    if (id === '') continue
    if (!byId.has(id)) {
      if (!seenUnknown.has(id)) {
        seenUnknown.add(id)
        unknown.push(id)
      }
      continue
    }
    wanted.add(id)
  }
  return {
    disabled: [...byId.keys()].filter((id) => wanted.has(id)),
    unknown,
  }
}

function unknownIdsWarning(profile: BioProfile, unknown: readonly string[]): string {
  return (
    `profile「${profile.name}」的禁用列表含未知插件：${unknown.join(' / ')}；已忽略` +
    `（可用：${profilePluginIds(profile).join(' / ')}）。`
  )
}

/** 一次过滤后的结果。 */
export interface AppliedOverrides {
  /** 过滤后的 profile（只读副本；层顺序不变，空层已去掉）。 */
  readonly profile: BioProfile
  /** 实际生效的禁用 id（按 profile 清单顺序）。 */
  readonly disabled: readonly string[]
  readonly warnings: readonly string[]
}

/**
 * 按禁用集合过滤 profile 的清单。
 *
 * - 只删 manifests，不改 `requires` / `config` / 层顺序；
 * - 整层被过滤空时去掉该层（runtime 不区分"空层"和"没有层"，留着只会让
 *   装配报告/客户端模块推导多一次无意义遍历）；
 * - 禁用集合本身先规范化（未知 id 丢弃并 warning）。
 *
 * 注意：本函数**不做** `requires` 闭包——闭包是 `cascadeDisable` 的职责；
 * 这里只回答"给定禁用集合，环境长什么样"。
 */
export function applyOverrides(
  profile: BioProfile,
  disabledIds: readonly string[],
): AppliedOverrides {
  const normalized = normalizeDisabledIds(profile, disabledIds)
  const warnings: string[] = []
  if (normalized.unknown.length > 0) {
    warnings.push(unknownIdsWarning(profile, normalized.unknown))
  }
  const disabled = new Set(normalized.disabled)
  const layers: ProfileLayer[] = []
  for (const layer of profile.layers) {
    const manifests = layer.manifests.filter((manifest) => !disabled.has(manifest.id))
    if (manifests.length === 0) continue
    layers.push({ ...layer, manifests })
  }
  if (layers.length === 0) {
    warnings.push(
      `profile「${profile.name}」的插件全部被禁用；运行时装配会失败（至少保留一个启用插件）。`,
    )
  }
  return {
    profile: { ...profile, layers },
    disabled: normalized.disabled,
    warnings,
  }
}

/** 闭包补全的结果。 */
export interface DisabledClosure {
  /** 补全后的禁用 id（按 profile 清单顺序）。 */
  readonly disabled: readonly string[]
  /** 除输入之外、因硬依赖被补进来的 id。 */
  readonly added: readonly string[]
  /** 输入里不属于该 profile 的 id（调用方可据此 warning）。 */
  readonly unknown: readonly string[]
}

/**
 * 把禁用集合补成 **`requires` 闭包**。
 *
 * 规则：一个**启用**插件的硬依赖被禁用，它自己也不能启用——所以不断把
 * "`requires` 命中禁用集合"的插件加进去，直到不动点。只沿 `requires`
 * （硬依赖）传播，`recommends` 是软依赖，禁用只导致降级、不级联。
 */
export function closeDisabled(
  profile: BioProfile,
  disabledIds: readonly string[],
): DisabledClosure {
  const normalized = normalizeDisabledIds(profile, disabledIds)
  const byId = manifestsById(profile)
  const input = new Set(normalized.disabled)
  const disabled = new Set(normalized.disabled)
  let changed = true
  while (changed) {
    changed = false
    for (const [id, manifest] of byId) {
      if (disabled.has(id)) continue
      if ((manifest.requires ?? []).some((required) => disabled.has(required))) {
        disabled.add(id)
        changed = true
      }
    }
  }
  const ordered = [...byId.keys()]
  return {
    disabled: ordered.filter((id) => disabled.has(id)),
    added: ordered.filter((id) => disabled.has(id) && !input.has(id)),
    unknown: normalized.unknown,
  }
}

/** 被级联禁用的插件（给确认提示/响应体用）。 */
export interface DependentPlugin {
  readonly id: string
  readonly name: string
}

/** 禁用操作的结果：要么给出新禁用集合，要么给出可操作的拒绝原因。 */
export type CascadeDisableResult =
  | {
      readonly ok: true
      readonly disabled: readonly string[]
      readonly dependents: readonly DependentPlugin[]
      readonly warnings: readonly string[]
    }
  | {
      readonly ok: false
      readonly code: 'plugin-unknown' | 'last-plugin'
      readonly message: string
    }

/**
 * 禁用 `id` 并级联禁用所有（传递）硬依赖它的插件。
 *
 * 三条规则：
 *  1. `id` 不在该 profile → `plugin-unknown`（服务端会先校验，这里是纯函数兜底）；
 *  2. 已禁用 → 幂等返回，不报错（界面重复点/重放请求不应变成错误）；
 *  3. 禁用后没有任何启用插件 → `last-plugin`（**不允许**把最后一个关掉）。
 */
export function cascadeDisable(
  profile: BioProfile,
  currentDisabled: readonly string[],
  id: string,
): CascadeDisableResult {
  const byId = manifestsById(profile)
  const target = byId.get(id)
  if (target === undefined) {
    return {
      ok: false,
      code: 'plugin-unknown',
      message:
        `当前 profile「${profile.name}」没有插件「${id}」；` +
        `可用：${[...byId.keys()].join(' / ')}。`,
    }
  }
  const current = closeDisabled(profile, currentDisabled)
  const currentSet = new Set(current.disabled)
  if (currentSet.has(id)) {
    return { ok: true, disabled: current.disabled, dependents: [], warnings: [] }
  }

  const next = closeDisabled(profile, [...current.disabled, id])
  const nextSet = new Set(next.disabled)
  const dependents: DependentPlugin[] = next.disabled
    .filter((pluginId) => pluginId !== id && !currentSet.has(pluginId))
    .map((pluginId) => ({ id: pluginId, name: byId.get(pluginId)?.name ?? pluginId }))
  const warnings =
    next.unknown.length > 0 ? [unknownIdsWarning(profile, next.unknown)] : []

  const remaining = [...byId.keys()].filter((pluginId) => !nextSet.has(pluginId))
  if (remaining.length === 0) {
    const cascadeText =
      dependents.length === 0
        ? ''
        : `（会同时禁用：${dependents.map((item) => item.name).join('、')}）`
    return {
      ok: false,
      code: 'last-plugin',
      message:
        `禁用「${target.name ?? id}」${cascadeText}后没有任何启用插件；` +
        '至少保留一个启用插件。',
    }
  }
  return { ok: true, disabled: next.disabled, dependents, warnings }
}

/** 一条被禁用的硬依赖。 */
export interface PluginDependency {
  readonly id: string
  readonly name: string
}

/**
 * 启用 `id` 时仍然被禁用的硬依赖。
 *
 * 产品决定：**不静默自动启用依赖**，让用户显式看到"先启用谁"。
 * 只检查直接 `requires`：`cascadeDisable` 保证禁用集合是闭包，所以只要直接
 * 依赖都启用，间接依赖也一定启用。
 */
export function enableConflicts(
  profile: BioProfile,
  disabledIds: readonly string[],
  id: string,
): readonly PluginDependency[] {
  const byId = manifestsById(profile)
  const manifest = byId.get(id)
  if (manifest === undefined) return []
  const disabled = new Set(disabledIds)
  const conflicts: PluginDependency[] = []
  const seen = new Set<string>()
  for (const dependencyId of manifest.requires ?? []) {
    if (!disabled.has(dependencyId) || seen.has(dependencyId)) continue
    seen.add(dependencyId)
    conflicts.push({
      id: dependencyId,
      name: byId.get(dependencyId)?.name ?? dependencyId,
    })
  }
  return conflicts
}

/**
 * 清单里是否声明了**服务端**贡献面。
 *
 * 清单没有显式的 "server" 标志（`entry` 是每个插件都有的 loader 入口，
 * 连纯客户端面板插件也保留一个空组件）。所以类型列按声明面推导：
 * `provides` / `capabilities` / `requires` / `recommends` 任一存在 =
 * 参与服务端装配与服务面；只有 `client` = 纯客户端面板。
 */
function hasServerSurface(manifest: PluginManifest): boolean {
  return (
    (manifest.provides?.length ?? 0) > 0 ||
    (manifest.capabilities?.length ?? 0) > 0 ||
    (manifest.requires?.length ?? 0) > 0 ||
    (manifest.recommends?.length ?? 0) > 0
  )
}

/** 插件管理表格的一行。 */
export interface PluginListEntry {
  readonly id: string
  readonly name: string
  readonly entry: string
  readonly trustLevel: string
  readonly requires: readonly string[]
  readonly provides: readonly string[]
  /** 是否下发客户端模块（有界面）。 */
  readonly client: boolean
  /** 是否声明了服务端贡献面（见 `hasServerSurface`）。 */
  readonly server: boolean
  readonly enabled: boolean
  /** 装配失败 / 降级等值得在界面上说明的情况。 */
  readonly note?: string
}

/**
 * 当前 profile 的插件清单（**含被禁用项**，按清单层顺序）。
 *
 * `report` 可选：给了就把它里面的装配失败/降级原样写进 `note`，而不是只按
 * 禁用集合猜"应该能用"。被禁用的插件不会出现在报告的 `applied` 里，所以
 * `enabled` 仍以 `disabledIds` 为准。
 */
export function pluginList(
  profile: BioProfile,
  disabledIds: readonly string[],
  report?: ApplyReport,
): readonly PluginListEntry[] {
  const disabled = new Set(disabledIds)
  const failed = new Map((report?.failed ?? []).map((item) => [item.id, item.reason]))
  const degraded = new Map((report?.degraded ?? []).map((item) => [item.id, item.missing]))
  const entries: PluginListEntry[] = []
  for (const [id, manifest] of manifestsById(profile)) {
    const failure = failed.get(id)
    const missing = degraded.get(id)
    let note: string | undefined
    if (failure !== undefined) note = `装配失败：${failure}`
    else if (missing !== undefined && missing.length > 0) {
      note = `降级装配：缺 ${missing.join(', ')}`
    }
    entries.push({
      id,
      name: manifest.name ?? id,
      entry: manifest.entry,
      trustLevel: manifest.trustLevel ?? 'community',
      requires: [...(manifest.requires ?? [])],
      provides: [...(manifest.provides ?? [])],
      client: manifest.client !== undefined,
      server: hasServerSurface(manifest),
      enabled: !disabled.has(id) && failure === undefined,
      ...(note === undefined ? {} : { note }),
    })
  }
  return entries
}

/** `setDisabled` 的结果：新覆盖对象 + 规范化后的集合 + 告警。 */
export interface SetDisabledResult {
  readonly overrides: PluginOverrides
  readonly disabled: readonly string[]
  readonly warnings: readonly string[]
}

/**
 * 写入一个 profile 的禁用集合（纯函数，不碰磁盘）。
 *
 * 规范化到该 profile 的已知 id（未知 id 丢弃并 warning）：避免拼写错误在
 * 文件里永久残留。其它 profile 的条目原样保留——**按 profile 隔离**是
 * "切专业不串用"的存储层保证。
 */
export function setDisabled(
  overrides: PluginOverrides,
  profile: BioProfile,
  disabledIds: readonly string[],
): SetDisabledResult {
  const normalized = normalizeDisabledIds(profile, disabledIds)
  return {
    overrides: {
      version: PLUGIN_OVERRIDES_VERSION,
      profiles: { ...overrides.profiles, [profile.id]: normalized.disabled },
    },
    disabled: normalized.disabled,
    warnings:
      normalized.unknown.length > 0
        ? [unknownIdsWarning(profile, normalized.unknown)]
        : [],
  }
}

/** 读入时规范化全部 profile 的结果。 */
export interface NormalizeOverridesResult {
  readonly overrides: PluginOverrides
  readonly warnings: readonly string[]
}

/**
 * 启动时把持久化覆盖规范化成**每个 profile 都满足不变量**的形状。
 *
 * 为什么需要它：文件可能被手工编辑，或由旧版本写出（例如只写目标 id、
 * 没写级联项）。直接用会导致两件坏事：
 *
 *  - `requires` 闭包被破坏 → 装配报告出现 "缺少硬依赖" → 启动失败；
 *  - 全部插件都被禁用 → 空 profile 装配失败 → 启动失败。
 *
 * 这里不写盘（用户数据不静默改写），只把内存视图补成可安全装配的形状：
 * 闭包缺失的补上、把所有插件都禁用的条目**整条忽略**（回到全部启用），
 * 两种情况都给 warning，让用户知道文件里有问题。
 */
export function normalizeOverrides(
  overrides: PluginOverrides,
  profiles: readonly BioProfile[],
): NormalizeOverridesResult {
  const warnings: string[] = []
  let current = overrides
  const knownProfiles = new Set(profiles.map((profile) => profile.id))
  for (const profileId of Object.keys(overrides.profiles)) {
    if (knownProfiles.has(profileId)) continue
    warnings.push(
      `插件开关：忽略未知 profile「${profileId}」的禁用列表（当前 profile 清单里没有它）。`,
    )
  }

  const seen = new Set<string>()
  for (const profile of profiles) {
    if (seen.has(profile.id)) continue
    seen.add(profile.id)
    const raw = disabledIdsForProfile(current, profile.id)
    if (raw.length === 0) continue
    const closure = closeDisabled(profile, raw)
    if (closure.unknown.length > 0) {
      warnings.push(unknownIdsWarning(profile, closure.unknown))
    }
    if (closure.added.length > 0) {
      warnings.push(
        `插件开关：profile「${profile.name}」的禁用列表缺少级联依赖，` +
          `已自动补全：${closure.added.join(' / ')}。`,
      )
    }
    const ids = profilePluginIds(profile)
    if (ids.length > 0 && closure.disabled.length >= ids.length) {
      warnings.push(
        `插件开关：profile「${profile.name}」的禁用列表覆盖了全部 ${ids.length} 个插件；` +
          '已忽略该列表（至少保留一个启用插件）。',
      )
      current = setDisabled(current, profile, []).overrides
      continue
    }
    current = setDisabled(current, profile, closure.disabled).overrides
  }
  return { overrides: current, warnings }
}
