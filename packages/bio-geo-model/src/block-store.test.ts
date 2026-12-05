/**
 * 块定义 / 块实例（P237/B1）的存储层测试：
 * 创建（依赖闭包）、实例变换、定义编辑后实例随动、删除保护、炸开事务、
 * undo/redo、批量创建与保存/重开。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blockInstanceBounds,
  circleToNurbs,
  curveBounds,
  curvePrimitive,
  findGeoObject,
  lineToNurbs,
  parseArchDocument,
  serializeArchDocument,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type { GeoNurbsCurveShape, GeoObjectDef, Vec3 } from '@building-in-one/bio-geo'

import { GeoStore, GeoStoreError } from './store.ts'
import type { GeoStoreErrorCode } from './store.ts'

function expectStoreError(action: () => void, code: GeoStoreErrorCode): GeoStoreError {
  let caught: unknown
  try {
    action()
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof GeoStoreError, `期望抛出 GeoStoreError(${code})`)
  assert.equal(caught.code, code)
  return caught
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

function createLine(store: GeoStore, start: Vec3, end: Vec3): string {
  const shape = lineToNurbs(start, end)
  assert.ok(shape !== undefined)
  return createShape(store, shape)
}

function createCircle(store: GeoStore, center: Vec3, normal: Vec3, radius: number): string {
  const shape = circleToNurbs(center, normal, radius)
  assert.ok(shape !== undefined)
  return createShape(store, shape)
}

function createShape(store: GeoStore, shape: GeoNurbsCurveShape): string {
  return store.createNurbsCurve({
    degree: shape.degree,
    controlPoints: shape.controlPoints,
    ...(shape.weights === undefined ? {} : { weights: shape.weights }),
    knots: shape.knots,
    multiplicities: shape.multiplicities,
    periodic: shape.periodic,
    ...(shape.primitive === undefined ? {} : { primitive: shape.primitive }),
  })
}

function objectOf(store: GeoStore, id: string): GeoObjectDef {
  const object = findGeoObject(store.document, id)
  assert.ok(object !== undefined, `对象 ${id} 不存在`)
  return object
}

function instanceBounds(store: GeoStore, id: string): { min: Vec3; max: Vec3 } {
  const object = objectOf(store, id)
  assert.ok(object.kind === 'block-instance')
  const bounds = blockInstanceBounds(store.document, object)
  assert.ok(bounds !== undefined)
  return bounds
}

test('创建块定义：blk-N、复制选中几何、一条 undo；undo/redo 恢复计数器', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const depth = store.history.depth
  const definition = store.createBlockDefinition('窗', [line])
  assert.equal(definition, 'blk-1')
  assert.equal(store.document.counters.block, 1)
  assert.equal(store.history.depth, depth + 1)
  assert.equal(store.history.undoLabel, '创建块定义')

  const object = objectOf(store, definition)
  assert.ok(object.kind === 'block-definition')
  assert.equal(object.name, '窗')
  assert.equal(object.layerId, store.document.currentLayerId)
  assert.equal(object.objects.length, 1)
  // 原对象仍留在模型空间（“创建块”不等于“替换成实例”）。
  assert.ok(findGeoObject(store.document, line) !== undefined)

  store.undo()
  assert.equal(findGeoObject(store.document, definition), undefined)
  assert.equal(store.document.counters.block, 0)
  store.redo()
  assert.ok(findGeoObject(store.document, definition) !== undefined)
  assert.equal(store.document.counters.block, 1)
})

test('块定义的依赖闭包：只选 trimmed-curve 也会把它的 source 圆一起复制进来', () => {
  const store = new GeoStore()
  const circle = createCircle(store, [0, 0, 0], [0, 0, 1], 1)
  const trimmed = store.createTrimmedCurve(circle, 0, 0.5)
  const definition = store.createBlockDefinition('半圆', [trimmed])
  const object = objectOf(store, definition)
  assert.ok(object.kind === 'block-definition')
  assert.deepEqual(object.objects.map((inner) => inner.id).sort(), ['cv-1', 'cv-2'])
  const innerTrim = object.objects.find((inner) => inner.id === 'cv-2')
  assert.ok(innerTrim?.kind === 'trimmed-curve')
  assert.equal(innerTrim.source, 'cv-1')
  // 定义内部引用自给自足：就算把顶层圆删掉，定义依然合法（删除保护不会因内部引用误锁）。
  assert.deepEqual(validateArchDocument(store.document), [])
})

test('创建块实例：bin-N 与定义共用 block 计数器；包围盒按 insert 平移', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line])
  const depth = store.history.depth
  const instance = store.createBlockInstance(definition, [10, 0, 0])
  assert.equal(instance, 'bin-2')
  assert.equal(store.document.counters.block, 2)
  assert.equal(store.history.depth, depth + 1)
  const bounds = instanceBounds(store, instance)
  assertVec(bounds.min, [10, 0, 0])
  assertVec(bounds.max, [12, 0, 0])
  store.undo()
  assert.equal(findGeoObject(store.document, instance), undefined)
})

test('创建块实例的前置校验：定义不存在/不是块定义都报 geo-not-found 且零写入', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const depth = store.history.depth
  expectStoreError(() => store.createBlockInstance('blk-9', [0, 0, 0]), 'geo-not-found')
  expectStoreError(() => store.createBlockInstance(line, [0, 0, 0]), 'geo-not-found')
  assert.equal(store.history.depth, depth)
  assert.equal(store.document.counters.block, 0)
})

test('更新块定义：改名与重取几何各一条 undo；定义编辑后实例包围盒随动', () => {
  const store = new GeoStore()
  const line1 = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line1])
  const instance = store.createBlockInstance(definition, [0, 0, 0])
  assertVec(instanceBounds(store, instance).max, [2, 0, 0])

  const line2 = createLine(store, [0, 0, 0], [5, 0, 0])
  const depth = store.history.depth
  store.updateBlockDefinition(definition, { name: '门', objects: [line2] })
  assert.equal(store.history.depth, depth + 1)
  assert.equal(store.history.undoLabel, '更新块定义')
  const updated = objectOf(store, definition)
  assert.ok(updated.kind === 'block-definition')
  assert.equal(updated.name, '门')
  assert.deepEqual(updated.objects.map((inner) => inner.id), ['cv-2'])
  // 同一实例 id、同一文档层的查询立即看到新几何（不缓存派生结果）。
  assertVec(instanceBounds(store, instance).max, [5, 0, 0])
})

test('更新块实例：insert/rotation/scale 各一条 undo，包围盒按相似变换更新', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line])
  const instance = store.createBlockInstance(definition, [0, 0, 0])

  store.updateBlockInstance(instance, { insert: [10, 0, 0] })
  assertVec(instanceBounds(store, instance).min, [10, 0, 0])

  store.updateBlockInstance(instance, { rotation: Math.PI / 2, scale: [2, 2, 2] })
  const bounds = instanceBounds(store, instance)
  // 局部 [0,0]–[2,0] ×2 → [0,0]–[4,0]，旋转 90° → [0,0]–[0,4]，再平移 (10,0,0)。
  assertVec(bounds.min, [10, 0, 0])
  assertVec(bounds.max, [10, 4, 0])

  store.undo()
  const restored = instanceBounds(store, instance)
  assertVec(restored.max, [12, 0, 0])
})

test('删除保护：定义被实例引用时报 geo-in-use 409；force 级联一条 undo 全还原', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line])
  const instance = store.createBlockInstance(definition, [0, 0, 0])

  const error = expectStoreError(() => store.deleteObject(definition), 'geo-in-use')
  assert.deepEqual(error.referrers?.map((referrer) => referrer.id), [instance])

  const depth = store.history.depth
  const deleted = store.deleteObject(definition, { force: true })
  assert.deepEqual(deleted.deleted, [instance, definition])
  assert.equal(store.history.depth, depth + 1)
  store.undo()
  assert.ok(findGeoObject(store.document, definition) !== undefined)
  assert.ok(findGeoObject(store.document, instance) !== undefined)
})

test('删除实例：不受引用保护；undo 恢复，定义仍可继续实例化', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line])
  const instance = store.createBlockInstance(definition, [0, 0, 0])
  assert.deepEqual(store.deleteObject(instance).deleted, [instance])
  store.undo()
  assert.ok(findGeoObject(store.document, instance) !== undefined)
  assert.equal(store.createBlockInstance(definition, [0, 0, 0]), 'bin-3')
})

test('嵌套定义：外层定义引用内层实例，删除内层定义被外层引用保护', () => {
  const store = new GeoStore()
  const point = store.createPoint([0, 0, 0])
  const inner = store.createBlockDefinition('内层', [point])
  const nestedInstance = store.createBlockInstance(inner, [0, 0, 0])
  const outer = store.createBlockDefinition('外层', [nestedInstance])
  const outerObject = objectOf(store, outer)
  assert.ok(outerObject.kind === 'block-definition')
  assert.deepEqual(outerObject.objects.map((innerObject) => innerObject.kind), ['block-instance'])

  const error = expectStoreError(() => store.deleteObject(inner), 'geo-in-use')
  assert.deepEqual(error.referrers?.map((referrer) => referrer.id), [nestedInstance, outer])
})

test('炸开块实例：世界坐标、替换实例、一条 undo；redo 可再炸开', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line])
  const instance = store.createBlockInstance(definition, [10, 0, 0], {
    rotation: Math.PI / 2,
    scale: [2, 2, 2],
  })
  const depth = store.history.depth
  const result = store.explodeBlockInstance(instance)
  assert.equal(result.deleted, instance)
  assert.deepEqual(result.created, ['cv-2'])
  assert.deepEqual([...result.warnings], [])
  assert.equal(store.history.depth, depth + 1)
  assert.equal(store.history.undoLabel, '炸开块实例')
  assert.equal(findGeoObject(store.document, instance), undefined)

  const created = objectOf(store, 'cv-2')
  assert.ok(created.kind === 'nurbs-curve')
  const primitive = curvePrimitive(created)
  assert.ok(primitive?.kind === 'line')
  // 局部 [0,0]–[2,0] ×2 → [0,0]–[4,0]，旋转 90° → [0,0]–[0,4]，再平移到 (10,0,0)。
  assertVec(primitive.start, [10, 0, 0])
  assertVec(primitive.end, [10, 4, 0])

  store.undo()
  assert.ok(findGeoObject(store.document, instance) !== undefined)
  assert.equal(findGeoObject(store.document, 'cv-2'), undefined)
  store.redo()
  assert.ok(findGeoObject(store.document, 'cv-2') !== undefined)
})

test('炸开：新对象进入实例所在图层；嵌套定义递归展平', () => {
  const store = new GeoStore()
  const point = store.createPoint([0, 0, 0])
  const inner = store.createBlockDefinition('内层', [point])
  const nestedInstance = store.createBlockInstance(inner, [0, 0, 0])
  const outer = store.createBlockDefinition('外层', [nestedInstance])
  const layer = store.createLayer({ name: '实例层' })
  store.setCurrentLayer(layer)
  const instance = store.createBlockInstance(outer, [10, 10, 10])
  assert.equal(objectOf(store, instance).layerId, layer)

  const result = store.explodeBlockInstance(instance)
  assert.equal(result.created.length, 1)
  const created = objectOf(store, result.created[0] ?? '')
  assert.equal(created.kind, 'point')
  assert.equal(created.layerId, layer)
  // 被炸的实例不在了；模型空间里原本用于“创建块”的实例（nestedInstance）不受影响。
  assert.equal(findGeoObject(store.document, instance), undefined)
  const remainingInstances = store.document.objects
    .filter((object) => object.kind === 'block-instance')
    .map((object) => object.id)
  assert.deepEqual(remainingInstances, [nestedInstance])
  if (created.kind === 'point') assertVec(created.point, [10, 10, 10])
})

test('炸开：非等比缩放对 NURBS 是精确仿射变换，primitive 被丢弃', () => {
  const store = new GeoStore()
  const circle = createCircle(store, [0, 0, 0], [0, 0, 1], 1)
  const definition = store.createBlockDefinition('圆', [circle])
  const instance = store.createBlockInstance(definition, [0, 0, 0], { scale: [2, 1, 1] })
  const depth = store.history.depth
  const result = store.explodeBlockInstance(instance)
  assert.equal(result.created.length, 1)
  assert.equal(store.history.depth, depth + 1)
  const created = objectOf(store, result.created[0] ?? '')
  assert.equal(created.kind, 'nurbs-curve')
  assert.equal(created.primitive, undefined)
  // 单位圆 x∈[-1,1]、y∈[-1,1] 被缩放成椭圆 x∈[-2,2]、y∈[-1,1]。
  const bounds = curveBounds(store.document, created)
  assert.ok(bounds !== undefined)
  assertVec(bounds.min, [-2, -1, 0])
  assertVec(bounds.max, [2, 1, 0])
})

test('批量创建块：同批前向引用、一条 undo；blk/bin 共用 block 计数器', () => {
  const store = new GeoStore()
  const depth = store.history.depth
  const lineShape = lineToNurbs([0, 0, 0], [2, 0, 0])
  assert.ok(lineShape !== undefined)
  const ids = store.createObjects([
    lineShape,
    { kind: 'block-definition', name: '窗', objects: ['cv-1'] },
    { kind: 'block-instance', definitionId: 'blk-1', insert: [5, 0, 0] },
  ])
  assert.deepEqual(ids, ['cv-1', 'blk-1', 'bin-2'])
  assert.equal(store.document.counters.block, 2)
  assert.equal(store.history.depth, depth + 1)
  assertVec(instanceBounds(store, 'bin-2').min, [5, 0, 0])
  store.undo()
  assert.equal(store.document.counters.block, 0)
})

test('更新定义不能直接内嵌块定义；空 objects 与重复块名都被写闸门拒绝', () => {
  const store = new GeoStore()
  const point = store.createPoint([0, 0, 0])
  const first = store.createBlockDefinition('A', [point])
  const second = store.createBlockDefinition('B', [point])
  const depth = store.history.depth

  expectStoreError(() => store.updateBlockDefinition(first, { objects: [second] }), 'geo-invalid-patch')
  expectStoreError(() => store.createBlockDefinition('空', []), 'geo-invalid-document')
  expectStoreError(() => store.createBlockDefinition('A', [point]), 'geo-invalid-document')
  assert.equal(store.history.depth, depth)
})

test('嵌套成环被写闸门拒绝：B 里放 A 的实例、A 里再放 B 的实例', () => {
  const store = new GeoStore()
  const point = store.createPoint([0, 0, 0])
  const a = store.createBlockDefinition('A', [point])
  const b = store.createBlockDefinition('B', [point])
  const instanceOfB = store.createBlockInstance(b, [0, 0, 0])
  store.updateBlockDefinition(a, { objects: [instanceOfB] })
  const instanceOfA = store.createBlockInstance(a, [0, 0, 0])
  const depth = store.history.depth
  const error = expectStoreError(
    () => store.updateBlockDefinition(b, { objects: [instanceOfA] }),
    'geo-invalid-document',
  )
  assert.ok(error.issues?.some((issue) => issue.code === 'geo-block-cycle'))
  assert.equal(store.history.depth, depth)
})

test('保存/重开：块定义、实例变换与计数器稳定；重开后编号继续', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line])
  const instance = store.createBlockInstance(definition, [10, 0, 0], { rotation: 0.25 })
  const boundsBefore = instanceBounds(store, instance)

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = new GeoStore(parsed.document)
  assert.deepEqual(reopened.document, store.document)
  const reopenedBounds = instanceBounds(reopened, instance)
  assertVec(reopenedBounds.min, boundsBefore.min)
  assertVec(reopenedBounds.max, boundsBefore.max)
  // 计数器持久化：下一个块实例继续 bin-3，而不是与已有 id 撞车。
  assert.equal(reopened.createBlockInstance(definition, [0, 0, 0]), 'bin-3')
})

test('编辑块定义内部几何：改名 + 整份局部几何，一条 undo，实例立即随动', () => {
  const store = new GeoStore()
  const line = createLine(store, [0, 0, 0], [2, 0, 0])
  const definition = store.createBlockDefinition('窗', [line])
  const instance = store.createBlockInstance(definition, [10, 0, 0])
  assertVec(instanceBounds(store, instance).max, [12, 0, 0])

  const depth = store.history.depth
  const editedShape = lineToNurbs([0, 0, 0], [5, 0, 0])
  assert.ok(editedShape !== undefined)
  const edited: GeoObjectDef[] = [{ ...editedShape, id: 'cv-7', layerId: 'ly-1' }]
  store.editBlockDefinition(definition, { name: '门', objects: edited })
  assert.equal(store.history.depth, depth + 1)
  assert.equal(store.history.undoLabel, '编辑块定义')
  const object = objectOf(store, definition)
  assert.ok(object.kind === 'block-definition')
  assert.equal(object.name, '门')
  assert.deepEqual(object.objects.map((inner) => inner.id), ['cv-7'])
  // 同一实例 id 在改过的定义上立即得到新包围盒（不缓存派生结果）。
  assertVec(instanceBounds(store, instance).max, [15, 0, 0])
  // 定义局部 id 不占文档曲线计数器（编辑不是“往模型空间加对象”）。
  assert.equal(store.document.counters.curve, 1)

  store.undo()
  const restored = objectOf(store, definition)
  assert.ok(restored.kind === 'block-definition')
  assert.equal(restored.name, '窗')
  assertVec(instanceBounds(store, instance).max, [12, 0, 0])
})

test('编辑块定义：空几何/内嵌定义/重复块名/成环都被写闸门拒绝且零写入', () => {
  const store = new GeoStore()
  const point = store.createPoint([0, 0, 0])
  const first = store.createBlockDefinition('A', [point])
  const second = store.createBlockDefinition('B', [point])
  const depth = store.history.depth
  const before = store.document

  expectStoreError(() => store.editBlockDefinition(first, { objects: [] }), 'geo-invalid-document')
  expectStoreError(
    () =>
      store.editBlockDefinition(first, {
        objects: [
          {
            kind: 'block-definition',
            id: 'blk-9',
            layerId: 'ly-1',
            name: '内层',
            objects: [{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] }],
          },
        ],
      }),
    'geo-invalid-document',
  )
  expectStoreError(() => store.editBlockDefinition(first, { name: 'B' }), 'geo-invalid-document')
  expectStoreError(() => store.editBlockDefinition(first, {}), 'geo-invalid-patch')
  expectStoreError(() => store.editBlockDefinition(second, { name: 'A' }), 'geo-invalid-document')
  assert.equal(store.history.depth, depth)
  assert.deepEqual(store.document, before)
})
