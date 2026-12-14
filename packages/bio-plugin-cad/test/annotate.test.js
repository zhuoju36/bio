/**
 * 标注几何的纯逻辑测试（P314 → P317）。
 *
 * 关键决策（P317）：
 *  - 线性/对齐标注是**一个真实的 DXF DIMENSION 图元**（dimType + 三个定义点）；
 *  - 半径/直径/角度仍是 LINE/ARC/TEXT 组合（schema 暂无这些 DIMENSION 子类型）。
 *
 * 因此线性/对齐断言看 `dimType`/`points3d`/`text`，其余断言看落下的图元种类。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ANNOTATION_LAYER,
  buildAngularDimension,
  buildDiameterDimension,
  buildLeader,
  buildLinearDimension,
  buildRadiusDimension,
  buildText,
  formatMeasurement,
} from '../client/annotate.js'
import { dimensionLabel } from '../client/dimensions.js'

const kinds = (entities) => entities.map((entity) => entity.kind)
const textOf = (entities) => entities.filter((entity) => entity.kind === 'text').map((entity) => entity.text)

test('数值文字：整数不带小数点、小数最多两位', () => {
  assert.equal(formatMeasurement(100), '100')
  assert.equal(formatMeasurement(100.005), '100.01')
  assert.equal(formatMeasurement(3.14159), '3.14')
  assert.equal(formatMeasurement(Number.POSITIVE_INFINITY), '—')
})

test('线性标注：一个真实 DIMENSION 图元（三个定义点 + 实测值 + 文字）', () => {
  const entities = buildLinearDimension({
    p1: [0, 0],
    p2: [100, 0],
    linePoint: [50, 40],
  })
  assert.equal(entities.length, 1)
  const [dimension] = entities
  assert.equal(dimension.kind, 'dimension')
  assert.equal(dimension.dimType, 'linear')
  assert.equal(dimension.layer, ANNOTATION_LAYER)
  assert.deepEqual(dimension.points3d, [0, 0, 0, 100, 0, 0, 50, 40, 0])
  assert.equal(dimension.text, undefined, '无文字替代，由样式精度现算')
  assert.equal(dimensionLabel(dimension), '100')
  assert.equal(dimension.measurement, 100)
})

test('线性标注：长边决定量 X 还是量 Y；重合点构不成标注', () => {
  const vertical = buildLinearDimension({ p1: [0, 0], p2: [0, 200], linePoint: [50, 100] })
  assert.equal(dimensionLabel(vertical[0]), '200')
  const horizontal = buildLinearDimension({ p1: [0, 0], p2: [300, 10], linePoint: [150, 100] })
  assert.equal(dimensionLabel(horizontal[0]), '300')
  assert.deepEqual(buildLinearDimension({ p1: [5, 5], p2: [5, 5], linePoint: [9, 9] }), [])
})

test('对齐标注：dimType=aligned，长度取两点距离（不是水平投影）', () => {
  const entities = buildLinearDimension({
    p1: [0, 0],
    p2: [30, 40],
    linePoint: [-20, 20],
    aligned: true,
  })
  assert.equal(entities[0].kind, 'dimension')
  assert.equal(entities[0].dimType, 'aligned')
  assert.equal(dimensionLabel(entities[0]), '50')
  assert.equal(entities[0].measurement, 50)
})

test('半径/直径：文字前缀与真实圆半径一致', () => {
  const radius = buildRadiusDimension({ center: [0, 0], radius: 25, point: [25, 0] })
  assert.deepEqual(textOf(radius), ['R25'])
  assert.ok(kinds(radius).includes('line'))
  const diameter = buildDiameterDimension({ center: [0, 0], radius: 25, point: [25, 0] })
  assert.deepEqual(textOf(diameter), ['Ø50'])
})

test('角度标注：弧 + 度数值；退化的边不产生图元', () => {
  const entities = buildAngularDimension({
    vertex: [0, 0],
    legA: [100, 0],
    legB: [0, 100],
  })
  assert.ok(kinds(entities).includes('arc'))
  assert.deepEqual(textOf(entities), ['90°'])
  assert.deepEqual(buildAngularDimension({ vertex: [0, 0], legA: [0, 0], legB: [10, 0] }), [])
})

test('引线：折线 + 末端横线 + 文字；文字为空时不伪造', () => {
  const entities = buildLeader({ points: [[0, 0], [20, 20], [60, 20]], label: '详见结施-01' })
  assert.ok(kinds(entities).includes('polyline'))
  assert.ok(kinds(entities).includes('line'))
  assert.deepEqual(textOf(entities), ['详见结施-01'])
  assert.deepEqual(buildLeader({ points: [[0, 0]], label: 'x' }), [])
})

test('单行文字：空内容拒绝；正常落在标注层', () => {
  assert.deepEqual(buildText({ point: [10, 10], text: '   ' }), [])
  const [entity] = buildText({ point: [10, 10], text: '标高 3.000' })
  assert.equal(entity.kind, 'text')
  assert.equal(entity.text, '标高 3.000')
  assert.equal(entity.layer, ANNOTATION_LAYER)
})

test('单行文字：字高与 rotation（弧度）落到既有 TEXT 字段；0 不写 rotation', () => {
  const [slanted] = buildText({
    point: [10, 10],
    text: '旋转文字',
    style: '宋体',
    textHeight: 150,
    rotation: Math.PI / 4,
  })
  assert.equal(slanted.kind, 'text')
  assert.equal(slanted.textHeight, 150)
  assert.equal(slanted.style, '宋体')
  assert.ok(Math.abs(slanted.rotation - Math.PI / 4) < 1e-12)

  const [horizontal] = buildText({ point: [10, 10], text: '水平', textHeight: 80, rotation: 0 })
  assert.equal(horizontal.textHeight, 80)
  assert.equal(horizontal.rotation, undefined, '0° 不写字段，渲染按缺省 0 处理')
})

test('引线：字高/rotation 只作用于文字部分，引线几何与默认一致', () => {
  const geometry = { points: [[0, 0], [20, 20], [60, 20]], label: '详见结施-01' }
  const base = buildLeader(geometry)
  const styled = buildLeader({
    ...geometry,
    textStyle: '宋体',
    textHeight: 120,
    rotation: Math.PI / 2,
  })
  assert.deepEqual(
    styled.filter((entity) => entity.kind !== 'text'),
    base.filter((entity) => entity.kind !== 'text'),
    '引线/横线/箭头几何不随字高与角度变化',
  )
  const baseText = base.find((entity) => entity.kind === 'text')
  const styledText = styled.find((entity) => entity.kind === 'text')
  assert.deepEqual(styledText.points, baseText.points, '文字位置不随字高与角度变化')
  assert.equal(styledText.text, '详见结施-01')
  assert.equal(styledText.style, '宋体')
  assert.equal(styledText.textHeight, 120)
  assert.ok(Math.abs(styledText.rotation - Math.PI / 2) < 1e-12)
})
