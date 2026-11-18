import type { Guid } from './identity.ts'
import type { BBox } from './model.ts'

/**
 * 空间节点的种类。
 *
 * 对应 IFC 的空间层级（`IfcProject` → `IfcSite` → `IfcBuilding` →
 * `IfcBuildingStorey` → `IfcSpace`），并额外包含**轴网**。
 *
 * `grid` 是一个轴线（一条定位轴），名字是轴号（如 `①`、`A`），
 * 包围盒是轴线的延伸范围。
 *
 * 轴网属于**共享基础服务**而非某个专业：建筑与结构用同一套轴网定位，
 * 共享的是"这套轴网是同一套"这一身份，不是任何专业语义。
 */
export type SpatialKind =
  | 'project'
  | 'site'
  | 'building'
  | 'storey'
  | 'space'
  | 'zone'
  /** 轴线。 */
  | 'grid'

/**
 * 空间索引中的一个节点。
 *
 * ⚠️ 这是一个**轻量定位器**，不是 BIM 模型：
 * 它只有 id、名字、父子关系、包围盒，**没有**几何、属性集、材料。
 * 专业模型各自持有自己的完整语义，空间索引只负责"各专业说的『S-3 层』是同一层"。
 */
export interface SpatialNode {
  readonly guid: Guid
  readonly kind: SpatialKind
  readonly name: string
  readonly parent?: Guid
  readonly children: readonly Guid[]
  readonly bbox?: BBox
}

/** 空间索引的只读查询接口。 */
export interface SpatialIndex {
  get(guid: Guid): SpatialNode | undefined
  /** 按 `A/B/C` 形式的名称路径定位；段以 `#` 开头时按 guid 匹配。 */
  byPath(path: string): SpatialNode | undefined
  /** 全部楼层节点。 */
  storeys(): readonly SpatialNode[]
  /** 指定楼层下的空间（房间）。 */
  spacesIn(storey: Guid): readonly SpatialNode[]
  /** 自根到该节点的祖先链（不含自身）。 */
  ancestors(guid: Guid): readonly SpatialNode[]
  /** 该节点的全部后代。 */
  descendants(guid: Guid): readonly SpatialNode[]
}

/** 可写的空间索引。宿主用它随模型演进而更新空间结构。 */
export interface MutableSpatialIndex extends SpatialIndex {
  /** 新增或替换一个节点。替换时以新节点的 `children` 为准。 */
  upsert(node: SpatialNode): void
  /** 移除一个节点（不递归移除其后代）。 */
  remove(guid: Guid): void
  /** 节点总数。 */
  readonly size: number
}

/**
 * 空间索引的内存实现。
 *
 * 结构上以节点的 `children` 数组为准，`parent` 字段在写入时**归一化**，
 * 保证对外读到的节点永远自洽。节点记录采用写时复制：
 * 两次修改之间返回的是同一对象，修改后返回新对象。
 */
export class SpatialIndexImpl implements MutableSpatialIndex {
  readonly #nodes = new Map<Guid, SpatialNode>()
  readonly #children = new Map<Guid, Guid[]>()
  readonly #parentOf = new Map<Guid, Guid>()

  constructor(nodes: readonly SpatialNode[] = []) {
    for (const node of nodes) this.upsert(node)
  }

  get size(): number {
    return this.#nodes.size
  }

  get(guid: Guid): SpatialNode | undefined {
    return this.#nodes.get(guid)
  }

  upsert(node: SpatialNode): void {
    const guid = node.guid
    const previousParent = this.#parentOf.get(guid)

    if (previousParent && previousParent !== node.parent) {
      this.#detachFrom(previousParent, guid)
    }

    const children = [...node.children]
    this.#children.set(guid, children)

    if (node.parent) {
      this.#parentOf.set(guid, node.parent)
      this.#attachTo(node.parent, guid)
    } else {
      this.#parentOf.delete(guid)
    }

    // 归一化：子节点的 parent 指向本节点
    for (const child of children) {
      this.#parentOf.set(child, guid)
      const existing = this.#nodes.get(child)
      if (existing) {
        this.#nodes.set(child, { ...existing, parent: guid })
      }
    }

    const { parent, ...rest } = node
    this.#nodes.set(guid, parent ? { ...rest, parent } : rest)
  }

  remove(guid: Guid): void {
    const parent = this.#parentOf.get(guid)
    if (parent) this.#detachFrom(parent, guid)
    this.#parentOf.delete(guid)
    this.#children.delete(guid)
    this.#nodes.delete(guid)
  }

  byPath(path: string): SpatialNode | undefined {
    const segments = path.split('/').filter((s) => s.length > 0)
    if (segments.length === 0) return undefined

    let current: SpatialNode | undefined
    let pool: readonly SpatialNode[] = this.#roots()

    for (const segment of segments) {
      const match = pool.find((node) =>
        segment.startsWith('#') ? node.guid === segment.slice(1) : node.name === segment,
      )
      if (!match) return undefined
      current = match
      pool = this.#childNodes(match.guid)
    }
    return current
  }

  storeys(): readonly SpatialNode[] {
    return [...this.#nodes.values()].filter((node) => node.kind === 'storey')
  }

  spacesIn(storey: Guid): readonly SpatialNode[] {
    return this.#childNodes(storey).filter((node) => node.kind === 'space')
  }

  ancestors(guid: Guid): readonly SpatialNode[] {
    const chain: SpatialNode[] = []
    let current = this.#nodes.get(guid)
    while (current?.parent) {
      const parent = this.#nodes.get(current.parent)
      if (!parent) break
      chain.push(parent)
      current = parent
    }
    return chain
  }

  descendants(guid: Guid): readonly SpatialNode[] {
    const out: SpatialNode[] = []
    const stack = [...(this.#children.get(guid) ?? [])]
    while (stack.length > 0) {
      const next = stack.pop()!
      const node = this.#nodes.get(next)
      if (!node) continue
      out.push(node)
      stack.push(...(this.#children.get(next) ?? []))
    }
    return out
  }

  #attachTo(parent: Guid, child: Guid): void {
    const list = this.#children.get(parent) ?? []
    if (!list.includes(child)) {
      this.#children.set(parent, [...list, child])
    }
  }

  #detachFrom(parent: Guid, child: Guid): void {
    const list = this.#children.get(parent)
    if (!list) return
    this.#children.set(
      parent,
      list.filter((g) => g !== child),
    )
  }

  #childNodes(guid: Guid): readonly SpatialNode[] {
    return (this.#children.get(guid) ?? [])
      .map((g) => this.#nodes.get(g))
      .filter((node): node is SpatialNode => node !== undefined)
  }

  #roots(): readonly SpatialNode[] {
    return [...this.#nodes.values()].filter((node) => !node.parent)
  }
}
