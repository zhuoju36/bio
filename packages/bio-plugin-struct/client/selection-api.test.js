/**
 * 「当前选择」只读 API（P333）的单测。
 *
 * 钉住：只暴露构件 id 的只读快照、坏数据收敛、注销只删自己的键。
 * 这是专业插件「当前选中构件」筛选的唯一跨包来源，不能拿 store 给出去。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createStructSelectionApi, installStructSelectionApi } from './selection-api.js'

test('选择 API：返回正整数构件 id 的新数组，过滤 NaN/0/负值/重复', () => {
  const store = { selectedMembers: [true && 3, '2', 2, 0, -1, Number.NaN, 3.5, 7] }
  const api = createStructSelectionApi({ store })
  assert.deepEqual(api.members(), [3, 2, 7])
  const first = api.members()
  first.push(99)
  assert.deepEqual(api.members(), [3, 2, 7], '每次返回新数组，调用方改不到 store')
})

test('选择 API：没有选择/坏 store 时返回空数组（不抛）', () => {
  assert.deepEqual(createStructSelectionApi({}).members(), [])
  assert.deepEqual(createStructSelectionApi({ store: null }).members(), [])
  const throwing = {
    get selectedMembers() {
      throw new Error('boom')
    },
  }
  assert.deepEqual(createStructSelectionApi({ store: throwing }).members(), [])
  assert.deepEqual(createStructSelectionApi({ store: { selectedMembers: 'bad' } }).members(), [])
})

test('挂载/注销：只删自己的键，不覆盖别人后来挂的同名 API', () => {
  const facade = {}
  const selectionApi = createStructSelectionApi({ store: { selectedMembers: [1] } })
  const uninstall = installStructSelectionApi(facade, selectionApi)
  assert.equal(facade.structSelection, selectionApi)
  assert.deepEqual(facade.structSelection.members(), [1])

  const other = createStructSelectionApi({ store: { selectedMembers: [2] } })
  facade.structSelection = other
  uninstall()
  assert.equal(facade.structSelection, other, '键已被别人接管时不删除')
})
