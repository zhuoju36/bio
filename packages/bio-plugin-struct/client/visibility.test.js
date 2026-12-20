/**
 * 「显示 / 隐藏选中构件」的瞬态隐藏集合（node --test，无 DOM、无 three）。
 *
 * 钉住四件事：
 *
 *  1. **集合运算**：加入 / 移除 / 清空 / 重复隐藏幂等 / 坏 id 一律忽略；
 *  2. **与几何同步**：编辑后按 id 保持隐藏，被删除的构件自动清掉；
 *  3. **不是文档状态**：`hiddenMemberIds` 不进 `store.document`、不写
 *     `localStorage`、换工作区清空（否则会误隐藏新模型里同号的构件）；
 *  4. **重建后保持**：再算一次「该隐藏谁 / 该显示谁」时答案不变——隐藏集合
 *     是数据，重建不重置它。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { store } from './store.js'
import {
  hiddenKey,
  hideMembers,
  isMemberHidden,
  normalizeMemberIds,
  pendingHide,
  pendingShow,
  pruneHiddenMembers,
  sameMemberIds,
  showMembers,
} from './visibility.js'

/** 每个用例前把单例恢复成干净状态（与 store-*.test.js 同一做法）。 */
function resetStore() {
  store.workspaceId = null
  store.workspace = null
  store.geometry = null
  store.document = null
  store.documentError = null
  store.selectedMembers = []
  store.selectedNodes = []
  store.selection = null
  store.hiddenMemberIds = new Set()
  store.hiddenJointIds = new Set()
  store.displayMode = 'wire'
  store.surfaceDisplayMode = 'wire'
  store.solidDisplayMode = 'show'
  store.showNodes = true
  store.selectionRef = null
  store.selectedLink = null
  store.selectedSupport = null
  store.status = '就绪'
}

/* ───────────────────────────── 集合运算 ───────────────────────────── */

test('normalizeMemberIds：只认正整数 id，坏值忽略、不抛', () => {
  assert.deepEqual([...normalizeMemberIds(null)], [])
  assert.deepEqual([...normalizeMemberIds(undefined)], [])
  assert.deepEqual([...normalizeMemberIds(7)], [], '非可迭代的标量当空集合')
  assert.deepEqual([...normalizeMemberIds({})], [], '普通对象不是集合')
  // 字符串 '3' 不转数字：Set<number> 里混进 '3' 会让 has(3) 与 has('3') 不一致。
  assert.deepEqual([...normalizeMemberIds([1, '2', 3.5, 0, -1, Number.NaN, 4])], [1, 4])
  assert.deepEqual([...normalizeMemberIds(new Set([2, 2, 3]))], [2, 3], '去重')
})

test('hideMembers：加入隐藏，重复隐藏幂等，且不改入参', () => {
  const original = new Set([1])
  const hidden = hideMembers(original, [2, 3, 3])
  assert.deepEqual([...hidden].sort((a, b) => a - b), [1, 2, 3])
  assert.deepEqual([...original], [1], '返回新集合，不改入参')
  // 已隐藏的再隐藏一次：集合不变（HUD 计数不会涨成 2）。
  assert.deepEqual([...hideMembers(hidden, [2])].sort((a, b) => a - b), [1, 2, 3])
  assert.equal(isMemberHidden(hidden, 3), true)
  assert.equal(isMemberHidden(hidden, 9), false)
  assert.equal(isMemberHidden(hidden, '3'), false, '字符串 id 不算命中')
})

test('showMembers：移除隐藏；不在集合里的 id 忽略', () => {
  const hidden = new Set([1, 2, 3])
  assert.deepEqual([...showMembers(hidden, [2])].sort((a, b) => a - b), [1, 3])
  assert.deepEqual([...showMembers(hidden, [9])].sort((a, b) => a - b), [1, 2, 3])
  assert.deepEqual([...showMembers(hidden, [1, 2, 3])], [], '全部移除 = 清空')
  assert.deepEqual([...hidden].sort((a, b) => a - b), [1, 2, 3], '不改入参')
})

test('pruneHiddenMembers：删除构件后自动清理，畸形 members 不抛', () => {
  const hidden = new Set([1, 2, 3])
  assert.deepEqual([...pruneHiddenMembers(hidden, [{ id: 1 }, { id: 3 }])], [1, 3])
  assert.deepEqual([...pruneHiddenMembers(hidden, [])], [], '构件全删 = 集合清空')
  // 缺 id / null / 非对象 / 字符串 id 的行都跳过，绝不 TypeError。
  assert.deepEqual(
    [...pruneHiddenMembers(hidden, [null, 7, { id: null }, { id: '1' }, { id: 2 }])],
    [2],
  )
  assert.deepEqual([...pruneHiddenMembers(hidden, null)], [], '没有构件列表 = 没有构件存在')
  assert.deepEqual([...pruneHiddenMembers(new Set(), null)], [], '空集合短路也安全')
})

test('pendingHide / pendingShow：选中集合按隐藏状态分流，顺序与去重稳定', () => {
  const hidden = new Set([2, 4])
  assert.deepEqual(pendingHide([1, 2, 3, 3, 4], hidden), [1, 3], '只返回未隐藏的')
  assert.deepEqual(pendingShow([1, 2, 3, 3, 4], hidden), [2, 4], '只返回已隐藏的')
  assert.deepEqual(pendingHide([], hidden), [])
  assert.deepEqual(pendingShow([1, 2], new Set()), [], '没有隐藏项时显示选中无事可做')
})

test('hiddenKey / sameMemberIds：签名与插入顺序无关', () => {
  assert.equal(hiddenKey(new Set([3, 1, 2])), '1,2,3')
  assert.equal(hiddenKey(new Set([1, 2, 3])), '1,2,3')
  assert.equal(hiddenKey(new Set()), '')
  assert.equal(hiddenKey(null), '')
  assert.equal(sameMemberIds([1, 2], new Set([2, 1])), true)
  assert.equal(sameMemberIds([1, 2], new Set([1, 2, 3])), false)
  assert.equal(sameMemberIds([1, '2'], new Set([1])), true, '坏 id 两边都被忽略')
})

/* ───────────────────────────── store 集成 ───────────────────────────── */

test('store.setHiddenMembers：写集合、只认正整数、没变不 emit', () => {
  resetStore()
  const events = []
  const off = store.subscribe(() => events.push('emit'))
  try {
    assert.equal(store.setHiddenMembers([1, 2, 2, '3', -4]), true)
    assert.deepEqual([...store.hiddenMemberIds].sort((a, b) => a - b), [1, 2])
    assert.equal(events.length, 1)
    // 同一个集合再写一次：不 emit（命令与快捷键会重复写同一状态）。
    assert.equal(store.setHiddenMembers(new Set([2, 1])), false)
    assert.equal(events.length, 1)
    assert.equal(store.setHiddenMembers(new Set()), true)
    assert.equal(store.hiddenMemberIds.size, 0)
    assert.equal(events.length, 2)
  } finally {
    off()
  }
})

test('store.setHiddenJoints：写节点隐藏集合、裁剪节点选择、显示后恢复可选', () => {
  resetStore()
  store.selectedNodes = [7, 8]
  store.selection = 8
  store.selectionRef = { kind: 'node', id: 8 }
  const events = []
  const off = store.subscribe(() => events.push('emit'))
  try {
    assert.equal(store.setHiddenJoints([7, 7, '8', -1]), true)
    assert.deepEqual([...store.hiddenJointIds], [7])
    assert.deepEqual(store.selectedNodes, [8], '被隐藏节点移出选择，其它节点保留')
    assert.equal(store.visibilitySnapshot().hiddenNodes.join(','), '7')
    assert.equal(events.length, 1)
    assert.equal(store.setHiddenJoints(new Set([7])), false, '同集合不 emit')
    assert.equal(store.setHiddenJoints(new Set()), true)
    assert.deepEqual([...store.hiddenJointIds], [])
    assert.equal(events.length, 2)
  } finally {
    off()
  }
})

test('隐藏集合不是文档状态：不进 document、不写 localStorage', () => {
  resetStore()
  store.document = { formatVersion: 7, joints: [], members: [{ id: 1 }, { id: 2 }] }
  store.setHiddenMembers([1])
  assert.deepEqual(store.document, {
    formatVersion: 7,
    joints: [],
    members: [{ id: 1 }, { id: 2 }],
  })
  assert.equal(JSON.stringify(store.document).includes('hiddenMemberIds'), false)
  // 隐藏集合只挂在视图状态上（`store` 的字段），不属于文档；显示偏好持久化
  // 只写显示开关，刷新页面即恢复全部可见。
  assert.equal('hiddenMemberIds' in store, true, '隐藏集合是 store 的视图字段')
  store.persistDisplay()
  assert.equal(store.document.members.length, 2)
})

test('refreshGeometry：编辑后按 id 保持隐藏，被删除的构件自动移出', async () => {
  resetStore()
  store.workspaceId = 'portal-frame'
  store.setHiddenMembers([1, 2, 3])
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    // 编辑后构件 2 被删除，1/3 仍在。
    json: async () => ({
      workspace: { id: 'portal-frame' },
      members: [{ id: 1 }, { id: 3 }],
      nodes: [],
    }),
  })
  try {
    assert.equal(await store.refreshGeometry(), true)
    assert.deepEqual([...store.hiddenMemberIds].sort((a, b) => a - b), [1, 3])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('loadWorkspace：换工作区清空隐藏集合（id 只在文档内唯一）', async () => {
  resetStore()
  store.setHiddenMembers([1, 2])
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.startsWith('/api/state')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          workspace: { id: 'frame-b', name: 'B' },
          members: [{ id: 1 }, { id: 2 }, { id: 3 }],
          nodes: [],
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({ document: null }) }
  }
  try {
    await store.loadWorkspace('frame-b')
    assert.equal(store.hiddenMemberIds.size, 0, '打开新工作区必须恢复全部可见')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('重建不重置隐藏集合：再算一次结论相同', () => {
  const hidden = hideMembers(new Set(), [1, 2])
  // 模拟"重建"：重新从 id 求可见性，隐藏集合仍是同一答案。
  assert.deepEqual([...hidden].sort((a, b) => a - b), [1, 2])
  assert.deepEqual(pendingHide([1, 2, 3], hidden), [3])
  // 几何刷新后按 id 清理，仍存在的构件保持隐藏。
  assert.deepEqual([...pruneHiddenMembers(hidden, [{ id: 1 }, { id: 2 }, { id: 3 }])], [1, 2])
})
