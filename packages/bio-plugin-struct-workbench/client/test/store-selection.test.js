/**
 * 荷载选中（`store.selectLoad`）的契约。
 *
 * 它和通用 `selection` 分开：点一条荷载时构件选中要保持不变（右栏属性仍显示
 * 它作用的构件），所以这里单独钉住"写入什么、拒绝什么"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { VIEWPORT_SELECT_EVENT, createWorkbenchStore, requestViewportSelection } from '../store.js'
import { sampleDocument } from './fixtures.js'

test('selectLoad：写入规范的 {kind,patternId,loadIndex} 并通知订阅者', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })
  store.selectLoad({ patternId: 40, loadIndex: 1 })
  assert.deepEqual(store.state.loadSelection, {
    kind: 'load',
    patternId: 40,
    loadIndex: 1,
  })
  assert.equal(notifications, 1)

  store.selectLoad(null)
  assert.equal(store.state.loadSelection, null)
  assert.equal(notifications, 2)
})

test('selectLoad：畸形输入不写坏状态（不出现"差一位"的删除目标）', () => {
  const store = createWorkbenchStore()
  store.selectLoad({ patternId: 40, loadIndex: 1 })
  const previous = store.state.loadSelection

  for (const bad of [
    { patternId: 40, loadIndex: -1 },
    { patternId: 40, loadIndex: 1.5 },
    { patternId: 40 },
    { loadIndex: 0 },
    { patternId: Number.NaN, loadIndex: 0 },
    'nope',
  ]) {
    store.selectLoad(bad)
    assert.equal(store.state.loadSelection, previous, `应忽略 ${JSON.stringify(bad)}`)
  }
})

test('selectLoad：不改变通用 selection（构件属性面板不跟着清空）', () => {
  const store = createWorkbenchStore()
  store.select({ kind: 'member', id: 3 })
  store.selectLoad({ patternId: 40, loadIndex: 0 })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })
})

test('setViewportSelection：落地集合、主选中取最后加入的构件', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })
  store.setViewportSelection({ members: [1, 3, 2], nodes: [9] })
  assert.deepEqual(store.state.selectionSet, { members: [1, 3, 2], nodes: [9] })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 2 })
  assert.equal(notifications, 1)

  // 只有结点时主选中是结点；空集合清空主选中。
  store.setViewportSelection({ members: [], nodes: [7, 8] })
  assert.deepEqual(store.state.selection, { kind: 'node', id: 8 })
  store.setViewportSelection({ members: [], nodes: [] })
  assert.equal(store.state.selection, null)
})

test('setViewportSelection：坏载荷收敛成空集合（跨包边界不信任输入）', () => {
  const store = createWorkbenchStore()
  store.setViewportSelection({ members: [1], nodes: [] })
  for (const bad of [null, undefined, 'nope', { members: 'x', nodes: 42 }]) {
    store.setViewportSelection(bad)
    assert.deepEqual(store.state.selectionSet, { members: [], nodes: [] })
    assert.equal(store.state.selection, null)
  }
  // 非法 id 过滤、重复去重。
  store.setViewportSelection({ members: [0, -1, 2, 2, 1.5, 4], nodes: [Number.NaN] })
  assert.deepEqual(store.state.selectionSet, { members: [2, 4], nodes: [] })
})

test('select：树/表单选时清掉多选集合，面板不残留旧计数', () => {
  const store = createWorkbenchStore()
  store.setViewportSelection({ members: [1, 2, 3], nodes: [] })
  store.select({ kind: 'member', id: 2 })
  assert.deepEqual(store.state.selectionSet, { members: [2], nodes: [] })
  store.select(null)
  assert.deepEqual(store.state.selectionSet, { members: [], nodes: [] })
})

test('setViewportSelection：视口广播的 links 落地为主选中 {kind:link}（不冒充构件）', () => {
  const store = createWorkbenchStore()
  store.setViewportSelection({ members: [], nodes: [], links: [12] })
  assert.deepEqual(store.state.selection, { kind: 'link', id: 12 })
  // 连接不能混进 members：构件表/属性摘要会把它当成一根构件。
  assert.deepEqual(store.state.selectionSet, { members: [], nodes: [] })

  // 构件优先（同一帧里不会两者都有，但旧视口/手工调用可能传来混合载荷）。
  store.setViewportSelection({ members: [3], nodes: [], links: [12] })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })

  // 非法 link id 被过滤，主选中变空。
  store.setViewportSelection({ members: [], nodes: [], links: [0, -2, 1.5] })
  assert.equal(store.state.selection, null)
})

test('select：单选连接时清掉多选集合（selectionSet 不保留旧构件计数）', () => {
  const store = createWorkbenchStore()
  store.setViewportSelection({ members: [1, 2], nodes: [9] })
  store.select({ kind: 'link', id: 12 })
  assert.deepEqual(store.state.selection, { kind: 'link', id: 12 })
  assert.deepEqual(store.state.selectionSet, { members: [], nodes: [] })
})

test('repaint：不重读数据源，只发一次通知（语言切换让面板重画）', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })
  store.repaint()
  assert.equal(notifications, 1)
})

test('setResultCase：选中结果工况只改界面状态；同值不通知，畸形值不写坏', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })
  assert.equal(store.state.resultCase, null)

  store.setResultCase('TH-1')
  assert.equal(store.state.resultCase, 'TH-1')
  assert.equal(notifications, 1)

  // 同一个值重复设置不通知（ribbon 每次 refresh 都会补同步一次）。
  store.setResultCase('TH-1')
  assert.equal(notifications, 1)

  // 畸形值不写坏状态（空串 / 非字符串都不是"清除"，只有 null 才是）。
  store.setResultCase('')
  store.setResultCase(3)
  assert.equal(store.state.resultCase, 'TH-1', '畸形值不写坏当前值')

  store.setResultCase(null)
  assert.equal(store.state.resultCase, null)
  assert.equal(notifications, 2)
})

test('select(toggle)：构件 / 结点 Ctrl 多选切换，主选中与视口事件保持集合', () => {
  const originalWindow = globalThis.window
  const target = new EventTarget()
  globalThis.window = target
  try {
    const store = createWorkbenchStore()
    const received = []
    target.addEventListener(VIEWPORT_SELECT_EVENT, (event) => received.push(event.detail))
    store.setViewportSelection({ members: [1, 2], nodes: [] })

    store.select({ kind: 'member', id: 3 }, { toggle: true })
    assert.deepEqual(store.state.selectionSet, { members: [1, 2, 3], nodes: [] })
    assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })
    assert.deepEqual(received.at(-1), {
      kind: 'member',
      id: 3,
      members: [1, 2, 3],
      nodes: [],
    })

    store.select({ kind: 'node', id: 9 }, { toggle: true })
    assert.deepEqual(store.state.selectionSet, { members: [1, 2, 3], nodes: [9] })
    assert.deepEqual(store.state.selection, { kind: 'member', id: 3 }, '有构件时主选中仍取构件')
    assert.deepEqual(received.at(-1), {
      kind: 'member',
      id: 3,
      members: [1, 2, 3],
      nodes: [9],
    })

    for (const id of [3, 2, 1]) store.select({ kind: 'member', id }, { toggle: true })
    assert.deepEqual(store.state.selectionSet, { members: [], nodes: [9] })
    assert.deepEqual(store.state.selection, { kind: 'node', id: 9 })

    store.select({ kind: 'node', id: 9 }, { toggle: true })
    assert.deepEqual(store.state.selectionSet, { members: [], nodes: [] })
    assert.equal(store.state.selection, null)
    assert.deepEqual(received.at(-1), { members: [], nodes: [] }, '取消最后一个多选项要清空画布')
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})


test('树里选中几何对象 → 派发反向事件给视口（P0：选中后删除读的是视口选择）', () => {
  const originalWindow = globalThis.window
  const target = new EventTarget()
  globalThis.window = target
  try {
    const store = createWorkbenchStore()
    const received = []
    target.addEventListener(VIEWPORT_SELECT_EVENT, (event) => received.push(event.detail))

    store.select({ kind: 'member', id: 2 })
    store.select({ kind: 'node', id: 7 })
    store.select({ kind: 'link', id: 12 })
    // 支座选择已删除（ADR-0057）：支座随结点，选中支座行 = 选中结点。
    store.select({ kind: 'support', id: 5 })
    // 孤立结点就是 node 选择（id = joint id），不再有 isolated-node 下标 kind。
    store.select({ kind: 'node', id: 8 })

    assert.deepEqual(received, [
      { kind: 'member', id: 2 },
      { kind: 'node', id: 7 },
      { kind: 'link', id: 12 },
      { kind: 'node', id: 8 },
    ])

    // 材料/截面/工况不是视口能表示的几何选择：不派发（否则会误清画布选中）。
    store.select({ kind: 'material', id: 3 })
    store.select({ kind: 'section', id: 4 })
    assert.equal(received.length, 4)
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('requestViewportSelection：畸形载荷/没装视口都不抛、不伪造成功', () => {
  const originalWindow = globalThis.window
  const target = new EventTarget()
  globalThis.window = target
  try {
    for (const bad of [null, undefined, 'nope', {}, { kind: 'member', id: 0 }, { kind: 'material', id: 1 }]) {
      assert.equal(requestViewportSelection(bad), false)
    }
    assert.equal(requestViewportSelection({ kind: 'member', id: 3 }), true)
    assert.equal(requestViewportSelection({ kind: 'member', id: 3 }, null), false)
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('setViewportSelection：结点广播落地为主选中；supports 字段已删除', () => {
  const store = createWorkbenchStore()
  // 支座不是独立选择（ADR-0057）：旧视口若还播 supports 字段，直接忽略。
  store.setViewportSelection({ members: [], nodes: [], supports: [9] })
  assert.equal(store.state.selection, null, '支座选择已删除：支座随结点')
  // v7：结点是 joint 实体，按 id 广播；孤立结点不再有单独的下标选择。
  store.setViewportSelection({ members: [], nodes: [0] })
  assert.equal(store.state.selection, null, 'joint id 必须是正整数')
  store.setViewportSelection({ members: [], nodes: [3] })
  assert.deepEqual(store.state.selection, { kind: 'node', id: 3 })
})

test('setViewportSelection：同一回播不写 state 不 emit，换一个 id / 换顺序才 emit', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })

  assert.equal(store.setViewportSelection({ members: [1, 2], nodes: [7] }), true)
  assert.equal(notifications, 1)
  assert.deepEqual(store.state.selection, { kind: 'member', id: 2 })

  // 一次点击的第二轮：视口回播的集合与主选中都和当前完全相同 → 不写 state、不 emit。
  const previousSet = store.state.selectionSet
  assert.equal(store.setViewportSelection({ members: [1, 2], nodes: [7] }), false)
  assert.equal(notifications, 1, '重复回播不得再通知订阅者')
  assert.equal(store.state.selectionSet, previousSet, '无变化时不重写集合对象')
  assert.deepEqual(store.state.selection, { kind: 'member', id: 2 })

  // 顺序也是选择语义的一部分（主选中取最后加入的）：同集合换顺序必须 emit。
  assert.equal(store.setViewportSelection({ members: [2, 1], nodes: [7] }), true)
  assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })
  assert.equal(notifications, 2)

  // 变一个 id：主选中从 #1 变 #3，必须 emit。
  assert.equal(store.setViewportSelection({ members: [1, 3], nodes: [7] }), true)
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })
  assert.equal(notifications, 3)
})

test('setViewportSelection：links 单独回播按原规则更新并去重', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })

  assert.equal(store.setViewportSelection({ members: [], nodes: [], links: [12] }), true)
  assert.deepEqual(store.state.selection, { kind: 'link', id: 12 })
  assert.equal(store.setViewportSelection({ members: [], nodes: [], links: [12] }), false)
  assert.equal(notifications, 1)

  // supports 字段不再参与主选中：这一帧等于"没有选中任何几何对象"。
  assert.equal(store.setViewportSelection({ members: [], nodes: [], supports: [9] }), true)
  assert.equal(store.state.selection, null, 'supports 不再参与主选中')
  assert.equal(notifications, 2)

  // 只有 links 变了也要更新（旧版视口不送其他字段）。
  assert.equal(store.setViewportSelection({ members: [], nodes: [], links: [13] }), true)
  assert.deepEqual(store.state.selection, { kind: 'link', id: 13 })
  assert.equal(notifications, 3)
})

test('setViewportSelection：编组回播等于当前编组集合时保留 group 且不重复 emit', () => {
  const store = createWorkbenchStore()
  const document = sampleDocument()
  const withGroup = {
    ...document,
    members: document.members.map((member) =>
      member.id === 1 || member.id === 2 ? { ...member, groupIds: [50] } : member,
    ),
    groups: [{ id: 50, kind: '用户编组', name: '南组', membership: 'explicit' }],
  }
  store.setDocument(withGroup)
  store.selectGroup(50)
  assert.deepEqual(store.state.selection, { kind: 'group', id: 50 })

  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })
  // 回播成员恰好等于当前编组：keepGroup 保留 group；集合顺序也与当前一致 → 无变化。
  const groupMembersNow = [...store.state.selectionSet.members]
  assert.equal(store.setViewportSelection({ members: groupMembersNow }), false)
  assert.deepEqual(store.state.selection, { kind: 'group', id: 50 })
  assert.equal(notifications, 0)
})

test('applyViewportVisibility：隐藏连接后清掉连接选择且不能重新选中', () => {
  const store = createWorkbenchStore()
  store.setViewportSelection({ members: [], nodes: [], links: [12] })
  assert.deepEqual(store.state.selection, { kind: 'link', id: 12 })
  assert.equal(store.applyViewportVisibility({ hiddenMembers: [12], showNodes: true }), true)
  assert.equal(store.state.selection, null)
  assert.equal(store.select({ kind: 'link', id: 12 }), false)
  store.applyViewportVisibility({ hiddenMembers: [], showNodes: true })
  assert.equal(store.select({ kind: 'link', id: 12 }), true)
})

test('applyViewportVisibility：隐藏后裁剪选择、拒绝再选中隐藏对象（P339）', () => {
  const store = createWorkbenchStore()
  store.setViewportSelection({ members: [1, 2, 3], nodes: [9] })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })

  const changed = store.applyViewportVisibility({ hiddenMembers: [2], showNodes: true })
  assert.equal(changed, true)
  assert.deepEqual(store.state.selectionSet, { members: [1, 3], nodes: [9] })
  assert.deepEqual(store.state.viewportVisibility, {
    hiddenMembers: [2],
    hiddenNodes: [],
    showNodes: true,
  })

  // 模型树/表格再点隐藏的 #2：等于没点（不能把隐藏对象写回选择）。
  assert.equal(store.select({ kind: 'member', id: 2 }), false)
  assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })

  // 视口迟到/旧版广播里仍带隐藏 id：跨包边界再过滤一次。
  store.setViewportSelection({ members: [2, 1], nodes: [] })
  assert.deepEqual(store.state.selectionSet, { members: [1], nodes: [] })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })

  // 点显示关闭：结点选择清空且不能再选；构件不受影响。
  store.applyViewportVisibility({ hiddenMembers: [2], showNodes: false })
  assert.deepEqual(store.state.selectionSet, { members: [1], nodes: [] })
  assert.equal(store.select({ kind: 'node', id: 9 }), false)

  // 取消隐藏后可以重新选中。
  store.applyViewportVisibility({ hiddenMembers: [], showNodes: true })
  assert.equal(store.select({ kind: 'member', id: 2 }), true)
  assert.deepEqual(store.state.selection, { kind: 'member', id: 2 })
})

test('applyViewportVisibility：逐节点隐藏裁剪节点选择并拒绝再选，显示全部后恢复', () => {
  const store = createWorkbenchStore()
  store.setViewportSelection({ members: [1], nodes: [9, 10] })
  assert.equal(store.applyViewportVisibility({ hiddenMembers: [], hiddenNodes: [9], showNodes: true }), true)
  assert.deepEqual(store.state.selectionSet, { members: [1], nodes: [10] })
  assert.equal(store.select({ kind: 'node', id: 9 }), false)
  assert.equal(store.select({ kind: 'node', id: 10 }), true)
  assert.deepEqual(store.state.selection, { kind: 'node', id: 10 })
  assert.equal(store.applyViewportVisibility({ hiddenMembers: [], hiddenNodes: [], showNodes: true }), true)
  assert.equal(store.select({ kind: 'node', id: 9 }), true)
})

test('applyViewportVisibility：相同快照不 emit（每条文档事件都重放会刷屏）', () => {
  const store = createWorkbenchStore()
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })
  assert.equal(store.applyViewportVisibility({ hiddenMembers: [], showNodes: true }), false)
  assert.equal(notifications, 0)
  assert.equal(store.applyViewportVisibility({ hiddenMembers: [2], showNodes: true }), true)
  assert.equal(notifications, 1)
  assert.equal(store.applyViewportVisibility({ hiddenMembers: [2], showNodes: true }), false)
  assert.equal(notifications, 1)
})
