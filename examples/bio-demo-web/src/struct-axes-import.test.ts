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
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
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
import { resolveFileSourceRequest } from './file-source.ts'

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

/**
 * P326 内联 DXF：1 条 LINE + 1 个合法 ELLIPSE + 1 条合法 SPLINE，外加
 * 3 个**应被跳过**的坏图元（ratio=2 的椭圆、节点数不匹配的样条、
 * extrusion=(0,1,0) 的倾斜椭圆）。`$INSUNITS=4`（mm）。
 *
 * 合法 group codes：
 * - ELLIPSE 10/20/30 中心、11/21/31 长轴端点、40 ratio、41/42 起止参数、
 *   210/220/230 法向；
 * - SPLINE 70 flags、71 degree、72 节点数、73 控制点数、40 节点、10/20/30
 *   控制点。
 */
const CURVES_DXF = `0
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
1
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
6000.0
21
0.0
31
0.0
0
ELLIPSE
8
AXIS
10
1000.0
20
500.0
30
0.0
11
300.0
21
0.0
31
0.0
40
0.5
41
0.0
42
3.141592653589793
0
SPLINE
8
AXIS
70
8
71
3
72
8
73
4
40
0.0
40
0.0
40
0.0
40
0.0
40
1.0
40
1.0
40
1.0
40
1.0
10
0.0
20
0.0
30
0.0
10
1000.0
20
2000.0
30
0.0
10
2000.0
20
-1000.0
30
0.0
10
3000.0
20
0.0
30
0.0
0
ELLIPSE
8
AXIS
10
0.0
20
0.0
30
0.0
11
100.0
21
0.0
31
0.0
40
2.0
41
0.0
42
3.141592653589793
0
SPLINE
8
AXIS
70
8
71
3
72
5
73
4
40
0.0
40
0.0
40
0.0
40
1.0
40
1.0
10
0.0
20
0.0
30
0.0
10
1000.0
20
0.0
30
0.0
10
2000.0
20
0.0
30
0.0
10
3000.0
20
0.0
30
0.0
0
ELLIPSE
8
AXIS
10
0.0
20
0.0
30
0.0
11
1000.0
21
0.0
31
0.0
40
0.5
41
0.0
42
6.283185307179586
210
0.0
220
1.0
230
0.0
0
ENDSEC
0
EOF
`

/** 与 {@link CURVES_DXF} 逐图元对应的契约夹具（不依赖 wasm）。 */
const CURVES_ENTITIES: readonly DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: 'AXIS', points: [0, 0, 6000, 0] },
  {
    kind: 'ellipse',
    rawType: 'ELLIPSE',
    layer: 'AXIS',
    points: [],
    center: [1000, 500, 0],
    majorAxis: [300, 0, 0],
    ratio: 0.5,
    startParam: 0,
    endParam: Math.PI,
  },
  {
    kind: 'spline',
    rawType: 'SPLINE',
    layer: 'AXIS',
    points: [],
    degree: 3,
    controlPoints: [0, 0, 0, 1000, 2000, 0, 2000, -1000, 0, 3000, 0, 0],
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    weights: [1, 1, 1, 1],
    closed: false,
    periodic: false,
    planar: true,
  },
  // 坏椭圆：ratio=2（契约要求 0 < ratio ≤ 1）。
  {
    kind: 'ellipse',
    rawType: 'ELLIPSE',
    layer: 'AXIS',
    points: [],
    center: [0, 0, 0],
    majorAxis: [100, 0, 0],
    ratio: 2,
    startParam: 0,
    endParam: Math.PI,
  },
  // 坏样条：5 个节点，非周期三次需要 4+3+1=8 个。
  {
    kind: 'spline',
    rawType: 'SPLINE',
    layer: 'AXIS',
    points: [],
    degree: 3,
    controlPoints: [0, 0, 0, 1000, 0, 0, 2000, 0, 0, 3000, 0, 0],
    knots: [0, 0, 0, 1, 1],
    weights: [1, 1, 1, 1],
    closed: false,
    periodic: false,
    planar: true,
  },
  // 倾斜平面椭圆：extrusion=(0,1,0)，轴线导入第一版按 ocs-unsupported 跳过。
  {
    kind: 'ellipse',
    rawType: 'ELLIPSE',
    layer: 'AXIS',
    points: [],
    center: [0, 0, 0],
    majorAxis: [1000, 0, 0],
    ratio: 0.5,
    startParam: 0,
    endParam: Math.PI * 2,
    extrusion: [0, 1, 0],
  },
]

async function createCurvesDocument(): Promise<DraftDocument> {
  return createDraftService(
    createMemoryBackend({
      layers: ['0', 'AXIS'],
      entities: CURVES_ENTITIES,
      insunits: 4,
    }),
  ).open(new Uint8Array([1]))
}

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
    ellipse: 0,
    spline: 0,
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

test('scan：旧后端把 ELLIPSE / SPLINE 归 other → 明确警告「升级后可导入」', async () => {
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
    body.warnings.some(
      (warning) =>
        /ELLIPSE \/ SPLINE/u.test(warning) && /(升级|旧版)/u.test(warning) && /other/u.test(warning),
    ),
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

/* ─────────────────────────── P326：ellipse / spline ─────────────────────────── */

test('scan：ELLIPSE / SPLINE 计入 kinds 与图层 counts（不再归 other）', async () => {
  const document = await createCurvesDocument()
  const result = await axesImportScanRequest({
    name: 'curves.dxf',
    bytes: Buffer.from(CURVES_DXF, 'utf8'),
    parser: fixtureParser(document),
  })
  assert.equal(result.status, 200)
  const body = scanBody(result.body)
  assert.equal(body.file.entityCount, 6)
  assert.equal(body.file.insunits, 4)
  assert.equal(body.file.unitScaleSuggestion, 0.001)
  assert.deepEqual(body.kinds, { line: 1, ellipse: 3, spline: 2 })
  const axis = body.layers.find((layer) => layer.name === 'AXIS')
  assert.ok(axis)
  assert.equal(axis!.total, 6)
  assert.deepEqual(axis!.counts, {
    line: 1,
    circle: 0,
    arc: 0,
    polyline: 0,
    polyline3d: 0,
    ellipse: 3,
    spline: 2,
    other: 0,
  })
  assert.ok(
    !body.warnings.some((warning) => /ELLIPSE \/ SPLINE/u.test(warning)),
    '新 kind 已进契约，不应再报"归 other"的警告',
  )
})

test('import：ELLIPSE → ellipse、SPLINE → nurbs-curve，mm→m；坏图元与斜平面跳过', async () => {
  const document = await createCurvesDocument()
  const { service, store } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'curves.dxf',
    bytes: Buffer.from(CURVES_DXF, 'utf8'),
    parser: fixtureParser(document),
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  if (!result.body.ok) return

  assert.equal(result.body.created, 3)
  assert.deepEqual(result.body.ids, [1, 2, 3])
  assert.equal(result.body.nextAxisId, 4)
  assert.equal(result.body.skipped.total, 3)
  assert.equal(result.body.skipped.byReason['curve-invalid'], 2)
  assert.equal(result.body.skipped.byReason['ocs-unsupported'], 1)
  assert.deepEqual(result.body.skipped.byKind, { ellipse: 2, spline: 1 })

  const axes = store.axes()
  assert.deepEqual(
    axes.map((axis) => axis.curve.kind),
    ['line', 'ellipse', 'nurbs-curve'],
  )

  const ellipse = axes[1]!.curve
  assert.equal(ellipse.kind, 'ellipse')
  if (ellipse.kind === 'ellipse') {
    // 1000/500 mm → 1/0.5 m；长轴 300 mm → 0.3 m，ratio 0.5 → 0.15 m。
    assert.deepEqual(ellipse.center, [1, 0.5, 0])
    assert.deepEqual(ellipse.normal, [0, 0, 1])
    assert.deepEqual(ellipse.xAxis, [1, 0, 0])
    assert.equal(ellipse.majorRadius, 0.3)
    assert.equal(ellipse.minorRadius, 0.15)
    assert.equal(ellipse.startAngle, 0)
    assert.equal(ellipse.endAngle, Math.PI)
  }

  const spline = axes[2]!.curve
  assert.equal(spline.kind, 'nurbs-curve')
  if (spline.kind === 'nurbs-curve') {
    assert.equal(spline.degree, 3)
    // DXF 扁平节点 [0,0,0,0,1,1,1,1] → bio-geo 的 (knots, multiplicities)。
    assert.deepEqual(spline.knots, [0, 1])
    assert.deepEqual(spline.multiplicities, [4, 4])
    assert.equal(spline.periodic, false)
    assert.deepEqual(spline.controlPoints, [
      [0, 0, 0],
      [1, 2, 0],
      [2, -1, 0],
      [3, 0, 0],
    ])
    assert.equal('weights' in spline, false, '全 1 权重按非有理导入（缺省即 1）')
  }

  // 写入的曲线必须过同一份结构 + bio-geo 校验。
  assert.deepEqual(validateAxes(axes, result.body.nextAxisId), [])
})

test('import：ellipse 的 origin / rotation 绕 Z 变换中心与 xAxis', async () => {
  const document = await createCurvesDocument()
  const { service, store } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'curves.dxf',
    bytes: Buffer.from(CURVES_DXF, 'utf8'),
    parser: fixtureParser(document),
    options: {
      layers: ['AXIS'],
      kinds: ['ellipse'],
      unitScale: 1,
      origin: [1, 2, 0],
      rotation: Math.PI / 2,
    },
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  if (!result.body.ok) return
  assert.equal(result.body.created, 1, '3 个椭圆里只有 1 个合法且非倾斜')
  const curve = store.axes()[0]!.curve
  assert.equal(curve.kind, 'ellipse')
  if (curve.kind === 'ellipse') {
    // (1000,500) 旋转 90° → (-500,1000)，再 +origin (1,2)。
    assert.deepEqual(curve.center.map((value) => Math.round(value * 1e9) / 1e9), [-499, 1002, 0])
    assert.deepEqual(curve.xAxis.map((value) => Math.round(value * 1e9) / 1e9), [0, 1, 0])
    assert.equal(curve.majorRadius, 300)
    assert.equal(curve.minorRadius, 150)
  }
})

test('import：只有拟合点、没有控制点的 SPLINE → spline-fit-only-unsupported', async () => {
  const document = await createDraftService(
    createMemoryBackend({
      layers: ['AXIS'],
      entities: [
        {
          kind: 'spline',
          rawType: 'SPLINE',
          layer: 'AXIS',
          points: [],
          degree: 3,
          fitPoints: [0, 0, 0, 1000, 1000, 0, 2000, 0, 0],
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          closed: false,
          periodic: false,
          planar: true,
        },
      ],
      insunits: 6,
    }),
  ).open(new Uint8Array([1]))
  const { service, store } = createHarness()
  const result = await axesImportApplyRequest({
    service,
    name: 'fit-only.dxf',
    bytes: new Uint8Array([1]),
    parser: fixtureParser(document),
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  if (!result.body.ok) return
  assert.equal(result.body.created, 0)
  assert.equal(result.body.skipped.byReason['spline-fit-only-unsupported'], 1)
  assert.equal(store.axes().length, 0)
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
    { kinds: ['leader'] },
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

test(
  '集成：真实 draft-io 解析 ELLIPSE/SPLINE 夹具 → scan 计数 + import 产出 ellipse/nurbs',
  { skip: REAL_MODULE === undefined ? '未找到 draft-rs/pkg/draft_io.js（不影响契约用例）' : false },
  async () => {
    const resolved = resolveAxesDrawingParser('dxf', { DRAFT_MODULE: REAL_MODULE! })
    assert.equal(resolved.ok, true, JSON.stringify(resolved))
    if (!resolved.ok) return
    const scan = await axesImportScanRequest({
      name: 'curves.dxf',
      bytes: Buffer.from(CURVES_DXF, 'utf8'),
      parser: resolved.parser,
    })
    assert.equal(scan.status, 200, JSON.stringify(scan.body))
    const body = scanBody(scan.body)
    assert.equal(body.file.entityCount, 6)
    assert.deepEqual(body.kinds, { line: 1, ellipse: 3, spline: 2 })

    const { service, store } = createHarness()
    const result = await axesImportApplyRequest({
      service,
      name: 'curves.dxf',
      bytes: Buffer.from(CURVES_DXF, 'utf8'),
      parser: resolved.parser,
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    if (!result.body.ok) return
    assert.equal(result.body.created, 3)
    assert.deepEqual(
      store.axes().map((axis) => axis.curve.kind),
      ['line', 'ellipse', 'nurbs-curve'],
    )
    const ellipse = store.axes()[1]!.curve
    assert.equal(ellipse.kind, 'ellipse')
    if (ellipse.kind === 'ellipse') {
      assert.deepEqual(ellipse.center, [1, 0.5, 0])
      assert.equal(ellipse.majorRadius, 0.3)
      assert.equal(ellipse.minorRadius, 0.15)
    }
    const spline = store.axes()[2]!.curve
    assert.equal(spline.kind, 'nurbs-curve')
    if (spline.kind === 'nurbs-curve') {
      assert.equal(spline.degree, 3)
      assert.equal(spline.controlPoints.length, 4)
      assert.deepEqual(spline.knots, [0, 1])
      assert.deepEqual(spline.multiplicities, [4, 4])
    }
  },
)


/* ─────────────── M0：统一文件 IO 的 axes 来源两态 ─────────────── */

test('path 来源（M0）：读盘后与上传走同一 scan/import；越界/未开放 403', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-axes-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'plan.dxf')
  writeFileSync(file, FIXTURE_DXF)
  const capabilities = {
    upload: true as const,
    localFiles: true,
    serverFiles: false,
    maxUploadBytes: MAX_AXES_IMPORT_BYTES,
    roots: [dir],
  }
  const resolved = await resolveFileSourceRequest(
    {
      source: { kind: 'path', path: file },
      options: { kinds: ['line', 'arc', 'circle', 'polyline'] },
    },
    { capabilities, maxBytes: MAX_AXES_IMPORT_BYTES },
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok !== true) return
  assert.equal(resolved.name, 'plan.dxf')

  const scan = await axesImportScanRequest({
    name: resolved.name,
    bytes: resolved.bytes,
    parser: fixtureParser(),
  })
  assert.equal(scan.status, 200)

  const { service } = createHarness()
  const imported = await axesImportApplyRequest({
    service,
    name: resolved.name,
    bytes: resolved.bytes,
    options: resolved.payload['options'],
    parser: fixtureParser(),
  })
  assert.equal(imported.status, 200)
  assert.equal(imported.body.ok, true)
  assert.equal(imported.body.ok === true ? imported.body.created : -1, 5)

  // 上传来源（旧形态的 JSON 包装）走同一解析器，结果一致。
  const uploaded = await resolveFileSourceRequest(
    {
      source: {
        kind: 'upload',
        name: 'plan.dxf',
        bytesBase64: Buffer.from(FIXTURE_DXF).toString('base64'),
      },
      options: { kinds: ['line', 'arc', 'circle', 'polyline'] },
    },
    { capabilities: { ...capabilities, localFiles: false, roots: [] } },
  )
  assert.equal(uploaded.ok, true)
  if (uploaded.ok === true) {
    const uploadScan = await axesImportScanRequest({
      name: uploaded.name,
      bytes: uploaded.bytes,
      parser: fixtureParser(),
    })
    assert.equal(uploadScan.status, 200)
  }

  const outside = await resolveFileSourceRequest(
    { source: { kind: 'path', path: '/etc/passwd' } },
    { capabilities },
  )
  assert.equal(outside.ok, false)
  if (outside.ok === false) {
    assert.equal(outside.error.code, 'file-path-outside-roots')
    assert.equal(outside.error.status, 403)
  }

  const unavailable = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities: { ...capabilities, localFiles: false, roots: [] } },
  )
  assert.equal(unavailable.ok, false)
  if (unavailable.ok === false) {
    assert.equal(unavailable.error.code, 'local-files-unavailable')
    assert.equal(unavailable.error.status, 403)
  }
})
