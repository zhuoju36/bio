/**
 * 文档级 NURBS 曲面（P293）**客户端纯逻辑层**：默认控制网、字段生成、极点选择、
 * 极点移动补丁、原生 spec 与摘要。
 *
 * 分工与边界：
 *  - 本文件不 import three、不碰 DOM、不发请求；极点的选中/移动/框选都是纯函数，
 *    可以在 Node 里直接断言（视口/命令层只负责把指针事件翻译成这些调用）；
 *  - **文档是唯一事实来源**：曲面对象（`kind:'nurbs-surface'`）保存极点网格 +
 *    权 + 节点 + 闭合标志；显示与重建交给 native sidecar（wasm 曲面内核没有
 *    B 样条构造入口，能力表 `surfaceControlNet: false`）；
 *  - 节点向量固定为 clamped 均匀（与 native `createBsplineSurface` 一致）：
 *    任意节点向量/节点插入/删除明确不在本期范围，服务端校验器也会拒绝；
 *  - 失败一律返回 `{ok:false, message}` 或 null，绝不返回"猜出来的"几何。
 *
 * 坐标口径：极点 `[x,y,z]`（米），`poles[u][v]`：u 是行（U 方向），v 是列
 * （V 方向），与 `Geom_BSplineSurface` / native 请求体同序。
 */

import { clampedUniformKnots, NURBS_UI_MAX_DEGREE } from './geo-nurbs.js'

/** 文档对象 kind（与 `bio-geo` 的 `GeoNurbsSurfaceDef.kind` 一致）。 */
export const NURBS_SURFACE_KIND = 'nurbs-surface'

/** 文档级 NURBS 曲面的命令 id（功能区/命令栏/验收共用）。 */
export const NURBS_SURFACE_COMMAND_IDS = Object.freeze({
  /** 创建：默认 3×3 控制网（4 m × 2 m、双 2 度），一条 undo。 */
  create: 'cad3d.surface.nurbs',
  /** 控制点编辑：选中 1 张 NURBS 曲面 → 显示极点网、拖极点写文档（一条 undo）。 */
  edit: 'cad3d.surface.control-pole-edit',
})

/** 新建时的默认次数上限：三次以上自由曲面在 CAD 里少见，且与内核 1..25 留空间。 */
export const NURBS_SURFACE_MAX_UI_DEGREE = NURBS_UI_MAX_DEGREE

/** 极点网格上限（与 native sidecar 的 64×64 一致）。 */
export const NURBS_SURFACE_MAX_POLES = 64

/**
 * 默认控制网：3×3 极点、4 m × 2 m、z=0 平面。
 *
 * 选平面默认值是为了"创建后能立刻看见"：双 2 度的 3×3 控制网精确张成这张平面，
 * 用户随后拖极点就得到非平面曲面；不需要先画四条边界曲线。
 */
export const DEFAULT_NURBS_SURFACE_POLES = Object.freeze([
  [[-2, -1, 0], [0, -1, 0], [2, -1, 0]],
  [[-2, 0, 0], [0, 0, 0], [2, 0, 0]],
  [[-2, 1, 0], [0, 1, 0], [2, 1, 0]],
])

/** 默认次数（极点 ≥3 时）：与默认 3×3 控制网匹配。 */
export const NURBS_SURFACE_DEFAULT_DEGREE = 2

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => isFiniteNumber(entry))
  )
}

function cloneVec(point) {
  return [point[0], point[1], point[2]]
}

function cloneGrid(grid) {
  return grid.map((row) => row.map(cloneVec))
}

function samePoint(a, b, tolerance = 1e-9) {
  return (
    Math.abs(a[0] - b[0]) <= tolerance &&
    Math.abs(a[1] - b[1]) <= tolerance &&
    Math.abs(a[2] - b[2]) <= tolerance
  )
}

/** 对象是否是文档级 NURBS 曲面（坏文档不抛异常）。 */
export function isNurbsSurfaceObject(object) {
  return isRecord(object) && object.kind === NURBS_SURFACE_KIND
}

/** 极点网格是否为矩形（行数、每行列数一致；返回 `{rows, columns}` 或 null）。 */
export function poleGridShape(poles) {
  if (!Array.isArray(poles) || poles.length === 0) return null
  const rows = poles.length
  const first = poles[0]
  if (!Array.isArray(first)) return null
  const columns = first.length
  if (columns === 0) return null
  for (const row of poles) {
    if (!Array.isArray(row) || row.length !== columns) return null
  }
  return { rows, columns }
}

/**
 * 极点网格校验（纯形状/有限数）：返回可读原因或 null。
 *
 * 与 `buildNurbsSurfaceFields` 分开是为了让"读取已有对象"的路径（面板/显示）
 * 也能复用同一份判断，而不需要重新生成节点。
 */
export function poleGridProblem(poles) {
  const shape = poleGridShape(poles)
  if (shape === null) {
    return '极点必须是矩形网格（poles[u][v]；至少 1 行 1 列）'
  }
  if (shape.rows < 2 || shape.columns < 2) {
    return `极点网格至少 2 行 × 2 列（当前 ${shape.rows} × ${shape.columns}）`
  }
  if (shape.rows > NURBS_SURFACE_MAX_POLES || shape.columns > NURBS_SURFACE_MAX_POLES) {
    return `极点网格不能超过 ${NURBS_SURFACE_MAX_POLES} × ${NURBS_SURFACE_MAX_POLES}（当前 ${shape.rows} × ${shape.columns}）`
  }
  for (let u = 0; u < poles.length; u += 1) {
    const row = poles[u]
    for (let v = 0; v < row.length; v += 1) {
      if (!isVec3(row[v])) return `极点 poles[${u}][${v}] 必须是三个有限数字`
    }
  }
  return null
}

/** 权值网格校验：形状与极点一致、全部正有限数；返回原因或 null。 */
export function weightGridProblem(weights, shape) {
  if (weights === undefined) return null
  if (!Array.isArray(weights) || weights.length !== shape.rows) {
    return `weights 行数必须等于极点行数（${shape.rows}）`
  }
  for (let u = 0; u < weights.length; u += 1) {
    const row = weights[u]
    if (!Array.isArray(row) || row.length !== shape.columns) {
      return `weights[${u}] 列数必须等于极点列数（${shape.columns}）`
    }
    for (let v = 0; v < row.length; v += 1) {
      const weight = row[v]
      if (!isFiniteNumber(weight) || !(weight > 0)) {
        return `weights[${u}][${v}] 必须是正有限数`
      }
    }
  }
  return null
}

/**
 * 极点网格 + 次数 + 权 → 文档字段（clamped 均匀节点）。
 *
 * 这是"创建 NURBS 曲面"的唯一组装入口：命令、AI 工具、对话框都从这里取字段，
 * 保证 knots/mults 与极点数量/次数永远一致（手写节点向量是最容易漂移的地方）。
 */
export function buildNurbsSurfaceFields(input) {
  const poles = input?.poles
  const problem = poleGridProblem(poles)
  if (problem !== null) return { ok: false, message: problem }
  const shape = poleGridShape(poles)
  const degreeU = input?.degreeU
  const degreeV = input?.degreeV
  if (!Number.isInteger(degreeU) || degreeU < 1 || degreeU > NURBS_SURFACE_MAX_UI_DEGREE) {
    return {
      ok: false,
      message: `degreeU 必须是 1..${NURBS_SURFACE_MAX_UI_DEGREE} 的整数（当前 ${String(degreeU)}）`,
    }
  }
  if (!Number.isInteger(degreeV) || degreeV < 1 || degreeV > NURBS_SURFACE_MAX_UI_DEGREE) {
    return {
      ok: false,
      message: `degreeV 必须是 1..${NURBS_SURFACE_MAX_UI_DEGREE} 的整数（当前 ${String(degreeV)}）`,
    }
  }
  if (shape.rows < degreeU + 1) {
    return {
      ok: false,
      message: `degreeU=${degreeU} 要求至少 ${degreeU + 1} 行极点（当前 ${shape.rows} 行）`,
    }
  }
  if (shape.columns < degreeV + 1) {
    return {
      ok: false,
      message: `degreeV=${degreeV} 要求至少 ${degreeV + 1} 列极点（当前 ${shape.columns} 列）`,
    }
  }
  const weights = input?.weights
  const weightProblem = weightGridProblem(weights, shape)
  if (weightProblem !== null) return { ok: false, message: weightProblem }
  const closedU = input?.closedU === true
  const closedV = input?.closedV === true
  if (closedU) {
    for (let v = 0; v < shape.columns; v += 1) {
      if (!samePoint(poles[0][v], poles[shape.rows - 1][v])) {
        return {
          ok: false,
          message: `closedU=true 要求第 0 行与最后一行极点重合（poles[0][${v}] ≠ poles[${shape.rows - 1}][${v}]）`,
        }
      }
    }
  }
  if (closedV) {
    for (let u = 0; u < shape.rows; u += 1) {
      if (!samePoint(poles[u][0], poles[u][shape.columns - 1])) {
        return {
          ok: false,
          message: `closedV=true 要求第 0 列与最后一列极点重合（poles[${u}][0] ≠ poles[${u}][${shape.columns - 1}]）`,
        }
      }
    }
  }
  const uKnots = clampedUniformKnots(degreeU, shape.rows)
  const vKnots = clampedUniformKnots(degreeV, shape.columns)
  if (uKnots === null || vKnots === null) {
    return { ok: false, message: '极点数量与次数无法生成 clamped 均匀节点' }
  }
  const fields = {
    degreeU,
    degreeV,
    poles: cloneGrid(poles),
    knotsU: uKnots.knots,
    multiplicitiesU: uKnots.multiplicities,
    knotsV: vKnots.knots,
    multiplicitiesV: vKnots.multiplicities,
    closedU,
    closedV,
  }
  if (weights !== undefined) fields.weights = weights.map((row) => [...row])
  return { ok: true, fields }
}

/** 默认曲面的创建字段（命令「NURBS 曲面」用）。 */
export function buildDefaultNurbsSurfaceFields(poles = DEFAULT_NURBS_SURFACE_POLES) {
  return buildNurbsSurfaceFields({
    poles,
    degreeU: NURBS_SURFACE_DEFAULT_DEGREE,
    degreeV: NURBS_SURFACE_DEFAULT_DEGREE,
  })
}

/**
 * 文档对象 → native `createBsplineSurface` 请求体（只含 native 认识的字段）。
 *
 * 节点不在请求里：native 按极点数量/次数生成 clamped 均匀节点，而文档校验器
 * 要求文档中的 knots/mults 与它一致，因此两边几何完全相同。畸形对象返回 null
 * （调用方给可读错误，不拿默认控制网冒充）。
 */
export function nurbsSurfaceNativeSpec(object) {
  if (!isNurbsSurfaceObject(object)) return null
  if (poleGridProblem(object.poles) !== null) return null
  const shape = poleGridShape(object.poles)
  const degreeU = object.degreeU
  const degreeV = object.degreeV
  if (!Number.isInteger(degreeU) || degreeU < 1 || degreeU >= shape.rows) return null
  if (!Number.isInteger(degreeV) || degreeV < 1 || degreeV >= shape.columns) return null
  const spec = { poles: cloneGrid(object.poles), degreeU, degreeV }
  if (
    object.weights !== undefined &&
    weightGridProblem(object.weights, shape) === null
  ) {
    spec.weights = object.weights.map((row) => [...row])
  }
  return spec
}

/** 文档对象的极点网格（深拷贝；畸形返回 null）。 */
export function nurbsSurfacePoles(object) {
  if (!isNurbsSurfaceObject(object) || poleGridProblem(object.poles) !== null) return null
  return cloneGrid(object.poles)
}

/** 0 基极点的稳定 key（选择集/验收脚本共用）。 */
export function poleKey(u, v) {
  return `${u}:${v}`
}

/** 选择集规范化：只保留非负整数对、去重、按 u/v 排序（面板/视口一致）。 */
export function normalizePoleSelection(selection) {
  if (!Array.isArray(selection)) return []
  const seen = new Set()
  const entries = []
  for (const entry of selection) {
    if (!isRecord(entry)) continue
    const u = entry.u
    const v = entry.v
    if (!Number.isInteger(u) || u < 0 || !Number.isInteger(v) || v < 0) continue
    const key = poleKey(u, v)
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ u, v })
  }
  entries.sort((a, b) => (a.u === b.u ? a.v - b.v : a.u - b.u))
  return entries
}

/**
 * 点选一个极点。
 *
 * `mode`：
 *  - `replace`（默认）：只选这一个；
 *  - `add`（Shift/Ctrl 加选）：没有就加入，已有就移出（与常见 CAD 的加选一致）；
 *  - `remove`：从选择集移除。
 */
export function selectPole(selection, u, v, mode = 'replace') {
  if (!Number.isInteger(u) || u < 0 || !Number.isInteger(v) || v < 0) {
    return normalizePoleSelection(selection)
  }
  const current = normalizePoleSelection(selection)
  if (mode === 'remove') {
    return current.filter((entry) => !(entry.u === u && entry.v === v))
  }
  if (mode === 'add') {
    const exists = current.some((entry) => entry.u === u && entry.v === v)
    if (exists) return current.filter((entry) => !(entry.u === u && entry.v === v))
    return normalizePoleSelection([...current, { u, v }])
  }
  return [{ u, v }]
}

/**
 * 框选极点（窗口/交叉都按"屏幕点在矩形内"判定；点没有长度，交叉与窗口等价）。
 *
 * `entries` 形如 `[{u,v,screen:[x,y]}]`（视口 `controlNetMarkers()` 的同一口径）；
 * `rect` 是 `{start:{x,y}, end:{x,y}}` 的客户区坐标。屏幕为空/非有限的极点跳过，
 * 绝不用世界坐标猜。
 */
export function polesInRect(entries, rect, mode = 'window') {
  if (!Array.isArray(entries) || !isRecord(rect)) return []
  const start = isRecord(rect.start) ? rect.start : null
  const end = isRecord(rect.end) ? rect.end : null
  if (start === null || end === null) return []
  const x1 = Math.min(start.x, end.x)
  const x2 = Math.max(start.x, end.x)
  const y1 = Math.min(start.y, end.y)
  const y2 = Math.max(start.y, end.y)
  const hits = []
  for (const entry of entries) {
    if (!isRecord(entry) || !Array.isArray(entry.screen)) continue
    const [x, y] = entry.screen
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) continue
    if (x < x1 || x > x2 || y < y1 || y > y2) continue
    hits.push({ u: entry.u, v: entry.v, screen: [x, y] })
  }
  void mode
  // 保留 screen 便于调用方回写/高亮；排序与 normalizePoleSelection 同口径。
  hits.sort((a, b) => (a.u === b.u ? a.v - b.v : a.u - b.u))
  return hits
}

/**
 * 极点移动 → 完整新极点网格（整体替换补丁的输入）。
 *
 * 只允许移动到 0 基网格范围内；越界/非有限坐标返回 null（不猜 clamp，避免
 * "拖到界外却悄悄贴到边上"这种看不见的数据改动）。
 */
export function movedPoles(poles, moves) {
  const problem = poleGridProblem(poles)
  if (problem !== null) return null
  if (!Array.isArray(moves) || moves.length === 0) return null
  const shape = poleGridShape(poles)
  const next = cloneGrid(poles)
  for (const move of moves) {
    if (!isRecord(move)) return null
    const { u, v, position } = move
    if (!Number.isInteger(u) || u < 0 || u >= shape.rows) return null
    if (!Number.isInteger(v) || v < 0 || v >= shape.columns) return null
    if (!isVec3(position)) return null
    next[u][v] = cloneVec(position)
  }
  return next
}

/**
 * 同选多个极点沿同一 delta 平移 → 完整新极点网格。
 *
 * 拖拽预览/提交共用：视口只算一个 delta（主拖拽极点的位移），这里一次性平移
 * 全部选中极点，提交时仍然只是**一条 undo**。
 */
export function offsetPoles(poles, selection, delta) {
  const selectionList = normalizePoleSelection(selection)
  if (selectionList.length === 0) return null
  if (!isVec3(delta)) return null
  const shape = poleGridShape(poles)
  if (shape === null) return null
  const moves = []
  for (const entry of selectionList) {
    if (entry.u >= shape.rows || entry.v >= shape.columns) return null
    const current = poles[entry.u][entry.v]
    moves.push({
      u: entry.u,
      v: entry.v,
      position: [current[0] + delta[0], current[1] + delta[1], current[2] + delta[2]],
    })
  }
  return movedPoles(poles, moves)
}

/** 曲面摘要（面板/通知共用一份文案）。 */
export function nurbsSurfaceSummary(object) {
  if (!isNurbsSurfaceObject(object)) return '不是 NURBS 曲面。'
  const shape = poleGridShape(object.poles)
  if (shape === null) return `${String(object.id)}：极点网格损坏`
  const rational = Array.isArray(object.weights) && object.weights.length > 0
  const closed = []
  if (object.closedU === true) closed.push('U')
  if (object.closedV === true) closed.push('V')
  return (
    `${String(object.id)}：${shape.rows}×${shape.columns} 极点` +
    `（度 u=${String(object.degreeU)} / v=${String(object.degreeV)}），` +
    `${rational ? '有理' : '非有理'} B 样条` +
    (closed.length === 0 ? '，开放' : `，闭合 ${closed.join('/')}`)
  )
}

/** 极点选择摘要：`极点 (u,v)` / `3 个极点` / `未选`。 */
export function poleSelectionText(selection) {
  const entries = normalizePoleSelection(selection)
  if (entries.length === 0) return '未选极点'
  if (entries.length === 1) {
    const first = entries[0]
    return `极点 (${first.u}, ${first.v})`
  }
  return `${entries.length} 个极点`
}

/**
 * 控制点编辑能力原因：`null` = 可以编辑。
 *
 * 为什么依赖原生能力：输入是**文档**控制网，但显示/重建的面来自 native sidecar
 * （wasm 没有 B 样条构造入口）。没有 sidecar 时编辑只能改数据、看不到面，
 * 这不是"编辑"，所以命令禁用并显示原因。
 */
export function nurbsSurfaceEditReason(geoState, nativeStatus) {
  const state = geoState ?? {}
  if (state.loaded !== true) return '几何文档尚未加载。'
  if (state.busy === true) return '正在执行几何操作，请稍候。'
  const ids = Array.isArray(state.selectedIds)
    ? state.selectedIds
    : typeof state.selectedId === 'string'
      ? [state.selectedId]
      : []
  if (ids.length === 0) return '先选中 1 张 NURBS 曲面（控制网面），再进入控制点编辑。'
  if (ids.length > 1) {
    return `控制点编辑一次只处理 1 张曲面（当前选中 ${ids.length} 个对象）。`
  }
  const objects = Array.isArray(state.document?.objects) ? state.document.objects : []
  const object = objects.find((candidate) => candidate?.id === ids[0])
  if (object === undefined) return `选中的对象 ${String(ids[0])} 已不存在，请重新选择。`
  if (!isNurbsSurfaceObject(object)) {
    return `选中的对象 ${String(object.id)} 是 ${String(object.kind)}，不是 NURBS 曲面。`
  }
  if (poleGridProblem(object.poles) !== null) {
    return `曲面 ${String(object.id)} 的极点网格无效：${poleGridProblem(object.poles)}`
  }
  if (nurbsSurfaceNativeSpec(object) === null) {
    return `曲面 ${String(object.id)} 的次数/极点不自洽，无法送 native 重建。`
  }
  if (nativeStatus === null || nativeStatus === undefined) {
    return '正在读取原生曲面能力（首次查询可能启动 sidecar）…'
  }
  if (nativeStatus.available !== true) {
    const reason =
      typeof nativeStatus.reason === 'string' && nativeStatus.reason.trim() !== ''
        ? nativeStatus.reason.trim()
        : '原生曲面能力不可用（原因未知）。'
    return `原生控制网不可用：${reason}`
  }
  return null
}
