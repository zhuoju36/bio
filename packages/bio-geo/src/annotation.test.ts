/**
 * 注释对象（P216）的契约测试：线性尺寸 / 文字 / 引线 / 标高。
 *
 * 锁的是 UI、HTTP 与存储共同依赖的边界：
 *  - 四类对象的字段约束与 `geo-annotation-invalid` 错误码；
 *  - 引用全部是 point，`refsOf` / `referrersOf` 纳入尺寸端点与引线折线；
 *  - `resolveAnnotation` 的尺寸值/文字、移动被引用点后的坐标跟随；
 *  - `documentBounds` / `documentStats` 与深拷贝、序列化往返；
 *  - 老 v2 文档缺 `counters.annotation` 打开补 0，直接校验仍报错。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  documentBounds,
  documentStats,
  emptyArchDocument,
  nextGeoObjectId,
  parseArchDocument,
  referrersOf,
  refsOf,
  resolveAnnotation,
  serializeArchDocument,
  validateArchDocument,
  withCounterBumped,
  withLayerCounterBumped,
} from './index.ts'
import type {
  ArchDocument,
  GeoLevelDef,
  GeoLinearDimensionDef,
  GeoObjectDef,
  GeoPointDef,
  GeoSplineDef,
  LayerDef,
  Vec3,
} from './index.ts'

const DEFAULT_LAYER: LayerDef = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

function point(id: string, coordinates: Vec3): GeoPointDef {
  return { kind: 'point', id, layerId: 'ly-1', point: coordinates }
}

function points(): GeoPointDef[] {
  return [
    point('pt-1', [0, 0, 0]),
    point('pt-2', [3, 4, 0]),
    point('pt-3', [0, 0, 3]),
    point('pt-4', [1, 2, 5]),
  ]
}

function linearDimension(overrides: Record<string, unknown> = {}): GeoLinearDimensionDef {
  return {
    kind: 'linear-dimension',
    id: 'an-1',
    layerId: 'ly-1',
    start: 'pt-1',
    end: 'pt-2',
    offset: [0, 0, 1],
    precision: 2,
    ...overrides,
  } as unknown as GeoLinearDimensionDef
}

function textDef(overrides: Record<string, unknown> = {}): GeoObjectDef {
  return {
    kind: 'text',
    id: 'an-2',
    layerId: 'ly-1',
    position: 'pt-3',
    text: '入口',
    height: 0.5,
    rotation: 0.3,
    ...overrides,
  } as GeoObjectDef
}

function leaderDef(overrides: Record<string, unknown> = {}): GeoObjectDef {
  return {
    kind: 'leader',
    id: 'an-3',
    layerId: 'ly-1',
    points: ['pt-1', 'pt-2', 'pt-3'],
    text: '详图 A',
    height: 0.25,
    ...overrides,
  } as GeoObjectDef
}

function levelDef(overrides: Record<string, unknown> = {}): GeoLevelDef {
  return {
    kind: 'level',
    id: 'an-4',
    layerId: 'ly-1',
    point: 'pt-4',
    textOverride: '±0.000',
    precision: 1,
    ...overrides,
  } as unknown as GeoLevelDef
}

function validObjects(): GeoObjectDef[] {
  return [...points(), linearDimension(), textDef(), leaderDef(), levelDef()]
}

function createDocument(objects: readonly unknown[]): ArchDocument {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    counters: { point: 4, curve: 0, surface: 0, mesh: 0, annotation: 4, layer: 1, block: 0 },
    objects: objects as readonly GeoObjectDef[],
  }
}

function validDocument(): ArchDocument {
  return createDocument(validObjects())
}

function issueCodes(value: unknown): string[] {
  return validateArchDocument(value).map((issue) => issue.code)
}

test('四类注释合法文档零错误；统计把注释单列，不再混进曲线', () => {
  const document = validDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(documentStats(document), {
    points: 4,
    curves: 0,
    surfaces: 0,
    meshes: 0,
    annotations: 4,
    objects: 8,
    layers: 1,
    blocks: 0,
  })
  assert.deepEqual(documentStats(emptyArchDocument()), {
    points: 0,
    curves: 0,
    surfaces: 0,
    meshes: 0,
    annotations: 0,
    objects: 0,
    layers: 1,
    blocks: 0,
  })
})

test('id 必须是 an-N：an- 前缀、正整数；其它前缀报 geo-id-invalid', () => {
  for (const id of ['cv-1', 'pt-1', 'an-0', 'an-x', 'an-']) {
    const bad = createDocument([...points(), textDef({ id })])
    assert.ok(issueCodes(bad).includes('geo-id-invalid'), `${id} 应被拒`)
  }
  for (const id of ['an-1', 'an-42']) {
    const good = createDocument([...points(), textDef({ id })])
    assert.ok(!issueCodes(good).includes('geo-id-invalid'), `${id} 应被接受`)
  }
})

test('引用校验：缺失报 geo-ref-missing，非 point 报 geo-ref-kind-invalid（四类都覆盖）', () => {
  const line: GeoObjectDef = { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] }
  const cases: readonly [GeoObjectDef, string][] = [
    [linearDimension({ start: 'pt-9' }), 'geo-ref-missing'],
    [linearDimension({ end: 'cv-1' }), 'geo-ref-kind-invalid'],
    [textDef({ position: 'pt-9' }), 'geo-ref-missing'],
    [textDef({ position: 'cv-1' }), 'geo-ref-kind-invalid'],
    [leaderDef({ points: ['pt-1', 'pt-9'] }), 'geo-ref-missing'],
    [leaderDef({ points: ['pt-1', 'cv-1'] }), 'geo-ref-kind-invalid'],
    [levelDef({ point: 'pt-9' }), 'geo-ref-missing'],
    [levelDef({ point: 'cv-1' }), 'geo-ref-kind-invalid'],
  ]
  for (const [object, code] of cases) {
    const document = createDocument([...points(), line, object])
    assert.ok(issueCodes(document).includes(code), `${object.kind} 应报 ${code}`)
  }
})

test('线性尺寸参数：start≠end、offset 有限、precision 0..6 整数', () => {
  const invalid = createDocument([
    ...points(),
    linearDimension({ end: 'pt-1' }),
    linearDimension({ id: 'an-5', offset: [0, 0] as unknown as Vec3 }),
    linearDimension({ id: 'an-6', offset: [0, 0, Number.NaN] }),
    linearDimension({ id: 'an-7', precision: -1 }),
    linearDimension({ id: 'an-8', precision: 7 }),
    linearDimension({ id: 'an-9', precision: 1.5 }),
  ])
  const issues = validateArchDocument(invalid)
  assert.equal(issues.filter((issue) => issue.code === 'geo-annotation-invalid').length, 6)
  assert.ok(issues.some((issue) => issue.path?.endsWith('.end')))
  assert.ok(issues.some((issue) => issue.path?.endsWith('.offset')))
  assert.ok(issues.some((issue) => issue.path?.endsWith('.precision')))

  const valid = createDocument([
    ...points(),
    linearDimension({ precision: 0 }),
    linearDimension({ id: 'an-5', precision: 6 }),
    linearDimension({ id: 'an-6', precision: undefined }),
  ])
  assert.deepEqual(validateArchDocument(valid), [])
})

test('文字/引线文本：1..512 字符，textOverride 同样受限', () => {
  const long = '字'.repeat(513)
  const max = '字'.repeat(512)
  const invalid = createDocument([
    ...points(),
    textDef({ id: 'an-1', text: '' }),
    textDef({ id: 'an-2', text: long }),
    textDef({ id: 'an-3', text: undefined }),
    linearDimension({ id: 'an-4', textOverride: '' }),
    linearDimension({ id: 'an-5', textOverride: long }),
    levelDef({ id: 'an-6', textOverride: '' }),
    leaderDef({ id: 'an-7', text: '' }),
  ])
  assert.equal(
    validateArchDocument(invalid).filter((issue) => issue.code === 'geo-annotation-invalid').length,
    7,
  )

  const valid = createDocument([
    ...points(),
    textDef({ text: max }),
    linearDimension({ textOverride: max }),
  ])
  assert.deepEqual(validateArchDocument(valid), [])
})

test('文字字高/旋转与引线点：height 有限>0、rotation 有限、leader ≥2 且不重复', () => {
  const invalid = createDocument([
    ...points(),
    textDef({ id: 'an-1', height: 0 }),
    textDef({ id: 'an-2', height: Number.POSITIVE_INFINITY }),
    textDef({ id: 'an-3', rotation: Number.NaN }),
    leaderDef({ id: 'an-4', points: ['pt-1'] }),
    leaderDef({ id: 'an-5', points: ['pt-1', 'pt-1'] }),
    leaderDef({ id: 'an-6', points: 'pt-1' as unknown as readonly string[] }),
  ])
  const issues = validateArchDocument(invalid)
  assert.equal(issues.filter((issue) => issue.code === 'geo-annotation-invalid').length, 6)
  assert.ok(issues.some((issue) => issue.message.includes('重复')))
  assert.ok(issues.some((issue) => issue.message.includes('至少需要 2 个点')))
})

test('畸形输入不抛异常：字段类型全错也逐条报错，Proxy 退化为 document-invalid', () => {
  const hostile = {
    ...validDocument(),
    objects: [
      {
        kind: 'text',
        id: 'an-1',
        layerId: 'ly-1',
        position: 42,
        text: {},
        height: 'x',
        rotation: [],
      },
    ],
  }
  assert.doesNotThrow(() => validateArchDocument(hostile))
  assert.ok(issueCodes(hostile).includes('geo-annotation-invalid'))

  const proxy = new Proxy(
    {},
    {
      get() {
        throw new Error('boom')
      },
    },
  )
  const issues = validateArchDocument(proxy)
  assert.equal(issues[0]?.code, 'geo-document-invalid')
})

test('refsOf / referrersOf：尺寸端点、文字/标高锚点、引线折线都参与引用保护', () => {
  const [linear, label, leader, level] = validObjects().slice(4) as readonly GeoObjectDef[]
  assert.ok(linear !== undefined && label !== undefined && leader !== undefined && level !== undefined)
  assert.deepEqual(refsOf(linear), ['pt-1', 'pt-2'])
  assert.deepEqual(refsOf(label), ['pt-3'])
  assert.deepEqual(refsOf(leader), ['pt-1', 'pt-2', 'pt-3'])
  assert.deepEqual(refsOf(level), ['pt-4'])

  const document = validDocument()
  assert.deepEqual(
    referrersOf(document, 'pt-1').map((object) => object.id),
    ['an-1', 'an-3'],
  )
  assert.deepEqual(
    referrersOf(document, 'pt-4').map((object) => object.id),
    ['an-4'],
  )
})

test('resolveAnnotation：尺寸测量/尺寸线/自动文字，文字/引线/标高取文档值', () => {
  const [linear, label, leader, level] = validObjects().slice(4) as readonly GeoObjectDef[]
  assert.ok(linear !== undefined && label !== undefined && leader !== undefined && level !== undefined)
  const document = validDocument()

  const dimension = resolveAnnotation(document, linear)
  assert.ok(dimension !== undefined)
  assert.deepEqual(dimension.points, [
    [0, 0, 0],
    [3, 4, 0],
  ])
  assert.equal(dimension.measurement, 5)
  assert.deepEqual(dimension.dimensionLine, [
    [0, 0, 1],
    [3, 4, 1],
  ])
  assert.equal(dimension.text, '5.00')

  assert.deepEqual(resolveAnnotation(document, label), {
    kind: 'text',
    points: [[0, 0, 3]],
    text: '入口',
  })
  assert.deepEqual(resolveAnnotation(document, leader), {
    kind: 'leader',
    points: [
      [0, 0, 0],
      [3, 4, 0],
      [0, 0, 3],
    ],
    text: '详图 A',
  })
  // 标高用锚点 Z 坐标，textOverride 优先；precision 缺省 3。
  assert.equal(resolveAnnotation(document, level)?.text, '±0.000')
  const autoLevel = resolveAnnotation(
    document,
    levelDef({ id: 'an-4', textOverride: undefined, precision: undefined }),
  )
  assert.equal(autoLevel?.text, '5.000')
  assert.equal(
    resolveAnnotation(
      document,
      levelDef({ id: 'an-4', textOverride: undefined, precision: 0 }),
    )
      ?.text,
    '5',
  )

  // 非注释对象返回 undefined，调用方不必先判 kind。
  const firstPoint = points()[0]
  assert.ok(firstPoint !== undefined)
  assert.equal(resolveAnnotation(document, firstPoint), undefined)
  assert.equal(resolveAnnotation(document, linearDimension({ start: 'pt-9' })), undefined)
})

test('引用跟随：移动点后尺寸值与包围盒自动更新，注释对象本身不变', () => {
  const document = validDocument()
  const before = documentBounds(document)
  assert.deepEqual(before, { min: [0, 0, 0], max: [3, 4, 5] })

  const moved: ArchDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'pt-2' ? point('pt-2', [10, 0, 0]) : object,
    ),
  }
  const linear = moved.objects.find((object) => object.id === 'an-1')
  assert.ok(linear !== undefined)
  const resolved = resolveAnnotation(moved, linear)
  assert.equal(resolved?.measurement, 10)
  assert.equal(resolved?.text, '10.00')
  assert.deepEqual(documentBounds(moved), { min: [0, 0, 0], max: [10, 2, 5] })

  // 文档里的尺寸对象只保存引用：坐标变化不应写回对象。
  const original = document.objects.find((object) => object.id === 'an-1')
  assert.deepEqual(original, linear)
})

test('documentBounds 纳入引线折线、文字/标高锚点；隐藏图层仍参与取景', () => {
  const document = createDocument([
    point('pt-1', [0, 0, 0]),
    textDef({ id: 'an-1', position: 'pt-1', text: 'A' }),
    leaderDef({ id: 'an-2', points: ['pt-1', 'pt-1'], text: 'B' }),
  ])
  // 引线两点同一坐标不影响包围盒；用另一个点把极值推到 (7, 8, 0)。
  const moved = createDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [7, 8, 0]),
    textDef({ id: 'an-1', position: 'pt-1', text: 'A' }),
    leaderDef({ id: 'an-2', points: ['pt-1', 'pt-2'], text: 'B' }),
    levelDef({ id: 'an-3', point: 'pt-2', textOverride: '±0.000' }),
  ])
  assert.deepEqual(documentBounds(document), { min: [0, 0, 0], max: [0, 0, 0] })
  assert.deepEqual(documentBounds(moved), { min: [0, 0, 0], max: [7, 8, 0] })

  const hidden: ArchDocument = {
    ...moved,
    layers: [{ ...DEFAULT_LAYER, visible: false }],
  }
  assert.deepEqual(documentBounds(hidden), { min: [0, 0, 0], max: [7, 8, 0] })
})

test('深拷贝与序列化往返：offset/引线点独立复制，可选字段的有无保持', () => {
  const document = validDocument()
  const cloned = cloneArchDocument(document)
  assert.notEqual(cloned.objects, document.objects)

  const originalLinear = document.objects.find(
    (object): object is GeoLinearDimensionDef => object.id === 'an-1',
  )
  const clonedLinear = cloned.objects.find(
    (object): object is GeoLinearDimensionDef => object.id === 'an-1',
  )
  assert.ok(originalLinear !== undefined && clonedLinear !== undefined)
  assert.notEqual(clonedLinear.offset, originalLinear.offset)
  ;(clonedLinear.offset as [number, number, number])[2] = 99
  assert.deepEqual(originalLinear.offset, [0, 0, 1])

  const originalLeader = document.objects.find(
    (object): object is GeoObjectDef => object.id === 'an-3',
  )
  const clonedLeader = cloned.objects.find((object) => object.id === 'an-3')
  assert.ok(originalLeader !== undefined && clonedLeader !== undefined)
  if (originalLeader.kind !== 'leader' || clonedLeader.kind !== 'leader') {
    throw new Error('夹具应为引线')
  }
  assert.notEqual(clonedLeader.points, originalLeader.points)

  // 没有 textOverride 的尺寸不落键；有覆盖值的标高保留。
  assert.equal('textOverride' in clonedLinear, false)
  const clonedLevel = cloned.objects.find((object) => object.id === 'an-4')
  assert.ok(clonedLevel !== undefined && clonedLevel.kind === 'level')
  assert.equal(clonedLevel.textOverride, '±0.000')

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(cloned)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document.objects, cloned.objects)
  assert.equal(parsed.document.counters.annotation, 4)
})

test('迁移：老 v2 缺 counters.annotation 打开补 0；直接校验仍报版本/计数器错误', () => {
  const document = validDocument()
  const raw = JSON.parse(serializeArchDocument(document)) as Record<string, unknown>
  const counters = { ...(raw['counters'] as Record<string, number>) }
  delete counters['annotation']
  const oldV2 = { ...raw, version: 2, counters }

  // 直接校验 v2 先报版本错误（迁移只发生在 parseArchDocument）。
  assert.ok(issueCodes(oldV2).includes('geo-version-unsupported'))
  // v3 文档缺 counters.annotation 仍由校验器报计数器错误（写闸门不静默补字段）。
  const v3MissingCounter = { ...raw, version: 4, counters }
  assert.ok(issueCodes(v3MissingCounter).includes('geo-counters-invalid'))
  const parsed = parseArchDocument(oldV2)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.version, 4)
  assert.equal(parsed.document.counters.annotation, 0)
  // 编号不回收：缺失计数补 0 后，新建注释从 an-1 起（与打开老文件的语义一致）。
  assert.equal(nextGeoObjectId('text', parsed.document.counters), 'an-1')

  const oldV1: Record<string, unknown> = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 1, curve: 0, surface: 0 },
    objects: [point('pt-1', [0, 0, 0])],
  }
  const migrated = parseArchDocument(oldV1)
  assert.equal(migrated.ok, true)
  if (!migrated.ok) return
  assert.equal(migrated.document.version, 4)
  assert.equal(migrated.document.counters.annotation, 0)
  assert.equal(migrated.document.layers.length, 1)
})

test('计数器：四类注释共用 annotation，nextGeoObjectId 与 withCounterBumped 同口径', () => {
  const counters = { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 2, layer: 1, block: 0 }
  assert.equal(nextGeoObjectId('linear-dimension', counters), 'an-3')
  assert.equal(nextGeoObjectId('text', counters), 'an-3')
  assert.equal(nextGeoObjectId('leader', counters), 'an-3')
  assert.equal(nextGeoObjectId('level', counters), 'an-3')
  assert.equal(nextGeoObjectId('point', counters), 'pt-1')

  for (const kind of ['linear-dimension', 'text', 'leader', 'level'] as const) {
    assert.deepEqual(withCounterBumped(counters, kind), {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      annotation: 3,
      layer: 1,
      block: 0,
    })
  }
  assert.equal(counters.annotation, 2)
  assert.deepEqual(withLayerCounterBumped(counters), {
    point: 0,
    curve: 0,
    surface: 0,
    mesh: 0,
    annotation: 2,
    layer: 2,
    block: 0,
  })

  // 老文档计数器缺 annotation：编号按 0 起算，不产生 NaN / undefined。
  const legacy = { point: 0, curve: 0, surface: 0, mesh: 0, block: 0, layer: 1 }
  assert.equal(nextGeoObjectId('text', legacy), 'an-1')
  assert.equal(withCounterBumped(legacy, 'text').annotation, 1)
})

test('样条/曲线不受影响：注释 kind 不被误判为曲线或曲面', () => {
  const spline: GeoSplineDef = {
    kind: 'spline',
    id: 'cv-1',
    layerId: 'ly-1',
    fitPoints: [[0, 0, 0], [1, 0, 0]],
    closed: false,
  }
  const document = createDocument([...points(), linearDimension(), spline])
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(documentStats(document), {
    points: 4,
    curves: 1,
    surfaces: 0,
    meshes: 0,
    annotations: 1,
    objects: 6,
    layers: 1,
    blocks: 0,
  })
})
