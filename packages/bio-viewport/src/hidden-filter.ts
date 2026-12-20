/**
 * 可见 / 锁定过滤的**唯一口径**（Phase 2）。
 *
 * ## 为什么要抽出来
 *
 * 结构视口在 Phase 1 之前有四五条"哪些东西能被选中"的判断：点选（线框批次）、
 * 点选（实体网格）、框选（屏幕图元）、模型树（跨包事件）、命令选择。它们各写
 * 一份隐藏判断，只要有一条漏了，就会出现"看不见但能选中 / 看不见却被删除"。
 *
 * 本模块给出一条统一的可选性判定：
 *
 * ```
 * 可选中 = 该类没有整类隐藏
 *        ∧ 不在逐对象隐藏集合
 *        ∧ 不在逐对象不可用集合（未激活/施工阶段幽灵）
 * ```
 *
 * **锁定不影响选择**：模型锁只禁写（绘制/删除/拖动/复制），选择、框选、切视图
 * 照常——这是 `lock-guard` 已经钉住的产品语义（见 p295/p301 的锁定断言）。
 * 所以 `isSelectable()` 不看锁定，`isEditable()` 才看。
 *
 * 本模块不 import three / DOM：纯逻辑，`node --test` 可直接测（见
 * `hidden-filter.test.ts`）。id 的口径是"正整数"（与结构/文档的 id 一致），
 * `kind` 是领域层自己定义的字符串（内核不解释）。
 */

/** 选择项（与 `contracts.ts` 的 `ViewportSelectionItem` 同形；用最小结构避免循环依赖）。 */
export interface FilterSelectionItem {
  readonly kind: string
  readonly id: string | number
  readonly subId?: string | number
}

/** 过滤快照：只给数量，给验收/诊断用，不暴露内部集合。 */
export interface SelectionGateSnapshot {
  /** 逐对象隐藏的条数（`kind → count`）。 */
  readonly hidden: Readonly<Record<string, number>>
  /** 逐对象不可用的条数（`kind → count`）。 */
  readonly unavailable: Readonly<Record<string, number>>
  /** 逐对象锁定的条数（`kind → count`）。 */
  readonly locked: Readonly<Record<string, number>>
  /** 整类隐藏的 kind（排序后）。 */
  readonly kindHidden: readonly string[]
  /** 模型级锁（v1 结构只有这一种锁）。 */
  readonly modelLocked: boolean
}

/** 单个 kind 的 id 集合（内部状态）。 */
type IdSets = Map<string, Set<string>>

/** 把任意可迭代输入规范成正整数集合；坏数据/非数字一律忽略。 */
export function normalizeIdSet(values: unknown): Set<number> {
  const result = new Set<number>()
  if (values === null || values === undefined || typeof values !== 'object') return result
  if (!(Symbol.iterator in values)) return result
  for (const value of values as Iterable<unknown>) {
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) result.add(value)
  }
  return result
}

/** 多个 id 集合的并集（不改入参）。 */
export function combineIdSets(...sources: unknown[]): Set<number> {
  const result = new Set<number>()
  for (const source of sources) {
    for (const id of normalizeIdSet(source)) result.add(id)
  }
  return result
}

/**
 * 选择目标是否因"看不见"而不可选（模型树 / 跨包选择请求用）。
 *
 * `showNodes === false` 时整类不可选；逐结点隐藏由 `hiddenNodes` 提供
 * （`store.hiddenJointIds` 的广播镜像）。连接与构件共用 `hiddenMembers`
 * 的逐对象隐藏口径（v7 连接就是 `members[].kind === 'link'`）；支座 / 编组
 * 不在隐藏口径里。
 *
 * @param selection 选择目标（`{ kind, id }`）
 * @param visibility `hiddenMembers` = 显式隐藏 ∪ 整类隐藏的并集
 *   （由领域层的 `hiddenMembersForView()` 提供）；`hiddenNodes` = 逐结点隐藏
 */
export function isSelectionHidden(
  selection: { readonly kind?: unknown; readonly id?: unknown } | null | undefined,
  visibility: {
    readonly showNodes?: unknown
    readonly hiddenMembers?: unknown
    readonly hiddenNodes?: unknown
  } = {},
): boolean {
  const kind = typeof selection?.kind === 'string' ? selection.kind : ''
  const id = typeof selection?.id === 'number' ? selection.id : Number(selection?.id)
  if (kind === 'node' || kind === 'isolated-node') {
    if (visibility.showNodes === false) return true
    if (!Number.isInteger(id) || id <= 0) return false
    return normalizeIdSet(visibility.hiddenNodes).has(id)
  }
  if (kind !== 'member' && kind !== 'link') return false
  if (!Number.isInteger(id) || id <= 0) return false
  return normalizeIdSet(visibility.hiddenMembers).has(id)
}

/** 选择项 → 过滤键。 */
function keyOf(item: FilterSelectionItem): string {
  return `${item.kind}\u0000${String(item.id)}`
}

/**
 * 统一的可见 / 锁定过滤闸门。
 *
 * 领域层每帧（或每次拾取前）把当前隐藏/不可用/锁定集合按 kind 灌进来，
 * 拾取、框选、hover、模型树、命令选择都只问 `isSelectable()`。
 */
export class SelectionGate {
  private readonly hiddenSets: IdSets = new Map()
  private readonly unavailableSets: IdSets = new Map()
  private readonly lockedSets: IdSets = new Map()
  private readonly hiddenKinds = new Set<string>()
  private modelLocked = false

  /** 替换某个 kind 的隐藏集合（`hidden` 为空集合表示该 kind 没有隐藏项）。 */
  setHidden(kind: string, values: unknown): void {
    this.setKindSet(this.hiddenSets, kind, values)
  }

  /** 替换某个 kind 的不可用集合（未激活/幽灵对象：不可选，但不等于隐藏）。 */
  setUnavailable(kind: string, values: unknown): void {
    this.setKindSet(this.unavailableSets, kind, values)
  }

  /** 替换某个 kind 的锁定集合（逐对象锁；结构 v1 还没有，CAD 图层会用到）。 */
  setLocked(kind: string, values: unknown): void {
    this.setKindSet(this.lockedSets, kind, values)
  }

  /** 整类隐藏（如结构"结点显示=隐藏"）：该 kind 的所有对象都不可见/不可选。 */
  setKindHidden(kind: string, hidden: boolean): void {
    const token = typeof kind === 'string' ? kind.trim() : ''
    if (token === '') return
    if (hidden) this.hiddenKinds.add(token)
    else this.hiddenKinds.delete(token)
  }

  /** 模型级锁（结构 v1 的唯一锁；不影响选择，只影响编辑）。 */
  setModelLocked(locked: boolean): void {
    this.modelLocked = locked === true
  }

  /** 当前模型是否锁定。 */
  get locked(): boolean {
    return this.modelLocked
  }

  /** 该项是否可见（整类隐藏 ∨ 逐对象隐藏 → 不可见）。 */
  isVisible(item: FilterSelectionItem | null | undefined): boolean {
    if (!isItem(item)) return false
    return this.isVisibleId(item.kind, item.id)
  }

  /** 该项是否可选（可见 ∧ 未标记不可用）。 */
  isSelectable(item: FilterSelectionItem | null | undefined): boolean {
    if (!isItem(item)) return false
    return this.isSelectableId(item.kind, item.id)
  }

  /** 该项是否可编辑（可选 ∧ 未被逐对象锁定 ∧ 模型未锁）。 */
  isEditable(item: FilterSelectionItem | null | undefined): boolean {
    if (!isItem(item)) return false
    return this.isEditableId(item.kind, item.id)
  }

  /**
   * `isVisible` 的**无分配**版本（`kind` + `id` 分开传）。
   *
   * 拾取/框选的热路径会遍历上万构件；每次构造 `{kind, id}` 对象会让 GC 在
   * 一次框选里分配上万个短命对象。热路径用这个，通用路径用对象版本。
   */
  isVisibleId(kind: string, id: string | number): boolean {
    if (typeof kind !== 'string' || kind === '') return false
    if (this.hiddenKinds.has(kind)) return false
    return !this.hasId(this.hiddenSets, kind, id)
  }

  /** `isSelectable` 的无分配版本。 */
  isSelectableId(kind: string, id: string | number): boolean {
    if (!this.isVisibleId(kind, id)) return false
    return !this.hasId(this.unavailableSets, kind, id)
  }

  /** `isEditable` 的无分配版本。 */
  isEditableId(kind: string, id: string | number): boolean {
    if (!this.isSelectableId(kind, id)) return false
    if (this.modelLocked) return false
    return !this.hasId(this.lockedSets, kind, id)
  }

  /** 过滤出可选项（保持输入顺序）。 */
  filterSelectable<T extends FilterSelectionItem>(items: readonly T[]): T[] {
    return items.filter((item) => this.isSelectable(item))
  }

  /** 过滤出可编辑项（保持输入顺序）。 */
  filterEditable<T extends FilterSelectionItem>(items: readonly T[]): T[] {
    return items.filter((item) => this.isEditable(item))
  }

  /** 只读快照（诊断/验收用；不暴露内部集合本身）。 */
  snapshot(): SelectionGateSnapshot {
    return {
      hidden: countsOf(this.hiddenSets),
      unavailable: countsOf(this.unavailableSets),
      locked: countsOf(this.lockedSets),
      kindHidden: [...this.hiddenKinds].sort(),
      modelLocked: this.modelLocked,
    }
  }

  private setKindSet(target: IdSets, kind: string, values: unknown): void {
    const token = typeof kind === 'string' ? kind.trim() : ''
    if (token === '') return
    const ids = normalizeIdSet(values)
    if (ids.size === 0) {
      target.delete(token)
      return
    }
    const keys = new Set<string>()
    for (const id of ids) keys.add(String(id))
    target.set(token, keys)
  }

  private hasId(target: IdSets, kind: string, id: string | number): boolean {
    const keys = target.get(kind)
    if (keys === undefined) return false
    if (typeof id !== 'string' && typeof id !== 'number') return false
    return keys.has(String(id))
  }
}

/** 创建过滤闸门（与 `new SelectionGate()` 等价，给 JS 消费方一个函数入口）。 */
export function createSelectionGate(): SelectionGate {
  return new SelectionGate()
}

/** 选择项的形态校验：kind 非空、id 是 string/number。 */
function isItem(value: FilterSelectionItem | null | undefined): value is FilterSelectionItem {
  if (value === null || value === undefined || typeof value !== 'object') return false
  if (typeof value.kind !== 'string' || value.kind === '') return false
  return typeof value.id === 'string' || typeof value.id === 'number'
}

/** `Map<kind, Set<id>>` → 只读计数快照。 */
function countsOf(sets: IdSets): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const [kind, ids] of sets) counts[kind] = ids.size
  return counts
}

/** 过滤键（测试/诊断用；与 `SelectionStore` 的默认键一致）。 */
export function selectionFilterKey(item: FilterSelectionItem): string {
  return keyOf(item)
}
