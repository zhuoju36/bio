/**
 * 选择集内核（Phase 2）：合并 / 多选 / 全选 / 清空 / 状态事件。
 *
 * ## 为什么抽出来
 *
 * 结构视口原来把"Shift 追加、Ctrl 翻转、点空白清空、框选替换"散在事件处理
 * 与 store 里；CAD 还有另一套。合并规则（顺序、主选中、去重、坏输入兜底）
 * 是**交互语义**，不是某个专业的领域知识，所以放进内核，并用纯函数 + 单测钉住
 * （见 `selection.test.ts`）。
 *
 * ## 与领域 store 的关系
 *
 * 内核**不拥有**领域选择真相：结构视口仍把最终集合写回 `store.selectMany`。
 * 内核的 `SelectionStore` 是交互层的选择状态机——它决定"这次点击/框选之后
 * 集合应该是什么"，再把结果交给领域层落库；领域层反向（模型树/命令）写入时
 * 用 `replace()` 同步回来。两边只通过"完整集合"这一条窄通道对齐，不共享可变
 * 状态，也不会互相触发写回循环（内核永不调用领域 store）。
 *
 * ## id 规范
 *
 * 领域层用的是**正整数 id**（构件 / 结点各自一套编号，由 kind 区分）。
 * `normalizeSelectionIds` / `mergeSelectionIds` 刻意只认正整数：任何字符串、
 * NaN、0、负数都丢弃——坏输入得到空集合，而不是把 `undefined` 混进选择。
 */

import type {
  SelectionChange,
  SelectionMode,
  SelectionSource,
  ViewportSelectionItem,
} from './contracts.ts'
import { SELECTION_MODES, SELECTION_SOURCES } from './contracts.ts'

/** `mode` 是否合法；未知值返回 `null`（调用方决定回退口径）。 */
export function normalizeSelectionMode(value: unknown): SelectionMode | null {
  if (typeof value !== 'string') return null
  const token = value.trim().toLowerCase()
  return (SELECTION_MODES as readonly string[]).includes(token)
    ? (token as SelectionMode)
    : null
}

/** `source` 是否合法；未知值返回 `null`。 */
export function normalizeSelectionSource(value: unknown): SelectionSource | null {
  if (typeof value !== 'string') return null
  const token = value.trim().toLowerCase()
  return (SELECTION_SOURCES as readonly string[]).includes(token)
    ? (token as SelectionSource)
    : null
}

/**
 * 正整数字 id 规范化：去重、保序、丢弃非法项。
 *
 * 这是 `store.selectMany` / `applySelectRequest` 共用的**同一份**口径。
 */
export function normalizeSelectionIds(value: unknown): number[] {
  const ids: number[] = []
  if (value === null || value === undefined || typeof value !== 'object') return ids
  if (!(Symbol.iterator in value)) return ids
  const seen = new Set<number>()
  for (const item of value as Iterable<unknown>) {
    const id = Number(item)
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/**
 * 按选择模式合并两个 id 数组（纯函数，不改入参）。
 *
 * `replace` 直接用新集合；`add` 保留旧集合并追加新 id；`toggle` 逐项翻转。
 * 未知模式按 `replace` 处理（宁可替换，也不让一个坏参数把选择弄成不可预期）。
 */
export function mergeSelectionIds(
  base: unknown,
  incoming: unknown,
  mode: unknown,
): number[] {
  const previous = normalizeSelectionIds(base)
  const next = normalizeSelectionIds(incoming)
  if (mode === 'add') {
    const seen = new Set(previous)
    const merged = [...previous]
    for (const id of next) {
      if (seen.has(id)) continue
      seen.add(id)
      merged.push(id)
    }
    return merged
  }
  if (mode === 'toggle') {
    const merged = [...previous]
    const index = new Map(merged.map((id, position) => [id, position]))
    for (const id of next) {
      const position = index.get(id)
      if (position === undefined) {
        index.set(id, merged.length)
        merged.push(id)
      } else {
        merged.splice(position, 1)
        // 删除后右侧下标整体左移：重建索引，否则后续 toggle 会翻错项。
        index.clear()
        merged.forEach((item, itemIndex) => index.set(item, itemIndex))
      }
    }
    return merged
  }
  return next
}

/** 两个 id 数组是否逐项相等（选择没变就别广播）。 */
export function sameIdList(left: readonly number[], right: readonly number[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/** 选择项 → 稳定键（kind 与 id 分属不同命名空间，必须一起进键）。 */
export function selectionItemKey(item: ViewportSelectionItem): string {
  return `${item.kind}\u0000${String(item.id)}`
}

/** 选择项形态校验。 */
export function isSelectionItem(value: unknown): value is ViewportSelectionItem {
  if (value === null || value === undefined || typeof value !== 'object') return false
  const item = value as { readonly kind?: unknown; readonly id?: unknown }
  if (typeof item.kind !== 'string' || item.kind === '') return false
  return typeof item.id === 'string' || typeof item.id === 'number'
}

/** 规范化选择项：过滤畸形、按 key 去重、保序。 */
export function normalizeSelectionItems(
  value: unknown,
): readonly ViewportSelectionItem[] {
  const items: ViewportSelectionItem[] = []
  if (value === null || value === undefined || typeof value !== 'object') return items
  if (!(Symbol.iterator in value)) return items
  const seen = new Set<string>()
  for (const entry of value as Iterable<unknown>) {
    if (!isSelectionItem(entry)) continue
    const key = selectionItemKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    const item: ViewportSelectionItem =
      entry.subId === undefined
        ? { kind: entry.kind, id: entry.id }
        : { kind: entry.kind, id: entry.id, subId: entry.subId }
    items.push(item)
  }
  return items
}

/** `SelectionStore.apply()` 的选项。 */
export interface SelectionApplyOptions {
  readonly mode?: unknown
  readonly source?: unknown
}

/** `SelectionStore` 构造选项。 */
export interface SelectionStoreOptions {
  /** 自定义键；缺省 `kind + id`。 */
  readonly keyOf?: (item: ViewportSelectionItem) => string
  /** 可选性判定（通常直接传 `gate.isSelectable`）。 */
  readonly isSelectable?: (item: ViewportSelectionItem) => boolean
  /**
   * 主选中的 kind 优先级（从高到低）。
   *
   * 结构视口的主选中永远是"最后加入的构件，构件优先于结点"；把这个规则显式
   * 写进选项，避免内核替领域层猜。
   */
  readonly primaryKindOrder?: readonly string[]
  /** 变化回调（与 `subscribe` 等价，给 JS 消费方的便捷入口）。 */
  readonly onChange?: (change: SelectionChange) => void
}

/** 只读状态快照。 */
export interface SelectionState {
  readonly items: readonly ViewportSelectionItem[]
  readonly primary: ViewportSelectionItem | null
  readonly revision: number
  readonly lastChange: SelectionChange | null
  readonly filtered: number
}

/**
 * 选择状态机：唯一负责"候选 → 合并 → 主选中 → 变化事件"的实现。
 *
 * 不可变语义：`items` 每次变化产生新数组；调用方可以安全持有旧快照。
 */
export class SelectionStore {
  private current: readonly ViewportSelectionItem[] = []
  private currentPrimary: ViewportSelectionItem | null = null
  private currentRevision = 0
  private currentChange: SelectionChange | null = null
  private filteredCount = 0
  private readonly listeners = new Set<(change: SelectionChange) => void>()
  private readonly keyOf: (item: ViewportSelectionItem) => string
  private readonly primaryKindOrder: readonly string[]
  private selectable: ((item: ViewportSelectionItem) => boolean) | null

  constructor(options: SelectionStoreOptions = {}) {
    this.keyOf = typeof options.keyOf === 'function' ? options.keyOf : selectionItemKey
    this.primaryKindOrder = Array.isArray(options.primaryKindOrder)
      ? [...options.primaryKindOrder]
      : []
    this.selectable =
      typeof options.isSelectable === 'function' ? options.isSelectable : null
    if (typeof options.onChange === 'function') this.listeners.add(options.onChange)
  }

  /** 当前选择项（不可变快照）。 */
  get items(): readonly ViewportSelectionItem[] {
    return this.current
  }

  /** 主选中：按 `primaryKindOrder` 取最后加入的那一个；没有规则时取最后一个。 */
  get primary(): ViewportSelectionItem | null {
    return this.currentPrimary
  }

  /** 集合真的变化过的次数。 */
  get revision(): number {
    return this.currentRevision
  }

  /** 最近一次变化；尚未变化时为 `null`。 */
  get lastChange(): SelectionChange | null {
    return this.currentChange
  }

  /** 最近一次调用被过滤掉的候选数量。 */
  get filtered(): number {
    return this.filteredCount
  }

  /** 替换可选性判定；传 `null` 清空（全部可选）。 */
  setFilter(isSelectable: ((item: ViewportSelectionItem) => boolean) | null): void {
    this.selectable = typeof isSelectable === 'function' ? isSelectable : null
  }

  /** 只读状态快照。 */
  state(): SelectionState {
    return {
      items: this.current,
      primary: this.currentPrimary,
      revision: this.currentRevision,
      lastChange: this.currentChange,
      filtered: this.filteredCount,
    }
  }

  /**
   * 应用一次候选集合。
   *
   * @param candidates 本次交互产生的候选（点选 1 个 / 框选一批；坏数据丢弃）
   * @param options `mode`（未知按 replace）、`source`（未知按 api）
   */
  apply(
    candidates: unknown,
    options: SelectionApplyOptions = {},
  ): SelectionChange {
    const mode = normalizeSelectionMode(options.mode) ?? 'replace'
    const source = normalizeSelectionSource(options.source) ?? 'api'
    const normalized = normalizeSelectionItems(candidates)
    const next: ViewportSelectionItem[] = []
    let filtered = 0
    const selectable = this.selectable
    for (const item of normalized) {
      if (selectable !== null && !selectable(item)) {
        filtered += 1
        continue
      }
      next.push(item)
    }
    this.filteredCount = filtered

    // 每个选择项的键只算一次：`previousKeys` / `mergedKeys` 与数组逐位对齐，
    // 后面的 added / removed / unchanged 全部复用它们。旧实现按项重算
    // `keyOf` 且 removed 用 `merged.some(...)`，框选大批构件时是 O(P×M)，
    // 10000→10000 要等 6 秒；这里降到 O(P+M)。
    const previous = this.current
    const keyOf = this.keyOf
    const previousKeys: string[] = []
    for (const item of previous) previousKeys.push(keyOf(item))

    let merged: ViewportSelectionItem[]
    let mergedKeys: string[]
    if (mode === 'add') {
      merged = [...previous]
      mergedKeys = [...previousKeys]
      const keys = indexByKey(previousKeys)
      for (const item of next) {
        const key = keyOf(item)
        if (keys.has(key)) continue
        keys.set(key, merged.length)
        merged.push(item)
        mergedKeys.push(key)
      }
    } else if (mode === 'toggle') {
      merged = [...previous]
      mergedKeys = [...previousKeys]
      const keys = indexByKey(previousKeys)
      for (const item of next) {
        const key = keyOf(item)
        const position = keys.get(key)
        if (position === undefined) {
          keys.set(key, merged.length)
          merged.push(item)
          mergedKeys.push(key)
          continue
        }
        merged.splice(position, 1)
        mergedKeys.splice(position, 1)
        // 删除后右侧下标整体左移：重建索引，否则后续 toggle 会翻错项。
        // 用已算好的键重建，避免再对整组选择项调一遍 `keyOf`。
        keys.clear()
        mergedKeys.forEach((entry, index) => keys.set(entry, index))
      }
    } else {
      merged = next
      mergedKeys = next.map((item) => keyOf(item))
    }

    const beforeKeys = new Set(previousKeys)
    const afterKeys = new Set(mergedKeys)
    const added: ViewportSelectionItem[] = []
    for (let index = 0; index < merged.length; index += 1) {
      const item = merged[index]
      const key = mergedKeys[index]
      if (item === undefined || key === undefined) continue
      if (!beforeKeys.has(key)) added.push(item)
    }
    const removed: ViewportSelectionItem[] = []
    for (let index = 0; index < previous.length; index += 1) {
      const item = previous[index]
      const key = previousKeys[index]
      if (item === undefined || key === undefined) continue
      if (!afterKeys.has(key)) removed.push(item)
    }

    const unchanged = sameKeySequence(previousKeys, mergedKeys)
    if (unchanged) {
      // 集合没变：**不覆盖** `lastChange`。诊断里的"最近一次变化"应当是真实
      // 发生过的那次（例如点选），而不是随后 store 镜像同步的空操作——
      // 否则验收永远读不到 source=pointer/box。
      return {
        selected: this.current,
        added: [],
        removed: [],
        primary: this.currentPrimary,
        mode,
        source,
        filtered,
        revision: this.currentRevision,
      }
    }

    this.current = merged
    this.currentPrimary = primaryOf(merged, this.primaryKindOrder)
    this.currentRevision += 1
    const change: SelectionChange = {
      selected: this.current,
      added,
      removed,
      primary: this.currentPrimary,
      mode,
      source,
      filtered,
      revision: this.currentRevision,
    }
    this.currentChange = change
    this.emit(change)
    return change
  }

  /** 全量替换（模型树/命令/初始化同步都用它；语义 = `apply(candidates, { mode:'replace' })`）。 */
  replace(candidates: unknown, options: Omit<SelectionApplyOptions, 'mode'> = {}): SelectionChange {
    return this.apply(candidates, { mode: 'replace', source: options.source })
  }

  /** 全选：把候选里所有可选项一次性替换进来。 */
  selectAll(candidates: unknown, options: Omit<SelectionApplyOptions, 'mode'> = {}): SelectionChange {
    return this.replace(candidates, options)
  }

  /** 清空（点空白 / Esc）。 */
  clear(source: unknown = 'api'): SelectionChange {
    return this.replace([], { source })
  }

  /** 订阅变化；返回退订函数。 */
  subscribe(listener: (change: SelectionChange) => void): () => void {
    if (typeof listener !== 'function') return () => {}
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(change: SelectionChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change)
      } catch (error) {
        console.error('[bio-viewport] 选择变化监听失败', error)
      }
    }
  }
}

/** 创建选择状态机（JS 消费方的函数入口）。 */
export function createSelectionStore(options: SelectionStoreOptions = {}): SelectionStore {
  return new SelectionStore(options)
}

/**
 * 两个选择项序列是否逐项相等（键 + 顺序）。
 *
 * 入参是 `apply()` 里已经算好的键数组：与逐项调 `keyOf` 判等完全同语义，
 * 只是不再为比较重算一遍键。
 */
function sameKeySequence(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/** 键 → 下标索引（`add` / `toggle` 逐项查重用；重复键后写覆盖先写）。 */
function indexByKey(keys: readonly string[]): Map<string, number> {
  const index = new Map<string, number>()
  keys.forEach((key, position) => index.set(key, position))
  return index
}

/** 主选中：kind 优先级高者优先，同级取最后加入的；没有优先级规则取最后一个。 */
function primaryOf(
  items: readonly ViewportSelectionItem[],
  kindOrder: readonly string[],
): ViewportSelectionItem | null {
  if (items.length === 0) return null
  if (kindOrder.length === 0) return items[items.length - 1] ?? null
  let best: ViewportSelectionItem | null = null
  let bestRank = Number.POSITIVE_INFINITY
  for (const item of items) {
    const rank = kindOrder.indexOf(item.kind)
    const normalized = rank === -1 ? Number.POSITIVE_INFINITY : rank
    if (normalized <= bestRank) {
      best = item
      bestRank = normalized
    }
  }
  return best
}
