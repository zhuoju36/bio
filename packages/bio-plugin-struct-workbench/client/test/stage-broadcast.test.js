/**
 * 施工阶段幽灵的**数据来源**测试：工作台 store 在阶段/文档变化时把
 * "未激活构件 id"广播给视口。
 *
 * 为什么钉住广播而不是视口的绘制：视口的半透明/虚线画法已有实现
 * （`store.inactiveMemberIds` → `viewport` 的 ghost 分支），缺的只是"谁来填
 * 这个数组"。这条链路是工作台 store → 窗口事件 → 视口 store，本文件测前半段。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { STAGE_INACTIVE_EVENT, createWorkbenchStore } from '../store.js'
import { sampleDocument } from './fixtures.js'

function stagedDocument() {
  return sampleDocument({
    documentStages: [
      { id: 70, name: '一层施工', activates: [1, 2] },
      { id: 71, name: '二层施工', activates: [3] },
      { id: 72, name: '楼面', activates: [4] },
    ],
  })
}

/** 安装一个只记录 dispatch 的假 window；返回收集器与还原函数。 */
function installFakeWindow() {
  const events = []
  const previous = globalThis.window
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  return {
    events,
    restore() {
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    },
  }
}

test('切换当前阶段：广播后续阶段构件的未激活集合', () => {
  const fake = installFakeWindow()
  try {
    const store = createWorkbenchStore()
    store.setDocument(stagedDocument())
    fake.events.length = 0 // 清掉 setDocument 的"全部激活"广播

    store.setCurrentStage(70)
    const broadcast = fake.events.at(-1)
    assert.equal(broadcast.type, STAGE_INACTIVE_EVENT)
    assert.equal(broadcast.detail.stageId, 70)
    assert.deepEqual(broadcast.detail.inactiveMemberIds, [3, 4])

    // 再切到阶段 2：幽灵只剩构件 4。
    store.setCurrentStage(71)
    assert.deepEqual(fake.events.at(-1).detail.inactiveMemberIds, [4])

    // 回到"全部阶段"：空集合 = 全部激活。
    store.setCurrentStage(null)
    assert.deepEqual(fake.events.at(-1).detail.inactiveMemberIds, [])
  } finally {
    fake.restore()
  }
})

test('同一阶段重复设置不重复广播；换文档后重新广播', () => {
  const fake = installFakeWindow()
  try {
    const store = createWorkbenchStore()
    store.setDocument(stagedDocument())
    store.setCurrentStage(70)
    const count = fake.events.length

    store.setCurrentStage(70)
    assert.equal(fake.events.length, count, '同值不应重复广播')

    // 换文档（不同 guid / nextId）→ 必须重算，即使阶段 id 相同。
    store.setDocument({ ...stagedDocument(), guid: 'another-guid' })
    assert.ok(fake.events.length > count)
    assert.deepEqual(fake.events.at(-1).detail.inactiveMemberIds, [3, 4])
  } finally {
    fake.restore()
  }
})