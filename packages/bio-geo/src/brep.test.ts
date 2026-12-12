/**
 * 文档层 `brep` 对象（M1-B2）：校验、克隆、序列化/解析。
 *
 * 用一个最小的中性 Brep（平面 + 4 条直线 trim 的方形环）做夹具，避免依赖
 * 3dm sidecar 二进制；真实 3dm 拓扑的往返在 bio-geom 与 bio-3dm-native 测试里。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { BioGeomBrep } from '@building-in-one/bio-geom'

import {
  cloneArchDocument,
  cloneGeoObject,
  documentStats,
  emptyArchDocument,
  parseArchDocument,
  serializeArchDocument,
  validateArchDocument,
} from './index.ts'
import type { ArchDocument, GeoBrepDef, GeoObjectId } from './index.ts'

function squareBrep(): BioGeomBrep {
  const corners: [number, number, number][] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ]
  const at = (index: number): [number, number, number] => {
    const value = corners[index % corners.length]
    if (value === undefined) throw new Error('corners 不能为空')
    return value
  }
  const curves = corners.map((start, index) => ({
    kind: 'line' as const,
    start,
    end: at(index + 1),
  }))
  const trims = corners.map((start, index) => ({
    curve3d: index,
    reversed: false,
    tolerance: 1e-6,
    start,
    end: at(index + 1),
  }))
  return {
    surfaces: [{ kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }],
    curves,
    trims,
    loops: [{ kind: 'outer', trims: [0, 1, 2, 3] }],
    faces: [{ surface: 0, loops: [0], reversed: false }],
    edges: [],
    vertices: [],
    shells: [],
    tolerance: 1e-6,
    flags: { solid: false, closed: false, topologyComplete: false },
  }
}

function brepObject(mutate?: (object: GeoBrepDef) => GeoBrepDef): GeoBrepDef {
  const object: GeoBrepDef = {
    kind: 'brep',
    id: 'sf-1',
    layerId: 'ly-1',
    brep: squareBrep(),
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    topologyComplete: false,
  }
  return mutate === undefined ? object : mutate(object)
}

function documentWith(object: GeoBrepDef): ArchDocument {
  const base = emptyArchDocument()
  return {
    ...base,
    counters: { ...base.counters, surface: 1 },
    objects: [object],
  }
}

test('合法最小 brep 对象通过文档校验', () => {
  assert.deepEqual(validateArchDocument(documentWith(brepObject())), [])
})

test('id 前缀与 surface 计数器共用（sf-N）', () => {
  const parsed = parseArchDocument(documentWith(brepObject()))
  assert.equal(parsed.ok, true, parsed.ok ? '' : JSON.stringify(parsed.issues))
  if (!parsed.ok) return
  assert.equal(parsed.document.objects[0]?.kind, 'brep')
  assert.deepEqual(documentStats(parsed.document), {
    points: 0,
    curves: 0,
    surfaces: 1,
    meshes: 0,
    annotations: 0,
    blocks: 0,
    objects: 1,
    layers: 1,
  })
})

test('brep 结构错误映射为 geo-brep-invalid，带 brep 内路径', () => {
  const broken = brepObject((object) => ({
    ...object,
    brep: {
      ...object.brep,
      trims: [{ curve3d: 99, reversed: false, tolerance: 1e-6 }],
    },
  }))
  const issues = validateArchDocument(documentWith(broken))
  assert.ok(issues.some((issue) => issue.code === 'geo-brep-invalid'))
  assert.ok(issues.some((issue) => issue.path?.startsWith('objects[0].brep.')))
})

test('topologyComplete 与 brep.flags 不一致时报错', () => {
  const broken = brepObject((object) => ({ ...object, topologyComplete: true }))
  const issues = validateArchDocument(documentWith(broken))
  assert.ok(issues.some((issue) => issue.message.includes('topologyComplete')))
})

test('bounds 顺序非法 / mesh 越界 / 索引越界都报 geo-brep-invalid', () => {
  const reversedBounds = brepObject((object) => ({
    ...object,
    bounds: { min: [2, 0, 0], max: [1, 1, 0] },
  }))
  assert.ok(validateArchDocument(documentWith(reversedBounds)).some((issue) => issue.code === 'geo-brep-invalid'))

  const badMesh = brepObject((object) => ({
    ...object,
    mesh: { positions: [0, 0, 5, 1, 0, 0, 1, 1, 0], indices: [0, 1, 2] },
  }))
  const issues = validateArchDocument(documentWith(badMesh))
  assert.ok(issues.some((issue) => issue.message.includes('超出 bounds')))

  const badIndex = brepObject((object) => ({
    ...object,
    mesh: { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0], indices: [0, 1, 9] },
  }))
  assert.ok(validateArchDocument(documentWith(badIndex)).some((issue) => issue.code === 'geo-brep-invalid'))
})

test('克隆是深拷贝：改副本不会污染原对象', () => {
  const object = brepObject()
  const clone = cloneGeoObject(object) as GeoBrepDef
  assert.deepEqual(JSON.parse(JSON.stringify(clone)), JSON.parse(JSON.stringify(object)))
  // 结构上不能共享 brep/数组（修改副本的 trims 后原件必须不变）。
  ;(clone.brep.trims as unknown as { reversed: boolean; tolerance: number }[])[0] = {
    reversed: true,
    tolerance: 1e-6,
  }
  assert.equal(object.brep.trims[0]?.reversed, false)
})

test('文档序列化/解析往返保留 brep，且整份文档深拷贝', () => {
  const document = documentWith(brepObject())
  const text = serializeArchDocument(document)
  const parsed = parseArchDocument(JSON.parse(text))
  assert.equal(parsed.ok, true, parsed.ok ? '' : JSON.stringify(parsed.issues))
  if (!parsed.ok) return
  assert.deepEqual(
    JSON.parse(JSON.stringify(parsed.document)),
    JSON.parse(JSON.stringify(document)),
  )
  const cloned = cloneArchDocument(document)
  assert.notEqual(cloned.objects[0], document.objects[0])
})

test('畸形 brep 输入不抛异常', () => {
  for (const brep of [null, 42, 'x', [], {}, { surfaces: [{}] }]) {
    const object = {
      ...brepObject(),
      brep,
    } as unknown as GeoBrepDef
    assert.doesNotThrow(() => validateArchDocument(documentWith(object)))
    assert.ok(validateArchDocument(documentWith(object)).some((issue) => issue.code === 'geo-brep-invalid'))
  }
})

// 让 ts 知道 GeoObjectId 用于 id 文档约定（与其它测试同风格）。
const _id: GeoObjectId = 'sf-1'
void _id
