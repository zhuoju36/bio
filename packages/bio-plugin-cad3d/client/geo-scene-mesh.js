/**
 * CAD3D 的**只读三角网格快照来源**（M0，ADR-0064 §3）。
 *
 * 日照插件（M1）要在"当前主三维视口里**真实渲染**的几何"上做阴影射线求交，
 * 但不能反向 import 本插件源码（ADR-0015 跨插件红线）。于是生产方在这里实现
 * `bio-viewport` 的 `SceneMeshSource` 契约：只交**数据**（世界坐标 positions /
 * normals / indices + bodyId），交完就不管消费方拿它做什么。
 *
 * ## 数据从哪来
 *
 * **不**重新请求 `/api/geo/tessellate`、**不**把顶点写回文档：快照直接从
 * `client/viewport.js` 里**已经在渲染**的实体网格导出：
 *
 * ```text
 * /api/solid/session 状态 ──► applySnapshot() ──► entries: Map<bodyKey, entry>
 *                                                    │ entry.meshObject = THREE.Mesh
 *                                                    │ entry.object     = 外层组（显隐口径）
 *                                                    ▼
 *                        createGeoSceneMeshSource({ getEntries })
 *                                                    │ snapshot()
 *                                                    ▼
 *                        Float32Array / Uint32Array（世界坐标，只读）
 * ```
 *
 * 粒度 = **一个实体（body）一条**（`bodyId` 就是实体会话的 `bodyId`）。这是
 * M0 的临时口径里最"诚实"的一档：可见性与拾取（`bodyPickableObjects`）同一
 * 口径，隐藏的体不导出；代价是**不含** geo 文档（3dm 导入的 B-rep / NURBS）
 * 的显示三角化——那部分网格在 `geo-viewport.js` 的合批分块里，按对象拆出来
 * 需要额外的合批反查，留给 M1/M2（见 `snapshot()` 的 `note`）。
 *
 * ## 变更通知
 *
 * `subscribe()` 转发的是**领域事件**（文档/几何/可见性变化），不是逐帧 diff：
 *  - `notifyChange(['geometry'])`：实体快照换了网格（新建/删除/重算）；
 *  - `notifyChange(['visibility'])`：实体显隐变了（树上的眼睛/显示全部）；
 *  - 变更种类由 `diffSceneMeshState()` 在 `applySnapshot()` 前后对比得出，
 *    不靠调用方手工猜。
 *
 * 本模块**不 import three、不碰 DOM**：它只按鸭子类型读 `matrixWorld` /
 * `geometry.attributes` / `geometry.index`，因此 Node 里用假几何就能单测。
 */

/** 来源 id（诊断/验收按它断言；一个视口同时只有一个实体来源）。 */
export const GEO_SCENE_MESH_SOURCE_ID = 'cad3d-bodies'

/** 与视口宿主一致的坐标单位（`units: { length: 'mm' }`，CAD 图纸单位）。 */
export const GEO_SCENE_MESH_LENGTH_UNIT = 'mm'

/**
 * M0 快照的口径自述（如实写清"没导出什么"，消费方据此判断够不够用）。
 *
 * 不把这句话藏进文档：`snapshot()` 的 `note` 是契约字段，日照插件在
 * "遮挡体集合不完整"时应当能直接读到原因，而不是分析完才发现漏了东西。
 */
export const GEO_SCENE_MESH_NOTE =
  '仅导出可见实体（bio-plugin-cad3d 实体会话 bodies，按 body 粒度）；' +
  'geo 文档的 B-rep / NURBS 显示网格不在 M0 快照内。'

/**
 * @typedef {object} GeoSceneMeshEntry
 * @property {string|number} [bodyId] 实体 id（优先读它）
 * @property {{bodyId?: string|number, visible?: boolean, mesh?: unknown}} [body]
 *   实体会话里的 body（`viewport.js` 的 entries 直接带它；测试可以只给 bodyId）
 * @property {{visible?: boolean, geometry?: unknown, matrixWorld?: unknown, updateWorldMatrix?: Function,
 *   userData?: {bodyId?: string|number}}} [meshObject] 已在渲染的 `THREE.Mesh`
 * @property {{visible?: boolean, userData?: {bodyId?: string|number}}} [object]
 *   外层组（`entry.object.visible = body.visible !== false`，与拾取同一口径）
 */

/**
 * @typedef {object} GeoSceneMeshSourceOptions
 * @property {() => readonly GeoSceneMeshEntry[]} getEntries
 *   当前实体批次（每次 `snapshot()` 实时读；不要返回已释放对象）
 * @property {string} [id] 来源 id，缺省 {@link GEO_SCENE_MESH_SOURCE_ID}
 * @property {string} [lengthUnit] 长度单位，缺省 {@link GEO_SCENE_MESH_LENGTH_UNIT}
 * @property {string} [note] 覆盖默认口径自述
 */

/**
 * 实体条目的稳定 key：`entry.bodyId` → `entry.body.bodyId` →
 * `meshObject/object.userData.bodyId`（兼容视口 entries 与测试替身）。
 *
 * @param {GeoSceneMeshEntry|null|undefined} entry
 * @returns {string} 空字符串 = 这个条目没有 id，无法寻址（快照里跳过）
 */
export function sceneMeshBodyIdOf(entry) {
  if (entry === null || typeof entry !== 'object') return ''
  const direct = entry.bodyId
  if (typeof direct === 'string' && direct !== '') return direct
  if (typeof direct === 'number' && Number.isFinite(direct)) return String(direct)
  const fromBody = entry.body?.bodyId
  if (typeof fromBody === 'string' && fromBody !== '') return fromBody
  if (typeof fromBody === 'number' && Number.isFinite(fromBody)) return String(fromBody)
  const fromMesh = entry.meshObject?.userData?.bodyId ?? entry.object?.userData?.bodyId
  if (typeof fromMesh === 'string' && fromMesh !== '') return fromMesh
  if (typeof fromMesh === 'number' && Number.isFinite(fromMesh)) return String(fromMesh)
  return ''
}

/**
 * 可见性口径（与 `bodyPickableObjects` / `pickables()` 完全一致）。
 *
 * @param {GeoSceneMeshEntry|null|undefined} entry
 * @returns {boolean}
 */
export function sceneMeshEntryVisible(entry) {
  if (entry === null || typeof entry !== 'object') return false
  if (entry.object?.visible === false) return false
  if (entry.meshObject?.visible === false) return false
  return true
}

/**
 * 一次"快照摘要"（applySnapshot 前后各取一次，用来判定 change kinds）。
 *
 * 只记两个东西：网格对象身份（`meshObject` 引用）与可见性。几何内容变了
 * （重算/编辑）在 CAD3D 里一定换了 `meshObject`，没必要逐顶点比较。
 *
 * @param {readonly GeoSceneMeshEntry[]|null|undefined} entries
 * @returns {Map<string, {mesh: unknown, visible: boolean}>}
 */
export function captureSceneMeshState(entries) {
  const state = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const key = sceneMeshBodyIdOf(entry)
    if (key === '') continue
    state.set(key, {
      mesh: entry?.meshObject ?? null,
      visible: sceneMeshEntryVisible(entry),
    })
  }
  return state
}

/**
 * 对比前后两次摘要，得出变更种类（固定顺序：added → removed → geometry → visibility）。
 *
 * @param {Map<string, {mesh: unknown, visible: boolean}>|null|undefined} previous
 * @param {readonly GeoSceneMeshEntry[]|null|undefined} entries
 * @returns {readonly ('added'|'removed'|'geometry'|'visibility')[]}
 */
export function diffSceneMeshState(previous, entries) {
  const next = captureSceneMeshState(entries)
  let added = false
  let removed = false
  let geometry = false
  let visibility = false
  for (const [key, after] of next) {
    const before = previous?.get?.(key)
    if (before === undefined) {
      added = true
      continue
    }
    if (before.mesh !== after.mesh) geometry = true
    if (before.visible !== after.visible) visibility = true
  }
  if (previous !== null && previous !== undefined) {
    for (const key of previous.keys()) {
      if (!next.has(key)) {
        removed = true
        break
      }
    }
  }
  const kinds = []
  if (added) kinds.push('added')
  if (removed) kinds.push('removed')
  if (geometry) kinds.push('geometry')
  if (visibility) kinds.push('visibility')
  return kinds
}

/** 世界矩阵的 16 个元素（列主序）；缺失/畸形返回 null。 */
function worldElementsOf(object) {
  const elements = object?.matrixWorld?.elements
  if (elements === null || elements === undefined || elements.length < 16) return null
  return elements
}

/**
 * 读快照前把 `matrixWorld` 刷到当前帧。
 *
 * 为什么需要：快照可能发生在"对象刚移过位、这一帧还没渲染"的间隙；渲染循环
 * 之外的 Node 测试也没有 rAF 来更新矩阵。`updateWorldMatrix(true,false)` 是
 * three 的公开方法，失败时退回现有 `matrixWorld`（不把只读读取变成异常）。
 */
function refreshWorldMatrix(object) {
  if (typeof object?.updateWorldMatrix !== 'function') return
  try {
    object.updateWorldMatrix(true, false)
  } catch {
    // 假对象/已释放对象：用现有 matrixWorld 继续。
  }
}

/** 3×3 部分是否为单位阵（平移不影响 positions 的"是否需要变换"判断）。 */
function isIdentityBasis(elements) {
  return (
    elements[0] === 1 &&
    elements[5] === 1 &&
    elements[10] === 1 &&
    elements[4] === 0 &&
    elements[8] === 0 &&
    elements[1] === 0 &&
    elements[9] === 0 &&
    elements[2] === 0 &&
    elements[6] === 0 &&
    elements[12] === 0 &&
    elements[13] === 0 &&
    elements[14] === 0
  )
}

/** 顶点位置 → 世界坐标（3 floats/顶点）。 */
function transformPositions(positions, vertexCount, elements) {
  if (isIdentityBasis(elements)) return Float32Array.from(positions.subarray(0, vertexCount * 3))
  const world = new Float32Array(vertexCount * 3)
  const [m11, m21, m31, , m12, m22, m32, , m13, m23, m33, , tx, ty, tz] = elements
  for (let index = 0; index < vertexCount; index += 1) {
    const offset = index * 3
    const x = positions[offset]
    const y = positions[offset + 1]
    const z = positions[offset + 2]
    world[offset] = m11 * x + m12 * y + m13 * z + tx
    world[offset + 1] = m21 * x + m22 * y + m23 * z + ty
    world[offset + 2] = m31 * x + m32 * y + m33 * z + tz
  }
  return world
}

/**
 * 法向 → 世界坐标：法向矩阵 = 上左 3×3 的**逆转置**（非均匀缩放下也正确）。
 *
 * 没有现算法向：调用方没给 `normal` 属性时整个 `normals` 字段省略——分析
 * 需要面法向时会自己从三角形算，不需要渲染层替它编一个。
 */
function transformNormals(normals, vertexCount, elements) {
  const [m11, m21, m31, , m12, m22, m32, , m13, m23, m33] = elements
  // 余子式矩阵 C（= det·(M⁻¹)ᵀ），见下：N = C / det。
  const det =
    m11 * (m22 * m33 - m23 * m32) -
    m12 * (m21 * m33 - m23 * m31) +
    m13 * (m21 * m32 - m22 * m31)
  if (!Number.isFinite(det) || det === 0) return null
  const c00 = m22 * m33 - m23 * m32
  const c01 = -(m21 * m33 - m23 * m31)
  const c02 = m21 * m32 - m22 * m31
  const c10 = -(m12 * m33 - m13 * m32)
  const c11 = m11 * m33 - m13 * m31
  const c12 = -(m11 * m32 - m12 * m31)
  const c20 = m12 * m23 - m13 * m22
  const c21 = -(m11 * m23 - m13 * m21)
  const c22 = m11 * m22 - m12 * m21
  const world = new Float32Array(vertexCount * 3)
  for (let index = 0; index < vertexCount; index += 1) {
    const offset = index * 3
    const x = normals[offset] / det
    const y = normals[offset + 1] / det
    const z = normals[offset + 2] / det
    const nx = c00 * x + c01 * y + c02 * z
    const ny = c10 * x + c11 * y + c12 * z
    const nz = c20 * x + c21 * y + c22 * z
    const length = Math.hypot(nx, ny, nz)
    if (length > 0) {
      world[offset] = nx / length
      world[offset + 1] = ny / length
      world[offset + 2] = nz / length
    }
  }
  return world
}

/** `geometry.index`（或非索引几何的顺序三元组）→ `Uint32Array`，长度保证是 3 的倍数。 */
function indexArrayOf(geometry, vertexCount) {
  const attribute = geometry?.index
  const source = attribute?.array ?? attribute?.data ?? attribute ?? null
  if (source === null || source === undefined || typeof source.length !== 'number') {
    // 非索引几何：三角形 = 顶点顺序三元组；尾部不足三个的顶点丢掉。
    const usable = vertexCount - (vertexCount % 3)
    if (usable < 3) return null
    const indices = new Uint32Array(usable)
    for (let index = 0; index < usable; index += 1) indices[index] = index
    return indices
  }
  const usable = source.length - (source.length % 3)
  if (usable < 3) return null
  const indices = new Uint32Array(usable)
  for (let index = 0; index < usable; index += 1) {
    const value = source[index]
    if (!Number.isInteger(value) || value < 0 || value >= vertexCount) return null
    indices[index] = value
  }
  return indices
}

/** `geometry.attributes.position.array` → `Float32Array` 视图（itemSize 必须是 3）。 */
function positionArrayOf(geometry) {
  const attribute = geometry?.attributes?.position
  if (attribute === null || attribute === undefined) return null
  if (attribute.itemSize !== undefined && attribute.itemSize !== 3) return null
  const source = attribute.array ?? attribute.data ?? null
  if (source === null || source === undefined || typeof source.length !== 'number') return null
  if (source.length < 9 || source.length % 3 !== 0) return null
  return source instanceof Float32Array ? source : Float32Array.from(source)
}

/** 法向属性的逐顶点数组；缺失/长度不符返回 null（契约允许省略）。 */
function normalArrayOf(geometry, positionLength) {
  const attribute = geometry?.attributes?.normal
  if (attribute === null || attribute === undefined) return null
  const source = attribute.array ?? attribute.data ?? null
  if (source === null || source === undefined || typeof source.length !== 'number') return null
  if (source.length !== positionLength) return null
  return source instanceof Float32Array ? source : Float32Array.from(source)
}

/**
 * 创建一个实体网格来源。
 *
 * @param {GeoSceneMeshSourceOptions} options
 * @returns {{
 *   id: string,
 *   snapshot: () => import('@building-in-one/bio-viewport').SceneMeshSnapshot | null,
 *   subscribe: (listener: (change: import('@building-in-one/bio-viewport').SceneMeshChange) => void) => () => void,
 *   notifyChange: (kinds: readonly string[]) => void,
 *   stats: () => object,
 * }}
 */
export function createGeoSceneMeshSource(options) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  const { getEntries } = settings
  if (typeof getEntries !== 'function') {
    throw new TypeError('createGeoSceneMeshSource 需要 getEntries()。')
  }
  const id = typeof settings.id === 'string' && settings.id !== '' ? settings.id : GEO_SCENE_MESH_SOURCE_ID
  const lengthUnit =
    typeof settings.lengthUnit === 'string' && settings.lengthUnit !== ''
      ? settings.lengthUnit
      : GEO_SCENE_MESH_LENGTH_UNIT
  const note = typeof settings.note === 'string' ? settings.note : GEO_SCENE_MESH_NOTE

  /** 合并后的快照修订号：每次领域变更 +1（不是逐帧号）。 */
  let revision = 0
  let snapshotCalls = 0
  let notifyCount = 0
  let lastKinds = null
  let meshCount = 0
  const listeners = new Set()

  function snapshot() {
    snapshotCalls += 1
    let entries
    try {
      entries = getEntries()
    } catch (error) {
      // 交不出就诚实返回 null：**不能**把"读不到"说成"场景是空的"。
      console.error('[bio-plugin-cad3d] 读取实体快照失败', error)
      return null
    }
    const meshes = []
    for (const entry of Array.isArray(entries) ? entries : []) {
      const bodyId = sceneMeshBodyIdOf(entry)
      if (bodyId === '') continue
      if (!sceneMeshEntryVisible(entry)) continue
      const meshObject = entry?.meshObject
      if (meshObject === null || meshObject === undefined) continue
      const geometry = meshObject.geometry
      const positions = positionArrayOf(geometry)
      if (positions === null) continue
      const vertexCount = Math.floor(positions.length / 3)
      const indices = indexArrayOf(geometry, vertexCount)
      if (indices === null) continue
      refreshWorldMatrix(meshObject)
      const elements = worldElementsOf(meshObject)
      if (elements === null) continue
      const worldPositions = transformPositions(positions, vertexCount, elements)
      const sourceNormals = normalArrayOf(geometry, positions.length)
      const worldNormals =
        sourceNormals === null ? null : transformNormals(sourceNormals, vertexCount, elements)
      meshes.push({
        bodyId,
        positions: worldPositions,
        ...(worldNormals === null ? {} : { normals: worldNormals }),
        indices,
      })
    }
    meshCount = meshes.length
    return {
      revision,
      lengthUnit,
      meshes,
      ...(note === '' ? {} : { note }),
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /**
   * 声明一次领域变更（**不属于** `SceneMeshSource` 契约：这是视口给生产方
   * 用的入口）。未知 kind 被过滤；过滤后为空按 `geometry` 处理，避免
   * "变化了但 kinds 是空的"这种消费方无法处理的变更。
   *
   * @param {readonly string[]|string} kinds
   */
  function notifyChange(kinds) {
    const requested = Array.isArray(kinds) ? kinds : typeof kinds === 'string' ? [kinds] : []
    const allowed = ['added', 'removed', 'geometry', 'visibility', 'units']
    const normalized = []
    for (const kind of requested) {
      if (allowed.includes(kind) && !normalized.includes(kind)) normalized.push(kind)
    }
    if (normalized.length === 0) normalized.push('geometry')
    revision += 1
    notifyCount += 1
    lastKinds = normalized
    const change = { revision, kinds: normalized }
    for (const listener of [...listeners]) {
      try {
        listener(change)
      } catch (error) {
        console.error('[bio-plugin-cad3d] 场景网格变更监听失败', error)
      }
    }
  }

  return {
    id,
    snapshot,
    subscribe,
    notifyChange,
    /** 只读诊断（真机验收/日志用）。 */
    stats() {
      return {
        id,
        lengthUnit,
        revision,
        snapshotCalls,
        notifyCount,
        lastKinds: lastKinds === null ? null : [...lastKinds],
        meshCount,
        listenerCount: listeners.size,
      }
    },
  }
}
