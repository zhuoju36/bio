/**
 * 框选的**屏幕图元缓存**：把当前视图的结点 / 构件 / 轴线投影结果保存下来，
 * 同一视图连续框选不再重复投影数十万个对象。
 *
 * ## 为什么需要它
 *
 * 旧 `screenActors` 每次 pointerup 都遍历全部 `store.geometry.nodes` 与
 * `members`，把约 7 万结点 + 8 万构件（板展开成 3/4 条边）投影到画布像素：
 * 实际 GJY-ZJ 模型约 37.7 万次投影、29.2 万条屏幕线段，Node 实测
 * 198–384ms。用户在同一视图里连续框选时，相机、几何、显隐都没有变，
 * 这些投影结果完全相同。
 *
 * 缓存只在**签名**变化时重建：
 *  - 相机投影矩阵 / 世界矩阵 / 画布尺寸（`cameraKey`，由视口用
 *    `cameraProjectionKey` 生成）；
 *  - 几何对象与文档对象引用（模型重建 / 编辑后整份替换）；
 *  - 隐藏集合、未激活集合、结点显示开关；
 *  - 轴线几何对象、全局轴线开关、逐轴隐藏集合。
 *
 * 图元本身仍用与旧实现相同的普通数组结构（`{id, point}` / `{id, a, b}`），
 * 框选语义（窗口/交叉、节点/构件/板、输出顺序）完全交给现有
 * `pickScreenBox` / `selectInBox`，不在这里另写一套判定。
 *
 * 本模块不 import three、不碰 DOM：投影函数由视口注入，Node 单测可用替身
 * 投影与假几何直接验证"命中不重算、失效必重算"。
 */
import { buildAxisScreenSegments } from './axes-overlay.js'

/** 缓存签名包含的字段；引用/字符串一一比较（不把大对象序列化）。 */
const CACHE_FIELDS = Object.freeze([
  'cameraKey',
  'geometry',
  'document',
  'hiddenKey',
  'inactiveKey',
  'hiddenNodesKey',
  'showNodes',
  'axesGeometry',
  'showAxes',
  'hiddenAxesKey',
])

/**
 * 当前模型 → 框选屏幕图元（与旧 `viewport.js` 的 `screenActors` 同一逻辑）。
 *
 * 顺序约定（`pickScreenBox` 的选中排序依赖它）：
 *  - 结点：先 `geometry.nodes`（按原顺序），再孤立节点（按 id 升序，
 *    `isolatedJointsOf` 已排好）；
 *  - 构件线段：按构件在 `members` 中首次出现的顺序；同一 id 的后续行
 *    （板的其它 shell 单元）不再重复投影；
 *  - 板：角点依次连成闭合轮廓（3 角点 3 条边 / 4 角点 4 条边）；
 *  - 体块：`solidEdgesOf` 给出全部 12（hex8）/ 6（tet4）条棱，逐条投影；
 *    没有回调或回调返回 `null` 时按普通构件只投影 `from → to`；
 *  - 轴线：`buildAxisScreenSegments` 只投影当前可见的轴线。
 *
 * 过滤口径与旧实现一致：`showNodes === false` 时结点（含孤立节点）不参与；
 * 隐藏 / 整类隐藏 / 未激活通过 `isSelectableNode` / `isSelectableMember`
 * 传入（视口用同一个 `SelectionGate`），这些对象**不进入**图元数组。
 *
 * @param {{
 *   nodes?: readonly object[],
 *   isolatedJoints?: readonly object[],
 *   members?: readonly object[],
 *   showNodes?: boolean,
 *   isSelectableNode?: (id:number) => boolean,
 *   isSelectableMember?: (id:number) => boolean,
 *   isPlateMember?: (member:object) => boolean,
 *   cornersOf?: (member:object) => number[][]|null,
 *   solidEdgesOf?: (member:object) => {from:number[], to:number[]}[]|null,
 *   axesGeometry?: readonly object[]|null,
 *   showAxes?: boolean,
 *   hiddenAxisIds?: Iterable<number>|Set<number>,
 * }} input
 * @param {(point:number[]) => number[]|null} project 世界点 → `[x, y]`（CSS px）；
 *   相机背后/坏坐标返回 `null`
 * @returns {{
 *   nodes: {id:number, point:number[]}[],
 *   segments: {id:number, a:number[], b:number[]}[],
 *   axes: {id:number, a:number[], b:number[]}[],
 * }}
 */
export function buildBoxScreenActors(input, project) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const projectPoint = typeof project === 'function' ? project : () => null
  const nodesSource = Array.isArray(source.nodes) ? source.nodes : []
  const isolated = Array.isArray(source.isolatedJoints) ? source.isolatedJoints : []
  const membersSource = Array.isArray(source.members) ? source.members : []
  const selectableNode =
    typeof source.isSelectableNode === 'function' ? source.isSelectableNode : () => true
  const selectableMember =
    typeof source.isSelectableMember === 'function' ? source.isSelectableMember : () => true
  const isPlate = typeof source.isPlateMember === 'function' ? source.isPlateMember : () => false
  const cornersOf =
    typeof source.cornersOf === 'function' ? source.cornersOf : () => null
  const solidEdgesOf =
    typeof source.solidEdgesOf === 'function' ? source.solidEdgesOf : () => null
  const showNodes = source.showNodes !== false

  // 点显示=隐藏时结点不可框选（P339：隐藏对象不可选中）；构件仍按线段
  // 框选，因为"隐藏结点"不等于隐藏构件。
  const nodes = []
  if (showNodes) {
    for (const node of nodesSource) {
      if (node === null || typeof node !== 'object') continue
      if (!Number.isInteger(node.id) || node.id <= 0) continue
      if (!selectableNode(node.id)) continue
      const point = projectPoint(node.coords)
      if (point !== null) nodes.push({ id: node.id, point })
    }
    // 孤立节点没有派生几何（不在 `geometry.nodes` 里），但文档里有持久
    // joint id；不补进框选集的话用户只能从模型树删它。
    for (const joint of isolated) {
      if (!selectableNode(joint.id)) continue
      const point = projectPoint(joint.coords)
      if (point !== null) nodes.push({ id: joint.id, point })
    }
  }

  /** @type {Map<number, {a:number[], b:number[]}[]>} */
  const byMember = new Map()
  const order = []
  for (const member of membersSource) {
    if (member === null || typeof member !== 'object') continue
    if (!Number.isInteger(member.id) || member.id <= 0) continue
    if (!selectableMember(member.id)) continue
    let edges = byMember.get(member.id)
    if (edges === undefined) {
      edges = []
      byMember.set(member.id, edges)
      order.push(member.id)
    }
    if (isPlate(member)) {
      // 同一块板的后续 shell 单元（文档已有整板角点）不再重复投影。
      if (edges.length > 0) continue
      const corners = cornersOf(member)
      if (corners === null) continue
      const screens = corners.map(projectPoint)
      if (screens.some((point) => point === null)) continue
      for (let index = 0; index < screens.length; index += 1) {
        edges.push({ a: screens[index], b: screens[(index + 1) % screens.length] })
      }
    } else {
      const solidEdges = solidEdgesOf(member)
      if (solidEdges !== null) {
        // 体块没有任何"首末结点"语义：全部棱边都参与框选；细分体块由多个
        // 单元行共享同一个 member.id，必须累积所有单元的棱边而不能按 id 去重。
        // 返回空数组表示这个单元顶点非法（不可选），不能退回一条假线段。
        for (const edge of solidEdges) {
          const a = projectPoint(edge.from)
          const b = projectPoint(edge.to)
          if (a === null || b === null) continue
          edges.push({ a, b })
        }
        continue
      }
      const a = projectPoint(member.from)
      const b = projectPoint(member.to)
      if (a === null || b === null) continue
      edges.push({ a, b })
    }
  }

  const segments = []
  for (const id of order) {
    for (const edge of byMember.get(id)) segments.push({ id, a: edge.a, b: edge.b })
  }

  // 轴线（ADR-0070 M1）：只投影当前可见的轴线（三层显隐已在纯函数里过滤），
  // 与点选共用同一份采样；框选时再按"构件优先"决定选哪一类。
  const axes = buildAxisScreenSegments(
    source.axesGeometry,
    { showAxes: source.showAxes !== false, hiddenAxisIds: source.hiddenAxisIds },
    projectPoint,
  )
  return { nodes, segments, axes }
}

/**
 * 框选图元缓存的签名：只保存引用与字符串，比较时逐字段 `===`。
 *
 * `hiddenKey` / `inactiveKey` / `hiddenAxesKey` 由视口用 `hiddenKey()` 生成
 * （排序后的 id 串），这样集合插入顺序变化不会误判为失效。
 *
 * @param {object|null|undefined} input
 */
export function boxActorCacheSignature(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const signature = {}
  for (const field of CACHE_FIELDS) {
    const value = source[field]
    signature[field] =
      field === 'showNodes' || field === 'showAxes' ? value !== false : value ?? null
  }
  return signature
}

/** 两个签名是否逐字段相同（引用/字符串/布尔比较，不做深比较）。 */
function sameSignature(left, right) {
  if (left === null || right === null) return false
  for (const field of CACHE_FIELDS) {
    if (!Object.is(left[field], right[field])) return false
  }
  return true
}

/**
 * 最近一次框选图元缓存：命中返回同一份 actors（零投影），失效才调用 build。
 *
 * 只保留**一份**（当前视图）结果，不按历史相机累积——否则旋转视角会留下
 * 几十份 30 万条图元，成为内存泄漏。旧 actors 被新结果替换后由 GC 回收。
 *
 * @returns {{
 *   get: (signature: object, build: () => object) => {actors: object|null, hit: boolean},
 *   stats: () => {builds:number, reuses:number, hits:number, misses:number},
 *   clear: () => void,
 * }}
 */
export function createBoxActorCache() {
  let cached = null
  let builds = 0
  let reuses = 0
  const get = (signature, build) => {
    const next = boxActorCacheSignature(signature)
    if (cached !== null && sameSignature(cached.signature, next)) {
      reuses += 1
      return { actors: cached.actors, hit: true }
    }
    const actors = typeof build === 'function' ? build() : null
    builds += 1
    cached = { signature: next, actors }
    return { actors, hit: false }
  }
  const clear = () => {
    cached = null
  }
  const stats = () => ({ builds, reuses, hits: reuses, misses: builds })
  return { get, clear, stats }
}
