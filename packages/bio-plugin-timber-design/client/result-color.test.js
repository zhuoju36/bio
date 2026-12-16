import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildTimberUtilizationPayload } from './result-color.js'

const state = {
  documentGuid: 'doc-1',
  resultStale: false,
  result: {
    documentGuid: 'doc-1',
    inputHash: 'hash-1',
    members: [
      { memberId: 1, governing: { dc: 0.4, combination: 'C1', station: 1, checkId: 'a', checkLabel: 'A', provision: 'P' } },
      { memberId: 2, governing: { dc: 0.9, combination: 'C2', station: 2, checkId: 'b', checkLabel: 'B', provision: 'Q' } },
      { memberId: 3, governing: null },
    ],
    skippedMembers: [{ memberId: 4, name: 'x', reason: 'y' }],
  },
}

test('D/C 云图 payload：按构件控制 D/C，固定 0–1 色阶，跳过无 D/C 构件', () => {
  const payload = buildTimberUtilizationPayload(state)
  assert.ok(payload !== null)
  assert.equal(payload.min, 0)
  assert.equal(payload.max, 1)
  assert.equal(payload.values.get(1), 0.4)
  assert.equal(payload.values.get(2), 0.9)
  assert.equal(payload.values.has(3), false)
  assert.match(payload.legend.note, /1 根构件未参与/)
  assert.match(payload.legend.note, /最大 D\/C 0\.9000/)
})

test('D/C 云图 payload：过期/无结果返回 null，不拿旧 D/C 着色', () => {
  assert.equal(buildTimberUtilizationPayload({ ...state, resultStale: true }), null)
  assert.equal(buildTimberUtilizationPayload({ ...state, result: null }), null)
  assert.equal(buildTimberUtilizationPayload(null), null)
})
