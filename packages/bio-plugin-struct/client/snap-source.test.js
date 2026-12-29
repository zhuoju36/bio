/**
 * `snap-source.js` 的**纯函数契约**：节点 / 端点 / 中点候选、半径过滤、
 * 类型优先级、网格取整、空模型与非法输入、投影矩阵、点选短路决策。
 *
 * 这些用例不 import three / DOM：候选生成与命中判定是 pointermove / 点选
 * 热路径上最容易被改坏的部分，必须能在 `node --test` 里逐条钉住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SNAP_AXIS_INTERSECTION_TOLERANCE,
  SNAP_AXIS_KINDS,
  SNAP_AXIS_LIMITS,
  SNAP_DEFAULT_GRID_SPACING,
  SNAP_DEFAULT_KINDS,
  SNAP_GEOMETRY_KINDS,
  SNAP_GRID_SPACINGS,
  SNAP_RADIUS_PRESETS,
  SNAP_REFERENCE_LIMITS,
  axisSnapCandidates,
  buildSnapCandidates,
  collectSnapNodes,
  createSnapProjector,
  gridSnapCandidate,
  isAxisSnapVisible,
  pickStructSnap,
  referenceSnapCandidates,
  snapCandidatesAt,
  snapLabelText,
  snapPointerAction,
  snapSettingsFromPrefs,
} from './snap-source.js'

/** 屏幕投影：1 m = 100 px，忽略 Z（世界 XY → 屏幕）。 */
const project = (point) => [point[0] * 100, point[1] * 100]

/** 两个节点 + 一根框架构件（i = 1，j = 2，中点 1 m）。 */
const MODEL = Object.freeze({
  nodes: Object.freeze([
    Object.freeze({ id: 1, coords: Object.freeze([0, 0, 0]) }),
    Object.freeze({ id: 2, coords: Object.freeze([2, 0, 0]) }),
    Object.freeze({ id: 3, coords: Object.freeze([0, 0, 3]) }),
  ]),
  members: Object.freeze([Object.freeze({ id: 10, joints: Object.freeze([1, 2]) })]),
})

function pick(input) {
  return pickStructSnap({
    view: project,
    pointer: { x: 0, y: 0 },
    settings: snapSettingsFromPrefs({}),
    ...input,
  })
}

test('候选生成：节点 / 构件端点 / 构件中点，端点 label 是构件 id、id 是 joint id', () => {
  const candidates = buildSnapCandidates(MODEL)
  const nodes = candidates.filter((candidate) => candidate.kind === 'node')
  const endpoints = candidates.filter((candidate) => candidate.kind === 'endpoint')
  const midpoints = candidates.filter((candidate) => candidate.kind === 'midpoint')

  assert.equal(nodes.length, 3)
  assert.deepEqual(nodes.map((candidate) => candidate.id), ['1', '2', '3'])
  assert.deepEqual(nodes[0].point, [0, 0, 0])
  assert.deepEqual(nodes[0].ref, { kind: 'node', jointId: 1 })

  assert.equal(endpoints.length, 2, 'i / j 两端各一个')
  assert.deepEqual(endpoints[0].point, [0, 0, 0])
  assert.equal(endpoints[0].label, '10', 'label = 构件 id（标记显示「端点 10」）')
  assert.equal(endpoints[0].id, '1', 'id = 端点所属 joint id（点选落到节点）')
  assert.deepEqual(endpoints[0].ref, {
    kind: 'endpoint',
    memberId: 10,
    end: 'i',
    jointId: 1,
  })
  assert.deepEqual(endpoints[1].point, [2, 0, 0])
  assert.equal(endpoints[1].ref.end, 'j')

  assert.equal(midpoints.length, 1)
  assert.deepEqual(midpoints[0].point, [1, 0, 0])
  assert.deepEqual(midpoints[0].ref, { kind: 'midpoint', memberId: 10 })
})

test('候选生成：面构件只给 i / 第 3 角点端点，不生成没有工程含义的"中点"', () => {
  const nodes = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [1, 0, 0] },
    { id: 3, coords: [0, 1, 0] },
  ]
  const candidates = buildSnapCandidates({
    nodes,
    members: [{ id: 20, kind: 'surface', joints: [1, 2, 3] }],
  })
  const endpoints = candidates.filter((candidate) => candidate.kind === 'endpoint')
  assert.deepEqual(endpoints.map((candidate) => candidate.point), [
    [0, 0, 0],
    [0, 1, 0],
  ])
  assert.equal(candidates.filter((candidate) => candidate.kind === 'midpoint').length, 0)
})

test('候选生成：空模型 / 非法输入逐条跳过、不抛异常', () => {
  assert.deepEqual(buildSnapCandidates(), [])
  assert.deepEqual(buildSnapCandidates({ nodes: null, members: null }), [])
  assert.deepEqual(buildSnapCandidates({ nodes: 'nope', members: 42 }), [])

  const candidates = buildSnapCandidates({
    nodes: [
      null,
      { id: 'bad', coords: [0, 0, 0] },
      { id: 0, coords: [0, 0, 0] },
      { id: 1, coords: [Number.NaN, 0, 0] },
      { id: 2, coords: [0, 0, 0] },
    ],
    members: [
      null,
      { id: 0, joints: [2, 2] },
      { id: 5, joints: [] },
      { id: 6, joints: [7] },
      { id: 8, joints: [2, 99] },
    ],
  })
  // 只剩节点 2 + 构件 8 的 i 端（j 端 99 没有坐标，中点也无法求）。
  assert.deepEqual(
    candidates.map((candidate) => `${candidate.kind}:${candidate.id}`),
    ['node:2', 'endpoint:2'],
  )
})

test('collectSnapNodes：文档节点优先、按 id 去重、坏数据跳过', () => {
  const collected = collectSnapNodes({
    document: { joints: [{ id: 1, coords: [1, 1, 1] }, { id: 2, coords: [2, 2, 2] }] },
    nodes: [
      { id: 1, coords: [9, 9, 9] }, // 与文档同 id：文档优先
      { id: 3, coords: [3, 3, 3] }, // 文档没有：补进来
      { id: 4, coords: [0, Number.NaN, 0] }, // 坏坐标
    ],
  })
  assert.deepEqual(collected, [
    { id: 1, coords: [1, 1, 1] },
    { id: 2, coords: [2, 2, 2] },
    { id: 3, coords: [3, 3, 3] },
  ])
  assert.deepEqual(collectSnapNodes({ document: null, nodes: null }), [])
})

test('半径过滤：10 px 内命中、超出不命中；半径按内核 clamp 到 5–30', () => {
  const settings = snapSettingsFromPrefs({ radiusPx: 10 })
  const inside = pick({
    ...MODEL,
    pointer: { x: 0, y: 9 },
    settings,
  })
  assert.equal(inside.kind, 'endpoint')

  const outside = pick({ ...MODEL, pointer: { x: 0, y: 11 }, settings })
  assert.equal(outside, null)

  // 边界含等号：正好 10 px 算命中。
  assert.equal(pick({ ...MODEL, pointer: { x: 0, y: 10 }, settings })?.kind, 'endpoint')

  // 传 1000 被 clamp 到 30：29 px 命中、31 px 不命中。
  const wide = snapSettingsFromPrefs({ radiusPx: 1000 })
  assert.equal(pick({ ...MODEL, pointer: { x: 0, y: 29 }, settings: wide })?.kind, 'endpoint')
  assert.equal(pick({ ...MODEL, pointer: { x: 0, y: 31 }, settings: wide }), null)

  // enabled=false 时内核直接返回 null（调用方不必先判断）。
  assert.equal(
    pick({ ...MODEL, pointer: { x: 0, y: 0 }, settings: snapSettingsFromPrefs({ enabled: false }) }),
    null,
  )
})

test('类型优先级：端点 > 节点 > 中点（同距带内按类型裁决）', () => {
  // 端点与节点重合：端点赢，但命中仍能解析到同一个节点。
  const endpointWins = pick({ ...MODEL, pointer: { x: 0, y: 0 } })
  assert.equal(endpointWins.kind, 'endpoint')
  assert.equal(endpointWins.ref.jointId, 1)

  // 中点 (2,0,0) 与孤立节点 (2.004,0,0) 相距 0.4 px：节点优先级更高。
  const nodeWins = pick({
    nodes: [
      { id: 1, coords: [1, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
      { id: 3, coords: [2.004, 0, 0] },
    ],
    members: [{ id: 10, joints: [1, 2] }],
    pointer: { x: 200, y: 0 },
  })
  assert.equal(nodeWins.kind, 'node')
  assert.equal(nodeWins.id, '3')

  // 关掉端点/节点后只剩中点：证明类型开关真的参与裁决。
  const midpointOnly = pick({
    ...MODEL,
    pointer: { x: 100, y: 0 },
    settings: snapSettingsFromPrefs({ kinds: ['midpoint'] }),
  })
  assert.equal(midpointOnly.kind, 'midpoint')
  assert.deepEqual(midpointOnly.point, [1, 0, 0])
})

test('距离优先：1 px 外的孤立节点胜过 8 px 外的构件端点', () => {
  // 构件端点 i / j 在 8 px、100 px 外；孤立节点 3 在 1 px 外。同距带
  // （0.5 px）只包含节点 3，因此它按"距离优先"赢，即使端点优先级更高。
  const hit = pick({
    nodes: [
      { id: 1, coords: [0, 0.08, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [0.01, 0, 0] },
    ],
    members: [{ id: 10, joints: [1, 2] }],
    pointer: { x: 0, y: 0 },
  })
  assert.equal(hit.kind, 'node')
  assert.equal(hit.id, '3')
})

test('网格候选：0.1 m 取整；XZ 立面沿平面 u/v 取整（不是世界 X/Y）', () => {
  const xy = gridSnapCandidate({
    plane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
    point: [0.26, 0.34, 0],
    spacing: 0.1,
  })
  assert.equal(xy.kind, 'grid')
  assert.deepEqual(xy.point, [0.3, 0.3, 0])

  const xz = gridSnapCandidate({
    plane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1] },
    point: [0.26, 0, 0.34],
    spacing: 0.1,
  })
  assert.deepEqual(xz.point, [0.3, 0, 0.3], 'Y 不动、X 与 Z 取整')

  assert.equal(gridSnapCandidate({ plane: null, point: [0, 0, 0], spacing: 0 }), null)
  assert.equal(gridSnapCandidate({ plane: null, point: null, spacing: 1 }), null)
  assert.equal(
    gridSnapCandidate({ plane: null, point: [0.4, 0.6, 0], spacing: 1 }).point[0],
    0,
    '没有平面时退回内核的世界 X/Y 取整',
  )
})

test('网格候选参与 pick：类型开启时命中「网格」；关闭时落到工作平面兜底之外', () => {
  const settings = snapSettingsFromPrefs({ grid: true, radiusPx: 10 })
  const grid = { plane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] }, point: [0.26, 0.34, 0], spacing: 0.1 }
  const candidates = snapCandidatesAt({ ...MODEL, settings, grid })
  assert.equal(candidates.at(-1).kind, 'grid')
  assert.deepEqual(candidates.at(-1).point, [0.3, 0.3, 0])

  // 模型离光标很远（10 px 半径内没有几何候选），网格点就在光标处。
  const hit = pickStructSnap({
    candidates,
    view: project,
    pointer: { x: 30, y: 30 },
    settings,
  })
  assert.equal(hit.kind, 'grid')
  assert.equal(hit.snapped, true)

  // 关闭网格类型后同一个候选被内核过滤，不再命中。
  const withoutGrid = snapSettingsFromPrefs({ grid: false, radiusPx: 10 })
  assert.equal(
    pickStructSnap({ candidates, view: project, pointer: { x: 30, y: 30 }, settings: withoutGrid }),
    null,
  )
})

test('投影矩阵：world→clip 的 16 元矩阵可当 project 注入；相机背后返回 null', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const projector = createSnapProjector(identity, { width: 100, height: 100 })
  assert.deepEqual(projector([0, 0, 0]), [50, 50])
  assert.deepEqual(projector([0.5, 0, 0]), [75, 50])

  // THREE.Matrix4 形状（{elements}）也支持。
  const fromObject = createSnapProjector({ elements: identity }, { width: 100, height: 100 })
  assert.deepEqual(fromObject([0.5, 0, 0]), [75, 50])

  const behind = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1]
  assert.equal(createSnapProjector(behind, { width: 100, height: 100 })([0, 0, 0]), null)

  // 缺尺寸 / 非矩阵 / 投影函数抛错都只意味着不可见。
  assert.equal(createSnapProjector(identity, null)([0, 0, 0]), null)
  assert.equal(createSnapProjector({ hello: 1 }, null), null)
  const throwing = createSnapProjector(() => {
    throw new Error('boom')
  })
  assert.equal(throwing([0, 0, 0]), null)
})

test('空模型 / 非法输入：pick 返回 null，不抛异常', () => {
  assert.equal(pickStructSnap(), null)
  assert.equal(pickStructSnap({ nodes: [], members: [], view: project, pointer: { x: 0, y: 0 } }), null)
  assert.equal(pickStructSnap({ ...MODEL, view: null, pointer: { x: 0, y: 0 } }), null)
  assert.equal(pickStructSnap({ ...MODEL, view: project, pointer: null }), null)
  assert.equal(pickStructSnap({ ...MODEL, view: project, pointer: { x: Number.NaN, y: 0 } }), null)
  assert.deepEqual(snapCandidatesAt(), [])
})

test('pick 反查来源 ref：端点命中能落到 joint、中点能落到构件', () => {
  const endpoint = pick({ ...MODEL, pointer: { x: 0, y: 0 } })
  assert.deepEqual(endpoint.ref, {
    kind: 'endpoint',
    memberId: 10,
    end: 'i',
    jointId: 1,
  })
  const midpoint = pick({
    ...MODEL,
    pointer: { x: 100, y: 0 },
    settings: snapSettingsFromPrefs({ kinds: ['midpoint'] }),
  })
  assert.deepEqual(midpoint.ref, { kind: 'midpoint', memberId: 10 })
})

test('pickStructSnap 透传候选过滤：挡掉近节点后仍命中后面的可见节点', () => {
  const candidates = [
    { kind: 'node', point: [0, 0, 0], id: '1', ref: { kind: 'node', jointId: 1 } },
    { kind: 'node', point: [0.2, 0, 0], id: '2', ref: { kind: 'node', jointId: 2 } },
  ]
  const settings = snapSettingsFromPrefs({ radiusPx: 30 })
  const hit = pickStructSnap({
    candidates,
    view: project,
    pointer: { x: 0, y: 0 },
    settings,
    filter: (candidate) => candidate.id !== '1',
  })
  assert.equal(hit?.id, '2')
  assert.deepEqual(hit?.ref, { kind: 'node', jointId: 2 })
})

test('snapPointerAction：命中节点 / 端点短路拾取并落到 joint，其余走射线拾取', () => {
  assert.deepEqual(snapPointerAction(null), { type: 'pick' })
  assert.deepEqual(
    snapPointerAction({ kind: 'node', id: '7', snapped: true }),
    { type: 'select-node', id: 7 },
  )
  assert.deepEqual(
    snapPointerAction({
      kind: 'endpoint',
      id: '9',
      snapped: true,
      ref: { kind: 'endpoint', memberId: 10, end: 'j', jointId: 9 },
    }),
    { type: 'select-node', id: 9 },
  )
  // 中点 / 网格 / 工作平面兜底点都不改变选择语义。
  assert.deepEqual(snapPointerAction({ kind: 'midpoint', id: '10', snapped: true }), { type: 'pick' })
  assert.deepEqual(snapPointerAction({ kind: 'grid', snapped: true }), { type: 'pick' })
  assert.deepEqual(snapPointerAction({ kind: 'node', id: '7', snapped: false }), { type: 'pick' })
  assert.deepEqual(snapPointerAction({ kind: 'node', id: 'bad', snapped: true }), { type: 'pick' })
})

test('snapLabelText：类型 + 构件 id；没有 label 时只显示类型', () => {
  assert.equal(snapLabelText({ kind: 'endpoint', label: '12' }), '端点 12')
  assert.equal(snapLabelText({ kind: 'node' }), '节点')
  assert.equal(snapLabelText({ kind: 'node', label: '节点' }), '节点')
  assert.equal(snapLabelText({ kind: 'midpoint' }), '中点')
  assert.equal(snapLabelText({ kind: 'grid' }), '网格')
  assert.equal(snapLabelText(null), '')
})

test('snapSettingsFromPrefs：默认值、网格开关、类型集合、半径 clamp', () => {
  const defaults = snapSettingsFromPrefs()
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.radiusPx, 10)
  assert.deepEqual([...defaults.kinds].sort(), [...SNAP_GEOMETRY_KINDS].sort())
  assert.equal(defaults.kinds.has('grid'), false, '网格默认关（显式开启）')

  const withGrid = snapSettingsFromPrefs({ grid: true, radiusPx: 1000 })
  assert.equal(withGrid.kinds.has('grid'), true)
  assert.equal(withGrid.radiusPx, 30, '内核 clamp 上限')
  assert.equal(snapSettingsFromPrefs({ radiusPx: 1 }).radiusPx, 5, '内核 clamp 下限')
  assert.equal(snapSettingsFromPrefs({ enabled: false }).enabled, false)

  // 空类型集合是合法配置（几何全关，只剩网格开关）。
  assert.equal(snapSettingsFromPrefs({ kinds: [] }).kinds.size, 0)
  // 未知类型被内核过滤，不抛异常。
  const unknown = snapSettingsFromPrefs({ kinds: ['endpoint', 'tangent'] })
  assert.deepEqual([...unknown.kinds], ['endpoint'])
})


/* ───────────────── ADR-0070 M2：轴线捕捉候选 ───────────────── */

const AXIS_PROJECT = (point) => [point[0] * 100, point[1] * 100]

/** 浮点断言：采样折线/三角函数有 1e-15 级尾差。 */
function assertPoint(actual, expected, message) {
  assert.equal(actual.length, 3, message)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) < 1e-9,
      `${message}: [${actual.join(', ')}] ≉ [${expected.join(', ')}]`,
    )
  }
}

function axisCandidatesOf(axes, axesGeometry, settings) {
  return axisSnapCandidates({ axes, axesGeometry, settings })
}

test('轴线端点 / 弧长中点：label 带轴线名、id 是 axis:<id>:<kind>:<index>', () => {
  const axes = [
    {
      id: 1,
      name: 'A1',
      curve: { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
    },
  ]
  const axesGeometry = [
    { id: 1, visible: true, closed: false, points: [[0, 0, 0], [10, 0, 0]] },
  ]
  const { candidates, diagnostics } = axisCandidatesOf(axes, axesGeometry)
  const endpoints = candidates.filter((candidate) => candidate.kind === 'endpoint')
  assert.deepEqual(
    endpoints.map((candidate) => candidate.point),
    [[0, 0, 0], [10, 0, 0]],
  )
  assert.deepEqual(
    endpoints.map((candidate) => candidate.id),
    ['axis:1:endpoint:0', 'axis:1:endpoint:1'],
  )
  assert.deepEqual(
    endpoints.map((candidate) => candidate.ref.part),
    ['start', 'end'],
  )
  assert.equal(endpoints[0].label, '轴线 A1 · 端点')
  assert.equal(endpoints[0].fullLabel, true)
  assert.equal(endpoints[0].approximate, undefined)

  const midpoints = candidates.filter((candidate) => candidate.kind === 'midpoint')
  assert.equal(midpoints.length, 1)
  assertPoint(midpoints[0].point, [5, 0, 0], '直线弧长中点')
  assert.equal(midpoints[0].id, 'axis:1:midpoint:0')
  assert.equal(midpoints[0].label, '轴线 A1 · 中点')
  assert.equal(candidates.filter((candidate) => candidate.kind === 'center').length, 0)
  assert.equal(diagnostics.candidateCount, 3)
  assert.deepEqual(diagnostics.counts, {
    endpoint: 2,
    midpoint: 1,
    center: 0,
    quadrant: 0,
    intersection: 0,
  })
  assert.deepEqual(diagnostics.truncated, {
    total: false,
    intersections: false,
    pairs: false,
    segments: false,
  })
})

test('圆弧：圆心来自 curve.center，中点是弧长中点（不是两端点弦中点）', () => {
  const root2 = Math.SQRT2
  const samples = [[2, 0, 0], [root2, root2, 0], [0, 2, 0]]
  const axes = [
    {
      id: 2,
      name: 'A2',
      curve: {
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 2,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
    },
  ]
  const { candidates } = axisCandidatesOf(axes, [
    { id: 2, visible: true, closed: false, points: samples },
  ])
  const center = candidates.find((candidate) => candidate.kind === 'center')
  assertPoint(center.point, [0, 0, 0], '圆心从参数读')
  assert.equal(center.id, 'axis:2:center:0')
  assert.equal(center.label, '轴线 A2 · 圆心')

  const midpoint = candidates.find((candidate) => candidate.kind === 'midpoint')
  // 两段等长，半弧长正好落在中间采样点；弦中点是 [1,1,0]，必须不同。
  assertPoint(midpoint.point, [root2, root2, 0], '弧长中点')
  assert.ok(Math.abs(midpoint.point[0] - 1) > 0.1, '不是弦中点')
  const endpoints = candidates.filter((candidate) => candidate.kind === 'endpoint')
  assert.deepEqual(endpoints.map((candidate) => candidate.point), [
    [2, 0, 0],
    [0, 2, 0],
  ])
})

test('椭圆：圆心 + 4 个象限点考虑 xAxis rotation；圆弧不生成象限点', () => {
  const angle = Math.PI / 6
  const xAxis = [Math.cos(angle), Math.sin(angle), 0]
  const axes = [
    {
      id: 3,
      name: 'E1',
      curve: {
        kind: 'ellipse',
        center: [1, 2, 3],
        normal: [0, 0, 1],
        xAxis,
        majorRadius: 2,
        minorRadius: 1,
        startAngle: 0,
        endAngle: 2 * Math.PI,
      },
    },
  ]
  const { candidates } = axisCandidatesOf(axes, [
    { id: 3, visible: true, closed: true, points: [[1, 2, 3], [3, 2, 3]] },
  ])
  const center = candidates.find((candidate) => candidate.kind === 'center')
  assertPoint(center.point, [1, 2, 3], '椭圆圆心')
  const quadrants = candidates.filter((candidate) => candidate.kind === 'quadrant')
  assert.equal(quadrants.length, 4)
  const yAxis = [-Math.sin(angle), Math.cos(angle), 0]
  const expected = [
    [1 + 2 * xAxis[0], 2 + 2 * xAxis[1], 3],
    [1 + yAxis[0], 2 + yAxis[1], 3],
    [1 - 2 * xAxis[0], 2 - 2 * xAxis[1], 3],
    [1 - yAxis[0], 2 - yAxis[1], 3],
  ]
  for (let index = 0; index < 4; index += 1) {
    assertPoint(quadrants[index].point, expected[index], `象限 ${index}`)
    assert.equal(quadrants[index].id, `axis:3:quadrant:${index}`)
    assert.equal(quadrants[index].ref.quadrant, index)
    assert.equal(quadrants[index].label, '轴线 E1 · 象限')
  }

  // 圆弧不生成象限点（象限是椭圆参数化才有唯一四分之一点的类型）。
  const arc = axisCandidatesOf(
    [
      {
        id: 4,
        curve: {
          kind: 'arc',
          center: [0, 0, 0],
          normal: [0, 0, 1],
          radius: 1,
          startAngle: 0,
          endAngle: Math.PI,
        },
      },
    ],
    [{ id: 4, visible: true, closed: false, points: [[1, 0, 0], [0, 1, 0]] }],
  )
  assert.equal(arc.candidates.filter((candidate) => candidate.kind === 'quadrant').length, 0)
})

test('闭合折线：接缝点去重为一个端点；中点是含接缝段的弧长中点', () => {
  const square = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]]
  const axes = [
    { id: 5, name: '闭合', curve: { kind: 'polyline', vertices: square, closed: true } },
  ]
  const { candidates } = axisCandidatesOf(axes, [
    { id: 5, visible: true, closed: true, points: square },
  ])
  const endpoints = candidates.filter((candidate) => candidate.kind === 'endpoint')
  assert.equal(endpoints.length, 1, '闭合曲线首尾同点只生成一个接缝候选')
  assertPoint(endpoints[0].point, [0, 0, 0], '接缝点')
  assert.equal(endpoints[0].ref.part, 'seam')
  const midpoint = candidates.find((candidate) => candidate.kind === 'midpoint')
  // 周长 16 m，半周长 8 m 正好落在 (4,4,0)；不含接缝段的中点会错到 (4,4)。
  assertPoint(midpoint.point, [4, 4, 0], '闭合曲线弧长中点')
})

test('轴线交点：十字求交、平行无交点、同轴/重合不产生候选', () => {
  const axes = [
    { id: 1, name: 'H', curve: { kind: 'line', start: [0, 2, 0], end: [4, 2, 0] } },
    { id: 2, name: 'V', curve: { kind: 'line', start: [2, 0, 0], end: [2, 4, 0] } },
  ]
  const geometry = [
    { id: 1, visible: true, closed: false, points: [[0, 2, 0], [4, 2, 0]] },
    { id: 2, visible: true, closed: false, points: [[2, 0, 0], [2, 4, 0]] },
  ]
  const { candidates, diagnostics } = axisCandidatesOf(axes, geometry)
  const intersections = candidates.filter((candidate) => candidate.kind === 'intersection')
  assert.equal(intersections.length, 1)
  assertPoint(intersections[0].point, [2, 2, 0], '十字交点')
  assert.equal(intersections[0].approximate, true, '采样折线求交必须标近似')
  assert.equal(intersections[0].label, '轴线 H · 交点(≈)')
  assert.match(intersections[0].label, /≈/)
  assert.equal(intersections[0].id, 'axis:1:intersection:0')
  assert.deepEqual(intersections[0].ref, { kind: 'axis', axisId: 1, otherAxisId: 2 })
  assert.equal(diagnostics.counts.intersection, 1)
  assert.equal(diagnostics.pairChecks, 1)

  // 平行线：AABB 分离，无交点。
  const parallel = axisCandidatesOf(
    [
      { id: 1, curve: { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] } },
      { id: 2, curve: { kind: 'line', start: [0, 1, 0], end: [4, 1, 0] } },
    ],
    [
      { id: 1, visible: true, closed: false, points: [[0, 0, 0], [4, 0, 0]] },
      { id: 2, visible: true, closed: false, points: [[0, 1, 0], [4, 1, 0]] },
    ],
  )
  assert.equal(
    parallel.candidates.filter((candidate) => candidate.kind === 'intersection').length,
    0,
  )

  // 同轴/重合：AABB 重叠但方向平行，不产生"整段都是交点"的假候选。
  const collinear = axisCandidatesOf(
    [
      { id: 1, curve: { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] } },
      { id: 2, curve: { kind: 'line', start: [2, 0, 0], end: [6, 0, 0] } },
    ],
    [
      { id: 1, visible: true, closed: false, points: [[0, 0, 0], [4, 0, 0]] },
      { id: 2, visible: true, closed: false, points: [[2, 0, 0], [6, 0, 0]] },
    ],
  )
  assert.equal(
    collinear.candidates.filter((candidate) => candidate.kind === 'intersection').length,
    0,
  )
})

test('轴线显隐：逐轴 visible=false / 全局 showAxes=false / hiddenAxisIds 都不产生候选', () => {
  const axes = [
    { id: 1, name: 'A1', curve: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] } },
    { id: 2, name: 'A2', curve: { kind: 'line', start: [0, 1, 0], end: [2, 1, 0] } },
  ]
  const geometry = [
    { id: 1, visible: false, closed: false, points: [[0, 0, 0], [2, 0, 0]] },
    { id: 2, visible: true, closed: false, points: [[0, 1, 0], [2, 1, 0]] },
  ]
  assert.equal(isAxisSnapVisible(geometry[0], {}), false)
  assert.equal(isAxisSnapVisible(geometry[1], {}), true)
  assert.equal(isAxisSnapVisible(geometry[1], { showAxes: false }), false)
  assert.equal(isAxisSnapVisible(geometry[1], { hiddenAxisIds: new Set([2]) }), false)
  assert.equal(isAxisSnapVisible(geometry[1], { hiddenAxisIds: [2] }), false)

  const perAxis = axisCandidatesOf(axes, geometry)
  assert.deepEqual(perAxis.diagnostics.visibleAxisIds, [2])
  assert.equal(perAxis.diagnostics.hiddenAxisCount, 1)
  assert.equal(perAxis.candidates.some((candidate) => candidate.ref.axisId === 1), false)

  const globalOff = axisCandidatesOf(axes, geometry, undefined)
  // 直接传 options 的路径由 pick 集成覆盖；这里显式验证函数入参的三层口径。
  const hiddenByView = axisSnapCandidates({
    axes,
    axesGeometry: geometry,
    hiddenAxisIds: new Set([2]),
    showAxes: true,
  })
  assert.equal(hiddenByView.candidates.length, 0)
  const hiddenByGlobal = axisSnapCandidates({
    axes,
    axesGeometry: geometry,
    hiddenAxisIds: new Set(),
    showAxes: false,
  })
  assert.equal(hiddenByGlobal.candidates.length, 0)
  assert.equal(globalOff.diagnostics.visibleAxisCount, 1)
})

test('轴线候选上限：总数 2000 截断、交点 500 截断，诊断报告标志与计数', () => {
  // 700 条平行线 × 3（端点 2 + 中点 1）= 2100 > 2000。
  const manyAxes = []
  const manyGeometry = []
  for (let index = 0; index < 700; index += 1) {
    const y = index
    manyAxes.push({
      id: index + 1,
      name: `L${index + 1}`,
      curve: { kind: 'line', start: [0, y, 0], end: [1, y, 0] },
    })
    manyGeometry.push({
      id: index + 1,
      visible: true,
      closed: false,
      points: [[0, y, 0], [1, y, 0]],
    })
  }
  const total = axisCandidatesOf(manyAxes, manyGeometry)
  assert.equal(total.diagnostics.candidateCount, SNAP_AXIS_LIMITS.total)
  assert.equal(total.candidates.length, SNAP_AXIS_LIMITS.total)
  assert.equal(total.diagnostics.truncated.total, true)
  assert.equal(
    total.diagnostics.counts.endpoint + total.diagnostics.counts.midpoint,
    SNAP_AXIS_LIMITS.total,
  )

  // 40 横 × 40 竖 = 1600 个交点 > 500：只留 500 个，标志为 true。
  const gridAxes = []
  const gridGeometry = []
  for (let index = 0; index < 40; index += 1) {
    const id = index + 1
    gridAxes.push({
      id,
      name: `H${id}`,
      curve: { kind: 'line', start: [0, index, 0], end: [40, index, 0] },
    })
    gridGeometry.push({
      id,
      visible: true,
      closed: false,
      points: [[0, index, 0], [40, index, 0]],
    })
  }
  for (let index = 0; index < 40; index += 1) {
    const id = 100 + index
    gridAxes.push({
      id,
      name: `V${index}`,
      curve: { kind: 'line', start: [index, 0, 0], end: [index, 40, 0] },
    })
    gridGeometry.push({
      id,
      visible: true,
      closed: false,
      points: [[index, 0, 0], [index, 40, 0]],
    })
  }
  const limited = axisCandidatesOf(gridAxes, gridGeometry)
  assert.equal(limited.diagnostics.counts.intersection, SNAP_AXIS_LIMITS.intersections)
  assert.equal(limited.diagnostics.truncated.intersections, true)
  assert.equal(limited.diagnostics.candidateCount, 80 * 3 + SNAP_AXIS_LIMITS.intersections)
  assert.equal(limited.candidates.filter((candidate) => candidate.kind === 'intersection').length, 500)

  // 关掉交点类型：不生成、也不报交点截断（说明上限只约束实际生成）。
  const withoutIntersections = axisSnapCandidates({
    axes: gridAxes,
    axesGeometry: gridGeometry,
    settings: snapSettingsFromPrefs({ kinds: ['endpoint', 'midpoint'] }),
  })
  assert.equal(withoutIntersections.diagnostics.counts.intersection, 0)
  assert.equal(withoutIntersections.diagnostics.truncated.intersections, false)
})

test('轴线候选：id/label 稳定、名称缺省回落 #id、类型开关参与生成', () => {
  const axes = [{ id: 7, curve: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] } }]
  const geometry = [{ id: 7, visible: true, closed: false, points: [[0, 0, 0], [2, 0, 0]] }]
  const first = axisCandidatesOf(axes, geometry)
  const second = axisCandidatesOf(axes, geometry)
  assert.deepEqual(first, second, '同一输入两次生成逐字段一致')
  assert.equal(first.candidates[0].label, '轴线 #7 · 端点')
  assert.equal(new Set(first.candidates.map((candidate) => candidate.id)).size, first.candidates.length)

  const onlyMidpoint = axisSnapCandidates({
    axes,
    axesGeometry: geometry,
    settings: snapSettingsFromPrefs({ kinds: ['midpoint'] }),
  })
  assert.deepEqual(
    onlyMidpoint.candidates.map((candidate) => candidate.kind),
    ['midpoint'],
  )
})

test('pick 集成：轴线候选参与内核命中，fullLabel / approximate 透传', () => {
  const axes = [
    { id: 1, name: 'A1', curve: { kind: 'line', start: [0, 2, 0], end: [4, 2, 0] } },
    { id: 2, name: 'A2', curve: { kind: 'line', start: [2, 0, 0], end: [2, 4, 0] } },
  ]
  const axesGeometry = [
    { id: 1, visible: true, closed: false, points: [[0, 2, 0], [4, 2, 0]] },
    { id: 2, visible: true, closed: false, points: [[2, 0, 0], [2, 4, 0]] },
  ]
  const endpointSettings = snapSettingsFromPrefs({ kinds: ['endpoint'] })
  const endpoint = pick({
    nodes: [],
    members: [],
    axes,
    axesGeometry,
    pointer: { x: 0, y: 200 },
    settings: endpointSettings,
  })
  assert.equal(endpoint.kind, 'endpoint')
  assert.equal(endpoint.label, '轴线 A1 · 端点')
  assert.equal(endpoint.fullLabel, true)
  assert.equal(endpoint.approximate, undefined)
  assert.equal(endpoint.ref.axisId, 1)
  assert.equal(snapLabelText(endpoint), '轴线 A1 · 端点', 'fullLabel 不再二次拼类型')
  assert.deepEqual(snapPointerAction(endpoint), { type: 'pick' }, '轴线端点不短路成结点选择')

  const intersectionSettings = snapSettingsFromPrefs({ kinds: ['intersection'] })
  const intersection = pickStructSnap({
    candidates: axisSnapCandidates({ axes, axesGeometry, settings: intersectionSettings }).candidates,
    view: AXIS_PROJECT,
    pointer: { x: 200, y: 200 },
    settings: intersectionSettings,
  })
  assert.equal(intersection.kind, 'intersection')
  assert.equal(intersection.approximate, true)
  assert.equal(intersection.fullLabel, true)
  assert.equal(intersection.label, '轴线 A1 · 交点(≈)')
  assert.match(snapLabelText(intersection), /≈/)
  assert.equal(SNAP_AXIS_INTERSECTION_TOLERANCE, 1e-6)

  // `snapCandidatesAt` 也接受轴线参数（绘制/单次查询入口）。
  const all = snapCandidatesAt({
    nodes: [],
    members: [],
    axes,
    axesGeometry,
    settings: snapSettingsFromPrefs({ kinds: [...SNAP_AXIS_KINDS] }),
  })
  assert.ok(all.some((candidate) => candidate.kind === 'intersection'))
})

test('常量与默认值：SNAP_GEOMETRY_KINDS 按内核优先级，轴线类型默认全开', () => {
  assert.deepEqual([...SNAP_GEOMETRY_KINDS], [
    'endpoint',
    'intersection',
    'node',
    'quadrant',
    'center',
    'midpoint',
  ])
  assert.deepEqual([...SNAP_AXIS_KINDS], [
    'endpoint',
    'intersection',
    'quadrant',
    'center',
    'midpoint',
  ])
  assert.deepEqual([...SNAP_DEFAULT_KINDS], [...SNAP_GEOMETRY_KINDS])
  assert.equal(SNAP_AXIS_LIMITS.total, 2000)
  assert.equal(SNAP_AXIS_LIMITS.intersections, 500)
})

test('常量：网格间距 0.1 / 1 m，半径预设 5 / 10 / 20 px，默认 1 m', () => {
  assert.deepEqual([...SNAP_GRID_SPACINGS], [0.1, 1])
  assert.deepEqual([...SNAP_RADIUS_PRESETS], [5, 10, 20])
  assert.equal(SNAP_DEFAULT_GRID_SPACING, 1)
})

/* ───────────────────── M2：参照（只读底图）捕捉候选 ───────────────────── */

const REFERENCE_GEOMETRY = Object.freeze([
  Object.freeze({
    id: 'ref-1',
    name: '平面',
    status: 'ok',
    visible: true,
    color: '#8fb8d8',
    layers: [
      Object.freeze({
        name: 'L',
        color: '#8fb8d8',
        positions: Object.freeze([
          0, 0, 0, 1000, 0, 0,
          500, -500, 0, 500, 500, 0,
        ]),
      }),
    ],
    texts: Object.freeze([]),
  }),
  Object.freeze({
    id: 'ref-hidden',
    name: '隐藏',
    status: 'ok',
    visible: false,
    color: '#ffffff',
    layers: [
      Object.freeze({ name: 'L', positions: Object.freeze([0, 0, 0, 1, 0, 0]) }),
    ],
    texts: Object.freeze([]),
  }),
])

test('参照捕捉：端点 / 中点 / 交点进入候选；隐藏参照不生成', () => {
  const settings = snapSettingsFromPrefs({ kinds: [...SNAP_GEOMETRY_KINDS] })
  const result = referenceSnapCandidates({
    referencesGeometry: REFERENCE_GEOMETRY,
    showReferences: true,
    settings,
  })
  const byKind = (kind) => result.candidates.filter((candidate) => candidate.kind === kind)
  assert.equal(byKind('endpoint').length, 4, '两条线的四个端点')
  assert.equal(byKind('midpoint').length, 2)
  assert.equal(byKind('intersection').length, 1, '真交叉点只报一个')
  assert.equal(result.diagnostics.segmentCount, 2)
  assert.equal(result.diagnostics.truncated.total, false)
  assert.equal(SNAP_REFERENCE_LIMITS.total, 8000)

  const endpoint = byKind('endpoint')[0]
  assert.match(endpoint.id, /^reference:ref-1:endpoint:/u)
  assert.equal(endpoint.ref.kind, 'reference')
  assert.equal(endpoint.ref.referenceId, 'ref-1')
  assert.equal(endpoint.fullLabel, true)
  assert.match(endpoint.label, /参照 平面 · 端点/u)

  const midpoint = byKind('midpoint')[0]
  assert.match(midpoint.id, /^reference:ref-1:midpoint:/u)
  assert.equal(midpoint.ref.part, 'midpoint')

  const intersection = byKind('intersection')[0]
  assert.equal(intersection.approximate, true)
  assert.deepEqual(intersection.point, [500, 0, 0])
  assert.match(intersection.label, /交点/u)

  // 隐藏 / 全局关闭都不生成；参照只有 status ok 才参与。
  const hidden = referenceSnapCandidates({
    referencesGeometry: REFERENCE_GEOMETRY,
    showReferences: false,
    settings,
  })
  assert.equal(hidden.candidates.length, 0)
  const badStatus = referenceSnapCandidates({
    referencesGeometry: [
      { id: 'ref-error', status: 'error', visible: true, layers: [{ positions: [0, 0, 0, 1, 0, 0] }] },
    ],
    showReferences: true,
    settings,
  })
  assert.equal(badStatus.candidates.length, 0)
})

test('参照捕捉：类型开关 / buildSnapCandidates 接入；命中不被当作节点选择', () => {
  const endpointOnly = snapSettingsFromPrefs({ kinds: ['endpoint'] })
  const onlyEndpoints = referenceSnapCandidates({
    referencesGeometry: REFERENCE_GEOMETRY,
    showReferences: true,
    settings: endpointOnly,
  })
  assert.ok(onlyEndpoints.candidates.length > 0)
  assert.ok(onlyEndpoints.candidates.every((candidate) => candidate.kind === 'endpoint'))

  const all = buildSnapCandidates({
    nodes: [],
    members: [],
    referencesGeometry: REFERENCE_GEOMETRY,
    showReferences: true,
    settings: snapSettingsFromPrefs({ kinds: [...SNAP_GEOMETRY_KINDS] }),
  })
  const referenceEndpoint = all.find(
    (candidate) => candidate.ref?.kind === 'reference' && candidate.kind === 'endpoint',
  )
  assert.ok(referenceEndpoint !== undefined)
  assert.equal(typeof referenceEndpoint.id, 'string')
  // 参照端点只用于吸附定位：不能解析成 joint id 去选中结构节点。
  assert.deepEqual(snapPointerAction(referenceEndpoint), { type: 'pick' })
  assert.match(snapLabelText(referenceEndpoint), /^参照 平面 · 端点$/u)

  // snapCandidatesAt 也透传参照参数（绘制 / 单次查询入口）。
  const at = snapCandidatesAt({
    nodes: [],
    members: [],
    referencesGeometry: REFERENCE_GEOMETRY,
    showReferences: true,
    settings: snapSettingsFromPrefs({ kinds: [...SNAP_GEOMETRY_KINDS] }),
  })
  assert.ok(at.some((candidate) => candidate.ref?.kind === 'reference'))
})
