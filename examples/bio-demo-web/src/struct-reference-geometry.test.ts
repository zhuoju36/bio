/**
 * 结构参照几何（DXF / DWG 解析结果 → XY 平面线框）契约测试。
 *
 * 用 `createMemoryBackend` 造图纸（不依赖 draft-rs 构建产物），钉住：
 *  1. 单位 / 原点 / 绕 Z 旋转换算到米，z 统一压到原点 z（默认 0）；
 *  2. line / polyline / circle / arc / ellipse / spline 都能成线，按图层合并；
 *  3. 块 INSERT 递归展开（含嵌套 / 缩放 / 旋转），缺失块、块属性计数告警；
 *  4. M2 文字 / 块属性 / 标注 / 填充边界显示；点等不支持的图元仍告警；
 *  5. 坏几何（bulge / 非 +Z 法向）按原因跳过并告警；
 *  6. 图层过滤 / 按图层着色 / 未知图层告警；
 *  7. 块内 ellipse / spline、layer 0 继承与块内非等比缩放。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type {
  DraftBlock,
  DraftDocument,
  DraftEntity,
  DraftLayerColor,
} from '@building-in-one/bio-draft'

import { buildReferenceGeometry } from './struct-reference-geometry.ts'
import type { ReferenceGeometryResult, ReferenceTransform } from './struct-reference-geometry.ts'

interface DrawingSpec {
  readonly layers?: readonly string[]
  readonly entities: readonly DraftEntity[]
  readonly blocks?: readonly DraftBlock[]
  readonly insunits?: number
  readonly layerColors?: readonly DraftLayerColor[]
}

async function makeDrawing(spec: DrawingSpec): Promise<DraftDocument> {
  return createDraftService(
    createMemoryBackend({
      layers: spec.layers ?? ['0', 'L'],
      entities: spec.entities,
      ...(spec.blocks === undefined ? {} : { blocks: spec.blocks }),
      ...(spec.insunits === undefined ? {} : { insunits: spec.insunits }),
      ...(spec.layerColors === undefined ? {} : { layerColors: spec.layerColors }),
    }),
  ).open(new Uint8Array([1]))
}

const IDENTITY: ReferenceTransform = {
  unitScale: 1,
  origin: [0, 0, 0],
  rotation: 0,
}

function layerOf(result: ReferenceGeometryResult, name: string): readonly number[] {
  return result.layers.find((layer) => layer.name === name)?.positions ?? []
}

function segmentAt(positions: readonly number[], index: number): number[] {
  return positions.slice(index * 6, index * 6 + 6)
}

function hasSegment(positions: readonly number[], from: number[], to: number[]): boolean {
  for (let index = 0; index + 5 < positions.length; index += 6) {
    const segment = positions.slice(index, index + 6)
    const forward =
      segment[0] === from[0] &&
      segment[1] === from[1] &&
      segment[2] === from[2] &&
      segment[3] === to[0] &&
      segment[4] === to[1] &&
      segment[5] === to[2]
    const backward =
      segment[0] === to[0] &&
      segment[1] === to[1] &&
      segment[2] === to[2] &&
      segment[3] === from[0] &&
      segment[4] === from[1] &&
      segment[5] === from[2]
    if (forward || backward) return true
  }
  return false
}

/* ─────────────────────────── 单位 / 原点 / 旋转 ─────────────────────────── */

test('line：mm → m，叠加原点与绕 Z 旋转，z 取原点 z（默认 0）', async () => {
  const document = await makeDrawing({
    layers: ['L'],
    entities: [
      { kind: 'line', rawType: 'LINE', layer: 'L', points: [0, 0, 1000, 0] },
    ],
    insunits: 4,
  })
  const result = buildReferenceGeometry(document, {
    unitScale: 0.001,
    origin: [1, 2, 3],
    rotation: Math.PI / 2,
  })
  assert.equal(result.segmentCount, 1)
  assert.deepEqual(segmentAt(layerOf(result, 'L'), 0), [1, 2, 3, 1, 3, 3])
  assert.equal(result.skipped.total, 0)
  assert.deepEqual(result.warnings, [])
})

test('z 统一压到 XY 平面：原始两点带不同 z 也只落在 origin z', async () => {
  const document = await makeDrawing({
    layers: ['L'],
    entities: [
      {
        kind: 'line',
        rawType: 'LINE',
        layer: 'L',
        points: [0, 0, 1, 1],
        points3d: [0, 0, 0, 1, 1, 5],
      },
    ],
  })
  const result = buildReferenceGeometry(document, IDENTITY)
  assert.deepEqual(segmentAt(layerOf(result, 'L'), 0), [0, 0, 0, 1, 1, 0])
})

/* ─────────────────────────── 七类几何 + 图层 ─────────────────────────── */

test('line / polyline / circle / arc / ellipse / spline 全部转成线段并按图层合并', async () => {
  const document = await makeDrawing({
    layers: ['0', 'A', 'B'],
    entities: [
      { kind: 'line', rawType: 'LINE', layer: 'A', points: [0, 0, 1000, 0] },
      {
        kind: 'polyline',
        rawType: 'LWPOLYLINE',
        layer: 'A',
        points: [0, 0, 0, 1000, 1000, 1000],
        closed: true,
      },
      { kind: 'circle', rawType: 'CIRCLE', layer: 'B', points: [10, 10, 5] },
      { kind: 'arc', rawType: 'ARC', layer: 'B', points: [0, 0, 10, 0, Math.PI / 2] },
      {
        kind: 'ellipse',
        rawType: 'ELLIPSE',
        layer: 'B',
        points: [],
        center: [0, 0, 0],
        majorAxis: [10, 0, 0],
        ratio: 0.5,
        startParam: 0,
        endParam: Math.PI * 2,
      },
      {
        kind: 'spline',
        rawType: 'SPLINE',
        layer: 'B',
        points: [],
        degree: 2,
        controlPoints: [0, 0, 0, 10, 0, 0, 20, 10, 0],
        knots: [0, 0, 0, 1, 1, 1],
      },
    ],
    insunits: 4,
  })
  const result = buildReferenceGeometry(document, { ...IDENTITY, unitScale: 0.001 })
  assert.deepEqual(
    result.layers.map((layer) => layer.name),
    ['A', 'B'],
    "按图纸图层顺序输出；'0' 没有几何就不出现",
  )
  // line 1 段 + 闭合 polyline 3 段；后四类各按 64 段采样。
  assert.equal(result.segmentCount, 1 + 3 + 64 * 4)
  assert.deepEqual(segmentAt(layerOf(result, 'A'), 0), [0, 0, 0, 1, 0, 0])
  assert.equal(layerOf(result, 'B').length, 64 * 4 * 6)
  assert.equal(result.skipped.total, 0)
  assert.deepEqual(result.warnings, [])
})

/* ─────────────────────────── 块 INSERT ─────────────────────────── */

test('块展开：嵌套 / 缩放 / 旋转正确，缺失块与块属性都计数告警', async () => {
  const blocks: DraftBlock[] = [
    {
      name: 'B',
      basePoint: [0, 0, 0],
      entities: [
        { kind: 'line', rawType: 'LINE', layer: 'IN', points: [0, 0, 10, 0] },
        { kind: 'circle', rawType: 'CIRCLE', layer: 'IN', points: [0, 0, 2] },
        { kind: 'text', rawType: 'TEXT', layer: 'IN', points: [0, 0], text: 'T' },
      ],
    },
    {
      name: 'C',
      basePoint: [0, 0, 0],
      entities: [
        {
          kind: 'insert',
          rawType: 'INSERT',
          layer: 'IN',
          blockName: 'B',
          points: [5, 0],
          scale: [1, 1, 1],
          rotation: 0,
        },
      ],
    },
  ]
  const document = await makeDrawing({
    layers: ['IN', 'OUT'],
    blocks,
    entities: [
      {
        kind: 'insert',
        rawType: 'INSERT',
        layer: 'OUT',
        blockName: 'B',
        points: [100, 0],
        scale: [2, 2, 1],
        rotation: Math.PI / 2,
        attributes: [{ tag: 'TAG', value: 'VALUE' }],
      },
      {
        kind: 'insert',
        rawType: 'INSERT',
        layer: 'OUT',
        blockName: 'C',
        points: [0, 100],
      },
      {
        kind: 'insert',
        rawType: 'INSERT',
        layer: 'OUT',
        blockName: 'MISSING',
        points: [0, 0],
      },
    ],
  })
  const result = buildReferenceGeometry(document, IDENTITY)

  assert.deepEqual(result.layers.map((layer) => layer.name), ['IN', 'OUT'])
  // 顶层 B（缩放 2 + 旋转 90°）：局部 (0,0) → (100,0)，局部 (10,0) → (100,20)。
  const positions = layerOf(result, 'IN')
  assert.deepEqual(segmentAt(positions, 0), [100, 0, 0, 100, 20, 0])
  // 嵌套 C(0,100) 里的 B(5,0)：局部 (0,0) → (5,100)，(10,0) → (15,100)。
  assert.equal(hasSegment(positions, [5, 100, 0], [15, 100, 0]), true)
  // 两个块实例各含一条 line + 一个 64 段圆。
  assert.equal(result.segmentCount, 2 * (1 + 64))

  assert.equal(result.skipped.byKind['insert'], 1, '缺失块 INSERT')
  assert.equal(result.skipped.byReason['block-missing'], 1)
  assert.equal(result.skipped.total, 1)
  // M2：块内 TEXT 与块属性都成为文字项（只读显示）。
  assert.equal(result.textCount, 3, '两个块内 TEXT + 一条块属性')
  assert.equal(result.texts.length, 3)
  assert.ok(
    result.texts.some((item) => item.source === 'attribute' && item.text === 'TAG=VALUE'),
  )
  assert.ok(result.warnings.some((warning) => /块定义不存在/u.test(warning)))
  assert.ok(!result.warnings.some((warning) => /文字/u.test(warning)))
})

test('块自引用 / 缺块不无限递归：循环与缺失都进告警', async () => {
  const blocks: DraftBlock[] = [
    {
      name: 'SELF',
      basePoint: [0, 0, 0],
      entities: [
        {
          kind: 'insert',
          rawType: 'INSERT',
          layer: 'L',
          blockName: 'SELF',
          points: [0, 0],
        },
        { kind: 'line', rawType: 'LINE', layer: 'L', points: [0, 0, 1, 0] },
      ],
    },
  ]
  const document = await makeDrawing({
    blocks,
    entities: [
      {
        kind: 'insert',
        rawType: 'INSERT',
        layer: 'L',
        blockName: 'SELF',
        points: [0, 0],
      },
    ],
  })
  const result = buildReferenceGeometry(document, IDENTITY)
  assert.equal(result.segmentCount, 1)
  assert.equal(result.skipped.byReason['block-cycle'], 1)
  assert.ok(result.warnings.some((warning) => /循环引用/u.test(warning)))
})

/* ─────────────────────────── 跳过 / 告警 ─────────────────────────── */

test('M2：text / mtext / hatch 边界进几何；点 / other / 坏几何仍跳过并告警', async () => {
  const document = await makeDrawing({
    layers: ['L'],
    entities: [
      { kind: 'text', rawType: 'TEXT', layer: 'L', points: [0, 0], text: 'hello', textHeight: 5 },
      {
        kind: 'mtext',
        rawType: 'MTEXT',
        layer: 'L',
        points: [0, 100],
        text: 'line1\nline2',
        textHeight: 5,
      },
      {
        kind: 'hatch',
        rawType: 'HATCH',
        layer: 'L',
        points: [],
        loops: [[[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]],
      },
      { kind: 'point', rawType: 'POINT', layer: 'L', points: [0, 0] },
      { kind: 'other', rawType: 'ELLIPSE', layer: 'L', points: [] },
      {
        kind: 'circle',
        rawType: 'CIRCLE',
        layer: 'L',
        points: [0, 0, 1],
        normal: [1, 0, 0],
      },
      {
        kind: 'polyline',
        rawType: 'LWPOLYLINE',
        layer: 'L',
        points: [0, 0, 1, 0],
        bulges: [0, 1],
      },
      { kind: 'line', rawType: 'LINE', layer: 'L', points: [0, 0, 1, 0] },
    ],
  })
  const result = buildReferenceGeometry(document, IDENTITY)
  // 合法 line 1 段 + hatch 闭合 4 段。
  assert.equal(result.segmentCount, 5)
  // TEXT 1 行 + MTEXT 2 行。
  assert.equal(result.textCount, 3)
  assert.equal(result.texts.filter((item) => item.source === 'text').length, 1)
  assert.equal(result.texts.filter((item) => item.source === 'mtext').length, 2)
  const text = result.texts.find((item) => item.source === 'text')
  assert.equal(text?.text, 'hello')
  assert.equal(text?.height, 5)
  assert.deepEqual(text?.position, [0, 0, 0])
  // 跳过：point / other / 非 +Z 圆 / bulge 折线。
  assert.equal(result.skipped.total, 4)
  assert.equal(result.skipped.byKind['point'], 1)
  assert.equal(result.skipped.byKind['other'], 1)
  assert.equal(result.skipped.byReason['ellipse-spline-unsupported'], 1)
  assert.equal(result.skipped.byReason['ocs-unsupported'], 1)
  assert.equal(result.skipped.byReason['polyline-bulge-unsupported'], 1)
  const joined = result.warnings.join('\n')
  assert.match(joined, /HATCH/u)
  assert.match(joined, /ocs-unsupported/u)
  assert.match(joined, /polyline-bulge-unsupported/u)
  assert.ok(!/跳过 1 个文字/u.test(joined), '文字现在是显示图元，不应再报跳过')
})

test('M2：DIMENSION 显示尺寸线 / 箭头 + 文字；不是跳过', async () => {
  const document = await makeDrawing({
    layers: ['L'],
    entities: [
      {
        kind: 'dimension',
        rawType: 'DIMENSION',
        layer: 'L',
        points: [],
        points3d: [0, 0, 0, 1000, 0, 0, 0, 500, 0],
        dimType: 'linear',
        measurement: 1000,
      },
    ],
  })
  const result = buildReferenceGeometry(document, {
    unitScale: 0.001,
    origin: [0, 0, 0],
    rotation: 0,
  })
  assert.equal(result.segmentCount, 7, '两条界线 + 尺寸线 + 四个箭头边')
  assert.equal(result.textCount, 1)
  assert.equal(result.texts[0]?.source, 'dimension')
  assert.match(String(result.texts[0]?.text), /1000/u)
  assert.equal(result.skipped.total, 0)
})

test('M2：块内 ellipse / spline 展开；layer 0 继承 INSERT 图层；非等比缩放圆变椭圆', async () => {
  const blocks: DraftBlock[] = [
    {
      name: 'CIRC',
      basePoint: [0, 0, 0],
      entities: [{ kind: 'circle', rawType: 'CIRCLE', layer: '0', points: [0, 0, 10] }],
    },
    {
      name: 'ES',
      basePoint: [0, 0, 0],
      entities: [
        {
          kind: 'ellipse',
          rawType: 'ELLIPSE',
          layer: '0',
          points: [],
          center: [0, 0, 0],
          majorAxis: [20, 0, 0],
          ratio: 0.5,
          startParam: 0,
          endParam: Math.PI * 2,
        },
        {
          kind: 'spline',
          rawType: 'SPLINE',
          layer: '0',
          points: [],
          degree: 2,
          controlPoints: [0, 0, 0, 30, 0, 0, 60, 30, 0],
          knots: [0, 0, 0, 1, 1, 1],
        },
      ],
    },
  ]
  const document = await makeDrawing({
    layers: ['0', 'CIRC', 'ES'],
    blocks,
    entities: [
      {
        kind: 'insert',
        rawType: 'INSERT',
        layer: 'CIRC',
        blockName: 'CIRC',
        points: [0, 0],
        scale: [2, 1, 1],
      },
      {
        kind: 'insert',
        rawType: 'INSERT',
        layer: 'ES',
        blockName: 'ES',
        points: [0, 0],
      },
    ],
  })
  const result = buildReferenceGeometry(document, IDENTITY)
  assert.deepEqual(result.layers.map((layer) => layer.name), ['CIRC', 'ES'])
  assert.ok(
    !result.availableLayers.some((layer) => layer.name === '0'),
    '块内 layer 0 是继承语义，不应作为可选图层',
  )
  assert.equal(result.segmentCount, 64 * 3)
  assert.equal(result.skipped.total, 0)

  // 半径 10 的圆在 scale [2,1] 下：x ±20、y ±10。
  const circlePositions = layerOf(result, 'CIRC')
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let index = 0; index + 5 < circlePositions.length; index += 6) {
    for (const pointIndex of [index, index + 3]) {
      const x = circlePositions[pointIndex] ?? 0
      const y = circlePositions[pointIndex + 1] ?? 0
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
  }
  assert.ok(Math.abs(minX + 20) < 1e-6, `minX=${minX}`)
  assert.ok(Math.abs(maxX - 20) < 1e-6, `maxX=${maxX}`)
  assert.ok(Math.abs(minY + 10) < 1e-6, `minY=${minY}`)
  assert.ok(Math.abs(maxY - 10) < 1e-6, `maxY=${maxY}`)
})

test('M1：图层过滤只输出所选图层；availableLayers 完整；未知图层告警', async () => {
  const document = await makeDrawing({
    layers: ['0', 'A', 'B'],
    entities: [
      { kind: 'line', rawType: 'LINE', layer: 'A', points: [0, 0, 10, 0] },
      { kind: 'line', rawType: 'LINE', layer: 'B', points: [0, 0, 20, 0] },
      { kind: 'text', rawType: 'TEXT', layer: 'B', points: [0, 0], text: 'B-text', textHeight: 5 },
    ],
  })
  const result = buildReferenceGeometry(document, IDENTITY, { layers: ['B'] })
  assert.deepEqual(result.layers.map((layer) => layer.name), ['B'])
  assert.equal(result.layers[0]?.entityCount, 2)
  assert.equal(result.layers[0]?.segmentCount, 1)
  assert.equal(result.layers[0]?.textCount, 1)
  assert.equal(result.segmentCount, 1)
  assert.equal(result.textCount, 1)
  assert.deepEqual(result.availableLayers.map((layer) => layer.name), ['A', 'B'])

  const unknown = buildReferenceGeometry(document, IDENTITY, { layers: ['B', 'Z'] })
  assert.deepEqual(unknown.layers.map((layer) => layer.name), ['B'])
  assert.ok(unknown.warnings.some((warning) => /Z/u.test(warning) && /不存在/u.test(warning)))
})

test('M1：按图层着色优先 DXF 图层色，缺失用稳定默认色；自定义色覆盖全部', async () => {
  const document = await makeDrawing({
    layers: ['A', 'B', 'C'],
    layerColors: [
      { name: 'A', rgb: '#ff0000' },
      { name: 'B', rgb: '#00ff00' },
    ],
    entities: [
      { kind: 'line', rawType: 'LINE', layer: 'A', points: [0, 0, 10, 0] },
      { kind: 'line', rawType: 'LINE', layer: 'B', points: [0, 0, 10, 0] },
      { kind: 'line', rawType: 'LINE', layer: 'C', points: [0, 0, 10, 0] },
      { kind: 'text', rawType: 'TEXT', layer: 'A', points: [0, 0], text: 'A-text', textHeight: 5 },
    ],
  })
  const layerColors = buildReferenceGeometry(document, IDENTITY)
  const colorOf = (name: string) =>
    layerColors.layers.find((layer) => layer.name === name)?.color
  assert.equal(colorOf('A'), '#ff0000')
  assert.equal(colorOf('B'), '#00ff00')
  assert.equal(layerColors.texts[0]?.color, '#ff0000')
  const stable = colorOf('C')
  assert.match(String(stable), /^#[0-9a-fA-F]{6}$/u)
  const again = buildReferenceGeometry(document, IDENTITY)
  assert.equal(again.layers.find((layer) => layer.name === 'C')?.color, stable, '稳定默认色')

  const custom = buildReferenceGeometry(document, IDENTITY, {
    colorMode: 'custom',
    customColor: '#123456',
  })
  assert.ok(custom.layers.every((layer) => layer.color === '#123456'))
  assert.equal(custom.texts[0]?.color, '#123456')
})

test('空图纸 / 只有不支持的图元：warning 明说没有可显示几何', async () => {
  const document = await makeDrawing({
    entities: [{ kind: 'point', rawType: 'POINT', layer: 'L', points: [0, 0] }],
  })
  const result = buildReferenceGeometry(document, IDENTITY)
  assert.equal(result.segmentCount, 0)
  assert.equal(result.textCount, 0)
  assert.equal(result.skipped.byKind['point'], 1)
  assert.ok(result.warnings.some((warning) => /没有可显示的线框几何/u.test(warning)))
})

test('transform 非法（unitScale / origin / rotation）明确抛 ReferenceGeometryError', async () => {
  const document = await makeDrawing({
    entities: [{ kind: 'line', rawType: 'LINE', layer: 'L', points: [0, 0, 1, 0] }],
  })
  for (const transform of [
    { ...IDENTITY, unitScale: 0 },
    { ...IDENTITY, unitScale: Number.NaN },
    { ...IDENTITY, rotation: Number.POSITIVE_INFINITY },
    { ...IDENTITY, origin: [0, 0] as unknown as readonly [number, number, number] },
  ]) {
    assert.throws(() => buildReferenceGeometry(document, transform), /unitScale|origin|rotation/u)
  }
})
