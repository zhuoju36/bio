/**
 * 轴线绘制纯状态机 + 文本坐标解析的单测（node --test，无 DOM、无 three）。
 *
 * 这里钉的是**决策点**：
 *
 *  - 三种命令的点序与完成条件（直线 2 点 / 多段线连续 + 闭合 / 圆弧 4 点）；
 *  - 取消、撤回、失败后保留已输入点（不写半条）；
 *  - 非法点（重合、半径 0、角度点与圆心重合）当场拒绝并给可操作原因；
 *  - 点 → `GeoCurveShape` 的字段名与角度口径；
 *  - 文本坐标：绝对 `x,y`/`x,y,z`、相对 `@dx,dy`、极坐标 `距离<角度`、直接距离。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AXIS_ARC_VARIANTS,
  AXIS_DRAW_MODES,
  AXIS_DRAW_STAGES,
  addAxisPoint,
  axisAzimuth,
  axisCurveFromPoints,
  axisDistance,
  axisDrawModeOf,
  axisDrawPreview,
  axisDrawStep,
  beginAxisDraw,
  cancelAxisDraw,
  closeAxisPolyline,
  createAxisDrawState,
  failAxisDraw,
  finishAxisDraw,
  isAxisDrawActive,
  isThreePointArc,
  normalizeAxisPoint,
  parseAxisAlignment,
  parseAxisKeyword,
  resolveAxisCommandId,
  threePointArcCurve,
  undoAxisPoint,
} from './axis-draw.js'

const close = (actual, expected, tolerance = 1e-9) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

const begin = (kind) => beginAxisDraw({ kind })

test('normalizeAxisPoint：只接受 3 个有限数', () => {
  assert.deepEqual(normalizeAxisPoint([1, 2, 3]), [1, 2, 3])
  for (const bad of [null, undefined, [], [1, 2], [1, 2, 3, 4], [1, 2, Number.NaN], ['1', 2, 3]]) {
    assert.equal(normalizeAxisPoint(bad), undefined, JSON.stringify(bad))
  }
})

test('axisDrawModeOf / resolveAxisCommandId：id 与别名都归一', () => {
  assert.equal(axisDrawModeOf('AX'), AXIS_DRAW_MODES.line)
  assert.equal(axisDrawModeOf('axis'), AXIS_DRAW_MODES.line)
  assert.equal(axisDrawModeOf('axp'), AXIS_DRAW_MODES.polyline)
  assert.equal(axisDrawModeOf('AXA'), AXIS_DRAW_MODES.arc)
  assert.equal(axisDrawModeOf('AXD'), null)
  assert.equal(axisDrawModeOf('nope'), null)

  assert.equal(resolveAxisCommandId('AX'), 'AX')
  assert.equal(resolveAxisCommandId('axis'), 'AX')
  assert.equal(resolveAxisCommandId('AXP'), 'AXP')
  assert.equal(resolveAxisCommandId('axarc'), 'AXA')
  assert.equal(resolveAxisCommandId('axdelete'), 'AXD')
  assert.equal(resolveAxisCommandId('axlist'), 'AXLS')
  assert.equal(resolveAxisCommandId('nope'), null)
})

test('beginAxisDraw：未知 kind 返回空闲态 + 可读原因，不抛异常', () => {
  const state = begin('nope')
  assert.equal(state.mode, null)
  assert.equal(isAxisDrawActive(state), false)
  assert.match(state.error, /未知的轴线绘制类型/)
})

/* ─────────────────────────── 直线 ─────────────────────────── */

test('AX：第一点不提交，第二点提交一条 line', () => {
  const first = addAxisPoint(begin('AX'), [0, 0, 0])
  assert.equal(first.effect.type, 'add-point')
  assert.equal(first.state.points.length, 1)
  assert.equal(first.state.stage, AXIS_DRAW_STAGES.point)

  const second = addAxisPoint(first.state, [3, 0, 4])
  assert.equal(second.effect.type, 'commit')
  assert.deepEqual(second.effect.curve, {
    kind: 'line',
    start: [0, 0, 0],
    end: [3, 0, 4],
  })
  assert.equal(second.state.stage, AXIS_DRAW_STAGES.committing)
  assert.equal(second.state.points.length, 2)
})

test('AX：终点=起点拒绝，并保留已输入的起点', () => {
  const first = addAxisPoint(begin('AX'), [0, 0, 0])
  const second = addAxisPoint(first.state, [0, 0, 0])
  assert.equal(second.effect.type, 'reject')
  assert.match(second.effect.message, /终点与起点重合/)
  assert.deepEqual(second.state.points, [[0, 0, 0]], '拒绝时不能把坏点写进点序')
  assert.equal(second.state.stage, AXIS_DRAW_STAGES.point)
})

test('AX：未到两点按 Enter / finish 给出还缺什么', () => {
  const first = addAxisPoint(begin('AX'), [0, 0, 0])
  const finished = finishAxisDraw(first.state)
  assert.equal(finished.effect.type, 'reject')
  assert.match(finished.effect.message, /直线需要起点和终点/)
})

test('AX：取消清空点序', () => {
  const first = addAxisPoint(begin('AX'), [0, 0, 0])
  const cancelled = cancelAxisDraw(first.state)
  assert.equal(cancelled.effect.type, 'cancel')
  assert.equal(cancelled.state.mode, null)
  assert.deepEqual(cancelled.state.points, [])
})

/* ─────────────────────────── 多段线 ─────────────────────────── */

test('AXP：三点后 Enter 提交开放 polyline（vertices 字段）', () => {
  let state = begin('AXP')
  for (const point of [[0, 0, 0], [3, 0, 0], [3, 4, 0]]) {
    const step = addAxisPoint(state, point)
    state = step.state
    assert.equal(step.effect.type, 'add-point')
  }
  const finished = finishAxisDraw(state)
  assert.equal(finished.effect.type, 'commit')
  assert.deepEqual(finished.effect.curve, {
    kind: 'polyline',
    vertices: [[0, 0, 0], [3, 0, 0], [3, 4, 0]],
    closed: false,
  })
})

test('AXP：close 提交闭合 polyline；不足三点拒绝', () => {
  let state = begin('AXP')
  for (const point of [[0, 0, 0], [3, 0, 0], [3, 4, 0]]) {
    state = addAxisPoint(state, point).state
  }
  const closed = closeAxisPolyline(state)
  assert.equal(closed.effect.type, 'commit')
  assert.equal(closed.effect.curve.closed, true)
  assert.deepEqual(closed.effect.curve.vertices, [[0, 0, 0], [3, 0, 0], [3, 4, 0]])

  let two = begin('AXP')
  for (const point of [[0, 0, 0], [3, 0, 0]]) two = addAxisPoint(two, point).state
  const rejected = closeAxisPolyline(two)
  assert.equal(rejected.effect.type, 'reject')
  assert.match(rejected.effect.message, /至少需要三个点/)
  assert.equal(rejected.state.points.length, 2, '拒绝闭合不能丢点')
})

test('AXP：相邻点重合拒绝；撤回上一点回到前一步', () => {
  let state = begin('AXP')
  state = addAxisPoint(state, [0, 0, 0]).state
  state = addAxisPoint(state, [3, 0, 0]).state
  const duplicate = addAxisPoint(state, [3, 0, 0])
  assert.equal(duplicate.effect.type, 'reject')
  assert.match(duplicate.effect.message, /与上一点重合/)
  assert.equal(duplicate.state.points.length, 2)

  const undone = undoAxisPoint(state)
  assert.equal(undone.effect.type, 'undo-point')
  assert.equal(undone.state.points.length, 1)
  assert.deepEqual(undone.state.points, [[0, 0, 0]])
})

test('AXP：finish 少于两点拒绝', () => {
  const state = addAxisPoint(begin('AXP'), [0, 0, 0]).state
  const finished = finishAxisDraw(state)
  assert.equal(finished.effect.type, 'reject')
  assert.match(finished.effect.message, /至少需要两个点/)
})

/* ─────────────────────────── 圆弧 ─────────────────────────── */

test('AXA：圆心 → 半径 → 起始角 → 终止角，提交 arc（弧度 + 法向 +Z）', () => {
  let state = begin('AXA')
  const steps = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 0, 0],
    [0, 2, 0],
  ]
  const effects = []
  for (const point of steps) {
    const step = addAxisPoint(state, point)
    state = step.state
    effects.push(step.effect)
  }
  assert.equal(effects[3].type, 'commit')
  const curve = effects[3].curve
  assert.equal(curve.kind, 'arc')
  assert.deepEqual(curve.center, [0, 0, 0])
  assert.deepEqual(curve.normal, [0, 0, 1])
  close(curve.radius, 2)
  close(curve.startAngle, 0)
  close(curve.endAngle, Math.PI / 2)
})

test('AXA：半径 0 / 角度点与圆心重合都当场拒绝', () => {
  const center = addAxisPoint(begin('AXA'), [0, 0, 0]).state
  const zeroRadius = addAxisPoint(center, [0, 0, 0])
  assert.equal(zeroRadius.effect.type, 'reject')
  assert.match(zeroRadius.effect.message, /半径不能为 0/)
  assert.equal(zeroRadius.state.points.length, 1)

  const radius = addAxisPoint(center, [2, 0, 0]).state
  const startAtCenter = addAxisPoint(radius, [0, 0, 0])
  assert.equal(startAtCenter.effect.type, 'reject')
  assert.match(startAtCenter.effect.message, /起始角点不能与圆心重合/)

  const start = addAxisPoint(radius, [2, 0, 0]).state
  const endAtCenter = addAxisPoint(start, [0, 0, 0])
  assert.equal(endAtCenter.effect.type, 'reject')
  assert.match(endAtCenter.effect.message, /终止角点不能与圆心重合/)
})

test('AXA：撤回一点退回上一步；finish 未满四点拒绝', () => {
  let state = begin('AXA')
  state = addAxisPoint(state, [0, 0, 0]).state
  state = addAxisPoint(state, [2, 0, 0]).state
  assert.equal(state.stage, AXIS_DRAW_STAGES.startAngle)
  const undone = undoAxisPoint(state)
  assert.equal(undone.state.stage, AXIS_DRAW_STAGES.radius)
  assert.equal(undone.state.points.length, 1)

  const finished = finishAxisDraw(undone.state)
  assert.equal(finished.effect.type, 'reject')
  assert.match(finished.effect.message, /四个点/)
})

test('axisAzimuth：世界 XY 方位角归一到 [0,2π)', () => {
  close(axisAzimuth([0, 0, 0], [1, 0, 0]), 0)
  close(axisAzimuth([0, 0, 0], [0, 1, 0]), Math.PI / 2)
  close(axisAzimuth([0, 0, 0], [0, -1, 0]), (Math.PI * 3) / 2)
  // 像素反算的 -1e-9 角度归一到 0（否则文档里会出现 2π-ε）。
  close(axisAzimuth([0, 0, 0], [1, -1e-9, 0]), 0)
  assert.ok(Number.isNaN(axisAzimuth([0, 0, 0], [0, 0, 0])))
})

test('axisCurveFromPoints：点数不足返回 undefined', () => {
  assert.equal(axisCurveFromPoints(AXIS_DRAW_MODES.line, [[0, 0, 0]]), undefined)
  assert.equal(axisCurveFromPoints(AXIS_DRAW_MODES.polyline, []), undefined)
  assert.equal(axisCurveFromPoints(AXIS_DRAW_MODES.arc, [[0, 0, 0], [1, 0, 0]]), undefined)
})

/* ─────────────────────────── 失败保留点 / 预览 ─────────────────────────── */

test('failAxisDraw：写入失败保留点序并退回可重试阶段', () => {
  let state = begin('AX')
  state = addAxisPoint(state, [0, 0, 0]).state
  state = addAxisPoint(state, [3, 0, 0]).state
  assert.equal(state.stage, AXIS_DRAW_STAGES.committing)

  const failed = failAxisDraw(state, '服务端拒绝：axis-curve-invalid')
  assert.equal(failed.stage, AXIS_DRAW_STAGES.point)
  assert.deepEqual(failed.points, [[0, 0, 0], [3, 0, 0]], '失败后点序必须还在')
  assert.match(failed.error, /axis-curve-invalid/)

  const retried = finishAxisDraw(failed)
  assert.equal(retried.effect.type, 'commit')
  assert.deepEqual(retried.effect.curve, { kind: 'line', start: [0, 0, 0], end: [3, 0, 0] })
})

test('axisDrawPreview：直线/多段线给出去重点的 strip；圆弧给整圆 + 射线', () => {
  let state = begin('AX')
  state = addAxisPoint(state, [0, 0, 0]).state
  state = { ...state, cursor: [2, 0, 0] }
  const preview = axisDrawPreview(state)
  assert.deepEqual(preview.strip, [[0, 0, 0], [2, 0, 0]])

  let arc = begin('AXA')
  arc = addAxisPoint(arc, [0, 0, 0]).state
  arc = addAxisPoint(arc, [2, 0, 0]).state
  arc = { ...arc, cursor: [2, 0, 0] }
  const arcPreview = axisDrawPreview(arc)
  assert.equal(arcPreview.circle.length, 65)
  close(arcPreview.circle[0][0], 2)
  assert.equal(arcPreview.rays.length >= 1, true)
})

test('axisDrawStep：三种命令的步骤数', () => {
  assert.equal(axisDrawStep(begin('AX')).key, 'start')
  assert.equal(axisDrawStep(begin('AXP')).key, 'start')
  assert.equal(axisDrawStep(begin('AXA')).key, 'center')
})

/* ─────────────────────────── 文本坐标 ─────────────────────────── */

test('parseAxisAlignment：绝对 x,y / x,y,z（2 分量用上下文 z）', () => {
  assert.deepEqual(parseAxisAlignment('3,4'), {
    ok: true,
    kind: 'absolute',
    point: [3, 4, 0],
  })
  assert.deepEqual(parseAxisAlignment('3,4,5'), {
    ok: true,
    kind: 'absolute',
    point: [3, 4, 5],
  })
  assert.deepEqual(parseAxisAlignment('3, 4', { z: 2.5 }).point, [3, 4, 2.5])
  assert.deepEqual(parseAxisAlignment('3，4').point, [3, 4, 0], '全角逗号')
})

test('parseAxisAlignment：相对 @dx,dy 相对上一点', () => {
  const result = parseAxisAlignment('@2,-1', { from: [5, 5, 5] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.point, [7, 4, 5])
  assert.equal(result.kind, 'relative')
  assert.deepEqual(parseAxisAlignment('@1,2,3', { from: [0, 0, 0] }).point, [1, 2, 3])
})

test('parseAxisAlignment：极坐标 距离<角度（度，绕 +Z 逆时针）', () => {
  const result = parseAxisAlignment('2<90', { from: [0, 0, 0] })
  assert.equal(result.ok, true)
  close(result.point[0], 0)
  close(result.point[1], 2)
  close(result.point[2], 0)

  const negativeAngle = parseAxisAlignment('1<-90', { from: [0, 0, 0] })
  close(negativeAngle.point[0], 0)
  close(negativeAngle.point[1], -1)
})

test('parseAxisAlignment：直接距离需要方向；有方向时沿方向走', () => {
  const noDirection = parseAxisAlignment('3', { from: [0, 0, 0] })
  assert.equal(noDirection.ok, false)
  assert.match(noDirection.reason, /直接距离需要先移动鼠标确定方向/)

  const result = parseAxisAlignment('3', { from: [0, 0, 0], direction: [0, 0, 2] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.point, [0, 0, 3])
  assert.equal(result.kind, 'distance')
})

test('parseAxisAlignment：畸形 / 缺少起点的拒绝原因可操作', () => {
  assert.equal(parseAxisAlignment('').ok, false)
  assert.match(parseAxisAlignment('abc').reason, /无法识别/)
  assert.match(parseAxisAlignment('@1', {}).reason, /相对坐标格式/)
  assert.match(parseAxisAlignment('@1,2', {}).reason, /需要先有一个起点/)
  assert.match(parseAxisAlignment('2<', {}).reason, /极坐标格式/)
  assert.match(parseAxisAlignment('0<45', { from: [0, 0, 0] }).reason, /距离必须大于 0/)
  assert.match(parseAxisAlignment('1,2,3,4').reason, /绝对坐标格式/)
  assert.match(parseAxisAlignment('1,x').reason, /无法识别的数字/)
  assert.match(parseAxisAlignment('0', { from: [0, 0, 0], direction: [1, 0, 0] }).reason, /大于 0/)
})

test('parseAxisKeyword：中英文关键字，其它 null', () => {
  assert.equal(parseAxisKeyword('闭合'), 'close')
  assert.equal(parseAxisKeyword('c'), 'close')
  assert.equal(parseAxisKeyword('放弃上一点'), 'undo')
  assert.equal(parseAxisKeyword('undo'), 'undo')
  assert.equal(parseAxisKeyword('全部'), 'all')
  assert.equal(parseAxisKeyword('取消'), 'cancel')
  assert.equal(parseAxisKeyword('完成'), 'finish')
  assert.equal(parseAxisKeyword('3P'), 'three-point')
  assert.equal(parseAxisKeyword('三点弧'), 'three-point')
  assert.equal(parseAxisKeyword('x'), null)
})

/* ─────────────────────────── 三点弧 ─────────────────────────── */

test('threePointArcCurve：手算样例 (0,0),(1,1),(2,0) → 圆心 (1,0) r=1，且弧经过中间点', () => {
  const result = threePointArcCurve([
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ])
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  const { curve } = result
  close(curve.center[0], 1)
  close(curve.center[1], 0)
  close(curve.center[2], 0)
  close(curve.radius, 1)
  assert.deepEqual(curve.normal, [0, 0, 1])
  // 起止角是 {0, π}（180° / 0°）。顺/逆序取决于哪条互补弧能经过第二点：
  // bio-geo 的圆弧口径是"绕 +Z 逆时针"，所以这里断言角度集合而不是输入顺序。
  const angles = [curve.startAngle, curve.endAngle].sort((a, b) => a - b)
  close(angles[0], 0)
  close(angles[1], Math.PI)
  // 第二点确实在弧上：到圆的距离 0，且角度落在逆时针扫角内。
  const toCenter = [1 - curve.center[0], 1 - curve.center[1]]
  close(Math.hypot(toCenter[0], toCenter[1]), curve.radius)
  const middleAngle = axisAzimuth(curve.center, [1, 1, 0])
  const twoPi = Math.PI * 2
  const sweep = curve.endAngle - curve.startAngle <= 0
    ? (curve.endAngle - curve.startAngle) % twoPi + twoPi
    : (curve.endAngle - curve.startAngle) % twoPi
  const offset = (middleAngle - curve.startAngle) % twoPi
  const positiveOffset = offset < 0 ? offset + twoPi : offset
  assert.ok(positiveOffset > 0 && positiveOffset < sweep, `中间角 ${middleAngle} 应在扫角 (0,${sweep}) 内`)
})

test('threePointArcCurve：三点共线 / 重合 / Z 不同都拒绝，且给出中文原因', () => {
  const collinear = threePointArcCurve([
    [0, 0, 0],
    [1, 0, 0],
    [2, 0, 0],
  ])
  assert.equal(collinear.ok, false)
  if (!collinear.ok) assert.match(collinear.reason, /三点共线/)

  const repeated = threePointArcCurve([
    [0, 0, 0],
    [0, 0, 0],
    [2, 0, 0],
  ])
  assert.equal(repeated.ok, false)
  if (!repeated.ok) assert.match(repeated.reason, /不能重合/)

  const notCoplanar = threePointArcCurve([
    [0, 0, 0],
    [1, 1, 1],
    [2, 0, 0],
  ])
  assert.equal(notCoplanar.ok, false)
  if (!notCoplanar.ok) assert.match(notCoplanar.reason, /同一水平面/)
})

test('AXA 三点弧：起点 / 弧上一点 / 终点 → commit；共线当场拒绝且保留已收点', () => {
  let state = beginAxisDraw({ kind: 'AXA', variant: AXIS_ARC_VARIANTS.threePoint })
  assert.equal(isThreePointArc(state), true)
  assert.deepEqual(axisDrawStep(state), { key: 'start', step: 1 })

  let step = addAxisPoint(state, [0, 0, 0])
  assert.equal(step.effect.type, 'add-point')
  state = step.state
  assert.deepEqual(axisDrawStep(state), { key: 'second', step: 2 })

  step = addAxisPoint(state, [1, 1, 0])
  assert.equal(step.effect.type, 'add-point')
  state = step.state
  assert.deepEqual(axisDrawStep(state), { key: 'end', step: 3 })

  step = addAxisPoint(state, [2, 0, 0])
  assert.equal(step.effect.type, 'commit')
  assert.equal(step.effect.curve.kind, 'arc')
  close(step.effect.curve.center[0], 1)
  close(step.effect.curve.radius, 1)

  // 共线拒绝：第三点不写进点序，提示中文原因。
  let bad = beginAxisDraw({ kind: 'AXA', variant: AXIS_ARC_VARIANTS.threePoint })
  bad = addAxisPoint(bad, [0, 0, 0]).state
  bad = addAxisPoint(bad, [1, 0, 0]).state
  const rejected = addAxisPoint(bad, [2, 0, 0])
  assert.equal(rejected.effect.type, 'reject')
  assert.match(rejected.effect.message, /三点共线/)
  assert.deepEqual(rejected.state.points, [[0, 0, 0], [1, 0, 0]], '拒绝时保留已收点')
})

test('AXA 三点弧：撤回一点 / 取消 / finish 未满三点都可用', () => {
  let state = beginAxisDraw({ kind: 'AXA', variant: AXIS_ARC_VARIANTS.threePoint })
  state = addAxisPoint(state, [0, 0, 0]).state
  state = addAxisPoint(state, [1, 1, 0]).state
  const undone = undoAxisPoint(state)
  assert.equal(undone.effect.type, 'undo-point')
  assert.equal(undone.state.points.length, 1)
  assert.deepEqual(axisDrawStep(undone.state), { key: 'second', step: 2 })

  const finished = finishAxisDraw(undone.state)
  assert.equal(finished.effect.type, 'reject')
  assert.match(finished.effect.message, /三个点/)

  const cancelled = cancelAxisDraw(state)
  assert.equal(cancelled.effect.type, 'cancel')
  assert.deepEqual(cancelled.state.points, [])
})

test('AXA 三点弧：预览走折线（kind=axis-arc-three-point），不是整圆', () => {
  let state = beginAxisDraw({ kind: 'AXA', variant: AXIS_ARC_VARIANTS.threePoint })
  state = addAxisPoint(state, [0, 0, 0]).state
  state = { ...state, cursor: [1, 1, 0] }
  const preview = axisDrawPreview(state)
  assert.equal(preview.kind, 'axis-arc-three-point')
  assert.deepEqual(preview.strip, [[0, 0, 0], [1, 1, 0]])
})

test('axisCurveFromPoints：三点弧变体少于三点返回 undefined，三点齐给出 arc', () => {
  assert.equal(
    axisCurveFromPoints(AXIS_DRAW_MODES.arc, [[0, 0, 0], [1, 1, 0]], false, AXIS_ARC_VARIANTS.threePoint),
    undefined,
  )
  const curve = axisCurveFromPoints(
    AXIS_DRAW_MODES.arc,
    [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
    false,
    AXIS_ARC_VARIANTS.threePoint,
  )
  assert.equal(curve.kind, 'arc')
  close(axisDistance(curve.center, [1, 0, 0]), 0)
})

test('createAxisDrawState：空闲态每次返回新对象，互不共享', () => {
  const a = createAxisDrawState()
  const b = createAxisDrawState()
  a.points.push([0, 0, 0])
  assert.deepEqual(b.points, [])
  assert.equal(isAxisDrawActive(b), false)
})
