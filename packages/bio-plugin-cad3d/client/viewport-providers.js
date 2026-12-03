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
 * @typedef {object} Cad3dBodyPickProviderOptions
 * @property {string} [id]
 * @property {() => readonly {
 *   bodyId: string|number,
 *   meshObject?: unknown,
 *   object?: unknown,
 *   faceOfTriangle?: ArrayLike<unknown>|null,
 * }[]} getEntries 当前实体批次（每次拾取实时读；缓存会命中已释放对象）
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

  function findEntry(object) {
    for (const entry of getEntries() ?? []) {
      if (entry === null || typeof entry !== 'object') continue
      if (entry.meshObject !== object) continue
      return entry
    }
    return null
  }

  return {
    id,
    /** 内核每次拾取都会调用：实时过滤隐藏的体。 */
    pickables() {
      pickablesCalls += 1
      return bodyPickableObjects(getEntries())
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
    /** 只读诊断。 */
    stats() {
      return { id, pickablesCalls, resolveCalls, resolveMisses, lastHit }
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
