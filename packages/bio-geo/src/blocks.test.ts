/**
 * 块定义 / 块实例（P237/B1）的文档层契约测试：
 *
 * - 校验：块名、内嵌几何、定义存在性、嵌套成环、实例变换字段；
 * - 引用：`refsOf` 让删除保护覆盖“实例 → 定义”“外层定义 → 嵌套定义”；
 * - 派生：局部包围盒、模型空间包围盒、展开（explode 的纯函数部分）；
 * - 兼容：P237 之间保存的 v4 文档缺 `counters.block`，打开时补 0。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blockDefinitionBounds,
  blockInstanceBounds,
  blockInstanceTransform,
  circleToNurbs,
  cloneArchDocument,
  curveBounds,
  curveLength,
  documentBounds,
  expandBlockInstance,
  hasGeoErrors,
  lineToNurbs,
  nextGeoObjectId,
  parseArchDocument,
  refsOf,
  sampleCurve,
  transformBlockPoint,
  validateArchDocument,
  visibleDocumentBounds,
  withCounterBumped,
} from './index.ts'
import type {
  ArchDocument,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoNurbsCurveDef,
  GeoObjectDef,
  GeoOffsetCurveDef,
  GeoPointDef,
  GeoTrimmedCurveDef,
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

function docWith(objects: readonly GeoObjectDef[]): ArchDocument {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    counters: { point: 1, curve: 2, surface: 0, mesh: 0, annotation: 0, block: 2, layer: 1 },
    objects,
  }
}

function point(id = 'pt-1', point: Vec3 = [0, 0, 0]): GeoPointDef {
  return { kind: 'point', id, layerId: 'ly-1', point }
}

/** 用构造器产出一条 NURBS 直线（曲线统一后文档只存 nurbs-curve）。 */
function line(
  id = 'cv-1',
  start: Vec3 = [1, 0, 0],
  end: Vec3 = [3, 4, 0],
): GeoNurbsCurveDef {
  const shape = lineToNurbs(start, end)
  assert.ok(shape !== undefined)
  return { ...shape, id, layerId: 'ly-1' }
}

/** 用构造器产出一条 NURBS 圆（primitive: circle）。 */
function circle(
  id = 'cv-1',
  center: Vec3 = [0, 0, 0],
  normal: Vec3 = [0, 0, 1],
  radius = 1,
): GeoNurbsCurveDef {
  const shape = circleToNurbs(center, normal, radius)
  assert.ok(shape !== undefined)
  return { ...shape, id, layerId: 'ly-1' }
}

/** 定义：点 [0,0,0] + 线 [1,0,0]→[3,4,0]，局部 AABB = [0,0,0]–[3,4,0]。 */
function definition(overrides: Partial<GeoBlockDefinitionDef> = {}): GeoBlockDefinitionDef {
  return {
    kind: 'block-definition',
    id: 'blk-1',
    layerId: 'ly-1',
    name: '窗户',
    objects: [point(), line()],
    ...overrides,
  }
}

function instance(overrides: Partial<GeoBlockInstanceDef> = {}): GeoBlockInstanceDef {
  return {
    kind: 'block-instance',
    id: 'bin-2',
    layerId: 'ly-1',
    definitionId: 'blk-1',
    insert: [10, 20, 0],
    ...overrides,
  }
}

function validDocument(): ArchDocument {
  return docWith([definition(), instance()])
}

function issueCodes(value: unknown): string[] {
  return validateArchDocument(value).map((issue) => issue.code)
}

function assertCode(value: unknown, code: string): void {
  assert.ok(issueCodes(value).includes(code), `期望包含 ${code}，实际：${issueCodes(value).join(', ')}`)
}

function assertVec(actual: Vec3 | undefined, expected: Vec3): void {
  assert.ok(actual !== undefined)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Math.abs((actual[index] ?? 0) - (expected[index] ?? 0)) < 1e-9,
      `分量 ${index}：期望 ${expected[index]}，实际 ${actual[index]}`,
    )
  }
}

test('合法块文档零错误；id 前缀与共用 block 计数器', () => {
  const document = validDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(issueCodes({ ...document, counters: { ...document.counters, block: 0 } }), [])

  const counters = { ...document.counters, block: 0 }
  assert.equal(nextGeoObjectId('block-definition', counters), 'blk-1')
  assert.equal(nextGeoObjectId('block-instance', counters), 'bin-1')
  const bumped = withCounterBumped(counters, 'block-definition')
  assert.equal(bumped.block, 1)
  assert.equal(bumped.point, counters.point)

  // id 前缀必须与 kind 一致：把实例写成 blk-2 会被闸门拒绝。
  const wrongPrefix = docWith([definition(), instance({ id: 'blk-2' })])
  assertCode(wrongPrefix, 'geo-id-invalid')
})

test('旧版本文档直接拒绝：v4 不迁移，parseArchDocument 报 geo-version-unsupported', () => {
  const document = validDocument()
  const legacy = {
    ...document,
    version: 4,
    counters: { point: 1, curve: 2, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
  assertCode(legacy, 'geo-version-unsupported')
  const parsed = parseArchDocument(legacy)
  assert.equal(parsed.ok, false)
  if (parsed.ok) return
  assert.equal(parsed.issues[0]?.code, 'geo-version-unsupported')
})

test('块名校验：空/超长/控制字符报 geo-block-definition-invalid；不区分大小写唯一', () => {
  assertCode(docWith([definition({ name: '' })]), 'geo-block-definition-invalid')
  assertCode(docWith([definition({ name: 'x'.repeat(65) })]), 'geo-block-definition-invalid')
  assertCode(docWith([definition({ name: '门窗\nA' })]), 'geo-block-definition-invalid')

  const duplicate = docWith([
    definition(),
    definition({ id: 'blk-2', name: '窗户 ', objects: [point()] }),
  ])
  // 尾部空格不是同一个名字：不报重名（名字按原样比较，仅大小写不敏感）。
  assert.deepEqual(validateArchDocument(duplicate), [])

  const caseDuplicate = docWith([
    definition(),
    definition({ id: 'blk-2', name: '窗户'.toUpperCase(), objects: [point()] }),
  ])
  // 中文没有大小写差异：`toUpperCase()` 不改变名字，仍然算重复。
  assertCode(caseDuplicate, 'geo-block-name-duplicate')

  // ASCII 名字的“不区分大小写”语义：Window 与 window 是同一个块名。
  const asciiDuplicate = docWith([
    definition({ name: 'Window' }),
    definition({ id: 'blk-2', name: 'window', objects: [point()] }),
  ])
  assertCode(asciiDuplicate, 'geo-block-name-duplicate')
})

test('块定义 objects：必须是数组且非空、不能内嵌块定义', () => {
  assertCode(docWith([definition({ objects: [] as unknown as readonly GeoObjectDef[] })]), 'geo-block-definition-invalid')
  assertCode(
    docWith([definition({ objects: null as unknown as readonly GeoObjectDef[] })]),
    'geo-block-definition-invalid',
  )
  assertCode(
    docWith([
      definition({
        objects: [point(), definition({ id: 'blk-2', name: '内层', objects: [point('pt-2')] })],
      }),
    ]),
    'geo-block-definition-invalid',
  )
})

test('块内几何自给自足：局部 id 唯一、引用只能落在同一份定义内', () => {
  const duplicateInnerId = docWith([
    definition({ objects: [point('pt-1'), line('cv-1'), point('pt-1', [1, 1, 0])] }),
  ])
  assertCode(duplicateInnerId, 'geo-duplicate-id')

  // 定义内部引用顶层对象：内嵌作用域看不到它，必须报引用缺失（否则块搬家后会悬空）。
  const outerRef = docWith([
    line('cv-9', [0, 0, 0], [1, 0, 0]),
    definition({
      objects: [
        {
          kind: 'trimmed-curve',
          id: 'cv-1',
          layerId: 'ly-1',
          source: 'cv-9',
          start: 0,
          end: 0.5,
        },
      ],
    }),
  ])
  assertCode(outerRef, 'geo-ref-missing')

  // 内嵌对象缺 layerId 同样按图层契约报错（不是“块内就免检”）。
  const missingLayer = docWith([
    definition({ objects: [{ kind: 'point', id: 'pt-1', point: [0, 0, 0] } as unknown as GeoObjectDef] }),
  ])
  assertCode(missingLayer, 'geo-layer-invalid')
})

test('块实例：definitionId 必须指向块定义；insert/rotation/scale 逐项校验', () => {
  assertCode(docWith([instance()]), 'geo-block-ref-missing')
  assertCode(docWith([definition(), { ...instance(), definitionId: 'cv-1' }]), 'geo-block-ref-missing')

  const badInsert = { ...instance(), insert: [0, 'x', 0] } as unknown as GeoBlockInstanceDef
  assertCode(docWith([definition(), badInsert]), 'geo-block-instance-invalid')
  const badRotation = { ...instance(), rotation: Number.NaN } as unknown as GeoBlockInstanceDef
  assertCode(docWith([definition(), badRotation]), 'geo-block-instance-invalid')
  // 负缩放/零缩放等于镜像或退化：写闸门拒绝（不是报“能保存但一显示就坏”）。
  assertCode(docWith([definition(), instance({ scale: [1, 0, 1] })]), 'geo-block-instance-invalid')
  assertCode(docWith([definition(), instance({ scale: [-1, 1, 1] })]), 'geo-block-instance-invalid')
  assertCode(docWith([definition(), instance({ scale: [1, 2] as unknown as Vec3 })]), 'geo-block-instance-invalid')
})

test('畸形输入不抛异常：objects 为 null / 非对象时逐条报错', () => {
  const hostile = {
    ...validDocument(),
    objects: [
      { kind: 'block-definition', id: 'blk-1', layerId: 'ly-1', name: 'x', objects: [null, 42] },
      { kind: 'block-instance', id: 'bin-2', layerId: 'ly-1', definitionId: 42, insert: null },
    ],
  }
  assert.doesNotThrow(() => validateArchDocument(hostile))
  const codes = issueCodes(hostile)
  assert.ok(codes.includes('geo-objects-invalid'))
  assert.ok(codes.includes('geo-ref-missing'))
  assert.ok(codes.includes('geo-block-instance-invalid'))
})

test('嵌套成环：A→B→A 与自引用都报 geo-block-cycle；合法嵌套零错误', () => {
  const nestedInstance = (id: string, definitionId: string): GeoBlockInstanceDef => ({
    kind: 'block-instance',
    id,
    layerId: 'ly-1',
    definitionId,
    insert: [0, 0, 0],
  })

  const cycle = docWith([
    definition({ id: 'blk-1', name: 'A', objects: [nestedInstance('bin-1', 'blk-2')] }),
    definition({ id: 'blk-2', name: 'B', objects: [nestedInstance('bin-2', 'blk-1')] }),
  ])
  assertCode(cycle, 'geo-block-cycle')

  const selfCycle = docWith([
    definition({ id: 'blk-1', name: 'A', objects: [nestedInstance('bin-1', 'blk-1')] }),
  ])
  assertCode(selfCycle, 'geo-block-cycle')

  const validNesting = docWith([
    definition({ id: 'blk-1', name: '内层', objects: [point()] }),
    definition({ id: 'blk-2', name: '外层', objects: [nestedInstance('bin-1', 'blk-1')] }),
    instance({ id: 'bin-2', definitionId: 'blk-2' }),
  ])
  assert.deepEqual(validateArchDocument(validNesting), [])
})

test('refsOf：实例引用定义；定义只暴露嵌套实例引用的定义（局部引用不外泄）', () => {
  const nestedInstance: GeoBlockInstanceDef = {
    kind: 'block-instance',
    id: 'bin-1',
    layerId: 'ly-1',
    definitionId: 'blk-9',
    insert: [0, 0, 0],
  }
  const definitionWithLocalRefs: GeoBlockDefinitionDef = {
    kind: 'block-definition',
    id: 'blk-2',
    layerId: 'ly-1',
    name: '外层',
    // 局部 trimmed-curve 引用局部圆：这不是文档级依赖，不能出现在 refsOf 里。
    objects: [
      circle('cv-1'),
      {
        kind: 'trimmed-curve',
        id: 'cv-2',
        layerId: 'ly-1',
        source: 'cv-1',
        start: 0,
        end: 0.5,
      } satisfies GeoTrimmedCurveDef,
      nestedInstance,
    ],
  }
  assert.deepEqual(refsOf(definitionWithLocalRefs), ['blk-9'])
  assert.deepEqual(refsOf(instance()), ['blk-1'])
})

test('局部包围盒：定义内部几何 + 嵌套实例；块实例按 insert 平移', () => {
  const document = validDocument()
  const local = blockDefinitionBounds(document, 'blk-1')
  assert.ok(local !== undefined)
  assertVec(local.min, [0, 0, 0])
  assertVec(local.max, [3, 4, 0])

  const bounds = blockInstanceBounds(document, instance())
  assert.ok(bounds !== undefined)
  assertVec(bounds.min, [10, 20, 0])
  assertVec(bounds.max, [13, 24, 0])

  // documentBounds 把实例算进去，但不把定义本身算进去（定义不是模型空间实体）。
  const documentLevel = documentBounds(document)
  assert.ok(documentLevel !== undefined)
  assertVec(documentLevel.min, [10, 20, 0])
  assertVec(documentLevel.max, [13, 24, 0])

  // 定义缺失/坏文档时返回 undefined，不抛错。
  assert.equal(blockInstanceBounds(docWith([instance()]), instance()), undefined)
})

test('块实例变换：旋转 90°、等比/非等比缩放的包围盒', () => {
  const document = validDocument()
  const rotated = blockInstanceBounds(document, instance({ rotation: Math.PI / 2 }))
  assert.ok(rotated !== undefined)
  // 局部 x∈[0,3], y∈[0,4] 旋转 90° 后：x∈[-4,0], y∈[0,3]，再平移到 insert。
  assertVec(rotated.min, [6, 20, 0])
  assertVec(rotated.max, [10, 23, 0])

  const scaled = blockInstanceBounds(document, instance({ insert: [0, 0, 0], scale: [2, 2, 2] }))
  assert.ok(scaled !== undefined)
  assertVec(scaled.min, [0, 0, 0])
  assertVec(scaled.max, [6, 8, 0])

  // 非等比缩放允许（显示/取景需要），AABB 按分量缩放开箱即可精确。
  const stretched = blockInstanceBounds(document, instance({ insert: [0, 0, 0], scale: [2, 1, 1] }))
  assert.ok(stretched !== undefined)
  assertVec(stretched.min, [0, 0, 0])
  assertVec(stretched.max, [6, 4, 0])

  // 变换本身是纯函数：点/向量口径与查询一致。
  const transform = blockInstanceTransform({ ...instance({ rotation: Math.PI / 2, scale: [2, 2, 2] }) })
  assertVec(transformBlockPoint(transform, [1, 0, 0]), [10, 22, 0])
})

test('嵌套实例包围盒：子定义局部 AABB 经嵌套变换后再被外层变换', () => {
  const nested: GeoBlockInstanceDef = {
    kind: 'block-instance',
    id: 'bin-1',
    layerId: 'ly-1',
    definitionId: 'blk-1',
    insert: [1, 0, 0],
  }
  const outerDefinition: GeoBlockDefinitionDef = {
    kind: 'block-definition',
    id: 'blk-2',
    layerId: 'ly-1',
    name: '外层',
    objects: [nested],
  }
  const document = docWith([definition(), outerDefinition, instance({ id: 'bin-2', definitionId: 'blk-2', insert: [10, 0, 0] })])
  assert.deepEqual(validateArchDocument(document), [])

  const outerLocal = blockDefinitionBounds(document, 'blk-2')
  assert.ok(outerLocal !== undefined)
  assertVec(outerLocal.min, [1, 0, 0])
  assertVec(outerLocal.max, [4, 4, 0])

  const bounds = blockInstanceBounds(document, instance({ id: 'bin-2', definitionId: 'blk-2', insert: [10, 0, 0] }))
  assert.ok(bounds !== undefined)
  assertVec(bounds.min, [11, 0, 0])
  assertVec(bounds.max, [14, 4, 0])
})

test('定义编辑后实例随动：同一实例 id 在改过的定义上立即得到新包围盒', () => {
  const before = validDocument()
  const editedDefinition: GeoBlockDefinitionDef = definition({
    objects: [point(), line('cv-1', [0, 0, 0], [6, 8, 0])],
  })
  const after = docWith([editedDefinition, instance()])
  const beforeBounds = blockInstanceBounds(before, instance())
  const afterBounds = blockInstanceBounds(after, instance())
  assert.ok(beforeBounds !== undefined && afterBounds !== undefined)
  assertVec(beforeBounds.max, [13, 24, 0])
  assertVec(afterBounds.max, [16, 28, 0])
})

test('可见包围盒：实例所在图层隐藏时可见范围排除实例', () => {
  const hiddenLayer: LayerDef = { ...DEFAULT_LAYER, id: 'ly-2', name: '隐藏', visible: false }
  const document: ArchDocument = {
    ...validDocument(),
    layers: [{ ...DEFAULT_LAYER }, hiddenLayer],
    objects: [definition(), instance({ layerId: 'ly-2' })],
  }
  assert.deepEqual(validateArchDocument(document), [])
  assert.equal(visibleDocumentBounds(document), undefined)
  assert.ok(documentBounds(document) !== undefined)
})

test('展开：世界坐标 + 引用重写；块内引用指向展开后的同一批对象', () => {
  const source = circle('cv-1')
  const trimmed: GeoTrimmedCurveDef = {
    kind: 'trimmed-curve',
    id: 'cv-2',
    layerId: 'ly-1',
    source: 'cv-1',
    start: 0,
    end: 0.5,
  }
  const document = docWith([
    definition({ objects: [source, trimmed] }),
    instance({ rotation: Math.PI / 2, scale: [2, 2, 2], insert: [5, 0, 0] }),
  ])
  assert.deepEqual(validateArchDocument(document), [])
  const expansion = expandBlockInstance(document, instance({ rotation: Math.PI / 2, scale: [2, 2, 2], insert: [5, 0, 0] }))
  assert.equal(expansion.ok, true)
  if (!expansion.ok) return
  assert.equal(expansion.objects.length, 2)
  assert.deepEqual(expansion.warnings, [])

  const circleOut = expansion.objects.find((entry) => entry.sourceId === 'cv-1')
  const trimmedOut = expansion.objects.find((entry) => entry.sourceId === 'cv-2')
  assert.ok(circleOut !== undefined && trimmedOut !== undefined)
  assert.equal(circleOut.object.kind, 'nurbs-curve')
  assert.equal(trimmedOut.object.kind, 'trimmed-curve')
  if (circleOut.object.kind !== 'nurbs-curve' || trimmedOut.object.kind !== 'trimmed-curve') return
  // 块里存的是自由 NURBS：展开只变换极点（几何精确），不引入 typed 形。
  const bounds = curveBounds(document, circleOut.object)
  assert.ok(bounds !== undefined)
  assertVec(bounds.min, [3, -2, 0])
  assertVec(bounds.max, [7, 2, 0])
  // 引用必须改写到展开后的占位 id，而不是原定义里的 cv-1（否则炸开后悬空）。
  assert.equal(trimmedOut.object.source, circleOut.object.id)
  assert.notEqual(trimmedOut.object.source, 'cv-1')
})

test('展开：嵌套定义递归展平；非等比缩放/缺定义/成环明确失败', () => {
  const nested: GeoBlockInstanceDef = {
    kind: 'block-instance',
    id: 'bin-1',
    layerId: 'ly-1',
    definitionId: 'blk-1',
    insert: [0, 0, 0],
  }
  const outerDefinition: GeoBlockDefinitionDef = {
    kind: 'block-definition',
    id: 'blk-2',
    layerId: 'ly-1',
    name: '外层',
    objects: [nested],
  }
  const document = docWith([definition(), outerDefinition, instance({ id: 'bin-2', definitionId: 'blk-2' })])
  const flat = expandBlockInstance(document, instance({ id: 'bin-2', definitionId: 'blk-2' }))
  assert.equal(flat.ok, true)
  if (!flat.ok) return
  // 展平后不再有块对象：结果只有内层的点与线。
  assert.deepEqual(flat.objects.map((entry) => entry.object.kind).sort(), ['nurbs-curve', 'point'])

  // 非等比缩放：NURBS 极点可以做精确仿射变换，但偏移距离是标量 → 显式失败。
  const offset: GeoOffsetCurveDef = {
    kind: 'offset-curve',
    id: 'cv-2',
    layerId: 'ly-1',
    source: 'cv-1',
    distance: 0.5,
  }
  const conicDocument = docWith([
    definition({ objects: [circle('cv-1'), offset] }),
    instance({ scale: [2, 1, 1] }),
  ])
  const scaled = expandBlockInstance(conicDocument, instance({ scale: [2, 1, 1] }))
  assert.equal(scaled.ok, false)
  if (scaled.ok) return
  assert.equal(scaled.code, 'geo-block-scale-unsupported')

  const missing = expandBlockInstance(docWith([instance()]), instance())
  assert.equal(missing.ok, false)
  if (missing.ok) return
  assert.equal(missing.code, 'geo-block-ref-missing')

  // 成环（坏文档绕过校验直接调查询）：展开必须终止并报环，而不是递归爆栈。
  const cycle = docWith([
    definition({ id: 'blk-1', name: 'A', objects: [nested] }),
    definition({ id: 'blk-2', name: 'B', objects: [{ ...nested, definitionId: 'blk-1' }] }),
    instance({ definitionId: 'blk-2' }),
  ])
  const cycleResult = expandBlockInstance(cycle, instance({ definitionId: 'blk-2' }))
  assert.equal(cycleResult.ok, false)
  if (cycleResult.ok) return
  assert.equal(cycleResult.code, 'geo-block-cycle')
})

test('块对象不是曲线：采样为空、长度为 undefined，统计不混入曲线', () => {
  const document = validDocument()
  const definitionDef = document.objects.find((object) => object.kind === 'block-definition')
  const instanceDef = document.objects.find((object) => object.kind === 'block-instance')
  assert.ok(definitionDef !== undefined && instanceDef !== undefined)
  assert.deepEqual(sampleCurve(document, definitionDef), [])
  assert.deepEqual(sampleCurve(document, instanceDef), [])
  assert.equal(curveLength(document, definitionDef), undefined)
  assert.equal(curveLength(document, instanceDef), undefined)
})

test('深拷贝：块定义的内嵌对象与数组独立，块实例的可选字段有无语义保留', () => {
  const document = validDocument()
  const cloned = cloneArchDocument(document)
  const originalDefinition = document.objects[0]
  const clonedDefinition = cloned.objects[0]
  assert.ok(originalDefinition?.kind === 'block-definition')
  assert.ok(clonedDefinition?.kind === 'block-definition')
  assert.notEqual(originalDefinition.objects, clonedDefinition.objects)
  assert.notEqual(originalDefinition.objects[0], clonedDefinition.objects[0])

  const withOptionals = cloneArchDocument(docWith([definition(), instance({ rotation: 0.5, scale: [2, 2, 2] })]))
  const clonedInstance = withOptionals.objects[1]
  assert.ok(clonedInstance?.kind === 'block-instance')
  assert.equal(clonedInstance.rotation, 0.5)
  assert.equal(clonedInstance.scale?.[0], 2)
  const minimal = cloneArchDocument(docWith([definition(), instance()]))
  const minimalInstance = minimal.objects[1]
  assert.ok(minimalInstance?.kind === 'block-instance')
  assert.equal('rotation' in minimalInstance, false)
  assert.equal('scale' in minimalInstance, false)
})

test('hasGeoErrors 对合法块文档为 false，对成环文档为 true', () => {
  assert.equal(hasGeoErrors(validateArchDocument(validDocument())), false)
  const nested: GeoBlockInstanceDef = {
    kind: 'block-instance',
    id: 'bin-1',
    layerId: 'ly-1',
    definitionId: 'blk-1',
    insert: [0, 0, 0],
  }
  const selfCycle = docWith([definition({ objects: [nested] })])
  assert.equal(hasGeoErrors(validateArchDocument(selfCycle)), true)
})


test('R6 展开/炸开：对象 userStrings 与不透明 userData 跟着副本走', () => {
  const source: GeoObjectDef = {
    ...point(),
    userStrings: { role: 'marker', room: 'A101' },
    userData: [
      {
        pluginId: '11111111-1111-1111-1111-111111111111',
        classId: '22222222-2222-2222-2222-222222222222',
        dataBase64: 'AAECAw==',
      },
    ],
  }
  const document = docWith([
    definition({ objects: [source] }),
    instance({ insert: [5, 0, 0] }),
  ])
  assert.deepEqual(validateArchDocument(document), [])
  const expansion = expandBlockInstance(document, instance({ insert: [5, 0, 0] }))
  assert.equal(expansion.ok, true)
  if (!expansion.ok) return
  const expanded = expansion.objects[0]
  assert.ok(expanded !== undefined)
  assert.deepEqual(expanded.object.userStrings, { role: 'marker', room: 'A101' })
  assert.deepEqual(expanded.object.userData, [
    {
      pluginId: '11111111-1111-1111-1111-111111111111',
      classId: '22222222-2222-2222-2222-222222222222',
      dataBase64: 'AAECAw==',
    },
  ])
  // 元数据是副本：改展开结果不能反向影响定义（文档不可变契约）。
  const copied = expanded.object.userStrings as Record<string, string>
  copied.role = 'changed'
  assert.equal(source.userStrings?.role, 'marker')
})
