/**
 * CAD3D 视口的 **Phase 5 provider 适配层**（场景所有权 / 实体拾取 / 坐标轴叠加）。
 *
 * 为什么是"适配层"而不是把 8k 行 `geo-viewport.js` 搬进内核：
 *
 *  - **场景**：曲线/曲面/实体/网格/SDF 的几何与批次仍由
 *    `geo-viewport.js` / `viewport.js` 拥有；这里只把 `bodies` / `results`
 *    两个 `THREE.Group` 的**挂载与卸载**交给宿主，生命周期与结构视口的
 *    `struct-model` / `struct-results` 同一口径（build 一次、dispose 一次）。
 *  - **拾取**：实体是对象级 `{kind:'body', id}`；面号由三角面索引经
 *    `faceIdOfTriangle` 解析成 `subId`。provider 不 import three，只按
 *    `object` / `visible` / `faceIndex` 的鸭子类型工作，Node 可直接单测。
 *  - **叠加**：左上角坐标轴指示器是"主场景之后的小视口 pass"，正好是
 *    `OverlayProvider.render` 的语义（宿主每画一帧调一次）。
 *
 * 边界（如实）：
 *  - 曲线/曲面/网格/SDF 的批次重建**没有** provider 化：`rebuild()` 整层重建
 *    与 P295/P301 的合批/LOD 性能路径绑在一起，拆成 provider 会重写性能实现。
 *  - Gumball 留在领域层（拖拽/控制点/外部目标/撤销语义），未接入内核 gizmo。
 *  - 选择语义仍由命令层（`onBodyPick` 的 additive/facePick）决定，provider
 *    只回答"这次射线命中了哪个体/哪个面"，不写选择集。
 */

import { faceIdOfTriangle } from './geo-brep-session.js'

/** 实体场景 provider 的稳定 id（诊断/验收按它断言）。 */
export const CAD3D_BODIES_PROVIDER_ID = 'cad3d-bodies'

/** B-rep 结果场景 provider 的稳定 id。 */
export const CAD3D_RESULTS_PROVIDER_ID = 'cad3d-results'

/** 实体拾取 provider 的稳定 id。 */
export const CAD3D_PICK_PROVIDER_ID = 'cad3d-body'

/** 坐标轴叠加 provider 的稳定 id。 */
export const CAD3D_GIZMO_PROVIDER_ID = 'cad3d-gizmo'

/**
 * @typedef {object} Cad3dSceneProviderOptions
 * @property {string} [id]
 * @property {string[]} [owns] 该 provider 拥有的场景组名（只用于诊断）
 * @property {string[]} [kinds] 关心的 `SceneChange.kind`；默认 `['rebuild']`
 * @property {(context: {scene: unknown, units: unknown, ownership: unknown, requestRender: () => void}) => void} mount
 *   把自有对象挂进宿主场景（`build` 时调用一次）
 * @property {(detail: unknown, change: {kind: string, detail?: unknown}) => void} [rebuild]
 *   领域重建（`update` 命中 kind 时调用）
 * @property {() => void} [unmount] 摘对象/释放自有几何（`dispose` 时调用一次）
 */

/**
 * 创建 CAD3D 场景 provider（与结构视口 `createStructSceneProvider` 同构）。
 *
 * @param {Cad3dSceneProviderOptions} options
 */
export function createCad3dSceneProvider(options) {
  const {
    id,
    owns = [],
    kinds = ['rebuild'],
    mount,
    rebuild = () => {},
    unmount = () => {},
  } = options
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('createCad3dSceneProvider 需要非空 id。')
  }
  if (typeof mount !== 'function') {
    throw new TypeError(`${id} 的 mount 必须是函数。`)
  }

  let built = false
  let disposed = false
  let buildCount = 0
  let updateCount = 0
  let skippedUpdates = 0
  let lastChangeKind = null

  return {
    id,
    /** 宿主调用一次：挂自有场景对象。 */
    build(context) {
      if (built || disposed) return
      built = true
      buildCount += 1
      mount(context)
    },
    /** 场景变更：只处理自己关心的 kind，其余计数后跳过。 */
    update(change) {
      if (!built || disposed) return
      if (change === null || typeof change !== 'object') return
      if (!kinds.includes(change.kind)) {
        skippedUpdates += 1
        return
      }
      updateCount += 1
      lastChangeKind = change.kind
      rebuild(change.detail, change)
    },
    /** 宿主移除/销毁时调用一次：摘对象（几何由视口的 entries 释放）。 */
    dispose() {
      if (!built || disposed) return
      disposed = true
      unmount()
    },
    /** 只读诊断（真机验收/日志用）。 */
    stats() {
      return {
        id,
        owns: [...owns],
        kinds: [...kinds],
        built,
        disposed,
        buildCount,
        updateCount,
        skippedUpdates,
        lastChangeKind,
      }
    },
  }
}

/**
 * 可拾取的实体网格对象：隐藏的体不画也不参与射线（P312 同一口径）。
 *
 * @param {readonly {object?: {visible?: boolean}, meshObject?: {visible?: boolean}}[]} entries
 * @returns {unknown[]}
 */
export function bodyPickableObjects(entries) {
  const objects = []
  for (const entry of entries ?? []) {
    if (entry === null || typeof entry !== 'object') continue
    if (entry.object?.visible === false) continue
    if (entry.meshObject?.visible === false) continue
    if (entry.meshObject === null || entry.meshObject === undefined) continue
    objects.push(entry.meshObject)
  }
  return objects
}

/**
 * 一个 three 网格的世界坐标 AABB（拾取粗筛用，不 import three）。
 *
 * 只用 `geometry.boundingBox`（局部）与 `matrixWorld`（世界）两个鸭子类型字段：
 * 8 个角变换后取 min/max，成本固定 8 次矩阵乘，不碰顶点数组。任何字段缺失
 * 或矩阵含非有限值时返回 null（该对象这一帧不参与粗筛）。
 *
 * 调用方保证 `matrixWorld` 已更新到当前帧（`PickBound` 契约）；provider 不
 * 每帧 `updateWorldMatrix`，否则 5000 个体每帧遍历父链比 raycast 还贵。
 *
 * @param {{geometry?: {boundingBox?: {min?: {x?: number, y?: number, z?: number}, max?: object}}, matrixWorld?: {elements?: ArrayLike<number>}}} mesh
 * @returns {{object: unknown, min: [number, number, number], max: [number, number, number]} | null}
 */
function worldBoundOf(mesh) {
  const box = mesh?.geometry?.boundingBox
  const elements = mesh?.matrixWorld?.elements
  if (box === null || box === undefined || box.min === undefined || box.max === undefined) {
    return null
  }
  if (elements === null || elements === undefined) return null
  const min = box.min
  const max = box.max
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let corner = 0; corner < 8; corner += 1) {
    const x = (corner & 1) === 0 ? min.x : max.x
    const y = (corner & 2) === 0 ? min.y : max.y
    const z = (corner & 4) === 0 ? min.z : max.z
    const worldX = elements[0] * x + elements[4] * y + elements[8] * z + elements[12]
    const worldY = elements[1] * x + elements[5] * y + elements[9] * z + elements[13]
    const worldZ = elements[2] * x + elements[6] * y + elements[10] * z + elements[14]
    if (worldX < minX) minX = worldX
    if (worldY < minY) minY = worldY
    if (worldZ < minZ) minZ = worldZ
    if (worldX > maxX) maxX = worldX
    if (worldY > maxY) maxY = worldY
    if (worldZ > maxZ) maxZ = worldZ
  }
  if (
    !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ) ||
    !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ)
  ) {
    return null
  }
  return { object: mesh, min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/**
 * @typedef {object} Cad3dBodyPickProviderOptions
 * @property {string} [id]
 * @property {() => readonly {
 *   bodyId: string|number,
 *   meshObject?: unknown,
 *   object?: unknown,
 *   faceOfTriangle?: ArrayLike<unknown>|null,
 * }[]} getEntries 当前实体批次（每次拾取实时读；缓存会命中已释放对象）。
 *   内容/可见性不变时应返回**同一数组引用**：provider 以引用判断缓存代际；
 *   每次新建数组会让 entry 索引 / 世界 AABB 缓存失效（不会算错，只是变慢）。
 * @property {(faceOfTriangle: unknown, triangleIndex: unknown) => (number|null)} [resolveFaceId]
 *   三角面索引 → 面号；缺省用 `faceIdOfTriangle`
 */

/**
 * 创建实体拾取 provider。
 *
 * `resolve(hit)` 既是内核 `PickProvider` 的命中解析，也把"最近一次命中的
 * 完整领域结果"（bodyId/faceId/triangleIndex/distance）暂存在闭包里，
 * 供 `pickBodyAt` 原样返回——`PickProvider` 契约只要求 `{kind,id,subId}`，
 * 而视口的公开 API 还承诺 `triangleIndex`（P301 诊断口径）。
 *
 * @param {Cad3dBodyPickProviderOptions} options
 */
export function createCad3dBodyPickProvider(options) {
  const {
    id = CAD3D_PICK_PROVIDER_ID,
    getEntries,
    resolveFaceId = faceIdOfTriangle,
  } = options
  if (typeof getEntries !== 'function') {
    throw new TypeError('createCad3dBodyPickProvider 需要 getEntries。')
  }

  let lastHit = null
  let pickablesCalls = 0
  let resolveCalls = 0
  let resolveMisses = 0

  /**
   * 拾取缓存代际：`getEntries()` 返回的**数组引用**。
   *
   * 为什么以数组引用作版本号：CAD 视口每次快照变化（增删体、换网格、
   * 眼睛显隐）都会重算 `getEntries()` 的数组；引用没变就代表索引、可见
   * 列表、世界 AABB 全都还能用。上千 body 时每次拾取都重建数组/线性找
   * entry 是 O(n)，而点选/悬停是高频路径（悬停 80ms 一次）。
   */
  let cachedEntries = null
  /** meshObject → entry 的 O(1) 索引（`findEntry` 的线性扫描替代）。 */
  let entryByMesh = new Map()
  /** 当前代际的可见网格列表（`pickables()` 的缓存）。 */
  let cachedPickables = []
  /** 当前代际的世界 AABB 列表（`bounds()` 的缓存）。 */
  let cachedBounds = []
  let indexRebuilds = 0
  let boundsCalls = 0

  function syncCache() {
    const entries = getEntries()
    // 非数组按"空"处理，但每次都会重建（该分支只有 provider 用错才出现）。
    const list = Array.isArray(entries) ? entries : []
    if (list === cachedEntries) return
    cachedEntries = list
    entryByMesh = new Map()
    cachedPickables = []
    cachedBounds = []
    indexRebuilds += 1
    for (const entry of list) {
      if (entry === null || typeof entry !== 'object') continue
      const mesh = entry.meshObject
      if (mesh === null || mesh === undefined) continue
      // 索引包含隐藏体：隐藏体这一帧不可选，但 `resolve` 仍要能认出它并返回
      // null（内核继续看下一个命中）——索引与可见性是两件事。
      entryByMesh.set(mesh, entry)
      if (entry.object?.visible === false) continue
      if (mesh.visible === false) continue
      cachedPickables.push(mesh)
      const bound = worldBoundOf(mesh)
      if (bound !== null) cachedBounds.push(bound)
    }
  }

  function findEntry(object) {
    syncCache()
    if (object === null || object === undefined) return null
    return entryByMesh.get(object) ?? null
  }

  return {
    id,
    /**
     * 内核在有 `bounds()` 时不再调用它；保留给旧路径/诊断，并返回缓存列表
     * （同一代际内复用，避免每次悬停给上千 mesh 分配一个新数组）。
     */
    pickables() {
      pickablesCalls += 1
      syncCache()
      return cachedPickables
    },
    /**
     * 拾取 AABB 粗筛（`PickProvider.bounds`）：每个可见体一个世界坐标 AABB。
     *
     * 世界 AABB 用 `geometry.boundingBox`（建体时已 `computeBoundingBox`）
     * 的 8 个角经 `matrixWorld` 变换，不做 `Box3.setFromObject`（那会重新
     * 扫顶点）。按 entries 代际缓存：一次 O(体数) 构建，之后每次拾取 O(1) 取用。
     */
    bounds() {
      boundsCalls += 1
      syncCache()
      return cachedBounds
    },
    /**
     * 内核命中 → 实体选中项。`faceIndex` 是内核 Phase 2 新增的 `PickHit` 字段
     * （三角面索引），用来解析面号；没有它时 faceId 为 null（点中体但没点中面）。
     */
    resolve(hit) {
      resolveCalls += 1
      const entry = findEntry(hit?.object)
      if (entry === null) {
        resolveMisses += 1
        return null
      }
      const triangleIndex = Number.isInteger(hit?.faceIndex) ? hit.faceIndex : null
      const faceId =
        triangleIndex === null
          ? null
          : resolveFaceId(entry.faceOfTriangle, triangleIndex)
      lastHit = {
        bodyId: entry.bodyId,
        faceId: Number.isInteger(faceId) ? faceId : null,
        triangleIndex,
        distance: Number.isFinite(hit?.distance) ? hit.distance : 0,
      }
      return {
        kind: 'body',
        id: entry.bodyId,
        ...(Number.isInteger(faceId) ? { subId: faceId } : {}),
      }
    },
    /** 最近一次解析出的领域命中（`pickProviders` 之后读取；读后不清，便于诊断）。 */
    lastHit() {
      return lastHit
    },
    /** 只读诊断。`indexRebuilds` 证明 entry 索引按代际复用而不是每次重建。 */
    stats() {
      return {
        id,
        pickablesCalls,
        resolveCalls,
        resolveMisses,
        indexRebuilds,
        boundsCalls,
        lastHit,
      }
    },
  }
}

/**
 * @typedef {object} Cad3dGizmoOverlayProviderOptions
 * @property {string} [id]
 * @property {(context: {
 *   camera?: unknown, width?: number, height?: number,
 *   pixelRatio?: number, units?: unknown, interactionMode?: string,
 * }) => void} renderFrame
 *   主场景之后画一帧（坐标轴小视口 pass）
 * @property {() => void} [disposeGizmo] 坐标轴场景/贴图释放
 */

/**
 * 创建坐标轴叠加 provider。
 *
 * 宿主在**每一次真实 render 之后**调 `render()`；旧实现是在主渲染后直接调
 * `renderGizmo()`，两者顺序完全一致，因此截图与 renderer.info 口径不变。
 *
 * @param {Cad3dGizmoOverlayProviderOptions} options
 */
export function createCad3dGizmoOverlayProvider(options) {
  const {
    id = CAD3D_GIZMO_PROVIDER_ID,
    renderFrame,
    disposeGizmo = () => {},
  } = options
  if (typeof renderFrame !== 'function') {
    throw new TypeError('createCad3dGizmoOverlayProvider 需要 renderFrame。')
  }

  let attached = false
  let disposed = false
  let renderCalls = 0
  let lastContext = null

  return {
    id,
    /** 宿主注册时调用一次（当前不需要建 DOM/资源）。 */
    attach() {
      if (disposed) return
      attached = true
    },
    /** 主场景 render 之后：画坐标轴小视口。 */
    render(context) {
      if (disposed) return
      attached = true
      renderCalls += 1
      lastContext = {
        width: Number.isFinite(context?.width) ? context.width : null,
        height: Number.isFinite(context?.height) ? context.height : null,
        pixelRatio: Number.isFinite(context?.pixelRatio) ? context.pixelRatio : null,
      }
      renderFrame(context)
    },
    /** 宿主移除/销毁时调用一次：释放坐标轴场景与贴图。 */
    dispose() {
      if (disposed) return
      disposed = true
      disposeGizmo()
    },
    /** 只读诊断。 */
    stats() {
      return { id, attached, disposed, renderCalls, lastContext }
    },
  }
}
