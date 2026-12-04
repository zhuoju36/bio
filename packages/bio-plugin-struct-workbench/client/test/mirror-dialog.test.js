/**
 * 镜像复制对话框 + 功能区命令（P7.11）。
 *
 * 锁的是用户能看见 / 能算错的决策点：
 *
 *  - 快捷平面 X=0 / Y=0 / Z=0 的 point 恒为原点、自定义平面填 point + normal，
 *    法向零向量 / 非法数值在发请求前就报字段错误；
 *  - 影响预览走 `previewMirror`（dryRun），显示"将新建 N 构件、M 个非对称截面
 *    warning"，不写文档；
 *  - 预览说"会被拒绝"时「应用」禁用；参数非法时不发预览；
 *  - 应用 = `mirror`（写）：成功才关窗 + 刷新 + 回执；失败原地显示原因；
 *  - 命令：空选 / 锁定 / 求解中 / 宿主缺 mirror 接口时禁用并说明；
 *  - 命令 id / 标题 / 分组 / run 打开的窗口。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { translate } from '../i18n.js'
import {
  MIRROR_PLANE_MODES,
  buildMirrorPayload,
  describeMirrorPreview,
  openMirrorDialog,
} from '../mirror-dialog.js'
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

/** 镜像复制数据源替身：分别记录预览与写入调用。 */
function createMirrorSource(overrides = {}) {
  const calls = { previewMirror: [], mirror: [], reload: 0 }
  const counts = {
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
    asymmetricMembers: 0,
  }
  const source = {
    document: () => sampleDocument(),
    previewMirror: async (payload) => {
      calls.previewMirror.push(payload)
      return typeof overrides.previewMirror === 'function'
        ? overrides.previewMirror(payload)
        : {
            ok: true,
            action: 'mirror-copy',
            dryRun: true,
            counts,
            warnings: [],
            issues: [],
            blocked: [],
          }
    },
    mirror: async (payload) => {
      calls.mirror.push(payload)
      return typeof overrides.mirror === 'function'
        ? overrides.mirror(payload)
        : { ok: true, action: 'mirror-copy', counts, warnings: [], issues: [] }
    },
    reload: async () => {
      calls.reload += 1
    },
  }
  return { source, calls, counts }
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

/* ───────────────────── 纯函数：请求体 / 预览文案 ───────────────────── */

test('buildMirrorPayload：X / Y / Z 快捷平面的 point 恒为原点，options 显式三开关', () => {
  assert.deepEqual([...MIRROR_PLANE_MODES], ['x', 'y', 'z', 'custom'])
  for (const [mode, normal] of [
    ['x', [1, 0, 0]],
    ['y', [0, 1, 0]],
    ['z', [0, 0, 1]],
  ]) {
    const built = buildMirrorPayload({
      targets: { memberIds: [3] },
      planeMode: mode,
      copySupports: true,
      copyLoads: false,
      addToGroups: true,
    })
    assert.equal(built.ok, true)
    assert.deepEqual(built.payload, {
      targets: { memberIds: [3] },
      plane: { point: [0, 0, 0], normal },
      options: { copySupports: true, copyLoads: false, addToGroups: true },
    })
  }
})

test('buildMirrorPayload：自定义平面按米解析 point / normal；零法向与非法数值报字段错误', () => {
  const custom = buildMirrorPayload({
    targets: { memberIds: [3] },
    planeMode: 'custom',
    point: ['1', '2', '3'],
    normal: ['0', '1', '0'],
  })
  assert.equal(custom.ok, true)
  assert.deepEqual(custom.payload.plane, { point: [1, 2, 3], normal: [0, 1, 0] })

  const zeroNormal = buildMirrorPayload({
    targets: { memberIds: [3] },
    planeMode: 'custom',
    point: ['0', '0', '0'],
    normal: ['0', '0', '0'],
  })
  assert.equal(zeroNormal.ok, false)
  assert.equal(zeroNormal.errors[0]?.field, 'plane.normal')

  const badPoint = buildMirrorPayload({
    targets: { memberIds: [3] },
    planeMode: 'custom',
    point: ['', '0', '0'],
    normal: ['1', '0', '0'],
  })
  assert.equal(badPoint.ok, false)
  assert.equal(badPoint.errors[0]?.field, 'plane.point.x')

  const emptySelection = buildMirrorPayload({ targets: { memberIds: [] }, planeMode: 'x' })
  assert.equal(emptySelection.ok, false)
  assert.equal(emptySelection.errors[0]?.field, 'targets')
})

test('describeMirrorPreview：将新建计数 + 非对称截面 warning 计数', () => {
  const text = describeMirrorPreview({
    counts: {
      members: 2,
      links: 1,
      supports: 3,
      loads: 4,
      groups: 2,
      skipped: 1,
      asymmetricMembers: 2,
    },
  })
  assert.match(text, /将新建 2 构件、3 个带支座的节点、4 荷载条目/)
  assert.match(text, /1 条连接/)
  assert.match(text, /跳过 1 个锚点不在副本内的条目/)
  assert.match(text, /2 个非对称截面 warning/)
})

/* ───────────────────────── 对话框行为 ───────────────────────── */

test('镜像对话框：打开即算预览（X=0 快捷平面），应用 = mirror，成功关窗 + 刷新 + 回执', async () => {
  const doc = createStubDocument()
  const { source, calls } = createMirrorSource()
  const { api, host, notifications } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openMirrorDialog(api, { source, store })
  assert.equal(host.opened.length, 1)
  assert.equal(host.opened[0].options.title, translate('zh-CN', 'workbench.mirror.title'))
  await flush(0)
  assert.equal(calls.previewMirror.length, 1)
  assert.deepEqual(calls.previewMirror[0].targets, { memberIds: [3] })
  assert.deepEqual(calls.previewMirror[0].plane, { point: [0, 0, 0], normal: [1, 0, 0] })
  assert.deepEqual(calls.previewMirror[0].options, {
    copySupports: true,
    copyLoads: true,
    addToGroups: false,
  })
  assert.match(handle.body.textContent, /选中：1 个构件、0 条连接/)
  assert.match(handle.body.textContent, /将新建 1 构件、1 个带支座的节点、3 荷载条目/)
  // P155：说明从正文末尾挪到窗口标题下的 description（不再和正文重复）。
  assert.match(host.last().options.description, /镜像只是复制方式/)

  byClass(host.last().root, 'mirror-apply').dispatch('click')
  await flush(0)
  assert.equal(calls.mirror.length, 1)
  assert.deepEqual(calls.mirror[0].plane, { point: [0, 0, 0], normal: [1, 0, 0] })
  assert.equal(host.last().isClosed(), true, '成功后关窗')
  assert.equal(calls.reload, 1)
  assert.match(notifications[0]?.message ?? '', /已镜像复制 1 个构件、1 个带支座的节点、3 条荷载条目/)
})

test('镜像对话框：切自定义平面后输入进请求；切回快捷平面时 point 归零', async () => {
  const doc = createStubDocument()
  const { source, calls } = createMirrorSource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openMirrorDialog(api, { source, store })
  await flush(0)

  const mode = byClass(host.last().root, 'mirror-plane-mode')
  mode.value = 'custom'
  mode.dispatch('change')
  assert.equal(byClass(host.last().root, 'mirror-plane-custom').hidden, false, '自定义平面输入可见')
  for (const [selector, value] of [
    ['mirror-point-x', '1'],
    ['mirror-point-y', '0'],
    ['mirror-point-z', '0'],
    ['mirror-normal-x', '0'],
    ['mirror-normal-y', '1'],
    ['mirror-normal-z', '0'],
  ]) {
    const input = byClass(host.last().root, selector)
    input.value = value
    input.dispatch('input')
  }
  await flush(300)
  assert.deepEqual(calls.previewMirror.at(-1).plane, { point: [1, 0, 0], normal: [0, 1, 0] })

  mode.value = 'z'
  mode.dispatch('change')
  await flush(300)
  assert.deepEqual(calls.previewMirror.at(-1).plane, { point: [0, 0, 0], normal: [0, 0, 1] })
  assert.equal(byClass(host.last().root, 'mirror-plane-custom').hidden, true, '快捷平面隐藏自定义输入')
  handle.close()
})

test('镜像对话框：预览带非对称 warning / blocked 时分别显示并禁用应用', async () => {
  const doc = createStubDocument()
  const { source } = createMirrorSource({
    previewMirror: async () => ({
      ok: true,
      action: 'mirror-copy',
      counts: {
        members: 2,
        links: 0,
        supports: 0,
        loads: 0,
        groups: 0,
        skipped: 0,
        asymmetricMembers: 2,
      },
      warnings: ['镜像复制：2 根副本构件的截面不是双对称（槽钢 C200）。'],
      issues: [],
      blocked: [],
    }),
  })
  const first = makeApi(doc, source)
  const firstHandle = openMirrorDialog(first.api, {
    source,
    store: { state: { ...memberSelection(), locked: false } },
  })
  await flush(0)
  assert.match(firstHandle.body.textContent, /2 个非对称截面 warning/)
  assert.match(firstHandle.body.textContent, /不是双对称/)
  assert.equal(byClass(first.host.last().root, 'mirror-apply').disabled, false)
  firstHandle.close()

  const blocked = createMirrorSource({
    previewMirror: async () => ({
      ok: true,
      action: 'mirror-copy',
      counts: { members: 1, links: 0, supports: 0, loads: 0, groups: 0, skipped: 0, asymmetricMembers: 0 },
      warnings: [],
      issues: [],
      blocked: [
        {
          code: 'mirror-blocked-member-solid-not-supported',
          message: '构件 #3 是体块（solid），v1 不支持实体镜像复制。',
          field: 'targets.memberIds',
        },
      ],
    }),
  })
  const second = makeApi(doc, blocked.source)
  const secondHandle = openMirrorDialog(second.api, {
    source: blocked.source,
    store: { state: { ...memberSelection(), locked: false } },
  })
  await flush(0)
  assert.equal(byClass(second.host.last().root, 'mirror-apply').disabled, true)
  assert.match(secondHandle.body.textContent, /这次镜像复制会被拒绝/)
  assert.match(secondHandle.body.textContent, /体块/)
  secondHandle.close()
})

test('镜像对话框：写入失败不关窗并显示服务端原文', async () => {
  const doc = createStubDocument()
  const { source } = createMirrorSource({
    mirror: async () => ({
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: '模型已锁定：解锁后才能镜像复制模型。' },
    }),
  })
  const { api, host } = makeApi(doc, source)
  const handle = openMirrorDialog(api, {
    source,
    store: { state: { ...memberSelection(), locked: false } },
  })
  await flush(0)
  byClass(host.last().root, 'mirror-apply').dispatch('click')
  await flush(0)
  assert.equal(host.last().isClosed(), false, '失败不关窗')
  assert.match(handle.body.textContent, /模型已锁定/)
  handle.close()
})

test('镜像对话框：没有可镜像对象时不打开；宿主缺 mirror 接口给出可操作提示', () => {
  const doc = createStubDocument()
  const { source } = createMirrorSource()
  const empty = makeApi(doc, source)
  const result = openMirrorDialog(empty.api, {
    source,
    store: { state: { selection: null, selectionSet: { members: [], nodes: [] }, locked: false } },
  })
  assert.equal(result, undefined)
  assert.equal(empty.host.opened.length, 0)
  assert.match(empty.notifications[0]?.message ?? '', /没有选中可镜像复制/)

  const unavailable = makeApi(doc, source)
  const noApi = openMirrorDialog(unavailable.api, {
    source: { document: () => sampleDocument() },
    store: {},
  })
  assert.equal(noApi, undefined)
  assert.match(unavailable.notifications[0]?.message ?? '', /mirror/)
})

/* ───────────────────────── 功能区命令 ───────────────────────── */

function makeCommandHarness(state, source = createMirrorSource().source) {
  const doc = createStubDocument()
  const { api, host, notifications } = makeApi(doc, source)
  const store = { state, refresh() {} }
  const created = createTransformCommands({ api, source, store })
  return { commands: created.commands, host, notifications }
}

test('命令：镜像复制在「变换」组；空选 / 只选节点时禁用并说明', () => {
  const harness = makeCommandHarness({
    selection: null,
    selectionSet: { members: [], nodes: [] },
    document: sampleDocument(),
    locked: false,
  })
  const mirror = harness.commands.find((command) => command.id === 'struct.model.transform.mirror')
  assert.ok(mirror !== undefined)
  assert.equal(mirror.group, 'transform')
  // P313：变换组整体后移到 50s，镜像 order 54；组内按钮统一改小按钮。
  assert.equal(mirror.order, 54)
  assert.equal(mirror.size, 'small')
  assert.equal(mirror.title(), translate('zh-CN', 'workbench.mirror.title-command'))
  assert.equal(mirror.enabled(), false)
  assert.match(mirror.disabledReason(), /选中/)

  const nodeOnly = makeCommandHarness({
    selection: { kind: 'node', id: 1 },
    selectionSet: { members: [], nodes: [1] },
    document: sampleDocument(),
    locked: false,
  })
  const nodeMirror = nodeOnly.commands.find((c) => c.id === 'struct.model.transform.mirror')
  assert.equal(nodeMirror.enabled(), false, '节点不是文档实体，不能镜像复制')
})

test('命令：选中构件或连接时镜像复制启用；锁定 / 求解中禁用', () => {
  const member = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: false,
  })
  assert.equal(
    member.commands.find((c) => c.id === 'struct.model.transform.mirror').enabled(),
    true,
  )

  const link = makeCommandHarness({
    ...linkSelection(),
    document: sampleDocument(),
    locked: false,
  })
  assert.equal(link.commands.find((c) => c.id === 'struct.model.transform.mirror').enabled(), true)

  const locked = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: true,
  })
  const lockedMirror = locked.commands.find((c) => c.id === 'struct.model.transform.mirror')
  assert.equal(lockedMirror.enabled(), false)
  assert.match(lockedMirror.disabledReason(), /锁定/)

  const solving = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: false,
    analysisStatus: { phase: 'solving' },
  })
  assert.match(
    solving.commands.find((c) => c.id === 'struct.model.transform.mirror').disabledReason(),
    /求解/,
  )
})

test('命令：宿主缺 mirror 接口时说明缺哪个端点；run 打开镜像窗口；锁定态 run 被拦', async () => {
  const doc = createStubDocument()
  const { api } = makeApi(doc, { document: () => sampleDocument() })
  const store = {
    state: { ...memberSelection(), document: sampleDocument(), locked: false },
    refresh() {},
  }
  const created = createTransformCommands({
    api,
    source: { document: () => sampleDocument(), clone: async () => ({}), array: async () => ({}) },
    store,
  })
  const missing = created.commands.find((c) => c.id === 'struct.model.transform.mirror')
  assert.equal(missing.enabled(), false)
  assert.match(missing.disabledReason(), /mirror/)

  const hostDoc = createStubDocument()
  const { source } = createMirrorSource()
  const harness = makeApi(hostDoc, source)
  const enabledStore = {
    state: { ...memberSelection(), document: sampleDocument(), locked: false },
    refresh() {},
  }
  const commands = createTransformCommands({ api: harness.api, source, store: enabledStore })
  commands.commands.find((c) => c.id === 'struct.model.transform.mirror').run()
  await flush(0)
  assert.equal(harness.host.opened.length, 1)
  assert.equal(harness.host.last().options.title, translate('zh-CN', 'workbench.mirror.title'))
  harness.host.last().handle.close()

  const lockedDoc = createStubDocument()
  const locked = makeApi(lockedDoc, source)
  const lockedStore = {
    state: { ...memberSelection(), document: sampleDocument(), locked: true },
    refresh() {},
  }
  const lockedCommands = createTransformCommands({
    api: locked.api,
    source,
    store: lockedStore,
  })
  lockedCommands.commands.find((c) => c.id === 'struct.model.transform.mirror').run()
  assert.equal(locked.host.opened.length, 0, '锁定态不打开窗口')
  assert.match(locked.notifications[0]?.message ?? '', /锁定/)
})
