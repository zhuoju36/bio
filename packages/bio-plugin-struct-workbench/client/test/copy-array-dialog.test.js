/**
 * 复制 / 阵列对话框 + 功能区命令（P7.10）。
 *
 * 锁的是用户能看见 / 能算错的决策点：
 *
 *  - 偏移按 m / mm 换算成米；"复制到点"= 目标点 − 选择包围盒中心；
 *  - 影响预览走 `previewClone` / `previewArray`（dryRun），不写文档；
 *  - 预览说"会被拒绝"时「应用」禁用；参数非法时不发预览；
 *  - 阵列：线性方向 / 间距、圆形中心 / 轴 / 总角度、`count` **不含原件**、
 *    上限 200 的口径与提示；
 *  - 应用成功才关窗 + 刷新 + 回执；失败原地显示原因；
 *  - 命令：空选 / 只选连接（阵列）/ 锁定 / 宿主缺接口时禁用并说明。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { translate } from '../i18n.js'
import {
  MAX_ARRAY_COPIES,
  buildArrayPayload,
  describeArrayPreview,
  openArrayDialog,
} from '../array-dialog.js'
import {
  buildClonePayload,
  describeClonePreview,
  openCloneDialog,
} from '../clone-dialog.js'
import { createTransformCommands } from '../transform-commands.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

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

/** 复制 / 阵列数据源替身：分别记录预览与写入调用。 */
function createCopySource(overrides = {}) {
  const calls = { previewClone: [], clone: [], previewArray: [], array: [], reload: 0 }
  const cloneCounts = {
    members: 1,
    links: 0,
    supports: 1,
    loads: 3,
    groups: 0,
    mergedNodes: 0,
    skipped: 0,
    skippedLinks: 0,
    skippedSupports: 0,
    skippedLoads: 0,
  }
  const arrayCounts = { ...cloneCounts, members: 3, supports: 3, loads: 9, copies: 3 }
  const source = {
    document: () => sampleDocument(),
    previewClone: async (payload) => {
      calls.previewClone.push(payload)
      return typeof overrides.previewClone === 'function'
        ? overrides.previewClone(payload)
        : {
            ok: true,
            action: 'clone',
            dryRun: true,
            counts: cloneCounts,
            warnings: [],
            issues: [],
            blocked: [],
          }
    },
    clone: async (payload) => {
      calls.clone.push(payload)
      return typeof overrides.clone === 'function'
        ? overrides.clone(payload)
        : { ok: true, action: 'clone', counts: cloneCounts, warnings: [], issues: [] }
    },
    previewArray: async (payload) => {
      calls.previewArray.push(payload)
      return typeof overrides.previewArray === 'function'
        ? overrides.previewArray(payload)
        : {
            ok: true,
            action: 'array',
            kind: payload.kind,
            dryRun: true,
            counts: arrayCounts,
            warnings: [],
            issues: [],
            blocked: [],
          }
    },
    array: async (payload) => {
      calls.array.push(payload)
      return typeof overrides.array === 'function'
        ? overrides.array(payload)
        : { ok: true, action: 'array', kind: payload.kind, counts: arrayCounts, warnings: [], issues: [] }
    },
    reload: async () => {
      calls.reload += 1
    },
  }
  return { source, calls }
}

function makeApi(doc, source) {
  const host = createDialogHost(doc)
  const notifications = []
  const statuses = []
  const api = {
    openDialog: host.openDialog,
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    setStatus(text) {
      statuses.push(text)
    },
    structWorkbench: source,
  }
  return { api, host, notifications, statuses }
}

function memberSelection() {
  return { selection: { kind: 'member', id: 3 }, selectionSet: { members: [3], nodes: [] } }
}

function linkSelection() {
  return { selection: { kind: 'link', id: 9 }, selectionSet: { members: [], nodes: [] } }
}

function flush(milliseconds = 0) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

/* ───────────────────── 纯函数：请求体 ───────────────────── */

test('buildClonePayload：偏移按米 / 毫米换算，options 显式三开关', () => {
  const metric = buildClonePayload({
    targets: { memberIds: [3] },
    unit: 'm',
    moveTo: false,
    delta: ['1', '0', '-2'],
    copySupports: true,
    copyLoads: false,
    addToGroups: true,
  })
  assert.equal(metric.ok, true)
  assert.deepEqual(metric.payload, {
    targets: { memberIds: [3] },
    transform: { kind: 'translate', delta: [1, 0, -2] },
    options: { copySupports: true, copyLoads: false, addToGroups: true },
  })

  const millimetre = buildClonePayload({
    targets: { memberIds: [3] },
    unit: 'mm',
    delta: ['1000', '0', '500'],
    copySupports: true,
    copyLoads: true,
  })
  assert.deepEqual(millimetre.payload.transform.delta, [1, 0, 0.5])
  assert.deepEqual(millimetre.payload.options, {
    copySupports: true,
    copyLoads: true,
    addToGroups: false,
  })
})

test('buildClonePayload：复制到点 = 目标点 − 选择包围盒中心（按单位换算）', () => {
  const result = buildClonePayload({
    targets: { memberIds: [3] },
    unit: 'mm',
    moveTo: true,
    anchor: [3, 0, 4],
    to: ['4000', '0', '4000'],
    copySupports: true,
    copyLoads: true,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.payload.transform.delta, [1, 0, 0])
  assert.equal('moveTo' in result.payload, false, 'moveTo 是界面状态，不进请求体')
})

test('buildClonePayload：非法数值 / 缺锚点 → 不发请求', () => {
  const bad = buildClonePayload({ targets: { memberIds: [3] }, unit: 'm', delta: ['', '0', '0'] })
  assert.equal(bad.ok, false)
  assert.equal(bad.errors[0]?.field, 'delta.x')

  const noAnchor = buildClonePayload({ targets: { memberIds: [3] }, unit: 'm', moveTo: true, to: ['1', '0', '0'] })
  assert.equal(noAnchor.ok, false)
  assert.equal(noAnchor.errors[0]?.field, 'anchor')
})

test('buildArrayPayload 线性：单位方向 / 自定义方向、间距与数量', () => {
  const linear = buildArrayPayload({
    memberIds: [3],
    kind: 'linear',
    directionMode: 'x',
    spacing: '2',
    count: '3',
  })
  assert.equal(linear.ok, true)
  assert.deepEqual(linear.payload, {
    memberIds: [3],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 2,
    count: 3,
    options: { copySupports: true, copyLoads: true },
  })

  const custom = buildArrayPayload({
    memberIds: [3],
    kind: 'linear',
    directionMode: 'custom',
    direction: ['0', '2', '0'],
    spacing: '1.5',
    count: '2',
    copySupports: false,
    copyLoads: false,
  })
  assert.equal(custom.ok, true)
  assert.deepEqual(custom.payload.direction, [0, 2, 0])
  assert.deepEqual(custom.payload.options, { copySupports: false, copyLoads: false })
})

test('buildArrayPayload 圆形：中心 / 轴 / 总角度；数量不含原件（原样透传）', () => {
  const circular = buildArrayPayload({
    memberIds: [3],
    kind: 'circular',
    center: ['0', '0', '4'],
    axisMode: 'z',
    totalAngle: '360',
    count: '4',
  })
  assert.equal(circular.ok, true)
  assert.deepEqual(circular.payload, {
    memberIds: [3],
    kind: 'circular',
    center: [0, 0, 4],
    axis: [0, 0, 1],
    totalAngle: 360,
    count: 4,
    options: { copySupports: true, copyLoads: true },
  })
})

test('buildArrayPayload：数量上限 200 / 非整数 / 零间距 / 零总角度 / 零方向都拦下', () => {
  const tooMany = buildArrayPayload({
    memberIds: [3],
    kind: 'linear',
    directionMode: 'x',
    spacing: '1',
    count: String(MAX_ARRAY_COPIES + 1),
  })
  assert.equal(tooMany.ok, false)
  assert.equal(tooMany.errors[0]?.field, 'count')
  assert.match(tooMany.errors[0]?.message ?? '', /200/)

  const fraction = buildArrayPayload({
    memberIds: [3],
    kind: 'linear',
    directionMode: 'x',
    spacing: '1',
    count: '2.5',
  })
  assert.equal(fraction.ok, false)
  assert.equal(fraction.errors[0]?.field, 'count')

  const zeroSpacing = buildArrayPayload({
    memberIds: [3],
    kind: 'linear',
    directionMode: 'x',
    spacing: '0',
    count: '2',
  })
  assert.equal(zeroSpacing.ok, false)
  assert.equal(zeroSpacing.errors[0]?.field, 'spacing')

  const zeroAngle = buildArrayPayload({
    memberIds: [3],
    kind: 'circular',
    center: ['0', '0', '0'],
    axisMode: 'z',
    totalAngle: '0',
    count: '2',
  })
  assert.equal(zeroAngle.ok, false)
  assert.equal(zeroAngle.errors.some((error) => error.field === 'totalAngle'), true)

  const zeroDirection = buildArrayPayload({
    memberIds: [3],
    kind: 'linear',
    directionMode: 'custom',
    direction: ['0', '0', '0'],
    spacing: '1',
    count: '2',
  })
  assert.equal(zeroDirection.ok, false)
  assert.equal(zeroDirection.errors[0]?.field, 'direction')
})

test('describeClonePreview / describeArrayPreview：计数口径写清"将新建 …"', () => {
  const cloneText = describeClonePreview({
    counts: { members: 2, links: 1, supports: 3, loads: 4, groups: 2, skipped: 1 },
  })
  assert.match(cloneText, /将新建 2 构件、3 个带支座的节点、4 荷载条目/)
  assert.match(cloneText, /1 条连接/)
  assert.match(cloneText, /跳过 1 个锚点不在副本内的条目/)

  const arrayText = describeArrayPreview({
    counts: { members: 3, links: 0, supports: 3, loads: 9, copies: 3, skipped: 0 },
  })
  assert.match(arrayText, /将新建 3 份副本：3 构件、3 个带支座的节点、9 荷载条目/)
})

/* ───────────────────── 对话框行为 ───────────────────── */

test('复制对话框：打开即算预览；应用 = clone（写），成功后关窗 + 刷新 + 回执', async () => {
  const doc = createStubDocument()
  const { source, calls } = createCopySource()
  const { api, host, notifications } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openCloneDialog(api, { source, store })
  assert.equal(host.opened.length, 1)
  assert.equal(host.opened[0].options.title, translate('zh-CN', 'workbench.clone.title'))
  await flush(0)
  assert.equal(calls.previewClone.length, 1)
  assert.deepEqual(calls.previewClone[0].targets, { memberIds: [3] })
  assert.match(handle.body.textContent, /选中：1 个构件、0 条连接/)
  assert.match(handle.body.textContent, /将新建 1 构件、1 个带支座的节点、3 荷载条目/)

  const dz = byClass(host.last().root, 'clone-dx-z')
  dz.value = '1'
  dz.dispatch('input')
  await flush(300)
  assert.deepEqual(calls.previewClone.at(-1).transform.delta, [0, 0, 1])

  byClass(host.last().root, 'clone-apply').dispatch('click')
  await flush(0)
  assert.equal(calls.clone.length, 1)
  assert.deepEqual(calls.clone[0].transform.delta, [0, 0, 1])
  assert.equal(host.last().isClosed(), true, '成功后关窗')
  assert.equal(calls.reload, 1)
  assert.match(notifications[0]?.message ?? '', /已复制 1 个构件、1 个带支座的节点、3 条荷载条目/)
})

test('复制对话框：预览 blocked 时禁用「应用」并显示原因；写入失败不关窗', async () => {
  const doc = createStubDocument()
  const blocked = createCopySource({
    previewClone: async () => ({
      ok: true,
      action: 'clone',
      counts: { members: 1, links: 0, supports: 0, loads: 0, groups: 0, skipped: 0 },
      warnings: [],
      issues: [],
      blocked: [{ code: 'clone-blocked-member-degenerate', message: '构件 #3 会变成零长度。', field: 'member:3' }],
    }),
  })
  const first = makeApi(doc, blocked.source)
  const firstHandle = openCloneDialog(first.api, {
    source: blocked.source,
    store: { state: { ...memberSelection(), locked: false } },
  })
  await flush(0)
  assert.equal(byClass(first.host.last().root, 'clone-apply').disabled, true)
  assert.match(firstHandle.body.textContent, /这次复制会被拒绝/)
  assert.match(firstHandle.body.textContent, /零长度/)
  firstHandle.close()

  const failing = createCopySource({
    clone: async () => ({
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: '模型已锁定：解锁后才能复制模型。' },
    }),
  })
  const second = makeApi(doc, failing.source)
  const secondHandle = openCloneDialog(second.api, {
    source: failing.source,
    store: { state: { ...memberSelection(), locked: false } },
  })
  await flush(0)
  byClass(second.host.last().root, 'clone-apply').dispatch('click')
  await flush(0)
  assert.equal(second.host.last().isClosed(), false, '失败不关窗')
  assert.match(secondHandle.body.textContent, /模型已锁定/)
  secondHandle.close()
})

test('复制对话框：没有可复制对象时不打开；宿主缺 clone 接口给出可操作提示', () => {
  const doc = createStubDocument()
  const { source } = createCopySource()
  const empty = makeApi(doc, source)
  const result = openCloneDialog(empty.api, {
    source,
    store: { state: { selection: null, selectionSet: { members: [], nodes: [] }, locked: false } },
  })
  assert.equal(result, undefined)
  assert.equal(empty.host.opened.length, 0)
  assert.match(empty.notifications[0]?.message ?? '', /没有选中可复制/)

  const unavailable = makeApi(doc, source)
  const noApi = openCloneDialog(unavailable.api, { source: { document: () => sampleDocument() }, store: {} })
  assert.equal(noApi, undefined)
  assert.match(unavailable.notifications[0]?.message ?? '', /clone/)
})

test('阵列对话框：线性默认参数进预览；应用 = array（写），成功回执', async () => {
  const doc = createStubDocument()
  const { source, calls } = createCopySource()
  const { api, host, notifications } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openArrayDialog(api, { source, store })
  await flush(0)
  assert.equal(calls.previewArray.length, 1)
  assert.equal(calls.previewArray[0].kind, 'linear')
  assert.deepEqual(calls.previewArray[0].direction, [1, 0, 0])
  assert.equal(calls.previewArray[0].count, 3)
  assert.match(handle.body.textContent, /将新建 3 份副本：3 构件、3 个带支座的节点、9 荷载条目/)

  byClass(host.last().root, 'array-apply').dispatch('click')
  await flush(0)
  assert.equal(calls.array.length, 1)
  assert.equal(host.last().isClosed(), true)
  assert.match(notifications[0]?.message ?? '', /已生成 3 份副本/)
})

test('阵列对话框：切圆形后参数进入请求（中心 / 轴 / 总角度 / 数量）', async () => {
  const doc = createStubDocument()
  const { source, calls } = createCopySource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openArrayDialog(api, { source, store })
  await flush(0)

  const kind = byClass(host.last().root, 'array-kind')
  kind.value = 'circular'
  kind.dispatch('change')
  const angle = byClass(host.last().root, 'array-total-angle')
  angle.value = '360'
  angle.dispatch('input')
  const count = byClass(host.last().root, 'array-count')
  count.value = '4'
  count.dispatch('input')
  const cx = byClass(host.last().root, 'array-center-x')
  cx.value = '0'
  cx.dispatch('input')
  const cz = byClass(host.last().root, 'array-center-z')
  cz.value = '4'
  cz.dispatch('input')
  await flush(300)

  const last = calls.previewArray.at(-1)
  assert.equal(last.kind, 'circular')
  assert.deepEqual(last.center, [0, 0, 4])
  assert.deepEqual(last.axis, [0, 0, 1])
  assert.equal(last.totalAngle, 360)
  assert.equal(last.count, 4)
  handle.close()
})

test('阵列对话框：数量超上限时禁用应用并提示；缺构件时不打开', async () => {
  const doc = createStubDocument()
  const { source, calls } = createCopySource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openArrayDialog(api, { source, store })
  await flush(0)
  const count = byClass(host.last().root, 'array-count')
  count.value = '201'
  count.dispatch('input')
  await flush(300)
  assert.equal(calls.previewArray.length, 1, '超限参数不发预览')
  assert.equal(byClass(host.last().root, 'array-apply').disabled, true)
  assert.match(handle.body.textContent, /不能超过 200/)
  handle.close()

  const empty = makeApi(doc, source)
  const result = openArrayDialog(empty.api, {
    source,
    store: { state: { selection: null, selectionSet: { members: [], nodes: [] }, locked: false } },
  })
  assert.equal(result, undefined)
  assert.match(empty.notifications[0]?.message ?? '', /没有选中可阵列/)
})

/* ───────────────────── 功能区命令 ───────────────────── */

function makeCommandHarness(state, source = createCopySource().source) {
  const doc = createStubDocument()
  const { api, host, notifications } = makeApi(doc, source)
  const store = { state, refresh() {} }
  const created = createTransformCommands({ api, source, store })
  return { commands: created.commands, host, notifications }
}

test('命令：复制 / 阵列在「变换」组；空选禁用并说明', () => {
  const harness = makeCommandHarness({
    selection: null,
    selectionSet: { members: [], nodes: [] },
    document: sampleDocument(),
    locked: false,
  })
  const copy = harness.commands.find((command) => command.id === 'struct.model.transform.copy')
  const array = harness.commands.find((command) => command.id === 'struct.model.transform.array')
  assert.ok(copy !== undefined)
  assert.ok(array !== undefined)
  assert.equal(copy.group, 'transform')
  assert.equal(array.group, 'transform')
  assert.equal(copy.title(), translate('zh-CN', 'workbench.clone.title-command'))
  assert.equal(array.title(), translate('zh-CN', 'workbench.array.title-command'))
  assert.equal(copy.enabled(), false)
  assert.equal(array.enabled(), false)
  assert.match(copy.disabledReason(), /选中/)
  assert.match(array.disabledReason(), /选中/)
})

test('命令：选中构件后复制 / 阵列都启用；只选连接时复制启用、阵列禁用', () => {
  const member = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: false,
  })
  assert.equal(member.commands.find((c) => c.id === 'struct.model.transform.copy').enabled(), true)
  assert.equal(member.commands.find((c) => c.id === 'struct.model.transform.array').enabled(), true)

  const link = makeCommandHarness({
    ...linkSelection(),
    document: sampleDocument(),
    locked: false,
  })
  assert.equal(link.commands.find((c) => c.id === 'struct.model.transform.copy').enabled(), true)
  const array = link.commands.find((c) => c.id === 'struct.model.transform.array')
  assert.equal(array.enabled(), false)
  assert.match(array.disabledReason(), /选中/)
})

test('命令：锁定 / 求解中禁用；宿主缺接口时说明缺哪个端点', () => {
  const locked = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: true,
  })
  const copy = locked.commands.find((c) => c.id === 'struct.model.transform.copy')
  const array = locked.commands.find((c) => c.id === 'struct.model.transform.array')
  assert.equal(copy.enabled(), false)
  assert.match(copy.disabledReason(), /锁定/)
  assert.equal(array.enabled(), false)
  assert.match(array.disabledReason(), /锁定/)

  const solving = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: false,
    analysisStatus: { phase: 'solving' },
  })
  assert.match(
    solving.commands.find((c) => c.id === 'struct.model.transform.copy').disabledReason(),
    /求解/,
  )

  const doc = createStubDocument()
  const { api } = makeApi(doc, { document: () => sampleDocument() })
  const store = { state: { ...memberSelection(), document: sampleDocument(), locked: false }, refresh() {} }
  const created = createTransformCommands({ api, source: { document: () => sampleDocument() }, store })
  const noCopy = created.commands.find((c) => c.id === 'struct.model.transform.copy')
  const noArray = created.commands.find((c) => c.id === 'struct.model.transform.array')
  assert.equal(noCopy.enabled(), false)
  assert.match(noCopy.disabledReason(), /clone/)
  assert.equal(noArray.enabled(), false)
  assert.match(noArray.disabledReason(), /array/)
})

test('命令：run 打开复制 / 阵列窗口；锁定态 run 被拦', async () => {
  const doc = createStubDocument()
  const { source } = createCopySource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), document: sampleDocument(), locked: false }, refresh() {} }
  const { commands } = createTransformCommands({ api, source, store })
  commands.find((c) => c.id === 'struct.model.transform.copy').run()
  await flush(0)
  assert.equal(host.opened.length, 1)
  assert.equal(host.last().options.title, translate('zh-CN', 'workbench.clone.title'))
  host.last().handle.close()

  const lockedDoc = createStubDocument()
  const locked = makeApi(lockedDoc, source)
  const lockedStore = {
    state: { ...memberSelection(), document: sampleDocument(), locked: true },
    refresh() {},
  }
  const created = createTransformCommands({ api: locked.api, source, store: lockedStore })
  created.commands.find((c) => c.id === 'struct.model.transform.array').run()
  assert.equal(locked.host.opened.length, 0, '锁定态不打开窗口')
  assert.match(locked.notifications[0]?.message ?? '', /锁定/)
})
