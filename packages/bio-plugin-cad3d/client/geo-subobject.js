/**
 * 子对象选择（P200/P240）：网格**顶点 / 边 / 三角面**的映射、标签与状态机，
 * 不 import three。
 *
 * 为什么面是三角形序号而不是直接拿 `faceIndex` 当“面号”：文档网格
 * （`GeoMeshDef`）目前只有 `positionsBase64/indicesBase64`，没有 B-Rep 面的
 * 划分；一份三角网格的“面”只能有两种含义——内核返回的 `faceOfTriangle`
 * 映射（真 B-Rep 面），或退化成“一个三角形就是一张面”。这里把两种口径都
 * 收进一个纯函数：
 *
 *   `meshFaceFromTriangle(faceOfTriangle, triangleIndex)` →
 *   `{faceIndex, mapped}`；没有映射表时 `faceIndex === triangleIndex` 且
 *   `mapped === false`，UI/验收能明确知道这个面号是“三角形序号”。
 *
 * P240 把选择从“单个面”扩展到“顶点 / 边 / 面三档 + 多选”：
 *  - 单个选择仍带 `kind:'mesh-face'`，旧的 `get()/selection` 形状保持不变，
 *    既有 P200 命令/测试无需改口径；
 *  - 多选存在 `selections` 数组里（`snapshot()` 暴露），`selection` 是最后加入
 *    的那个（主选择），状态栏用它 + 数量给用户读；
 *  - `collectMeshEditTarget()` 是给 M1 Weld/清理预留的**只读**入口：把当前
 *    子对象选择整理成按对象分组的顶点/边/三角索引，后续编辑会话直接消费。
 */

/** 面选择 kind（P200 兼容）。 */
import { t } from './i18n.js'
export const MESH_FACE_SUB_SELECTION = 'mesh-face'
/** 顶点选择 kind（P240）。 */
export const MESH_VERTEX_SUB_SELECTION = 'mesh-vertex'
/** 边选择 kind（P240）。 */
export const MESH_EDGE_SUB_SELECTION = 'mesh-edge'

/** 子对象模式的三档（顺序即命令/状态栏展示顺序）。 */
export const MESH_SUB_MODES = Object.freeze(['vertex', 'edge', 'face'])

/**
 * P261：多重曲面的面 / 边子对象 kind。
 *
 * 与网格的 `mesh-*` 分开而不是复用：身份与高亮来源不同（B-Rep 面有精确面积、
 * 边是内核折线），合法性看的是**所属对象是不是 polysurface**；共用 kind 会让
 * 命令选择层不得不每次回查对象类型，错误提示也会把“网格面”说成“多重曲面面”。
 */
export const POLY_FACE_SUB_SELECTION = 'poly-face'
/** 多重曲面边子对象 kind（P261）。 */
export const POLY_EDGE_SUB_SELECTION = 'poly-edge'

/** 所有子对象 kind（选择元数据 `kinds` 的合法全集）。 */
export const SUB_SELECTION_KINDS = Object.freeze([
  MESH_VERTEX_SUB_SELECTION,
  MESH_EDGE_SUB_SELECTION,
  MESH_FACE_SUB_SELECTION,
  POLY_FACE_SUB_SELECTION,
  POLY_EDGE_SUB_SELECTION,
])

/**
 * 子对象 kind → 它可能来自的**对象** kind（P310 穿透拾取）。
 *
 * 两类子对象住两种对象里：`mesh-*` 在三角网格上，`poly-face` / `poly-edge`
 * 只在多重曲面上。命令选择阶段据此把“最近但提供不了这个子对象”的对象
 * （offset-surface / shell-surface 历史曲面）过滤掉。
 */
export const SUB_SELECTION_OBJECT_KINDS = Object.freeze({
  [MESH_VERTEX_SUB_SELECTION]: 'mesh',
  [MESH_EDGE_SUB_SELECTION]: 'mesh',
  [MESH_FACE_SUB_SELECTION]: 'mesh',
  [POLY_FACE_SUB_SELECTION]: 'polysurface',
  [POLY_EDGE_SUB_SELECTION]: 'polysurface',
})

/**
 * 某一档位下，命令的子对象通道允许命中哪些对象 kind（P310）。
 *
 * - `kinds` 为空/非法 → 返回空数组 = **不做过滤**（对象级“最近者优先”不变）；
 * - `subMode` 给了就只算这一档的 kind（面档不会把 `poly-edge` 算进来）；
 * - 同一个对象 kind 只出现一次（Split 的面/边两档都是 `polysurface`）。
 *
 * @param {string[]|null|undefined} kinds 命令声明的子对象 kind
 * @param {'vertex'|'edge'|'face'|null} [subMode]
 * @returns {string[]} 允许的对象 kind（可能是 `['polysurface']` / `['mesh']`）
 */
export function subSelectionObjectKinds(kinds, subMode) {
  if (!Array.isArray(kinds)) return []
  const mode = subMode === undefined || subMode === null ? null : normalizeSubMode(subMode)
  const result = []
  for (const kind of kinds) {
    const objectKind = SUB_SELECTION_OBJECT_KINDS[kind]
    if (objectKind === undefined) continue
    if (mode !== null && meshSubModeOfKind(kind) !== mode) continue
    if (!result.includes(objectKind)) result.push(objectKind)
  }
  return result
}

/** 模式 → 中文名。 */
export const MESH_SUB_MODE_LABELS = Object.freeze({
  get vertex() { return t('cad3d.panel.vertex') },
  get edge() { return t('cad3d.panel.edge') },
  get face() { return t('cad3d.commandoptions.face') },
})

/** 选择 kind → 模式；未知返回 null。 */
export function meshSubModeOfKind(kind) {
  if (kind === MESH_VERTEX_SUB_SELECTION) return 'vertex'
  if (kind === MESH_EDGE_SUB_SELECTION) return 'edge'
  if (kind === MESH_FACE_SUB_SELECTION) return 'face'
  if (kind === POLY_FACE_SUB_SELECTION) return 'face'
  if (kind === POLY_EDGE_SUB_SELECTION) return 'edge'
  return null
}

/** kind 是否属于多重曲面子对象（P261）。 */
export function isPolySurfaceSubKind(kind) {
  return kind === POLY_FACE_SUB_SELECTION || kind === POLY_EDGE_SUB_SELECTION
}

/** 模式 → 网格选择 kind；未知返回 null（P200 旧口径保留）。 */
export function meshSubSelectionKindOfMode(mode) {
  if (mode === 'vertex') return MESH_VERTEX_SUB_SELECTION
  if (mode === 'edge') return MESH_EDGE_SUB_SELECTION
  if (mode === 'face') return MESH_FACE_SUB_SELECTION
  return null
}

/**
 * 在命令允许的 kind 列表里找某档对应的 kind（P261）。
 *
 * 网格命令允许 `mesh-face`、多重曲面命令允许 `poly-face`，两者都叫“面”；
 * 提示行 chips 必须按**命令允许的** kind 显示，不能固定映射到 `mesh-*`，
 * 否则多重曲面命令的选择阶段永远没有档位可切。
 */
export function subSelectionKindForMode(kinds, mode) {
  if (!Array.isArray(kinds) || normalizeSubMode(mode) === null) return null
  for (const kind of kinds) {
    if (meshSubModeOfKind(kind) === mode) return kind
  }
  return null
}

/** 规范化模式：只接受 'vertex'/'edge'/'face'，其余退回 null。 */
export function normalizeSubMode(value) {
  return MESH_SUB_MODES.includes(value) ? value : null
}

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
 * 规范化子选择：
 *  - 网格面：`{objectId, faceIndex, triangleIndex, kind:'mesh-face'}`（kind 缺省按面）；
 *  - 网格顶点：`{objectId, vertexIndex, kind:'mesh-vertex'}`；
 *  - 网格边：`{objectId, edgeIndex?, vertexA, vertexB, kind:'mesh-edge'}`，索引或端点
 *    至少给一组；
 *  - 多重曲面面（P261）：`{objectId, faceIndex, kind:'poly-face'}`，面号是
 *    `topology.faces` 的 B-Rep 面号（不是三角形序号）；
 *  - 多重曲面边：`{objectId, edgeIndex, kind:'poly-edge'}`，边号是
 *    `topology.edges` 的 0 基索引。
 *
 * 非法输入返回 null（调用方据此清空/跳过，而不是把半截对象塞进状态）。
 */
export function normalizeSubSelection(value) {
  if (!isRecord(value)) return null
  const objectId = typeof value.objectId === 'string' ? value.objectId : ''
  if (objectId === '') return null
  const kind = value.kind === undefined ? MESH_FACE_SUB_SELECTION : value.kind
  if (kind === MESH_VERTEX_SUB_SELECTION) {
    if (!isNonNegativeInteger(value.vertexIndex)) return null
    return { objectId, vertexIndex: value.vertexIndex, kind: MESH_VERTEX_SUB_SELECTION }
  }
  if (kind === MESH_EDGE_SUB_SELECTION) {
    const edgeIndex = isNonNegativeInteger(value.edgeIndex) ? value.edgeIndex : undefined
    const vertexA = isNonNegativeInteger(value.vertexA) ? value.vertexA : undefined
    const vertexB = isNonNegativeInteger(value.vertexB) ? value.vertexB : undefined
    // 边至少要能定位：没有 edgeIndex 就必须有端点；只有一端也不能算一条边。
    if (edgeIndex === undefined && (vertexA === undefined || vertexB === undefined)) {
      return null
    }
    const normalized = { objectId, kind: MESH_EDGE_SUB_SELECTION }
    if (edgeIndex !== undefined) normalized.edgeIndex = edgeIndex
    if (vertexA !== undefined && vertexB !== undefined) {
      normalized.vertexA = vertexA
      normalized.vertexB = vertexB
    }
    return normalized
  }
  if (kind === POLY_FACE_SUB_SELECTION) {
    if (!isNonNegativeInteger(value.faceIndex)) return null
    return { objectId, faceIndex: value.faceIndex, kind: POLY_FACE_SUB_SELECTION }
  }
  if (kind === POLY_EDGE_SUB_SELECTION) {
    if (!isNonNegativeInteger(value.edgeIndex)) return null
    return { objectId, edgeIndex: value.edgeIndex, kind: POLY_EDGE_SUB_SELECTION }
  }
  if (kind !== MESH_FACE_SUB_SELECTION) return null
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

/** 规范化一组子选择：丢弃非法项、按选择键去重、保持首次出现顺序。 */
export function normalizeSubSelectionList(value) {
  if (!Array.isArray(value)) return []
  const result = []
  const seen = new Set()
  for (const entry of value) {
    const normalized = normalizeSubSelection(entry)
    if (normalized === null) continue
    const key = subSelectionKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
  }
  return result
}

/** 选择键（多选去重/同面取消用）：kind + 对象 + 该 kind 的身份。 */
export function subSelectionKey(selection) {
  const normalized = normalizeSubSelection(selection)
  if (normalized === null) return ''
  if (normalized.kind === MESH_VERTEX_SUB_SELECTION) {
    return `${normalized.objectId}|vertex|${normalized.vertexIndex}`
  }
  if (normalized.kind === MESH_EDGE_SUB_SELECTION) {
    if (Number.isInteger(normalized.edgeIndex)) {
      return `${normalized.objectId}|edge|${normalized.edgeIndex}`
    }
    const low = Math.min(normalized.vertexA, normalized.vertexB)
    const high = Math.max(normalized.vertexA, normalized.vertexB)
    return `${normalized.objectId}|edge|${low}-${high}`
  }
  if (normalized.kind === POLY_FACE_SUB_SELECTION) {
    return `${normalized.objectId}|polyface|${normalized.faceIndex}`
  }
  if (normalized.kind === POLY_EDGE_SUB_SELECTION) {
    return `${normalized.objectId}|polyedge|${normalized.edgeIndex}`
  }
  return `${normalized.objectId}|face|${normalized.faceIndex}`
}

/** 两个子选择是否指向同一子对象。 */
export function sameSubSelection(a, b) {
  const left = normalizeSubSelection(a)
  const right = normalizeSubSelection(b)
  if (left === null || right === null) return false
  return subSelectionKey(left) === subSelectionKey(right)
}

/** 状态栏/面板文案：「子对象：ms-1 面 12」；无选择时「子对象：无」。 */
export function subSelectionLabel(selection) {
  const normalized = normalizeSubSelection(selection)
  if (normalized === null) return t('cad3d.model.sub-object-none')
  if (normalized.kind === MESH_VERTEX_SUB_SELECTION) {
    return t('cad3d.model.sub-object-p0-vertex-p1', { p0: normalized.objectId, p1: normalized.vertexIndex })
  }
  if (normalized.kind === MESH_EDGE_SUB_SELECTION) {
    const identity =
      Number.isInteger(normalized.edgeIndex) && normalized.vertexA !== undefined
        ? `${normalized.edgeIndex}（${normalized.vertexA}-${normalized.vertexB}）`
        : Number.isInteger(normalized.edgeIndex)
          ? String(normalized.edgeIndex)
          : `${normalized.vertexA}-${normalized.vertexB}`
    return t('cad3d.model.sub-object-p0-edge-p1', { p0: normalized.objectId, p1: identity })
  }
  if (normalized.kind === POLY_FACE_SUB_SELECTION) {
    return t('cad3d.model.sub-object-p0-face-p1', { p0: normalized.objectId, p1: normalized.faceIndex })
  }
  if (normalized.kind === POLY_EDGE_SUB_SELECTION) {
    return t('cad3d.model.sub-object-p0-edge-p1', { p0: normalized.objectId, p1: normalized.edgeIndex })
  }
  return t('cad3d.model.sub-object-p0-face-p1', { p0: normalized.objectId, p1: normalized.faceIndex })
}

/** 多选文案：同对象同类给「ms-1 顶点 3 个」，混合给「3 个（顶点 2、边 1）」。 */
function formatSelectionList(selections) {
  const list = normalizeSubSelectionList(selections)
  if (list.length === 0) return ''
  if (list.length === 1) return subSelectionLabel(list[0])
  const counts = new Map()
  for (const selection of list) {
    const mode = meshSubModeOfKind(selection.kind)
    counts.set(mode, (counts.get(mode) ?? 0) + 1)
  }
  const sameObject = list.every((selection) => selection.objectId === list[0].objectId)
  const prefix = sameObject ? `${list[0].objectId} ` : ''
  if (counts.size === 1) {
    const [mode, count] = [...counts.entries()][0]
    return t('cad3d.model.sub-object-p0-p1-p2-items', { p0: prefix, p1: MESH_SUB_MODE_LABELS[mode], p2: count })
  }
  const detail = [...counts.entries()]
    .map(([mode, count]) => `${MESH_SUB_MODE_LABELS[mode]} ${count}`)
    .join('、')
  return t('cad3d.model.sub-object-p0-p1-items-p2', { p0: prefix, p1: list.length, p2: detail })
}

/**
 * 子对象状态总览：`{mode, subMode?, selection?, selections?}` → 状态栏文案。
 *
 * - 模式关：「子对象：关」（此时残留的子选择不应该显示）；
 * - 模式开、没有子选择：有 `subMode` 时显示「子对象：顶点 0 个」，旧形状
 *   （没有 `subMode`）保持 P200 的「子对象：开」；
 * - 已选：单个与 `subSelectionLabel` 相同；多个带数量。
 */
export function formatSubSelectionState(state) {
  if (state?.mode !== true) return t('cad3d.model.sub-object-off')
  const list =
    Array.isArray(state?.selections) && state.selections.length > 0
      ? normalizeSubSelectionList(state.selections)
      : normalizeSubSelectionList(state?.selection === undefined ? [] : [state.selection])
  if (list.length > 0) return formatSelectionList(list)
  const subMode = normalizeSubMode(state?.subMode)
  return subMode === null ? t('cad3d.model.sub-object-on') : t('cad3d.model.sub-object-p0-0-items', { p0: MESH_SUB_MODE_LABELS[subMode] })
}

/**
 * 给 M1 Weld/清理预留的只读入口：把当前子选择按对象整理成索引。
 *
 * 输出形状刻意保持“纯数据 + 可继续扩展”：
 *   `{ok:true, count, objectIds, vertices, edges, faces, byObject}`
 *  - `vertices`: `[{objectId, vertexIndex}]`
 *  - `edges`: `[{objectId, edgeIndex?, vertexA?, vertexB?}]`
 *  - `faces`: `[{objectId, faceIndex, triangleIndex}]`
 *  - `byObject`: `[{objectId, vertexIndices, edgeIndices, triangleIndices}]`
 *
 * 后续 Weld 会话可以直接把 `byObject` 传给内核；本文件只负责“选择 → 索引”，
 * 不判断哪些顶点能焊、也不修改文档。
 */
export function collectMeshEditTarget(selections) {
  const list = normalizeSubSelectionList(selections)
  const byObject = new Map()
  const vertices = []
  const edges = []
  const faces = []
  for (const selection of list) {
    let record = byObject.get(selection.objectId)
    if (record === undefined) {
      record = {
        objectId: selection.objectId,
        vertexIndices: [],
        edgeIndices: [],
        triangleIndices: [],
      }
      byObject.set(selection.objectId, record)
    }
    if (selection.kind === MESH_VERTEX_SUB_SELECTION) {
      record.vertexIndices.push(selection.vertexIndex)
      vertices.push({ objectId: selection.objectId, vertexIndex: selection.vertexIndex })
    } else if (selection.kind === MESH_EDGE_SUB_SELECTION) {
      if (Number.isInteger(selection.edgeIndex)) record.edgeIndices.push(selection.edgeIndex)
      const edge = { objectId: selection.objectId }
      if (Number.isInteger(selection.edgeIndex)) edge.edgeIndex = selection.edgeIndex
      if (selection.vertexA !== undefined) {
        edge.vertexA = selection.vertexA
        edge.vertexB = selection.vertexB
      }
      edges.push(edge)
    } else if (selection.kind === MESH_FACE_SUB_SELECTION) {
      record.triangleIndices.push(selection.triangleIndex)
      faces.push({
        objectId: selection.objectId,
        faceIndex: selection.faceIndex,
        triangleIndex: selection.triangleIndex,
      })
    }
    // 多重曲面子对象（poly-face/poly-edge）不是网格编辑输入：跳过，不塞进
    // 顶点/边/三角索引（否则 M1 Weld 会把 B-Rep 面号当三角形序号用）。
  }
  return {
    ok: true,
    count: list.length,
    objectIds: [...byObject.keys()],
    vertices,
    edges,
    faces,
    byObject: [...byObject.values()],
  }
}

/**
 * 子对象选择状态机（客户端临时状态，不进文档、不入 undo）。
 *
 * P240 起支持顶点/边/面三档与多选：
 *  - 无修饰点击：选中该子对象；点已选中的唯一子对象 = 取消（P200 语义保留）；
 *  - Ctrl/⌘：切换该子对象是否在集合里；
 *  - Shift：只加不减；
 *  - 框选：`setSelections` 替换、`addSelections` 追加（Ctrl/Shift）。
 *
 * 命令层与视口共享这一份状态：切换模式/换档清空子选择，Esc 清空；所有变更都走
 * subscribe，状态栏、面板与视口高亮因此天然同步。
 *
 * @param {{mode?:boolean, subMode?:string, selection?:object|null,
 *   selections?:object[]}} [options]
 */
export function createSubSelection(options = {}) {
  let mode = options.mode === true
  let subMode = normalizeSubMode(options.subMode) ?? 'face'
  let selections = normalizeSubSelectionList(
    Array.isArray(options.selections)
      ? options.selections
      : options.selection === undefined || options.selection === null
        ? []
        : [options.selection],
  )
  if (selections.length > 0) {
    subMode = meshSubModeOfKind(selections[selections.length - 1].kind) ?? subMode
  }
  const listeners = new Set()

  function primarySelection() {
    return selections.length === 0 ? null : { ...selections[selections.length - 1] }
  }

  /** 旧口径快照：`{mode, selection, text}`（P200 测试/命令继续可用）。 */
  function legacySnapshot() {
    return {
      mode,
      selection: primarySelection(),
      text: formatSubSelectionState({ mode, subMode, selections }),
    }
  }

  /** P240 扩展快照：多选 + 模式 + 数量。 */
  function snapshot() {
    const counts = { vertex: 0, edge: 0, face: 0 }
    for (const selection of selections) {
      const kindMode = meshSubModeOfKind(selection.kind)
      if (kindMode !== null) counts[kindMode] += 1
    }
    return {
      mode,
      subMode,
      selection: primarySelection(),
      selections: selections.map((selection) => ({ ...selection })),
      count: selections.length,
      counts,
      text: formatSubSelectionState({ mode, subMode, selections }),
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

  function sameList(next) {
    if (next.length !== selections.length) return false
    return next.every((selection, index) => sameSubSelection(selection, selections[index]))
  }

  function setMode(on) {
    const next = on === true
    if (next === mode) return snapshot()
    mode = next
    // 关模式必须同时清空子选择：否则状态栏关着、视口还亮着一片子对象。
    if (!mode) selections = []
    emit()
    return snapshot()
  }

  function toggleMode() {
    return setMode(!mode)
  }

  function setSubMode(next) {
    const normalized = normalizeSubMode(next)
    if (normalized === null || normalized === subMode) return snapshot()
    subMode = normalized
    // 换档会改变“点一下选什么”，旧选择保留会同时亮三种颜色；清空最不意外。
    if (selections.length > 0) selections = []
    emit()
    return snapshot()
  }

  function set(next) {
    const normalized = normalizeSubSelection(next)
    const list = normalized === null ? [] : [normalized]
    if (sameList(list)) return snapshot()
    selections = list
    if (normalized !== null) {
      subMode = meshSubModeOfKind(normalized.kind) ?? subMode
    }
    emit()
    return snapshot()
  }

  /**
   * P200 兼容入口：点同一面取消、点新面替换。
   *
   * @returns {object} 扩展快照 + `toggledOff`
   */
  function applyFace(next) {
    const normalized = normalizeSubSelection(next)
    // P200 兼容：这个入口的返回值保持旧文案（未选面时「子对象：开」），
    // 新 UI 用 `snapshot()` 的「面 0 个」；两者共存但不互相污染。
    const legacyText = () =>
      formatSubSelectionState({ mode, selection: primarySelection() })
    if (normalized === null) {
      return { ...snapshot(), text: legacyText(), toggledOff: false }
    }
    if (selections.length === 1 && sameSubSelection(selections[0], normalized)) {
      selections = []
      emit()
      return { ...snapshot(), text: legacyText(), toggledOff: true }
    }
    selections = [normalized]
    subMode = meshSubModeOfKind(normalized.kind) ?? subMode
    emit()
    return { ...snapshot(), text: legacyText(), toggledOff: false }
  }

  /**
   * 单击一个子对象。
   *
   * @param {object} next 子选择
   * @param {{additive?:boolean, append?:boolean}} [modifiers] Ctrl/⌘ = 切换，
   *   Shift = 只加
   * @returns {object} 扩展快照 + `{toggledOff, added}`
   */
  function applySubSelection(next, modifiers = {}) {
    const normalized = normalizeSubSelection(next)
    if (normalized === null) return { ...snapshot(), toggledOff: false, added: false }
    const key = subSelectionKey(normalized)
    const exists = selections.some((selection) => subSelectionKey(selection) === key)
    const additive = modifiers.additive === true
    const append = modifiers.append === true
    if (exists) {
      // Ctrl/⌘ = 切换；无修饰点唯一已选项 = P200 的“再点同一面取消”；
      // Shift = 只加不减，命中已选项保持不动。
      if (additive || (selections.length === 1 && !append)) {
        selections = selections.filter((selection) => subSelectionKey(selection) !== key)
        emit()
        return { ...snapshot(), toggledOff: true, added: false }
      }
      if (append) return { ...snapshot(), toggledOff: false, added: false }
      selections = [normalized]
      emit()
      return { ...snapshot(), toggledOff: false, added: false }
    }
    if (additive || append) {
      selections = [...selections, normalized]
    } else {
      selections = [normalized]
    }
    subMode = meshSubModeOfKind(normalized.kind) ?? subMode
    emit()
    return { ...snapshot(), toggledOff: false, added: true }
  }

  /** 框选替换/追加（视口给出规范化前的候选，这里统一去重）。 */
  function setSelections(next, options = {}) {
    const list = normalizeSubSelectionList(next)
    let combined = list
    if (options.append === true || options.additive === true) {
      const merged = [...selections]
      const keys = new Set(merged.map((selection) => subSelectionKey(selection)))
      for (const selection of list) {
        const key = subSelectionKey(selection)
        if (keys.has(key)) continue
        keys.add(key)
        merged.push(selection)
      }
      combined = merged
    }
    if (sameList(combined)) return snapshot()
    selections = combined
    if (combined.length > 0) {
      subMode = meshSubModeOfKind(combined[combined.length - 1].kind) ?? subMode
    }
    emit()
    return snapshot()
  }

  function addSelections(next) {
    return setSelections(next, { append: true })
  }

  function removeSelections(next) {
    const keys = new Set(
      normalizeSubSelectionList(next).map((selection) => subSelectionKey(selection)),
    )
    if (keys.size === 0) return snapshot()
    const remaining = selections.filter((selection) => !keys.has(subSelectionKey(selection)))
    if (remaining.length === selections.length) return snapshot()
    selections = remaining
    emit()
    return snapshot()
  }

  function clearSelection() {
    if (selections.length === 0) return snapshot()
    selections = []
    emit()
    return snapshot()
  }

  /** Esc/关模式/换文档：模式与子选择一起清掉。 */
  function reset() {
    if (!mode && selections.length === 0) return snapshot()
    mode = false
    selections = []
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
    /** 旧口径快照（P200 兼容）。 */
    get: legacySnapshot,
    /** P240 扩展快照（多选/模式/数量）。 */
    snapshot,
    setMode,
    toggleMode,
    setSubMode,
    getSubMode: () => subMode,
    set,
    applyFace,
    applySubSelection,
    setSelections,
    addSelections,
    removeSelections,
    clearSelection,
    reset,
    subscribe,
  }
}
