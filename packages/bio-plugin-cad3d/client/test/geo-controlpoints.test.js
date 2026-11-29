/**
 * 控制点（阶段 A）纯函数测试：分组拓扑、控制网、插入/删除规格、焦点与面板文案。
 *
 * 这些测试**不依赖 DOM/three/服务端**：文档对象直接手写，断言的是
 * “这个 kind 有几组/哪些点/能不能增删/增删后补丁长什么样”。真正的写入
 * （一次脚本事务 = 一条 undo）由 `index.js` 的动作与真机验收覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  controlNetSegments,
  controlPointDragSpec,
  controlPointFocus,
  controlPointFocusObjectIds,
  controlPointGroups,
  controlPointPanelInfo,
  createControlPointState,
  deleteControlPointSpec,
  formatControlPointFocusText,
  formatControlPointState,
  insertControlPointSpec,
} from '../geo-controlpoints.js'

const LAYER = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

function makeDocument(objects, options = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...LAYER, ...(options.layer ?? {}) }],
    currentLayerId: 'ly-1',
    counters: options.counters ?? { point: 0, curve: 0, surface: 0, mesh: 0, layer: 1 },
    objects,
  }
}

const point = (id, position) => ({ kind: 'point', id, layerId: 'ly-1', point: position })

const line = (id, start, end) => ({ kind: 'line', id, layerId: 'ly-1', start, end })

const polyline = (id, points, closed = false) => ({
  kind: 'polyline',
  id,
  layerId: 'ly-1',
  points,
  closed,
})

const spline = (id, fitPoints, closed = false) => ({
  kind: 'spline',
  id,
  layerId: 'ly-1',
  fitPoints,
  closed,
})

const circle = (id, center) => ({
  kind: 'circle',
  id,
  layerId: 'ly-1',
  center,
  normal: [0, 0, 1],
  radius: 2,
})

const arc = (id, start, through, end) => ({
  kind: 'arc',
  id,
  layerId: 'ly-1',
  start,
  through,
  end,
})

const ellipse = (id, center) => ({
  kind: 'ellipse',
  id,
  layerId: 'ly-1',
  center,
  normal: [0, 0, 1],
  majorRadius: 3,
  minorRadius: 1,
  rotation: 0,
})

const trimmed = (id, source) => ({
  kind: 'trimmed-curve',
  id,
  layerId: 'ly-1',
  source,
  start: 0,
  end: 0.5,
})

const offset = (id, source) => ({
  kind: 'offset-curve',
  id,
  layerId: 'ly-1',
  source,
  distance: 0.5,
})

const planar = (id, origin, u, v) => ({
  kind: 'planar-surface',
  id,
  layerId: 'ly-1',
  origin,
  u,
  v,
})

const extrude = (id, profile) => ({
  kind: 'extrude-surface',
  id,
  layerId: 'ly-1',
  profile,
  vector: [0, 0, 2],
})

const loft = (id, sections) => ({
  kind: 'loft-surface',
  id,
  layerId: 'ly-1',
  sections,
})

const sweep = (id, profile, path) => ({
  kind: 'sweep-surface',
  id,
  layerId: 'ly-1',
  profile,
  path,
})

const patch = (id, boundaries) => ({
  kind: 'patch-surface',
  id,
  layerId: 'ly-1',
  boundaries,
})

const mesh = (id) => ({
  kind: 'mesh',
  id,
  layerId: 'ly-1',
  positionsBase64: '',
  indicesBase64: '',
  triangleCount: 0,
  vertexCount: 0,
})

/** 常见夹具：一条开放折线 + 一条样条 + 一个圆。 */
function polylineDocument(options = {}) {
  return makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [4, 0, 0]),
      point('pt-4', [6, 0, 0]),
      polyline('cv-1', ['pt-1', 'pt-2', 'pt-3', 'pt-4']),
    ],
    { counters: { point: 4, curve: 1, surface: 0, mesh: 0, layer: 1 }, ...options },
  )
}

/* ─────────────────────────── 分组拓扑 ─────────────────────────── */

test('controlPointGroups：line 一组两端点、只读；控制网 1 段', () => {
  const document = makeDocument(
    [point('pt-1', [0, 0, 0]), point('pt-2', [3, 0, 0]), line('cv-1', 'pt-1', 'pt-2')],
    { counters: { point: 2, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const info = controlPointGroups(document, 'cv-1')
  assert.equal(info.groups.length, 1)
  assert.deepEqual(info.groups[0].pointIds, ['pt-1', 'pt-2'])
  assert.equal(info.groups[0].kind, 'curve')
  assert.equal(info.groups[0].connect, true)
  assert.equal(info.editable, false)
  assert.match(info.reason, /直线/)
  assert.equal(controlNetSegments(document, 'cv-1').length, 1)
})

test('controlPointGroups：polyline 开放/闭合的控制网线段数', () => {
  const open = polylineDocument()
  const openInfo = controlPointGroups(open, 'cv-1')
  assert.equal(openInfo.groups.length, 1)
  assert.equal(openInfo.groups[0].label, '顶点')
  assert.equal(openInfo.groups[0].closed, false)
  assert.equal(openInfo.editable, true)
  assert.equal(controlNetSegments(open, 'cv-1').length, 3)

  const closed = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      polyline('cv-1', ['pt-1', 'pt-2', 'pt-3'], true),
    ],
    { counters: { point: 3, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  assert.equal(controlPointGroups(closed, 'cv-1').groups[0].closed, true)
  assert.equal(controlNetSegments(closed, 'cv-1').length, 3)
})

test('controlPointGroups：spline 用拟合点并标注；可增删', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [1, 1, 0]),
      point('pt-3', [2, 0, 0]),
      spline('cv-1', ['pt-1', 'pt-2', 'pt-3']),
    ],
    { counters: { point: 3, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const info = controlPointGroups(document, 'cv-1')
  assert.equal(info.groups[0].label, '拟合点')
  assert.equal(info.groups[0].pointIds.length, 3)
  assert.equal(info.editable, true)
  assert.equal(controlNetSegments(document, 'cv-1').length, 2)
})

test('controlPointGroups：圆/椭圆/弧只有定义点且不可增删，原因指向真 NURBS', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [1, 0, 0]),
      point('pt-3', [0, 1, 0]),
      circle('cv-1', 'pt-1'),
      ellipse('cv-2', 'pt-1'),
      arc('cv-3', 'pt-1', 'pt-2', 'pt-3'),
    ],
    { counters: { point: 3, curve: 3, surface: 0, mesh: 0, layer: 1 } },
  )
  const circleInfo = controlPointGroups(document, 'cv-1')
  assert.deepEqual(circleInfo.groups[0].pointIds, ['pt-1'])
  assert.equal(circleInfo.groups[0].connect, false)
  assert.equal(circleInfo.editable, false)
  assert.match(circleInfo.reason, /真 NURBS|半径不是控制点/)

  const ellipseInfo = controlPointGroups(document, 'cv-2')
  assert.equal(ellipseInfo.groups[0].pointIds.length, 1)
  assert.equal(ellipseInfo.editable, false)

  const arcInfo = controlPointGroups(document, 'cv-3')
  assert.deepEqual(arcInfo.groups[0].pointIds, ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(arcInfo.editable, false)
  assert.equal(controlNetSegments(document, 'cv-3').length, 0)
})

test('controlPointGroups：trimmed/offset 只读显示源链控制点', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      circle('cv-1', 'pt-1'),
      trimmed('cv-2', 'cv-1'),
      polyline('cv-3', ['pt-1', 'pt-2', 'pt-3'], true),
      offset('cv-4', 'cv-3'),
    ],
    { counters: { point: 3, curve: 4, surface: 0, mesh: 0, layer: 1 } },
  )
  const trimmedInfo = controlPointGroups(document, 'cv-2')
  assert.equal(trimmedInfo.groups.length, 1)
  assert.deepEqual(trimmedInfo.groups[0].pointIds, ['pt-1'])
  assert.equal(trimmedInfo.groups[0].readOnly, true)
  assert.equal(trimmedInfo.groups[0].sourceId, 'cv-1')
  assert.match(trimmedInfo.groups[0].label, /源 cv-1/)
  assert.equal(trimmedInfo.editable, false)

  const offsetInfo = controlPointGroups(document, 'cv-4')
  assert.deepEqual(offsetInfo.groups[0].pointIds, ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(offsetInfo.groups[0].readOnly, true)
  assert.match(offsetInfo.reason, /只读/)
})

test('controlPointGroups：矩形面 1 组三点并说明第 4 角为虚拟点', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      planar('sf-1', 'pt-1', 'pt-2', 'pt-3'),
    ],
    { counters: { point: 3, curve: 0, surface: 1, mesh: 0, layer: 1 } },
  )
  const info = controlPointGroups(document, 'sf-1')
  assert.equal(info.groups.length, 1)
  assert.deepEqual(info.groups[0].pointIds, ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(info.groups[0].kind, 'boundary')
  assert.match(info.groups[0].note, /虚拟/)
  assert.equal(controlNetSegments(document, 'sf-1').length, 2)
  assert.equal(info.editable, false)
})

test('controlPointGroups：拉伸/放样/扫掠/patch 的组数与 kind', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      point('pt-4', [0, 0, 3]),
      point('pt-5', [2, 0, 3]),
      point('pt-6', [0, 2, 3]),
      point('pt-7', [0, 0, 6]),
      point('pt-8', [2, 0, 6]),
      point('pt-9', [0, 2, 6]),
      point('pt-10', [9, 0, 0]),
      point('pt-11', [9, 1, 0]),
      point('pt-12', [10, 1, 0]),
      point('pt-13', [10, 2, 0]),
      point('pt-14', [9, 2, 0]),
      point('pt-15', [9, 3, 0]),
      point('pt-16', [10, 2, 0]),
      point('pt-17', [10, 3, 0]),
      extrude('sf-1', ['pt-1', 'pt-2', 'pt-3']),
      loft('sf-2', [
        ['pt-1', 'pt-2', 'pt-3'],
        ['pt-4', 'pt-5', 'pt-6'],
      ]),
      sweep(
        'sf-3',
        ['pt-1', 'pt-2', 'pt-3'],
        ['pt-7', 'pt-8', 'pt-9'],
      ),
      patch('sf-4', [
        ['pt-10', 'pt-11'],
        ['pt-12', 'pt-13'],
        ['pt-14', 'pt-15'],
        ['pt-16', 'pt-17'],
      ]),
    ],
    { counters: { point: 17, curve: 0, surface: 4, mesh: 0, layer: 1 } },
  )
  assert.equal(controlPointGroups(document, 'sf-1').groups[0].kind, 'profile')
  assert.equal(controlPointGroups(document, 'sf-1').groups[0].closed, true)

  const loftInfo = controlPointGroups(document, 'sf-2')
  assert.equal(loftInfo.groups.length, 2)
  assert.deepEqual(
    loftInfo.groups.map((group) => group.label),
    ['截面 1', '截面 2'],
  )
  assert.equal(loftInfo.groups.every((group) => group.kind === 'section'), true)

  const sweepInfo = controlPointGroups(document, 'sf-3')
  assert.equal(sweepInfo.groups.length, 2)
  assert.deepEqual(
    sweepInfo.groups.map((group) => group.kind),
    ['profile', 'path'],
  )
  assert.deepEqual(sweepInfo.groups[1].pointIds, ['pt-7', 'pt-8', 'pt-9'])
  // profile 与 path 等点数时才会画组间连线：profile 闭合 3 段 + path 2 段 + 组间 3 = 8。
  assert.equal(controlNetSegments(document, 'sf-3').length, 8)

  const patchInfo = controlPointGroups(document, 'sf-4')
  assert.equal(patchInfo.groups.length, 4)
  assert.equal(patchInfo.groups.every((group) => group.kind === 'boundary'), true)
})

test('controlPointGroups：放样控制网 = 各组折线 + 对应点连线', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      point('pt-4', [0, 0, 3]),
      point('pt-5', [2, 0, 3]),
      point('pt-6', [0, 2, 3]),
      loft('sf-1', [
        ['pt-1', 'pt-2', 'pt-3'],
        ['pt-4', 'pt-5', 'pt-6'],
      ]),
    ],
    { counters: { point: 6, curve: 0, surface: 1, mesh: 0, layer: 1 } },
  )
  // 每截面闭合三角形 3 段 × 2 + 组间 3 条 = 9。
  assert.equal(controlNetSegments(document, 'sf-1').length, 9)
})

test('controlPointGroups：mesh/point/未知对象给出可读原因且不抛异常', () => {
  const document = makeDocument(
    [point('pt-1', [0, 0, 0]), mesh('ms-1')],
    { counters: { point: 1, curve: 0, surface: 0, mesh: 1, layer: 1 } },
  )
  const meshInfo = controlPointGroups(document, 'ms-1')
  assert.deepEqual(meshInfo.groups, [])
  assert.equal(meshInfo.editable, false)
  assert.match(meshInfo.reason, /网格/)
  assert.deepEqual(controlNetSegments(document, 'ms-1'), [])

  const pointInfo = controlPointGroups(document, 'pt-1')
  assert.deepEqual(pointInfo.groups, [])
  assert.match(pointInfo.reason, /点对象本身/)

  const missing = controlPointGroups(document, 'nope')
  assert.equal(missing.editable, false)
  assert.match(missing.reason, /未找到/)
  assert.deepEqual(controlPointGroups(null, 'cv-1').groups, [])
})

test('controlNetSegments：缺失点引用只跳过该段，不抛异常', () => {
  const document = makeDocument(
    [point('pt-1', [0, 0, 0]), polyline('cv-1', ['pt-1', 'pt-404'])],
    { counters: { point: 1, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  assert.deepEqual(controlNetSegments(document, 'cv-1'), [])
})

/* ─────────────────────────── 插入规格 ─────────────────────────── */

test('insertControlPointSpec：折线插入相邻点中点，补丁引用预测的新点 id', () => {
  const document = polylineDocument()
  const spec = insertControlPointSpec(document, 'cv-1', 0, 1)
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.createPoints, [[3, 0, 0]])
  assert.deepEqual(spec.expectedPointIds, ['pt-5'])
  assert.equal(spec.insertIndex, 2)
  assert.equal(spec.focusPointId, 'pt-5')
  assert.deepEqual(spec.patches[0].patch.points, ['pt-1', 'pt-2', 'pt-5', 'pt-3', 'pt-4'])
})

test('insertControlPointSpec：开放折线最后一个点后面没有线段，拒绝并给原因', () => {
  const document = polylineDocument()
  const spec = insertControlPointSpec(document, 'cv-1', 0, 3)
  assert.equal(spec.ok, false)
  assert.match(spec.reason, /最后一个点/)
})

test('insertControlPointSpec：闭合折线最后一段回绕到首点', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      polyline('cv-1', ['pt-1', 'pt-2', 'pt-3'], true),
    ],
    { counters: { point: 3, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const spec = insertControlPointSpec(document, 'cv-1', 0, 2)
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.createPoints, [[0, 1, 0]])
  assert.deepEqual(spec.patches[0].patch.points, ['pt-1', 'pt-2', 'pt-3', 'pt-4'])
})

test('insertControlPointSpec：样条插入拟合点并使用 fitPoints 字段', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [4, 0, 0]),
      spline('cv-1', ['pt-1', 'pt-2', 'pt-3']),
    ],
    { counters: { point: 3, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const spec = insertControlPointSpec(document, 'cv-1', 0, 0)
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.createPoints, [[1, 0, 0]])
  assert.deepEqual(spec.patches[0].patch.fitPoints, ['pt-1', 'pt-4', 'pt-2', 'pt-3'])
})

test('insertControlPointSpec：放样所有截面同 index 插入（2 截面 → 2 个新点）', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      point('pt-4', [0, 0, 3]),
      point('pt-5', [2, 0, 3]),
      point('pt-6', [0, 2, 3]),
      loft('sf-1', [
        ['pt-1', 'pt-2', 'pt-3'],
        ['pt-4', 'pt-5', 'pt-6'],
      ]),
    ],
    { counters: { point: 6, curve: 0, surface: 1, mesh: 0, layer: 1 } },
  )
  const spec = insertControlPointSpec(document, 'sf-1', 0, 0)
  assert.equal(spec.ok, true)
  assert.equal(spec.createPoints.length, 2)
  assert.deepEqual(spec.createPoints, [
    [1, 0, 0],
    [1, 0, 3],
  ])
  assert.deepEqual(spec.expectedPointIds, ['pt-7', 'pt-8'])
  assert.deepEqual(spec.patches[0].patch.sections, [
    ['pt-1', 'pt-7', 'pt-2', 'pt-3'],
    ['pt-4', 'pt-8', 'pt-5', 'pt-6'],
  ])
  assert.equal(spec.focusPointId, 'pt-7')
})

test('insertControlPointSpec：放样截面点数不一致时拒绝，零写入', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      point('pt-4', [0, 0, 3]),
      point('pt-5', [2, 0, 3]),
      loft('sf-1', [
        ['pt-1', 'pt-2', 'pt-3'],
        ['pt-4', 'pt-5'],
      ]),
    ],
    { counters: { point: 5, curve: 0, surface: 1, mesh: 0, layer: 1 } },
  )
  const spec = insertControlPointSpec(document, 'sf-1', 0, 0)
  assert.equal(spec.ok, false)
  assert.match(spec.reason, /点数不一致/)
})

test('insertControlPointSpec：扫掠 profile/path 各自插入正确字段', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      point('pt-4', [5, 0, 0]),
      point('pt-5', [5, 5, 0]),
      point('pt-6', [5, 10, 0]),
      sweep(
        'sf-1',
        ['pt-1', 'pt-2', 'pt-3'],
        ['pt-4', 'pt-5', 'pt-6'],
      ),
    ],
    { counters: { point: 6, curve: 0, surface: 1, mesh: 0, layer: 1 } },
  )
  const profileSpec = insertControlPointSpec(document, 'sf-1', 0, 0)
  assert.equal(profileSpec.ok, true)
  assert.deepEqual(profileSpec.patches[0].patch.profile, ['pt-1', 'pt-7', 'pt-2', 'pt-3'])
  assert.equal(profileSpec.patches[0].patch.path, undefined)

  const pathSpec = insertControlPointSpec(document, 'sf-1', 1, 0)
  assert.equal(pathSpec.ok, true)
  assert.deepEqual(pathSpec.patches[0].patch.path, ['pt-4', 'pt-7', 'pt-5', 'pt-6'])
  assert.equal(pathSpec.patches[0].patch.profile, undefined)
})

test('insertControlPointSpec：patch 只给目标边界加点，其它边界保持不变', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [2, 2, 0]),
      point('pt-4', [0, 2, 0]),
      patch('sf-1', [
        ['pt-1', 'pt-2'],
        ['pt-3', 'pt-4'],
      ]),
    ],
    { counters: { point: 4, curve: 0, surface: 1, mesh: 0, layer: 1 } },
  )
  const spec = insertControlPointSpec(document, 'sf-1', 0, 0)
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.createPoints, [[1, 0, 0]])
  assert.deepEqual(spec.patches[0].patch.boundaries, [
    ['pt-1', 'pt-5', 'pt-2'],
    ['pt-3', 'pt-4'],
  ])
})

test('insertControlPointSpec：不可增删类型/越界序号/缺失点都拒绝并给原因', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      circle('cv-1', 'pt-1'),
      polyline('cv-2', ['pt-1', 'pt-404']),
      line('cv-3', 'pt-1', 'pt-2'),
    ],
    { counters: { point: 2, curve: 3, surface: 0, mesh: 0, layer: 1 } },
  )
  assert.match(insertControlPointSpec(document, 'cv-1', 0, 0).reason, /真 NURBS|半径/)
  assert.match(insertControlPointSpec(document, 'cv-3', 0, 0).reason, /直线/)
  assert.match(insertControlPointSpec(document, 'cv-2', 5, 0).reason, /超出范围/)
  assert.match(insertControlPointSpec(document, 'cv-2', 0, 9).reason, /超出范围/)
  assert.match(insertControlPointSpec(document, 'nope', 0, 0).reason, /未找到/)
  const missing = insertControlPointSpec(document, 'cv-2', 0, 0)
  assert.equal(missing.ok, false)
  assert.match(missing.reason, /缺少点坐标/)
})

/* ─────────────────────────── 删除规格 ─────────────────────────── */

test('deleteControlPointSpec：折线删点、最小 2 点约束', () => {
  const document = polylineDocument()
  const spec = deleteControlPointSpec(document, 'cv-1', 0, 1)
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.patches[0].patch.points, ['pt-1', 'pt-3', 'pt-4'])
  assert.deepEqual(spec.removedPointIds, ['pt-2'])
  assert.deepEqual(spec.deleteIds, ['pt-2'], '孤立点对象随删除一起删')
  assert.equal(spec.neighborPointId, 'pt-3')

  const two = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      polyline('cv-1', ['pt-1', 'pt-2']),
    ],
    { counters: { point: 2, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const refused = deleteControlPointSpec(two, 'cv-1', 0, 0)
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /至少 2 点/)
})

test('deleteControlPointSpec：闭合折线最少 3 点；闭合样条同理', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [0, 2, 0]),
      polyline('cv-1', ['pt-1', 'pt-2', 'pt-3'], true),
      spline('cv-2', ['pt-1', 'pt-2', 'pt-3'], true),
    ],
    { counters: { point: 3, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  const refused = deleteControlPointSpec(document, 'cv-1', 0, 0)
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /闭合轮廓至少 3 点/)
  assert.equal(deleteControlPointSpec(document, 'cv-2', 0, 0).ok, false)
})

test('deleteControlPointSpec：共享点只解除引用、不删点对象', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [4, 0, 0]),
      point('pt-4', [6, 0, 0]),
      polyline('cv-1', ['pt-1', 'pt-2', 'pt-3']),
      line('cv-2', 'pt-2', 'pt-4'),
    ],
    { counters: { point: 4, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  const spec = deleteControlPointSpec(document, 'cv-1', 0, 1)
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.deleteIds, [])
  assert.deepEqual(spec.patches[0].patch.points, ['pt-1', 'pt-3'])
})

test('deleteControlPointSpec：放样所有截面同 index 删除', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [2, 2, 0]),
      point('pt-4', [0, 2, 0]),
      point('pt-5', [0, 0, 3]),
      point('pt-6', [2, 0, 3]),
      point('pt-7', [2, 2, 3]),
      point('pt-8', [0, 2, 3]),
      loft('sf-1', [
        ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
        ['pt-5', 'pt-6', 'pt-7', 'pt-8'],
      ]),
    ],
    { counters: { point: 8, curve: 0, surface: 1, mesh: 0, layer: 1 } },
  )
  const spec = deleteControlPointSpec(document, 'sf-1', 0, 1)
  assert.equal(spec.ok, true)
  assert.deepEqual(spec.patches[0].patch.sections, [
    ['pt-1', 'pt-3', 'pt-4'],
    ['pt-5', 'pt-7', 'pt-8'],
  ])
  assert.deepEqual(spec.removedPointIds, ['pt-2', 'pt-6'])
  assert.equal(spec.deleteIds.length, 2)
  assert.equal(spec.neighborPointId, 'pt-3')
})

test('deleteControlPointSpec：patch 边界最少 2 点；扫掠 path 最少 2 点', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      point('pt-3', [2, 2, 0]),
      point('pt-4', [0, 2, 0]),
      point('pt-5', [5, 0, 0]),
      point('pt-6', [5, 5, 0]),
      patch('sf-1', [
        ['pt-1', 'pt-2'],
        ['pt-3', 'pt-4'],
      ]),
      sweep('sf-2', ['pt-1', 'pt-2', 'pt-3'], ['pt-5', 'pt-6']),
    ],
    { counters: { point: 6, curve: 0, surface: 2, mesh: 0, layer: 1 } },
  )
  assert.match(deleteControlPointSpec(document, 'sf-1', 0, 0).reason, /至少 2 点/)
  assert.match(deleteControlPointSpec(document, 'sf-2', 1, 0).reason, /至少 2 点/)
})

test('deleteControlPointSpec：不可增删类型/越界序号拒绝并给原因', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      circle('cv-1', 'pt-1'),
      line('cv-2', 'pt-1', 'pt-2'),
    ],
    { counters: { point: 2, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  assert.match(deleteControlPointSpec(document, 'cv-1', 0, 0).reason, /真 NURBS|半径/)
  assert.match(deleteControlPointSpec(document, 'cv-2', 0, 0).reason, /直线/)
  assert.match(deleteControlPointSpec(document, 'nope', 0, 0).reason, /未找到/)
  const polylineDocumentValue = polylineDocument()
  assert.match(
    deleteControlPointSpec(polylineDocumentValue, 'cv-1', 0, 99).reason,
    /超出范围/,
  )
  assert.match(deleteControlPointSpec(polylineDocumentValue, 'cv-1', 9, 0).reason, /超出范围/)
})

/* ─────────────────────── 焦点 / 面板 / 状态 ─────────────────────── */

test('controlPointFocus：选中控制点时解析到所属对象/组/序号', () => {
  const document = polylineDocument()
  const focus = controlPointFocus(document, ['pt-2'])
  assert.equal(focus.ok, true)
  assert.equal(focus.objectId, 'cv-1')
  assert.equal(focus.groupIndex, 0)
  assert.equal(focus.pointIndex, 1)
  assert.equal(focus.pointId, 'pt-2')
  assert.equal(focus.editable, true)

  const objectOnly = controlPointFocus(document, ['cv-1'])
  assert.equal(objectOnly.ok, true)
  assert.equal(objectOnly.pointIndex, null)
  assert.equal(objectOnly.groupIndex, 0)

  const none = controlPointFocus(document, [])
  assert.equal(none.ok, false)
  assert.match(none.reason, /先选中/)
})

test('controlPointFocusObjectIds：选中底层点后仍把引用它的对象纳入控制点显示', () => {
  const document = polylineDocument()
  assert.deepEqual(controlPointFocusObjectIds(document, ['cv-1']), ['cv-1'])
  assert.deepEqual(controlPointFocusObjectIds(document, ['pt-2']), ['cv-1'])
  assert.deepEqual(controlPointFocusObjectIds(document, []), [])
})

test('controlPointPanelInfo：关/开、可增删与不可增删原因、隐藏对象不计数', () => {
  const off = controlPointPanelInfo(polylineDocument(), ['cv-1'], false)
  assert.equal(off.text, '控制点：关')
  assert.equal(off.enabled, false)

  const editable = controlPointPanelInfo(polylineDocument(), ['cv-1'], true)
  assert.equal(editable.text, '控制点：开 · 1 对象 / 1 组 / 4 点 · 可增删')
  assert.equal(editable.editable, true)
  assert.equal(editable.pointCount, 4)
  assert.equal(editable.groupCount, 1)
  assert.equal(editable.groupRows[0].label, '顶点')

  const circleDocument = makeDocument(
    [point('pt-1', [0, 0, 0]), circle('cv-1', 'pt-1')],
    { counters: { point: 1, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const lockedDown = controlPointPanelInfo(circleDocument, ['cv-1'], true)
  assert.match(lockedDown.text, /不可增删/)
  assert.match(lockedDown.reason, /真 NURBS|半径/)

  const meshDocument = makeDocument([mesh('ms-1')], {
    counters: { point: 0, curve: 0, surface: 0, mesh: 1, layer: 1 },
  })
  const meshInfo = controlPointPanelInfo(meshDocument, ['ms-1'], true)
  assert.match(meshInfo.text, /不可增删/)
  assert.match(meshInfo.reason, /网格/)
  assert.equal(meshInfo.objectCount, 1)
  assert.equal(meshInfo.groupCount, 0)

  const hidden = structuredClone(polylineDocument())
  hidden.objects.at(-1).style = { visible: false }
  const hiddenInfo = controlPointPanelInfo(hidden, ['cv-1'], true)
  assert.equal(hiddenInfo.objectCount, 0)
  assert.equal(hiddenInfo.pointCount, 0)
  assert.match(hiddenInfo.detail, /隐藏\/锁定对象不显示/)
})

test('formatControlPointState 与 createControlPointState：开关/切换/订阅', () => {
  assert.equal(formatControlPointState(true), '控制点：开')
  assert.equal(formatControlPointState(false), '控制点：关')
  assert.equal(formatControlPointState(undefined), '控制点：关')

  const state = createControlPointState()
  assert.equal(state.get().enabled, false)
  const seen = []
  const unsubscribe = state.subscribe((value) => seen.push(value.enabled))
  state.setEnabled(true)
  state.setEnabled(true)
  state.toggle()
  assert.deepEqual(seen, [true, false])
  assert.equal(state.get().enabled, false)
  unsubscribe()
  state.toggle()
  assert.deepEqual(seen, [true, false])
  assert.equal(state.get().enabled, true)
})

/* ─────────────── v3 曲线：虚拟控制点（曲线自带坐标） ─────────────── */

/** v3 夹具：一条曲线族对象，无 point 对象。 */
function coordinateDocument(objects) {
  return makeDocument(objects, {
    counters: {
      point: 0,
      curve: objects.filter((object) => object.id.startsWith('cv-')).length,
      surface: 0,
      mesh: 0,
      layer: 1,
    },
  })
}

const v3line = {
  kind: 'line',
  id: 'cv-1',
  layerId: 'ly-1',
  start: [0, 0, 0],
  end: [3, 4, 0],
}

test('v3 line：虚拟端点带 curveId/groupIndex/pointIndex/position/kind，控制网 1 段', () => {
  const document = coordinateDocument([v3line])
  const info = controlPointGroups(document, 'cv-1')
  assert.equal(info.groups.length, 1)
  assert.equal(info.groups[0].virtual, true)
  assert.deepEqual(info.groups[0].pointIds, [])
  assert.equal(info.groups[0].points.length, 2)
  assert.deepEqual(
    info.groups[0].points.map((point) => ({
      curveId: point.curveId,
      groupIndex: point.groupIndex,
      pointIndex: point.pointIndex,
      position: point.position,
      kind: point.kind,
    })),
    [
      { curveId: 'cv-1', groupIndex: 0, pointIndex: 0, position: [0, 0, 0], kind: 'start' },
      { curveId: 'cv-1', groupIndex: 0, pointIndex: 1, position: [3, 4, 0], kind: 'end' },
    ],
  )
  assert.equal(info.editable, false)
  assert.match(info.reason, /直线/)
  assert.equal(controlNetSegments(document, 'cv-1').length, 1)
})

test('v3 polyline：顶点虚拟、闭合补首点标记；可插入/删除且不改 point 对象', () => {
  const document = coordinateDocument([
    {
      kind: 'polyline',
      id: 'cv-1',
      layerId: 'ly-1',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
      ],
      closed: true,
    },
  ])
  const info = controlPointGroups(document, 'cv-1')
  assert.equal(info.groups[0].closed, true)
  assert.equal(info.groups[0].points[0].closedAnchor, true)
  assert.equal(info.groups[0].points.length, 3)
  assert.equal(info.editable, true)
  // 闭合三点：2 段 + 回边 1 段。
  assert.equal(controlNetSegments(document, 'cv-1').length, 3)

  const insert = insertControlPointSpec(document, 'cv-1', 0, 0)
  assert.equal(insert.ok, true)
  assert.equal(insert.virtual, true)
  assert.deepEqual(insert.createPoints, [])
  assert.deepEqual(insert.patches[0].patch.points, [
    [0, 0, 0],
    [1, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
  ])

  // 闭合折线最少 3 点：删到 2 点必须拒绝。
  assert.match(deleteControlPointSpec(document, 'cv-1', 0, 1).reason, /闭合轮廓至少 3 点/)

  const open = coordinateDocument([
    {
      kind: 'polyline',
      id: 'cv-1',
      layerId: 'ly-1',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
      ],
      closed: false,
    },
  ])
  const remove = deleteControlPointSpec(open, 'cv-1', 0, 1)
  assert.equal(remove.ok, true)
  assert.equal(remove.virtual, true)
  assert.deepEqual(remove.patches[0].patch.points, [
    [0, 0, 0],
    [2, 2, 0],
  ])
  assert.deepEqual(remove.deleteIds, [])
  assert.deepEqual(remove.neighborPoint, { curveId: 'cv-1', groupIndex: 0, pointIndex: 1 })

  const two = coordinateDocument([
    {
      kind: 'polyline',
      id: 'cv-1',
      layerId: 'ly-1',
      points: [
        [0, 0, 0],
        [2, 0, 0],
      ],
      closed: false,
    },
  ])
  assert.match(deleteControlPointSpec(two, 'cv-1', 0, 0).reason, /至少 2 点/)
})

test('v3 circle：圆心 + 半径手柄（虚拟点）；拖半径改 radius，拖圆心改 center', () => {
  const document = coordinateDocument([
    {
      kind: 'circle',
      id: 'cv-1',
      layerId: 'ly-1',
      center: [1, 2, 0],
      normal: [0, 0, 1],
      radius: 2,
    },
  ])
  const info = controlPointGroups(document, 'cv-1')
  assert.equal(info.groups[0].points.length, 2)
  assert.equal(info.groups[0].points[0].kind, 'center')
  assert.equal(info.groups[0].points[1].kind, 'radius')
  assert.equal(info.groups[0].connect, false)
  assert.equal(info.editable, false)
  assert.match(info.reason, /真 NURBS|半径/)
  assert.equal(controlNetSegments(document, 'cv-1').length, 0)

  const radiusDrag = controlPointDragSpec(
    document,
    'cv-1',
    { groupIndex: 0, pointIndex: 1 },
    [4, 2, 0],
  )
  assert.equal(radiusDrag.ok, true)
  assert.equal(radiusDrag.patch.radius, 3)
  assert.deepEqual(radiusDrag.position, [4, 2, 0])

  const centerDrag = controlPointDragSpec(
    document,
    'cv-1',
    { groupIndex: 0, pointIndex: 0 },
    [5, 6, 0],
  )
  assert.equal(centerDrag.ok, true)
  assert.deepEqual(centerDrag.patch, { center: [5, 6, 0] })

  // 半径手柄拖到圆心：钳到正的最小值，不能把 radius 写成 0。
  const collapsed = controlPointDragSpec(
    document,
    'cv-1',
    { groupIndex: 0, pointIndex: 1 },
    [1, 2, 0],
  )
  assert.equal(collapsed.ok, true)
  assert.equal(collapsed.patch.radius > 0, true)

  assert.match(insertControlPointSpec(document, 'cv-1', 0, 0).reason, /真 NURBS|半径/)
  assert.match(deleteControlPointSpec(document, 'cv-1', 0, 0).reason, /真 NURBS|半径/)
})

test('v3 arc：起点/经过点/终点虚拟；拖动经过点只改 through', () => {
  const document = coordinateDocument([
    {
      kind: 'arc',
      id: 'cv-1',
      layerId: 'ly-1',
      start: [0, 0, 0],
      through: [1, 1, 0],
      end: [2, 0, 0],
    },
  ])
  const info = controlPointGroups(document, 'cv-1')
  assert.deepEqual(
    info.groups[0].points.map((point) => point.kind),
    ['start', 'through', 'end'],
  )
  assert.equal(info.editable, false)
  assert.match(info.reason, /三点弧/)
  const drag = controlPointDragSpec(
    document,
    'cv-1',
    { groupIndex: 0, pointIndex: 1 },
    [1, 3, 0],
  )
  assert.equal(drag.ok, true)
  assert.deepEqual(drag.patch, { through: [1, 3, 0] })
  assert.match(insertControlPointSpec(document, 'cv-1', 0, 0).reason, /三点弧/)
})

test('v3 ellipse：圆心 + 长短轴手柄；拖动保持 majorRadius ≥ minorRadius', () => {
  const document = coordinateDocument([
    {
      kind: 'ellipse',
      id: 'cv-1',
      layerId: 'ly-1',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 3,
      minorRadius: 1,
      rotation: 0,
    },
  ])
  const info = controlPointGroups(document, 'cv-1')
  assert.deepEqual(
    info.groups[0].points.map((point) => point.kind),
    ['center', 'major', 'minor'],
  )
  assert.equal(info.editable, false)

  const major = controlPointDragSpec(
    document,
    'cv-1',
    { groupIndex: 0, pointIndex: 1 },
    [1.5, 0, 0],
  )
  assert.equal(major.ok, true)
  // 长轴拖到 1.5 < 短轴 1？不，1.5 > 1，仍是合法长轴 1.5。
  assert.equal(major.patch.majorRadius, 1.5)
  assert.equal(major.patch.minorRadius, 1)

  const minor = controlPointDragSpec(
    document,
    'cv-1',
    { groupIndex: 0, pointIndex: 2 },
    [0, 9, 0],
  )
  assert.equal(minor.ok, true)
  assert.equal(minor.patch.minorRadius, 3, '短轴不允许超过长轴 3')
  assert.match(insertControlPointSpec(document, 'cv-1', 0, 0).reason, /椭圆/)
})

test('v3 spline：拟合点虚拟、可插入/删除；NURBS 极点可拖但增删走节点命令', () => {
  const document = coordinateDocument([
    {
      kind: 'spline',
      id: 'cv-1',
      layerId: 'ly-1',
      fitPoints: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
      closed: false,
    },
    {
      kind: 'nurbs-curve',
      id: 'cv-2',
      layerId: 'ly-1',
      degree: 2,
      controlPoints: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
      knots: [0, 1],
      multiplicities: [3, 3],
      periodic: false,
    },
  ])
  const spline = controlPointGroups(document, 'cv-1')
  assert.equal(spline.groups[0].points.length, 3)
  assert.equal(spline.editable, true)
  const insert = insertControlPointSpec(document, 'cv-1', 0, 0)
  assert.equal(insert.ok, true)
  assert.deepEqual(insert.patches[0].patch.fitPoints[1], [0.5, 0.5, 0])
  const remove = deleteControlPointSpec(document, 'cv-1', 0, 1)
  assert.equal(remove.ok, true)
  assert.deepEqual(remove.patches[0].patch.fitPoints, [
    [0, 0, 0],
    [2, 0, 0],
  ])

  const nurbs = controlPointGroups(document, 'cv-2')
  assert.equal(nurbs.groups[0].points.length, 3)
  assert.equal(nurbs.groups[0].points[0].kind, 'pole')
  assert.equal(nurbs.editable, false)
  assert.match(nurbs.reason, /节点插入/)
  const poleDrag = controlPointDragSpec(
    document,
    'cv-2',
    { groupIndex: 0, pointIndex: 1 },
    [1, 5, 0],
  )
  assert.equal(poleDrag.ok, true)
  assert.deepEqual(poleDrag.patch.controlPoints, [
    [0, 0, 0],
    [1, 5, 0],
    [2, 0, 0],
  ])
  assert.match(insertControlPointSpec(document, 'cv-2', 0, 0).reason, /节点插入/)
})

test('v3 trimmed/offset：显示源链虚拟控制点且只读，拖动拒绝', () => {
  const document = coordinateDocument([
    {
      kind: 'circle',
      id: 'cv-1',
      layerId: 'ly-1',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 2,
    },
    { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', start: 0, end: 0.5 },
    { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-2', distance: 0.5 },
  ])
  const trimmed = controlPointGroups(document, 'cv-2')
  assert.equal(trimmed.groups.length, 1)
  assert.equal(trimmed.groups[0].virtual, true)
  assert.equal(trimmed.groups[0].readOnly, true)
  assert.equal(trimmed.groups[0].sourceId, 'cv-1')
  assert.equal(trimmed.groups[0].points.length, 2)
  assert.match(trimmed.groups[0].label, /源 cv-1/)
  assert.equal(trimmed.editable, false)

  const offset = controlPointGroups(document, 'cv-3')
  assert.equal(offset.groups[0].readOnly, true)
  assert.match(offset.reason, /只读/)
  assert.match(
    controlPointDragSpec(document, 'cv-2', { groupIndex: 0, pointIndex: 0 }, [9, 9, 9]).reason,
    /只读/,
  )
})

test('v3 焦点/面板：独立选中态显示控制点 i/N 与坐标，不伪造 point 对象', () => {
  const document = coordinateDocument([
    {
      kind: 'polyline',
      id: 'cv-1',
      layerId: 'ly-1',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [4, 0, 0],
      ],
      closed: false,
    },
  ])
  const selection = { curveId: 'cv-1', groupIndex: 0, pointIndex: 1 }
  const focus = controlPointFocus(document, ['cv-1'], selection)
  assert.equal(focus.ok, true)
  assert.equal(focus.virtual, true)
  assert.equal(focus.pointIndex, 1)
  assert.equal(focus.pointId, null)
  assert.deepEqual(focus.point.position, [2, 0, 0])

  assert.deepEqual(controlPointFocusObjectIds(document, ['cv-1'], selection), ['cv-1'])

  const panel = controlPointPanelInfo(document, ['cv-1'], true, selection)
  assert.equal(panel.pointCount, 3)
  assert.equal(panel.selected.ordinal, 2)
  assert.equal(panel.selected.total, 3)
  assert.deepEqual(panel.selected.position, [2, 0, 0])
  assert.equal(formatControlPointFocusText(panel), '控制点 2/3')
  assert.match(panel.detail, /选中控制点 2\/3/)

  // 只选对象、没选控制点：状态栏仍显示模式文案。
  const objectOnly = controlPointPanelInfo(document, ['cv-1'], true)
  assert.equal(objectOnly.selected, null)
  assert.equal(formatControlPointFocusText(objectOnly), '控制点：开')

  // 失效选中态不能把焦点带到别的曲线：回落到“只选对象”的焦点。
  const stale = controlPointFocus(document, ['cv-1'], {
    curveId: 'cv-404',
    groupIndex: 0,
    pointIndex: 0,
  })
  assert.equal(stale.ok, true)
  assert.equal(stale.pointIndex, null)
  assert.equal(stale.objectId, 'cv-1')
})
