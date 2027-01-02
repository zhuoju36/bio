/**
 * BIM 场景 provider：把 `/api/ifc/geometry` 的分页变成 three 网格。
 *
 * ## v1 / v2 两条路径
 *
 * - **v1（BIFC1，旧服务端）**：一个 chunk = 一个 `BufferGeometry` + `Mesh`。
 *   32k chunk 会产生 32k 个 draw call（M2-A 实测 FPS 0.5），只作为兼容路径。
 * - **v2（BIFC2，`merge=1&normals=0`）**：一页最多 512 个 chunk **合并成
 *   一个** `BufferGeometry` + `Mesh`。构件类型色写进 vertex color；索引区间
 *   用来做"面 → 构件"映射与楼层过滤（见 `geometry-page.js`）。
 *
 * ## 为什么没有用 InstancedMesh（ADR-0058 §6 的评估结论）
 *
 * 解析器在 `bio-ifc-webifc/src/parser.ts` 的 `buildChunk()` 里已经把每个
 * placement 的变换**烘焙进世界坐标顶点**，并且 chunk 契约不带局部几何 id /
 * 实例矩阵（`IfcMeshChunk.matrix` 省略）。同一份柱/墙几何放在不同位置时
 * positions 完全不同，按顶点去重几乎不会命中；硬做实例化需要改解析契约
 * （输出局部几何 + placement 矩阵 + 几何哈希），还会让合并页的 face→构件
 * 拾取、按楼层过滤与顶点色高亮各拆成 instanceId 维度。
 *
 * 当前替代方案已把 32k chunk 从 32k draw call 压到"**每 512 chunk 一页一个
 * mesh**"（实测量级：63 页 = 63 draw call），再用三角预算把超限页降级为
 * 包围盒；本文件的 `stats().drawCalls` 就是可断言的观测入口。实例化留待
 * 解析层提供局部几何与 placement 后再评估，不在客户端强行重写。
 *
 * ## 分帧入场景
 *
 * fetch 到达一页就 `setPages` 入队；真正建几何在下一帧的 pump 里做，
 * 每帧最多约 8 ms（至少 1 页），避免一次把几百页全部塞进主线程造成长任务。
 * 进度仍由 store 的状态条显示（页/ chunk 计数在 fetch 时递增）。
 *
 * ## 拾取与高亮
 *
 * 合并后不再有"每构件一个 mesh"，raycast 的三角形 `faceIndex` 经
 * `faceElement` 找回 elementId（v1 直接读 mesh 的 userData）。
 *
 * 选中高亮走**顶点色**：建页时把按类型哈希色写进 `color` 属性并缓存一份
 * `baseColors`；选择变化时只改选中构件覆盖的顶点区间，其余写回基础色。
 * 不建 `Box3Helper`（CAD3D 的主体选中也是材质高亮，BIM 对齐），也不重建
 * 几何/材质——一个 mesh 的顶点颜色改完只置 `needsUpdate`。
 *
 * 楼层过滤/隔离/逐构件隐藏只改索引与可见性，高亮与过滤使用同一套
 * `isElementVisibleById`：看不见的构件不会在背面留一块亮色。
 *
 * ## 所有权
 *
 * provider 建的几何/材质/高亮资源都登记进宿主的 `ProviderOwnership`，宿主移除
 * provider 或销毁视口时按倒序释放；provider 自己重建时用 `ownership.release()`
 * 释放旧页几何，避免显存只增不减。共享材质只登记一次，重建模型不重复创建。
 *
 * 几何坐标已经是世界坐标 + 米（bio-ifc 契约），所以顶点不烘焙任何矩阵；
 * 每链接的坐标对齐（M2）通过 `setTransform()` 写在 provider 的 three Group
 * 上（position/quaternion/scale），保持原始几何，点击/框选/导出读到的仍是
 * 文件世界坐标 + 组变换。所有 AABB（拾取粗筛、框选候选、缩放）都经
 * `transformAabbByMatrix()` 变换 8 角后再用；不要用局部 AABB 直接投影。
 *
 * ## 多链接：一个链接一个 provider
 *
 * 项目 store 可以同时有多个链接，视口面板**每个链接创建一个 provider 实例**
 * （`options.id` 区分注册 id，`setVisible()` 控制该链接的 group 显隐）。这样
 * 每链接的楼层过滤/隐藏/选择高亮互不影响，也不需要在 provider 里再维护一层
 * "链接 id → 页"的映射。拾取时视口逐个 provider 取最近命中。
 */

import { t } from './i18n.js'
import * as THREE from 'three'

import {
  PROPERTY_UNSET_COLOR,
  colorForType,
  elementIsVisible,
} from '@building-in-one/bio-bim-view'
import {
  composeLinkMatrix,
  normalizeLinkTransform,
  transformAabbByMatrix,
} from './link-transform.js'
import {
  buildBoxMergedPage,
  buildMergedPage,
  buildVisibleFaceMap,
  buildVisibleIndex,
  chunkBounds,
  elementIdAtFace,
  selectVisibleChunks,
} from './geometry-page.js'
import {
  DEFAULT_TRIANGLE_BUDGET,
  normalizeTriangleBudget,
} from './performance-policy.js'

/** provider id：视口诊断/验收据此确认 BIM 内容确实注册进来了。 */
export const BIM_SCENE_PROVIDER_ID = 'bio-plugin-bim.model'

/**
 * 选中高亮色兜底（暖黄 `#ffb454`，与深色背景/类型色都区分得开）。
 *
 * 首选由视口面板从 `--bio-warn` token 读出后注入（`highlightColor` 选项）；
 * token 缺失（纯 Node 测试、宿主没挂主题）时才用这组分量。注意这里存的是
 * **原始 sRGB 分量**，与 `colorForType()` 写进顶点色的口径一致；不要用
 * `THREE.Color` 的线性化值，否则同一个像素会比 token 色偏暗。
 *
 * `#ffb454` → `[1, 180/255, 84/255]`。
 */
const HIGHLIGHT_RGB = Object.freeze([1, 180 / 255, 84 / 255])

/** 单帧建页预算（ms）；至少建 1 页，保证 8 ms 的页也不会永远排队。 */
export const PAGE_BUILD_FRAME_BUDGET_MS = 8

/** 默认三角预算（M2 大模型保护）；见 performance-policy.js。 */
export { DEFAULT_TRIANGLE_BUDGET }

function defaultScheduleFrame(callback) {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return globalThis.requestAnimationFrame(callback)
  }
  // Node/无 rAF 环境：退化为宏任务，语义仍是"让出当前调用栈再建页"。
  return globalThis.setTimeout?.(callback, 0) ?? 0
}

function defaultNow() {
  return globalThis.performance?.now?.() ?? Date.now()
}

/**
 * 高亮色归一化：接受 `0xRRGGBB` 或 `[r,g,b]`（0..1），非法值回退 `#ffb454`。
 *
 * 数组分量按最大值 1 截断而不抛错：token 解析失败/调用方传错类型时，用户
 * 仍能看到一个可辨认的高亮色，而不是"选中没反应"。
 */
export function normalizeHighlightColor(value) {
  if (Array.isArray(value) && value.length >= 3) {
    const rgb = value.slice(0, 3).map((channel) => {
      const number = Number(channel)
      return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : 0
    })
    return rgb
  }
  const hex = Number(value)
  if (Number.isInteger(hex) && hex >= 0 && hex <= 0xffffff) {
    return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255]
  }
  return [...HIGHLIGHT_RGB]
}

/**
 * 创建 provider。
 *
 * @param {{
 *   getView?: () => object,
 *   scheduleFrame?: (callback: () => void) => number,
 *   now?: () => number,
 *   highlightColor?: number | readonly number[],
 *   id?: string,
 *   onUpdate?: () => void,
 *   onMaterial?: (material: THREE.Material) => void,
 * }} options
 *   `getView` 返回当前过滤/隔离状态；`scheduleFrame` / `now` 是测试注入点；
 *   `highlightColor` 是 0xRRGGBB 或 `[r,g,b]`（0..1），缺省用 `#ffb454`；
 *   `id` 是注册 id（多链接时每链接一个，缺省 {@link BIM_SCENE_PROVIDER_ID}）；
 *   `onUpdate` 在分帧建页结束后回调一次——视口用它刷新状态条/统计，否则
 *   "几何已入场景"要等下一次 store commit 才可见（打开项目后停在空态就是
 *   这个症状）；`onMaterial` 在共享材质**首次创建**时回调一次——剖切用它
 *   把当前裁剪平面挂到新链接的材质上（之后新页共用该材质，自动继承）。
 */
export function createBimSceneProvider(options = {}) {
  const getView = options.getView ?? (() => ({}))
  const scheduleFrame = options.scheduleFrame ?? defaultScheduleFrame
  const now = options.now ?? defaultNow
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : null
  const onMaterial = typeof options.onMaterial === 'function' ? options.onMaterial : null
  /** 高亮色分量（原始 sRGB，0..1）；由 `options.highlightColor` 注入。 */
  let highlightColor = normalizeHighlightColor(options.highlightColor)

  const providerId =
    typeof options.id === 'string' && options.id !== '' ? options.id : BIM_SCENE_PROVIDER_ID

  let scene = null
  let ownership = null
  let group = null
  let requestRender = null
  let disposed = false

  /** 共享材质：所有页共用一个，避免每页一份 material/一个 shader program。 */
  let material = null
  /** 当前三角预算（可运行时调整）。 */
  let triangleBudget = normalizeTriangleBudget(options.triangleBudget)
  /** true = 当前页几何已降级为包围盒。 */
  let degraded = false
  /** 当前空间索引（elementId → element，含 storeyId）。 */
  let indexRef = null
  /** v2 页记录。 */
  let pageRecords = []
  /** v1 chunk 记录（兼容旧服务端）。 */
  let chunkRecords = []
  /** mesh → { kind:'page'|'chunk', ... }，拾取时 O(1) 找到归属。 */
  let recordByMesh = new Map()

  /** 待建页队列：fetch 已完成、几何尚未入场景。 */
  let pendingPages = []
  let pumpScheduled = false

  /** 链接级显隐（多链接树的"可见性开关"）；group.visible 的唯一写入点。 */
  let groupVisible = true

  /**
   * 链接坐标对齐矩阵（项目坐标 = T·Rz·S × 文件世界坐标）。
   *
   * 只作用在 `group` 上，**不烘焙顶点**：几何数组保持 bio-ifc 给的原始世界
   * 坐标，导出/调试读到的还是文件坐标。矩阵是列主序 16 元数组，与
   * `link-transform.js` 的纯函数共用同一布局。
   */
  const transformMatrix = new THREE.Matrix4()
  /** 上次应用的矩阵签名（避免每个订阅 tick 都重设 group 变换）。 */
  let transformKey = transformMatrix.elements.join(',')

  /** 当前选中的构件（已规范化、去重；顺序不影响高亮，只影响诊断输出）。 */
  let selectedIds = []
  let selectedSet = new Set()

  /**
   * 按属性着色模式；null = 默认按 IFC 类型着色。
   *
   * 形状由 store 提供：`{ propertySet, propertyName, colors: Map<elementId,[r,g,b]>, counts }`。
   * provider 只消费 `colors`（每构件最终颜色）；不持有原始属性值。切换模式时
   * 只重写顶点色，不重建几何/索引；新到页在 `buildPage` 里直接按当前模式上色。
   */
  let propertyColorMode = null

  // ── 模型生命周期 ─────────────────────────────────────────────

  function disposeModelResources() {
    for (const record of pageRecords) {
      if (ownership !== null) ownership.release(record.geometry)
      if (group !== null) group.remove(record.mesh)
    }
    for (const record of chunkRecords) {
      if (ownership !== null) ownership.release(record.geometry)
      if (group !== null) group.remove(record.mesh)
    }
    pageRecords = []
    chunkRecords = []
    recordByMesh = new Map()
    pendingPages = []
    degraded = false
  }

  function resetModel() {
    disposeModelResources()
    // 旧页几何与共享材质一起释放；下一次建页时 ensureMaterial 会重建。
    // 材质只有一份，但重建模型/切换格式时释放它能保证显存/GPU program
    // 引用不随历史模型累积。
    if (material !== null) {
      ownership?.release(material)
      material = null
    }
  }

  // ── 坐标对齐（M2） ───────────────────────────────────────────

  /**
   * 把 `transformMatrix` 写到 group 上。
   *
   * 用 position / quaternion / scale 而不是 `group.matrix` + `matrixAutoUpdate
   * = false`：宿主/three 的渲染循环本来就会按这三项更新矩阵，保持默认行为
   * 最不容易出"只在设置那一刻正确、之后被别处覆盖"的问题。
   * `updateMatrixWorld(true)` 是给拾取用的：Raycaster 不自动刷新矩阵，
   * 设置变换后立刻点选必须读到新的世界矩阵。
   */
  function applyGroupTransform() {
    if (group === null) return
    const position = new THREE.Vector3()
    const quaternion = new THREE.Quaternion()
    const scale = new THREE.Vector3()
    transformMatrix.decompose(position, quaternion, scale)
    group.position.copy(position)
    group.quaternion.copy(quaternion)
    group.scale.copy(scale)
    group.updateMatrixWorld(true)
  }

  /** 把一个变换入参归一成 three 矩阵；非法返回 null。 */
  function resolveTransformMatrix(value) {
    if (value === null || value === undefined) return new THREE.Matrix4()
    if (value?.isMatrix4 === true && Array.isArray(value.elements)) {
      return new THREE.Matrix4().fromArray(value.elements)
    }
    if (Array.isArray(value) && value.length === 16) {
      return new THREE.Matrix4().fromArray(value)
    }
    if (typeof value === 'object') {
      const parsed = normalizeLinkTransform(value, value.unitScale)
      if (!parsed.ok) {
        console.warn(
          '[bio-plugin-bim] 链接坐标对齐参数非法，保持原变换',
          parsed.problems.map((item) => item.message).join('；'),
        )
        return null
      }
      return new THREE.Matrix4().fromArray(composeLinkMatrix(parsed.transform))
    }
    return null
  }

  /**
   * 设置链接坐标对齐：接受 `{translate,rotateZ,scale,unitScale}`、16 元
   * 列主序数组或 `THREE.Matrix4`；`null` = 单位变换。
   *
   * @returns {boolean} 参数非法返回 false（保持原变换）
   */
  function setTransform(value) {
    const next = resolveTransformMatrix(value)
    if (next === null) return false
    const key = next.elements.join(',')
    if (key === transformKey) return true
    transformMatrix.copy(next)
    transformKey = key
    applyGroupTransform()
    requestRender?.()
    return true
  }

  /**
   * 局部 AABB → 世界 AABB（变换 8 角再取包络）。
   *
   * 返回 `{min:[x,y,z], max:[x,y,z]}`；非法输入返回 null（跳过这一块，
   * 不让一条坏数据把框选/缩放整体打断）。
   */
  function worldBoxOf(min, max) {
    return transformAabbByMatrix(transformMatrix.elements, min, max)
  }

  /** 把一个局部 chunk AABB 合并进世界 Box3。 */
  function expandWorldBox(box, min, max) {
    const world = worldBoxOf(min, max)
    if (world === null) return
    box.expandByPoint(new THREE.Vector3(world.min[0], world.min[1], world.min[2]))
    box.expandByPoint(new THREE.Vector3(world.max[0], world.max[1], world.max[2]))
  }

  function expandChunkBox(box, chunkBox) {
    if (chunkBox === null || chunkBox === undefined) return
    expandWorldBox(box, chunkBox.min, chunkBox.max)
  }

  function ensureMaterial() {
    if (material !== null) return material
    material = new THREE.MeshStandardMaterial({
      // 每个构件一个类型色 → 写 vertex color；一页一个材质 = 一个 draw call。
      vertexColors: true,
      // normals=0 时不做 computeVertexNormals：平直着色在片元里用屏幕导数，
      // 省掉整页顶点的法线计算（24k 构件量级下这是秒级开销）。
      flatShading: true,
      roughness: 0.82,
      metalness: 0.04,
      side: THREE.DoubleSide,
    })
    ownership?.add(material, 'bim:model:material')
    if (onMaterial !== null) {
      try {
        onMaterial(material)
      } catch (error) {
        // 剖切等视图钩子失败不能拖垮几何建页：材质已创建，继续走原流程。
        console.warn('[bio-plugin-bim] 模型材质创建钩子失败', error)
      }
    }
    return material
  }

  /**
   * 当前模型材质（给剖切等逐材质裁剪用）。
   *
   * 所有 v1 chunk / v2 page 共用一个材质；材质尚未建页时返回空数组。
   * 返回新数组，调用方不要改内部引用。
   */
  function materials() {
    return material === null ? [] : [material]
  }

  // ── 基础顶点色（按类型 / 按属性） ────────────────────────────

  /** 当前属性着色模式下某构件的颜色；映射里没有的按"属性缺失"未着色处理。 */
  function propertyColorOf(elementId) {
    const color = propertyColorMode?.colors?.get?.(elementId)
    return color ?? PROPERTY_UNSET_COLOR
  }

  /**
   * 单个构件的**基础色**（高亮清除后恢复成的颜色）。
   *
   * 按类型模式保留 IFC 显式样式（`range.color`/`chunk.color`）优先；
   * 按属性模式一律以属性值颜色为准，不让 IFC 的原始材质色把属性着色混掉。
   */
  function baseColorFor(elementId, explicitColor, colorCache) {
    if (propertyColorMode !== null) return propertyColorOf(elementId)
    if (explicitColor !== null && explicitColor !== undefined) return explicitColor
    const type = indexRef?.elements?.get(elementId)?.type ?? 'UNKNOWN'
    let color = colorCache.get(type)
    if (color === undefined) {
      color = colorForType(type)
      colorCache.set(type, color)
    }
    return color
  }

  /** 把合并页的每个 chunk 区间按当前模式写入 `baseColors`。 */
  function fillBaseColors(baseColors, ranges, colorCache) {
    for (const range of ranges) {
      const color = baseColorFor(range.elementId, range.color, colorCache)
      const start = Math.max(0, range.vertexStart * 3)
      const end = Math.min(baseColors.length, (range.vertexStart + range.vertexCount) * 3)
      for (let offset = start; offset < end; offset += 3) {
        baseColors[offset] = color[0]
        baseColors[offset + 1] = color[1]
        baseColors[offset + 2] = color[2]
      }
    }
  }

  /**
   * 属性着色切换后重写一个页的基础色。
   *
   * 已高亮的构件只更新 `baseColors`、不动当前顶点色（保持暖黄高亮）；清除
   * 选中时 `paintRange(..., null)` 会从更新后的基础色恢复。这样切换着色不会
   * 让选中构件"突然掉色"，也不会重建任何几何/索引。
   */
  function refreshPageBaseColors(record) {
    const ranges = record.merged?.ranges
    if (!Array.isArray(ranges) || ranges.length === 0) return false
    fillBaseColors(record.baseColors, ranges, new Map())
    const colors = record.colorAttribute?.array
    if (colors === undefined || colors === null) return false
    if (record.highlightedIds.size === 0) {
      colors.set(record.baseColors)
    } else {
      let wrote = false
      for (const [elementId, elementRanges] of record.elementRanges) {
        if (record.highlightedIds.has(elementId)) continue
        for (const range of elementRanges) {
          const start = Math.max(0, range.vertexStart * 3)
          const end = Math.min(colors.length, (range.vertexStart + range.vertexCount) * 3)
          if (end <= start) continue
          colors.set(record.baseColors.subarray(start, end), start)
          wrote = true
        }
      }
      if (!wrote) return false
    }
    record.colorAttribute.needsUpdate = true
    return true
  }

  /** v1 单 chunk：同样只改基础色；高亮中的 chunk 只更新 `baseColors`。 */
  function refreshChunkBaseColors(record) {
    if (!(record.baseColors instanceof Float32Array) || record.baseColors.length === 0) return false
    const color = baseColorFor(record.elementId, record.sourceColor, new Map())
    for (let offset = 0; offset < record.baseColors.length; offset += 3) {
      record.baseColors[offset] = color[0]
      record.baseColors[offset + 1] = color[1]
      record.baseColors[offset + 2] = color[2]
    }
    if (record.highlighted) return false
    const colors = record.colorAttribute?.array
    if (colors === undefined || colors === null) return false
    colors.set(record.baseColors)
    record.colorAttribute.needsUpdate = true
    return true
  }

  /**
   * 切换按属性着色模式（`null` = 恢复默认按 IFC 类型着色）。
   *
   * 只重写顶点基础色，不碰几何/索引/材质；同一次选择高亮保持。返回是否做了
   * 顶点色更新（无几何时也可能返回 false，但模式仍会记住，供后续新页使用）。
   */
  function setPropertyColorMode(mode) {
    const next = mode === null || mode === undefined ? null : mode
    if (next === propertyColorMode) return false
    propertyColorMode = next
    let changed = false
    for (const record of pageRecords) {
      if (refreshPageBaseColors(record)) changed = true
    }
    for (const record of chunkRecords) {
      if (refreshChunkBaseColors(record)) changed = true
    }
    if (changed) requestRender?.()
    return true
  }

  // ── v1：每 chunk 一个 mesh（兼容路径） ───────────────────────

  /**
   * 用完整 chunk 列表重建模型（BIFC1 旧服务端）。
   *
   * v1 保持"一 chunk 一 mesh"的旧语义；M2-A 之后只作为 fallback，不再优化。
   */
  function setModel(chunks, index) {
    if (group === null || disposed) return
    resetModel()
    indexRef = index ?? null
    const view = getView()
    const list = Array.isArray(chunks) ? chunks : []
    for (const chunk of list) {
      if (chunk === null || chunk === undefined) continue
      const elementId = String(chunk.elementId)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3))
      if (chunk.normals !== undefined && chunk.normals !== null) {
        geometry.setAttribute('normal', new THREE.BufferAttribute(chunk.normals, 3))
      }
      geometry.setIndex(new THREE.BufferAttribute(chunk.indices, 1))
      // 类型色写 vertex color：与 v2 共用同一个材质，切模型不重建 shader。
      const vertexCount = chunk.positions.length / 3
      const baseColors = new Float32Array(vertexCount * 3)
      const sourceColor = chunk.color ?? null
      const color = baseColorFor(elementId, sourceColor, new Map())
      for (let vertex = 0; vertex < vertexCount; vertex += 1) {
        const offset = vertex * 3
        baseColors[offset] = color[0]
        baseColors[offset + 1] = color[1]
        baseColors[offset + 2] = color[2]
      }
      // 颜色属性是**可变副本**，基础色单独缓存：清除选中时按区间写回，
      // 不用重新跑类型哈希/扫整页顶点。v1 一个 chunk 就是一个构件，最简。
      const colors = baseColors.slice()
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      ownership?.add(geometry, `bim:${elementId}:geometry`)

      const mesh = new THREE.Mesh(geometry, ensureMaterial())
      mesh.name = t("bim.bim-element-0", { 0: elementId })
      mesh.userData['elementId'] = elementId
      mesh.visible = isElementVisibleById(elementId, view, indexRef)
      group.add(mesh)
      const record = {
        kind: 'chunk',
        mesh,
        geometry,
        elementId,
        box: chunkBounds(chunk.positions, 0, vertexCount),
        baseColors,
        /** 原始 IFC 显式色；切回类型着色时优先恢复它（见 baseColorFor）。 */
        sourceColor,
        colorAttribute: geometry.getAttribute('color'),
        highlighted: false,
      }
      chunkRecords.push(record)
      recordByMesh.set(mesh, record)
    }
    // 模型重建后把当前选择重新涂上：否则"重新打开/切换服务端格式"会让
    // 已选构件悄悄恢复基础色，而 store 里仍是选中态。
    applyHighlight(selectedIds)
    // 新 mesh 的 matrixWorld 还没算过：拾取内核不自动刷新矩阵，这里补一次，
    // 保证"几何刚到就点选"命中的是世界坐标而不是局部原点。
    group.updateMatrixWorld(true)
    requestRender?.()
  }

  // ── v2：一页一 mesh ─────────────────────────────────────────

  /**
   * 用 store 的页数组增量更新模型。
   *
   * 页按**对象身份**对账（M2 惰性加载/LRU 需要从中间移除某一层的页）：
   *  - 数组里不再出现的页：释放 geometry、从 group 移除（商店/链接切换）；
   *  - 新出现的页：入队，由 pump 分帧建几何；
   *  - 没变化的页：保留原有 mesh，不重建。
   *
   * 旧实现假设 pages 永远是「旧前缀 + 新页」，LRU 释放整层页时会误判为
   * "前缀变了"而整体重建所有剩余页。按身份做集合对账对增量与删除都正确。
   */
  function setPages(pages, index) {
    if (group === null || disposed) return
    const list = Array.isArray(pages) ? pages : []
    if (index !== indexRef) {
      resetModel()
      indexRef = index ?? null
    }
    const incoming = new Set(list)
    // 1) 移除不再存在的页（释放 GPU 资源）。
    for (let position = pageRecords.length - 1; position >= 0; position -= 1) {
      const record = pageRecords[position]
      if (incoming.has(record.sourcePage)) continue
      if (ownership !== null) ownership.release(record.geometry)
      if (group !== null) group.remove(record.mesh)
      recordByMesh.delete(record.mesh)
      pageRecords.splice(position, 1)
    }
    // 2) 待建队列同样只保留仍在 incoming 里的页。
    pendingPages = pendingPages.filter((page) => incoming.has(page))
    // 3) 新页入队（已在场景或队列里的对象不重复建）。
    const represented = new Set()
    for (const record of pageRecords) represented.add(record.sourcePage)
    for (const page of pendingPages) represented.add(page)
    for (const page of list) {
      if (represented.has(page)) continue
      represented.add(page)
      pendingPages.push(page)
    }
    // 删除页后预算可能重新满足，恢复完整三角形几何（若之前降级过）。
    reconcileBudget()
    // 所有几何都被释放（例如隐藏全部楼层）时连共享材质一起还回去；下次
    // 建页会重建，避免"画面空了但材质还占着 GPU 资源"。
    if (pageRecords.length === 0 && chunkRecords.length === 0 && material !== null) {
      ownership?.release(material)
      material = null
    }
    applyView(getView(), indexRef)
    requestPump()
  }

  function requestPump() {
    if (pumpScheduled || disposed || pendingPages.length === 0) return
    pumpScheduled = true
    scheduleFrame(pump)
  }

  /**
   * 一帧的建页循环：到 8 ms 就让出主线程，剩下的页下一帧继续。
   */
  function pump() {
    pumpScheduled = false
    if (disposed || group === null) {
      pendingPages = []
      return
    }
    const started = now()
    do {
      const page = pendingPages.shift()
      try {
        buildPage(page)
      } catch (error) {
        // 单页坏数据不能拖垮整个模型：跳过并留日志，后续页继续。
        console.warn('[bio-plugin-bim] 合并几何页入场景失败', error)
      }
      if (now() - started >= PAGE_BUILD_FRAME_BUDGET_MS) break
    } while (pendingPages.length > 0)

    applyView(getView(), indexRef)
    applyHighlight(selectedIds)
    // 本帧新建的页/网格还没算过 matrixWorld；拾取前必须是最新的组变换。
    group.updateMatrixWorld(true)
    requestRender?.()
    onUpdate?.()
    if (pendingPages.length > 0) requestPump()
  }

  /** 页几何的共享构建：顶点色、面号映射、chunk 包围盒、ownership 登记。 */
  let geometrySerial = 0
  function makePageGeometry(merged) {
    const vertexCount = merged.positions.length / 3
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(merged.positions, 3))
    geometry.setIndex(new THREE.BufferAttribute(merged.indices, 1))

    // 类型色按 chunk 的顶点区间写入 vertex color；颜色缓存按类型复用，
    // 避免每个 chunk 都算一次 FNV 哈希。`baseColors` 是"未选中"的权威副本：
    // 选择清除/隐藏时按区间写回，不需要重新查类型再算哈希。
    const baseColors = new Float32Array(vertexCount * 3)
    // elementId → 该构件在本页覆盖的 range 列表（同一构件可能有多个 chunk）。
    const elementRanges = new Map()
    for (const range of merged.ranges) {
      let ranges = elementRanges.get(range.elementId)
      if (ranges === undefined) {
        ranges = []
        elementRanges.set(range.elementId, ranges)
      }
      ranges.push(range)
    }
    // 新建页直接按当前模式（类型/属性）上色；属性模式的新页不需要等切换
    // 回调，用户边加载边看到的颜色就是当前规则的颜色。
    fillBaseColors(baseColors, merged.ranges, new Map())
    const colors = baseColors.slice()
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    ownership?.add(geometry, `bim:page:${geometrySerial}:geometry`)
    geometrySerial += 1
    return {
      geometry,
      baseColors,
      colorAttribute: geometry.getAttribute('color'),
      elementRanges,
      chunkBoxes: merged.ranges.map((range) =>
        chunkBounds(merged.positions, range.vertexStart, range.vertexCount),
      ),
    }
  }

  /** 把一个页记录切换到完整三角形或包围盒表示（不换 mesh，换 geometry）。 */
  function rebuildRecord(record, boxes) {
    const merged = boxes ? buildBoxMergedPage(record.sourceMerged, record.sourceChunkBoxes) : record.sourceMerged
    const built = makePageGeometry(merged)
    if (ownership !== null) ownership.release(record.geometry)
    record.mesh.geometry = built.geometry
    record.merged = merged
    record.geometry = built.geometry
    record.fullIndexAttribute = built.geometry.getIndex()
    record.chunkBoxes = merged === record.sourceMerged ? record.sourceChunkBoxes : built.chunkBoxes
    record.viewKey = null
    record.indexMode = 'full'
    record.pickTarget = merged
    record.baseColors = built.baseColors
    record.colorAttribute = built.colorAttribute
    record.elementRanges = built.elementRanges
    record.highlightedIds = new Set()
    record.renderDegraded = boxes
  }

  /**
   * 三角预算对账：当前驻留页的**源三角形**总数超过预算时，全部页降级为
   * 包围盒；页被 LRU 移除后低于预算则恢复完整几何。`degraded` 始终反映
   * 当前页记录的真实表示，不会把包围盒伪装成完整三角形。
   */
  function reconcileBudget() {
    let totalSource = 0
    for (const record of pageRecords) totalSource += record.sourceTriangles
    const wanted = totalSource > triangleBudget
    degraded = wanted
    for (const record of pageRecords) {
      if (record.renderDegraded === wanted) continue
      rebuildRecord(record, wanted)
    }
  }

  function buildPage(page) {
    if (page === null || page === undefined) return
    const sourceMerged = buildMergedPage(page)
    const sourceTriangles = sourceMerged.indices.length / 3
    const sourceChunkBoxes = sourceMerged.ranges.map((range) =>
      chunkBounds(sourceMerged.positions, range.vertexStart, range.vertexCount),
    )
    let currentSource = 0
    for (const existing of pageRecords) currentSource += existing.sourceTriangles
    const boxes = degraded || currentSource + sourceTriangles > triangleBudget
    const merged = boxes ? buildBoxMergedPage(sourceMerged, sourceChunkBoxes) : sourceMerged
    const built = makePageGeometry(merged)
    const geometry = built.geometry

    const mesh = new THREE.Mesh(geometry, ensureMaterial())
    mesh.name = t("bim.bim-page-0", { 0: pageRecords.length })
    mesh.visible = true
    group.add(mesh)

    const record = {
      kind: 'page',
      /** store 的页对象身份：用于 setPages 增量对账 / LRU 移除。 */
      sourcePage: page,
      /** 完整三角形页（预算恢复时重建用）。 */
      sourceMerged,
      sourceChunkBoxes,
      sourceTriangles,
      renderDegraded: boxes,
      mesh,
      geometry,
      merged,
      fullIndexAttribute: built.geometry.getIndex(),
      chunkBoxes: built.chunkBoxes,
      viewKey: null,
      indexMode: 'full',
      // 拾取用面号映射：整页模式直接引用 merged，过滤后替换为收缩版。
      pickTarget: merged,
      baseColors: built.baseColors,
      colorAttribute: built.colorAttribute,
      elementRanges: built.elementRanges,
      /** 当前已涂高亮的构件 id；用集合差量避免整页重写。 */
      highlightedIds: new Set(),
    }
    pageRecords.push(record)
    recordByMesh.set(mesh, record)
    // 这页可能把总三角形推过预算；也可能之前已降级而本页源数据很小。
    reconcileBudget()
  }

  // ── 可见性 / 高亮 / 拾取 ────────────────────────────────────

  /**
   * 构件是否可见。
   *
   * 索引里找不到（例如非空间构件）时按**可见**处理：宁可多显示，也不要让
   * 服务端多给的几何因为"树里没有"而整页消失。
   */
  function isElementVisibleById(elementId, view, index, storeyId) {
    const element = index?.elements?.get(elementId)
    if (element !== undefined && element !== null) return elementIsVisible(element, view)
    // 索引里没有这个构件时，退回合并页自带的 storeyId（任务契约：
    // "合并页带 storeyId 时按楼层切 visible"）；两者都没有才整体可见。
    if (typeof storeyId === 'string' && storeyId !== '') {
      return elementIsVisible({ id: elementId, storeyId }, view)
    }
    return true
  }

  function viewKeyOf(view) {
    const hidden = view?.hiddenStoreys instanceof Set
      ? [...view.hiddenStoreys].sort().join(',')
      : ''
    // 逐构件隐藏也参与 key：漏掉它会让「隐藏选中」只在第一次生效，
    // 因为 applyView 会按"状态没变"直接跳过整页重算。
    const hiddenElements = view?.hiddenElements instanceof Set
      ? [...view.hiddenElements].sort().join(',')
      : ''
    return `${view?.isolatedId ?? ''}|${view?.soloStoreyId ?? ''}|${hidden}|${hiddenElements}`
  }

  function applyViewToPage(record, view) {
    const { all, none, visible } = selectVisibleChunks(
      record.merged.ranges,
      (elementId, range) => isElementVisibleById(elementId, view, indexRef, range?.storeyId),
    )
    if (none) {
      record.mesh.visible = false
      return
    }
    record.mesh.visible = true
    if (all) {
      if (record.indexMode !== 'full') {
        record.geometry.setIndex(record.fullIndexAttribute)
        record.indexMode = 'full'
      }
      record.pickTarget = record.merged
      return
    }
    // 部分构件可见：只把可见 chunk 的索引拷进过滤 buffer，mesh 仍只有一个。
    // 面号映射必须同步收缩，否则过滤后 raycast 的 faceIndex 会错位。
    const filtered = buildVisibleIndex(record.merged.indices, visible)
    record.geometry.setIndex(new THREE.BufferAttribute(filtered, 1))
    record.pickTarget = {
      faceElement: buildVisibleFaceMap(record.merged.faceElement, visible),
      elementIds: record.merged.elementIds,
    }
    record.indexMode = 'filtered'
  }

  /**
   * 链接级显隐（多链接根行的眼睛）。
   *
   * 只改 `group.visible`：页内过滤（楼层/隐藏/隔离）仍按自己的状态维护，
   * 重新打开链接时不需要重算。隐藏时同时让拾取/框选/缩放看到"这个链接没有
   * 内容"，否则用户会点到看不见的构件。
   */
  function setVisible(visible) {
    const next = visible !== false
    if (groupVisible === next) return
    groupVisible = next
    if (group !== null) group.visible = next
    requestRender?.()
  }

  /**
   * 切换可见性（楼层隐藏/单选/隔离）。
   *
   * v2 按 chunk 精确过滤，不重建几何；用 `viewKey` 跳过"状态没变"的重复扫描。
   */
  function applyView(view, index) {
    if (group === null || disposed) return
    if (index !== undefined) indexRef = index ?? null
    const key = viewKeyOf(view)
    let dirty = false
    for (const record of pageRecords) {
      if (record.viewKey === key) continue
      record.viewKey = key
      applyViewToPage(record, view)
      dirty = true
    }
    for (const record of chunkRecords) {
      const visible = isElementVisibleById(record.elementId, view, indexRef)
      if (record.mesh.visible !== visible) {
        record.mesh.visible = visible
        dirty = true
      }
    }
    // 宿主是按需渲染（OrbitControls change / provider 请求才画一帧）：
    // 只改 mesh.visible/index 不请求重绘，用户会看到"状态条说隐藏了、
    // 画面还是旧帧"的假成功。这是隐藏选中/楼层过滤都必须显式 request 的原因。
    //
    // 可见性变化也要重算高亮：选中构件被楼层/隔离/逐构件隐藏后，它的顶点
    // 色必须立刻恢复基础色（否则看不见的构件在背面留一块亮色，切回来时
    // 又像"自己亮着"）。
    if (dirty) {
      syncHighlight()
      requestRender?.()
    }
  }

  /**
   * 一个构件的**世界坐标**包围盒（高亮与「缩放到选择」共用）。
   *
   * 用建页时缓存的局部 chunk 包围盒：24k 构件量级下若每次都扫顶点，点一次
   * 「缩放到选择」就是 O(百万顶点)；这里只做 O(chunk)，逐个 chunk 8 角变换
   * 后合并（不是把合并后的局部盒子整体旋转——那会把空隙也算进去）。
   */
  function elementBox(id) {
    const box = new THREE.Box3()
    if (typeof id !== 'string' || id === '') return box
    for (const record of pageRecords) {
      const ranges = record.merged.ranges
      for (let index = 0; index < ranges.length; index += 1) {
        if (ranges[index].elementId !== id) continue
        expandChunkBox(box, record.chunkBoxes[index])
      }
    }
    for (const record of chunkRecords) {
      if (record.elementId !== id) continue
      expandChunkBox(box, record.box)
    }
    return box
  }

  /** 选中集合规范化：字符串 / 数组 / null 都接受，去重且只保留非空字符串。 */
  function normalizeSelection(ids) {
    const list = typeof ids === 'string' ? [ids] : Array.isArray(ids) ? ids : []
    const result = []
    const seen = new Set()
    for (const raw of list) {
      if (typeof raw !== 'string' || raw === '' || seen.has(raw)) continue
      seen.add(raw)
      result.push(raw)
    }
    return result
  }

  /** 集合内容比较（不用 JSON，避免顺序差异造成无意义重绘）。 */
  function sameSet(left, right) {
    if (left.size !== right.size) return false
    for (const value of left) if (!right.has(value)) return false
    return true
  }

  /**
   * 把一个 range 的顶点区间涂成 `color`；`color === null` 表示恢复基础色。
   *
   * 只改 `color` attribute 的对应区间，不碰 position/index/材质；同一页里
   * 未选中的构件保持原顶点值，连写都不写。
   */
  function paintRange(record, range, color) {
    const colors = record.colorAttribute?.array
    if (colors === undefined || colors === null) return
    const start = Math.max(0, range.vertexStart * 3)
    const end = Math.min(colors.length, (range.vertexStart + range.vertexCount) * 3)
    if (end <= start) return
    if (color === null) {
      colors.set(record.baseColors.subarray(start, end), start)
      return
    }
    for (let offset = start; offset < end; offset += 3) {
      colors[offset] = color[0]
      colors[offset + 1] = color[1]
      colors[offset + 2] = color[2]
    }
  }

  /**
   * 按当前选中集合刷新顶点色（**只写差量**）。
   *
   * 每个页记录保存 `highlightedIds`（上一次涂亮的构件）。新目标集合与它相同
   * 就整页跳过；不同才把"退出"的构件写回基础色、"进入"的构件涂高亮色。
   * 3 万个 chunk 的模型里，一次点选通常只触及 1 个页、几个区间。
   *
   * 可见性在这里再过一遍：被楼层/隔离/逐构件隐藏的选中构件不涂色，与
   * `isElementVisibleById` 的过滤口径完全一致。
   */
  function syncHighlight() {
    if (group === null || disposed) return
    const view = getView()
    let changed = false

    for (const record of pageRecords) {
      const target = new Set()
      // 按**页内构件**遍历而不是按 selectedIds 遍历：一页最多 512 个 chunk，
      // 而一次全选可能有 24k 个选中 id；后者是 selectedIds × pages 的乘法，
      // 前者只与 chunk 总数同阶（约 32k）。全部选中时尤其明显。
      for (const [id, ranges] of record.elementRanges) {
        if (!selectedSet.has(id)) continue
        // 同一构件在本页可能有多个 chunk；任意一个 range 的 storeyId 都可作
        // 兜底（都在同一棵树/同一楼层下）。
        if (!isElementVisibleById(id, view, indexRef, ranges[0]?.storeyId)) continue
        target.add(id)
      }
      if (sameSet(target, record.highlightedIds)) continue
      for (const id of record.highlightedIds) {
        if (target.has(id)) continue
        for (const range of record.elementRanges.get(id) ?? []) paintRange(record, range, null)
      }
      for (const id of target) {
        if (record.highlightedIds.has(id)) continue
        for (const range of record.elementRanges.get(id) ?? []) paintRange(record, range, highlightColor)
      }
      record.highlightedIds = target
      if (record.colorAttribute !== undefined && record.colorAttribute !== null) {
        record.colorAttribute.needsUpdate = true
      }
      changed = true
    }

    for (const record of chunkRecords) {
      const target = selectedSet.has(record.elementId) &&
        isElementVisibleById(record.elementId, view, indexRef)
      if (target === record.highlighted) continue
      const colors = record.colorAttribute?.array
      if (colors === undefined || colors === null) continue
      if (target) {
        for (let offset = 0; offset < colors.length; offset += 3) {
          colors[offset] = highlightColor[0]
          colors[offset + 1] = highlightColor[1]
          colors[offset + 2] = highlightColor[2]
        }
      } else {
        colors.set(record.baseColors)
      }
      record.colorAttribute.needsUpdate = true
      record.highlighted = target
      changed = true
    }

    if (changed) requestRender?.()
  }

  /**
   * 设置选中高亮（顶点色方案）。
   *
   * 参数兼容旧的单选调用：`string` / `string[]` / `null`。选择状态只影响
   * `color` attribute，不建 `Box3Helper`、不重建几何；同一选择重复调用是
   * 幂等的（集合比较后整页跳过）。
   */
  function applyHighlight(ids) {
    selectedIds = normalizeSelection(ids)
    selectedSet = new Set(selectedIds)
    syncHighlight()
  }

  /**
   * 「缩放到选择」用：构件包围盒；没有几何（或构件不在当前模型里）返回 null。
   */
  function elementBounds(id) {
    if (group === null) return null
    const box = elementBox(id)
    return box.isEmpty() ? null : box
  }

  /**
   * 框选候选：当前**可见** chunk 各一个**世界** AABB。
   *
   * 刻意**不按构件合并**：框选纯逻辑会按 elementId 聚合全部 chunk（窗口 =
   * 所有 chunk 在内、交叉 = 任意 chunk 相交）。合并成一个大 AABB 会让两个
   * chunk 之间的空隙也变成"命中"，交叉框选出现假阳性；逐 chunk 只是多几次
   * 8 角投影（chunk 总数与几何规模同阶），换来更贴近真实几何的判定。
   *
   * 链接坐标对齐后，局部 chunk AABB 必须**变换 8 角再取世界 AABB**：直接把
   * 局部 min/max 投影会让平移/旋转过的链接框选区域落在原位（M2 的核心
   * 回归点）。只做 O(chunk) 的包围盒变换，不扫三角形；隐藏/隔离/楼层过滤
   * 在这里先过一遍（与 `isElementVisibleById` 同口径），视口面板不再重复判断。
   */
  function boxCandidates() {
    if (group === null || disposed || !groupVisible) return []
    const view = getView()
    const candidates = []
    const include = (elementId, chunkBox, storeyId) => {
      if (chunkBox === null || chunkBox === undefined) return
      if (!isElementVisibleById(elementId, view, indexRef, storeyId)) return
      const world = worldBoxOf(chunkBox.min, chunkBox.max)
      if (world === null) return
      candidates.push({ elementId, min: world.min, max: world.max })
    }
    for (const record of pageRecords) {
      // 整页隐藏时逐构件可见性只会更严；先跳过省一次 24k 循环。
      if (record.mesh.visible === false) continue
      const ranges = record.merged.ranges
      for (let index = 0; index < ranges.length; index += 1) {
        include(ranges[index].elementId, record.chunkBoxes[index], ranges[index].storeyId)
      }
    }
    for (const record of chunkRecords) {
      if (record.mesh.visible === false) continue
      include(record.elementId, record.box)
    }
    return candidates
  }

  /** 诊断/验收：当前高亮状态（选中集合、真正涂亮的构件、颜色与页数）。 */
  function highlightStats() {
    const highlighted = new Set()
    for (const record of pageRecords) {
      for (const id of record.highlightedIds) highlighted.add(id)
    }
    for (const record of chunkRecords) {
      if (record.highlighted) highlighted.add(record.elementId)
    }
    return {
      selected: [...selectedIds],
      highlighted: [...highlighted],
      color: [...highlightColor],
      pages: pageRecords.length,
      chunks: chunkRecords.length,
      visible: groupVisible,
      /** 基础着色模式；按属性时附带规则名（不含颜色映射本身，诊断用）。 */
      colorMode: propertyColorMode === null ? 'type' : 'property',
      colorRule: propertyColorMode === null
        ? null
        : {
            propertySet: propertyColorMode.propertySet ?? null,
            propertyName: propertyColorMode.propertyName ?? null,
          },
    }
  }

  function pickables() {
    if (!groupVisible) return []
    const meshes = []
    for (const record of pageRecords) meshes.push(record.mesh)
    for (const record of chunkRecords) meshes.push(record.mesh)
    return meshes
  }

  /**
   * 拾取 AABB 粗筛（`PickProvider.bounds`）：**页级**（v1 是 chunk 级）世界 AABB。
   *
   * 为什么是页级而不是逐构件：合并后一页就是一个 mesh，raycast 的最小单位
   * 是页；页 AABB 已经能把"射线根本没穿过的页"整页剔掉（242 万三角形 /
   * 63 页点选从全量求交降到只测 1~3 页）。页内再细分需要重建索引，超出本任务。
   *
   * 几何顶点是文件世界坐标，链接对齐矩阵在 group 上；所以这里把局部页
   * `geometry.boundingBox` 的 8 角变换后返回，射线（世界坐标）才能命中平移/
   * 旋转后的页。隐藏页不返回（与 `pickables` / `resolve` 同口径）。
   */
  function bounds() {
    const list = []
    if (!groupVisible) return list
    for (const record of pageRecords) {
      if (record.mesh.visible === false) continue
      const box = record.geometry.boundingBox
      if (box === null || box === undefined) continue
      const world = worldBoxOf([box.min.x, box.min.y, box.min.z], [box.max.x, box.max.y, box.max.z])
      if (world === null) continue
      list.push({ object: record.mesh, min: world.min, max: world.max })
    }
    for (const record of chunkRecords) {
      if (record.mesh.visible === false) continue
      const box = record.geometry.boundingBox
      if (box === null || box === undefined) continue
      const world = worldBoxOf([box.min.x, box.min.y, box.min.z], [box.max.x, box.max.y, box.max.z])
      if (world === null) continue
      list.push({ object: record.mesh, min: world.min, max: world.max })
    }
    return list
  }

  /**
   * 拾取解析：raycast 命中 mesh + faceIndex → elementId。
   *
   * v2 用 `faceElement` 面号映射；v1 mesh 本身就是构件。隐藏构件不返回
   * （`filtered` 由调用方统计，这里直接返回 null 让内核继续看下一个命中）。
   */
  function resolve(hit) {
    const object = hit?.object
    if (object === undefined || object === null) return null
    const record = recordByMesh.get(object)
    if (record === undefined || record.mesh.visible === false) return null
    let elementId
    if (record.kind === 'page') {
      if (typeof hit.faceIndex !== 'number') return null
      elementId = elementIdAtFace(record.pickTarget, hit.faceIndex)
    } else {
      elementId = record.elementId
    }
    if (elementId === null || elementId === undefined) return null
    const targetRange = record.kind === 'page'
      ? record.merged.ranges.find((item) => item.elementId === elementId)
      : undefined
    if (!isElementVisibleById(elementId, getView(), indexRef, targetRange?.storeyId)) return null
    return { kind: 'element', id: elementId }
  }

  /**
   * 当前**可见**内容的包围盒（「缩放到全部」用）；没有可见内容返回 null。
   *
   * 注意与拾取粗筛的 `bounds()` 区分：那个返回 `PickBound[]`（每个页/构件
   * 一个 AABB），这个返回一个合并后的 `Box3`。同名会撞 `PickProvider` 契约
   * （宿主把同一个对象同时注册为 scene / pick provider），所以这里叫
   * `visibleBounds()`。
   *
   * 不用 `Box3.setFromObject(scene)`：那会把隐藏楼层也算进去。v2 用建页时
   * 缓存的 chunk 包围盒，按当前可见性合并，O(chunk 数) 而不是 O(顶点数)。
   */
  function visibleBounds() {
    if (group === null || !groupVisible) return null
    const view = getView()
    const box = new THREE.Box3()
    for (const record of pageRecords) {
      if (!record.mesh.visible) continue
      const ranges = record.merged.ranges
      for (let index = 0; index < ranges.length; index += 1) {
        const chunkBox = record.chunkBoxes[index]
        if (chunkBox === null) continue
        if (!isElementVisibleById(ranges[index].elementId, view, indexRef, ranges[index].storeyId)) continue
        expandChunkBox(box, chunkBox)
      }
    }
    for (const record of chunkRecords) {
      if (!record.mesh.visible) continue
      expandChunkBox(box, record.box)
    }
    return box.isEmpty() ? null : box
  }

  /** 当前网格/三角形计数（状态条与验收断言）。 */
  function stats() {
    const elements = new Set()
    let meshes = 0
    let triangles = 0
    let sourceTriangles = 0
    for (const record of pageRecords) {
      meshes += 1
      triangles += record.merged.indices.length / 3
      sourceTriangles += record.sourceTriangles
      for (const range of record.merged.ranges) elements.add(range.elementId)
    }
    for (const record of chunkRecords) {
      meshes += 1
      const index = record.geometry?.getIndex?.()
      const count = index === undefined || index === null ? 0 : index.count / 3
      triangles += count
      sourceTriangles += count
      elements.add(record.elementId)
    }
    return {
      meshes,
      // 实际渲染的三角形数（降级后是包围盒的 12 三角形/chunk）。
      triangles,
      elements: elements.size,
      pages: pageRecords.length,
      chunks: chunkRecords.length,
      // 每个 mesh 一次 draw call（合并页架构下的近似值，测试/状态条用）。
      drawCalls: meshes,
      // 源几何三角形总数（降级前）；超出 budget 时页面会展示为包围盒。
      sourceTriangles,
      degraded,
      budget: triangleBudget,
    }
  }

  /**
   * 运行时调整三角预算（M2 可配置项）。非法值返回 false 并保持原预算。
   * 预算变化会立即对账：超限降级为包围盒，回到预算内恢复完整三角形。
   */
  function setTriangleBudget(value) {
    const number = Number(value)
    if (!Number.isFinite(number) || number < 1) return false
    const next = Math.floor(number)
    if (next === triangleBudget) return true
    triangleBudget = next
    if (group === null || disposed) return true
    reconcileBudget()
    applyView(getView(), indexRef)
    applyHighlight(selectedIds)
    group.updateMatrixWorld(true)
    requestRender?.()
    onUpdate?.()
    return true
  }

  function build(context) {
    scene = context.scene
    ownership = context.ownership
    requestRender = typeof context.requestRender === 'function' ? context.requestRender : null
    group = new THREE.Group()
    group.name = t("bim.bim-model")
    group.visible = groupVisible
    // 变换可能在 build 之前就通过 setTransform 设好（视口先创建 provider、
    // 再喂几何）；这里补应用一次，避免第一帧按单位变换画在原位。
    applyGroupTransform()
    scene.add(group)
  }

  function dispose() {
    disposed = true
    pendingPages = []
    if (group !== null && scene !== null) scene.remove(group)
    // 资源由宿主 ownership 统一释放；这里只断开引用，避免 provider 被移除后
    // 仍能让迟到的 setPages 修改场景（group 已置空）。
    pageRecords = []
    chunkRecords = []
    recordByMesh = new Map()
    selectedIds = []
    selectedSet = new Set()
    propertyColorMode = null
    group = null
    scene = null
    ownership = null
    requestRender = null
    indexRef = null
    material = null
    degraded = false
    transformMatrix.identity()
    transformKey = transformMatrix.elements.join(',')
  }

  return {
    id: providerId,
    // SceneProvider
    build,
    dispose,
    // 模型更新（viewport 按几何格式选择 setModel / setPages）
    setModel,
    setPages,
    applyView,
    applyHighlight,
    // 按属性着色（M2）：颜色映射由 store 预计算；null 恢复按 IFC 类型着色
    setPropertyColorMode,
    setVisible,
    // 链接坐标对齐（M2）：作用在 group 上，不烘焙顶点
    setTransform,
    getTransform: () => [...transformMatrix.elements],
    // 三角预算（M2）：超限降级为包围盒，并在 stats() 里如实报告
    setTriangleBudget,
    getTriangleBudget: () => triangleBudget,
    // PickProvider（与 scene provider 同 id，宿主分开登记）
    pickables,
    resolve,
    // PickProvider 的 AABB 粗筛（页级世界 AABB；与上面的 visibleBounds 不是一回事）
    bounds,
    // 框选候选（逐构件世界 AABB，已过滤可见性；视口面板负责投影 8 角）
    boxCandidates,
    // 诊断
    visibleBounds,
    elementBounds,
    materials,
    highlightStats,
    stats,
  }
}
