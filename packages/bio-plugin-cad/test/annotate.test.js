/**
 * 标注几何（P314）的纯逻辑测试。
 *
 * 关键决策：标注不是伪造的 DXF DIMENSION，而是**真实图元**（LINE/ARC/TEXT）
 * 的组合。因此测试直接检查落下来的图元种类与测量文字，而不是某个 `dimension`
 * 字段。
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

const kinds = (entities) => entities.map((entity) => entity.kind)
const textOf = (entities) => entities.filter((entity) => entity.kind === 'text').map((entity) => entity.text)

test('数值文字：整数不带小数点、小数最多两位', () => {
  assert.equal(formatMeasurement(100), '100')
  assert.equal(formatMeasurement(100.005), '100.01')
  assert.equal(formatMeasurement(3.14159), '3.14')
  assert.equal(formatMeasurement(Number.POSITIVE_INFINITY), '—')
})

test('线性标注：尺寸线/两条界线/箭头/测量文字，全部落到标注层', () => {
  const entities = buildLinearDimension({
    p1: [0, 0],
    p2: [100, 0],
    linePoint: [50, 40],
  })
  assert.deepEqual(textOf(entities), ['100'])
  assert.ok(entities.filter((entity) => entity.kind === 'line').length >= 5, '界线+尺寸线+箭头')
  for (const entity of entities) assert.equal(entity.layer, ANNOTATION_LAYER)
  const text = entities.find((entity) => entity.kind === 'text')
  assert.ok(text.points[1] > 0, '文字在尺寸线上方（正偏移）')
})

test('线性标注：长边决定量 X 还是量 Y；重合点构不成标注', () => {
  const vertical = buildLinearDimension({ p1: [0, 0], p2: [0, 200], linePoint: [50, 100] })
  assert.deepEqual(textOf(vertical), ['200'])
  const horizontal = buildLinearDimension({ p1: [0, 0], p2: [300, 10], linePoint: [150, 100] })
  assert.deepEqual(textOf(horizontal), ['300'])
  assert.deepEqual(buildLinearDimension({ p1: [5, 5], p2: [5, 5], linePoint: [9, 9] }), [])
})

test('对齐标注：长度取两点距离（不是水平投影）', () => {
  const entities = buildLinearDimension({
    p1: [0, 0],
    p2: [30, 40],
    linePoint: [-20, 20],
    aligned: true,
  })
  assert.deepEqual(textOf(entities), ['50'])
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
