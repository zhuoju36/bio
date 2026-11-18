/**
 * 纵向依赖图。
 *
 * 这是**通用机制**，不含任何专业语义：它只回答
 * "某个量变了，哪些量因此失效，以及它们该按什么顺序重算"。
 *
 * 专业模型自己决定"哪些东西依赖哪些"——
 * 例如结构专业知道"梁截面变了 → 单元刚度失效 → 求解结果失效"，
 * 而核心只知道有向边与传递闭包。
 *
 * 按 [ADR-0006](../../docs/adr/0006-vertical-recompute-horizontal-reconciliation.md)，
 * 依赖只存在于**同一专业内部**（纵向）。
 * 跨专业没有依赖边，跨专业的一致性由协调层在核对时刻比较得出。
 *
 * @example
 * ```ts
 * const graph = new DependencyGraph<string>()
 * graph.dependOn('result', 'stiffness')   // result 依赖 stiffness
 * graph.dependOn('stiffness', 'section')   // stiffness 依赖 section
 * graph.invalidate('section')
 * graph.affected()   // → ['section', 'stiffness', 'result']（依赖在前）
 * ```
 */
export class DependencyGraph<TId = string> {
  /** 节点 → 它依赖的量 */
  readonly #dependencies = new Map<TId, Set<TId>>()
  /** 节点 → 依赖它的量 */
  readonly #dependents = new Map<TId, Set<TId>>()
  /** 已失效（待重算）的节点 */
  readonly #invalidated = new Set<TId>()

  /** 节点总数。 */
  get size(): number {
    return this.#dependencies.size
  }

  /** 已标记失效的节点数。 */
  get invalidatedCount(): number {
    return this.#invalidated.size
  }

  /** 登记一个节点（幂等）。 */
  add(id: TId): void {
    if (!this.#dependencies.has(id)) this.#dependencies.set(id, new Set())
    if (!this.#dependents.has(id)) this.#dependents.set(id, new Set())
  }

  /**
   * 移除节点，并断开它与其它节点的全部依赖边。
   *
   * 移除后，依赖它的量**不会**自动失效——它们会在下次
   * {@link invalidate} 或重新登记时被正确处理。
   */
  remove(id: TId): void {
    for (const dependency of this.#dependencies.get(id) ?? []) {
      this.#dependents.get(dependency)?.delete(id)
    }
    for (const dependent of this.#dependents.get(id) ?? []) {
      this.#dependencies.get(dependent)?.delete(id)
    }
    this.#dependencies.delete(id)
    this.#dependents.delete(id)
    this.#invalidated.delete(id)
  }

  /**
   * 声明 `id` 依赖 `dependency`：`dependency` 变了，`id` 就失效。
   *
   * 两个节点都会被自动登记，因此调用顺序不影响结果。
   *
   * @throws 当 `id` 与 `dependency` 相同时抛出——自依赖是死循环。
   */
  dependOn(id: TId, dependency: TId): void {
    if (Object.is(id, dependency)) {
      throw new Error('依赖图不允许自依赖')
    }
    this.add(id)
    this.add(dependency)
    this.#dependencies.get(id)!.add(dependency)
    this.#dependents.get(dependency)!.add(id)
  }

  /** 解除一条依赖边（幂等）。 */
  undepend(id: TId, dependency: TId): void {
    this.#dependencies.get(id)?.delete(dependency)
    this.#dependents.get(dependency)?.delete(id)
  }

  /** 直接依赖 `id` 的量。 */
  dependents(id: TId): readonly TId[] {
    return [...(this.#dependents.get(id) ?? [])]
  }

  /** `id` 直接依赖的量。 */
  dependencies(id: TId): readonly TId[] {
    return [...(this.#dependencies.get(id) ?? [])]
  }

  /** 标记某个量已变更（失效）。 */
  invalidate(id: TId): void {
    this.add(id)
    this.#invalidated.add(id)
  }

  /** 批量标记失效。 */
  invalidateMany(ids: Iterable<TId>): void {
    for (const id of ids) this.invalidate(id)
  }

  /** 清除全部失效标记（重算完成后调用）。 */
  clearInvalidation(): void {
    this.#invalidated.clear()
  }

  /**
   * 受影响的量：已失效的量 + 传递依赖它们的全部量。
   *
   * 返回顺序是**拓扑序**——依赖在前、被依赖者在后，
   * 因此按此顺序重算是正确的。
   *
   * @throws 当受影响子图存在环时抛出。环意味着"改 A 要重算 B，但 B 又依赖 A"，
   *         没有合法的重算顺序——必须由专业模型修正，而不是由平台猜一个顺序。
   */
  affected(): readonly TId[] {
    if (this.#invalidated.size === 0) return []

    const affected = new Set<TId>()
    const stack: TId[] = [...this.#invalidated]
    while (stack.length > 0) {
      const current = stack.pop()!
      if (affected.has(current)) continue
      affected.add(current)
      for (const dependent of this.#dependents.get(current) ?? []) {
        if (!affected.has(dependent)) stack.push(dependent)
      }
    }

    return this.#topologicalOrder(affected, '受影响子图')
  }

  /**
   * 整图是否存在环。
   *
   * 环意味着依赖关系不自洽——专业模型应当修正它。
   */
  hasCycle(): boolean {
    try {
      this.#topologicalOrder(new Set(this.#dependencies.keys()), '依赖图')
      return false
    } catch {
      return true
    }
  }

  /**
   * 拓扑排序：依赖在被依赖者之前。
   *
   * @param subset 只在给定的节点集合内排序
   * @param label 出错时用于报错的名称
   */
  #topologicalOrder(subset: ReadonlySet<TId>, label: string): TId[] {
    const indegree = new Map<TId, number>()
    for (const node of subset) {
      let count = 0
      for (const dependency of this.#dependencies.get(node) ?? []) {
        if (subset.has(dependency)) count++
      }
      indegree.set(node, count)
    }

    const queue: TId[] = []
    for (const node of subset) {
      if (indegree.get(node) === 0) queue.push(node)
    }

    const sorted: TId[] = []
    while (queue.length > 0) {
      const current = queue.shift()!
      sorted.push(current)
      for (const dependent of this.#dependents.get(current) ?? []) {
        if (!subset.has(dependent)) continue
        const remaining = indegree.get(dependent)! - 1
        indegree.set(dependent, remaining)
        if (remaining === 0) queue.push(dependent)
      }
    }

    if (sorted.length !== subset.size) {
      throw new Error(`${label}存在环，无法确定重算顺序`)
    }
    return sorted
  }
}
