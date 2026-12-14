import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDocumentFromJson, createDraftService, createMemoryBackend } from './document.ts'
import type { DraftEntity } from './types.ts'

/** 一张最小的示意图纸：两条线、一个圆、一段文字，分属两个图层。 */
const SAMPLE: DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
  { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 4, 6, 4] },
  { kind: 'circle', rawType: 'CIRCLE', layer: '柱', points: [0, 0, 0.3] },
  { kind: 'text', rawType: 'TEXT', layer: '标注', points: [3, 4], text: 'B1 300x600' },
  { kind: 'other', rawType: 'HATCH', layer: '填充', points: [] },
]

function sampleService() {
  return createDraftService(createMemoryBackend({ entities: SAMPLE }))
}

test('契约：打开图纸后可按图层查询', async () => {
  const service = sampleService()
  const document = await service.open(new Uint8Array([1]))

  assert.equal(document.format, 'dxf')
  assert.deepEqual(document.layers, ['梁', '柱', '标注', '填充'])
  assert.equal(document.entities().length, 5)
  assert.equal(document.entities({ layers: ['梁'] }).length, 2)
})

test('契约：按种类与图层组合过滤（AND 语义）', async () => {
  const document = await sampleService().open(new Uint8Array([1]))

  assert.equal(document.entities({ kinds: ['line'] }).length, 2)
  assert.equal(document.entities({ layers: ['梁'], kinds: ['circle'] }).length, 0)
})

test('契约：包围盒查询只做粗筛，排除无坐标的图元', async () => {
  const document = await sampleService().open(new Uint8Array([1]))

  const hits = document.entities({ bbox: { minX: -1, minY: -1, maxX: 1, maxY: 1 } })
  // 命中：圆（圆心 0,0）、第一条线的起点；HATCH 没有坐标，被排除
  assert.ok(hits.some((e) => e.kind === 'circle'))
  assert.ok(!hits.some((e) => e.kind === 'other'), '无坐标图元不应落进范围查询')
})

test('契约：文档包围盒与跳过计数如实暴露', async () => {
  const document = await sampleService().open(new Uint8Array([1]))

  assert.deepEqual(document.bbox, { minX: 0, minY: 0, maxX: 6, maxY: 4 })
  assert.equal(document.skipped, 1, 'HATCH 未被处理，必须如实计数')
})

test('契约：文字图元带内容', async () => {
  const document = await sampleService().open(new Uint8Array([1]))
  const texts = document.entities({ kinds: ['text'] })
  assert.equal(texts.length, 1)
  assert.equal(texts[0]!.text, 'B1 300x600')
})

test('契约：空文件显式失败，不返回空文档', async () => {
  await assert.rejects(() => sampleService().open(new Uint8Array()), /空文件/)
})

test('契约：后端返回的 JSON 可被直接包装成文档', () => {
  const json = JSON.stringify({
    format: 'dwg',
    layers: ['0'],
    entities: [{ kind: 'line', raw_type: 'LINE', layer: '0', points: [0, 0, 1, 1] }],
    bbox: [0, 0, 1, 1],
    skipped: 0,
  })
  const document = createDocumentFromJson(json)
  assert.equal(document.format, 'dwg')
  assert.equal(document.entities().length, 1)
  assert.equal(document.entities()[0]!.rawType, 'LINE')
})

test('契约：后端标识写进服务（供溯源）', async () => {
  const service = sampleService()
  assert.equal(service.backend, 'memory')
  assert.equal(typeof service.version, 'string')
})

/* ───────────────── P6.2：面来源 / 真实 Z / $INSUNITS ───────────────── */

test('契约：旧六种 kind 的 points 布局逐位不变', async () => {
  const document = await sampleService().open(new Uint8Array([1]))
  assert.deepEqual(document.entities()[0]!.points, [0, 0, 6, 0])
  assert.deepEqual(document.entities()[2]!.points, [0, 0, 0.3])
  // 新增字段缺省时不出现（旧后端输出逐位不变）
  assert.equal('points3d' in document.entities()[0]!, false)
  assert.equal(document.insunits, undefined)
})

test('契约：face3d / hatch / polyline3d 走可选字段，points 为空', () => {
  const json = JSON.stringify({
    format: 'dxf',
    layers: ['面'],
    entities: [
      {
        kind: 'face3d',
        raw_type: '3DFACE',
        layer: '面',
        points3d: [0, 0, 1, 4, 0, 1, 4, 3, 1],
      },
      {
        kind: 'hatch',
        raw_type: 'HATCH',
        layer: '面',
        loops: [
          [[0, 0, 2], [4, 0, 2], [4, 3, 2], [0, 3, 2]],
          [[1, 1, 2], [2, 1, 2], [2, 2, 2]],
        ],
        arcApprox: true,
      },
      { kind: 'polyline3d', raw_type: 'POLYLINE', layer: '面', points3d: [0, 0, 0, 1, 0, 1], closed: true },
    ],
    bbox: [0, 0, 4, 3],
    skipped: 0,
    insunits: 6,
  })
  const document = createDocumentFromJson(json)
  const [face, hatch, polyline] = document.entities()
  assert.equal(face!.kind, 'face3d')
  assert.deepEqual(face!.points3d, [0, 0, 1, 4, 0, 1, 4, 3, 1])
  assert.deepEqual(face!.points, [])
  assert.equal(hatch!.loops?.length, 2, '两个环（外环 + 岛）按文件顺序保留')
  assert.equal(hatch!.loops?.[0]!.length, 4)
  assert.equal(hatch!.arcApprox, true)
  assert.equal(polyline!.closed, true)
  assert.equal(document.insunits, 6, '$INSUNITS 如实转达，不做单位映射')
})

test('契约：没有坐标的新 kind 按 points3d / loops 的 xy 参与包围盒查询', () => {
  const json = JSON.stringify({
    format: 'dxf',
    layers: ['面'],
    entities: [
      { kind: 'face3d', raw_type: '3DFACE', layer: '面', points3d: [100, 100, 1, 104, 100, 1, 104, 103, 1] },
      { kind: 'hatch', raw_type: 'HATCH', layer: '面', loops: [[[0, 0, 2], [4, 0, 2], [4, 3, 2]]] },
    ],
    bbox: [0, 0, 104, 103],
    skipped: 0,
  })
  const document = createDocumentFromJson(json)
  const near = document.entities({ bbox: { minX: -1, minY: -1, maxX: 5, maxY: 5 } })
  assert.equal(near.length, 1)
  assert.equal(near[0]!.kind, 'hatch')
})

test('契约：ellipse / spline 进入契约（P326），字段 snake→camel 且畸形值降级', () => {
  const json = JSON.stringify({
    format: 'dxf',
    layers: ['曲线'],
    entities: [
      {
        kind: 'ellipse',
        raw_type: 'ELLIPSE',
        layer: '曲线',
        points: [],
        center: [10, 5, 2],
        major_axis: [3, 0, 0],
        ratio: 0.5,
        start_param: 0,
        end_param: Math.PI,
        extrusion: [0, 0, 1],
      },
      {
        kind: 'spline',
        raw_type: 'SPLINE',
        layer: '曲线',
        points: [],
        degree: 3,
        control_points: [0, 0, 0, 1, 2, 0, 2, -1, 0, 3, 0, 0],
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        weights: [1, 1, 1, 1],
        closed: false,
        periodic: false,
        planar: true,
      },
      {
        kind: 'spline',
        raw_type: 'SPLINE',
        layer: '曲线',
        points: [],
        degree: 99,
        control_points: [0, 0, 0, 1, 1],
        knots: [1, 0],
        weights: [0],
        periodic: 'yes',
      },
    ],
    bbox: null,
    skipped: 0,
  })
  const document = createDocumentFromJson(json)
  const [ellipse, spline, broken] = document.entities()

  assert.equal(ellipse!.kind, 'ellipse')
  assert.deepEqual(ellipse!.center, [10, 5, 2])
  assert.deepEqual(ellipse!.majorAxis, [3, 0, 0])
  assert.equal(ellipse!.ratio, 0.5)
  assert.equal(ellipse!.startParam, 0)
  assert.equal(ellipse!.endParam, Math.PI)
  assert.deepEqual(ellipse!.extrusion, [0, 0, 1])

  assert.equal(spline!.kind, 'spline')
  assert.equal(spline!.degree, 3)
  assert.deepEqual(spline!.controlPoints, [0, 0, 0, 1, 2, 0, 2, -1, 0, 3, 0, 0])
  assert.deepEqual(spline!.knots, [0, 0, 0, 0, 1, 1, 1, 1])
  assert.deepEqual(spline!.weights, [1, 1, 1, 1])
  assert.equal(spline!.closed, false)
  assert.equal(spline!.periodic, false)
  assert.equal(spline!.planar, true)
  assert.equal('extrusion' in spline!, false)

  // 畸形第二样条：degree 越界、控制点不是 3 的倍数、节点下降、权重 0、
  // periodic 不是布尔——丢字段不丢图元（消费方按缺字段跳过）。
  assert.equal(broken!.kind, 'spline')
  assert.equal('degree' in broken!, false)
  assert.equal('controlPoints' in broken!, false)
  assert.equal('knots' in broken!, false)
  assert.equal('weights' in broken!, false)
  assert.equal('periodic' in broken!, false)
})

test('契约：畸形图元降级而不是抛异常（缺字段 / null / NaN / 未知 kind）', () => {
  const json = JSON.stringify({
    format: 'dxf',
    layers: ['0', 7, null],
    entities: [
      { kind: 'line', raw_type: 'LINE', layer: '0', points: [0, 0, 1, Number.NaN] },
      { kind: 'hatch', raw_type: 'HATCH', layer: '0', loops: 'nonsense' },
      { kind: 'face3d', raw_type: '3DFACE', layer: '0', points3d: [0, 0, 0, 1, 0] },
      { kind: 'brand-new-kind', raw_type: 'NEW', layer: '0', points: [0, 0, 1, 1] },
      { kind: 'circle', raw_type: 'CIRCLE', layer: '0', points: null, elevation: 'high' },
      null,
    ],
    bbox: null,
    skipped: 'many',
    insunits: 0,
  })
  const document = createDocumentFromJson(json)
  // `null` 图元也是畸形输入：整条丢弃，其余继续（不抛 TypeError）
  assert.equal(document.entities().length, 5)
  assert.deepEqual(document.layers, ['0'], '非字符串图层名被过滤')
  assert.equal(document.skipped, 0, '非法 skipped 退成 0')
  assert.equal(document.insunits, undefined, '0（无单位）与缺失同义')
  const line = document.entities()[0]!
  assert.equal(line.kind, 'line')
  assert.deepEqual(line.points, [], '含 NaN 的坐标整段丢掉，保留图元身份')
  const hatch = document.entities()[1]!
  assert.equal(hatch.kind, 'hatch')
  assert.equal('loops' in hatch, false)
  const face = document.entities()[2]!
  assert.equal('points3d' in face, false, '长度不是 3 的倍数的顶点整段丢掉')
  assert.equal(document.entities()[3]!.kind, 'other', '不认识的 kind 退成 other')
  assert.equal(document.entities()[4]!.kind, 'circle')
  assert.equal('elevation' in document.entities()[4]!, false)
})

test('契约：内存后端可产出新 kind 与 $INSUNITS（UI 联调 / 测试用）', async () => {
  const backend = createMemoryBackend({
    entities: [
      { kind: 'hatch', rawType: 'HATCH', layer: '填充', points: [], loops: [[[0, 0, 0], [2, 0, 0], [2, 2, 0]]] },
    ],
    insunits: 4,
  })
  const document = await createDraftService(backend).open(new Uint8Array([1]))
  assert.equal(document.insunits, 4)
  assert.equal(document.entities()[0]!.loops?.length, 1)
  assert.deepEqual(document.bbox, { minX: 0, minY: 0, maxX: 2, maxY: 2 })
})

test('契约：块 / 布局 / 外部参照 / 编组 / DIMENSION 进入只读文档', async () => {
  const backend = createMemoryBackend({
    entities: [
      {
        kind: 'insert',
        rawType: 'INSERT',
        layer: '0',
        points: [100, 200],
        blockName: 'GIRDER',
        scale: [2, 2, 1],
        rotation: 0.5,
        attributes: [{ tag: 'NO', value: 'B1' }],
      },
      {
        kind: 'dimension',
        rawType: 'DIMENSION',
        layer: '标注',
        points: [],
        dimType: 'linear',
        points3d: [0, 0, 0, 1000, 0, 0, 500, -200, 0],
        text: '1000',
        measurement: 1000,
        style: 'Standard',
      },
    ],
    blocks: [
      {
        name: 'GIRDER',
        basePoint: [0, 0, 0],
        anonymous: true,
        entities: [{ kind: 'line', rawType: 'LINE', layer: '0', points: [0, 0, 1, 0] }],
      },
    ],
    layouts: [{ name: 'Sheet2', tabOrder: 2, paperWidth: 420, paperHeight: 297 }],
    xrefs: [{ name: 'XREF_PLAN', path: 'plan.dxf', insertPoint: [0, 0, 0] }],
    groups: [{ name: 'GRP1', description: '测试', entities: [0, 1] }],
  })
  const document = await createDraftService(backend).open(new Uint8Array([1]))

  assert.equal(document.blocks.length, 1)
  assert.equal(document.blocks[0]!.name, 'GIRDER')
  assert.equal(document.blocks[0]!.anonymous, true)
  assert.equal(document.blocks[0]!.entities.length, 1)

  assert.equal(document.layouts.length, 1)
  assert.equal(document.layouts[0]!.name, 'Sheet2')
  assert.equal(document.layouts[0]!.paperWidth, 420)

  assert.equal(document.xrefs.length, 1)
  assert.equal(document.xrefs[0]!.path, 'plan.dxf')

  assert.equal(document.groups.length, 1)
  assert.deepEqual(document.groups[0]!.entities, [0, 1])

  const insert = document.entities()[0]!
  assert.equal(insert.kind, 'insert')
  assert.equal(insert.blockName, 'GIRDER')
  assert.deepEqual(insert.scale, [2, 2, 1])
  assert.equal(insert.attributes?.[0]?.value, 'B1')

  const dimension = document.entities()[1]!
  assert.equal(dimension.kind, 'dimension')
  assert.equal(dimension.dimType, 'linear')
  assert.equal(dimension.measurement, 1000)
  assert.equal(dimension.points3d?.length, 9)

  // 写出载荷原样带上顶层结构（后端据此写 DXF）
  const written: string[] = []
  const capture = {
    name: 'capture',
    version: '0',
    read: () => '{}',
    write: (json: string) => {
      written.push(json)
      return new Uint8Array([1])
    },
  }
  await createDraftService(capture).save({
    layers: ['0'],
    entities: document.entities(),
    blocks: document.blocks,
    layouts: document.layouts,
    xrefs: document.xrefs,
    groups: document.groups,
  })
  const payload = JSON.parse(written[0]!) as Record<string, unknown>
  assert.equal((payload.blocks as unknown[]).length, 1)
  assert.equal((payload.layouts as unknown[]).length, 1)
  assert.equal((payload.xrefs as unknown[]).length, 1)
  assert.equal((payload.groups as unknown[]).length, 1)
})

test('契约：块/布局/编组的畸形字段降级而不是抛异常', async () => {
  const backend = createMemoryBackend({ entities: [{ kind: 'line', rawType: 'LINE', layer: '0', points: [0, 0, 1, 1] }] })
  const document = await createDraftService(backend).open(new Uint8Array([1]))
  // 后端没给顶层数组时一律是空数组（旧后端兼容）
  assert.deepEqual(document.blocks, [])
  assert.deepEqual(document.layouts, [])
  assert.deepEqual(document.xrefs, [])
  assert.deepEqual(document.groups, [])

  // 手改的 JSON：坏项单丢、越界编组成员被过滤
  const { createDocumentFromJson } = await import('./document.ts')
  const handMade = createDocumentFromJson(
    JSON.stringify({
      entities: [{ kind: 'line', layer: '0', points: [0, 0, 1, 1] }],
      blocks: [{ name: '', entities: [] }, { name: 'OK', entities: 'nope' }],
      layouts: [{ name: 'L', paperWidth: 'x' }, null],
      xrefs: [{ name: 'X', path: 42 }],
      groups: [{ name: 'G', entities: [0, 99, 'bad'] }],
    }),
  )
  assert.equal(handMade.blocks.length, 1, '空名块被丢')
  assert.equal(handMade.blocks[0]!.name, 'OK')
  assert.equal(handMade.blocks[0]!.entities.length, 0, '非数组 entities 降级为空')
  assert.equal(handMade.layouts.length, 1)
  assert.equal(handMade.layouts[0]!.paperWidth, 0, '非法纸张宽度降级为 0')
  assert.equal(handMade.xrefs.length, 1)
  assert.equal(handMade.xrefs[0]!.path, '', '非法 path 降级为空串')
  assert.deepEqual(handMade.groups[0]!.entities, [0], '越界/非整数成员被过滤')
})

test('契约：图层颜色进入文档，且能原样交给写出（P325）', async () => {
  const backend = createMemoryBackend({
    entities: [{ kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 1, 1] }],
    layers: ['0', '梁'],
    layerColors: [
      { name: '梁', rgb: '#FF0000', aci: 1 },
      { name: '0', rgb: '#ffffff', aci: 7 },
    ],
  })
  const document = await createDraftService(backend).open(new Uint8Array([1]))

  assert.deepEqual(
    document.layerColors.map((color) => color.name),
    ['梁', '0'],
    '按后端顺序给颜色',
  )
  const beam = document.layerColors[0]!
  assert.equal(beam.rgb, '#ff0000', '显示色统一小写（大小写不敏感）')
  assert.equal(beam.aci, 1, '索引色原样保留，写出时才能还原')

  const written: string[] = []
  const capture = {
    name: 'capture',
    version: '0',
    read: () => '{}',
    write: (json: string) => {
      written.push(json)
      return new Uint8Array([1])
    },
  }
  await createDraftService(capture).save({
    layers: document.layers,
    layerColors: document.layerColors,
    entities: document.entities(),
  })
  const payload = JSON.parse(written[0]!) as { layerColors?: unknown[] }
  assert.equal(payload.layerColors?.length, 2, '颜色随 save 一起写进后端载荷')
})

test('契约：旧文档（没有 layerColors）照常打开，颜色为空', async () => {
  // 旧后端/旧文件只有 layers：不能因为缺字段报错——这是升级后的必需路径。
  const document = createDocumentFromJson(
    JSON.stringify({
      format: 'dxf',
      layers: ['0', '梁'],
      entities: [{ kind: 'line', raw_type: 'LINE', layer: '梁', points: [0, 0, 1, 1] }],
      bbox: [0, 0, 1, 1],
      skipped: 0,
    }),
  )
  assert.deepEqual(document.layers, ['0', '梁'])
  assert.deepEqual(document.layerColors, [], '旧文件没有颜色 → 空数组，UI 用默认色板')
})

test('契约：畸形图层颜色降级（丢颜色不丢图层/文档）', () => {
  const document = createDocumentFromJson(
    JSON.stringify({
      format: 'dxf',
      layers: ['0', '梁', '柱'],
      layerColors: [
        { name: '梁', rgb: 'red', aci: 1 },
        { name: '', rgb: '#ff0000' },
        { name: '柱', rgb: '#00FF00', aci: 999 },
        { name: '柱', rgb: '#0000ff' },
        { name: 7, rgb: '#ffffff' },
        null,
      ],
      entities: [{ kind: 'line', raw_type: 'LINE', layer: '梁', points: [0, 0, 1, 1] }],
    }),
  )
  // 名字合法 + rgb 合法的条目才保留；重名只留第一条；越界 aci 丢掉但颜色还在
  assert.deepEqual(document.layerColors, [{ name: '柱', rgb: '#00ff00' }])
  assert.deepEqual(document.layers, ['0', '梁', '柱'], '图层表不受坏颜色影响')
  assert.equal(document.entities().length, 1)
})

test('契约：图纸单位 insunits 随 save 写进后端载荷；缺省不写；非法值显式拒绝', async () => {
  const written: string[] = []
  const capture = {
    name: 'capture',
    version: '0',
    read: () => '{}',
    write: (json: string) => {
      written.push(json)
      return new Uint8Array([1])
    },
  }
  const service = createDraftService(capture)
  const entities: DraftEntity[] = [
    { kind: 'line', rawType: 'LINE', layer: '0', points: [0, 0, 10, 5] },
  ]

  await service.save({ layers: ['0'], entities, insunits: 4 })
  const withUnits = JSON.parse(written[0]!) as { insunits?: number }
  assert.equal(withUnits.insunits, 4, 'save 必须在 JSON 顶层透传 insunits')

  await service.save({ layers: ['0'], entities })
  const withoutUnits = JSON.parse(written[1]!) as { insunits?: number }
  assert.equal('insunits' in withoutUnits, false, '缺省时不写该变量（旧调用方兼容）')

  for (const bad of [99, -1, 3.5]) {
    await assert.rejects(
      () => service.save({ layers: ['0'], entities, insunits: bad }),
      /insunits 必须是 0\.\.20 的整数/,
    )
  }
  assert.equal(written.length, 2, '非法单位零写出')
})
