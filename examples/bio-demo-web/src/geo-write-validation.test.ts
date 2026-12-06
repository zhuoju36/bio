/**
 * P2 服务端写校验优化（性能 + 失败语义）的回归测试。
 *
 * 1.73 GiB 场景的写热点不在 delta 体积，而在 `GeoStore.#commit` 的全量校验：
 *  - NURBS 极点重复检查是 O(p²)（一条 1315 极点曲线 ~0.9 M 次距离计算）；
 *  - 未改对象每次写都重新解析 6.7 万极点；
 *  - 响应构造/撤销快照整份深拷贝 5.5 MB 文档。
 *
 * 优化后仍必须保持**失败语义**：非法 patch 整批回滚、错误码/路径不变。
 * 这里用一份 3,000 条 NURBS 曲线（2.4 万极点）的文档卡住两类回归：
 *  - 单次 update p50 不应回到 O(全量校验) 的量级；
 *  - 非法极点（重复）仍被拒绝且零写入。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { GeoStore } from '@building-in-one/bio-geo-model'
import type { ArchDocument, GeoNurbsCurveDef, Vec3 } from '@building-in-one/bio-geo'

import { createGeoService } from './geo-api.ts'

const tempDirs: string[] = []
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

/** 一条开放 clamped 的 1 次 NURBS（点数可变；与真实 3dm 导入的直线/折线同构）。 */
function makeCurve(index: number, poleCount = 8): GeoNurbsCurveDef {
  const controlPoints: Vec3[] = []
  for (let pole = 0; pole < poleCount; pole += 1) {
    controlPoints.push([index * 0.1, pole * 0.5, Math.sin(pole) * 0.1] as Vec3)
  }
  const knots: number[] = [0]
  const multiplicities: number[] = [2]
  for (let knot = 1; knot < poleCount - 1; knot += 1) {
    knots.push(knot)
    multiplicities.push(1)
  }
  knots.push(poleCount - 1)
  multiplicities.push(2)
  return {
    kind: 'nurbs-curve',
    id: `cv-${index + 1}`,
    layerId: 'ly-1',
    degree: 1,
    controlPoints,
    knots,
    multiplicities,
    periodic: false,
  }
}

function makeDocument(count = 3000): ArchDocument {
  const objects = Array.from({ length: count }, (_, index) => makeCurve(index))
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: count,
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: 1,
    },
    objects,
  }
}

function movedPoles(curve: GeoNurbsCurveDef, delta: number): Vec3[] {
  return curve.controlPoints.map((pole, index) =>
    index === 0 ? ([pole[0] + delta, pole[1], pole[2]] as Vec3) : pole,
  )
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0
}

const document = makeDocument()

test('写校验：单点 update p50 与文档规模脱钩（只校验变化对象）', () => {
  const store = new GeoStore(document)
  const times: number[] = []
  for (let index = 0; index < 20; index += 1) {
    const target = store.document.objects[0] as GeoNurbsCurveDef
    const started = performance.now()
    store.updateObjects([{ id: 'cv-1', patch: { controlPoints: movedPoles(target, 0.001 + index * 0.001) } }])
    times.push(performance.now() - started)
  }
  const p50 = percentile(times, 0.5)
  // 修复前 6,700 对象 p50 ~490 ms；这里 3,000 条曲线（2.4 万极点）目标 <100 ms。
  assert.ok(p50 < 100, `单点 update p50 应 <100 ms，实际 ${p50.toFixed(1)} ms`)
})

test('写校验：delta 响应仍 <1 KB，p50 <100 ms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2-geo-write-'))
  tempDirs.push(dir)
  const service = createGeoService({ dataDir: dir })
  assert.equal(service.importParsedDocument(document).status, 200)
  const times: number[] = []
  let last = service.update({ id: 'cv-2', patch: { style: { name: '改名' } } }, { delta: true })
  for (let index = 0; index < 20; index += 1) {
    last = service.update({ id: 'cv-2', patch: { style: { name: `改名 ${index}` } } }, { delta: true })
    times.push(0)
  }
  // 上面一轮没有量时间；重新跑一轮带计时。
  times.length = 0
  for (let index = 0; index < 20; index += 1) {
    const started = performance.now()
    last = service.update({ id: 'cv-2', patch: { style: { name: `改名 ${index}` } } }, { delta: true })
    times.push(performance.now() - started)
  }
  assert.equal(last.status, 200)
  assert.equal(last.body['document'], undefined, 'delta 响应不能带整份 document')
  const bytes = Buffer.byteLength(JSON.stringify(last.body), 'utf8')
  assert.ok(bytes < 1024, `delta 响应应 <1 KB，实际 ${bytes} B`)
  const p50 = percentile(times, 0.5)
  assert.ok(p50 < 100, `单次写（含 delta diff/响应）p50 应 <100 ms，实际 ${p50.toFixed(1)} ms`)
})

test('写校验：非法极点仍整批回滚，错误码/路径不变', () => {
  const store = new GeoStore(document)
  const before = store.document
  const depthBefore = store.history.depth
  const duplicate = makeCurve(0).controlPoints.map(() => [0, 0, 0] as Vec3)
  assert.throws(
    () => store.updateObjects([{ id: 'cv-1', patch: { controlPoints: duplicate } }]),
    (error: unknown) => {
      const value = error as { code?: string; issues?: { path?: string; message?: string }[] }
      assert.equal(value.code, 'geo-invalid-document')
      const issue = value.issues?.[0]
      assert.ok(issue?.message?.includes('重复'), `错误信息应说清极点重复：${issue?.message}`)
      assert.equal(issue?.path, 'objects[0].controlPoints[1]', '错误路径必须指向重复的极点')
      return true
    },
  )
  assert.equal(store.history.depth, depthBefore, '失败写入不能产生 undo')
  assert.deepEqual(store.document.objects[0], before.objects[0], '失败写入不能改文档')
})

test('写校验：变化对象是新引用才会重新校验（缓存不掩盖非法改动）', () => {
  const store = new GeoStore(document)
  // 先做一次合法写，填充“已校验对象”缓存。
  store.updateObjects([{ id: 'cv-1', patch: { style: { name: 'ok' } } }])
  // 再把同一条曲线改成重复极点：对象是新的，缓存必须 miss 并拒绝。
  const duplicate = makeCurve(0).controlPoints.map(() => [1, 1, 1] as Vec3)
  assert.throws(
    () => store.updateObjects([{ id: 'cv-1', patch: { controlPoints: duplicate } }]),
    (error: unknown) => (error as { code?: string }).code === 'geo-invalid-document',
  )
})

test('文档/历史只读：getter 深拷贝，历史快照不会被外部改动污染', () => {
  const store = new GeoStore(document)
  const snapshot = store.document
  // 故意绕过 readonly 类型，模拟“外部调用方试图原地改返回的深拷贝”。
  ;(snapshot.objects[0] as unknown as { controlPoints: Vec3[] }).controlPoints[0] = [999, 999, 999]
  const fresh = store.document.objects[0] as unknown as GeoNurbsCurveDef
  assert.notDeepEqual(fresh.controlPoints[0], [999, 999, 999])
  // 撤销/重做交换引用后，历史文档仍可读回原始坐标。
  store.updateObjects([{ id: 'cv-1', patch: { controlPoints: movedPoles(fresh, 5) } }])
  store.undo()
  const restored = store.document.objects[0] as unknown as GeoNurbsCurveDef
  const original = document.objects[0] as unknown as GeoNurbsCurveDef
  assert.deepEqual(restored.controlPoints, original.controlPoints)
})
