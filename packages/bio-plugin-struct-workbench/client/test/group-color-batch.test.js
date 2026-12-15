/**
 * 编组显示颜色 + 按组赋值（P7.3）的**客户端闭环**。
 *
 * 钉住的决策点：
 *  1. 颜色契约（`group-color.js`）：只认 `#rrggbb`、只认 explicit 组、坏值不抛；
 *  2. 模型树组行带色块（`swatch`；resolve 组 / 未设色不带）；
 *  3. 属性面板显示颜色行 + 「选择颜色… / 按组赋值…」两个入口（锁定时不打开）；
 *  4. 颜色对话框：预设色板 / 自定义 hex / 清空；非法 hex 就地报错且不提交；
 *     提交是**部分补丁**（保留 attributes.note，只换 color）；
 *  5. 按组赋值对话框：选组 + 属性 + 值 → 一次请求；服务端 `updated/skipped`
 *     变成可读回执。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { batchAssignSummary, batchAssignValue, openGroupBatchAssignDialog } from '../group-batch-dialog.js'
import { createGroupCommands } from '../group-commands.js'
import { groupColorOf, normalizeGroupColorInput } from '../group-color.js'
import {
  GROUP_COLOR_PRESETS,
  openCreateGroupDialog,
  openGroupColorDialog,
} from '../group-dialog.js'
import { setLocale } from '../i18n.js'
import { buildModelTree } from '../model-tree.js'
import { buildProperties } from '../properties.js'
import { createWorkbenchStore } from '../store.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'
import { sampleDocument } from './fixtures.js'

setLocale('zh-CN')

/* ─────────────────────────── 夹具 ─────────────────────────── */

function coloredDocument() {
  const document = sampleDocument()
  return {
    ...document,
    members: document.members.map((member) =>
      member.id === 1 || member.id === 2 ? { ...member, groupIds: [50] } : member,
    ),
    groups: [
      { id: 30, kind: 'zone', name: '北区', attributes: { color: '#ff0000' } },
      {
        id: 50,
        kind: '用户编组',
        name: '南组',
        membership: 'explicit',
        order: 1,
        attributes: { note: '屋面管理组', color: '#4cc2ff' },
      },
      {
        id: 51,
        kind: '用户编组',
        name: '北组',
        membership: 'explicit',
        attributes: { color: 'red' },
      },
    ],
  }
}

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
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function createHarness({ document = coloredDocument(), locked = false } = {}) {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const ui = createTestDialogUi(doc)
  const notifications = []
  const groupCalls = []
  const batchCalls = []
  const api = {
    openDialog: host.openDialog,
    ui,
    shell: { ribbon: { refresh() {} } },
    notify(message, kind = 'info') {
      notifications.push({ message, kind })
    },
  }
  let batchResult = {
    ok: true,
    updated: 2,
    skipped: [{ id: 3, kind: 'surface', reason: '面构件没有构件端部' }],
    issues: [],
  }
  const source = {
    async saveGroup(payload) {
      groupCalls.push(payload)
      return { ok: true, id: 50, memberCount: 2 }
    },
    async batchAssignGroup(payload) {
      batchCalls.push(payload)
      return batchResult
    },
  }
  const store = createWorkbenchStore()
  store.setDocument(document)
  // `source` 通过 connect 注入 store（属性面板通过 view.source 读它，与真实
  // 装配同一路径）。connect 要求至少提供 document()，其余只读面缺失按默认处理。
  store.connect({ ...source, document: () => document })
  if (locked) store.setLocked(true)
  const { commands, dispose } = createGroupCommands({ api, source, store })
  const byId = (id) => {
    const command = commands.find((candidate) => candidate.id === id)
    assert.ok(command, `缺少命令 ${id}`)
    return command
  }
  return {
    doc,
    host,
    api,
    store,
    source,
    notifications,
    groupCalls,
    batchCalls,
    byId,
    dispose,
    setBatchResult(next) {
      batchResult = next
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/* ───────────────────── 1. 颜色契约 / 树 / 属性面板 ───────────────────── */

test('颜色契约：只认 #rrggbb，且只读 explicit 组；坏值不抛', () => {
  assert.equal(normalizeGroupColorInput('  #4CC2FF '), '#4CC2FF')
  for (const bad of ['#abc', 'red', '#4cc2ff00', '4cc2ff', '', null, 12]) {
    assert.equal(normalizeGroupColorInput(bad), '')
  }
  assert.equal(groupColorOf({ membership: 'explicit', attributes: { color: '#4cc2ff' } }), '#4cc2ff')
  assert.equal(groupColorOf({ attributes: { color: '#4cc2ff' } }), '', 'resolved（缺省）不参与')
  assert.equal(groupColorOf({ membership: 'resolved', attributes: { color: '#4cc2ff' } }), '')
  assert.equal(groupColorOf({ membership: 'explicit', attributes: { color: 'red' } }), '')
  assert.equal(groupColorOf({ membership: 'explicit', attributes: null }), '')
  assert.equal(groupColorOf(null), '')

  // 预设色板全部是合法颜色（界面与文档同一契约）。
  assert.ok(GROUP_COLOR_PRESETS.length >= 6)
  for (const preset of GROUP_COLOR_PRESETS) {
    const hex = `#${preset.rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`
    assert.equal(normalizeGroupColorInput(hex), hex, preset.id)
  }
})

test('模型树：显式组行带色块；未设色 / 非法色 / resolved 组不带', () => {
  const tree = buildModelTree({ document: coloredDocument() })
  const groups = tree.groups.find((group) => group.key === 'groups')
  const items = [...groups.items]
  const byId = (id) => items.find((item) => item.id === id)
  assert.equal(byId(50).swatch, '#4cc2ff')
  assert.equal(byId(51).swatch, '', '非法颜色按未设置处理（报错在校验器）')
  assert.equal(items.some((item) => item.id === 30), false, 'resolved 组不进显式编组列表')
})

test('属性面板：显式组显示颜色行与两个操作入口', () => {
  const properties = buildProperties({
    document: coloredDocument(),
    selection: { kind: 'group', id: 50 },
  })
  const labels = properties.rows.map((row) => row.label)
  assert.ok(labels.includes('显示颜色'), labels.join(','))
  const colorRow = properties.rows.find((row) => row.label === '显示颜色')
  assert.equal(colorRow.value, '#4cc2ff')
  assert.equal(properties.groupActions?.group?.id, 50)
  assert.equal(properties.groupActions?.memberCount, 2)

  const noColor = buildProperties({
    document: coloredDocument(),
    selection: { kind: 'group', id: 51 },
  })
  assert.equal(noColor.rows.find((row) => row.label === '显示颜色')?.value.includes('未设置'), true)
})

/* ───────────────────── 2. 颜色对话框 ───────────────────── */

test('颜色对话框：预设色板 + confirm 提交部分补丁（保留 note）', async () => {
  const harness = createHarness()
  const group = coloredDocument().groups.find((candidate) => candidate.id === 50)
  void openGroupColorDialog(harness.api, { source: harness.source, group })
  const record = harness.host.last()
  // 点预设「绿」（第 3 个）
  const green = findByClass(record.root, 'group-dialog-color-swatch-green')[0]
  assert.ok(green, '预设色板里应有绿色')
  green.dispatch('click')
  const confirm = findByClass(record.footer, 'group-dialog-confirm')[0]
  confirm.dispatch('click')
  await flush()
  assert.equal(harness.groupCalls.length, 1)
  const payload = harness.groupCalls[0]
  assert.equal(payload.action, 'update')
  assert.equal(payload.id, 50)
  assert.equal(payload.group.attributes.color, '#7bd88f', '只换颜色')
  assert.equal(payload.group.attributes.note, '屋面管理组', '保留 attributes 里其它键')
})

test('颜色对话框：非法 hex 就地报错，不发请求；清空 = 删除 color 键', async () => {
  const harness = createHarness()
  const group = coloredDocument().groups.find((candidate) => candidate.id === 50)
  void openGroupColorDialog(harness.api, { source: harness.source, group })
  let record = harness.host.last()
  const hex = findByClass(record.root, 'group-dialog-color-hex')[0]
  hex.value = '#abc'
  hex.dispatch('input')
  const status = findByClass(record.root, 'group-dialog-status')[0]
  assert.equal(status.hidden, false)
  assert.ok(status.textContent.includes('#rrggbb'), status.textContent)
  findByClass(record.footer, 'group-dialog-confirm')[0].dispatch('click')
  await flush()
  assert.equal(harness.groupCalls.length, 0, '非法颜色不发请求')

  // 修好之后清空：attributes 里不再有 color（= 该组不参与按组着色）。
  hex.value = '#000000'
  hex.dispatch('input')
  findByClass(record.root, 'group-dialog-color-clear')[0].dispatch('click')
  record = harness.host.last()
  findByClass(record.footer, 'group-dialog-confirm')[0].dispatch('click')
  await flush()
  assert.equal(harness.groupCalls.length, 1)
  assert.equal(Object.hasOwn(harness.groupCalls[0].group.attributes, 'color'), false)
  assert.equal(harness.groupCalls[0].group.attributes.note, '屋面管理组')
})

test('新建编组对话框：可选颜色随 create 写入 attributes', async () => {
  const harness = createHarness()
  void openCreateGroupDialog(harness.api, {
    source: harness.source,
    initialName: '新组',
    memberIds: [1],
  })
  const record = harness.host.last()
  const card = findByClass(record.root, 'group-dialog-color-swatch-blue')[0]
  card.dispatch('click')
  findByClass(record.footer, 'group-dialog-confirm')[0].dispatch('click')
  await flush()
  assert.equal(harness.groupCalls.length, 1)
  assert.deepEqual(harness.groupCalls[0].group.attributes, { color: '#4cc2ff' })
  assert.deepEqual(harness.groupCalls[0].memberIds, [1])
})

/* ───────────────────── 3. 命令 + 按组赋值对话框 ───────────────────── */

test('命令：编组颜色 / 按组赋值在锁定态禁用并给出解锁路径', () => {
  const harness = createHarness({ locked: true })
  for (const id of ['struct.group.color', 'struct.group.batch-assign']) {
    const command = harness.byId(id)
    assert.equal(command.enabled(), false, id)
    assert.match(command.disabledReason(), /解锁/, id)
  }
})

test('命令：颜色对话框经命令打开并提交选中组', async () => {
  const harness = createHarness()
  harness.store.selectGroup(50)
  const command = harness.byId('struct.group.color')
  assert.equal(command.enabled(), true)
  command.run()
  const record = harness.host.last()
  assert.equal(record.options.title.includes('南组'), true, record.options.title)
  findByClass(record.root, 'group-dialog-color-clear')[0].dispatch('click')
  findByClass(record.footer, 'group-dialog-confirm')[0].dispatch('click')
  await flush()
  assert.equal(harness.groupCalls.length, 1)
  assert.equal(harness.groupCalls[0].id, 50)
})

test('按组赋值：字段/值 → 一次请求；回执含 updated / skipped', async () => {
  const harness = createHarness()
  harness.store.selectGroup(50)
  const command = harness.byId('struct.group.batch-assign')
  assert.equal(command.enabled(), true)
  command.run()
  const record = harness.host.last()
  assert.ok(record.options.title.includes('按组赋值'))
  const field = findByClass(record.root, 'group-batch-field')[0]
  field.value = 'sectionId'
  field.dispatch('change')
  await flush()
  const confirm = findByClass(record.footer, 'group-batch-confirm')[0]
  confirm.dispatch('click')
  await flush()
  assert.equal(harness.batchCalls.length, 1)
  assert.deepEqual(harness.batchCalls[0], {
    groupId: 50,
    field: 'sectionId',
    value: findByClass(record.root, 'group-batch-section')[0].value,
  })
  assert.ok(
    harness.notifications.some((entry) => entry.message.includes('已更新 2 个构件') && entry.message.includes('跳过 1 个')),
    JSON.stringify(harness.notifications),
  )
})

test('按组赋值：服务端拒绝不关窗，原因显示在对话框里', async () => {
  const harness = createHarness()
  harness.setBatchResult({
    ok: false,
    issues: [{ code: 'group-empty', message: '编组 50 没有成员', field: 'groupId' }],
  })
  void openGroupBatchAssignDialog(harness.api, {
    source: harness.source,
    document: coloredDocument(),
    group: { id: 50, name: '南组' },
  })
  const record = harness.host.last()
  findByClass(record.footer, 'group-batch-confirm')[0].dispatch('click')
  await flush()
  assert.equal(record.isClosed(), false, '失败不关窗')
  // 错误显示在对话框 footer 里（就地重试，不关窗弹 toast）。
  assert.ok(record.footer.textContent.includes('没有成员'), record.footer.textContent)
})

test('batchAssignValue / batchAssignSummary：空释放 = 清除；回执列原因', () => {
  assert.deepEqual(batchAssignValue('releases', { iDofs: ['rv', 'rw'], jDofs: [] }), {
    i: ['rv', 'rw'],
  })
  assert.deepEqual(batchAssignValue('releases', { iDofs: [], jDofs: [] }), {})
  assert.deepEqual(batchAssignValue('surface', { behavior: 'membrane' }), {
    behavior: 'membrane',
  })
  assert.equal(batchAssignValue('sectionId', { sectionId: 'sec-3' }), 'sec-3')

  assert.equal(batchAssignSummary({ ok: true, updated: 3, skipped: [] }).includes('3'), true)
  const skipped = batchAssignSummary({
    ok: true,
    updated: 2,
    skipped: [{ id: 3, reason: '面构件没有端部' }],
  })
  assert.ok(skipped.includes('2') && skipped.includes('1') && skipped.includes('面构件没有端部'), skipped)
})

/* ───────────────── 4. 点编组行后视口回播不抢走编组选中 ───────────────── */

test('选中编组：视口回播成员集合时属性面板仍显示编组（回播成员 = 组内成员）', async () => {
  const { createWorkbenchStore: createStore } = await import('../store.js')
  const { sampleDocument } = await import('./fixtures.js')
  const document = sampleDocument()
  const withGroup = {
    ...document,
    members: document.members.map((member) =>
      member.id === 1 || member.id === 2 ? { ...member, groupIds: [50] } : member,
    ),
    groups: [
      {
        id: 50,
        kind: '用户编组',
        name: '南组',
        membership: 'explicit',
        attributes: { color: '#4cc2ff' },
      },
    ],
  }
  const store = createStore()
  store.setDocument(withGroup)
  store.selectGroup(50)
  assert.equal(store.state.selection?.kind, 'group')
  // 视口回播"恰好是组内成员"的集合：编组选中保留（否则属性面板跳成构件）。
  store.setViewportSelection({ members: [1, 2] })
  assert.equal(store.state.selection?.kind, 'group')
  assert.equal(store.state.selection?.id, 50)
  // 回播别的集合（用户框选）：主选中按最后加入的构件。
  store.setViewportSelection({ members: [1] })
  assert.equal(store.state.selection?.kind, 'member')
  assert.equal(store.state.selection?.id, 1)
})

test('批指定对话框页脚：状态提示位于取消与确认按钮左侧', async () => {
  const harness = createHarness()
  void openGroupBatchAssignDialog(harness.api, {
    source: harness.source,
    document: coloredDocument(),
    group: { id: 50, name: '南组' },
  })
  const children = harness.host.last().footer.children
  const statusIndex = children.findIndex((node) => node.className?.includes('group-dialog-status'))
  const cancelIndex = children.findIndex((node) => node.className?.includes('group-batch-cancel'))
  const confirmIndex = children.findIndex((node) => node.className?.includes('group-batch-confirm'))
  assert.ok(statusIndex >= 0 && cancelIndex > statusIndex && confirmIndex > cancelIndex)
})
