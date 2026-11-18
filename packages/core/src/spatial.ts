import type { Guid } from './identity.ts'
import type { BBox } from './model.ts'

/**
 * 空间节点的种类。
 *
 * 对应 IFC 的空间层级（`IfcProject` → `IfcSite` → `IfcBuilding` →
 * `IfcBuildingStorey` → `IfcSpace`），但平台**只保留定位所需的信息**。
 */
export type SpatialKind = 'project' | 'site' | 'building' | 'storey' | 'space' | 'zone'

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

/**
 * 空间索引的内存实现。
 *
 * 节点在构造时一次性建立父子关系并缓存，`query` 类操作均为 O(1) 或 O(深度)。
 */
export class SpatialIndexImpl implements SpatialIndex {
  readonly #nodes = new Map<Guid, SpatialNode>()
  readonly #children = new Map<Guid, Guid[]>()

  constructor(nodes: readonly SpatialNode[]) {
    for (const node of nodes) {
      this.#nodes.set(node.guid, node)
      const bucket = this.#children.get(node.guid) ?? []
      bucket.push(...node.children)
      this.#children.set(node.guid, bucket)
    }
  }

  get(guid: Guid): SpatialNode | undefined {
    return this.#nodes.get(guid)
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
      pool = this.#children.get(match.guid)?.map((g) => this.#nodes.get(g)!) ?? []
    }
    return current
  }

  storeys(): readonly SpatialNode[] {
    return [...this.#nodes.values()].filter((node) => node.kind === 'storey')
  }

  spacesIn(storey: Guid): readonly SpatialNode[] {
    return (this.#children.get(storey) ?? [])
      .map((g) => this.#nodes.get(g)!)
      .filter((node) => node.kind === 'space')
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

  #roots(): readonly SpatialNode[] {
    return [...this.#nodes.values()].filter((node) => !node.parent)
  }
}
