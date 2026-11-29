/**
 * 子对象选择（P200）：网格**面**的映射、标签与状态机，不 import three。
 *
 * 为什么是三角形序号而不是直接拿 `faceIndex` 当“面号”：文档网格
 * （`GeoMeshDef`）目前只有 `positionsBase64/indicesBase64`，没有 B-Rep 面的
 * 划分；一份三角网格的“面”只能有两种含义——内核返回的 `faceOfTriangle`
 * 映射（真 B-Rep 面），或退化成“一个三角形就是一张面”。这里把两种口径都
 * 收进一个纯函数：
 *
 *   `meshFaceFromTriangle(faceOfTriangle, triangleIndex)` →
 *   `{faceIndex, mapped}`；没有映射表时 `faceIndex === triangleIndex` 且
 *   `mapped === false`，UI/验收能明确知道这个面号是“三角形序号”。
 *
 * 视口用 Raycaster 的 `faceIndex`（three 对 indexed BufferGeometry 返回三角形
 * 序号）调用它；高亮只需要三角形顶点（`meshTriangleVertices`），本文件同样
 * 可以在 Node 里断言。
 */

/** 子选择 kind（文档/状态栏只出现这一种）。 */
export const MESH_FACE_SUB_SELECTION = 'mesh-face'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

/**
 * 三角形序号 → 面号。
 *
 * @param {ArrayLike<number>|null|undefined} faceOfTriangle 三角形→面号映射
 *   （`Uint32Array` 或普通数组；长度应等于三角形数）
 * @param {number} triangleIndex Raycaster 命中的三角形序号
 * @returns {{faceIndex:number, mapped:boolean}|null} 序号非法时 null；
 *   没有映射表/映射值非法时回落到三角形序号（`mapped:false`）
 */
export function meshFaceFromTriangle(faceOfTriangle, triangleIndex) {
  if (!isNonNegativeInteger(triangleIndex)) return null
  if (faceOfTriangle === null || faceOfTriangle === undefined) {
    return { faceIndex: triangleIndex, mapped: false }
  }
  if (typeof faceOfTriangle.length !== 'number') {
    return { faceIndex: triangleIndex, mapped: false }
  }
  if (triangleIndex >= faceOfTriangle.length) {
    return { faceIndex: triangleIndex, mapped: false }
  }
  const value = faceOfTriangle[triangleIndex]
  if (!isNonNegativeInteger(value)) {
    return { faceIndex: triangleIndex, mapped: false }
  }
  return { faceIndex: value, mapped: true }
}

/**
 * 三角形顶点（高亮 overlay 用）：positions 扁平数组 + indices 三角形索引。
 *
 * 越界/坏数据返回 null，视口跳过这一次高亮而不是抛异常。
 *
 * @param {ArrayLike<number>} positions 扁平 xyz（长度应为 3 的倍数）
 * @param {ArrayLike<number>} indices 每 3 个一三角
 * @param {number} triangleIndex
 * @returns {[[number,number,number],[number,number,number],[number,number,number]]|null}
 */
export function meshTriangleVertices(positions, indices, triangleIndex) {
  if (!isNonNegativeInteger(triangleIndex)) return null
  if (positions === null || positions === undefined || typeof positions.length !== 'number') {
    return null
  }
  if (indices === null || indices === undefined || typeof indices.length !== 'number') return null
  const vertexCount = Math.floor(positions.length / 3)
  const start = triangleIndex * 3
  if (start + 2 >= indices.length) return null
  const vertices = []
  for (let offset = 0; offset < 3; offset += 1) {
    const vertex = indices[start + offset]
    if (!isNonNegativeInteger(vertex) || vertex >= vertexCount) return null
    vertices.push([
      Number(positions[vertex * 3]),
      Number(positions[vertex * 3 + 1]),
      Number(positions[vertex * 3 + 2]),
    ])
  }
  return vertices
}

/**
 * 规范化子选择：`{objectId, faceIndex, triangleIndex, kind:'mesh-face'}`。
 *
 * `triangleIndex` 可缺省（等于 `faceIndex`）——高亮时优先用它，因为面号在
 * 有 `faceOfTriangle` 映射时不是三角形位置。非法输入返回 null（调用方据此
 * 清空/跳过，而不是把半截对象塞进状态）。
 */
export function normalizeSubSelection(value) {
  if (!isRecord(value)) return null
  if (value.kind !== undefined && value.kind !== MESH_FACE_SUB_SELECTION) return null
  const objectId = typeof value.objectId === 'string' ? value.objectId : ''
  if (objectId === '') return null
  if (!isNonNegativeInteger(value.faceIndex)) return null
  const triangleIndex = isNonNegativeInteger(value.triangleIndex)
    ? value.triangleIndex
    : value.faceIndex
  return {
    objectId,
    faceIndex: value.faceIndex,
    triangleIndex,
    kind: MESH_FACE_SUB_SELECTION,
  }
}

/** 两个子选择是否指向同一面（再点同一面取消用）。 */
export function sameSubSelection(a, b) {
  const left = normalizeSubSelection(a)
  const right = normalizeSubSelection(b)
  if (left === null || right === null) return false
  return (
    left.objectId === right.objectId &&
    left.faceIndex === right.faceIndex &&
    left.triangleIndex === right.triangleIndex
  )
}

/** 状态栏/面板文案：「子对象：ms-1 面 12」；无选择时「子对象：无」。 */
export function subSelectionLabel(selection) {
  const normalized = normalizeSubSelection(selection)
  if (normalized === null) return '子对象：无'
  return `子对象：${normalized.objectId} 面 ${normalized.faceIndex}`
}

/**
 * 子对象状态总览：`{mode, selection}` → 状态栏文案。
 *
 * - 模式关：「子对象：关」（此时残留的子选择不应该显示）；
 * - 模式开、还没点面：「子对象：开」；
 * - 已点面：与 `subSelectionLabel` 相同的「子对象：ms-1 面 12」。
 */
export function formatSubSelectionState(state) {
  if (state?.mode !== true) return '子对象：关'
  const selection = normalizeSubSelection(state?.selection)
  return selection === null ? '子对象：开' : subSelectionLabel(selection)
}

/**
 * 子对象选择状态机（客户端临时状态，不进文档、不入 undo）。
 *
 * 命令层与视口共享这一份状态：切模式不选面、Repeat 点同一面取消、点其它
 * 对象/空白由命令层显式 `clearSelection`。所有变更都走 subscribe，状态栏、
 * 面板与视口高亮因此天然同步。
 *
 * @param {{mode?:boolean, selection?:object|null}} [options]
 */
export function createSubSelection(options = {}) {
  let mode = options.mode === true
  let selection = normalizeSubSelection(options.selection)
  const listeners = new Set()

  function snapshot() {
    return {
      mode,
      selection: selection === null ? null : { ...selection },
      text: formatSubSelectionState({ mode, selection }),
    }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 子对象选择订阅者失败', error)
      }
    }
  }

  function setMode(on) {
    const next = on === true
    if (next === mode) return snapshot()
    mode = next
    // 关模式必须同时清空子选择：否则状态栏关着、视口还亮着一片面。
    if (!mode) selection = null
    emit()
    return snapshot()
  }

  function toggleMode() {
    return setMode(!mode)
  }

  function set(next) {
    const normalized = normalizeSubSelection(next)
    if (sameSubSelection(selection, normalized)) return snapshot()
    if (selection === null && normalized === null) return snapshot()
    selection = normalized
    emit()
    return snapshot()
  }

  /** 点同一面取消、点新面替换；返回 `{selection, toggledOff}`。 */
  function applyFace(next) {
    const normalized = normalizeSubSelection(next)
    if (normalized === null) return { ...snapshot(), toggledOff: false }
    if (sameSubSelection(selection, normalized)) {
      selection = null
      emit()
      return { ...snapshot(), toggledOff: true }
    }
    selection = normalized
    emit()
    return { ...snapshot(), toggledOff: false }
  }

  function clearSelection() {
    if (selection === null) return snapshot()
    selection = null
    emit()
    return snapshot()
  }

  /** Esc/关模式/换文档：模式与子选择一起清掉。 */
  function reset() {
    if (!mode && selection === null) return snapshot()
    mode = false
    selection = null
    emit()
    return snapshot()
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    get: snapshot,
    setMode,
    toggleMode,
    set,
    applyFace,
    clearSelection,
    reset,
    subscribe,
  }
}
