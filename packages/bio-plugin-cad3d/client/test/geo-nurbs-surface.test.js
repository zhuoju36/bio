/**
 * P293 文档级 NURBS 曲面纯函数测试（不加载 three / DOM / 服务端）。
 *
 * 钉住会被视图/命令/AI 工具/验收数字直接消费的契约：
 *  - 默认控制网与 clamped 均匀节点生成（首尾重数 p+1，`sum(mults)=poles+p+1`）；
 *  - 极点/权网格形状与次数校验：畸形输入只返回原因，绝不抛异常；
 *  - 闭合标志必须与首尾极点行/列重合一致；
 *  - 极点选择（替换/加选/减选）、框选、批量平移与越界拒绝；
 *  - native spec 只含 native 认识的字段，文档 knots 与 native 生成口径一致；
 *  - 控制点编辑能力原因（native 缺失/多选/非 NURBS 对象）给出可操作文案。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_NURBS_SURFACE_POLES,
  NURBS_SURFACE_COMMAND_IDS,
  NURBS_SURFACE_KIND,
  buildDefaultNurbsSurfaceFields,
  buildNurbsSurfaceFields,
  isNurbsSurfaceObject,
  movedPoles,
  normalizePoleSelection,
  nurbsSurfaceEditReason,
  nurbsSurfaceNativeSpec,
  nurbsSurfacePoles,
  nurbsSurfaceSummary,
  offsetPoles,
  poleGridProblem,
  poleSelectionText,
  polesInRect,
  selectPole,
  weightGridProblem,
} from '../geo-nurbs-surface.js'

/** 3×3 平面控制网（z=0），与默认值同形状但坐标不同，便于区分。 */
function grid() {
  return [
    [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
    [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  ]
}

function surfaceObject(overrides = {}) {
  const fields = buildNurbsSurfaceFields({ poles: grid(), degreeU: 2, degreeV: 2 })
  assert.equal(fields.ok, true)
  return { kind: NURBS_SURFACE_KIND, id: 'sf-7', layerId: 'ly-1', ...fields.fields, ...overrides }
}

test('P293 默认控制网：3×3、双 2 度、clamped 均匀节点', () => {
  const built = buildDefaultNurbsSurfaceFields()
  assert.equal(built.ok, true)
  assert.deepEqual(built.fields.poles, DEFAULT_NURBS_SURFACE_POLES.map((row) => row.map((p) => p)))
  assert.equal(built.fields.degreeU, 2)
  assert.equal(built.fields.degreeV, 2)
  // clamped：不同节点 0..(n-p) = 0..1，首尾重数 3。
  assert.deepEqual(built.fields.knotsU, [0, 1])
  assert.deepEqual(built.fields.multiplicitiesU, [3, 3])
  assert.deepEqual(built.fields.knotsV, [0, 1])
  assert.deepEqual(built.fields.multiplicitiesV, [3, 3])
  assert.equal(built.fields.closedU, false)
  assert.equal(built.fields.closedV, false)
  // sum(mults) = poles + degree + 1
  const sum = built.fields.multiplicitiesU.reduce((a, b) => a + b, 0)
  assert.equal(sum, built.fields.poles.length + built.fields.degreeU + 1)
})

test('P293 字段生成：极点/次数/权畸形只报原因，不抛异常', () => {
  assert.equal(buildNurbsSurfaceFields(null).ok, false)
  assert.equal(buildNurbsSurfaceFields({ poles: null, degreeU: 2, degreeV: 2 }).ok, false)
  assert.equal(
    buildNurbsSurfaceFields({ poles: [[[0, 0, 0]]], degreeU: 1, degreeV: 1 }).ok,
    false,
  )
  // 非矩形
  const ragged = [
    [[0, 0, 0], [0, 1, 0]],
    [[1, 0, 0]],
  ]
  assert.equal(buildNurbsSurfaceFields({ poles: ragged, degreeU: 1, degreeV: 1 }).ok, false)
  // 次数超过极点数 - 1
  const badDegree = buildNurbsSurfaceFields({ poles: grid(), degreeU: 3, degreeV: 2 })
  assert.equal(badDegree.ok, false)
  assert.match(badDegree.message, /至少 4 行/)
  // 次数非整数
  assert.equal(buildNurbsSurfaceFields({ poles: grid(), degreeU: 1.5, degreeV: 2 }).ok, false)
  // 权值非正/形状不匹配
  assert.notEqual(
    weightGridProblem(
      [
        [1, 1, 1],
        [1, 0, 1],
        [1, 1, 1],
      ],
      { rows: 3, columns: 3 },
    ),
    null,
  )
  assert.notEqual(weightGridProblem([[1, 1], [1, 1]], { rows: 3, columns: 3 }), null)
  assert.equal(weightGridProblem(undefined, { rows: 3, columns: 3 }), null)
})

test('P293 闭合标志：必须与首尾极点行/列重合一致', () => {
  // 首尾行重合（U 闭合）
  const closedU = grid().map((row, index, rows) =>
    index === rows.length - 1 ? rows[0].map((point) => [...point]) : row,
  )
  const built = buildNurbsSurfaceFields({
    poles: closedU,
    degreeU: 2,
    degreeV: 2,
    closedU: true,
  })
  assert.equal(built.ok, true)
  assert.equal(built.fields.closedU, true)
  // 首尾行不重合却声明 closedU → 拒绝（不能只靠标志位）
  const bad = buildNurbsSurfaceFields({ poles: grid(), degreeU: 2, degreeV: 2, closedU: true })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /closedU=true/)
  const closedV = grid().map((row) => row.map((point, index, row2) => (index === row2.length - 1 ? [...row2[0]] : [...point])))
  const builtV = buildNurbsSurfaceFields({
    poles: closedV,
    degreeU: 2,
    degreeV: 2,
    closedV: true,
  })
  assert.equal(builtV.ok, true)
  assert.equal(builtV.fields.closedV, true)
})

test('P293 极点选择：替换/加选/减选与摘要', () => {
  assert.deepEqual(normalizePoleSelection(null), [])
  assert.deepEqual(normalizePoleSelection([{ u: 1, v: 2 }, { u: 0, v: 0 }, { u: 1, v: 2 }]), [
    { u: 0, v: 0 },
    { u: 1, v: 2 },
  ])
  assert.deepEqual(selectPole([], 1, 1, 'replace'), [{ u: 1, v: 1 }])
  // 加选：不存在就加入
  assert.deepEqual(selectPole([{ u: 1, v: 1 }], 2, 0, 'add'), [
    { u: 1, v: 1 },
    { u: 2, v: 0 },
  ])
  // 加选：已存在就移出（与常见 CAD 的 Shift 点选一致）
  assert.deepEqual(selectPole([{ u: 1, v: 1 }], 1, 1, 'add'), [])
  // 减选
  assert.deepEqual(selectPole([{ u: 1, v: 1 }, { u: 2, v: 2 }], 1, 1, 'remove'), [
    { u: 2, v: 2 },
  ])
  // 非法下标不改变选择集
  assert.deepEqual(selectPole([{ u: 1, v: 1 }], -1, 1, 'replace'), [{ u: 1, v: 1 }])
  assert.equal(poleSelectionText([]), '未选极点')
  assert.equal(poleSelectionText([{ u: 2, v: 3 }]), '极点 (2, 3)')
  assert.equal(poleSelectionText([{ u: 0, v: 0 }, { u: 1, v: 1 }]), '2 个极点')
})

test('P293 极点框选：只用屏幕坐标，空/非法屏幕坐标跳过', () => {
  const entries = [
    { u: 0, v: 0, screen: [10, 10] },
    { u: 0, v: 1, screen: [50, 10] },
    { u: 1, v: 0, screen: null },
    { u: 1, v: 1, screen: [30, 30] },
  ]
  assert.deepEqual(polesInRect(entries, { start: { x: 0, y: 0 }, end: { x: 40, y: 40 } }), [
    { u: 0, v: 0, screen: [10, 10] },
    { u: 1, v: 1, screen: [30, 30] },
  ])
  // 反向拖矩形等价（窗口/交叉对点而言相同）
  assert.deepEqual(
    polesInRect(entries, { start: { x: 40, y: 40 }, end: { x: 0, y: 0 } }),
    polesInRect(entries, { start: { x: 0, y: 0 }, end: { x: 40, y: 40 } }),
  )
  assert.deepEqual(polesInRect(null, null), [])
})

test('P293 批量平移极点：越界/非有限坐标返回 null（不猜 clamp）', () => {
  const poles = grid()
  const moved = movedPoles(poles, [{ u: 1, v: 1, position: [1, 1, 3] }])
  assert.deepEqual(moved[1][1], [1, 1, 3])
  // 原网格不被原地修改
  assert.deepEqual(poles[1][1], [1, 1, 0])
  assert.equal(movedPoles(poles, [{ u: 9, v: 0, position: [0, 0, 0] }]), null)
  assert.equal(movedPoles(poles, [{ u: 0, v: 0, position: [0, 0, Number.NaN] }]), null)
  // 多个极点沿同一 delta
  const all = offsetPoles(
    poles,
    [
      { u: 0, v: 0 },
      { u: 2, v: 2 },
    ],
    [0, 0, 1],
  )
  assert.deepEqual(all[0][0], [0, 0, 1])
  assert.deepEqual(all[2][2], [2, 2, 1])
  assert.deepEqual(all[1][1], [1, 1, 0])
  assert.equal(offsetPoles(poles, [], [0, 0, 1]), null)
})

test('P293 native spec：只含原生字段，畸形对象为 null', () => {
  const object = surfaceObject()
  const spec = nurbsSurfaceNativeSpec(object)
  assert.deepEqual(spec.poles, grid())
  assert.equal(spec.degreeU, 2)
  assert.equal(spec.degreeV, 2)
  assert.equal('knotsU' in spec, false)
  assert.equal(spec.weights, undefined)
  assert.equal(nurbsSurfaceNativeSpec({ kind: 'line', id: 'cv-1' }), null)
  assert.equal(nurbsSurfaceNativeSpec(surfaceObject({ degreeU: 5 })), null)
  // 有合法权时带上
  const weighted = surfaceObject({ weights: grid().map((row) => row.map(() => 1)) })
  assert.deepEqual(
    nurbsSurfaceNativeSpec(weighted).weights,
    grid().map((row) => row.map(() => 1)),
  )
})

test('P293 摘要与文档读取：极点深拷贝、坏对象不抛', () => {
  const object = surfaceObject()
  const poles = nurbsSurfacePoles(object)
  assert.deepEqual(poles, grid())
  // 深拷贝：改返回值不能污染文档对象
  poles[0][0] = [9, 9, 9]
  assert.deepEqual(object.poles[0][0], [0, 0, 0])
  assert.equal(isNurbsSurfaceObject(object), true)
  assert.equal(isNurbsSurfaceObject({ kind: 'polysurface' }), false)
  assert.match(nurbsSurfaceSummary(object), /3×3 极点.*度 u=2 \/ v=2.*非有理.*开放/)
  assert.equal(poleGridProblem(null) !== null, true)
})

test('P293 控制点编辑能力原因：文档/选择/native 缺失都给可操作文案', () => {
  const object = surfaceObject()
  const document = {
    objects: normalizeLegacyObjects([object, { kind: 'line', id: 'cv-1', layerId: 'ly-1' }]),
    layers: [{ id: 'ly-1' }],
  }
  assert.match(
    nurbsSurfaceEditReason({ loaded: false, selectedIds: [] }, null),
    /文档尚未加载/,
  )
  assert.match(
    nurbsSurfaceEditReason({ loaded: true, busy: false, document, selectedIds: [] }, null),
    /先选中 1 张/,
  )
  assert.match(
    nurbsSurfaceEditReason(
      { loaded: true, busy: false, document, selectedIds: ['sf-7', 'sf-8'] },
      null,
    ),
    /一次只处理 1 张/,
  )
  assert.match(
    nurbsSurfaceEditReason(
      { loaded: true, busy: false, document, selectedIds: ['cv-1'] },
      null,
    ),
    /不是 NURBS 曲面/,
  )
  assert.match(
    nurbsSurfaceEditReason(
      { loaded: true, busy: false, document, selectedIds: ['sf-7'] },
      null,
    ),
    /正在读取原生曲面能力/,
  )
  assert.match(
    nurbsSurfaceEditReason(
      { loaded: true, busy: false, document, selectedIds: ['sf-7'] },
      { available: false, reason: 'BIO_OCCT_NATIVE_BIN 未设置' },
    ),
    /原生控制网不可用：BIO_OCCT_NATIVE_BIN 未设置/,
  )
  assert.equal(
    nurbsSurfaceEditReason(
      { loaded: true, busy: false, document, selectedIds: ['sf-7'] },
      { available: true },
    ),
    null,
  )
})

test('P293 命令 id 固定（功能区/命令栏/验收共用）', () => {
  assert.equal(NURBS_SURFACE_COMMAND_IDS.create, 'cad3d.surface.nurbs')
  assert.equal(NURBS_SURFACE_COMMAND_IDS.edit, 'cad3d.surface.control-pole-edit')
  assert.equal(NURBS_SURFACE_KIND, 'nurbs-surface')
})
