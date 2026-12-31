/**
 * P7.1 通用编组的**客户端闭环**：视图状态 / 模型树 / 构件表过滤 / 属性面板 /
 * 功能区命令（ADR-0035）。
 *
 * 钉住的决策点：
 *  1. 点编组行 = 选中组 + 选中全部成员 + 构件表过滤（三者必须一致，否则
 *     "组里 3 根、表里 0 行"或"属性面板显示 N 根构件"）；
 *  2. 树只列 `membership: 'explicit'` 的组，按 order、name 排序，计数来自
 *     `DocumentMember.groupIds`（单一真相源）；
 *  3. 属性面板显示名称/成员数/类型分布，不出现楼层字段；
 *  4. 清除过滤只撤过滤、不动选择；
 *  5. 命令 enabled 读锁定/选中/宿主能力，run 把正确的 `action`+`memberIds`
 *     交给 `source.saveGroup`，锁定态零请求。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildProperties } from '../properties.js'
import { createGroupCommands } from '../group-commands.js'
import { createModelTreePanel, buildModelTree } from '../model-tree.js'
import { GROUP_HIGHLIGHT_EVENT, createWorkbenchStore } from '../store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'
import { sampleDocumentV6, v7Fixture } from './fixtures.js'

/** 在样例文档上补三个通用编组（两个显式 + 一个 resolved）与一个面构件。 */
function groupingDocumentV6() {
  const document = sampleDocumentV6()
  const surface = {
    id: 5,
    kind: 'surface',
    name: 'S1',
    sectionId: 11,
    materialId: 20,
    points: [
      [0, 0, 6],
      [6, 4, 6],
    ],
    corners: [
      [0, 0, 6],
      [6, 0, 6],
      [6, 4, 6],
      [0, 4, 6],
    ],
  }
  return {
    ...document,
    members: [...document.members, surface],
    groups: [
      // 旧文档语义：没有 membership => resolved，不能挂显式成员。
      { id: 30, kind: 'zone', name: '北区', order: 2, attributes: {} },
      // explicit：order 故意与数组顺序相反，验排序。
      {
        id: 50,
        kind: '用户编组',
        name: '南组',
        membership: 'explicit',
        order: 2,
        attributes: { note: '屋面管理组' },
      },
      {
        id: 51,
        kind: '用户编组',
        name: '北组',
        membership: 'explicit',
        order: 1,
        attributes: {},
      },
    ],
  }
}

/** 样例 v7 文档（由上面的 v6 形状直接构造）。 */
function groupingDocument() {
  return v7Fixture(groupingDocumentV6())
}

/** 带成员关系的文档（groupIds 只存在构件一侧）。 */
function documentWithMembers() {
  const document = groupingDocument()
  return {
    ...document,
    members: document.members.map((member) => {
      if (member.id === 1 || member.id === 2) return { ...member, groupIds: [50] }
      if (member.id === 3) return { ...member, groupIds: [51] }
      return member
    }),
  }
}

function findGroup(tree, key) {
  const group = tree.groups.find((candidate) => candidate.key === key)
  assert.ok(group, `缺少分组 ${key}`)
  return group
}

/* ────────────────────── 1. store：选中 / 过滤 ────────────────────── */

test('selectGroup：选中组 + 选中全部成员 + 构件表过滤；清除过滤不动选择', () => {
  const store = createWorkbenchStore()
  store.setDocument(documentWithMembers())
  const result = store.selectGroup(50)
  assert.equal(result.ok, true)
  assert.equal(result.count, 2, '南组有 2 个成员')
  assert.deepEqual(store.state.selection, { kind: 'group', id: 50 })
  assert.deepEqual(store.state.selectionSet, { members: [1, 2], nodes: [] })
  assert.deepEqual(store.state.groupFilter, { id: 50 })

  assert.equal(store.clearGroupFilter(), true)
  assert.equal(store.state.groupFilter, null)
  assert.deepEqual(store.state.selectionSet.members, [1, 2], '清除过滤保留选中集合')
  assert.deepEqual(store.state.selection, { kind: 'group', id: 50 }, '清除过滤保留主选中')
})

test('selectGroup：不存在的组 / resolved 组拒绝，不写坏选中', () => {
  const store = createWorkbenchStore()
  store.setDocument(documentWithMembers())
  for (const id of [999, 30]) {
    const result = store.selectGroup(id)
    assert.equal(result.ok, false)
    assert.equal(store.state.selection, null, '拒绝时不清空也不写入选择')
    assert.equal(store.state.groupFilter, null)
  }
})

test('隐藏组内成员时，编组选中不回退成单构件，清空选择仍清高亮', () => {
  const oldWindow = globalThis.window
  const events = []
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  try {
    const store = createWorkbenchStore()
    store.setDocument(documentWithMembers())
    store.applyViewportVisibility({ hiddenMembers: [1], hiddenNodes: [], showNodes: true })
    const result = store.selectGroup(50)
    assert.equal(result.ok, true)
    assert.equal(result.count, 1, '只把可见成员发给视口')
    // 视口回播的也是可见成员集合：必须保留编组选中，而不是降级成构件。
    store.setViewportSelection({ members: [2], nodes: [], links: [] })
    assert.deepEqual(store.state.selection, { kind: 'group', id: 50 })
    events.length = 0
    store.setViewportSelection({ members: [], nodes: [], links: [] })
    assert.equal(store.state.selection, null)
    const highlight = events.filter((event) => event.type === GROUP_HIGHLIGHT_EVENT).at(-1)
    assert.ok(highlight, '取消编组选中后仍要派发空高亮')
    assert.deepEqual(highlight.detail, { members: [], links: [], jointIds: [] })
  } finally {
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})

test('视口清空选择时清掉编组节点 / 连接高亮', () => {
  const oldWindow = globalThis.window
  const events = []
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  try {
    const store = createWorkbenchStore()
    store.setDocument(documentWithMembers())
    store.selectGroup(50)
    events.length = 0
    store.setViewportSelection({ members: [], nodes: [], links: [] })
    const highlight = events.filter((event) => event.type === GROUP_HIGHLIGHT_EVENT).at(-1)
    assert.ok(highlight, '离开编组选中必须派发一次空高亮')
    assert.deepEqual(highlight.detail, { members: [], links: [], jointIds: [] })
    assert.equal(store.state.selection, null)
  } finally {
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})

test('点构件 / 点定义行会离开编组过滤上下文（后设的过滤生效）', () => {
  const store = createWorkbenchStore()
  store.setDocument(documentWithMembers())
  store.selectGroup(50)
  store.select({ kind: 'member', id: 3 })
  assert.equal(store.state.groupFilter, null)

  store.selectGroup(50)
  const selected = store.selectDefinition('section', 'sec-10')
  assert.equal(selected.ok, true)
  assert.equal(store.state.groupFilter, null, '按定义过滤接管底栏')
  assert.equal(store.state.definitionFilter?.kind, 'section')
})

test('refresh / 换文档后，指向已删编组的过滤态自动清除', () => {
  const store = createWorkbenchStore()
  store.setDocument(documentWithMembers())
  store.selectGroup(50)
  store.setDocument({
    ...documentWithMembers(),
    groups: documentWithMembers().groups.filter((group) => group.id !== 50),
  })
  assert.equal(store.state.groupFilter, null)
})

/* ────────────────────── 2. 模型树 ────────────────────── */

test('模型树：只列 explicit 组，按 order→name 排序，行显示成员数', () => {
  const tree = buildModelTree({ document: documentWithMembers() })
  const groups = findGroup(tree, 'groups')
  assert.equal(groups.count, 2, 'resolved 组不进通用编组组')
  assert.deepEqual(
    groups.items.map((item) => item.label),
    ['北组', '南组'],
    'order 1 的北组排在 order 2 的南组前',
  )
  assert.deepEqual(
    groups.items.map((item) => item.detail),
    ['1 个成员（构件 1 · 连接 0 · 节点 0）', '2 个成员（构件 2 · 连接 0 · 节点 0）'],
    '成员数从 DocumentMember.groupIds 数出来',
  )
  assert.equal(groups.items[0].kind, 'group')
  assert.equal(groups.items[0].selectable, true)
})

test('模型树：底部计数只算 resolved 特化分组，不再把 explicit 组数第二遍', () => {
  const tree = buildModelTree({ document: documentWithMembers() })
  assert.equal(tree.groupCount, 1, '样例里 1 个 resolved 组（北区）')
  assert.deepEqual(tree.groupKinds, ['zone'])

  const onlyExplicit = buildModelTree({
    document: {
      ...documentWithMembers(),
      groups: documentWithMembers().groups.filter((group) => group.membership === 'explicit'),
    },
  })
  assert.equal(onlyExplicit.groupCount, 0, '只有通用编组时底部不提示"另有分组"')
})

test('模型树：组行选中态跟着 groupFilter（按 id 重画不丢高亮）', () => {
  const tree = buildModelTree({
    document: documentWithMembers(),
    groupFilter: { id: 50 },
  })
  const groups = findGroup(tree, 'groups')
  assert.equal(groups.items.find((item) => item.id === 50)?.selected, true)
  assert.equal(groups.items.find((item) => item.id === 51)?.selected, false)
})

test('面板：点编组行触发 store.selectGroup（选中成员 + 写入编组过滤）', () => {
  const store = createWorkbenchStore()
  store.setDocument(documentWithMembers())
  const document = createStubDocument({ clientHeight: 900 })
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, {
    workspaceId: null,
    flash() {},
  })
  // P7.7：默认全部折叠，先展开（编组组才会列出组行）。
  collectElements(
    container,
    (element) => element.dataset.action === 'expand-all',
  )[0].dispatch('click')
  const row = collectElements(
    container,
    (element) => element.dataset.itemKind === 'group' && element.dataset.itemId === '50',
  )[0]
  assert.ok(row, '编组行应被渲染')
  row.dispatch('click')
  assert.deepEqual(store.state.selection, { kind: 'group', id: 50 })
  assert.deepEqual(store.state.selectionSet.members, [1, 2])
  assert.deepEqual(store.state.groupFilter, { id: 50 })
  unmount()
})

/* ────────────────────── 4. 属性面板 ────────────────────── */

test('属性面板：显式编组显示名称/成员数/类型分布/备注，不出现楼层字段', () => {
  const view = buildProperties({
    document: documentWithMembers(),
    selection: { kind: 'group', id: 50 },
    // 点编组行会同时选中 2 个成员：面板仍必须显示"组"而不是"N 根构件摘要"。
    selectionSet: { members: [1, 2], nodes: [] },
  })
  assert.equal(view.empty, false)
  assert.match(view.title, /南组/)
  const rows = new Map(view.rows.map((entry) => [entry.label, entry.value]))
  assert.equal(rows.get('成员数'), '2')
  assert.match(rows.get('成员类型分布') ?? '', /框架 2/)
  assert.match(rows.get('成员类型分布') ?? '', /面 0/)
  assert.equal(rows.get('备注'), '屋面管理组')
  assert.equal(rows.has('标高'), false)
  assert.equal(rows.has('层高'), false)
})

test('属性面板：成员类型分布按框架/面/体块计数（面构件计入）', () => {
  const document = documentWithMembers()
  const view = buildProperties({
    document: {
      ...document,
      members: document.members.map((member) =>
        member.id === 5 ? { ...member, groupIds: [50] } : member,
      ),
    },
    selection: { kind: 'group', id: 50 },
    selectionSet: { members: [1, 2, 5], nodes: [] },
  })
  const rows = new Map(view.rows.map((entry) => [entry.label, entry.value]))
  assert.equal(rows.get('成员数'), '3')
  assert.match(rows.get('成员类型分布') ?? '', /框架 2 \/ 面 1 \/ 体块 0/)
})

/* ────────────────────── 5. 功能区命令 ────────────────────── */

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    let closed = false
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      close() {
        if (closed) return
        closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer, isClosed: () => closed })
    return handle
  }
  return { openDialog, last: () => opened[opened.length - 1] }
}

function createCommandHarness({ document = documentWithMembers(), locked = false } = {}) {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const ui = createTestDialogUi(doc)
  const notifications = []
  const calls = []
  let ribbonRefreshes = 0
  const api = {
    openDialog: host.openDialog,
    ui,
    shell: { ribbon: { refresh: () => { ribbonRefreshes += 1 } } },
    notify(message, kind = 'info') {
      notifications.push({ message, kind })
    },
  }
  const source = {
    async saveGroup(payload) {
      calls.push(payload)
      return { ok: true, id: 50, memberCount: 2, notes: ['已新建编组'] }
    },
  }
  const store = createWorkbenchStore()
  store.setDocument(document)
  if (locked) store.setLocked(true)
  const { commands, dispose } = createGroupCommands({ api, source, store })
  const byId = (id) => {
    const command = commands.find((candidate) => candidate.id === id)
    assert.ok(command, `缺少命令 ${id}`)
    return command
  }
  return {
    api,
    host,
    store,
    source,
    calls,
    notifications,
    byId,
    dispose,
    ribbonRefreshes: () => ribbonRefreshes,
  }
}

test('命令：锁定态仍可打开编组设置，提交按钮禁用', () => {
  const harness = createCommandHarness({ locked: true })
  const create = harness.byId('struct.group.create')
  assert.equal(create.enabled(), true)
  create.run()
  const dialog = harness.host.last()
  assert.ok(dialog, '锁定态应打开查看对话框')
  const confirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(/\s+/).includes('group-dialog-confirm'),
  )[0]
  assert.equal(confirm.disabled, true, '锁定态提交按钮必须禁用')

})

test('命令：新建编组把当前选中构件与默认名交给对话框，确认后 POST 正确载荷', async () => {
  const harness = createCommandHarness()
  harness.store.select({ kind: 'member', id: 1 })
  harness.store.state.selectionSet = { members: [1, 2], nodes: [] }
  const create = harness.byId('struct.group.create')
  assert.equal(create.enabled(), true)
  create.run()
  const dialog = harness.host.last()
  assert.ok(dialog, '应打开新建编组对话框')
  assert.match(dialog.body.textContent, /2 个构件/)
  const input = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-name'),
  )[0]
  assert.ok(input, '对话框应有名称输入框')
  assert.match(input.value, /编组 1/, '默认名「编组 1」')
  input.value = '屋面管理组'
  const confirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-confirm'),
  )[0]
  assert.ok(confirm)
  confirm.dispatch('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.calls[0], {
    action: 'create',
    group: { name: '屋面管理组' },
    memberIds: [1, 2],
    // 新客户端总是显式发 jointIds（空数组 = 没有节点成员），让服务端明确走 v7 路径。
    jointIds: [],
  })
  assert.equal(dialog.isClosed(), true, '保存成功后关窗')
})

test('命令：重命名 / 删除需要先选中编组；加入 / 移出需要选中构件', () => {
  const harness = createCommandHarness()
  for (const id of ['struct.group.rename', 'struct.group.delete']) {
    const command = harness.byId(id)
    assert.equal(command.enabled(), false, `${id} 没选中编组时禁用`)
    assert.match(command.disabledReason(), /选中一个编组/)
  }
  for (const id of ['struct.group.assign', 'struct.group.unassign']) {
    const command = harness.byId(id)
    assert.equal(command.enabled(), false, `${id} 没选中对象时禁用`)
    assert.match(command.disabledReason(), /没有可加入编组的选中对象/)
  }

  harness.store.selectGroup(50)
  assert.equal(harness.byId('struct.group.rename').enabled(), true)
  assert.equal(harness.byId('struct.group.delete').enabled(), true)
  assert.ok(
    harness.ribbonRefreshes() > 0,
    '选中编组后刷新功能区：enabled() 才会从灰态变可用',
  )
  harness.dispose()

  harness.store.select({ kind: 'member', id: 1 })
  harness.store.state.selectionSet = { members: [1, 2], nodes: [] }
  assert.equal(harness.byId('struct.group.assign').enabled(), true)
  // 构件 1/2 在南组（50），所以"从编组移除"有目标；构件 3 不在南组。
  assert.equal(harness.byId('struct.group.unassign').enabled(), true)
})

test('命令：加入 / 移出编组对话框提交正确的 action / id / memberIds', async () => {
  const harness = createCommandHarness()
  harness.store.select({ kind: 'member', id: 1 })
  harness.store.state.selectionSet = { members: [1, 2], nodes: [] }

  harness.byId('struct.group.assign').run()
  let dialog = harness.host.last()
  const options = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-select'),
  )[0]
  assert.ok(options, '加入编组对话框应有目标组下拉')
  assert.equal(options.value, '50', '下拉缺省选中第一个显式编组')
  const assignConfirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-confirm'),
  )[0]
  assignConfirm.dispatch('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.calls[0], { action: 'assign', id: 50, memberIds: [1, 2], jointIds: [] })

  harness.store.select({ kind: 'member', id: 1 })
  harness.store.state.selectionSet = { members: [1, 2], nodes: [] }
  harness.byId('struct.group.unassign').run()
  dialog = harness.host.last()
  const unassignOptions = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-select'),
  )[0]
  assert.equal(unassignOptions.value, '50', '移出对话框只列包含选中构件的组')
  const unassignConfirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-confirm'),
  )[0]
  unassignConfirm.dispatch('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.calls[1], {
    action: 'unassign',
    id: 50,
    memberIds: [1, 2],
    jointIds: [],
  })
  harness.dispose()
})

test('命令：重命名 / 删除对话框提交正确的 action / id / name', async () => {
  const harness = createCommandHarness()
  harness.store.selectGroup(50)

  harness.byId('struct.group.rename').run()
  let dialog = harness.host.last()
  const input = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-name'),
  )[0]
  assert.equal(input.value, '南组', '重命名回填当前名称')
  input.value = '改名组'
  let confirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-confirm'),
  )[0]
  confirm.dispatch('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.calls[0], { action: 'update', id: 50, group: { name: '改名组' } })

  harness.store.selectGroup(50)
  harness.byId('struct.group.delete').run()
  dialog = harness.host.last()
  assert.match(dialog.body.textContent, /构件会保留/, '删除对话框说明成员保留')
  confirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-confirm'),
  )[0]
  confirm.dispatch('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.calls[1], { action: 'remove', id: 50 })
  harness.dispose()
})

test('命令：锁定态仍打开对话框，提交按钮禁用，零请求', () => {
  const harness = createCommandHarness({ locked: true })
  harness.store.selectGroup(50)
  harness.byId('struct.group.delete').run()
  assert.ok(harness.host.last(), '锁定态应打开对话框查看')
  const confirm = collectElements(harness.host.last().root, (element) =>
    String(element.className ?? '').split(/\s+/).includes('group-dialog-confirm'),
  )[0]
  assert.equal(confirm.disabled, true)
  assert.equal(harness.calls.length, 0, '锁定态不应发出任何写请求')
})

/* ───────────────── P7.4：编组含连接与节点引用 ───────────────── */

/** 在 documentWithMembers 上给组 50 加一条连接（id 70）与两个节点引用。 */
/** 带连接成员与节点成员的文档（v7：Link 在 members，节点成员是 jointIds）。 */
function documentWithLinksAndNodes() {
  const v6 = groupingDocumentV6()
  return v7Fixture({
    ...v6,
    nextId: 80,
    // 构件侧的 groupIds 先写进 v6 形状，连接成员同理；v7Fixture 统一换算。
    members: v6.members.map((member) =>
      member.id === 1 || member.id === 2 ? { ...member, groupIds: [50] } : member,
    ),
    links: [
      {
        id: 70,
        positions: [
          [0, 0, 0],
          [0, 0, 6],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
        groupIds: [50],
      },
    ],
    groups: v6.groups.map((group) =>
      group.id === 50 ? { ...group, nodeRefs: [[0, 0, 0], [0, 0, 6]] } : group,
    ),
  })
}

test('store：groupLinks / groupJointIds / groupReferenceCounts 分别计数', () => {
  const document = documentWithLinksAndNodes()
  const jointIdAt = (x, y, z) =>
    document.joints.find(
      (joint) => joint.coords[0] === x && joint.coords[1] === y && joint.coords[2] === z,
    ).id
  const store = createWorkbenchStore()
  store.setDocument(document)
  assert.deepEqual(store.groupLinks(50), [70], '连接成员从连接侧 groupIds 读')
  assert.deepEqual(store.groupLinks(51), [])
  assert.deepEqual(store.groupJointIds(50), [jointIdAt(0, 0, 0), jointIdAt(0, 0, 6)])
  assert.deepEqual(store.groupJointIds(51), [])
  assert.deepEqual(store.groupReferenceCounts(50), { members: 2, links: 1, nodes: 2 })
  // 畸形输入不抛：组不存在 / resolved 组都给空集合。
  assert.deepEqual(store.groupLinks(30), [])
  assert.deepEqual(store.groupJointIds(30), [])
  assert.deepEqual(store.groupReferenceCounts(999), { members: 0, links: 0, nodes: 0 })
})

test('store：编组成员索引按文档缓存，顺序 / 去重口径不变且返回副本', () => {
  const document = v7Fixture({
    members: [
      { id: 2, kind: 'frame', points: [[0, 0, 0], [0, 0, 1]], groupIds: [50] },
      { id: 1, kind: 'frame', points: [[1, 0, 0], [1, 0, 1]], groupIds: [50, 50] },
      // 同 id 重复出现：整组只收一次（与旧实现的 seen 一致）。
      { id: 2, kind: 'frame', points: [[2, 0, 0], [2, 0, 1]], groupIds: [50] },
    ],
    links: [
      {
        id: 70,
        positions: [[3, 0, 0], [3, 0, 1]],
        stiffness: [1, 0, 0, 0, 0, 0],
        groupIds: [50],
      },
    ],
    groups: [
      { id: 50, kind: '用户编组', name: '南组', membership: 'explicit', attributes: {} },
    ],
  })
  const store = createWorkbenchStore()
  store.setDocument(document)
  assert.deepEqual(store.groupMembers(50), [2, 1], '按文档顺序、同 id 只收一次、排除 link')
  assert.deepEqual(store.groupLinks(50), [70])
  const first = store.groupMembers(50)
  first.push(999)
  assert.deepEqual(store.groupMembers(50), [2, 1], '返回副本，调用方修改不污染缓存')
})

test('模型树：编组行显示成员总数 = 构件 + 连接 + 节点，并分类标注', () => {
  const store = createWorkbenchStore()
  store.setDocument(documentWithLinksAndNodes())
  const tree = buildModelTree({ document: store.state.document, ...store.state })
  const group = findGroup(tree, 'groups').items.find((item) => item.id === 50)
  assert.ok(group)
  assert.equal(
    group.detail,
    '5 个成员（构件 2 · 连接 1 · 节点 2）',
    '只数构件会让用户以为加进去的连接 / 节点没生效',
  )
})

test('属性面板：编组分类计数含连接与节点，节点行给悬空数', () => {
  const document = documentWithLinksAndNodes()
  // 把第二个节点引用改成一个不存在的 joint：应计为 1 个悬空。
  const firstJoint = document.joints.find(
    (joint) => joint.coords[0] === 0 && joint.coords[1] === 0 && joint.coords[2] === 0,
  ).id
  const withDangling = {
    ...document,
    groups: document.groups.map((group) =>
      group.id === 50 ? { ...group, jointIds: [firstJoint, 99999] } : group,
    ),
  }
  const properties = buildProperties({
    document: withDangling,
    selection: { kind: 'group', id: 50 },
    selectionSet: { members: [], nodes: [] },
  })
  const text = properties.rows.map((entry) => `${entry.label}：${entry.value}`).join('\n')
  assert.match(text, /成员数：5/)
  assert.match(text, /框架 2 \/ 面 0 \/ 体块 0 \/ 连接 1 \/ 节点 2/)
  assert.match(text, /节点成员：2 个（其中 1 悬空）/)
  assert.equal(properties.groupActions?.memberCount, 5)
})

test('命令：只选中派生结点也能加入编组，载荷带 nodeRefs（按坐标）', async () => {
  const harness = createCommandHarness({ document: documentWithLinksAndNodes() })
  // 派生结点 id 1 = 文档里第一根构件的第一个控制点。
  harness.store.select({ kind: 'node', id: 1 })
  const assign = harness.byId('struct.group.assign')
  assert.equal(assign.enabled(), true, '节点也是可加入的对象')
  assign.run()
  const dialog = harness.host.last()
  assert.ok(dialog)
  assert.match(dialog.body.textContent, /1 个节点/)
  const confirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-confirm'),
  )[0]
  assert.ok(confirm)
  confirm.dispatch('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.calls[0]?.jointIds, [1], '结点 id 就是 joint id，不再换成坐标')
  assert.deepEqual(harness.calls[0]?.memberIds, [])
})

test('命令：只选中连接也能加入编组，载荷带 linkIds', async () => {
  const harness = createCommandHarness({ document: documentWithLinksAndNodes() })
  harness.store.select({ kind: 'link', id: 70 })
  const assign = harness.byId('struct.group.assign')
  assert.equal(assign.enabled(), true)
  assign.run()
  const dialog = harness.host.last()
  assert.ok(dialog)
  assert.match(dialog.body.textContent, /1 条连接/)
  const confirm = collectElements(dialog.root, (element) =>
    String(element.className ?? '').split(' ').includes('group-dialog-confirm'),
  )[0]
  assert.ok(confirm)
  confirm.dispatch('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.calls[0]?.linkIds, [70])
  assert.deepEqual(harness.calls[0]?.memberIds, [])
})
