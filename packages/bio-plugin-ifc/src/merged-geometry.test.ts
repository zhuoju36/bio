import assert from 'node:assert/strict'
import test from 'node:test'

import type { IfcMeshChunk, IfcSession, IfcSummary } from '@building-in-one/bio-ifc'

import { MergedGeometrySession } from './merged-geometry.ts'

function chunk(elementId: number): IfcMeshChunk {
  return {
    elementId: String(elementId),
    positions: new Float32Array([elementId, 0, 0, elementId, 1, 0, elementId, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  }
}

/** 只实现合并会话真正委托的部分；其它方法用不到（类型上用 unknown 逃逸）。 */
function fakeBase(overrides: Partial<IfcSession> = {}): IfcSession {
  const base = {
    summary: (): IfcSummary => ({ schema: 'IFC4', units: { length: 'm' }, storeys: [], elementCount: 0 }),
    tree: () => ({ id: '1', kind: 'project', children: [] }),
    elements: () => [],
    element: () => undefined,
    properties: () => [],
    geometry: () => [],
    geometryStatus: () => ({ ready: false, cached: 0, complete: false }),
    streamGeometry: async function* () {},
    primeProperties: () => {},
    diagnostics: () => [],
    close: () => {},
    ...overrides,
  }
  return base as unknown as IfcSession
}

test('合并顺序：跨分区到货顺序不影响结果，按（产品序号，chunk 序号）归并', () => {
  const session = new MergedGeometrySession(fakeBase(), 2)
  // 分区内必须按 order 升序交付（契约）：p0 拥有偶数序号 0/2，p1 拥有 3。
  session.markStarted(1, { source: 'aux' })
  session.push(1, 3, 0, chunk(3))
  session.markStarted(0, { source: 'main' })
  session.push(0, 0, 0, chunk(0))
  // 此时 p0 还有 order 2 在排队，p1 未 done：只能安全合并 order 0。
  assert.deepEqual(session.geometry().map((item) => item.elementId), ['0'])
  session.push(0, 2, 0, chunk(2))
  assert.deepEqual(
    session.geometry().map((item) => item.elementId),
    ['0', '2'],
    'p0 排空后合并出 0、2',
  )
  assert.equal(session.complete, false, 'p1 未 done 时不算完成')
  session.markDone(0)
  assert.deepEqual(session.geometry().map((item) => item.elementId), ['0', '2', '3'])
  session.markDone(1)
  assert.equal(session.complete, true)
})

test('同一产品的多个 chunk 按 chunkIndex 排；重做流的重复交付被丢弃', () => {
  // 用单分区把"重做"语义隔离出来：唯一的分区交付完再从头重做。
  const session = new MergedGeometrySession(fakeBase(), 1)
  session.markStarted(0, { source: 'main' })
  session.push(0, 5, 0, chunk(50))
  session.push(0, 5, 1, chunk(51))
  assert.deepEqual(session.geometry().map((item) => item.elementId), ['50', '51'])
  assert.equal(session.mergedCount, 2)

  // 崩了重做：从头再交付同样的键，全部去重。
  session.restart(0, 'fallback')
  session.push(0, 5, 0, chunk(50))
  session.push(0, 5, 1, chunk(51))
  assert.equal(session.mergedCount, 2, '已合并过的键不再重复合并')
  session.markDone(0)
  assert.equal(session.complete, true)
})

test('geometry() 分页切片与 geometryStatus 的 cached/complete 同源', () => {
  const session = new MergedGeometrySession(fakeBase(), 1)
  session.markStarted(0, { source: 'main' })
  for (let order = 0; order < 5; order += 1) session.push(0, order, 0, chunk(order))
  assert.deepEqual(session.geometry(1, 2).map((item) => item.elementId), ['1', '2'])
  assert.equal(session.geometry(4).length, 1)
  assert.equal(session.geometry(99).length, 0)

  const status = session.geometryStatus()
  assert.equal(status.cached, 5)
  assert.equal(status.complete, false, '分区未 done 前 complete 为 false')
  session.markDone(0)
  const done = session.geometryStatus()
  assert.equal(done.complete, true)
  assert.equal(done.cached, 5)
})

test('诊断：主会话与分区诊断按 code+message 去重合并', () => {
  const shared = { code: 'x', message: '重复', severity: 'warning' as const }
  const session = new MergedGeometrySession(
    fakeBase({ diagnostics: () => [shared, { code: 'base', message: '主会话', severity: 'warning' }] }),
    1,
  )
  session.addDiagnostics([shared, { code: 'aux', message: '辅助', severity: 'error' }])
  session.addDiagnostics([{ code: 'aux', message: '辅助', severity: 'error' }])
  const codes = session.diagnostics().map((item) => item.code)
  assert.deepEqual(codes, ['x', 'base', 'aux'], '重复的同 code+message 只保留一次')
})

test('close 幂等并委托主会话；关闭后读几何抛 session-closed', () => {
  let closed = 0
  const session = new MergedGeometrySession(fakeBase({ close: () => { closed += 1 } }), 1)
  session.close()
  session.close()
  assert.equal(closed, 1, 'close 只委托一次')
  assert.throws(() => session.geometry(), /session-closed|已关闭|closed/i)
})
