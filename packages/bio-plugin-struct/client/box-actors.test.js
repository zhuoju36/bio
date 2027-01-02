/**
 * 框选屏幕图元缓存（`box-actors.js`）的单元测试（无 three / 无 DOM）。
 *
 * 钉住三件事：
 *  - 图元构建与原 `screenActors` 同语义：结点/孤立节点顺序、同一构件多行
 *    去重、三角/四角板轮廓、隐藏过滤、轴线显隐；
 *  - 缓存：同一签名命中不重复投影；相机/几何/文档/隐藏/未激活/结点显示/
 *    轴线变化的任一字段都失效重建；
 *  - 缓存后的图元交给现有 `pickScreenBox` / `chooseBoxSelection`，窗口/交叉、
 *    节点/构件/板与"构件优先于轴线"的结果与改前一致。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { pickScreenBox } from '@building-in-one/bio-viewport'
import { chooseBoxSelection } from './axes-overlay.js'
import {
  boxActorCacheSignature,
  buildBoxScreenActors,
  createBoxActorCache,
} from './box-actors.js'

/** 测试投影：世界 xy 直接当屏幕像素；缺坐标/NaN/相机背后（z<=0）返回 null。 */
const projectXY = (point) => {
  if (!Array.isArray(point) || point.length < 3) return null
  if (![point[0], point[1], point[2]].every(Number.isFinite)) return null
  if (point[2] < 0) return null
  return [point[0], point[1]]
}

const geometry = () => ({
  nodes: [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [5, 5, 0] },
    { id: 0, coords: [1, 1, 0] }, // 非法 id
    { id: 3, coords: [1, 1, 0] }, // 隐藏
    { id: 6, coords: [2, 2, -1] }, // 相机背后
  ],
  members: [
    { id: 10, from: [0, 0, 0], to: [10, 0, 0] },
    { id: 20, corners: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] },
    // 同一块板的另一 shell 单元：不能重复投影/重复出边。
    { id: 20, corners: [[1, 1, 0], [2, 1, 0], [2, 2, 0], [1, 2, 0]] },
    { id: 30, from: [0, 0, 0], to: [1, 1, 0] }, // 隐藏
    { id: 40, corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] },
    { id: 50, from: [0, 0, 0], to: [Number.NaN, 0, 0] }, // 坏坐标
  ],
})

const inputFor = (extra = {}) => ({
  nodes: geometry().nodes,
  isolatedJoints: [{ id: 4, coords: [9, 9, 0] }],
  members: geometry().members,
  showNodes: true,
  isSelectableNode: (id) => id !== 3,
  isSelectableMember: (id) => id !== 30,
  isPlateMember: (member) => Array.isArray(member.corners),
  cornersOf: (member) => member.corners,
  axesGeometry: [
    { id: 101, visible: true, closed: false, points: [[0, 0, 0], [10, 0, 0]] },
    { id: 102, visible: true, closed: false, points: [[0, 0, 0], [10, 0, 0]] },
  ],
  showAxes: true,
  hiddenAxisIds: new Set([102]),
  ...extra,
})

test('buildBoxScreenActors：结点/孤立节点/构件/板/轴线与原 screenActors 同序同形', () => {
  const actors = buildBoxScreenActors(inputFor(), projectXY)
  // 结点：geometry.nodes 顺序 + 孤立节点；非法 id/隐藏/相机背后都不进。
  assert.deepEqual(
    actors.nodes,
    [
      { id: 1, point: [0, 0] },
      { id: 2, point: [5, 5] },
      { id: 4, point: [9, 9] },
    ],
    '节点顺序 = geometry.nodes 后接孤立节点，过滤隐藏与坏投影',
  )
  // 构件：按首次出现顺序；同 id 的第二个 shell 单元不再重复投影。
  const ids = actors.segments.map((segment) => segment.id)
  assert.deepEqual(ids, [10, 20, 20, 20, 20, 40, 40, 40], '线段顺序跟随构件顺序，板按角点闭合')
  assert.deepEqual(
    actors.segments.slice(1, 5).map((segment) => [segment.a, segment.b]),
    [
      [[0, 0], [10, 0]],
      [[10, 0], [10, 10]],
      [[10, 10], [0, 10]],
      [[0, 10], [0, 0]],
    ],
    '四角板 = 4 条闭合边',
  )
  assert.deepEqual(
    actors.segments.slice(5).map((segment) => [segment.a, segment.b]),
    [
      [[0, 0], [1, 0]],
      [[1, 0], [1, 1]],
      [[1, 1], [0, 0]],
    ],
    '三角板 = 3 条闭合边',
  )
  // 轴线：可见的 101 进图元，逐轴隐藏的 102 不进。
  assert.deepEqual(actors.axes, [{ id: 101, a: [0, 0], b: [10, 0] }])
})

test('buildBoxScreenActors：showNodes=false 只藏结点与孤立节点，构件仍可框选', () => {
  const actors = buildBoxScreenActors(inputFor({ showNodes: false }), projectXY)
  assert.deepEqual(actors.nodes, [])
  assert.equal(actors.segments.length, 8, '构件线段不受结点显示开关影响')
  // 全局关闭轴线时不投任何轴线。
  const noAxes = buildBoxScreenActors(inputFor({ showAxes: false }), projectXY)
  assert.deepEqual(noAxes.axes, [])
})

test('buildBoxScreenActors：窗口/交叉、节点/构件/板与轴线优先级沿用 pickScreenBox 语义', () => {
  const actors = buildBoxScreenActors(inputFor(), projectXY)
  // 小框 [−1,6]：结点 1(0,0)/2(5,5) 在内，4(9,9) 在外；10(到 x=10) 与 20(到 10)
  // 只被部分压住，window 不选；40 三角形全在框内 → window 选中。
  const box = { left: -1, top: -1, right: 6, bottom: 6 }
  const windowPick = pickScreenBox(actors, box, 'window')
  assert.deepEqual(windowPick.points, [1, 2])
  assert.deepEqual(windowPick.segments, [40], 'window 只选完全包含的边')

  const crossingPick = pickScreenBox(actors, box, 'crossing')
  assert.deepEqual(crossingPick.points, [1, 2])
  assert.deepEqual(crossingPick.segments, [10, 20, 40], 'crossing 按首次出现顺序输出')

  // 过滤回调在 pick 结果上再过滤（隐藏对象即使残留也不会被选中）。
  assert.deepEqual(pickScreenBox(actors, box, 'crossing', (id) => id !== 20).segments, [10, 40])

  // 轴线用同一个矩形判一次；构件与轴线同时命中时构件优先。
  const axisPick = pickScreenBox({ points: [], segments: actors.axes }, box, 'crossing')
  assert.deepEqual(axisPick.segments, [101])
  assert.deepEqual(
    chooseBoxSelection({ memberIds: crossingPick.segments, axisIds: axisPick.segments }),
    { kind: 'member', ids: [10, 20, 40] },
    '构件优先于轴线',
  )
  assert.deepEqual(chooseBoxSelection({ memberIds: [], axisIds: axisPick.segments }), {
    kind: 'axis',
    ids: [101],
  })
})

test('boxActorCache：同一签名命中不重复投影，build 不再调用', () => {
  const cache = createBoxActorCache()
  let projections = 0
  const project = (point) => {
    projections += 1
    return projectXY(point)
  }
  const input = inputFor()
  const signature = {
    cameraKey: 'cam-a',
    geometry: input.members,
    document: { id: 'doc-a' },
    hiddenKey: '',
    inactiveKey: '',
    hiddenNodesKey: '',
    showNodes: true,
    axesGeometry: input.axesGeometry,
    showAxes: true,
    hiddenAxesKey: '102',
  }
  const first = cache.get(signature, () => buildBoxScreenActors(input, project))
  assert.equal(first.hit, false)
  assert.equal(cache.stats().builds, 1)
  assert.ok(projections > 0)
  const projectedOnce = projections

  // 第二次：同一相机/几何/显隐；即使签名对象是新字面量也必须命中。
  const second = cache.get({ ...signature }, () => {
    throw new Error('缓存命中时不应调用 build')
  })
  assert.equal(second.hit, true)
  assert.equal(second.actors, first.actors, '命中返回同一份 actor 数组（零重建）')
  assert.equal(projections, projectedOnce, '命中不再做任何点投影')
  assert.deepEqual(cache.stats(), { builds: 1, reuses: 1, hits: 1, misses: 1 })

  // 相机变化（旋转/缩放/平移）→ 失效重建。
  const rotated = cache.get({ ...signature, cameraKey: 'cam-b' }, () =>
    buildBoxScreenActors(input, project),
  )
  assert.equal(rotated.hit, false)
  assert.notEqual(rotated.actors, first.actors)
  assert.equal(projections, projectedOnce * 2, '相机变化后重新投影一次')
  assert.equal(cache.stats().builds, 2)
})

test('boxActorCache：每个签名维度变化都失效（几何/文档/隐藏/未激活/结点/轴线）', () => {
  const cache = createBoxActorCache()
  let built = 0
  const build = () => {
    built += 1
    return { nodes: [], segments: [], axes: [], sequence: built }
  }
  const base = {
    cameraKey: 'cam',
    geometry: { id: 'geo-a' },
    document: { id: 'doc-a' },
    hiddenKey: '',
    inactiveKey: '',
    hiddenNodesKey: '',
    showNodes: true,
    axesGeometry: [{ id: 1 }],
    showAxes: true,
    hiddenAxesKey: '',
  }
  const initial = cache.get(base, build)
  assert.equal(initial.hit, false)
  assert.equal(built, 1, 'build 由 cache 调用一次')

  const mutations = [
    ['cameraKey', 'cam-2'],
    ['geometry', { id: 'geo-b' }],
    ['document', { id: 'doc-b' }],
    ['hiddenKey', '3,7'],
    ['inactiveKey', '9'],
    ['hiddenNodesKey', '4,8'],
    ['showNodes', false],
    ['axesGeometry', [{ id: 2 }]],
    ['showAxes', false],
    ['hiddenAxesKey', '1'],
  ]
  let signature = { ...base }
  for (const [field, value] of mutations) {
    signature = { ...signature, [field]: value }
    const result = cache.get(signature, build)
    assert.equal(result.hit, false, `${field} 变化必须失效`)
  }
  assert.equal(cache.stats().builds, 1 + mutations.length)
  assert.equal(built, 1 + mutations.length)
  assert.equal(cache.stats().reuses, 0)
  // 相同字段再次查询（不改任何字段）应命中最后一次结果。
  const same = cache.get({ ...signature }, () => {
    throw new Error('不应重建')
  })
  assert.equal(same.hit, true)
  assert.equal(cache.stats().reuses, 1)
  cache.clear()
  assert.equal(cache.get(signature, () => ({ nodes: [], segments: [], axes: [] })).hit, false)
})

test('boxActorCache：签名规范化默认值，showNodes/showAxes 缺省为 true', () => {
  assert.deepEqual(boxActorCacheSignature(null), {
    cameraKey: null,
    geometry: null,
    document: null,
    hiddenKey: null,
    inactiveKey: null,
    hiddenNodesKey: null,
    showNodes: true,
    axesGeometry: null,
    showAxes: true,
    hiddenAxesKey: null,
  })
  assert.equal(boxActorCacheSignature({ showNodes: false }).showNodes, false)
  assert.equal(boxActorCacheSignature({ showAxes: false }).showAxes, false)
})

test('buildBoxScreenActors：体块按全部棱边投影，非法体块不退回首棱线段', () => {
  const solid = { id: 60, from: [0, 0, 0], to: [1, 0, 0] }
  const badSolid = { id: 61, from: [0, 0, 0], to: [1, 0, 0] }
  const actors = buildBoxScreenActors(
    inputFor({
      members: [solid, badSolid],
      isPlateMember: () => false,
      solidEdgesOf: (member) => {
        if (member.id === 61) return []
        return [
          { from: [0, 0, 0], to: [1, 0, 0] },
          { from: [1, 0, 0], to: [1, 1, 0] },
          { from: [1, 1, 0], to: [0, 1, 0] },
          { from: [0, 1, 0], to: [0, 0, 0] },
          { from: [0, 0, 0], to: [0, 0, 1] },
        ]
      },
    }),
    projectXY,
  )
  const solidSegments = actors.segments.filter((segment) => segment.id === 60)
  assert.equal(solidSegments.length, 5, '回调给几条棱就投影几条，不是只有首棱一条')
  assert.deepEqual(
    solidSegments.map((segment) => [segment.a, segment.b]),
    [
      [[0, 0], [1, 0]],
      [[1, 0], [1, 1]],
      [[1, 1], [0, 1]],
      [[0, 1], [0, 0]],
      [[0, 0], [0, 0]],
    ],
  )
  assert.equal(
    actors.segments.some((segment) => segment.id === 61),
    false,
    '回调返回空数组（顶点非法）时不能退回 from→to 假线段',
  )
})

test('buildBoxScreenActors：细分体块的多个单元行共享 member.id 时累积全部棱边，框选第 2 单元可命中', () => {
  const elem1 = { id: 70, elementId: 701, from: [0, 0, 0], to: [1, 0, 0] }
  const elem2 = { id: 70, elementId: 702, from: [10, 0, 0], to: [11, 0, 0] }
  const actors = buildBoxScreenActors(
    inputFor({
      nodes: [],
      isolatedJoints: [],
      members: [elem1, elem2],
      isPlateMember: () => false,
      solidEdgesOf: (member) =>
        member.elementId === 701
          ? [
              { from: [0, 0, 0], to: [1, 0, 0] },
              { from: [1, 0, 0], to: [1, 1, 0] },
            ]
          : [
              { from: [10, 0, 0], to: [11, 0, 0] },
              { from: [11, 0, 0], to: [11, 1, 0] },
            ],
    }),
    projectXY,
  )
  const solidSegments = actors.segments.filter((segment) => segment.id === 70)
  assert.equal(solidSegments.length, 4, '两个细分体块单元的棱边必须全部累积，不能只投影第 1 个单元')
  assert.deepEqual(
    solidSegments.map((segment) => [segment.a, segment.b]),
    [
      [[0, 0], [1, 0]],
      [[1, 0], [1, 1]],
      [[10, 0], [11, 0]],
      [[11, 0], [11, 1]],
    ],
  )
  // 只框住第 2 个单元所在区域（远离第 1 个单元）：crossing 必须选中构件 70。
  const pickElem2 = pickScreenBox(actors, { left: 9, top: -1, right: 12, bottom: 2 }, 'crossing')
  assert.deepEqual(pickElem2.segments, [70])
})
