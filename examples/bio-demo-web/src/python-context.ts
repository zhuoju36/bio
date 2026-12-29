/**
 * 工作台只读 Python 上下文快照提供器（M1）、内置沙箱生命周期协调器与状态响应构造。
 *
 * 边界：
 * - 严格只读：绝不调用任何 `edit` / `open` / `run` / `save` 方法，只从 `StructAnalysisService`
 *   与 `DocumentSession` 读取当前状态；
 * - 按需深拷贝：只计算并 JSON 深拷贝请求声明的 `scopes`（`summary` / `document` /
 *   `results` / `selection`），始终附上干净的 `units`；
 * - 绝不透出活对象引用与过期结果：TypedArray（位移/反力/端力）经
 *   {@link serializeAnalysisRun} 转为普通数组后再过 JSON 深拷贝；`analysisBlocked` /
 *   `stale` 若已定义却抛错则 fail-closed 视为不可分析/过期；缺失或已关闭文档返回
 *   `null` / `{ hasDocument: false }`，不抛异常。
 */

import { AsyncLocalStorage } from 'node:async_hooks'

import type { BioProfile } from '@building-in-one/bio-core'
import {
  clearPyodideCache,
  resolveDefaultPyodideCacheDir,
} from '@building-in-one/bio-plugin-python-sandbox'
import type {
  PyodideRuntimeStatus,
  PythonBatchExecutor,
  PythonContextProvider,
  PythonContextScope,
  PythonContextSnapshot,
  PythonSandboxService,
} from '@building-in-one/bio-plugin-python-sandbox'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { readWorkbenchDocument } from './current-document.ts'
import type { DocumentSource } from './current-document.ts'
import { serializeAnalysisRun } from './struct-snapshot.ts'

/** 内置 Python 沙箱插件 id（用于判断用户插件/profile 是否已提供同 id 插件）。 */
export const PYTHON_SANDBOX_PLUGIN_ID = 'bio-plugin-python-sandbox'

/** 单次瞬态 `selection` JSON 序列化上限（256 KB），防止超大载荷撑爆 Worker。 */
export const MAX_PYTHON_SELECTION_BYTES = 256 * 1024

/** Python 桥接模块默认 SI 基准单位表（与 `ProjectDocument` / `femrs` 口径一致）。 */
export const DEFAULT_PYTHON_UNITS: Readonly<Record<string, string>> = Object.freeze({
  length: 'm',
  force: 'N',
  stress: 'Pa',
  mass: 'kg',
  angle: 'rad',
})

/** `createWorkbenchPythonContextProvider` 所需的最小只读结构编排服务子集。 */
export interface PythonContextAnalysisService {
  readonly document?: () => ProjectDocumentV8
  readonly result?: () => AnalysisRun | undefined
  /** 按需把组合物化后的临时结果；缺省退回 `result()`（旧宿主 / 测试替身）。 */
  readonly resultWithCombinations?: () => AnalysisRun
  readonly stale?: boolean
  readonly analysisBlocked?: () => boolean
}

/** `createWorkbenchPythonContextProvider` 所需的最小只读会话子集。 */
export interface PythonContextSession {
  readonly active: DocumentSource | undefined
  readonly locked: boolean
}

/** 工作台 Python 上下文提供器依赖。 */
export interface WorkbenchPythonContextDeps {
  readonly analysis: () => PythonContextAnalysisService | undefined
  readonly session?: () => PythonContextSession | undefined
  readonly profileId?: () => string | undefined
  readonly selection?: () => unknown
}

const transientSelectionStore = new AsyncLocalStorage<{ readonly value: unknown }>()

/**
 * 在单次工具调用的异步上下文内绑定瞬态 `selection`（如 `/api/tools/call` 传入）。
 * 使用 `AsyncLocalStorage` 隔离并发调用，函数结束或抛错后自动恢复，不会泄漏到后续调用。
 */
export function runWithPythonSelection<T>(selection: unknown, fn: () => T): T {
  return transientSelectionStore.run({ value: selection }, fn)
}

function safeCall<T>(fn: () => T): T | undefined {
  try {
    return fn()
  } catch {
    return undefined
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 读取 `analysisBlocked()`：最小测试桩未实现该方法时视作 `false`；
 * 已实现但抛错或返回非 `false` 的非未定义值时按 fail-closed 视为 `true`。
 */
function readAnalysisBlocked(service: PythonContextAnalysisService | undefined): boolean {
  if (service === undefined || typeof service.analysisBlocked !== 'function') return false
  try {
    return service.analysisBlocked() === true
  } catch {
    return true
  }
}

/**
 * 读取 `stale`：最小测试桩未提供该字段（`undefined`）时视作 `false`；
 * 已定义 getter 却抛错时按 fail-closed 视为 `true`（过期）。
 */
function readStale(service: PythonContextAnalysisService | undefined): boolean {
  if (service === undefined) return false
  try {
    const raw = service.stale
    if (raw === undefined) return false
    return raw === true
  } catch {
    return true
  }
}

/**
 * JSON 深拷贝：剥离原型链、方法、不可序列化值并切断一切活对象引用。
 * 遇到循环引用或 `BigInt` 等不可 JSON 化输入时回退为 `fallback`，绝不抛异常。
 */
function jsonDeepClone<T>(value: unknown, fallback: T): T {
  if (value === undefined) return fallback
  try {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) return fallback
    return JSON.parse(serialized) as T
  } catch {
    return fallback
  }
}

/**
 * 清洗并限制单次 `selection` 体积：
 * - `undefined` / `null` / 不可 JSON 化（如 `BigInt`、循环引用）→ `null`；
 * - 序列化 UTF-8 字节超过 {@link MAX_PYTHON_SELECTION_BYTES} → `{ truncated: true, reason: 'selection-too-large' }`。
 */
function sanitizeSelection(rawSelection: unknown): unknown {
  if (rawSelection === undefined || rawSelection === null) return null
  let serialized: string | undefined
  try {
    serialized = JSON.stringify(rawSelection)
  } catch {
    return null
  }
  if (serialized === undefined) return null
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PYTHON_SELECTION_BYTES) {
    return { truncated: true, reason: 'selection-too-large' }
  }
  try {
    return JSON.parse(serialized)
  } catch {
    return null
  }
}

function resolveUnits(doc: ProjectDocumentV8 | undefined): Record<string, string> {
  const units: Record<string, string> = { ...DEFAULT_PYTHON_UNITS }
  const rawUnits = safeCall(() => (doc as { readonly units?: unknown } | undefined)?.units)
  if (isPlainRecord(rawUnits)) {
    for (const [key, val] of Object.entries(rawUnits)) {
      if (typeof val === 'string' && val.trim() !== '') {
        units[key] = val
      }
    }
  }
  return units
}

function safeArrayLength(getter: () => unknown): number {
  const value = safeCall(getter)
  return Array.isArray(value) ? value.length : 0
}

function safeStringList(getter: () => unknown): string[] {
  const value = safeCall(getter)
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

/**
 * v7 里"孤立节点"没有独立数组：没有构件 / 支座 / 刚性连接 / 编组引用的 joint
 * 就是孤立节点。Python 上下文沿用旧摘要里的 `isolatedNodes` 计数键，但按 v7
 * 的事实现算（不再读已删除的 `document.isolatedNodes`）。
 */
function isolatedJointCount(doc: ProjectDocumentV8): number {
  return safeCall(() => {
    const joints = Array.isArray(doc.joints) ? doc.joints : []
    const referenced = new Set<number>()
    const note = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) if (typeof item === 'number') referenced.add(item)
      } else if (typeof value === 'number') {
        referenced.add(value)
      }
    }
    for (const member of Array.isArray(doc.members) ? doc.members : []) {
      if (member === null || typeof member !== 'object') continue
      note((member as { readonly joints?: unknown }).joints)
      note((member as { readonly interiorJoints?: unknown }).interiorJoints)
    }
    for (const link of Array.isArray(doc.rigidLinks) ? doc.rigidLinks : []) {
      if (link === null || typeof link !== 'object') continue
      note((link as { readonly master?: unknown }).master)
      note((link as { readonly slave?: unknown }).slave)
    }
    for (const group of Array.isArray(doc.groups) ? doc.groups : []) {
      if (group !== null && typeof group === 'object') {
        note((group as { readonly jointIds?: unknown }).jointIds)
      }
    }
    let isolated = 0
    for (const joint of joints) {
      if (joint === null || typeof joint !== 'object') continue
      const id = (joint as { readonly id?: unknown }).id
      if (typeof id === 'number' && !referenced.has(id)) isolated += 1
    }
    return isolated
  }) ?? 0
}

function safeNamedList(getter: () => unknown): string[] {
  const value = safeCall(getter)
  if (!Array.isArray(value)) return []
  const names: string[] = []
  for (const item of value) {
    const name = safeCall(() =>
      isPlainRecord(item) && typeof item['name'] === 'string' ? item['name'] : undefined,
    )
    if (name !== undefined) names.push(name)
  }
  return names
}

function buildDocumentSummary(
  doc: ProjectDocumentV8 | undefined,
  service: PythonContextAnalysisService | undefined,
  session: PythonContextSession | undefined,
  profileId: string | undefined,
): Record<string, unknown> {
  const activeSession = session?.active
  const locked = session?.locked === true
  const analysisBlocked = readAnalysisBlocked(service)
  const stale = readStale(service)
  const hasResults =
    doc !== undefined &&
    !analysisBlocked &&
    !stale &&
    safeCall(() => service?.result?.()) !== undefined

  const sessionMeta = {
    ...(profileId === undefined ? {} : { profileId: jsonDeepClone(profileId, '') }),
    ...(activeSession === undefined
      ? {}
      : {
          workspaceId: jsonDeepClone(activeSession.workspaceId ?? null, null),
          origin: jsonDeepClone(activeSession.origin, 'workbench'),
        }),
  }

  if (doc === undefined) {
    return {
      hasDocument: false,
      ...sessionMeta,
      locked,
      hasResults: false,
      stale: false,
    }
  }

  const guid = safeCall(() => doc.guid)
  const name = safeCall(() => doc.name)
  const formatVersion = safeCall(() => doc.formatVersion)
  const docUnits = safeCall(() => doc.units)

  return {
    hasDocument: true,
    guid: typeof guid === 'string' ? guid : '',
    name: typeof name === 'string' ? name : '',
    formatVersion: typeof formatVersion === 'number' ? formatVersion : null,
    units: jsonDeepClone(docUnits, 'SI'),
    specializations: safeStringList(() => doc.specializations),
    codes: safeStringList(() => doc.codes),
    counts: {
      members: safeArrayLength(() => doc.members),
      frameSections: safeArrayLength(() => doc.frameSections),
      surfaceSections: safeArrayLength(() => doc.surfaceSections),
      materials: safeArrayLength(() => doc.materials),
      groups: safeArrayLength(() => doc.groups),
      // ADR-0057：支座是节点属性——这里数"带支座的节点数"。
      supports: safeArrayLength(() =>
        Array.isArray(doc.joints) ? doc.joints.filter((joint) => joint.support !== undefined) : [],
      ),
      // v7：Link 并入 members（`kind:'link'`），顶层 `links` 数组已删除。
      links: safeArrayLength(() =>
        Array.isArray(doc.members)
          ? doc.members.filter((member) => member.kind === 'link')
          : [],
      ),
      rigidLinks: safeArrayLength(() => doc.rigidLinks),
      // v7：没有 `isolatedNodes` 数组，按"没有被任何实体引用的 joint"现算。
      isolatedNodes: isolatedJointCount(doc),
      patterns: safeArrayLength(() => doc.patterns),
      loadCases: safeArrayLength(() => doc.loadCases),
      loadCombinations: safeArrayLength(() => doc.loadCombinations),
    },
    loadCaseNames: safeNamedList(() => doc.loadCases),
    loadCombinationNames: safeNamedList(() => doc.loadCombinations),
    analysisBlocked,
    stale,
    hasResults,
    locked,
    ...sessionMeta,
  }
}

function buildResultsSnapshot(
  doc: ProjectDocumentV8 | undefined,
  service: PythonContextAnalysisService | undefined,
): unknown {
  if (doc === undefined || service === undefined) return null
  if (readAnalysisBlocked(service)) return null
  if (readStale(service)) return null
  const rawRun = safeCall(() => {
    if (typeof service.resultWithCombinations === 'function') {
      return service.resultWithCombinations()
    }
    return service.result?.()
  })
  if (rawRun === undefined) return null
  try {
    const serialized = serializeAnalysisRun(rawRun, doc)
    return jsonDeepClone(serialized, null)
  } catch {
    return null
  }
}

/**
 * 构造供 `@building-in-one/bio-plugin-python-sandbox` 使用的工作台只读上下文提供器。
 */
export function createWorkbenchPythonContextProvider(
  deps: WorkbenchPythonContextDeps,
): PythonContextProvider {
  return (scopes: readonly PythonContextScope[]): PythonContextSnapshot => {
    const requested = new Set<PythonContextScope>(scopes)
    const needDoc =
      requested.has('summary') || requested.has('document') || requested.has('results')

    const service = needDoc ? safeCall(() => deps.analysis()) : undefined
    const doc = needDoc
      ? readWorkbenchDocument(service === undefined ? undefined : { structAnalysis: service })
      : undefined
    const units = resolveUnits(doc)

    const snapshot: {
      summary?: unknown
      document?: unknown
      results?: unknown
      selection?: unknown
      units: Readonly<Record<string, string>>
    } = { units }

    if (requested.has('summary')) {
      const session = safeCall(() => deps.session?.())
      const profileId = safeCall(() => deps.profileId?.())
      snapshot.summary = buildDocumentSummary(doc, service, session, profileId)
    }

    if (requested.has('document')) {
      snapshot.document = doc === undefined ? null : jsonDeepClone(doc, null)
    }

    if (requested.has('results')) {
      snapshot.results = buildResultsSnapshot(doc, service)
    }

    if (requested.has('selection')) {
      const scopedSelection = transientSelectionStore.getStore()
      const rawSelection =
        scopedSelection !== undefined ? scopedSelection.value : safeCall(() => deps.selection?.())
      snapshot.selection = sanitizeSelection(rawSelection)
    }

    return snapshot
  }
}

/** 检查 profile（含外部插件合入并应用启用/禁用过滤后的版本）是否包含指定插件 id。 */
export function hasPluginInProfile(
  profile: BioProfile | undefined,
  pluginId: string = PYTHON_SANDBOX_PLUGIN_ID,
): boolean {
  if (profile === undefined) return false
  for (const layer of profile.layers) {
    for (const manifest of layer.manifests) {
      if (manifest.id === pluginId) return true
    }
  }
  return false
}

/** 内置插件句柄（对应 Cordis `Fiber`）。 */
export interface BuiltinPythonSandboxHandle {
  dispose(): Promise<unknown> | unknown
}

/** {@link createBuiltinPythonSandboxCoordinator} 的协作者依赖。 */
export interface BuiltinPythonSandboxCoordinatorDeps {
  readonly mount: () => Promise<BuiltinPythonSandboxHandle>
  readonly getService: () =>
    | (Pick<PythonSandboxService, 'setContextProvider'> &
        Partial<Pick<PythonSandboxService, 'setBatchExecutor'>>)
    | undefined
  readonly contextProvider: PythonContextProvider
  readonly batchExecutor?: PythonBatchExecutor
  readonly pluginId?: string
}

/** 内置 Python 沙箱协调器：防止与外部同 id 用户插件重名冲突并在重装/卸载/回滚后对齐挂载。 */
export interface BuiltinPythonSandboxCoordinator {
  hasBuiltin(): boolean
  prepareForTarget(targetProfile: BioProfile | undefined): Promise<void>
  reconcile(activeProfile: BioProfile | undefined): Promise<void>
  dispose(): Promise<void>
}

/**
 * 协调内置 `PythonSandboxPlugin` 与外部用户插件的生命周期：
 * - 目标 profile 包含 `bio-plugin-python-sandbox` 时，在 `runtime.apply` 前先销毁内置句柄，
 *   避免 `工具重名：python.run_analysis`；
 * - 任何切换 / 安装 / 卸载 / 开关 / 回滚完成后调用 `reconcile(activeProfile)`，按最终真实生效的
 *   profile 补装或清理内置句柄，并重新绑定 `contextProvider`。
 */
export function createBuiltinPythonSandboxCoordinator(
  deps: BuiltinPythonSandboxCoordinatorDeps,
): BuiltinPythonSandboxCoordinator {
  const pluginId = deps.pluginId ?? PYTHON_SANDBOX_PLUGIN_ID
  let builtinHandle: BuiltinPythonSandboxHandle | undefined

  const disposeBuiltin = async (): Promise<void> => {
    if (builtinHandle === undefined) return
    const current = builtinHandle
    builtinHandle = undefined
    await current.dispose()
  }

  return {
    hasBuiltin: () => builtinHandle !== undefined,

    async prepareForTarget(targetProfile) {
      if (hasPluginInProfile(targetProfile, pluginId)) {
        await disposeBuiltin()
      }
    },

    async reconcile(activeProfile) {
      if (activeProfile === undefined) {
        const service = deps.getService()
        service?.setContextProvider(undefined)
        service?.setBatchExecutor?.(undefined)
        await disposeBuiltin()
        return
      }
      if (hasPluginInProfile(activeProfile, pluginId)) {
        await disposeBuiltin()
      } else if (builtinHandle === undefined) {
        builtinHandle = await deps.mount()
      }
      const service = deps.getService()
      service?.setContextProvider(deps.contextProvider)
      service?.setBatchExecutor?.(deps.batchExecutor)
    },

    async dispose() {
      const service = deps.getService()
      service?.setContextProvider(undefined)
      service?.setBatchExecutor?.(undefined)
      await disposeBuiltin()
    },
  }
}

/** `GET /api/python-sandbox/status` 的端点响应结构。 */
export type PythonSandboxStatusHttpResponse =
  | {
      readonly status: 200
      readonly body: {
        readonly ok: true
        readonly status: PyodideRuntimeStatus
      }
    }
  | {
      readonly status: 503
      readonly body: {
        readonly error: {
          readonly code: 'capability-missing' | 'python-sandbox-unavailable'
          readonly message: string
        }
      }
    }

/** 把 `capabilities.ai` 与 `ctx.pythonSandbox?.getRuntimeStatus()` 折成端点响应。 */
export function pythonSandboxStatusResponse(
  service: { getRuntimeStatus(): PyodideRuntimeStatus } | undefined,
  options: { readonly aiEnabled?: boolean; readonly profileId?: string } = {},
): PythonSandboxStatusHttpResponse {
  if (options.aiEnabled === false) {
    const profileLabel = options.profileId ?? '当前'
    return {
      status: 503,
      body: {
        error: {
          code: 'capability-missing',
          message: `当前 profile（${profileLabel}）没有装配 AI 助手（bio-plugin-ai），Python 沙箱不可用。`,
        },
      },
    }
  }
  if (service === undefined) {
    return {
      status: 503,
      body: {
        error: {
          code: 'python-sandbox-unavailable',
          message: 'Python 沙箱服务未装配或当前不可用。',
        },
      },
    }
  }
  try {
    return {
      status: 200,
      body: {
        ok: true,
        status: service.getRuntimeStatus(),
      },
    }
  } catch (error) {
    return {
      status: 503,
      body: {
        error: {
          code: 'python-sandbox-unavailable',
          message: `读取 Python 沙箱状态失败：${error instanceof Error ? error.message : String(error)}`,
        },
      },
    }
  }
}

/** `POST /api/python-sandbox/clear-cache` 的端点响应结构。 */
export type PythonSandboxClearCacheHttpResponse =
  | {
      readonly status: 200
      readonly body: {
        readonly ok: true
        readonly removed: boolean
        readonly cacheDir: string
        readonly status: PyodideRuntimeStatus
      }
    }
  | {
      readonly status: 503
      readonly body: {
        readonly error: {
          readonly code: 'capability-missing' | 'python-sandbox-unavailable'
          readonly message: string
        }
      }
    }

/**
 * 清理默认缓存目录中的 Pyodide 运行时资产。
 *
 * 安全边界：只清理平台默认缓存目录（`~/.bio/runtime/pyodide/<version>` 或
 * `%APPDATA%\BiO\runtime\pyodide\<version>`），绝不删除外部 `BIO_PYODIDE_DIR`、
 * 自定义配置目录或 `node_modules/pyodide`。
 */
export function pythonSandboxClearCacheResponse(
  service: { getRuntimeStatus(): PyodideRuntimeStatus } | undefined,
  options: {
    readonly aiEnabled?: boolean
    readonly profileId?: string
    readonly cacheDirOverride?: string
  } = {},
): PythonSandboxClearCacheHttpResponse {
  const before = pythonSandboxStatusResponse(service, options)
  if (before.status !== 200) return before
  const cacheDir =
    options.cacheDirOverride ??
    resolveDefaultPyodideCacheDir({ version: before.body.status.version })
  try {
    const { removed } = clearPyodideCache(cacheDir)
    const after = service!.getRuntimeStatus()
    return {
      status: 200,
      body: {
        ok: true,
        removed,
        cacheDir,
        status: after,
      },
    }
  } catch (error) {
    return {
      status: 503,
      body: {
        error: {
          code: 'python-sandbox-unavailable',
          message: `清理 Python 沙箱缓存失败：${error instanceof Error ? error.message : String(error)}`,
        },
      },
    }
  }
}
