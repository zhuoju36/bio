/**
 * P236 交互式绘制单元测试（Node，不加载 DOM / three）。
 *
 * 钉住纯逻辑（坐标文本、工作平面换算、payload、轴锁、提示）与会话状态机
 * （取点/撤点/结束/闭合/Esc 零写入/一条 create）的决策点；真机橡皮筋与
 * dock 提示由 `p236-acceptance.mjs` 验收。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DRAW_MIN_POINT_DISTANCE,
  buildDrawPayload,
  buildNurbsPayload,
  createGeoDrawController,
  drawPreviewShape,
  drawPromptText,
  formatDrawPoint,
  lockDrawAxis,
  parseDrawPoint,
} from '../geo-draw.js'
import { FRONT_CPLANE, WORLD_CPLANE } from '../geo-cplane.js'
import { createGeoDrawCommands } from '../geo-draw-commands.js'

function near(actual, expected, tolerance = 1e-9, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label} 期望 ${expected}，实际 ${actual}`,
  )
}

test('坐标解析：x,y,z 与 x,y（z 缺省 0）', () => {
  const three = parseDrawPoint('1.5,-2,3', { cplane: WORLD_CPLANE })
  assert.equal(three.ok, true)
  assert.deepEqual(three.point, [1.5, -2, 3])
  assert.equal(three.relative, false)

  const two = parseDrawPoint('4, 5', { cplane: WORLD_CPLANE })
  assert.equal(two.ok, true)
  assert.deepEqual(two.point, [4, 5, 0])
  assert.equal(two.relative, false)
})

test('坐标解析：@ 相对上一点，沿工作平面 X/Y/法向', () => {
  const world = parseDrawPoint('@2,3', {
    cplane: WORLD_CPLANE,
    lastPoint: [10, 10, 1],
  })
  assert.equal(world.ok, true)
  assert.deepEqual(world.point, [12, 13, 1])
  assert.equal(world.relative, true)

  // Front：X 轴=世界 X、Y 轴=世界 Z、法向=-Y；原点 [0,0,0]。
  const front = parseDrawPoint('@1,2,3', {
    cplane: FRONT_CPLANE,
    lastPoint: [0, 0, 0],
  })
  assert.equal(front.ok, true)
  near(front.point[0], 1, 1e-9, 'front x')
  near(front.point[1], -3, 1e-9, 'front y（沿法向 -Y）')
  near(front.point[2], 2, 1e-9, 'front z')
})

test('坐标解析：绝对坐标也在工作平面坐标里换算', () => {
  const front = parseDrawPoint('1,2', { cplane: FRONT_CPLANE })
  assert.equal(front.ok, true)
  near(front.point[0], 1, 1e-9, 'x')
  near(front.point[1], 0, 1e-9, 'y')
  near(front.point[2], 2, 1e-9, 'z')
})

test('坐标解析：畸形输入只报原因、不抛异常', () => {
  const cases = [
    ['', /请输入坐标/],
    ['@', /dx,dy/],
    ['1', /2–3 个数/],
    ['1,2,3,4', /2–3 个数/],
    ['a,2', /不是有效数字/],
    ['1,NaN', /不是有效数字/],
    ['@1,2', /没有上一点/],
  ]
  for (const [text, pattern] of cases) {
    const result = parseDrawPoint(text, { cplane: WORLD_CPLANE, lastPoint: null })
    assert.equal(result.ok, false, text)
    assert.match(result.message, pattern, text)
  }
})

test('payload：line/polyline 坐标直写；重合/闭合不足拦截', () => {
  const line = buildDrawPayload('line', [[0, 0, 0], [1, 2, 3]])
  assert.equal(line.ok, true)
  assert.deepEqual(line.payload, {
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [1, 2, 3] },
  })

  const open = buildDrawPayload('polyline', [[0, 0, 0], [1, 0, 0], [1, 1, 0]], false)
  assert.equal(open.ok, true)
  assert.deepEqual(open.payload, {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'polyline',
      vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0]],
      closed: false,
    },
  })

  const closed = buildDrawPayload('polyline', [[0, 0, 0], [1, 0, 0], [1, 1, 0]], true)
  assert.equal(closed.ok, true)
  assert.equal(closed.payload.primitive.closed, true)

  assert.equal(buildDrawPayload('line', [[0, 0, 0]]).ok, false)
  assert.equal(buildDrawPayload('line', [[0, 0, 0], [0, 0, 0]]).ok, false)
  assert.equal(buildDrawPayload('polyline', [[0, 0, 0]]).ok, false)
  const duplicate = buildDrawPayload('polyline', [[0, 0, 0], [0, 0, DRAW_MIN_POINT_DISTANCE / 10]])
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.message, /相邻两个点重合/)
  const shortClosed = buildDrawPayload('polyline', [[0, 0, 0], [1, 0, 0]], true)
  assert.equal(shortClosed.ok, false)
  assert.match(shortClosed.message, /至少需要 3 个点/)
  assert.equal(buildDrawPayload('curve', [], false).ok, false)
})

test('轴锁：Shift 只保留位移最大的世界轴', () => {
  const locked = lockDrawAxis([3, 0.4, 0.1], [0, 0, 0])
  assert.deepEqual(locked, [3, 0, 0])
  const y = lockDrawAxis([0.2, 2, 0.3], [1, 1, 1])
  assert.deepEqual(y, [1, 2, 1])
  // 零位移不产生 NaN。
  assert.deepEqual(lockDrawAxis([0, 0, 0], [0, 0, 0]), [0, 0, 0])
})

test('提示与显示：起点/下一点/Enter 结束口径', () => {
  assert.match(drawPromptText('line', []), /指定起点/)
  assert.match(drawPromptText('line', [[0, 0, 0]]), /指定终点/)
  assert.match(drawPromptText('polyline', []), /指定起点/)
  const poly = drawPromptText('polyline', [[0, 0, 0], [1, 0, 0]])
  assert.match(poly, /已取 2 点/)
  assert.match(poly, /Enter 结束/)
  assert.match(poly, /Backspace/)
  assert.match(poly, /C 闭合/)
  assert.equal(formatDrawPoint([1, 2, 3]), '(1.000, 2.000, 3.000) m')
  assert.equal(formatDrawPoint(null), '—')
})

/** 状态机测试的最小会话/视口/dock 桩。 */
function createHarness() {
  const created = []
  const selected = []
  const prompts = []
  const hints = []
  const previews = []
  const picking = []
  const drawActive = []
  const viewport = {
    setPicking: (on) => picking.push(on),
    setDrawActive: (on) => drawActive.push(on),
    setDrawPreview: (preview) => previews.push(preview),
    setHint: (text) => hints.push(text),
  }
  const session = {
    getState: () => ({ loaded: true, busy: false, document: { objects: normalizeLegacyObjects([]) } }),
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: `cv-${created.length}` }
    },
    select: (id) => selected.push(id),
  }
  const controller = createGeoDrawController({
    session,
    getViewport: () => viewport,
    getCPlane: () => WORLD_CPLANE,
    setPrompt: (prompt) => prompts.push(prompt),
    clearPrompt: () => prompts.push(null),
    notify: () => {},
  })
  return { controller, created, selected, prompts, hints, previews, picking, drawActive }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('状态机 Line：点击/坐标取两点 → 一条 create + 选中新曲线 + 清会话', async () => {
  const { controller, created, selected, prompts, previews } = createHarness()
  const started = controller.start('line')
  assert.equal(started.ok, true)
  assert.match(controller.state().prompt, /指定起点/)
  assert.equal(controller.state().points.length, 0)

  controller.handleMove({ point: [0.5, 0.5, 0], shiftKey: false })
  assert.equal(controller.state().preview.length, 1)

  const first = controller.handlePick([0, 0, 0])
  assert.equal(first.ok, true)
  assert.match(controller.state().prompt, /指定终点/)

  controller.handleMove({ point: [4, 0, 0], shiftKey: false })
  assert.deepEqual(controller.state().preview, [[0, 0, 0], [4, 0, 0]])

  const submit = controller.submitInput('4,0,0')
  assert.equal(submit.ok, true)
  assert.match(submit.output, /正在创建直线/)
  await tick()

  assert.equal(created.length, 1)
  assert.deepEqual(created[0], {
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] },
  })
  assert.deepEqual(selected, ['cv-1'])
  assert.equal(controller.isActive(), false)
  assert.deepEqual(controller.state().points, [])
  // 结束时清预览（最后一个 preview 必须是 null）。
  assert.equal(previews[previews.length - 1], null)
  assert.equal(prompts[prompts.length - 1], null)
})

test('状态机 Esc/取消：零写入', () => {
  const { controller, created } = createHarness()
  controller.start('line')
  controller.handlePick([0, 0, 0])
  assert.equal(controller.state().points.length, 1)
  assert.equal(controller.cancel(), true)
  assert.equal(created.length, 0)
  assert.equal(controller.isActive(), false)
  assert.equal(controller.state().points.length, 0)
})

test('状态机 Polyline：连续取点、Backspace 撤点、Enter 结束', async () => {
  const { controller, created } = createHarness()
  controller.start('polyline')
  controller.submitInput('0,0,0')
  controller.submitInput('5,0,0')
  assert.equal(controller.state().points.length, 2)
  assert.equal(controller.backspace(), true)
  assert.equal(controller.state().points.length, 1)
  controller.submitInput('5,5,0')
  const end = controller.submitInput('')
  assert.equal(end.ok, true)
  await tick()
  assert.equal(created.length, 1)
  assert.deepEqual(created[0], {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'polyline',
      vertices: [[0, 0, 0], [5, 5, 0]],
      closed: false,
    },
  })
})

test('状态机 Polyline 闭合：C 选项且至少 3 点', async () => {
  const { controller, created } = createHarness()
  controller.start('polyline')
  controller.submitInput('0,0,0')
  controller.submitInput('3,0,0')
  const tooFew = controller.submitInput('c')
  assert.equal(tooFew.ok, false)
  assert.match(tooFew.output, /至少需要 3 个点/)
  assert.equal(created.length, 0)
  controller.submitInput('3,3,0')
  const closed = controller.submitInput('c')
  assert.equal(closed.ok, true)
  await tick()
  assert.equal(created.length, 1)
  assert.equal(created[0].primitive.closed, true)
  assert.deepEqual(created[0].primitive.vertices, [[0, 0, 0], [3, 0, 0], [3, 3, 0]])
})

test('状态机：无效坐标报错但保留已取点，空 Enter 直线不创建', async () => {
  const { controller, created } = createHarness()
  controller.start('line')
  controller.handlePick([1, 1, 1])
  const bad = controller.submitInput('a,2')
  assert.equal(bad.ok, false)
  assert.match(bad.output, /不是有效数字/)
  assert.equal(controller.state().points.length, 1)
  const enter = controller.submitInput('')
  assert.equal(enter.ok, false)
  assert.match(enter.output, /直线需要起点和终点/)
  await tick()
  assert.equal(created.length, 0)
  assert.equal(controller.isActive(), true)
})

test('状态机：Shift 取点走轴锁', async () => {
  const { controller, created } = createHarness()
  controller.start('line')
  controller.handlePick([0, 0, 0])
  controller.handlePick([3, 0.4, 0.1], { shiftKey: true })
  assert.deepEqual(controller.state().points[1], [3, 0, 0])
  await tick()
  assert.deepEqual(created[0].primitive.end, [3, 0, 0])
})

test('命令描述：八条交互式入口无需预先建点即可启用', () => {
  const commands = createGeoDrawCommands({
    getState: () => ({ loaded: true, busy: false }),
    notify: () => {},
    actions: { startDrawLine: () => ({ ok: true }), startDrawPolyline: () => ({ ok: true }) },
  })
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'cad3d.draw.line',
      'cad3d.draw.polyline',
      'cad3d.geo.point',
      'cad3d.geo.circle',
      'cad3d.geo.arc',
      'cad3d.geo.ellipse',
      'cad3d.geo.spline',
      'cad3d.geo.nurbs',
    ],
  )
  for (const command of commands) {
    assert.equal(command.enabled(), true)
    assert.equal(command.group, 'cad3d-geo')
  }
  const disabled = createGeoDrawCommands({
    getState: () => ({ loaded: false, busy: false }),
    actions: {},
  })
  assert.equal(disabled[0].enabled(), false)
  assert.match(disabled[0].disabledReason(), /尚未加载/)
})


test('payload 点：一个位置、坐标直写', () => {
  const built = buildDrawPayload('point', [[1, 2, 3]])
  assert.equal(built.ok, true)
  assert.deepEqual(built.payload, { kind: 'point', point: [1, 2, 3] })
  assert.equal(buildDrawPayload('point', []).ok, false)
  assert.equal(buildDrawPayload('point', [[0, 0, 0], [1, 0, 0]]).ok, false)
})

test('payload 圆：圆心 + 半径点 → 中心/法向/半径（坐标直写，不引用点对象）', () => {
  const built = buildDrawPayload('circle', [[1, 0, 0], [3, 0, 0]], false, {
    cplane: WORLD_CPLANE,
  })
  assert.equal(built.ok, true)
  assert.equal(built.payload.kind, 'nurbs-curve')
  assert.equal(built.payload.primitive.kind, 'circle')
  assert.deepEqual(built.payload.primitive.center, [1, 0, 0])
  assert.deepEqual(built.payload.primitive.normal, [0, 0, 1])
  near(built.payload.primitive.radius, 2, 1e-9, '半径')
  const degenerate = buildDrawPayload('circle', [[1, 0, 0], [1, 0, 0]], false, {
    cplane: WORLD_CPLANE,
  })
  assert.equal(degenerate.ok, false)
  assert.match(degenerate.message, /重合/)
})

test('payload 椭圆：中心 + 长轴 + 短轴 → 半轴/法向/旋转；短轴更长时自动交换', () => {
  const normal = buildDrawPayload('ellipse', [[0, 0, 0], [4, 0, 0], [0, 2, 0]], false, {
    cplane: WORLD_CPLANE,
  })
  assert.equal(normal.ok, true)
  assert.deepEqual(normal.payload.primitive.center, [0, 0, 0])
  near(normal.payload.primitive.majorRadius, 4, 1e-9, '长半轴')
  near(normal.payload.primitive.minorRadius, 2, 1e-9, '短半轴')
  near(normal.payload.primitive.rotation, 0, 1e-9, '旋转')
  assert.ok(normal.payload.primitive.majorRadius >= normal.payload.primitive.minorRadius)

  // 先点短轴方向再点长轴方向：形状不变，半轴交换且旋转 90°。
  const swapped = buildDrawPayload('ellipse', [[0, 0, 0], [0, 2, 0], [4, 0, 0]], false, {
    cplane: WORLD_CPLANE,
  })
  assert.equal(swapped.ok, true)
  near(swapped.payload.primitive.majorRadius, 4, 1e-9, '交换后长半轴')
  near(swapped.payload.primitive.minorRadius, 2, 1e-9, '交换后短半轴')
  near(Math.abs(swapped.payload.primitive.rotation), Math.PI, 1e-9, '交换后旋转 180°（椭圆轴对称等价）')
  assert.equal(
    buildDrawPayload('ellipse', [[0, 0, 0], [4, 0, 0], [8, 0, 0]], false, {
      cplane: WORLD_CPLANE,
    }).ok,
    false,
  )
})

test('payload 弧：三点弧与圆心起终点都落成三点弧定义', () => {
  const three = buildDrawPayload('arc', [[1, 0, 0], [0, 1, 0], [-1, 0, 0]], false, {
    cplane: WORLD_CPLANE,
  })
  assert.equal(three.ok, true)
  assert.equal(three.payload.kind, 'nurbs-curve')
  assert.equal(three.payload.primitive.kind, 'arc')
  assert.deepEqual(three.payload.primitive.center, [0, 0, 0])
  assert.equal(three.payload.primitive.radius, 1)

  const center = buildDrawPayload(
    'arc',
    [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    false,
    { cplane: WORLD_CPLANE, arcMode: 'center' },
  )
  assert.equal(center.ok, true)
  assert.equal(center.payload.primitive.kind, 'arc')
  near(center.payload.primitive.radius, 1, 1e-9, '弧半径')
  // 圆心模式的弧从 0° 扫到 90°。
  near(center.payload.primitive.startAngle, 0, 1e-9, '圆心模式起角')
  near(center.payload.primitive.endAngle, Math.PI / 2, 1e-9, '圆心模式止角')
  assert.equal(
    buildDrawPayload('arc', [[0, 0, 0], [0, 0, 0], [1, 0, 0]], false, {
      cplane: WORLD_CPLANE,
      arcMode: 'center',
    }).ok,
    false,
  )
})

test('payload 样条/NURBS：拟合点与控制点坐标直写，次数/节点自动推导', () => {
  const spline = buildDrawPayload('spline', [[0, 0, 0], [1, 1, 0], [2, 0, 0]])
  assert.equal(spline.ok, true)
  assert.deepEqual(spline.payload, {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'spline',
      fitPoints: [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
      closed: false,
    },
  })

  const nurbs = buildNurbsPayload([[0, 0, 0], [1, 1, 0], [2, 0, 0], [3, 1, 0]])
  assert.equal(nurbs.ok, true)
  assert.equal(nurbs.payload.kind, 'nurbs-curve')
  assert.equal(nurbs.payload.degree, 3)
  assert.deepEqual(nurbs.payload.controlPoints, [[0, 0, 0], [1, 1, 0], [2, 0, 0], [3, 1, 0]])
  assert.deepEqual(nurbs.payload.multiplicities, [4, 4])
  assert.equal(nurbs.payload.periodic, false)
  assert.equal(buildDrawPayload('nurbs', [[0, 0, 0]]).ok, false)

  const two = buildNurbsPayload([[0, 0, 0], [1, 0, 0]])
  assert.equal(two.payload.degree, 1)
  assert.deepEqual(two.payload.multiplicities, [2, 2])
})

test('预览形状：圆/椭圆闭合采样，样条/NURBS 是真实曲线而不是标记连线', () => {
  const circle = drawPreviewShape('circle', [[0, 0, 0]], [2, 0, 0], { cplane: WORLD_CPLANE })
  assert.equal(circle.closed, true)
  assert.ok(circle.path.length >= 32, `圆采样点数 ${circle.path.length}`)
  for (const point of circle.path) {
    near(Math.hypot(point[0], point[1]), 2, 1e-6, '圆采样半径')
  }
  assert.equal(circle.markers.length, 2)

  const point = drawPreviewShape('point', [], [1, 2, 3], { cplane: WORLD_CPLANE })
  assert.deepEqual(point.path, [])
  assert.deepEqual(point.markers, [[1, 2, 3]])

  const spline = drawPreviewShape(
    'spline',
    [[0, 0, 0], [1, 1, 0]],
    [2, 0, 0],
    { cplane: WORLD_CPLANE },
  )
  assert.ok(spline.path.length > 3)
  assert.equal(spline.markers.length, 3)

  const nurbs = drawPreviewShape('nurbs', [[0, 0, 0], [1, 1, 0]], [2, 0, 0], {
    cplane: WORLD_CPLANE,
  })
  assert.ok(nurbs.path.length > 3)

  const ellipse = drawPreviewShape(
    'ellipse',
    [[0, 0, 0], [4, 0, 0]],
    [0, 2, 0],
    { cplane: WORLD_CPLANE },
  )
  assert.equal(ellipse.closed, true)
  const maxX = Math.max(...ellipse.path.map((entry) => Math.abs(entry[0])))
  near(maxX, 4, 1e-6, '长轴预览半径')
})

test('状态机：点/圆/椭圆/弧取满固定点数后各只有一条 create 并选中', async () => {
  const { controller, created, selected } = createHarness()

  controller.start('point')
  controller.handlePick([1, 2, 3])
  await tick()
  assert.equal(created.length, 1)
  assert.deepEqual(created[0], { kind: 'point', point: [1, 2, 3] })

  controller.start('circle')
  controller.handlePick([0, 0, 0])
  assert.equal(created.length, 1, '圆取圆心后不创建')
  controller.handlePick([2, 0, 0])
  await tick()
  assert.equal(created.length, 2)
  assert.equal(created[1].kind, 'nurbs-curve')
  assert.equal(created[1].primitive.kind, 'circle')
  near(created[1].primitive.radius, 2, 1e-9, '圆半径')

  controller.start('ellipse')
  controller.handlePick([0, 0, 0])
  controller.handlePick([4, 0, 0])
  controller.handlePick([0, 2, 0])
  await tick()
  assert.equal(created.length, 3)
  assert.equal(created[2].kind, 'nurbs-curve')
  assert.equal(created[2].primitive.kind, 'ellipse')
  near(created[2].primitive.majorRadius, 4, 1e-9, '椭圆长半轴')

  controller.start('arc')
  controller.handlePick([1, 0, 0])
  controller.handlePick([0, 1, 0])
  controller.handlePick([-1, 0, 0])
  await tick()
  assert.equal(created.length, 4)
  assert.equal(created[3].kind, 'nurbs-curve')
  assert.equal(created[3].primitive.kind, 'arc')
  assert.deepEqual(selected, ['cv-1', 'cv-2', 'cv-3', 'cv-4'])
})

test('状态机：样条/控制点曲线连续取点，Enter 结束且 Esc 零写入', async () => {
  const { controller, created } = createHarness()
  controller.start('spline')
  controller.submitInput('0,0,0')
  controller.submitInput('1,1,0')
  controller.submitInput('2,0,0')
  const endSpline = controller.submitInput('')
  assert.equal(endSpline.ok, true)
  await tick()
  assert.equal(created.length, 1)
  assert.equal(created[0].kind, 'nurbs-curve')
  assert.equal(created[0].primitive.kind, 'spline')
  assert.equal(created[0].primitive.fitPoints.length, 3)

  controller.start('nurbs')
  controller.submitInput('0,0,0')
  controller.submitInput('1,1,0')
  controller.submitInput('2,0,0')
  const endNurbs = controller.submitInput('')
  assert.equal(endNurbs.ok, true)
  await tick()
  assert.equal(created.length, 2)
  assert.equal(created[1].kind, 'nurbs-curve')
  assert.equal(created[1].controlPoints.length, 3)
  assert.equal(created[1].degree, 2)

  controller.start('nurbs')
  controller.submitInput('0,0,0')
  assert.equal(controller.cancel(), true)
  assert.equal(created.length, 2, 'Esc 取消零写入')
})

test('状态机：弧 C 切换圆心起终点；取点后不再允许切换', () => {
  const { controller } = createHarness()
  controller.start('arc')
  assert.equal(controller.state().arcMode, 'three-point')
  const switched = controller.submitInput('c')
  assert.equal(switched.ok, true)
  assert.equal(controller.state().arcMode, 'center')
  controller.handlePick([0, 0, 0])
  assert.equal(controller.submitInput('c').ok, false)
  assert.equal(controller.state().arcMode, 'center')
})

test('状态机：绘制结束/取消必须关掉视口绘制态（P267 框选/空白取消根因）', () => {
  const { controller, drawActive } = createHarness()
  controller.start('line')
  assert.deepEqual(drawActive, [true])
  controller.cancel()
  assert.deepEqual(drawActive, [true, false], '取消后关闭绘制态')

  controller.start('circle')
  controller.handlePick([0, 0, 0])
  controller.handlePick([1, 0, 0])
  return tick().then(() => {
    assert.deepEqual(drawActive, [true, false, true, false], '提交后关闭绘制态')
  })
})
