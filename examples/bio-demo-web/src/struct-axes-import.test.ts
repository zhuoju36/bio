/**
 * **DXF/DWG 轴线导入**端点纯函数的契约测试。
 *
 * 钉住的是"一次导入能不能被信任"的决策点：
 *
 *  - scan：文件事实（格式 / `$INSUNITS` / 建议单位 / 图元数）、按图层与类型
 *    的计数、跳过原因（point/text/other）；
 *  - import：图层 / 类型过滤、单位换算（mm → m）、origin / rotation、
 *    `created` / `ids` / `skipped` / `warnings` 的真实数字；
 *  - 坏图元**跳过并报告**，绝不写坏轴线；只要写进去就在**一条 undo** 里；
 *  - 坏文件 400（带解析器原文）、非法选项 400、缺解析器 503；
 *  - 整圆用「整圆弧」表示：`validateAxes` 接受、`curveShapeIsClosed` 判闭合；
 *    等半径 ellipse 也能通过，但导入固定选 arc（这里钉住选择依据）。
 *
 * 契约用例不依赖 draft-rs 构建产物：用 `createMemoryBackend` 造与
 * {@link FIXTURE_DXF} **同一份图元**的 `DraftDocument`。另有最后一个集成用例
 * 在找到真实 `draft_io.js` 时用内联 DXF 文本真解析一遍（找不到就 skip），
 * 证明夹具本身是合法 DXF、且后端把图元读成我们断言的那几类。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { newGuid } from '@building-in-one/bio-core'
import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'
import { curveShapeIsClosed, curveShapeLength, sampleCurveShape } from '@building-in-one/bio-geo'
import {
  CONVENTIONS,
  FORMAT_VERSION_V8,
  validateAxes,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8, StructAxis } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  MAX_AXES_IMPORT_BYTES,
  axesImportApplyRequest,
  axesImportScanRequest,
  resolveAxesDrawingParser,
  unitScaleFromInsunits,
} from './struct-axes-import.ts'
import type { AxesDrawingParser, AxesImportScanSuccessBody } from './struct-axes-import.ts'
import type { StructEditService } from './struct-edit.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

/**
 * 内联极小 DXF：2 个业务图层（AXIS / TEXT）+ 默认图层 0；`$INSUNITS=4`（mm）。
 *
 * 图元：AXIS 上 line×2 + arc×1 + circle×1 + LWPOLYLINE×1 + POINT×1；
 * TEXT 上 TEXT×1。这就是契约测试与真实解析集成测试共用的同一份事实。
 *
 * 注意：DXF 的字符串以换行分隔、最后要有 `0 / EOF` 两行；here-string 里
 * 不要用与文件结束标记同名的 heredoc 分隔符（那是测试文件的坑，不是 DXF 的）。
 */
const FIXTURE_DXF = `0
SECTION
2
HEADER
9
$ACADVER
1
AC1015
9
$INSUNITS
70
4
0
ENDSEC
0
SECTION
2
TABLES
0
TABLE
2
LAYER
70
2
0
LAYER
2
AXIS
70
0
62
7
6
CONTINUOUS
0
LAYER
2
TEXT
70
0
62
1
6
CONTINUOUS
0
ENDTAB
0
ENDSEC
0
SECTION
2
ENTITIES
0
LINE
8
AXIS
10
0.0
20
0.0
30
0.0
11
6.0
21
0.0
31
0.0
0
LINE
8
AXIS
10
0.0
20
3.0
30
0.0
11
6.0
21
3.0
31
0.0
0
ARC
8
AXIS
10
3.0
20
0.0
30
0.0
40
1.0
50
0.0
51
90.0
0
CIRCLE
8
AXIS
10
3.0
20
3.0
30
0.0
40
0.5
0
LWPOLYLINE
8
AXIS
90
3
70
0
10
0.0
20
5.0
10
2.0
20
5.0
10
2.0
20
6.0
0
POINT
8
AXIS
10
5.0
20
5.0
30
0.0
0
TEXT
8
TEXT
10
0.0
20
8.0
30
0.0
40
0.25
1
AX
0
ENDSEC
0
EOF
`

/** 与 {@link FIXTURE_DXF} 逐图元对应的契约夹具（不依赖 wasm）。 */
const FIXTURE_ENTITIES: readonly DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: 'AXIS', points: [0, 0, 6, 0] },
  { kind: 'line', rawType: 'LINE', layer: 'AXIS', points: [0, 3, 6, 3] },
  {
    kind: 'arc',
    rawType: 'ARC',
    layer: 'AXIS',
    points: [3, 0, 1, 0, Math.PI / 2],
  },
  { kind: 'circle', rawType: 'CIRCLE', layer: 'AXIS', points: [3, 3, 0.5] },
  {
    kind: 'polyline',
    rawType: 'LWPOLYLINE',
    layer: 'AXIS',
    points: [0, 5, 2, 5, 2, 6],
    closed: false,
  },
  { kind: 'point', rawType: 'POINT', layer: 'AXIS', points: [5, 5] },
  {
    kind: 'text',
    rawType: 'TEXT',
    layer: 'TEXT',
    points: [0, 8],
    text: 'AX',
  },
]

async function createFixtureDocument(): Promise<DraftDocument> {
  return createDraftService(
    createMemoryBackend({
      layers: ['0', 'AXIS', 'TEXT'],
      entities: FIXTURE_ENTITIES,
      insunits: 4,
    }),
  ).open(new Uint8Array([1]))
}

/** 注入式解析器：总是返回同一份内存图纸（可换成抛错）。 */
function fixtureParser(
  document: DraftDocument | null = null,
  error: Error | null = null,
): AxesDrawingParser {
  return {
    format: 'dxf',
    description: '内存夹具',
    open: async () => {
      if (error !== null) throw error
      return document ?? (await createFixtureDocument())
    },
  }
}

/** 一个可撤销的 v8 工作台服务替身（真的 `StructModelStore`）。 */
interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(overrides: Partial<ProjectDocumentV8> = {}): Harness {
  const store = StructModelStore.from(baseDocument(overrides))
  return {
    store,
    service: {
      document: () => store.documentV8(),
      edit: (mutate) => {
        mutate(store)
      },
    },
  }
}

function baseDocument(overrides: Partial<ProjectDocumentV8> = {}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: newGuid(),
    name: '轴线导入',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    nextAxisId: 1,
    axes: [],
    joints: [],
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
}

function scanBody(body: unknown): AxesImportScanSuccessBody {
  const value = body as { ok?: unknown }
  assert.equal(value?.ok, true, JSON.stringify(body))
  return body as AxesImportScanSuccessBody
}

/* ─────────────────────────── 单位 ─────────────────────────── */

test('单位建议：$INSUNITS 枚举 → 米（4=mm→0.001、6=m→1）；0/未知不猜', () => {
  assert.equal(unitScaleFromInsunits(4), 0.001)
  assert.equal(unitScaleFromInsunits(5), 0.01)
  assert.equal(unitScaleFromInsunits(1), 0.0254)
  assert.equal(unitScaleFromInsunits(6), 1)
  assert.equal(unitScaleFromInsunits(undefined), null)
  assert.equal(unitScaleFromInsunits(0), null)
  assert.equal(unitScaleFromInsunits(999), null)
})

/* ─────────────────────────── scan ─────────────────────────── */

test('scan：文件事实 + 图层计数 + 类型计数 + 不可导图元 warning', async () => {
  const result = await axesImportScanRequest({
    name: 'plan.dxf',
    bytes: Buffer.from(FIXTURE_DXF, 'utf8'),
    parser: fixtureParser(),
  })
  assert.equal(result.status, 200)
  const body = scanBody(result.body)
  assert.deepEqual(body.file, {
    name: 'plan.dxf',
    format: 'dxf',
    insunits: 4,
    unitScaleSuggestion: 0.001,
    entityCount: 7,
  })
  assert.deepEqual(body.kinds, {
    line: 2,
    circle: 1,
    arc: 1,
    polyline: 1,
    point: 1,
    text: 1,
  })

  const byName = new Map(body.layers.map((layer) => [layer.name, layer]))
  assert.deepEqual([...byName.keys()], ['0', 'AXIS', 'TEXT'], '图层按文档顺序')
  const axis = byName.get('AXIS')
  assert.ok(axis)
  assert.equal(axis!.total, 6)
  assert.deepEqual(axis!.counts, {
    line: 2,
    circle: 1,
    arc: 1,
    polyline: 1,
    polyline3d: 0,
    other: 1,
  })
  const text = byName.get('TEXT')
  assert.ok(text)
  assert.equal(text!.total, 1)
  assert.equal(text!.counts.other, 1, 'TEXT 不是五类几何，计入 other')
  assert.equal(byName.get('0')!.total, 0)

  assert.ok(
    body.warnings.some((warning) => /point\/text/u.test(warning) && /不会导入/u.test(warning)),
    body.warnings.join(' | '),
  )
  assert.ok(
    !body.warnings.some((warning) => /ELLIPSE/u.test(warning)),
    '夹具里没有椭圆，不应报椭圆警告',
  )
})

test('scan：ELLIPSE / SPLINE 归 other → 明确警告「契约未支持」', async () => {
  const document = await createDraftService(
    createMemoryBackend({
      layers: ['AXIS'],
      entities: [
        { kind: 'other', rawType: 'ELLIPSE', layer: 'AXIS', points: [] },
        { kind: 'other', rawType: 'SPLINE', layer: 'AXIS', points: [] },
        { kind: 'line', rawType: 'LINE', layer: 'AXIS', points: [0, 0, 1, 0] },
      ],
      insunits: 6,
    }),
  ).open(new Uint8Array([1]))
  const result = await axesImportScanRequest({
    name: 'curve.dxf',
    bytes: new Uint8Array([1]),
    parser: fixtureParser(document),
  })
  const body = scanBody(result.body)
  assert.deepEqual(body.kinds, { line: 1, other: 2 })
  assert.equal(body.file.unitScaleSuggestion, 1)
  assert.ok(
    body.warnings.some((warning) => /ELLIPSE \/ SPLINE/u.test(warning) && /ellipse.*spline/u.test(warning)),
    body.warnings.join(' | '),
  )
})

test('scan：无单位图纸不猜 → unitScaleSuggestion=null + warning', async () => {
  const document = await createDraftService(
    createMemoryBackend({
      layers: ['AXIS'],
      entities: [{ kind: 'line', rawType: 'LINE', layer: 'AXIS', points: [0, 0, 1, 0] }],
    }),
  ).open(new Uint8Array([1]))
  const result = await axesImportScanRequest({
    name: 'nounit.dxf',
    bytes: new Uint8Array([1]),
    parser: fixtureParser(document),
  })
  const body = scanBody(result.body)
  assert.equal(body.file.insunits, null)
  assert.equal(body.file.unitScaleSuggestion, null)
  assert.ok(body.warnings.some((warning) => /\$INSUNITS/u.test(warning)), body.warnings.join(' | '))
})

/* ─────────────────────────── import：过滤 / 单位 / 跳过 ─────────────────────────── */

test('import：默认全选 → 5 条轴线（line2/arc/circle/polyline），mm→m，point/text 跳过并报告', async () => {
  const { service, store } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'plan.dxf',
    bytes: Buffer.from(FIXTURE_DXF, 'utf8'),
    parser: fixtureParser(),
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.equal(result.body.ok, true)
  if (!result.body.ok) return

  assert.equal(result.body.created, 5)
  assert.deepEqual(result.body.ids, [1, 2, 3, 4, 5])
  assert.equal(result.body.nextAxisId, 6)
  assert.equal(result.body.skipped.total, 2)
  assert.deepEqual(result.body.skipped.byKind, { point: 1, text: 1 })
  assert.equal(result.body.skipped.byReason['kind-not-importable'], 2)
  assert.ok(
    result.body.skipped.reasons.some(
      (reason) => reason.code === 'kind-not-importable' && /point\/text/u.test(reason.message),
    ),
    JSON.stringify(result.body.skipped.reasons),
  )
  assert.ok(
    result.body.warnings.some((warning) => /unitScale.*0\.001/u.test(warning)),
    result.body.warnings.join(' | '),
  )

  const axes = store.axes()
  assert.equal(axes.length, 5)
  assert.deepEqual(
    axes.map((axis) => axis.curve.kind),
    ['line', 'line', 'arc', 'arc', 'polyline'],
    'circle 转成整圆弧（arc）',
  )
  // 单位：图纸 mm → 文档 m。
  const first = axes[0]!.curve
  assert.equal(first.kind, 'line')
  if (first.kind === 'line') {
    assert.deepEqual(first.start, [0, 0, 0])
    assert.deepEqual(first.end, [0.006, 0, 0], '6 mm → 0.006 m')
  }
  const arc = axes[2]!.curve
  assert.equal(arc.kind, 'arc')
  if (arc.kind === 'arc') {
    assert.equal(arc.radius, 0.001, '1 mm 半径 → 0.001 m')
    assert.equal(arc.startAngle, 0)
    assert.equal(arc.endAngle, Math.PI / 2)
  }
  const circle = axes[3]!.curve
  assert.equal(circle.kind, 'arc', 'CIRCLE 用整圆弧表示')
  if (circle.kind === 'arc') {
    assert.equal(circle.radius, 0.0005)
    assert.equal(circle.startAngle, 0)
    assert.equal(circle.endAngle, Math.PI * 2)
  }
  const polyline = axes[4]!.curve
  assert.equal(polyline.kind, 'polyline')
  if (polyline.kind === 'polyline') {
    assert.deepEqual(polyline.vertices, [
      [0, 0.005, 0],
      [0.002, 0.005, 0],
      [0.002, 0.006, 0],
    ])
    assert.equal(polyline.closed, false)
  }

  // 一次请求 = 一条 undo：整批一起回退。
  assert.equal(store.commands.size, 1, '批量导入只占一条撤销步')
  assert.equal(store.undo(), true)
  assert.deepEqual(store.axes(), [])
  assert.equal(store.documentV8().nextAxisId, 1)
})

test('import：只选 AXIS 图层 + line/arc → created=3；TEXT 因图层未选跳过', async () => {
  const { service, store } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'plan.dxf',
    bytes: Buffer.from(FIXTURE_DXF, 'utf8'),
    parser: fixtureParser(),
    options: { layers: ['AXIS'], kinds: ['line', 'arc'] },
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  if (!result.body.ok) return
  assert.equal(result.body.created, 3)
  assert.equal(result.body.skipped.total, 4, 'circle/polyline 类型未选 + point + text')
  assert.equal(result.body.skipped.byKind.text, 1)
  assert.equal(result.body.skipped.byReason['kind-not-selected'], 2)
  // text 在未选图层上 → 归 layer-not-selected（过滤优先），不再重复计类型。
  assert.equal(result.body.skipped.byReason['layer-not-selected'], 1)
  assert.deepEqual(
    store.axes().map((axis) => axis.curve.kind),
    ['line', 'line', 'arc'],
  )
})

test('import：显式 unitScale 覆盖 $INSUNITS；origin/rotation 绕 Z 变换', async () => {
  const { service, store } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'plan.dxf',
    bytes: Buffer.from(FIXTURE_DXF, 'utf8'),
    parser: fixtureParser(),
    options: {
      layers: ['AXIS'],
      kinds: ['line'],
      unitScale: 1,
      origin: [1, 2, 0],
      rotation: Math.PI / 2,
    },
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  if (!result.body.ok) return
  assert.equal(result.body.created, 2)
  const first = store.axes()[0]!.curve
  assert.equal(first.kind, 'line')
  if (first.kind === 'line') {
    // (0,0) → 旋转后 (0,0) → +origin (1,2)； (6,0) → (0,6) → (1,8)。
    assert.deepEqual(first.start.map((value) => Math.round(value * 1e9) / 1e9), [1, 2, 0])
    assert.deepEqual(first.end.map((value) => Math.round(value * 1e9) / 1e9), [1, 8, 0])
  }
  assert.ok(
    result.body.warnings.every((warning) => !/unitScale.*建议值/u.test(warning)),
    '显式 unitScale 时不再提示采用建议值',
  )
})

test('import：多段线含 bulge → 整条跳过并报告（不伪造折线）', async () => {
  const document = await createDraftService(
    createMemoryBackend({
      layers: ['AXIS'],
      entities: [
        {
          kind: 'polyline',
          rawType: 'LWPOLYLINE',
          layer: 'AXIS',
          points: [0, 0, 1, 0, 1, 1],
          bulges: [0, 0.5, 0],
        },
      ],
      insunits: 6,
    }),
  ).open(new Uint8Array([1]))
  const { service, store } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'bulge.dxf',
    bytes: new Uint8Array([1]),
    parser: fixtureParser(document),
  })
  assert.equal(result.status, 200)
  if (!result.body.ok) return
  assert.equal(result.body.created, 0)
  assert.equal(result.body.skipped.byReason['polyline-bulge-unsupported'], 1)
  assert.equal(store.axes().length, 0, '没有写入任何轴线')
  assert.equal(store.commands.size, 0, '零写入不占撤销步')
})

/* ─────────────────────────── import：失败面 ─────────────────────────── */

test('import：解析失败 400 import-parse-failed + 解析器原文', async () => {
  const { service } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'bad.dxf',
    bytes: new Uint8Array([1]),
    parser: fixtureParser(null, new Error('Unexpected EOF after code 0')),
  })
  assert.equal(result.status, 400)
  assert.equal(result.body.ok, false)
  if (result.body.ok) return
  assert.equal(result.body.error.code, 'import-parse-failed')
  assert.match(result.body.error.message, /Unexpected EOF after code 0/u)
})

test('import：非法选项 400 import-options-invalid（未知字段 / 坏 kinds / 坏 unitScale）', async () => {
  const { service } = createHarness()
  for (const options of [
    { wat: 1 },
    { kinds: ['spline'] },
    { kinds: 'line' },
    { layers: [1] },
    { unitScale: 0 },
    { unitScale: 'x' },
    { origin: [0, 0] },
    { rotation: Number.NaN },
  ]) {
    const result = await axesImportApplyRequest({
      service,
      name: 'plan.dxf',
      bytes: new Uint8Array([1]),
      parser: fixtureParser(),
      options,
    })
    assert.equal(result.status, 400, JSON.stringify(options))
    if (!result.body.ok) assert.equal(result.body.error.code, 'import-options-invalid')
  }
})

test('scan/import：坏文件 / 空文件 / 不支持的扩展名 → 400；缺解析器 → 503 + hints', async () => {
  const { service } = createHarness()
  const empty = await axesImportScanRequest({ name: 'x.dxf', bytes: new Uint8Array() })
  assert.equal(empty.status, 400)
  if (!empty.body.ok) assert.equal(empty.body.error.code, 'import-file-empty')

  const wrongExt = await axesImportScanRequest({ name: 'x.txt', bytes: new Uint8Array([1]) })
  assert.equal(wrongExt.status, 400)
  if (!wrongExt.body.ok) assert.equal(wrongExt.body.error.code, 'import-format-unsupported')

  // 不真的分配 200 MB：端点在做任何解析之前只看 `byteLength`，用同形状的
  // 替身即可覆盖"超限 400"这条判据。
  const oversizedBytes = {
    byteLength: MAX_AXES_IMPORT_BYTES + 1,
  } as unknown as Uint8Array
  const tooLarge = await axesImportScanRequest({
    name: 'x.dxf',
    bytes: oversizedBytes,
  })
  assert.equal(tooLarge.status, 400)
  if (!tooLarge.body.ok) assert.equal(tooLarge.body.error.code, 'import-file-too-large')

  // 显式配置一个不存在的 DRAFT_MODULE：不回退到候选路径（与预检同口径），
  // 因此这里能稳定拿到 503，不受开发机是否构建过 wasm 影响。
  const unavailable = await axesImportScanRequest({
    name: 'x.dxf',
    bytes: new Uint8Array([1]),
    env: { DRAFT_MODULE: '/nonexistent/draft-rs/pkg/draft_io.js' },
  })
  assert.equal(unavailable.status, 503)
  if (!unavailable.body.ok) {
    assert.equal(unavailable.body.error.code, 'import-parser-unavailable')
    assert.ok((unavailable.body.hints ?? []).length > 0, '503 必须带可操作提示')
    assert.match(unavailable.body.error.message, /DRAFT_MODULE/u)
  }

  const unavailableImport = await axesImportApplyRequest({
    service,
    name: 'x.dwg',
    bytes: new Uint8Array([1]),
    env: { BIO_DWG_SIDECAR: '/nonexistent/draft-sidecar' },
  })
  assert.equal(unavailableImport.status, 503)
  if (!unavailableImport.body.ok) {
    assert.equal(unavailableImport.body.error.code, 'import-parser-unavailable')
    assert.match(unavailableImport.body.error.message, /DWG|sidecar/u)
  }
})

/* ─────────────────────────── 整圆表示的选择依据 ─────────────────────────── */

test('整圆表示：arc(0, 2π) 与等半径 ellipse 都过 validateAxes / 判闭合；导入固定选 arc', async () => {
  const fullArc: StructAxis['curve'] = {
    kind: 'arc',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 2,
    startAngle: 0,
    endAngle: Math.PI * 2,
  }
  const degenerateEllipse: StructAxis['curve'] = {
    kind: 'ellipse',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
    majorRadius: 2,
    minorRadius: 2,
    startAngle: 0,
    endAngle: Math.PI * 2,
  }
  assert.deepEqual(validateAxes([{ id: 1, curve: fullArc }], undefined), [])
  assert.deepEqual(validateAxes([{ id: 1, curve: degenerateEllipse }], undefined), [])
  assert.equal(curveShapeIsClosed(fullArc, 1e-6), true)
  assert.equal(curveShapeIsClosed(degenerateEllipse, 1e-6), true)

  // 导入选择：同一份 CIRCLE 夹具写进去的是 arc（见上面的 import 用例）。
  // 这里再锁一次"整圆弧"的实际语义：长度 = 2πr、采样首尾重合。
  assert.equal(curveShapeLength(fullArc), 4 * Math.PI)
  const points = sampleCurveShape(fullArc, 64)
  assert.ok(points.length >= 64)
  const first = points[0]!
  const last = points[points.length - 1]!
  assert.ok(Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) < 1e-9)
})

/* ─────────────────────────── 真实解析（有 wasm 时） ─────────────────────────── */

const TEST_HERE = dirname(fileURLToPath(import.meta.url))
const REAL_MODULE = [
  ...(typeof process.env.DRAFT_MODULE === 'string' && process.env.DRAFT_MODULE !== ''
    ? [resolve(process.env.DRAFT_MODULE)]
    : []),
  resolve(TEST_HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(TEST_HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
].find((candidate) => existsSync(candidate))

test(
  '集成：内联 DXF 文本被真实 draft-io 解析成同一份图层/类型事实',
  { skip: REAL_MODULE === undefined ? '未找到 draft-rs/pkg/draft_io.js（不影响契约用例）' : false },
  async () => {
    const resolved = resolveAxesDrawingParser('dxf', { DRAFT_MODULE: REAL_MODULE! })
    assert.equal(resolved.ok, true, JSON.stringify(resolved))
    if (!resolved.ok) return
    const result = await axesImportScanRequest({
      name: 'inline.dxf',
      bytes: Buffer.from(FIXTURE_DXF, 'utf8'),
      parser: resolved.parser,
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    const body = scanBody(result.body)
    assert.equal(body.file.entityCount, 7)
    assert.equal(body.file.insunits, 4)
    assert.equal(body.file.unitScaleSuggestion, 0.001)
    assert.deepEqual(body.kinds, {
      line: 2,
      circle: 1,
      arc: 1,
      polyline: 1,
      point: 1,
      text: 1,
    })
    const axis = body.layers.find((layer) => layer.name === 'AXIS')
    assert.ok(axis)
    assert.equal(axis!.total, 6)
    assert.equal(body.layers.find((layer) => layer.name === 'TEXT')?.total, 1)
  },
)
