/**
 * 点画纯函数 / 状态机的单元测试（node --test，无 DOM、无 three）。
 *
 * 这里钉的是**决策点**，不是渲染外观：
 *
 *  - 吸附优先级（节点 > 构件端点 > 网格）与**像素**容差；
 *  - 网格取整在工作平面坐标系里做（不是世界轴硬编码）；
 *  - 橡皮筋几何（长度 / 中点 / 零长度返回 undefined）；
 *  - 两次点击的状态转换、终点=起点的拒绝、取消后状态与预览一起清空；
 *  - 支座拒绝孤立节点（可操作消息）、构件按钮标题 `✓ 绘制中`；
 *  - 绘制态接管左键的约定（`leftButtonOverride`）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DRAW_GRID_SPACING,
  DRAW_MODES,
  DRAW_PIXEL_TOLERANCE,
  collectSnapCandidates,
  createDrawState,
  clickDraw,
  completeSurfaceDraw,
  dismissDrawDialog,
  distance3,
  drawCommandTitle,
  drawPreview,
  drawPrompt,
  exitDrawMode,
  failDraw,
  formatLength,
  isConfirming,
  leftButtonOverride,
  moveDrawCursor,
  normalizePoint,
  resolveMemberEnd,
  rubberBand,
  sameNodeKey,
  snapDrawPoint,
  snapToGrid,
  snapToScreen,
  surfaceDrawPreview,
  surfacePointLimit,
  toggleDrawMode,
} from './draw.js'
import { WORKPLANE_PRESETS } from './workplane.js'

const close = (actual, expected, tolerance = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `期望 ${expected}，实际 ${actual}`)
}

/**
 * 假投影：把世界 XZ 平面线映射到屏幕像素（与相机距离无关）。
 * 这里只需要"可预测的相对位置"，不模拟透视——优先级/容差才是被测对象。
 */
const project = ([x, y]) => [x * 100, y * 100]

/* ─────────────────────────── 吸附 ─────────────────────────── */

test('collectSnapCandidates：派生结点 / 孤立结点算 node，构件首末点算 endpoint；畸形条目跳过', () => {
  const candidates = collectSnapCandidates({
    nodes: [{ id: 1, coords: [0, 0, 0] }, { id: 2, coords: [Number.NaN, 0, 0] }],
    document: {
      joints: [
        { id: 1, coords: [0, 0, 0] },
        { id: 2, coords: [0, 3, 0] },
        { id: 3, coords: [5, 3, 0] },
        { id: 4, coords: [Number.NaN, 0, 0] },
        { id: 5, coords: [6, 0, 0] },
      ],
      members: [
        { id: 7, kind: 'frame', joints: [1, 5] },
        { id: 8, kind: 'frame', joints: [5] },
        null,
      ],
    },
  })
  // 1 个有效派生结点 + 2 个孤立结点（joint 2/3）+ 构件 7 的 i/j + 构件 8 的 i = 6。
  assert.equal(candidates.length, 6)
  assert.deepEqual(
    candidates.map((candidate) => `${candidate.kind}:${candidate.ref.kind}`),
    [
      'node:node',
      'node:joint',
      'node:joint',
      'endpoint:endpoint',
      'endpoint:endpoint',
      'endpoint:endpoint',
    ],
  )
  // 单点构件只出 i 端（不重复加 j）。
  assert.equal(candidates.filter((candidate) => candidate.ref.memberId === 8).length, 1)
})

test('snapToScreen：容差按屏幕像素——同一点在缩放下远近都命中，超出 10px 不命中', () => {
  const candidates = [{ kind: 'node', point: [1, 0, 0], ref: { kind: 'node', id: 1 } }]
  assert.ok(snapToScreen({ cursor: [100, 0], candidates, project }) !== undefined)
  assert.ok(snapToScreen({ cursor: [109.9, 0], candidates, project }) !== undefined)
  const outside = snapToScreen({ cursor: [110.1, 0], candidates, project })
  assert.equal(outside, undefined)

  // 同一个世界点、放大 10 倍后屏幕距离也放大：旧落点不该再吸附。
  const zoomed = (point) => [point[0] * 1000, point[2] * 1000]
  assert.equal(snapToScreen({ cursor: [100, 0], candidates, project: zoomed }), undefined)
  assert.ok(snapToScreen({ cursor: [1000, 0], candidates, project: zoomed }) !== undefined)
})

test('snapToScreen：优先级 节点 > 构件端点（即使端点像素距离更近）', () => {
  const candidates = [
    { kind: 'endpoint', point: [5, 0, 0], ref: { kind: 'endpoint', memberId: 3, end: 'j' } },
    { kind: 'node', point: [5.05, 0, 0], ref: { kind: 'node', id: 9 } },
  ]
  // 光标在构件端点正上（距离 0），结点偏 0.05 m = 5px，仍在 10px 容差内。
  const hit = snapToScreen({ cursor: [500, 0], candidates, project })
  assert.equal(hit?.kind, 'node', '节点应赢过端点')
  assert.equal(hit?.ref.id, 9)
})

test('snapToScreen：同优先级取更近；超出容差全都不吸', () => {
  const candidates = [
    { kind: 'node', point: [1, 0, 0], ref: { kind: 'node', id: 1 } },
    { kind: 'node', point: [1.05, 0, 0], ref: { kind: 'node', id: 2 } },
  ]
  const hit = snapToScreen({ cursor: [104, 0], candidates, project })
  assert.equal(hit?.ref.id, 2)
  assert.equal(
    snapToScreen({ cursor: [200, 0], candidates, project }),
    undefined,
  )
})

test('snapDrawPoint：优先吸附节点；没有候选时落到工作平面网格点', () => {
  const plane = WORKPLANE_PRESETS.worldXY
  // 光标在 XY 平面上的 (3.2, 4.4, 0)，没有候选 → 网格 (3, 4, 0)。
  const grid = snapDrawPoint({
    cursor: [320, 440],
    candidates: [],
    project,
    plane,
    planePoint: [3.2, 4.4, 0],
    gridSpacing: 1,
  })
  assert.equal(grid?.kind, 'grid')
  assert.deepEqual(grid?.point, [3, 4, 0])

  const hit = snapDrawPoint({
    cursor: [320, 440],
    candidates: [{ kind: 'node', point: [3.2, 4.4, 0], ref: { kind: 'node', id: 5 } }],
    project,
    plane,
    planePoint: [3.2, 4.4, 0],
    gridSpacing: 1,
  })
  assert.equal(hit?.kind, 'node')
})

test('snapToGrid：按工作平面的 u/v 取整（XZ 立面也正确，不硬编码世界轴）', () => {
  const plane = WORKPLANE_PRESETS.worldXZ // u = −X, v = +Z
  // (2.2, 0, 3.7)：u 坐标 = −2.2 → 取整 −2 → 世界 X = +2；v = 3.7 → 4。
  assert.deepEqual(snapToGrid(plane, [2.2, 0, 3.7], 1), [2, 0, 4])
  // 畸形输入返回 undefined，不抛异常。
  assert.equal(snapToGrid(null, [0, 0, 0], 1), undefined)
  assert.equal(snapToGrid(plane, [Number.NaN, 0, 0], 1), undefined)
  // 非法格距**回退到默认 1 m**（不让一次坏配置把吸附功能整个关掉）。
  assert.deepEqual(snapToGrid(plane, [0, 0, 0], 0), [0, 0, 0])
})

test('normalizePoint / sameNodeKey：畸形输入不抛异常；容差与派生 nodeKey 一致', () => {
  assert.deepEqual(normalizePoint([1, 2, 3]), [1, 2, 3])
  for (const bad of [null, [1, 2], [1, 2, Number.NaN], 'x', {}]) {
    assert.equal(normalizePoint(bad), undefined)
  }
  assert.equal(sameNodeKey([0, 0, 0], [0, 0, 0.0000001]), true)
  assert.equal(sameNodeKey([0, 0, 0], [0, 0, 0.001]), false)
  assert.equal(sameNodeKey(null, [0, 0, 0]), false)
})

/* ─────────────────────────── 橡皮筋 ─────────────────────────── */

test('rubberBand：长度 / 中点 / 单位方向', () => {
  const band = rubberBand([0, 0, 0], [3, 0, 4])
  assert.ok(band !== undefined)
  close(band.length, 5)
  assert.deepEqual(band.mid, [1.5, 0, 2])
  assert.deepEqual(band.direction, [0.6, 0, 0.8])
})

test('rubberBand：任一端畸形 / 零长度返回 undefined（不画零长虚线）', () => {
  assert.equal(rubberBand([0, 0, 0], [0, 0, 0]), undefined)
  assert.equal(rubberBand([0, 0, 0], [0, 0, 0.0000001]), undefined)
  assert.equal(rubberBand([0, 0, 0], null), undefined)
  assert.equal(rubberBand(undefined, [1, 0, 0]), undefined)
})

test('formatLength：三位小数米；坏值给 —', () => {
  assert.equal(formatLength(3.2), '3.200 m')
  assert.equal(formatLength(0), '0.000 m')
  assert.equal(formatLength(Number.NaN), '—')
  assert.equal(formatLength(-1), '—')
})

/* ─────────────────────────── 状态机 ─────────────────────────── */

const snapAt = (point, kind = 'grid') => ({ kind, point, screen: [0, 0] })

test('toggleDrawMode：进入 / 再次点击同一命令退出 / 未知模式忽略', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  assert.equal(state.mode, 'member')
  assert.equal(state.stage, 'awaiting-start')
  assert.equal(leftButtonOverride(state), false, '绘制态要接管左键')

  const second = toggleDrawMode(state, DRAW_MODES.member)
  assert.equal(second.changed, true)
  assert.equal(second.state.mode, null)
  assert.equal(leftButtonOverride(second.state), null)

  const unknown = toggleDrawMode(state, 'plate')
  assert.equal(unknown.changed, false)
  assert.equal(unknown.state, state)
})

test('构件两步点击：第一次进 awaiting-end，第二次进 confirming 并给出两点', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  const first = clickDraw(state, snapAt([0, 0, 0]))
  assert.equal(first.effect.type, 'start-member')
  state = first.state
  assert.equal(state.stage, 'awaiting-end')

  const preview = drawPreview(moveDrawCursor(state, snapAt([3, 0, 4])))
  assert.ok(preview !== undefined)
  close(preview.length, 5)

  const second = clickDraw(moveDrawCursor(state, snapAt([3, 0, 4])), snapAt([3, 0, 4]))
  assert.equal(second.effect.type, 'confirm-member')
  assert.deepEqual(second.effect.start, [0, 0, 0])
  assert.deepEqual(second.effect.end, [3, 0, 4])
  assert.equal(isConfirming(second.state), true)
  assert.equal(second.state.start[0], 0, '确认时不能丢起点')
})

/**
 * 端点精度：对话框预填的是毫米级显示字符串（`toFixed(3)`），**没编辑长度时
 * 必须原样返回吸附端点**，否则 6.1234 m 的既有结点会被 6.123 推离 1e-6 m
 * 容差，画完变成重合结点、支座不继承（P358 问题 2 的根因）。
 */
test('resolveMemberEnd：没编辑长度 → 原样返回吸附端点（保住既有结点复用）', () => {
  const end = [6.1234, 0, 3.6]
  const resolved = resolveMemberEnd({
    start: [0, 0, 0],
    end,
    length: '6.123', // 对话框预填的毫米级字符串
    edited: false,
  })
  assert.deepEqual(resolved.point, end)
  assert.equal(resolved.point[0], 6.1234, '不能被 toFixed(3) 的显示值改写')
  // 缺省 edited 也按"没编辑"处理（调用方忘了传不能反而破坏精度）。
  assert.deepEqual(
    resolveMemberEnd({ start: [0, 0, 0], end, length: '6.123' }).point,
    end,
  )
})

test('resolveMemberEnd：编辑过长度 → 沿方向重算；改回原值仍用原端点', () => {
  const start = [0, 0, 0]
  const end = [6.1234, 0, 0]
  const longer = resolveMemberEnd({ start, end, length: '7', edited: true })
  close(longer.point[0], 7)
  close(longer.point[1], 0)
  close(longer.point[2], 0)
  // 用户把长度改回原值（对话框显示 6.123）：差值 4e-4 大于容差 → 按 6.123 重算，
  // 这是"用户有意输入"的语义，不擅自改成吸附端点。
  const back = resolveMemberEnd({ start, end, length: '6.123', edited: true })
  close(back.point[0], 6.123)
  // 真正的"改回原值"（浮点噪声级）才回落原端点。
  const exact = resolveMemberEnd({ start, end, length: '6.1234', edited: true })
  assert.deepEqual(exact.point, end)
})

test('resolveMemberEnd：畸形输入给可操作错误，不抛异常', () => {
  assert.match(resolveMemberEnd({}).error, /.+/)
  assert.match(resolveMemberEnd({ start: [0, 0, 0], end: [0, 0, 0] }).error, /重合/)
  assert.match(
    resolveMemberEnd({ start: [0, 0, 0], end: [1, 0, 0], length: 'abc', edited: true }).error,
    /正数/,
  )
  assert.match(
    resolveMemberEnd({ start: [0, 0, 0], end: [1, 0, 0], length: '-1', edited: true }).error,
    /正数/,
  )
  assert.match(
    resolveMemberEnd({ start: [0, 0, Number.NaN], end: [1, 0, 0] }).error,
    /重合/,
  )
})

test('两端点重合：拒绝并留在 awaiting-end（不打开对话框）', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  state = clickDraw(state, snapAt([1, 2, 3])).state
  const second = clickDraw(state, snapAt([1, 2, 3.0000001]))
  assert.equal(second.effect.type, 'reject')
  assert.match(second.effect.message, /长度 0/)
  assert.equal(second.state.stage, 'awaiting-end')
  assert.match(second.state.error, /重合/)
})

test('取消：状态清空、橡皮筋消失（视口据此清 draw 组）', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  state = clickDraw(state, snapAt([0, 0, 0])).state
  state = moveDrawCursor(state, snapAt([2, 0, 0]))
  assert.ok(drawPreview(state) !== undefined)

  const idle = exitDrawMode(state)
  assert.deepEqual(idle, createDrawState())
  assert.equal(drawPreview(idle), undefined)
  assert.equal(leftButtonOverride(idle), null)
  assert.equal(drawPrompt(idle), undefined)
})

test('失败（HTTP 拒绝）：留在绘制态、保留已点的两点', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  state = clickDraw(state, snapAt([0, 0, 0])).state
  state = clickDraw(state, snapAt([3, 0, 0])).state
  const failed = failDraw(state, '截面缺失')
  assert.equal(failed.stage, 'confirming')
  assert.deepEqual(failed.start, [0, 0, 0])
  assert.equal(failed.error, '截面缺失')

  const dismissed = dismissDrawDialog(failed)
  assert.equal(dismissed.stage, 'awaiting-end', '取消对话框回到等终点，起点不丢')
  assert.deepEqual(dismissed.start, [0, 0, 0])
})

test('节点：单击产生 create-node，且模式保持（可连续放点）', () => {
  const { state } = toggleDrawMode(createDrawState(), DRAW_MODES.node)
  const result = clickDraw(state, snapAt([0, 0, 3], 'node'))
  assert.equal(result.effect.type, 'create-node')
  assert.deepEqual(result.effect.point, [0, 0, 3])
  assert.equal(result.state.mode, 'node')
})

test('支座：点端点产生 pick-support；点孤立节点 / 网格点都明确拒绝', () => {
  const { state } = toggleDrawMode(createDrawState(), DRAW_MODES.support)
  const endpoint = clickDraw(state, {
    kind: 'endpoint',
    point: [0, 0, 0],
    ref: { kind: 'endpoint', memberId: 3, end: 'i' },
  })
  assert.equal(endpoint.effect.type, 'pick-support')
  assert.deepEqual(endpoint.effect.ref, { kind: 'endpoint', memberId: 3, end: 'i' })

  const isolated = clickDraw(state, {
    kind: 'node',
    point: [0, 3, 0],
    ref: { kind: 'joint', jointId: 2 },
  })
  assert.equal(isolated.effect.type, 'reject')
  assert.match(isolated.effect.message, /孤立节点不能直接加支座/)
  assert.match(isolated.effect.message, /请先.*连一根构件/)

  const grid = clickDraw(state, snapAt([1, 0, 1], 'grid'))
  assert.equal(grid.effect.type, 'reject')
  assert.match(grid.effect.message, /构件端点/)
})

test('drawPrompt：每一步都有可操作提示；构件有读长度', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  assert.match(drawPrompt(state).message, /起点/)
  state = clickDraw(state, snapAt([0, 0, 0])).state
  state = moveDrawCursor(state, snapAt([3, 0, 4]))
  assert.match(drawPrompt(state).message, /终点/)
  assert.match(drawPrompt(state).hint, /5\.000 m/)
})

test('drawCommandTitle：当前模式显示 ✓ 绘制中，其它按钮保持名称', () => {
  const { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  assert.equal(drawCommandTitle(DRAW_MODES.member, state), '✓ 绘制中')
  assert.equal(drawCommandTitle(DRAW_MODES.node, state), '节点')
  assert.equal(drawCommandTitle(DRAW_MODES.support, state), '支座')
  assert.equal(drawCommandTitle(DRAW_MODES.member, createDrawState()), '框架')
})

test('常量：容差 10px、默认格距 1m（与视口/楼层网格同口径）', () => {
  assert.equal(DRAW_PIXEL_TOLERANCE, 10)
  assert.equal(DRAW_GRID_SPACING, 1)
  close(distance3([0, 0, 0], [1, 2, 2]), 3)
})

/* ─────────────────────────── 连接（Link） ─────────────────────────── */

test('连接：两步点选产生 start-link / confirm-link，起点吸附引用被保留', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.link)
  assert.equal(state.mode, 'link')

  const first = clickDraw(state, {
    kind: 'node',
    point: [6, 0, 4],
    ref: { kind: 'node', id: 12 },
  })
  assert.equal(first.effect.type, 'start-link')
  assert.deepEqual(first.effect.point, [6, 0, 4])
  assert.deepEqual(first.state.startRef, { kind: 'node', id: 12 })
  assert.equal(first.state.stage, 'awaiting-end')

  const second = clickDraw(first.state, {
    kind: 'node',
    point: [6, 0, 0],
    ref: { kind: 'node', id: 7 },
  })
  assert.equal(second.effect.type, 'confirm-link')
  assert.deepEqual(second.effect.start, [6, 0, 4])
  assert.deepEqual(second.effect.startRef, { kind: 'node', id: 12 })
  assert.deepEqual(second.effect.end, [6, 0, 0])
  assert.deepEqual(second.effect.endRef, { kind: 'node', id: 7 })
  assert.equal(second.effect.sameNode, false)
  assert.equal(second.state.stage, 'confirming')
})

test('连接：两端量化到同一节点**允许**（effect.sameNode=true），不 reject', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.link)
  state = clickDraw(state, snapAt([6, 0, 4], 'node')).state
  const result = clickDraw(state, {
    kind: 'node',
    point: [6 + 4e-7, 0, 4],
    ref: { kind: 'node', id: 12 },
  })
  assert.equal(result.effect.type, 'confirm-link', '同节点不是错误：刚度贡献为零由对话框提示')
  assert.equal(result.effect.sameNode, true)
})

test('连接：橡皮筋预览与提示条（含吸附优先级）', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.link)
  assert.equal(drawPreview(state), undefined)

  state = clickDraw(state, snapAt([0, 0, 0])).state
  state = moveDrawCursor(state, snapAt([3, 0, 4]))
  const band = drawPreview(state)
  assert.ok(band !== undefined)
  close(band.length, 5)

  const firstPrompt = drawPrompt(toggleDrawMode(createDrawState(), DRAW_MODES.link).state)
  assert.match(firstPrompt.message, /连接端点 1/)
  assert.match(firstPrompt.hint, /节点 > 构件端点 > 网格/)
  const secondPrompt = drawPrompt(state)
  assert.match(secondPrompt.message, /连接端点 2/)
  const confirming = drawPrompt({
    ...state,
    stage: 'confirming',
    start: state.start,
  })
  assert.match(confirming.message, /6 个对角刚度/)
})

test('连接：取消对话框回到"等端点 2"，起点不丢；标题显示 ✓ 连接', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.link)
  state = clickDraw(state, snapAt([0, 0, 0])).state
  state = clickDraw(state, snapAt([0, 0, 4])).state
  const dismissed = dismissDrawDialog(state)
  assert.equal(dismissed.stage, 'awaiting-end')
  assert.deepEqual(dismissed.start, [0, 0, 0])
  assert.equal(drawCommandTitle(DRAW_MODES.link, state), '✓ 连接')
  assert.equal(drawCommandTitle(DRAW_MODES.link, createDrawState()), '连接')
})

/* ───────────────────── 面构件：3 / 4 点绘制 ───────────────────── */

const gridSnap = ([x, y, z]) => ({ kind: 'grid', point: [x, y, z], screen: [0, 0] })
const TRI = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 3, 0],
]
const QUAD = [
  [0, 0, 3],
  [5, 0, 3],
  [5, 4, 3],
  [0, 4, 3],
]

test('surfacePointLimit：三角面 3 / 四角面 4，其它模式 undefined', () => {
  assert.equal(surfacePointLimit(DRAW_MODES.surface3), 3)
  assert.equal(surfacePointLimit(DRAW_MODES.surface4), 4)
  assert.equal(surfacePointLimit(DRAW_MODES.member), undefined)
})

test('三角面：点 3 个角点自动进入 confirming，effect 带 3 个点；Enter 无副作用', () => {
  let state = toggleDrawMode(createDrawState(), DRAW_MODES.surface3).state
  const effects = []
  for (const [index, point] of TRI.entries()) {
    const result = clickDraw(state, gridSnap(point))
    state = result.state
    effects.push(result.effect)
    assert.equal(state.points.length, index + 1)
  }
  assert.equal(effects[0].type, 'add-surface-point')
  assert.equal(effects[1].type, 'add-surface-point')
  assert.equal(effects[2].type, 'confirm-surface')
  assert.deepEqual(effects[2].points, TRI)
  assert.equal(isConfirming(state), true)
  const completed = completeSurfaceDraw(state)
  assert.equal(completed.effect.type, 'none', '已在确认对话框，Enter 不重复弹')
})

test('四角面：3 点后 Enter 完成三角面；第 4 点自动完成四角面', () => {
  let state = toggleDrawMode(createDrawState(), DRAW_MODES.surface4).state
  for (const point of TRI) state = clickDraw(state, gridSnap(point)).state
  assert.equal(state.stage, 'awaiting-end', '四角面命令收满 4 点才自动确认')
  const completed = completeSurfaceDraw(state)
  assert.equal(completed.effect.type, 'confirm-surface')
  assert.deepEqual(completed.effect.points, TRI)
  assert.equal(isConfirming(completed.state), true)

  let quad = toggleDrawMode(createDrawState(), DRAW_MODES.surface4).state
  let effect
  for (const point of QUAD) {
    const result = clickDraw(quad, gridSnap(point))
    quad = result.state
    effect = result.effect
  }
  assert.equal(effect.type, 'confirm-surface')
  assert.deepEqual(effect.points, QUAD)
  assert.equal(quad.stage, 'confirming')
})

test('面绘制：重复角点拒绝且不写入点列；不足 3 点 Enter 给可操作提示', () => {
  let state = toggleDrawMode(createDrawState(), DRAW_MODES.surface3).state
  state = clickDraw(state, gridSnap([0, 0, 0])).state
  const duplicate = clickDraw(state, gridSnap([0, 0, 0]))
  assert.equal(duplicate.effect.type, 'reject')
  assert.equal(duplicate.state.points.length, 1)
  const tooFew = completeSurfaceDraw(duplicate.state)
  assert.equal(tooFew.effect.type, 'reject')
  assert.match(tooFew.state.error, /至少需要 3/)
})

test('面绘制预览：角点 + 光标连成闭合多边形，面积与服务端同一算法', () => {
  let state = toggleDrawMode(createDrawState(), DRAW_MODES.surface3).state
  state = clickDraw(state, gridSnap(TRI[0])).state
  state = clickDraw(state, gridSnap(TRI[1])).state
  state = moveDrawCursor(state, gridSnap(TRI[2]))
  const preview = surfaceDrawPreview(state)
  assert.notEqual(preview, undefined)
  assert.equal(preview.points.length, 3)
  assert.equal(preview.closed, true)
  close(preview.area, 6)
  // 光标又回到已点角点：不重复追加，面积仍按已有点 + 不重复点。
  state = moveDrawCursor(state, gridSnap(TRI[1]))
  assert.equal(surfaceDrawPreview(state).points.length, 2)
})

test('面绘制：对话框取消回到继续点（角点不丢），Esc 退出清空零写入', () => {
  let state = toggleDrawMode(createDrawState(), DRAW_MODES.surface3).state
  for (const point of TRI) state = clickDraw(state, gridSnap(point)).state
  const dismissed = dismissDrawDialog(state)
  assert.equal(dismissed.stage, 'awaiting-end')
  assert.equal(dismissed.points.length, 3)
  const exited = exitDrawMode()
  assert.equal(exited.mode, null)
  assert.deepEqual(exited.points, [])
  assert.equal(drawPreview(exited), undefined)
  assert.equal(surfaceDrawPreview(exited), undefined)
})

test('面绘制提示条：第几个角点 / Enter 完成 / 确认对话各有文案', () => {
  let state = toggleDrawMode(createDrawState(), DRAW_MODES.surface4).state
  assert.match(drawPrompt(state).message, /第 1 个角点/)
  state = clickDraw(state, gridSnap(TRI[0])).state
  assert.match(drawPrompt(state).message, /第 2 个角点/)
  state = clickDraw(state, gridSnap(TRI[1])).state
  state = clickDraw(state, gridSnap(TRI[2])).state
  assert.match(drawPrompt(state).hint, /Enter/)
  const completed = completeSurfaceDraw(state)
  assert.match(drawPrompt(completed.state).message, /确认面截面/)
  assert.equal(drawCommandTitle(DRAW_MODES.surface3, null), '三角形面')
  assert.equal(drawCommandTitle(DRAW_MODES.surface4, null), '四边形面')
})
