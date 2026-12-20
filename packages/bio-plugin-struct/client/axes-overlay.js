/**
 * 3D 视口**轴线叠加层**的纯逻辑（ADR-0070 M1；不 import three / DOM）。
 *
 * 服务端 `/api/struct/state` 的 `axesGeometry` 已经给出渲染用折线点
 * （`[{ id, visible, closed, points:[[x,y,z],…] }]`，每条 ≤256 点、按 id 升序）。
 * 本模块负责把那份数据变成 three 侧的**顶点 / 顶点色 / 线段**，以及
 * "点选/框选该选轴线还是构件"的判定。视口与单测共用同一份语义，避免
 * "画面画了、拾取不知道"或两处阈值漂移。
 *
 * ## 显隐语义（三层，取"与"）
 *
 *  1. **文档逐轴** `axes[].visible`（缺省 true；PATCH 写，占 undo）；
 *  2. **全局** `store.showAxes`（本地显示偏好，进 localStorage；不进文档 / undo）；
 *  3. **视图隐藏集合** `store.hiddenAxisIds`（「隐藏选中 / 显示上次隐藏 / 显示全部」
 *     三个视图命令写；瞬态视图状态，不进文档 / undo / localStorage）。
 *
 * 任一层为"不可见"就不画、也不参与拾取。三层各管各的语义，不互相写回：
 * 关全局开关不会改文档字段，视图隐藏也不会。
 *
 * ## 拾取口径
 *
 *  - **点选**：屏幕射线到轴线采样线段的最近距离与构件拾取**同一像素口径**
 *    （视口用 `wirePickThresholds().line`，6 px 折算到世界长度）；
 *    "最近者胜，同距时构件优先"由 {@link chooseAxisOrMember} 判定——轴线是
 *    定位参照，构件才是用户通常要点中的实体，等距时让构件赢，避免遮挡误选。
 *    距离口径为**沿射线到命中点**的距离（与内核 `nearestScreenSegment` 的
 *    `rayDistance` 一致），"近"就是"更靠近相机"。
 *  - **框选**：轴线采样线段任一段与窗口/交叉框相交就算命中；命中构件时
 *    **构件优先**（{@link chooseBoxSelection}）。轴线与构件 / 结点互斥选择，
 *    不允许一次框选把两类对象混进同一个集合。
 */

/** 轴线基础色（低饱和灰绿，与构件蓝 / 结点白区分）。线性 RGB。 */
export const AXIS_BASE_COLOR = Object.freeze([0.56, 0.62, 0.59])

/** 选中轴线高亮色（暖琥珀，与选中构件的青色胖线区分）。线性 RGB。 */
export const AXIS_SELECTED_COLOR = Object.freeze([1, 0.79, 0.36])

/**
 * "同距"的判定容差（米）。
 *
 * 轴线与构件在屏幕上重合时，两个 `rayDistance` 会有浮点级差异；1e-6 m 远小于
 * 任何建模精度，又足够把"真同距"收敛成同一个值。
 */
export const AXIS_TIE_EPSILON = 1e-6

/** 正整数 id 守卫（轴线 id 与文档同一约定）。 */
export function isAxisId(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function normalizeIdSet(values) {
  const result = new Set()
  if (values === null || values === undefined) return result
  if (typeof values !== 'object' || !(Symbol.iterator in values)) return result
  for (const value of values) {
    if (isAxisId(value)) result.add(value)
  }
  return result
}

function isFinitePoint(point) {
  return (
    Array.isArray(point) &&
    point.length >= 3 &&
    Number.isFinite(point[0]) &&
    Number.isFinite(point[1]) &&
    Number.isFinite(point[2])
  )
}

/**
 * 一条轴线在当前三层显隐下是否**画 / 可拾取**。
 *
 * @param {{id:number, visible?:boolean} | null | undefined} axis
 * @param {{showAxes?: boolean, hiddenAxisIds?: Iterable<number>}} [options]
 * @returns {boolean}
 */
export function isAxisVisible(axis, options = {}) {
  if (axis === null || typeof axis !== 'object' || !isAxisId(axis.id)) return false
  if (axis.visible === false) return false
  if (options !== null && options.showAxes === false) return false
  const hidden = normalizeIdSet(options?.hiddenAxisIds)
  return !hidden.has(axis.id)
}

/**
 * 把按 id 升序的采样转成"能画的轴线"（过滤坏数据与不可见项）。
 *
 * @param {readonly object[] | null | undefined} axesGeometry
 * @param {{showAxes?: boolean, hiddenAxisIds?: Iterable<number>}} [options]
 * @returns {object[]} 每条至少 2 个有限点
 */
export function visibleAxes(axesGeometry, options = {}) {
  if (!Array.isArray(axesGeometry)) return []
  const list = []
  for (const axis of axesGeometry) {
    if (!isAxisVisible(axis, options)) continue
    if (!Array.isArray(axis.points)) continue
    const points = axis.points.filter(isFinitePoint)
    if (points.length < 2) continue
    list.push({
      id: axis.id,
      closed: axis.closed === true,
      points,
    })
  }
  return list
}

/**
 * 一条轴线的线段对数：开放曲线 `n-1` 段，闭合曲线再补最后一段。
 *
 * @param {{points: readonly unknown[], closed?: boolean}} axis
 * @returns {number}
 */
export function axisSegmentCount(axis) {
  const points = Array.isArray(axis?.points) ? axis.points.length : 0
  if (points < 2) return 0
  return axis?.closed === true ? points : points - 1
}

/**
 * 生成 three 侧 `LineSegments` 的顶点与顶点色（一个批次画全部轴线）。
 *
 * 顶点色按"这条轴线是否被选中"写：选中琥珀、未选中低饱和灰绿。顶点色材质
 * 让选中高亮只需重写 attribute，不必为每条轴线建对象 / 换材质。
 *
 * @param {readonly object[] | null | undefined} axesGeometry
 * @param {{showAxes?: boolean, hiddenAxisIds?: Iterable<number>,
 *          selectedAxisIds?: Iterable<number>}} [options]
 * @returns {{positions: Float32Array, colors: Float32Array, segmentCount: number,
 *            drawnIds: number[], sampleCount: number, drawnSampleCount: number}}
 */
export function buildAxesGeometry(axesGeometry, options = {}) {
  const axes = visibleAxes(axesGeometry, options)
  const selected = normalizeIdSet(options?.selectedAxisIds)
  let segmentCount = 0
  let drawnSampleCount = 0
  for (const axis of axes) {
    segmentCount += axisSegmentCount(axis)
    drawnSampleCount += axis.points.length
  }
  const positions = new Float32Array(segmentCount * 6)
  const colors = new Float32Array(segmentCount * 6)
  let offset = 0
  const write = (axis, from, to) => {
    positions[offset] = from[0]
    positions[offset + 1] = from[1]
    positions[offset + 2] = from[2]
    positions[offset + 3] = to[0]
    positions[offset + 4] = to[1]
    positions[offset + 5] = to[2]
    const color = selected.has(axis.id) ? AXIS_SELECTED_COLOR : AXIS_BASE_COLOR
    for (let index = 0; index < 2; index += 1) {
      colors[offset + index * 3] = color[0]
      colors[offset + index * 3 + 1] = color[1]
      colors[offset + index * 3 + 2] = color[2]
    }
    offset += 6
  }
  for (const axis of axes) {
    for (let index = 0; index + 1 < axis.points.length; index += 1) {
      write(axis, axis.points[index], axis.points[index + 1])
    }
    if (axis.closed && axis.points.length > 2) {
      write(axis, axis.points[axis.points.length - 1], axis.points[0])
    }
  }
  return {
    positions,
    colors,
    segmentCount,
    drawnIds: axes.map((axis) => axis.id),
    drawnSampleCount,
    sampleCount: sampleCountOf(axesGeometry),
  }
}

/** 逐轴 `visible !== false` 的采样点总数（与全局开关 / 视图隐藏无关）。 */
export function sampleCountOf(axesGeometry) {
  if (!Array.isArray(axesGeometry)) return 0
  let total = 0
  for (const axis of axesGeometry) {
    if (axis === null || typeof axis !== 'object') continue
    if (axis.visible === false) continue
    if (!Array.isArray(axis.points)) continue
    total += axis.points.filter(isFinitePoint).length
  }
  return total
}

/**
 * 拾取用线段（世界坐标）：只包含当前可见的轴线。
 *
 * @param {readonly object[] | null | undefined} axesGeometry
 * @param {{showAxes?: boolean, hiddenAxisIds?: Iterable<number>}} [options]
 * @returns {{id:number, from:number[], to:number[]}[]}
 */
export function buildAxisPickSegments(axesGeometry, options = {}) {
  const segments = []
  for (const axis of visibleAxes(axesGeometry, options)) {
    for (let index = 0; index + 1 < axis.points.length; index += 1) {
      segments.push({ id: axis.id, from: axis.points[index], to: axis.points[index + 1] })
    }
    if (axis.closed && axis.points.length > 2) {
      segments.push({ id: axis.id, from: axis.points[axis.points.length - 1], to: axis.points[0] })
    }
  }
  return segments
}

/**
 * 框选用屏幕线段：`project` 是"世界点 → `[x,y]`（画布 CSS px）"。
 *
 * 与点选共用同一份采样与显隐过滤，所以"画出来的轴线"与"能框选的轴线"永远
 * 是同一集合。
 *
 * @param {readonly object[] | null | undefined} axesGeometry
 * @param {{showAxes?: boolean, hiddenAxisIds?: Iterable<number>}} [options]
 * @param {(point: readonly number[]) => number[] | null} project
 * @returns {{id:number, a:number[], b:number[]}[]}
 */
export function buildAxisScreenSegments(axesGeometry, options, project) {
  if (typeof project !== 'function') return []
  const segments = []
  for (const axis of visibleAxes(axesGeometry, options)) {
    // 相机背后 / 不可投影的点逐段跳过（整条轴线不因一个坏点消失）：
    // 点选索引由内核 `buildScreenSegmentIndex` 同样逐段投影、逐段跳过。
    const screens = axis.points.map((point) => {
      const screen = project(point)
      return Array.isArray(screen) && screen.length >= 2 ? screen : null
    })
    const push = (from, to) => {
      if (from === null || to === null) return
      segments.push({ id: axis.id, a: from, b: to })
    }
    for (let index = 0; index + 1 < screens.length; index += 1) {
      push(screens[index], screens[index + 1])
    }
    if (axis.closed && screens.length > 2) push(screens[screens.length - 1], screens[0])
  }
  return segments
}

function normalizeHit(hit) {
  if (hit === null || typeof hit !== 'object') return null
  if (!isAxisId(hit.id)) return null
  const distance = Number(hit.distance)
  return Number.isFinite(distance) && distance >= 0 ? { id: hit.id, distance } : null
}

/**
 * 点选判定：**最近者胜，同距时构件优先**。
 *
 * @param {{id:number, distance:number} | null | undefined} axisHit
 * @param {{id:number, distance:number} | null | undefined} memberHit
 * @param {{tieEpsilon?: number}} [options]
 * @returns {{kind:'axis'|'member', id:number} | null}
 */
export function chooseAxisOrMember(axisHit, memberHit, options = {}) {
  const axis = normalizeHit(axisHit)
  const member = normalizeHit(memberHit)
  if (axis === null) return member === null ? null : { kind: 'member', id: member.id }
  if (member === null) return { kind: 'axis', id: axis.id }
  const epsilon =
    Number.isFinite(options?.tieEpsilon) && options.tieEpsilon >= 0
      ? options.tieEpsilon
      : AXIS_TIE_EPSILON
  // 构件等距或更近 → 构件；轴线**严格更近**才赢。
  if (member.distance <= axis.distance + epsilon) return { kind: 'member', id: member.id }
  return { kind: 'axis', id: axis.id }
}

/**
 * 框选判定：命中构件时构件优先，否则选轴线。
 *
 * 为什么不做"两者都选"：轴线与构件 / 结点选择**互斥**（同一时刻只有一个
 * 主选中）。框选一个同时压过构件和轴线的矩形时，用户的目标几乎总是构件；
 * 轴线是参照线，不该把构件选择"挤掉"。要单独选轴线，把框放在没有构件的地方
 * （或先隐藏框架）。
 *
 * @param {{memberIds?: Iterable<number>, axisIds?: Iterable<number>}} picked
 * @returns {{kind:'member'|'axis'|'none', ids:number[]}}
 */
export function chooseBoxSelection(picked = {}) {
  const memberIds = [...normalizeIdSet(picked?.memberIds)]
  if (memberIds.length > 0) return { kind: 'member', ids: memberIds }
  const axisIds = [...normalizeIdSet(picked?.axisIds)]
  if (axisIds.length > 0) return { kind: 'axis', ids: axisIds }
  return { kind: 'none', ids: [] }
}

/**
 * 只读诊断快照（`window.__structAxes()` 的数据源）。
 *
 * 字段语义写死在这里，真机验收与视口共用：
 *  - `count`：文档里的轴线条数（**即使全局关闭 / 逐轴隐藏也照数**）；
 *  - `ids`：文档轴线 id（升序，与服务端快照一致）；
 *  - `selected`：当前选中的轴线 id；
 *  - `visible`：**全局开关**（`store.showAxes`）；逐轴显隐看 `visibleIds`；
 *  - `sampleCount`：逐轴 `visible !== false` 的采样点总数（全局关闭时不变，
 *    用于证明"叠加层数据在，只是没画"）；
 *  - `drawn` / `drawnIds` / `segmentCount`：真正进了 three 批次的数据。
 *
 * @param {readonly object[] | null | undefined} axesGeometry
 * @param {{showAxes?: boolean, hiddenAxisIds?: Iterable<number>,
 *          selectedAxisIds?: Iterable<number>}} [options]
 * @returns {object}
 */
export function summarizeAxesGeometry(axesGeometry, options = {}) {
  const list = Array.isArray(axesGeometry) ? axesGeometry : []
  const ids = list
    .map((axis) => (axis !== null && typeof axis === 'object' ? axis.id : undefined))
    .filter(isAxisId)
    .sort((left, right) => left - right)
  const hidden = normalizeIdSet(options?.hiddenAxisIds)
  const visibleIds = list
    .filter((axis) => axis !== null && typeof axis === 'object' && axis.visible !== false && isAxisId(axis.id))
    .map((axis) => axis.id)
    .sort((left, right) => left - right)
  const built = buildAxesGeometry(axesGeometry, options)
  return {
    count: ids.length,
    ids,
    selected: [...normalizeIdSet(options?.selectedAxisIds)],
    visible: options?.showAxes !== false,
    visibleIds,
    hiddenIds: [...hidden].sort((left, right) => left - right),
    sampleCount: built.sampleCount,
    drawn: built.segmentCount > 0,
    drawnIds: built.drawnIds,
    segmentCount: built.segmentCount,
    drawnSampleCount: built.drawnSampleCount,
  }
}
