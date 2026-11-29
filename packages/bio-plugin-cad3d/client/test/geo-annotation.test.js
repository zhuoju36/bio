/**
 * 注释纯函数层（P217）单测：解析/绘制线段/标签/只读测量。
 *
 * 文档结构由 P216 固定；这里钉住客户端那份 `resolveAnnotation` 与
 * `bio-geo/query.ts` 同口径（测量值、dimensionLine、precision 缺省 3）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GEO_ANNOTATION_KINDS,
  annotationLabelAnchor,
  annotationLabelText,
  annotationPrecision,
  annotationSegments,
  annotationStatusText,
  annotationValueText,
  createAnnotationMeasurementState,
  formatMeasurement,
  measurePointAngle,
  measurePointDistance,
  measurePolygonArea,
  measurementFromPointRefs,
  resolveAnnotation,
} from '../geo-annotation.js'
import {
  buildDrawData,
  describeObject,
  objectCenter,
  objectOutline,
  selectionSummary,
} from '../geo-model.js'

function point(id, coordinates) {
  return { kind: 'point', id, layerId: 'ly-1', point: coordinates }
}

function documentWith(objects) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    currentLayerId: 'ly-1',
    layers: [{ id: 'ly-1', name: '默认', visible: true, locked: false, order: 0 }],
    counters: { point: 9, curve: 0, surface: 0, mesh: 0, annotation: 9, layer: 1 },
    objects,
  }
}

const BASE = [
  point('pt-1', [0, 0, 0]),
  point('pt-2', [3, 4, 0]),
  point('pt-3', [0, 4, 2.5]),
]

function dimension(overrides = {}) {
  return {
    kind: 'linear-dimension',
    id: 'an-1',
    layerId: 'ly-1',
    start: 'pt-1',
    end: 'pt-2',
    offset: [0, 0, 0.5],
    ...overrides,
  }
}

test('resolveAnnotation：线性尺寸测量值/dimensionLine/精度/覆盖文字与文档层同口径', () => {
  const document = documentWith([...BASE, dimension()])
  const resolved = resolveAnnotation(document, document.objects[3])
  assert.equal(resolved.measurement, 5)
  assert.deepEqual(resolved.points, [[0, 0, 0], [3, 4, 0]])
  assert.deepEqual(resolved.dimensionLine, [[0, 0, 0.5], [3, 4, 0.5]])
  assert.equal(resolved.text, '5.000', '缺省精度 3')

  const precise = dimension({ precision: 1 })
  assert.equal(resolveAnnotation(documentWith([...BASE, precise]), precise).text, '5.0')
  const override = dimension({ precision: 0, textOverride: 'L=5 m' })
  assert.equal(resolveAnnotation(documentWith([...BASE, override]), override).text, 'L=5 m')
  assert.equal(annotationPrecision(override), 0)
  assert.equal(annotationPrecision(dimension()), 3)
  // 非法精度按缺省 3 处理（坏文档不抛异常）。
  assert.equal(annotationPrecision(dimension({ precision: 9 })), 3)
})

test('resolveAnnotation：文字/引线/标高与引用缺失', () => {
  const text = {
    kind: 'text',
    id: 'an-2',
    layerId: 'ly-1',
    position: 'pt-3',
    text: 'A1',
    height: 0.3,
    rotation: Math.PI / 6,
  }
  const leader = {
    kind: 'leader',
    id: 'an-3',
    layerId: 'ly-1',
    points: ['pt-1', 'pt-3'],
    text: 'L1',
    height: 0.2,
  }
  const level = { kind: 'level', id: 'an-4', layerId: 'ly-1', point: 'pt-3', precision: 2 }
  const document = documentWith([...BASE, text, leader, level])

  const textResolved = resolveAnnotation(document, text)
  assert.deepEqual(textResolved.points, [[0, 4, 2.5]])
  assert.equal(textResolved.text, 'A1')

  const leaderResolved = resolveAnnotation(document, leader)
  assert.deepEqual(leaderResolved.points, [[0, 0, 0], [0, 4, 2.5]])
  assert.equal(leaderResolved.text, 'L1')

  const levelResolved = resolveAnnotation(document, level)
  assert.equal(levelResolved.text, '2.50')
  assert.equal(annotationLabelText(level, levelResolved), 'Z=2.50 m')
  assert.equal(
    annotationLabelText({ ...level, textOverride: '±0.000' }, resolveAnnotation(document, { ...level, textOverride: '±0.000' })),
    '±0.000',
  )

  // 引用缺失：返回 undefined，不抛异常；调用方跳过这个对象。
  assert.equal(resolveAnnotation(document, { ...text, position: 'pt-missing' }), undefined)
  assert.equal(resolveAnnotation(document, { ...leader, points: ['pt-1', 'pt-missing'] }), undefined)
})

test('annotationSegments：尺寸界线/尺寸线/短斜线，引线折线与标高三角', () => {
  const document = documentWith([
    ...BASE,
    dimension(),
    { kind: 'leader', id: 'an-2', layerId: 'ly-1', points: ['pt-1', 'pt-2'], text: 'L', height: 0.2 },
    { kind: 'level', id: 'an-3', layerId: 'ly-1', point: 'pt-3' },
  ])
  const dimensionSegments = annotationSegments(document, document.objects[3])
  assert.equal(dimensionSegments.length, 5, '2 条尺寸界线 + 尺寸线 + 2 条短斜线')
  assert.deepEqual(dimensionSegments[0], [[0, 0, 0], [0, 0, 0.5]])
  assert.deepEqual(dimensionSegments[1], [[3, 4, 0], [3, 4, 0.5]])
  assert.deepEqual(dimensionSegments[2], [[0, 0, 0.5], [3, 4, 0.5]])

  const leaderSegments = annotationSegments(document, document.objects[4])
  assert.equal(leaderSegments.length, 3, '2 点 → 1 段线 + 首点 2 个十字方向')
  assert.deepEqual(leaderSegments[0], [[0, 0, 0], [3, 4, 0]])

  const levelSegments = annotationSegments(document, document.objects[5])
  assert.equal(levelSegments.length, 3, '闭合三角形 3 条边')
})

test('annotationLabelAnchor：尺寸取尺寸线中点，文字取锚点，引线抬高末端', () => {
  const text = { kind: 'text', id: 'an-2', layerId: 'ly-1', position: 'pt-3', text: 'A', height: 0.3 }
  const leader = {
    kind: 'leader',
    id: 'an-3',
    layerId: 'ly-1',
    points: ['pt-1', 'pt-3'],
    text: 'L',
    height: 0.2,
  }
  const document = documentWith([...BASE, dimension(), text, leader])
  assert.deepEqual(annotationLabelAnchor(document, document.objects[3]), [1.5, 2, 0.5])
  assert.deepEqual(annotationLabelAnchor(document, text), [0, 4, 2.5 + 0.3 * 0.7])
  assert.deepEqual(annotationLabelAnchor(document, leader), [0, 4, 2.5 + 0.2 * 0.7])
})

test('annotationValueText/annotationStatusText：尺寸与标高带单位', () => {
  const document = documentWith([
    ...BASE,
    dimension({ precision: 2 }),
    { kind: 'level', id: 'an-2', layerId: 'ly-1', point: 'pt-3', precision: 2 },
    { kind: 'text', id: 'an-3', layerId: 'ly-1', position: 'pt-1', text: 'A1', height: 0.25 },
  ])
  assert.equal(annotationValueText(document, document.objects[3]), '5.00 m')
  assert.equal(annotationValueText(document, document.objects[4]), 'Z=2.50 m')
  assert.equal(annotationStatusText(document, document.objects[3]), '线性尺寸 · 5.00 m')
  assert.equal(annotationStatusText(document, document.objects[5]), '文字 · A1')
})

test('只读测量：距离/角度/面积数值正确', () => {
  assert.equal(measurePointDistance([0, 0, 0], [3, 4, 0]), 5)
  assert.equal(measurePointAngle([1, 0, 0], [0, 0, 0], [0, 2, 0]), 90)
  assert.equal(measurePointAngle([1, 0, 0], [0, 0, 0], [2, 0, 0]), 0)
  assert.equal(measurePointAngle([0, 0, 0], [0, 0, 0], [1, 0, 0]), undefined, '退化边不返回 0')
  // 3×4 矩形 = 12 m²；三角形 = 6 m²（顶点顺序/朝向不影响）。
  assert.equal(measurePolygonArea([[0, 0, 0], [3, 0, 0], [3, 4, 0], [0, 4, 0]]), 12)
  assert.equal(measurePolygonArea([[0, 0, 0], [3, 0, 0], [0, 4, 0]]), 6)
  assert.equal(measurePolygonArea([[0, 0, 0], [3, 0, 0], [0, 4, 0]].reverse()), 6)
  assert.equal(measurePolygonArea([[0, 0, 0]]), 0)
})

test('measurementFromPointRefs：按点引用计算并带单位文案', () => {
  const document = documentWith(BASE)
  const distance = measurementFromPointRefs(document, 'distance', ['pt-1', 'pt-2'])
  assert.equal(distance.ok, true)
  assert.equal(distance.value, 5)
  assert.equal(distance.text, '距离 5.000 m')

  // 直角用一组新点更直观：p-1(1,0,0)-p-2(0,0,0)-p-3(0,2,0)。
  const rightAngleDocument = documentWith([
    point('p-1', [1, 0, 0]),
    point('p-2', [0, 0, 0]),
    point('p-3', [0, 2, 0]),
  ])
  const angle = measurementFromPointRefs(rightAngleDocument, 'angle', ['p-1', 'p-2', 'p-3'])
  assert.equal(angle.ok, true)
  assert.ok(Math.abs(angle.value - 90) < 1e-9, `角度 ${angle.value}`)
  assert.equal(angle.text, '角度 90.000°')

  // pt-1(0,0,0)、pt-2(3,4,0)、pt-3(0,4,2.5) 的三角形面积 = |cross|/2。
  const area = measurementFromPointRefs(document, 'area', ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(area.ok, true)
  assert.ok(Math.abs(area.value - Math.sqrt(300.25) / 2) < 1e-9, `面积 ${area.value}`)
  assert.equal(area.text, '面积 8.664 m²')

  assert.equal(measurementFromPointRefs(document, 'distance', ['pt-1']).ok, false)
  assert.equal(measurementFromPointRefs(document, 'angle', ['pt-1', 'pt-2']).ok, false)
  assert.equal(measurementFromPointRefs(document, 'distance', ['pt-1', 'pt-x']).ok, false)
  assert.equal(formatMeasurement('distance', 5), '5.000 m')
  assert.equal(formatMeasurement('area', 8), '8.000 m²')
})

test('测量状态：set/get 带点数拷贝，subscribe 可取消，clear 清空', () => {
  const state = createAnnotationMeasurementState()
  assert.equal(state.get(), null)
  const seen = []
  const off = state.subscribe((value) => seen.push(value))
  const points = [[0, 0, 0], [1, 0, 0]]
  const stored = state.set({ kind: 'distance', value: 1, unit: 'm', text: '距离 1.000 m', points })
  assert.equal(stored.kind, 'distance')
  assert.equal(state.get().points.length, 2)
  // 外部改入参数组不应影响状态内部（快照/写入都拷贝）。
  points[0][0] = 99
  assert.equal(state.get().points[0][0], 0)
  assert.equal(seen.length, 1)
  off()
  state.clear()
  assert.equal(state.get(), null)
  assert.equal(seen.length, 1, '取消订阅后 clear 不再通知')
})

test('buildDrawData：注释进入绘制数据，标签文字/线段/测量值与文档一致', () => {
  const objects = [
    ...BASE,
    dimension({ precision: 2 }),
    { kind: 'text', id: 'an-2', layerId: 'ly-1', position: 'pt-3', text: 'A1', height: 0.3, rotation: 0.5 },
    { kind: 'leader', id: 'an-3', layerId: 'ly-1', points: ['pt-1', 'pt-2'], text: 'L1', height: 0.2 },
    { kind: 'level', id: 'an-4', layerId: 'ly-1', point: 'pt-3', precision: 2 },
  ]
  const document = documentWith(objects)
  const data = buildDrawData(document)
  assert.equal(data.annotations.length, 4)
  assert.deepEqual(
    data.annotations.map((entry) => entry.id),
    ['an-1', 'an-2', 'an-3', 'an-4'],
  )
  const first = data.annotations[0]
  assert.equal(first.label.text, '5.00')
  assert.equal(first.label.worldHeight, null, '尺寸没有 height，按屏幕像素')
  assert.equal(first.label.pixels, 14)
  assert.ok(first.segments.length >= 3)
  const textEntry = data.annotations[1]
  assert.equal(textEntry.label.text, 'A1')
  assert.equal(textEntry.label.worldHeight, 0.3)
  assert.equal(textEntry.label.rotation, 0.5)
  assert.equal(data.annotations[3].label.text, 'Z=2.50 m')
})

test('geo-model 集成：注释的 center/outline/describe/selectionSummary', () => {
  const document = documentWith([...BASE, dimension()])
  const center = objectCenter(document, 'an-1')
  assert.deepEqual(center, [1.5, 2, 0.5])
  const outline = objectOutline(document, document.objects[3])
  assert.ok(outline.points.length > 0)
  const summary = describeObject(document, 'an-1')
  assert.equal(summary.kindLabel, '线性尺寸')
  assert.equal(summary.measurement, 5)
  assert.equal(summary.annotationText, '5.000')
  assert.equal(summary.precision, 3)
  assert.equal(summary.startRef, 'pt-1')
  const selected = selectionSummary(document, ['an-1'])
  assert.equal(selected.text, '1 线性尺寸')
})

test('annotation kind 清单与标签中文名覆盖四种注释', () => {
  assert.deepEqual(GEO_ANNOTATION_KINDS, ['linear-dimension', 'text', 'leader', 'level'])
})
