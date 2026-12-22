/**
 * 模型树多选（编组 + 截面/材料）：
 *  - Ctrl/⌘ 点编组 / 定义行，把条件累加进过滤集合；
 *  - 多条件选择集取交集：成员取全部条件交集，节点 / 连接取编组条件交集；
 *  - 编组单选也选中其节点成员；
 *  - 交集为空时选择集清空并明确提示；
 *  - 树行按完整过滤集合高亮（不只是最近一个单选过滤器）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildModelTree, createModelTreePanel } from '../model-tree.js'
import { GROUP_HIGHLIGHT_EVENT, createWorkbenchStore } from '../store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

function jointAt(document, coords) {
  const joint = document.joints.find((candidate) =>
    coords.every((value, index) => Math.abs(candidate.coords[index] - value) < 1e-9),
  )
  assert.ok(joint, `节点 ${coords.join(',')} 应存在`)
  return joint.id
}

/** 两个显式编组（成员/节点部分重叠），并让构件落在对应编组里。 */
function multiDocument() {
  const base = sampleDocument()
  const origin = jointAt(base, [0, 0, 0])
  const right = jointAt(base, [6, 0, 0])
  const topLeft = jointAt(base, [0, 0, 4])
  const high = jointAt(base, [0, 0, 9])
  return {
    ...base,
    groups: [
      {
        id: 50,
        kind: '用户编组',
        name: '组A',
        membership: 'explicit',
        attributes: {},
        jointIds: [origin, right, topLeft],
      },
      {
        id: 51,
        kind: '用户编组',
        name: '组B',
        membership: 'explicit',
        attributes: {},
        jointIds: [right, topLeft, high],
      },
    ],
    members: base.members.map((member) => {
      if (member.id === 1) return { ...member, groupIds: [50] }
      if (member.id === 2 || member.id === 3) return { ...member, groupIds: [50, 51] }
      if (member.id === 4) return { ...member, groupIds: [51] }
      return member
    }),
  }
}

function withWindow(run) {
  const original = globalThis.window
  const target = new EventTarget()
  globalThis.window = target
  try {
    return run(target)
  } finally {
    if (original === undefined) delete globalThis.window
    else globalThis.window = original
  }
}

test('store：编组多选取成员与节点交集；单选编组也选中节点成员', () => {
  const document = multiDocument()
  const origin = jointAt(document, [0, 0, 0])
  const right = jointAt(document, [6, 0, 0])
  const topLeft = jointAt(document, [0, 0, 4])
  const high = jointAt(document, [0, 0, 9])
  withWindow((target) => {
    const store = createWorkbenchStore()
    store.setDocument(document)
    const first = store.selectGroup(50)
    assert.equal(first.ok, true)
    assert.deepEqual(store.state.selectionSet, {
      members: [1, 2, 3],
      nodes: [origin, right, topLeft],
    })
    assert.deepEqual(store.state.selection, { kind: 'group', id: 50 })
    assert.deepEqual(store.state.groupFilters, [50])
    assert.deepEqual(store.state.groupFilter, { id: 50 })
    assert.deepEqual(store.state.definitionFilter, null)

    const highlights = []
    target.addEventListener(GROUP_HIGHLIGHT_EVENT, (event) => highlights.push(event.detail))
    highlights.length = 0
    const second = store.selectGroup(51, { toggle: true })
    assert.equal(second.ok, true)
    assert.deepEqual(store.state.groupFilters, [50, 51], '两个编组都保留在过滤集合')
    assert.equal(store.state.groupFilter, null, '多选时旧单选过滤为空')
    assert.deepEqual(store.state.selectionSet, {
      members: [2, 3],
      nodes: [right, topLeft],
    })
    assert.deepEqual(store.state.selection, { kind: 'member', id: 3 }, '主选中取交集最后一个成员')
    assert.deepEqual(highlights.at(-1), {
      members: [2, 3],
      links: [],
      jointIds: [right, topLeft],
    })

    // 取消组 A：只剩组 B，退回该编组单选（节点重新包含 high）。
    store.selectGroup(50, { toggle: true })
    assert.deepEqual(store.state.groupFilters, [51])
    assert.deepEqual(store.state.selection, { kind: 'group', id: 51 })
    assert.deepEqual(store.state.selectionSet, {
      members: [2, 3, 4],
      nodes: [right, topLeft, high],
    })
    assert.deepEqual(store.state.groupFilter, { id: 51 })

    // 取消最后一个条件 → 空选择集。
    store.selectGroup(51, { toggle: true })
    assert.deepEqual(store.state.selection, null)
    assert.deepEqual(store.state.selectionSet, { members: [], nodes: [] })
    assert.deepEqual(store.state.groupFilters, [])
    assert.deepEqual(store.state.groupFilter, null)
  })
})

test('store：多选编组高亮随视口改选清除，但同集合回播不清', () => {
  const document = multiDocument()
  const right = jointAt(document, [6, 0, 0])
  const topLeft = jointAt(document, [0, 0, 4])
  withWindow((target) => {
    const store = createWorkbenchStore()
    store.setDocument(document)
    store.selectGroup(50)
    store.selectGroup(51, { toggle: true })
    const highlights = []
    target.addEventListener(GROUP_HIGHLIGHT_EVENT, (event) => highlights.push(event.detail))

    // 工作台自己请求视口选中后，视口会回播同一个集合；这不是用户改选，不能清高亮。
    store.setViewportSelection({
      members: [2, 3],
      nodes: [right, topLeft],
      links: [],
    })
    assert.equal(highlights.length, 0, '同集合回播不应清掉多选编组高亮')

    highlights.length = 0
    store.setViewportSelection({ members: [1], nodes: [], links: [] })
    assert.deepEqual(highlights.at(-1), { members: [], links: [], jointIds: [] })
    assert.deepEqual(store.state.selection, { kind: 'member', id: 1 })
  })
})

test('store：编组 + 截面交集只收窄构件，编组节点保留；两个截面交空有提示', () => {
  const document = multiDocument()
  const topLeft = jointAt(document, [0, 0, 4])
  const storage = []
  const store = createWorkbenchStore()
  store.setApi({ notify: (message) => storage.push(message) })
  store.setDocument(document)

  // 组 B（2/3/4）∩ 截面 sec-11（成员 4）= 成员 4；节点仍来自组 B。
  store.selectGroup(51)
  const mixed = store.selectDefinition('section', 'sec-11', { toggle: true })
  assert.equal(mixed.ok, true)
  assert.deepEqual(store.state.groupFilters, [51])
  assert.deepEqual(store.state.definitionFilters, [{ kind: 'section', id: 'sec-11' }])
  assert.deepEqual(store.state.selectionSet.members, [4])
  assert.deepEqual(store.state.selectionSet.nodes, [
    jointAt(document, [6, 0, 0]),
    topLeft,
    jointAt(document, [0, 0, 9]),
  ])
  assert.deepEqual(store.state.selection, { kind: 'member', id: 4 })
  assert.equal(store.state.definitionFilter, null, '多选时旧单选定义过滤为空')

  const onlySections = createWorkbenchStore()
  const notices = []
  onlySections.setApi({ notify: (message) => notices.push(message) })
  onlySections.setDocument(document)
  onlySections.selectDefinition('section', 'sec-10')
  const second = onlySections.selectDefinition('section', 'sec-11', { toggle: true })
  assert.equal(second.ok, true)
  assert.deepEqual(onlySections.state.selectionSet, { members: [], nodes: [] })
  assert.deepEqual(onlySections.state.selection, null)
  assert.deepEqual(onlySections.state.definitionFilters, [
    { kind: 'section', id: 'sec-10' },
    { kind: 'section', id: 'sec-11' },
  ])
  assert.equal(onlySections.state.definitionFilter, null)
  assert.ok(notices.some((text) => /交集为空/.test(text)), '空交集给出可读提示')
})

test('store：材料 + 截面定义多选对构件取交集（定义行没有节点成员）', () => {
  const store = createWorkbenchStore()
  store.setDocument(multiDocument())
  // 所有框架都用 C30（mat-20）；截面 sec-11 只有构件 4。
  const material = store.selectDefinition('material', 'mat-20')
  assert.equal(material.ok, true)
  assert.deepEqual(store.state.selectionSet, { members: [1, 2, 3, 4], nodes: [] })
  assert.deepEqual(store.state.definitionFilters, [{ kind: 'material', id: 'mat-20' }])
  const mixed = store.selectDefinition('section', 'sec-11', { toggle: true })
  assert.equal(mixed.ok, true)
  assert.deepEqual(store.state.definitionFilters, [
    { kind: 'material', id: 'mat-20' },
    { kind: 'section', id: 'sec-11' },
  ])
  assert.deepEqual(store.state.selectionSet, { members: [4], nodes: [] })
  assert.deepEqual(store.state.selection, { kind: 'member', id: 4 })
})

test('模型树：Ctrl 点两个编组 / 两个截面，行高亮跟着完整过滤集合', () => {
  const mount = (store) => {
    const document = createStubDocument()
    const container = document.createElement('div')
    const unmount = createModelTreePanel(store).mount(container, { workspaceId: null, flash() {} })
    const expandAll = collectElements(container, (element) => element.dataset.action === 'expand-all')[0]
    assert.ok(expandAll)
    expandAll.dispatch('click')
    return { container, unmount }
  }
  const rowOf = (container, kind, id) =>
    collectElements(
      container,
      (element) => element.dataset.itemKind === kind && element.dataset.itemId === String(id),
    )[0]

  const store = createWorkbenchStore()
  store.setDocument(multiDocument())
  const { container, unmount } = mount(store)
  try {
    rowOf(container, 'group', 50).dispatch('click')
    rowOf(container, 'group', 51).dispatch('click', { ctrlKey: true })
    assert.deepEqual(store.state.groupFilters, [50, 51])
    assert.deepEqual(store.state.selectionSet.members, [2, 3])
    for (const id of [50, 51]) {
      assert.match(rowOf(container, 'group', id).className, /is-selected/, `编组 ${id} 应高亮`)
    }
  } finally {
    unmount()
  }

  const onlySections = createWorkbenchStore()
  onlySections.setDocument(multiDocument())
  const mountedSections = mount(onlySections)
  try {
    rowOf(mountedSections.container, 'section', 'sec-10').dispatch('click')
    rowOf(mountedSections.container, 'section', 'sec-11').dispatch('click', { ctrlKey: true })
    assert.deepEqual(onlySections.state.definitionFilters, [
      { kind: 'section', id: 'sec-10' },
      { kind: 'section', id: 'sec-11' },
    ])
    assert.deepEqual(onlySections.state.selectionSet, { members: [], nodes: [] })
    for (const id of ['sec-10', 'sec-11']) {
      assert.match(
        rowOf(mountedSections.container, 'section', id).className,
        /is-selected/,
        `截面 ${id} 应高亮`,
      )
    }
  } finally {
    mountedSections.unmount()
  }
})
