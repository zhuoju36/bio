/**
 * 指标**会话内快照**（ADR-0067 **M2 §3**：多方案比选）。
 *
 * ## 为什么快照不写文档
 *
 * 指标快照只有数值，没有几何。若写进 `ArchDocument`：
 *
 * - 每存一个"方案 A"就往用户的 **undo 栈**里塞一条与几何无关的记录，Ctrl+Z 会
 *   撤销掉"刚才保存了一个快照"这种用户不认为是编辑的动作；
 * - 快照会跟着 `.3dm` 文件走，换一台机器/另一个标签页看到的"方案 B"和本机
 *   存的不是同一份——方案比选的价值是**眼前这次推敲**；
 * - 场地/体块的文档级语义（`bio.site.context.v1` / `bio.arch.mass.v1`）属于
 *   装配层，指标快照不该改变它们的写入协议。
 *
 * 所以快照只存进 `localStorage`（可按注入替换，单测用内存实现），并且**只存指标
 * 结果里的数字**（totals / site / byUseType），不存网格、不存几何、不存贴图。
 *
 * ## 存储口径
 *
 * - **键**：默认 `bio.metrics.snapshots.v1`，可 `key` 覆盖；内容是快照数组
 *   （新→旧），整份 JSON 一次写；
 * - **上限 10**：超出时**丢最旧**（数组尾部），并把丢掉的 id 放在 `save()`
 *   返回值的 `evicted` 里——静默截断会让用户以为还留着；
 * - **失败不静默**：storage 不可用、`setItem` 抛错（额度满/隐私模式）、读到的
 *   不是合法 JSON → 一律 `{ ok:false, reason }` 或 `status().loadError` 里说明，
 *   绝不假装保存成功；
 * - **坏数据恢复**：`JSON.parse` 失败或数组里混了结构非法的条目 → 恢复为
 *   （能读出来的）空清单/合法子集，`status().loadError` 写明"原数据无法恢复"，
 *   函数**不抛**；
 * - **时间**：`takenAt` 是 ISO 8601 字符串（`now()` 可注入，测试不需要等时钟）。
 *
 * 纯逻辑、零 DOM：`globalThis.localStorage` 只是默认注入，Node 单测直接给内存
 * storage 即可跑同一份实现。
 */

import { t } from './i18n.js'
/** 默认存储键（带版本号：将来结构变了可以并存而不是读坏旧值）。 */
export const SNAPSHOT_STORAGE_KEY = 'bio.metrics.snapshots.v1'

/** 最多保留的快照数量（ADR-0067 M2：会话内比选够用，不做无限账本）。 */
export const MAX_SNAPSHOT_COUNT = 10

/** 快照来源标签：会话内（不写文档、不进 undo）。 */
export const SNAPSHOT_SOURCE_KIND = 'session'

/** 标签最大长度（面板输入框与工具入参共用；超长截断并保留可读前缀）。 */
export const SNAPSHOT_LABEL_MAX_LENGTH = 64

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 只保留有限数字，其它（undefined / NaN / 字符串）→ `null`（不写成 0）。 */
function finiteOrNull(value) {
  return isFiniteNumber(value) ? value : null
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 从堆里取默认 storage；取不到（或访问就抛）返回 null，不抛给调用方。 */
function defaultStorage() {
  try {
    const candidate = globalThis.localStorage
    if (candidate === null || candidate === undefined) return null
    if (
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function'
    ) {
      return candidate
    }
    return null
  } catch {
    return null
  }
}

/** 解析注入的 storage：形状不对要给出**具体**原因，而不是"保存失败"。 */
function resolveStorage(options) {
  if (options.storage !== undefined && options.storage !== null) {
    const storage = options.storage
    if (isRecord(storage) || typeof storage === 'object') {
      if (typeof storage.getItem === 'function' && typeof storage.setItem === 'function') {
        return { storage, reason: null }
      }
      return {
        storage: null,
        reason: t('metrics.the-injected-storage-is-not-storage-shaped'),
      }
    }
    return {
      storage: null,
      reason: t('metrics.the-injected-storage-is-not-an-object-got-0', { 0: typeof storage }),
    }
  }
  const storage = defaultStorage()
  if (storage !== null) return { storage, reason: null }
  return {
    storage: null,
    reason:
      t('metrics.localstorage-is-unavailable-in-this-environment') +
      t('metrics.never-in-the-document-without-storage-saving'),
  }
}

/**
 * 把 `computeMetrics()` 的结果摘要成快照记录（纯函数，不改入参）。
 *
 * @param {unknown} result 引擎结果（`{ ok:true, totals, site, byUseType, methods, … }`）
 * @param {{ label?: string, takenAt?: number, id?: string }} [options]
 * @returns {object | null} 不是可保存的引擎结果时返回 `null`（调用方给可读原因）
 */
export function snapshotFromResult(result, options = {}) {
  if (!isRecord(result) || result.ok !== true) return null
  const totals = result.totals
  const site = result.site
  const byUseType = result.byUseType
  if (!isRecord(totals) || !isRecord(site) || !Array.isArray(byUseType)) return null

  const takenAtMs = isFiniteNumber(options.takenAt) ? options.takenAt : Date.now()
  const methods = isRecord(result.methods) ? result.methods : null
  const constraints = isRecord(site.constraints) ? site.constraints : {}

  return {
    id: typeof options.id === 'string' && options.id !== '' ? options.id : `snap-${takenAtMs}`,
    takenAt: new Date(takenAtMs).toISOString(),
    label: typeof options.label === 'string' ? options.label : null,
    // 只存指标数字：没有网格、没有几何、没有贴图。
    metrics: {
      totals: {
        grossArea: finiteOrNull(totals.grossArea),
        countedArea: finiteOrNull(totals.countedArea),
        baseArea: finiteOrNull(totals.baseArea),
        baseAreaComplete: totals.baseAreaComplete !== false,
        buildingCount: finiteOrNull(totals.buildingCount),
        maxHeight: finiteOrNull(totals.maxHeight),
        maxHeightM: finiteOrNull(totals.maxHeightM),
      },
      site: {
        netArea: finiteOrNull(site.netArea),
        netAreaMm2: finiteOrNull(site.netAreaMm2),
        far: finiteOrNull(site.far),
        density: finiteOrNull(site.density),
        farOverLimit: typeof site.farOverLimit === 'boolean' ? site.farOverLimit : null,
        densityOverLimit:
          typeof site.densityOverLimit === 'boolean' ? site.densityOverLimit : null,
        heightOverLimit: typeof site.heightOverLimit === 'boolean' ? site.heightOverLimit : null,
        status: typeof site.status === 'string' ? site.status : null,
        constraints: {
          maxFar: finiteOrNull(constraints.maxFar),
          maxDensity: finiteOrNull(constraints.maxDensity),
          maxHeight: finiteOrNull(constraints.maxHeight),
        },
      },
      byUseType: byUseType.filter(isRecord).map((group) => ({
        useType: typeof group.useType === 'string' ? group.useType : t('metrics.uncategorized'),
        grossArea: finiteOrNull(group.grossArea),
        countedArea: finiteOrNull(group.countedArea),
        share: finiteOrNull(group.share),
      })),
    },
    // 口径自述：导出/对比时即使原始 result 已经不在，也能说清"这数是估算的"。
    source: {
      kind: SNAPSHOT_SOURCE_KIND,
      status: typeof site.status === 'string' ? site.status : null,
      footprintMethod:
        typeof result.footprintMethod === 'string' ? result.footprintMethod : 'aabb-bbox',
      methods:
        methods === null
          ? null
          : {
              footprintUnion: methods.footprintUnion ?? null,
              hasEstimated: methods.hasEstimated === true,
              exact: methods.exact === true,
              floorAreaSource:
                methods.floorAreaSource === 'arch-mass' ? 'arch-mass' : 'aabb-bbox',
            },
      netAreaSource: finiteOrNull(site.netArea) === null ? 'none' : 'site',
      referenceFloorHeight: finiteOrNull(result.referenceFloorHeight),
      units: { length: 'mm', area: 'm2' },
      warnings: Array.isArray(result.warnings)
        ? result.warnings.filter((text) => typeof text === 'string').slice(0, 20)
        : [],
    },
  }
}

/** 快照记录的结构校验（读盘/注入都要过一遍：坏条目宁可丢并说明）。 */
export function isValidSnapshot(value) {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || value.id === '') return false
  if (typeof value.takenAt !== 'string' || value.takenAt === '') return false
  const metrics = value.metrics
  if (!isRecord(metrics)) return false
  if (!isRecord(metrics.totals) || !isRecord(metrics.site)) return false
  if (!Array.isArray(metrics.byUseType)) return false
  return true
}

/** 新→旧（坏时间戳沉底，仍保留数据而不是整条丢掉）。 */
function newestFirst(left, right) {
  const leftTime = Date.parse(left.takenAt)
  const rightTime = Date.parse(right.takenAt)
  const leftOk = Number.isFinite(leftTime)
  const rightOk = Number.isFinite(rightTime)
  if (leftOk && rightOk) return rightTime - leftTime
  if (leftOk) return -1
  if (rightOk) return 1
  return 0
}

/** 快照标签：空/非字符串时给占位（面板与导出用同一个函数，避免两套文案）。 */
export function snapshotLabel(snapshot) {
  if (isRecord(snapshot) && typeof snapshot.label === 'string' && snapshot.label.trim() !== '') {
    return snapshot.label.trim()
  }
  return t('metrics.unnamed')
}

/**
 * 创建快照存储。
 *
 * @param {{
 *   storage?: { getItem(key: string): unknown, setItem(key: string, value: string): void } | null,
 *   key?: string,
 *   now?: () => number,
 * }} [options]
 * @returns {{
 *   key: string,
 *   max: number,
 *   save(result: unknown, label?: string): object,
 *   list(): object[],
 *   get(id: string): object | null,
 *   remove(id: string): object,
 *   clear(): object,
 *   status(): object,
 * }}
 */
export function createSnapshotStore(options = {}) {
  const settings = isRecord(options) ? options : {}
  const key =
    typeof settings.key === 'string' && settings.key !== ''
      ? settings.key
      : SNAPSHOT_STORAGE_KEY
  const now = typeof settings.now === 'function' ? settings.now : () => Date.now()
  const { storage, reason: unavailableReason } = resolveStorage(settings)

  /** 读盘结果里"说不出口"的部分（坏 JSON / 丢了几条）；list() 之后可读。 */
  let loadError = null
  let count = 0
  let sequence = 0

  function remember(list) {
    count = list.length
    return list
  }

  /** 读整份清单；任何失败都退化成"空清单 + reason"，绝不抛。 */
  function read() {
    const empty = { snapshots: [], dropped: 0, loadError: null }
    if (storage === null) {
      loadError = unavailableReason
      return { ...empty, loadError }
    }
    let raw
    try {
      raw = storage.getItem(key)
    } catch (error) {
      loadError = t('metrics.failed-to-read-snapshot-storage-0', { 0: messageOf(error) })
      return { ...empty, loadError }
    }
    if (raw === null || raw === undefined || raw === '') {
      loadError = null
      return empty
    }
    if (typeof raw !== 'string') {
      loadError = t('metrics.snapshot-storage-content-is-not-a-string-got-0', { 0: typeof raw })
      return { ...empty, loadError }
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      loadError =
        t('metrics.snapshot-storage-content-is-not-valid-json-0', { 0: messageOf(error) }) +
        t('metrics.the-original-data-cannot-be-recovered-this-is')
      return { ...empty, loadError }
    }
    if (!Array.isArray(parsed)) {
      loadError = t('metrics.snapshot-storage-content-is-not-an-array-reset')
      return { ...empty, loadError }
    }

    const valid = parsed.filter(isValidSnapshot)
    const invalidCount = parsed.length - valid.length
    const sorted = valid.sort(newestFirst)
    const snapshots = sorted.slice(0, MAX_SNAPSHOT_COUNT)
    const trimmed = sorted.length - snapshots.length
    const notes = []
    if (invalidCount > 0) notes.push(t('metrics.0-entries-with-invalid-structure-were-dropped', { 0: invalidCount }))
    if (trimmed > 0) notes.push(t('metrics.0-entries-above-the-limit-of-1-were-dropped', { 0: trimmed, 1: MAX_SNAPSHOT_COUNT }))
    loadError = notes.length === 0 ? null : t('metrics.snapshot-storage-contains-0-the-original-data', { 0: notes.join('、') })
    return { snapshots, dropped: invalidCount + trimmed, loadError }
  }

  function write(snapshots) {
    if (storage === null) return { ok: false, reason: unavailableReason }
    try {
      storage.setItem(key, JSON.stringify(snapshots))
      loadError = null
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        reason: t('metrics.failed-to-write-snapshot-storage-quota-may-be', { 0: messageOf(error) }),
      }
    }
  }

  /** 默认标签：`方案 N`（N 是当前条数 + 1；只是显示名，不参与比较）。 */
  function normalizeLabel(label, list) {
    if (typeof label === 'string') {
      const trimmed = label.trim().slice(0, SNAPSHOT_LABEL_MAX_LENGTH)
      if (trimmed !== '') return trimmed
    }
    return t('metrics.option-0', { 0: list.length + 1 })
  }

  function list() {
    return remember(read().snapshots)
  }

  function get(id) {
    if (typeof id !== 'string' || id === '') return null
    return read().snapshots.find((snapshot) => snapshot.id === id) ?? null
  }

  /**
   * 保存一份快照。
   *
   * @returns
   *   | { ok:true, snapshot: object, evicted: string | null }
   *   | { ok:false, reason: string }
   */
  function save(result, label) {
    if (storage === null) return { ok: false, reason: unavailableReason }
    const current = read()
    const base = current.snapshots
    const candidateTime = now()
    const takenAt = Number.isFinite(candidateTime) ? candidateTime : Date.now()
    sequence += 1
    const snapshot = snapshotFromResult(result, {
      label: normalizeLabel(label, base),
      takenAt,
      id: `snap-${takenAt}-${sequence}`,
    })
    if (snapshot === null) {
      return {
        ok: false,
        reason:
          t('metrics.no-metrics-result-to-save-result-must-be-the') +
          t('metrics.snapshots-store-numbers-only-not-meshes-geometry'),
      }
    }
    const evicted = base.length >= MAX_SNAPSHOT_COUNT ? (base[base.length - 1]?.id ?? null) : null
    const next = [snapshot, ...base].slice(0, MAX_SNAPSHOT_COUNT)
    const written = write(next)
    if (written.ok !== true) return written
    remember(next)
    return { ok: true, snapshot, evicted }
  }

  /**
   * 删除一份快照。
   *
   * @returns `{ ok:true, removed: boolean }` 或 `{ ok:false, reason }`
   */
  function remove(id) {
    if (storage === null) return { ok: false, reason: unavailableReason }
    const current = read()
    const next = current.snapshots.filter((snapshot) => snapshot.id !== id)
    const removed = next.length !== current.snapshots.length
    if (!removed) return { ok: true, removed: false }
    const written = write(next)
    if (written.ok !== true) return written
    remember(next)
    return { ok: true, removed: true }
  }

  /**
   * 清空全部快照。
   *
   * @returns `{ ok:true, cleared: number }` 或 `{ ok:false, reason }`
   */
  function clear() {
    if (storage === null) return { ok: false, reason: unavailableReason }
    const current = read()
    const written = write([])
    if (written.ok !== true) return written
    remember([])
    return { ok: true, cleared: current.snapshots.length }
  }

  /** 存储状态（面板脚注 / 排障用；不触发写）。 */
  function status() {
    return {
      ok: storage !== null,
      reason: unavailableReason,
      key,
      max: MAX_SNAPSHOT_COUNT,
      count,
      loadError,
    }
  }

  return { key, max: MAX_SNAPSHOT_COUNT, save, list, get, remove, clear, status }
}
