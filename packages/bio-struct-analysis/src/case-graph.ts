/**
 * 工况**依赖图**与**状态机**（ADR-0024 §2）——纯函数，不依赖 Cordis / 求解器。
 *
 * 为什么单独一个模块：
 *
 *  - 依赖图由**字段推导**（`continuesFrom` / 组合 / `modalCase` / `referenceCase` /
 *    `fromCase`），不由列表顺序推导。列表顺序会被复制、粘贴、重排静默改变，
 *    而结果会跟着变、没有任何报错；
 *  - 拓扑排序、前置自动纳入、级联失效都是**纯逻辑**，可以在没有求解器、
 *    没有文件系统、没有网络的单测里把边界（环、悬空、断链）全部走一遍；
 *  - 编排层（P2）只调用这里的函数，不再自己写一份"哪些工况能跑"的判断。
 *
 * 本模块**不抛异常**：输入按运行时数据对待（可能是手改坏的 JSON），
 * 畸形字段报 {@link CaseGraphIssue} 并继续——打开一份坏文档时用户需要看到
 * "哪里坏了"，而不是一个崩掉的界面。
 */

import { CASE_TYPES, NOT_IMPLEMENTED_CASE_TYPES } from './document.ts'
import type { CaseType, DocumentLoadCase, ProjectDocument } from './document.ts'

/* ───────────────────────────── 依赖图 ───────────────────────────── */

/** 依赖边的来源（ADR-0024 §2 的表）。 */
export const CASE_DEPENDENCY_REASONS = [
  'continuesFrom',
  'combination',
  'modalCase',
  'referenceCase',
  'fromCase',
] as const

export type CaseDependencyReason = (typeof CASE_DEPENDENCY_REASONS)[number]

/**
 * 节点是"工况"还是"组合"。
 *
 * 组合**也进图**：`linear-add / envelope / …` 的每个分项都是一条边。
 * 但组合不参与执行（`planRun` 只排工况），它的作用是让"为什么这条工况
 * 被引用"能被画出来、让级联失效能穿过组合。
 */
export type CaseNodeKind = 'case' | 'combination'

/**
 * 图里的一条**依赖边**（一个节点 = 一个依赖方 + 一个来源 + 它的全部前置）。
 *
 * 为什么一个工况可能出现多条同 `name` 的节点：一个工况可以同时有
 * `continuesFrom` 与 `modalCase`（FNA 时程：模态叠加 + 续算），两者来源不同、
 * 校验规则也不同，合成一条会丢掉"这条边是哪来的"。`topologicalOrder` 按
 * **名字合并**，所以多条节点不会把同一工况排两次。
 */
export interface CaseNode {
  /** 依赖方名字：工况名或组合名（两者命名空间必须不相交，见 issue）。 */
  readonly name: string
  /** 依赖方是工况还是组合。 */
  readonly kind: CaseNodeKind
  /** 前置名字（按依赖来源分组；组合节点会有多个）。 */
  readonly dependsOn: readonly string[]
  /** 这组依赖的来源。 */
  readonly reason: CaseDependencyReason
}

/** 图的问题（悬空引用、重名、类型不对……）；由校验器汇总，不在这里抛。 */
export interface CaseGraphIssue {
  readonly code: string
  readonly message: string
  /** 出问题的对象（工况名 / 组合名），便于界面定位。 */
  readonly subject?: string
}

export interface CaseGraph {
  readonly nodes: readonly CaseNode[]
  readonly issues: readonly CaseGraphIssue[]
}

/** 安全写出未知值（模板插值 / String 对畸形对象可能抛）。 */
function describe(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用：退回类型名。
  }
  return `<${typeof value}>`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 工况类型白名单判定（`type` 来自运行时，可能是不认识的字符串）。 */
function isKnownCaseType(value: unknown): value is CaseType {
  return typeof value === 'string' && (CASE_TYPES as readonly string[]).includes(value)
}

/**
 * 一条工况的**专属依赖**（不含组合边）：`continuesFrom` + 类型专属的
 * `modalCase` / `referenceCase` / `fromCase`。
 *
 * 返回 `[source, target, reason]` 三元组；畸形 spec 跳过（由校验器报 spec 问题），
 * 这里只负责"能读出边就读"。
 */
function directDependenciesOf(
  loadCase: Record<string, unknown>,
): readonly { readonly target: string; readonly reason: CaseDependencyReason }[] {
  const edges: { target: string; reason: CaseDependencyReason }[] = []
  const continuesFrom = loadCase['continuesFrom']
  if (typeof continuesFrom === 'string' && continuesFrom.length > 0) {
    edges.push({ target: continuesFrom, reason: 'continuesFrom' })
  }
  const spec: unknown = loadCase['spec']
  if (!isRecord(spec)) return edges
  const type: unknown = loadCase['type']
  // `modalCase` 出现在 response-spectrum 与 time-history（模态叠加）两类工况上。
  if (type === 'response-spectrum' || type === 'time-history') {
    const modalCase = spec['modalCase']
    if (typeof modalCase === 'string' && modalCase.length > 0) {
      edges.push({ target: modalCase, reason: 'modalCase' })
    }
  }
  if (type === 'buckling') {
    const referenceCase = spec['referenceCase']
    if (typeof referenceCase === 'string' && referenceCase.length > 0) {
      edges.push({ target: referenceCase, reason: 'referenceCase' })
    }
  }
  if (type === 'hyperstatic') {
    const fromCase = spec['fromCase']
    if (typeof fromCase === 'string' && fromCase.length > 0) {
      edges.push({ target: fromCase, reason: 'fromCase' })
    }
  }
  return edges
}

/**
 * 从文档**推导**依赖图（ADR-0024 §2）。
 *
 * 边来源（一一对应 ADR 的表）：
 *
 * | 边 | 来源 |
 * |---|---|
 * | `continuesFrom` | `case.continuesFrom` |
 * | `combination` | `combination.factors` 的每个工况名 |
 * | `modalCase` | `response-spectrum` / `time-history` 的 `spec.modalCase` |
 * | `referenceCase` | `buckling.spec.referenceCase` |
 * | `fromCase` | `hyperstatic.spec.fromCase` |
 *
 * 悬空引用、重名、名字空间冲突**只报 issue**（不抛异常），让调用方能一次性
 * 看到全部问题；环由 {@link topologicalOrder} 负责（环是"排序"的问题，
 * 不是"图能不能建"的问题）。
 *
 * @param document 可能是畸形运行时数据；缺 `loadCases` / 非数组都不抛异常。
 */
export function buildCaseGraph(document: ProjectDocument): CaseGraph {
  if (!isRecord(document)) {
    return {
      nodes: [],
      issues: [
        {
          code: 'case-graph-document-malformed',
          message: '文档根不是对象，无法推导工况依赖图。',
        },
      ],
    }
  }
  return buildCaseGraphFrom(document.loadCases, document.loadCombinations)
}

/**
 * 从**两份运行时候选数据**推导依赖图（{@link buildCaseGraph} 的通用核心）。
 *
 * 为什么单独导出：编排层拿到的是**派生 IR 的工况**（`AnalysisCase`，
 * 每工况自带类型 / `spec` / `continuesFrom`），不是完整文档；两者在图这一层
 * 的形状相同（`name` / `type` / `spec` / 组合的 `factors`），没必要为了建图
 * 把 IR 再包成一份假文档。本函数对同一批字段做同一套判定，图与校验不会分叉。
 *
 * 输入按**运行时数据**对待：非数组 / 非对象只报 issue，不抛异常。
 */
export function buildCaseGraphFrom(
  rawCases: unknown,
  rawCombinations: unknown,
): CaseGraph {
  const nodes: CaseNode[] = []
  const issues: CaseGraphIssue[] = []

  if (!Array.isArray(rawCases)) {
    issues.push({
      code: 'case-graph-loadcases-malformed',
      message: 'loadCases 不是数组，无法推导工况依赖图。',
    })
  }
  if (!Array.isArray(rawCombinations)) {
    issues.push({
      code: 'case-graph-combinations-malformed',
      message: 'loadCombinations 不是数组，无法推导组合依赖。',
    })
  }

  const loadCases: readonly unknown[] = Array.isArray(rawCases) ? rawCases : []
  const combinations: readonly unknown[] = Array.isArray(rawCombinations) ? rawCombinations : []

  /** 已知工况名集合（**不看类型**，悬空判定只问"在不在"）。 */
  const knownCaseNames = new Set<string>()

  for (const [index, rawCase] of loadCases.entries()) {
    if (!isRecord(rawCase)) {
      issues.push({
        code: 'case-graph-case-malformed',
        message: `loadCases[${index}] 不是对象（实际 ${describe(rawCase)}），已跳过。`,
      })
      continue
    }
    const name: unknown = rawCase['name']
    if (typeof name !== 'string' || name.length === 0) {
      issues.push({
        code: 'case-graph-case-name-invalid',
        message: `loadCases[${index}].name 必须是非空字符串（实际 ${describe(name)}），已跳过。`,
      })
      continue
    }
    if (knownCaseNames.has(name)) {
      issues.push({
        code: 'case-graph-case-name-duplicate',
        subject: name,
        message: `荷载工况名 ${JSON.stringify(name)} 重复；工况名是依赖图与结果的键，重名会让依赖指向不确定的一条。`,
      })
      continue
    }
    knownCaseNames.add(name)
  }

  /** 名字 → 引用它的地方（悬空引用要一次列全，而不是修一个撞一个）。 */
  const dangling = new Map<string, string[]>()

  const requireCase = (target: string, source: string, reason: CaseDependencyReason): boolean => {
    if (knownCaseNames.has(target)) return true
    const key = `${target}\u0000${reason}`
    const sources = dangling.get(key)
    const label = reason === 'combination' ? `组合 ${JSON.stringify(source)}` : `工况 ${JSON.stringify(source)}`
    if (sources === undefined) dangling.set(key, [label])
    else sources.push(label)
    return false
  }

  // ── 工况的边 ────────────────────────────────────────────────────
  for (const rawCase of loadCases) {
    if (!isRecord(rawCase)) continue
    const name: unknown = rawCase['name']
    if (typeof name !== 'string' || !knownCaseNames.has(name)) continue

    const type: unknown = rawCase['type']
    if (!isKnownCaseType(type)) {
      issues.push({
        code: 'case-graph-case-type-unknown',
        subject: name,
        message:
          `荷载工况 ${JSON.stringify(name)} 的类型 ${describe(type)} 不被本程序识别；` +
          `可用类型：${CASE_TYPES.join(' / ')}。`,
      })
      // 类型未知时仍然可能读出一条 continuesFrom 边（续算与类型无关），照读。
    }

    for (const edge of directDependenciesOf(rawCase)) {
      if (edge.target === name) {
        // 自指是环的最短形式，交由 topologicalOrder 报；这里仍建边，让环被发现。
        nodes.push({ name, kind: 'case', dependsOn: [edge.target], reason: edge.reason })
        continue
      }
      if (!requireCase(edge.target, name, edge.reason)) {
        // 悬空引用仍然建边：拓扑排序会把"不存在的名字"当成无出边的结点，
        // 而 issue 已经告诉用户该补哪个工况。
        nodes.push({ name, kind: 'case', dependsOn: [edge.target], reason: edge.reason })
        continue
      }
      // 类型正确性（modalCase 必须指向 modal 等）属于**校验**，不是图；
      // 放在校验器里统一报，避免同一问题出现两条措辞不同的消息。
      nodes.push({ name, kind: 'case', dependsOn: [edge.target], reason: edge.reason })
    }
  }

  // ── 组合的边 ────────────────────────────────────────────────────
  for (const [index, rawCombination] of combinations.entries()) {
    if (!isRecord(rawCombination)) {
      issues.push({
        code: 'case-graph-combination-malformed',
        message: `loadCombinations[${index}] 不是对象（实际 ${describe(rawCombination)}），已跳过。`,
      })
      continue
    }
    const name: unknown = rawCombination['name']
    if (typeof name !== 'string' || name.length === 0) {
      issues.push({
        code: 'case-graph-combination-name-invalid',
        message: `loadCombinations[${index}].name 必须是非空字符串（实际 ${describe(name)}），已跳过。`,
      })
      continue
    }
    if (knownCaseNames.has(name)) {
      issues.push({
        code: 'case-graph-name-ambiguous',
        subject: name,
        message:
          `荷载组合名 ${JSON.stringify(name)} 与一条荷载工况重名；依赖图、结果与状态表都按名字索引，` +
          '重名会让"改这条工况的结果要失效谁"无法判断。请改名，使组合与工况的名字不相交。',
      })
      continue
    }

    const factors: unknown = rawCombination['factors']
    if (!isRecord(factors)) {
      issues.push({
        code: 'case-graph-combination-factors-malformed',
        subject: name,
        message:
          `荷载组合 ${JSON.stringify(name)} 的 factors 必须是"工况名 → 系数"的对象（实际 ${describe(factors)}）。`,
      })
      continue
    }
    const dependsOn: string[] = []
    for (const target of Object.keys(factors)) {
      if (!requireCase(target, name, 'combination')) continue
      dependsOn.push(target)
    }
    nodes.push({ name, kind: 'combination', dependsOn, reason: 'combination' })
  }

  for (const [key, sources] of dangling) {
    const [target = '', reason = ''] = key.split('\u0000')
    const reasonLabel = reason === 'combination' ? '组合' : '依赖'
    issues.push({
      code: 'case-graph-dangling-reference',
      subject: target,
      message:
        `荷载工况 ${JSON.stringify(target)} 不存在，但被 ${sources.join('、')} 的${reasonLabel}引用；` +
        '请补上该工况，或把这些引用改成文档里已有的工况名。',
    })
  }

  return { nodes, issues }
}

/* ───────────────────────────── 续算链 ───────────────────────────── */

/**
 * 内核能**真正执行**的续算链类别（ADR-0024 §5 / P4）。
 *
 * 只有"静力增量续算"两类：
 *
 *  - `linear-static`：线性静力链。每一步都是"累计荷载下的一次线性求解"，
 *    与"一次加载到终态"在数学上等价（叠加原理），适配层用累加荷载验证这一点；
 *  - `nonlinear-static`（`spec.solution` 缺省 / `'standard'`）：非线性静力链，
 *    走内核 `solve_staged_nonlinear` 的"同模型 + 增量荷载 + 状态跨阶段"路径。
 *
 * **不在**这里 = 内核没有"从某工况末态续算"的入口，求解器必须显式拒绝：
 * 线性时程（从零开始）、p-Δ / 弧长（每一步都是"一次加载到参考荷载"的终态，
 * 不是可叠加的增量状态）、模态 / 屈曲 / 反应谱 / 施工阶段（没有该语义）、
 * 以及非线性时程（需要瞬态状态传递，内核的瞬态积分不含状态更新）。
 */
export const CONTINUATION_CHAIN_CLASSES = ['linear-static', 'nonlinear-static'] as const

export type ContinuationChainClass = (typeof CONTINUATION_CHAIN_CLASSES)[number]

/**
 * 一条工况能参与哪一类续算链；`undefined` = 不能作为续算端点。
 *
 * 输入按**运行时数据**对待（可能是手改坏的 IR）：缺字段 / 未知类型一律
 * 返回 `undefined`，由调用方给出可操作的原因，不在这里抛。
 */
export function continuationChainClassOf(rawCase: unknown): ContinuationChainClass | undefined {
  if (!isRecord(rawCase)) return undefined
  const type = rawCase['type']
  if (type === 'linear-static') return 'linear-static'
  if (type !== 'nonlinear-static') return undefined
  const spec = rawCase['spec']
  if (!isRecord(spec)) return undefined
  const solution = spec['solution']
  // 缺省 = standard（与 `caseAnalysisType` 同一口径：不写 solution 就是标准静力）。
  if (solution === undefined || solution === 'standard') return 'nonlinear-static'
  return undefined
}

/**
 * 从工况表推导**续算链**（每条 = 从"无 `continuesFrom` 的链头"沿
 * `continuesFrom` 走到末端的一条线性路径）。
 *
 * ## 为什么需要它
 *
 * 续算的执行单位不是单条工况，而是整条链：状态只存在于链的推进过程里，
 * 拆开执行就会丢掉材料内部状态（塑性 / 损伤），得到"看起来完整"的错结果
 * （ADR-0024 §5 被否方案最后一行）。编排层与求解器需要同一份"哪些工况是一条链、
 * 顺序是什么"的推导，各写一份必然分叉。
 *
 * ## 分叉 = 多条链
 *
 * 两条工况可以同时从同一条工况续算（`A→B`、`A→C`）：它们是**两条链**。
 * 内核的阶段推进只有"上一阶段末"这一份状态，没有状态分叉，所以不能把
 * `[A, B, C]` 当成一条链（那样 C 会继承 B 的末态，而不是 A 的）。
 *
 * ## 断链与环不在这里报
 *
 * - `continuesFrom` 指向不存在的工况 → 不是链（悬空由 `buildCaseGraphFrom`
 *   的 `case-graph-dangling-reference` 报，执行期由 `planRun` 的 `case-missing` 拦）；
 * - 自指 / 环 → 环上工况没有链头，本函数不会把它们放进任何链（环由
 *   `topologicalOrder` 报 `cycle`，执行期由 `planRun` 拦）。
 *
 * 换句话说：**没进任何链、却带着合法 `continuesFrom` 的工况并不存在**；
 * 不在链里的续算工况必然是断链 / 环 / 自指，执行期一定起不来。
 *
 * 返回值按链头名、再按路径字典序排序，保证同一输入的输出稳定。
 */
export function continuationChainsFrom(rawCases: unknown): readonly (readonly string[])[] {
  if (!Array.isArray(rawCases)) return []

  /** 名字 → 工况（同名取第一条：重名由图的 `-duplicate` issue 报）。 */
  const byName = new Map<string, Record<string, unknown>>()
  const order: string[] = []
  for (const raw of rawCases) {
    if (!isRecord(raw)) continue
    const name = raw['name']
    if (typeof name !== 'string' || name.length === 0) continue
    if (byName.has(name)) continue
    byName.set(name, raw)
    order.push(name)
  }

  const predecessorOf = new Map<string, string>()
  const childrenOf = new Map<string, string[]>()
  for (const name of order) {
    const from = byName.get(name)?.['continuesFrom']
    if (typeof from !== 'string' || from.length === 0) continue
    if (from === name) continue
    if (!byName.has(from)) continue
    predecessorOf.set(name, from)
    const children = childrenOf.get(from)
    if (children === undefined) childrenOf.set(from, [name])
    else children.push(name)
  }

  const chains: string[][] = []
  for (const head of order) {
    if (predecessorOf.has(head)) continue
    // 显式栈而不是递归：链可能很长（施工 / 续算链），递归深度会随文档规模增长。
    const stack: string[][] = [[head]]
    while (stack.length > 0) {
      const path = stack.pop()
      if (path === undefined) break
      const tail = path[path.length - 1]
      if (tail === undefined) continue
      const children = childrenOf.get(tail) ?? []
      if (children.length === 0) {
        chains.push(path)
        continue
      }
      for (const child of children) {
        // 环不会从链头可达（环上工况都有前置）；这里仍挡住，避免畸形输入造出无限路径。
        if (path.includes(child)) continue
        stack.push([...path, child])
      }
    }
  }
  chains.sort((left, right) => {
    const headOrder = (left[0] ?? '').localeCompare(right[0] ?? '')
    return headOrder !== 0 ? headOrder : left.join('\u0000').localeCompare(right.join('\u0000'))
  })
  return chains
}

/* ───────────────────────────── 拓扑排序 ─────────────────────────── */

export interface TopologicalOrderResult {
  /**
   * 拓扑序（前置在前）。
   *
   * **有环时为空数组**：ADR-0024 §2 要求"有环 → 显式失败并列出环上的工况名，
   * 不猜顺序"。给出一个"去掉环之后的部分顺序"会让调用方误以为可以按它执行。
   */
  readonly order: readonly string[]
  /**
   * 环：每个环一个名字数组（按依赖方向排列，**不重复**首尾）。
   *
   * 多个互不相交的环各自一项；同一强连通分量里存在多个环时只给一条
   * 能走回起点的路径——目的是让用户看到"这几条互相等"，而不是枚举所有环。
   */
  readonly cycles: readonly (readonly string[])[]
}

/**
 * Kahn 拓扑排序；**有环 → 返回环上的工况名，`order` 为空**。
 *
 * 图按**名字合并**（同一工况的多条依赖边合成一个结点）。引用到图里没出现过的
 * 名字时，把它当作无出边的结点（悬空引用由 `buildCaseGraph` 报 issue）。
 */
export function topologicalOrder(graph: CaseGraph): TopologicalOrderResult {
  const adjacency = new Map<string, Set<string>>()
  const indegree = new Map<string, number>()

  const ensure = (name: string): void => {
    if (!adjacency.has(name)) {
      adjacency.set(name, new Set())
      indegree.set(name, 0)
    }
  }

  for (const node of graph.nodes) {
    ensure(node.name)
    for (const target of node.dependsOn) {
      ensure(target)
      const children = adjacency.get(target)
      if (children === undefined) continue
      if (children.has(node.name)) continue
      children.add(node.name)
      indegree.set(node.name, (indegree.get(node.name) ?? 0) + 1)
    }
  }

  const queue: string[] = []
  for (const [name, degree] of indegree) {
    if (degree === 0) queue.push(name)
  }
  queue.sort()

  const order: string[] = []
  while (queue.length > 0) {
    const name = queue.shift()
    if (name === undefined) break
    order.push(name)
    const children = adjacency.get(name)
    if (children === undefined) continue
    for (const child of children) {
      const degree = (indegree.get(child) ?? 0) - 1
      indegree.set(child, degree)
      if (degree === 0) {
        queue.push(child)
        queue.sort()
      }
    }
  }

  if (order.length === adjacency.size) {
    return { order, cycles: [] }
  }

  // 有环：在"排不进去"的子图上做 Tarjan，取每个强连通分量里的一条回路。
  // 为什么不用"从每个未访问结点 DFS"：一次失败的 DFS 会把结点标成已访问，
  // 后面从另一个入口进同一个环时就会被跳过，漏报环——环漏报比顺序猜错更糟。
  const remaining = new Set<string>()
  for (const name of adjacency.keys()) {
    if (!order.includes(name)) remaining.add(name)
  }
  const cycles: string[][] = []
  for (const component of stronglyConnectedComponents(adjacency, remaining)) {
    const hasSelfLoop =
      component.length === 1 &&
      (adjacency.get(component[0] ?? '')?.has(component[0] ?? '') ?? false)
    if (component.length === 1 && !hasSelfLoop) continue // 只是被环挡在下游
    const cycle = cycleWithin(adjacency, new Set(component))
    if (cycle !== undefined) cycles.push(cycle)
  }
  cycles.sort((left, right) => (left[0] ?? '').localeCompare(right[0] ?? ''))

  return { order: [], cycles }
}

/**
 * Tarjan 强连通分量（只走 `remaining` 内的结点）。
 *
 * 用迭代写法而不是递归：工况链可能很长（施工阶段 / 续算链），递归深度会随
 * 文档规模增长，而"打开一份大文档就栈溢出"是校验器不该有的失败模式。
 */
function stronglyConnectedComponents(
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
  remaining: ReadonlySet<string>,
): readonly (readonly string[])[] {
  const index = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const components: string[][] = []
  let nextIndex = 0

  for (const start of [...remaining].sort()) {
    if (index.has(start)) continue

    type Frame = { readonly name: string; readonly children: readonly string[]; cursor: number }
    const frames: Frame[] = []
    const push = (name: string): void => {
      index.set(name, nextIndex)
      lowlink.set(name, nextIndex)
      nextIndex += 1
      stack.push(name)
      onStack.add(name)
      const children = [...(adjacency.get(name) ?? [])]
        .filter((child) => remaining.has(child))
        .sort()
      frames.push({ name, children, cursor: 0 })
    }

    push(start)
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]
      if (frame === undefined) break
      if (frame.cursor < frame.children.length) {
        const child = frame.children[frame.cursor]
        frame.cursor += 1
        if (child === undefined) continue
        if (!index.has(child)) {
          push(child)
          continue
        }
        if (onStack.has(child)) {
          lowlink.set(frame.name, Math.min(lowlink.get(frame.name) ?? 0, index.get(child) ?? 0))
        }
        continue
      }

      frames.pop()
      const parent = frames[frames.length - 1]
      if (parent !== undefined) {
        lowlink.set(
          parent.name,
          Math.min(lowlink.get(parent.name) ?? 0, lowlink.get(frame.name) ?? 0),
        )
      }
      if (lowlink.get(frame.name) === index.get(frame.name)) {
        const component: string[] = []
        for (;;) {
          const popped = stack.pop()
          if (popped === undefined) break
          onStack.delete(popped)
          component.push(popped)
          if (popped === frame.name) break
        }
        components.push(component)
      }
    }
  }

  return components
}

/** 在一个强连通分量里找一条能回到起点的回路（不重复首尾）。 */
function cycleWithin(
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
  component: ReadonlySet<string>,
): string[] | undefined {
  const start = [...component].sort()[0]
  if (start === undefined) return undefined
  const path: string[] = []
  const onPath = new Set<string>()
  const walk = (current: string): string[] | undefined => {
    path.push(current)
    onPath.add(current)
    for (const child of [...(adjacency.get(current) ?? [])].filter((c) => component.has(c)).sort()) {
      if (child === start) return [...path]
      if (onPath.has(child)) return path.slice(path.indexOf(child))
      const found = walk(child)
      if (found !== undefined) return found
    }
    path.pop()
    onPath.delete(current)
    return undefined
  }
  return walk(start)
}


/* ───────────────────────────── 状态机 ───────────────────────────── */

/**
 * 工况执行状态（ADR-0024 §2）：
 *
 * ```
 * not-run ──run──▶ running ──┬─▶ finished
 *    ▲                        ├─▶ not-finished（未达终态 / 不收敛）
 *    │                        └─▶ could-not-start（前置未完成）
 *    └── 模型变更 / 删结果级联 ──┘
 * ```
 */
export const CASE_STATUSES = [
  'not-run',
  'running',
  'finished',
  'not-finished',
  'could-not-start',
] as const

export type CaseStatus = (typeof CASE_STATUSES)[number]

/** 状态表：工况名 → 状态；缺省 = `not-run`（没有结果就是没跑过）。 */
export type CaseStatusTable = Readonly<Record<string, CaseStatus>>

/** 前置未完成而无法启动的工况。 */
export interface BlockedCase {
  readonly name: string
  /** 挡住它的前置工况名（第一个未满足的前置，或环上的下一个）。 */
  readonly missing: string
}

export interface RunPlan {
  /**
   * 要跑的工况：**被请求工况 + 其全部前置**，拓扑序（前置在前）。
   *
   * 这是 SAP 的行为：点 Run 会把前置工况一起跑（ADR-0024 §2 执行规则 2）。
   * 前置已经在 `finished` 时仍会出现在这里（调度器自行跳过），这样
   * `runOrder` 就是"这次分析涉及的全部工况"，可以直接拿去渲染任务列表。
   */
  readonly runOrder: readonly string[]
  /**
   * 不能启动的工况：前置不存在 / 成环 / 状态不是 `finished` 且不在本次计划里。
   *
   * 注意：`runOrder` 里排在它们前面的前置如果本次会跑，则不算 blocked——
   * blocked 只表达"按现在这份状态表，这条跑到它时一定起不来"。
   */
  readonly blocked: readonly BlockedCase[]
}

/**
 * 求一次 Run 的执行计划（纯函数）。
 *
 * @param graph    `buildCaseGraph` 的结果
 * @param statuses 当前状态表；**缺省按 `not-run`**
 * @param requested 用户勾选要跑的工况名（顺序不参与排序——顺序由依赖决定）
 *
 * 行为：
 *  1. 沿依赖边收集 `requested` 的**全部前置**（组合节点不参与执行，只做通道）；
 *  2. 按拓扑序返回；**有环**时环上工况进入 `blocked`（`missing` 指向环上下一个），
 *     其余可排的先跑；
 *  3. 前置名不在状态表里（文档里没有）→ 该工况 blocked，`missing` = 悬空的名字。
 */
export function planRun(
  graph: CaseGraph,
  statuses: CaseStatusTable,
  requested: readonly string[],
): RunPlan {
  /** 名字 → 前置集合（组合节点只转发：组合依赖的工况不算它的前置，而是并列）。 */
  const prerequisites = new Map<string, Set<string>>()
  const combinationNodes = new Set<string>()

  const ensure = (name: string): Set<string> => {
    const existing = prerequisites.get(name)
    if (existing !== undefined) return existing
    const created = new Set<string>()
    prerequisites.set(name, created)
    return created
  }

  for (const node of graph.nodes) {
    if (node.kind === 'combination') {
      combinationNodes.add(node.name)
      continue
    }
    const deps = ensure(node.name)
    for (const target of node.dependsOn) {
      if (combinationNodes.has(target)) continue
      deps.add(target)
    }
  }

  // 组合是"通道"：组合依赖的工况不是任何工况的前置，组合自身也不执行。
  // 只保留工况结点。
  for (const name of combinationNodes) prerequisites.delete(name)

  const reachable = new Set<string>()
  const blocked: BlockedCase[] = []
  const blockedSeen = new Set<string>()
  // 组合不是执行单元：即使调用方误把组合名放进 requested，也不排进 runOrder
  // （组合没有"跑"这个动作，它的结果由分项结果组合而来）。
  const stack = requested.filter((name) => !combinationNodes.has(name))
  while (stack.length > 0) {
    const name = stack.pop()
    if (name === undefined) continue
    if (reachable.has(name)) continue
    if (combinationNodes.has(name)) continue
    // 前置必须**存在**：调用方为文档里每条工况都给一个状态（缺省 not-run），
    // 所以状态表里没有的名字就是"文档里没有这条工况"。它不进 runOrder
    // （不能"跑"一条不存在的工况），只作为 blocked.missing 让用户去补。
    if (!Object.hasOwn(statuses, name)) {
      for (const [dependent, deps] of prerequisites) {
        if (deps.has(name)) {
          const key = `${dependent}\u0000${name}`
          if (blockedSeen.has(key)) continue
          blockedSeen.add(key)
          blocked.push({ name: dependent, missing: name })
        }
      }
      continue
    }
    reachable.add(name)
    const deps = prerequisites.get(name)
    if (deps === undefined) continue
    for (const dep of deps) stack.push(dep)
  }

  // 子图的拓扑序：只对 reachable 结点做 Kahn。
  const indegree = new Map<string, number>()
  for (const name of reachable) indegree.set(name, 0)
  for (const name of reachable) {
    const deps = prerequisites.get(name)
    if (deps === undefined) continue
    for (const dep of deps) {
      if (!reachable.has(dep)) continue
      indegree.set(name, (indegree.get(name) ?? 0) + 1)
    }
  }
  const queue = [...reachable].filter((name) => indegree.get(name) === 0).sort()
  const runOrder: string[] = []
  while (queue.length > 0) {
    const name = queue.shift()
    if (name === undefined) break
    runOrder.push(name)
    for (const other of reachable) {
      const deps = prerequisites.get(other)
      if (deps === undefined || !deps.has(name)) continue
      const degree = (indegree.get(other) ?? 0) - 1
      indegree.set(other, degree)
      if (degree === 0) {
        queue.push(other)
        queue.sort()
      }
    }
  }

  // 环：remaining 就是排列失败的结点。每个环给一条可走的路径当作 blocked 提示。
  if (runOrder.length !== reachable.size) {
    const remaining = new Set([...reachable].filter((name) => !runOrder.includes(name)))
    for (const name of [...remaining].sort()) {
      const deps = prerequisites.get(name)
      const cycleDep =
        deps === undefined ? undefined : [...deps].filter((dep) => remaining.has(dep)).sort()[0]
      blocked.push({ name, missing: cycleDep ?? name })
    }
  }

  return { runOrder, blocked }
}

/**
 * 级联失效：`changed`（改模型 / 删结果涉及的工况）**及其所有下游**置 `not-run`。
 *
 * ADR-0024 §2 执行规则 4：删某工况结果 → 依赖它的结果全部失效。
 * 依赖方向取**反向边**：`A → B`（B 依赖 A）时，改 A 要把 B（以及 B 的下游）失效。
 *
 * 返回**新的**状态表，不修改入参（文档层与状态层都按不可变数据处理）。
 * 与 `changed` 无关的工况状态原样保留——"全部置 not-run"是模型变更时编排层的
 * 选择，不是这个函数的职责（ADR §2 规则 3 与规则 4 是两条不同的动作）。
 */
export function invalidateDependents(
  graph: CaseGraph,
  statuses: CaseStatusTable,
  changed: readonly string[],
): Record<string, CaseStatus> {
  const dependents = new Map<string, Set<string>>()

  for (const node of graph.nodes) {
    if (node.kind === 'combination') continue
    for (const target of node.dependsOn) {
      const set = dependents.get(target)
      if (set === undefined) dependents.set(target, new Set([node.name]))
      else set.add(node.name)
    }
  }

  const next: Record<string, CaseStatus> = { ...statuses }
  const stack = [...changed]
  const invalidated = new Set<string>()
  while (stack.length > 0) {
    const name = stack.pop()
    if (name === undefined) continue
    if (invalidated.has(name)) continue
    invalidated.add(name)
    next[name] = 'not-run'
    const children = dependents.get(name)
    if (children === undefined) continue
    for (const child of children) stack.push(child)
  }

  return next
}

/**
 * 校验用的小工具：`NOT_IMPLEMENTED_CASE_TYPES` 的中文名（错误文案共用一份，
 * 避免校验器、派生投影、界面各写一遍不同措辞）。
 */
export const CASE_TYPE_LABELS: Readonly<Record<CaseType, string>> = {
  'linear-static': '线性静力',
  'nonlinear-static': '非线性静力',
  'staged-construction': '施工阶段',
  modal: '模态',
  'response-spectrum': '反应谱',
  buckling: '屈曲',
  'time-history': '时程',
  'moving-load': '移动荷载',
  'steady-state': '稳态',
  psd: '功率谱密度',
  hyperstatic: '超静定',
}

/** 该类型是否只有声明、没有实现（保存允许、分析拒绝）。 */
export function isNotImplementedType(type: CaseType): boolean {
  return (NOT_IMPLEMENTED_CASE_TYPES as readonly string[]).includes(type)
}

/** `DocumentLoadCase` 的运行时类型守卫（外部文档的字段不受类型约束）。 */
export function isDocumentLoadCase(value: unknown): value is DocumentLoadCase {
  if (!isRecord(value)) return false
  return typeof value['name'] === 'string' && isKnownCaseType(value['type'])
}
