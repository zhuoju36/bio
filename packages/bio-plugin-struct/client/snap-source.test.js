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
  SNAP_DEFAULT_GRID_SPACING,
  SNAP_GEOMETRY_KINDS,
  SNAP_GRID_SPACINGS,
  SNAP_RADIUS_PRESETS,
  buildSnapCandidates,
  collectSnapNodes,
  createSnapProjector,
  gridSnapCandidate,
  pickStructSnap,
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

test('常量：网格间距 0.1 / 1 m，半径预设 5 / 10 / 20 px，默认 1 m', () => {
  assert.deepEqual([...SNAP_GRID_SPACINGS], [0.1, 1])
  assert.deepEqual([...SNAP_RADIUS_PRESETS], [5, 10, 20])
  assert.equal(SNAP_DEFAULT_GRID_SPACING, 1)
})
