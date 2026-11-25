/**
 * `POST /api/struct/results/clear` 的测试（清空全部求解结果）。
 *
 * 钉住的决策点：
 *
 *  1. 有结果时返回**实际删除的已完成工况结果条数**（客户端用它在提示里报数）；
 *  2. 没有结果时 `{ ok: true, cleared: 0 }`——幂等，不报错（用户点两次解锁，
 *     或结果已被单条删除清空，都不该得到一条错误提示）；
 *  3. 未打开文档是可操作错误（`document-missing`），不是 0——那时候客户端拿不到
 *     快照，也不该走到这里；把它混成"没有结果"会让真正的原因消失；
 *  4. 服务实现返回畸形计数时折成 0，不把 NaN/null 写进响应。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clearResultsRequest } from './clear-results.ts'

interface FakeService {
  readonly calls: number
  clearResults(): number
}

/** 只实现 `clearResults` 的替身：本端点不该碰别的服务方法。 */
function fakeService(
  behaviour: number | (() => number),
): FakeService {
  const service: FakeService = {
    calls: 0,
    clearResults(): number {
      service.calls += 1
      return typeof behaviour === 'function' ? behaviour() : behaviour
    },
  }
  return service
}

test('清空结果：有结果 → 返回实际删除的工况结果条数', () => {
  const service = fakeService(2)
  const result = clearResultsRequest(service)
  assert.deepEqual(result, { ok: true, cleared: 2 })
  assert.equal(service.calls, 1)
})

test('清空结果：没有结果 → cleared 0（幂等，不报错）', () => {
  const service = fakeService(0)
  assert.deepEqual(clearResultsRequest(service), { ok: true, cleared: 0 })
  // 连点两次：第二次仍然是成功 + 0，不变成错误。
  assert.deepEqual(clearResultsRequest(service), { ok: true, cleared: 0 })
  assert.equal(service.calls, 2)
})

test('清空结果：未打开文档 → 可操作的 document-missing', () => {
  const service = fakeService(() => {
    throw new Error('还没有打开文档：请先调用 open(document) 打开一份 ProjectDocument。')
  })
  const result = clearResultsRequest(service)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'document-missing')
  assert.equal(result.error.field, 'document')
  assert.match(result.error.message, /还没有打开文档/)
})

test('清空结果：其余服务错误原样透出，不伪装成幂等成功', () => {
  const service = fakeService(() => {
    throw new Error('正在计算（已 120 ms），请等它结束')
  })
  const result = clearResultsRequest(service)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'clear-results-failed')
  assert.equal(result.error.field, 'result')
  assert.match(result.error.message, /正在计算/)
})

test('清空结果：服务返回畸形计数 → 折成 0，不写 NaN/null', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 2.7]) {
    const result = clearResultsRequest(fakeService(bad))
    assert.equal(result.ok, true)
    if (!result.ok) continue
    assert.equal(Number.isFinite(result.cleared), true, `cleared 必须有限：${String(bad)}`)
    assert.equal(Number.isInteger(result.cleared), true)
    assert.ok(result.cleared >= 0)
  }
})
