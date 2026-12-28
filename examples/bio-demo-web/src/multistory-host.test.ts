import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  multistoryHistoryLabel,
  multistoryLockedError,
  multistoryToolHistoryLabel,
} from './multistory-host.ts'

test('模型锁：多高层写操作返回 422 model-locked 错误体（路由与工具共用）', () => {
  const error = multistoryLockedError()
  assert.equal(error.code, 'model-locked')
  assert.equal(error.field, 'model')
  assert.match(error.message, /解锁/)
  assert.match(error.message, /指定楼层|自动划层/)
})

test('撤销标签：客户端 historyLabel 优先；否则按 action / 工具名给出稳定中文标签', () => {
  assert.equal(
    multistoryHistoryLabel({ action: 'set', historyLabel: '取消楼层指定' }),
    '取消楼层指定',
  )
  assert.equal(multistoryHistoryLabel({ action: 'set', assignments: [] }), '指定楼层')
  assert.equal(multistoryHistoryLabel({ action: 'propose', dryRun: true }), '自动划层')
  assert.equal(multistoryHistoryLabel(null), '编辑楼层')
  assert.equal(multistoryHistoryLabel([]), '编辑楼层')
  assert.equal(multistoryHistoryLabel({ action: 'propose', historyLabel: '  ' }), '自动划层')
  assert.equal(multistoryToolHistoryLabel('struct.propose_storeys'), '自动划层')
  assert.equal(multistoryToolHistoryLabel('struct.set_storey_groups'), '指定楼层')
})
