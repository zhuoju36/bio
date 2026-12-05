/**
 * 中性 B-Rep：3dm sidecar JSON 往返、校验错误、文档序列化。
 *
 * 夹具来自 geom-rs 的 golden fixture（同一个 1.73 GiB 文件的同一 Brep），
 * 分别有 `--breps-topology`（完整拓扑）与旧 faces-only 两行，覆盖两条导入路径。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  brepBounds,
  brepCounts,
  brepFromThreeDmRecord,
  brepToThreeDmRecord,
  parseBrepDocument,
  serializeBrepDocument,
  validateBrep,
} from './index.ts'
import type {
  BioGeomBrep,
  BioGeomCurve,
  BioGeomEdge,
  BioGeomSurface,
  BioGeomTrim,
} from './index.ts'

function fixture(name: string): unknown {
  const url = new URL(`../test/fixtures/${name}`, import.meta.url)
  return JSON.parse(readFileSync(url, 'utf8')) as unknown
}

function importFixture(name: string): BioGeomBrep {
  const result = brepFromThreeDmRecord(fixture(name))
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('unreachable')
  return result.brep
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

test('topology 行导入完整拓扑（edges/vertices/shells/flags）', () => {
  const brep = importFixture('brep-topology.json')
  assert.deepEqual(brepCounts(brep), {
    surfaces: 10,
    curves: 72,
    trims: 48,
    loops: 10,
    faces: 10,
    edges: 24,
    vertices: 16,
    shells: 1,
  })
  assert.equal(brep.flags.topologyComplete, true)
  assert.equal(brep.flags.closed, true)
  assert.equal(brep.flags.solid, true)
  assert.equal(brep.flags.periodicU, false)
  assert.equal(brep.flags.periodicV, false)
  assert.deepEqual(validateBrep(brep), [])

  const bounds = brepBounds(brep)
  assert.ok(bounds !== undefined)
  assert.ok(bounds.max[0] > bounds.min[0] && bounds.max[1] > bounds.min[1] && bounds.max[2] > bounds.min[2])
})

test('faces-only 行导入保持旧语义（edges/vertices 为空、topologyComplete=false）', () => {
  const brep = importFixture('brep-faces-only.json')
  assert.equal(brep.flags.topologyComplete, false)
  assert.equal(brep.edges.length, 0)
  assert.equal(brep.vertices.length, 0)
  assert.equal(brep.shells.length, 0)
  assert.equal(brep.faces.length, 10)
  assert.deepEqual(validateBrep(brep), [])
})

test('topology 行：中性 Brep → 3dm 行 → 中性 Brep 往返相等', () => {
  const imported = importFixture('brep-topology.json')
  const exported = brepToThreeDmRecord(imported)
  assert.equal(exported.ok, true, exported.ok ? '' : JSON.stringify(exported.issues))
  if (!exported.ok) return

  const roundtrip = brepFromThreeDmRecord(exported.value)
  assert.equal(roundtrip.ok, true, roundtrip.ok ? '' : JSON.stringify(roundtrip.issues))
  if (!roundtrip.ok) return
  assert.deepEqual(clone(roundtrip.brep), clone(imported))
})

test('faces-only 行：中性 Brep → 3dm 行 → 中性 Brep 往返相等', () => {
  const imported = importFixture('brep-faces-only.json')
  const exported = brepToThreeDmRecord(imported)
  assert.equal(exported.ok, true, exported.ok ? '' : JSON.stringify(exported.issues))
  if (!exported.ok) return
  const roundtrip = brepFromThreeDmRecord(exported.value)
  assert.equal(roundtrip.ok, true, roundtrip.ok ? '' : JSON.stringify(roundtrip.issues))
  if (!roundtrip.ok) return
  assert.deepEqual(clone(roundtrip.brep), clone(imported))
})

test('3dm 行里的 warnings 原样保留', () => {
  const line = fixture('brep-topology.json') as Record<string, unknown>
  line['warnings'] = ['face[3] 已跳过：不支持']
  const result = brepFromThreeDmRecord(line)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.warnings, ['face[3] 已跳过：不支持'])
})

test('文档序列化/解析往返，且 JSON 可再次导入', () => {
  const brep = importFixture('brep-topology.json')
  const text = serializeBrepDocument(brep)
  const parsed = parseBrepDocument(JSON.parse(text))
  assert.equal(parsed.ok, true, parsed.ok ? '' : JSON.stringify(parsed.issues))
  if (!parsed.ok) return
  assert.deepEqual(clone(parsed.document.brep), clone(brep))

  // 文档 JSON 也能被 3dm sidecar 写回路径识别（format=bio-geom）。
  const value = JSON.parse(text) as Record<string, unknown>
  assert.equal(value['format'], 'bio-geom')
  assert.equal(value['version'], 1)
})

test('校验错误带路径与错误码（索引越界 / trim 不一致 / 结点数 / 容差 / 权重）', () => {
  const base = importFixture('brep-topology.json')

  const badEdge = clone(base) as unknown as { edges: BioGeomEdge[] }
  const firstEdge = badEdge.edges[0]
  assert.ok(firstEdge !== undefined)
  badEdge.edges[0] = { ...firstEdge, curve: 999 }
  assert.ok(validateBrep(badEdge).some((issue) => issue.code === 'index.out-of-range'))

  const mismatch = clone(base) as unknown as { trims: BioGeomTrim[]; edges: BioGeomEdge[] }
  const firstTrim = mismatch.trims[0]
  assert.ok(firstTrim !== undefined)
  mismatch.trims[0] = { ...firstTrim, edge: 1, curve3d: mismatch.edges[0]?.curve ?? 0 }
  assert.ok(validateBrep(mismatch).some((issue) => issue.code === 'trim.edge-curve-mismatch'))

  const badKnots = clone(base) as unknown as { curves: BioGeomCurve[] }
  const firstCurve = badKnots.curves[0]
  assert.ok(firstCurve !== undefined && firstCurve.kind === 'nurbs')
  badKnots.curves[0] = { ...firstCurve, knots: [] } as unknown as BioGeomCurve
  assert.ok(validateBrep(badKnots).some((issue) => issue.code === 'nurbs.knot-count'))

  const badTolerance = clone(base) as unknown as { tolerance: number }
  badTolerance.tolerance = 0
  assert.ok(validateBrep(badTolerance).some((issue) => issue.code === 'tolerance.non-positive'))

  const badWeights = clone(base) as unknown as { surfaces: BioGeomSurface[] }
  const surface = badWeights.surfaces[0]
  assert.equal(surface?.kind, 'nurbs')
  if (surface?.kind === 'nurbs') {
    badWeights.surfaces[0] = {
      ...surface,
      rational: true,
      weights: surface.controlPoints.map((row) => row.map(() => 0)),
    }
  }
  assert.ok(validateBrep(badWeights).some((issue) => issue.code === 'nurbs.weights'))
})

test('校验器对畸形输入不抛异常', () => {
  for (const value of [
    undefined,
    null,
    42,
    'x',
    [],
    {},
    { surfaces: 'x', curves: null, faces: [null] },
    { surfaces: [{}], curves: [], trims: [{}], loops: [{ trims: ['x'] }], faces: [{}] },
  ]) {
    assert.doesNotThrow(() => validateBrep(value))
    assert.ok(validateBrep(value).length > 0)
  }
})

test('brepToThreeDmRecord 拒绝不完整拓扑（edges 存在但 topologyComplete=false）', () => {
  const brep = importFixture('brep-topology.json')
  const broken: BioGeomBrep = {
    ...clone(brep),
    flags: { ...brep.flags, topologyComplete: false },
  }
  const result = brepToThreeDmRecord(broken)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.issues[0]?.code, 'brep.unsupported-topology')
})

test('空 Brep 不能写回', () => {
  const result = brepToThreeDmRecord({
    surfaces: [],
    curves: [],
    trims: [],
    loops: [],
    faces: [],
    edges: [],
    vertices: [],
    shells: [],
    tolerance: 1e-6,
    flags: { solid: false, closed: false, topologyComplete: true },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.issues[0]?.code, 'brep.no-faces')
})
