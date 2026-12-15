/**
 * 结构参照几何（DXF / DWG 解析结果 → XY 平面线框）契约测试。
 *
 * 用 `createMemoryBackend` 造图纸（不依赖 draft-rs 构建产物），钉住：
 *  1. 单位 / 原点 / 绕 Z 旋转换算到米，z 统一压到原点 z（默认 0）；
 *  2. line / polyline / circle / arc / ellipse / spline 都能成线，按图层合并；
 *  3. 块 INSERT 递归展开（含嵌套 / 缩放 / 旋转），缺失块、块属性计数告警；
 *  4. 文字 / 填充 / 标注 / 点等跳过并进 warnings，不静默丢；
 *  5. 坏几何（bulge / 非 +Z 法向）按原因跳过并告警。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftBlock, DraftDocument, DraftEntity } from '@building-in-one/bio-draft'

import { buildReferenceGeometry } from './struct-reference-geometry.ts'
import type { ReferenceGeometryResult, ReferenceTransform } from './struct-reference-geometry.ts'

interface DrawingSpec {
  readonly layers?: readonly string[]
  readonly entities: readonly DraftEntity[]
  readonly blocks?: readonly DraftBlock[]
  readonly insunits?: number
}

async function makeDrawing(spec: DrawingSpec): Promise<DraftDocument> {
  return createDraftService(
    createMemoryBackend({
      layers: spec.layers ?? ['0', 'L'],
      entities: spec.entities,
      ...(spec.blocks === undefined ? {} : { blocks: spec.blocks }),
      ...(spec.insunits === undefined ? {} : { insunits: spec.insunits }),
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

  assert.deepEqual(result.layers.map((layer) => layer.name), ['IN'])
  // 顶层 B（缩放 2 + 旋转 90°）：局部 (0,0) → (100,0)，局部 (10,0) → (100,20)。
  const positions = layerOf(result, 'IN')
  assert.deepEqual(segmentAt(positions, 0), [100, 0, 0, 100, 20, 0])
  // 嵌套 C(0,100) 里的 B(5,0)：局部 (0,0) → (5,100)，(10,0) → (15,100)。
  assert.equal(hasSegment(positions, [5, 100, 0], [15, 100, 0]), true)
  // 两个块实例各含一条 line + 一个 64 段圆。
  assert.equal(result.segmentCount, 2 * (1 + 64))

  assert.equal(result.skipped.byKind['text'], 3, '两个块内 TEXT + 一条块属性')
  assert.equal(result.skipped.byKind['insert'], 1, '缺失块 INSERT')
  assert.equal(result.skipped.byReason['block-missing'], 1)
  assert.equal(result.skipped.byReason['block-attributes'], 1)
  assert.equal(result.skipped.total, 4)
  assert.ok(result.warnings.some((warning) => /文字/u.test(warning)))
  assert.ok(result.warnings.some((warning) => /块定义不存在/u.test(warning)))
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

test('文字 / 填充 / 标注 / 点 / other / 坏几何都跳过并给出 warnings', async () => {
  const document = await makeDrawing({
    layers: ['L'],
    entities: [
      { kind: 'text', rawType: 'TEXT', layer: 'L', points: [0, 0], text: 'hello' },
      { kind: 'mtext', rawType: 'MTEXT', layer: 'L', points: [0, 0], text: 'hello' },
      { kind: 'hatch', rawType: 'HATCH', layer: 'L', points: [] },
      { kind: 'dimension', rawType: 'DIMENSION', layer: 'L', points: [] },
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
  assert.equal(result.segmentCount, 1, '只有一条合法 line')
  assert.equal(result.skipped.total, 8)
  assert.equal(result.skipped.byKind['text'], 1)
  assert.equal(result.skipped.byKind['mtext'], 1)
  assert.equal(result.skipped.byKind['hatch'], 1)
  assert.equal(result.skipped.byKind['dimension'], 1)
  assert.equal(result.skipped.byKind['point'], 1)
  assert.equal(result.skipped.byKind['other'], 1)
  assert.equal(result.skipped.byReason['ellipse-spline-unsupported'], 1)
  assert.equal(result.skipped.byReason['ocs-unsupported'], 1)
  assert.equal(result.skipped.byReason['polyline-bulge-unsupported'], 1)
  const joined = result.warnings.join('\n')
  assert.match(joined, /文字/u)
  assert.match(joined, /填充/u)
  assert.match(joined, /标注/u)
  assert.match(joined, /ocs-unsupported/u)
  assert.match(joined, /polyline-bulge-unsupported/u)
})

test('空 / 全跳过图纸不静默空白：warning 明说没有可显示几何', async () => {
  const document = await makeDrawing({
    entities: [{ kind: 'text', rawType: 'TEXT', layer: 'L', points: [0, 0], text: 'x' }],
  })
  const result = buildReferenceGeometry(document, IDENTITY)
  assert.equal(result.segmentCount, 0)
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
