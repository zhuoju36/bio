/**
 * 参照叠加层纯逻辑测试（node --test；不 import three / DOM）。
 *
 * 钉住：按状态 / 逐条显隐 / 全局开关过滤；z 渲染偏移；颜色（配置色 / 默认
 * 色 / 非法色回落）；坏线段跳过并计数；参照没有任何拾取函数。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_REFERENCE_COLOR,
  REFERENCE_RENDER_Z_OFFSET,
  buildReferencesGeometry,
  referenceColorOf,
  referenceColorToLinear,
  visibleReferences,
  visibleReferenceTexts,
} from './references-overlay.js'

const GEOMETRY = [
  {
    id: 'ref-a',
    status: 'ok',
    visible: true,
    color: '#ff0000',
    layers: [
      { name: 'L1', positions: [0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0] },
    ],
  },
  {
    id: 'ref-hidden',
    status: 'ok',
    visible: false,
    color: '#00ff00',
    layers: [{ name: 'L1', positions: [0, 0, 0, 1, 1, 1] }],
  },
  {
    id: 'ref-error',
    status: 'error',
    visible: true,
    color: '#0000ff',
    layers: [{ name: 'L1', positions: [0, 0, 0, 1, 1, 1] }],
  },
  {
    id: 'ref-default-color',
    status: 'ok',
    visible: true,
    color: 'not-a-color',
    layers: [{ name: 'L2', positions: [2, 2, 2, 3, 3, 3] }],
  },
]

test('visibleReferences：只留 status=ok 且 visible!=false；全局开关关时为空', () => {
  assert.deepEqual(
    visibleReferences(GEOMETRY).map((reference) => reference.id),
    ['ref-a', 'ref-default-color'],
  )
  assert.deepEqual(visibleReferences(GEOMETRY, { showReferences: false }), [])
  assert.deepEqual(visibleReferences(null), [])
  assert.deepEqual(visibleReferences([{ id: 'x', status: 'ok', layers: [] }]), [])
})

test('buildReferencesGeometry：一个批次画全部可见参照，z 加渲染偏移，颜色按记录写', () => {
  const built = buildReferencesGeometry(GEOMETRY)
  assert.equal(built.segmentCount, 3)
  assert.deepEqual(built.drawnIds, ['ref-a', 'ref-default-color'])
  assert.equal(built.layerCount, 2)
  assert.equal(built.positions.length, 3 * 6)
  // 第一段（ref-a）z 加了偏移（2 mm）；Float32 存储，按容差比较。
  const firstSegment = Array.from(built.positions.slice(0, 6))
  assert.deepEqual(firstSegment.slice(0, 2), [0, 0])
  assert.ok(Math.abs(firstSegment[2] - REFERENCE_RENDER_Z_OFFSET) < 1e-6)
  assert.deepEqual(firstSegment.slice(3, 5), [1, 0])
  assert.ok(Math.abs(firstSegment[5] - REFERENCE_RENDER_Z_OFFSET) < 1e-6)
  // 红色 → 线性 [1,0,0]，两端顶点都写。
  assert.deepEqual(Array.from(built.colors.slice(0, 3)), [1, 0, 0])
  assert.deepEqual(Array.from(built.colors.slice(3, 6)), [1, 0, 0])
  // 非法颜色回落默认色（sRGB → 线性）。
  const defaultRgb = referenceColorToLinear(DEFAULT_REFERENCE_COLOR)
  const offset = 2 * 6
  assert.ok(Math.abs(built.colors[offset] - defaultRgb[0]) < 1e-6)
  assert.ok(Math.abs(built.colors[offset + 1] - defaultRgb[1]) < 1e-6)
  assert.ok(Math.abs(built.colors[offset + 2] - defaultRgb[2]) < 1e-6)
})

test('buildReferencesGeometry：全局开关关闭 / 空几何 → 0 段；坏线段跳过并计数', () => {
  assert.equal(buildReferencesGeometry(GEOMETRY, { showReferences: false }).segmentCount, 0)
  assert.equal(buildReferencesGeometry(null).segmentCount, 0)
  const withBad = [
    {
      id: 'bad',
      status: 'ok',
      visible: true,
      color: '#ffffff',
      layers: [
        {
          name: 'L',
          positions: [
            0, 0, 0, 1, 0, 0, // 合法段
            'x', 0, 0, 1, 0, 0, // 坏段
            0, 0, 0, // 不足一段
          ],
        },
      ],
    },
  ]
  const built = buildReferencesGeometry(withBad)
  assert.equal(built.segmentCount, 1)
  assert.equal(built.skippedSegmentCount, 1)
  assert.equal(built.positions.length, 6)
  // 可以显式覆盖 zOffset（测试/宿主配置用）。
  const custom = buildReferencesGeometry(withBad, { zOffset: 0.5 })
  assert.equal(custom.positions[2], 0.5)
  assert.equal(custom.positions[5], 0.5)
})

test('颜色工具：sRGB→线性、非法输入回落', () => {
  assert.deepEqual(referenceColorToLinear('#000000'), [0, 0, 0])
  assert.deepEqual(referenceColorToLinear('#ffffff'), [1, 1, 1])
  assert.equal(referenceColorToLinear('red'), null)
  assert.deepEqual(referenceColorOf({ color: '#ffffff' }), [1, 1, 1])
  assert.deepEqual(referenceColorOf({ color: 'nope' }), referenceColorToLinear(DEFAULT_REFERENCE_COLOR))
})

test('参照不提供拾取 / 框选函数（只读显示层，不参与选择）', async () => {
  const overlay = await import('./references-overlay.js')
  for (const name of Object.keys(overlay)) {
    assert.doesNotMatch(name, /pick|choose|select|screenSegment/u, `不应导出 ${name}`)
  }
})

test('M1：图层颜色优先于参照颜色；文字项按显隐 / 状态过滤', () => {
  const geometry = [
    {
      id: 'ref-layer-colors',
      name: '平面',
      status: 'ok',
      visible: true,
      color: '#112233',
      layers: [
        { name: 'A', color: '#ff0000', positions: [0, 0, 0, 1, 0, 0] },
        { name: 'B', color: 'bad', positions: [0, 0, 0, 0, 1, 0] },
      ],
      texts: [
        {
          layer: 'A',
          color: '#ff0000',
          text: 'TEXT',
          position: [1, 2, 3],
          height: 0.5,
          rotation: 0.25,
          baseline: 'alphabetic',
          source: 'text',
        },
        {
          layer: 'B',
          // 缺省颜色：回落参照色
          text: 'MTEXT',
          position: [4, 5, 6],
          height: 0.25,
          rotation: 0,
          baseline: 'top',
          source: 'mtext',
        },
        { layer: 'A', text: '', position: [0, 0, 0], height: 1 },
      ],
    },
    {
      id: 'ref-hidden-text',
      name: '隐藏',
      status: 'ok',
      visible: false,
      color: '#ffffff',
      layers: [],
      texts: [{ text: 'NOPE', position: [0, 0, 0], height: 1 }],
    },
    {
      id: 'ref-error-text',
      name: '错误',
      status: 'error',
      visible: true,
      layers: [],
      texts: [{ text: 'NOPE', position: [0, 0, 0], height: 1 }],
    },
  ]
  const built = buildReferencesGeometry(geometry)
  assert.equal(built.segmentCount, 2)
  // 第一段 A 用 DXF 图层色（红）；第二段 B 的颜色非法 → 回落参照色 #112233。
  assert.deepEqual(Array.from(built.colors.slice(0, 3)), [1, 0, 0])
  const secondSegmentColor = Array.from(built.colors.slice(6, 9))
  assert.ok(secondSegmentColor.some((value) => value !== 1 && value !== 0), '不是纯红/纯黑')

  const texts = visibleReferenceTexts(geometry)
  assert.equal(texts.length, 2)
  assert.equal(texts[0].text, 'TEXT')
  assert.equal(texts[0].color, '#ff0000')
  assert.equal(texts[0].baseline, 'alphabetic')
  assert.equal(texts[0].rotation, 0.25)
  assert.equal(texts[1].text, 'MTEXT')
  assert.equal(texts[1].color, '#112233')
  assert.equal(texts[1].baseline, 'top')
  assert.deepEqual(visibleReferenceTexts(geometry, { showReferences: false }), [])
  // 只有文字、没有线框的参照也应显示（M2）。
  const textOnly = visibleReferenceTexts([
    {
      id: 'ref-text-only',
      status: 'ok',
      visible: true,
      color: '#112233',
      layers: [],
      texts: [{ text: 'ONLY', position: [0, 0, 0], height: 1, source: 'text' }],
    },
  ])
  assert.equal(textOnly.length, 1)
  assert.equal(textOnly[0].color, '#112233')
})
