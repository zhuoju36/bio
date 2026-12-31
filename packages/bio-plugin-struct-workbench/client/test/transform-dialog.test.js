/**
 * 三维变换对话框 + 功能区命令的测试（P7.9）。
 *
 * 锁的是用户能看见 / 能算错的决策点：
 *
 *  - 当前选择 → `targets`（构件 / 派生结点 → 坐标 / 连接）与摘要数字；
 *  - 长度单位换算（m ↔ mm）只改**显示值**，请求体永远是米；旋转角是度；
 *  - "移动到点" = 目标点 − 选择包围盒中心；"包围盒中心" pivot 省略不给；
 *  - 影响预览走 `previewTransform`（dryRun），与写入口是两个方法；
 *  - 预览说"会被拒绝"时「应用」禁用；参数非法时不发预览；
 *  - 应用成功才关窗 + 刷新 + 回执；失败原地显示原因；
 *  - 命令：空选禁用并说明、锁定态仍能打开查看、求解中禁用、打开时带初始 tab。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { translate } from '../i18n.js'
import {
  buildTransformPayload,
  convertUnitValue,
  describeTransformPreview,
  openTransformDialog,
  selectionAnchor,
  selectionPoints,
  selectionTargets,
} from '../transform-dialog.js'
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
        if (typeof options.onBeforeClose === 'function' && options.onBeforeClose() === false) return
        closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer, isClosed: () => closed })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

/** 变换数据源替身：分开记 previewTransform（读）与 transform（写）的调用。 */
function createTransformSource(overrides = {}) {
  const calls = { preview: [], apply: [], reload: 0 }
  const source = {
    document: () => sampleDocument(),
    previewTransform: async (payload) => {
      calls.preview.push(payload)
      return typeof overrides.preview === 'function'
        ? overrides.preview(payload)
        : {
            ok: true,
            action: 'transform',
            kind: payload.kind,
            dryRun: true,
            counts: {
              joints: 2,
              members: 1,
              points: 2,
              links: 0,
              rigidLinks: 0,
              isolatedNodes: 0,
              groupRefs: 0,
              splitNodes: 2,
              mergedNodes: 0,
            },
            warnings: ['有 2 个共享节点被拆开：未选中的对象留在原坐标，选中的对象移到新坐标（撤销一步可整体回退）。'],
            issues: [],
            blocked: [],
          }
    },
    transform: async (payload) => {
      calls.apply.push(payload)
      return typeof overrides.apply === 'function'
        ? overrides.apply(payload)
        : {
            ok: true,
            action: 'transform',
            kind: payload.kind,
            counts: { members: 1, splitNodes: 2, joints: 2, links: 0, rigidLinks: 0, isolatedNodes: 0, groupRefs: 0, mergedNodes: 0, points: 2 },
            warnings: [],
            issues: [],
          }
    },
    reload: async () => {
      calls.reload += 1
    },
  }
  return { source, calls }
}

function makeApi(doc, source, extra = {}) {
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
    ...extra,
  }
  return { api, host, notifications, statuses }
}

/** 选中夹具里的 B1（构件 3）：它的两个端点 (0,0,4) / (6,0,4) 与柱共享。 */
function memberSelection() {
  return { selection: { kind: 'member', id: 3 }, selectionSet: { members: [3], nodes: [] } }
}

function flush(milliseconds = 0) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

/* ───────────────────── 纯函数：选择 → targets ───────────────────── */

test('selectionTargets：构件 + 结点 + 主选中连接 → memberIds / jointIds / linkIds', () => {
  const document = sampleDocument()
  // 结点 (0,0,4) 是派生结点表里的第 2 个（顺序按构件顺序首次出现）。
  const chosen = selectionTargets(
    document,
    { kind: 'link', id: 9 },
    { members: [3], nodes: [2] },
  )
  assert.deepEqual(chosen.targets.memberIds, [3])
  assert.deepEqual(chosen.targets.linkIds, [9])
  // 结点按 **joint id** 提交（不再换成坐标）：拆开后的同坐标 joint 才能分别选中。
  assert.deepEqual(chosen.targets.jointIds, [2])
  assert.equal('points' in chosen.targets, false)
  assert.equal(chosen.memberCount, 1)
  assert.equal(chosen.nodeCount, 1)
  assert.equal(chosen.linkCount, 1)
})

test('selectionTargets：畸形选择（重复 id / 非正整数 / 坏结点 id）不会造出无效目标', () => {
  const chosen = selectionTargets(
    sampleDocument(),
    { kind: 'member', id: 0 },
    { members: [3, 3, 0, -1, 'abc'], nodes: [999, null] },
  )
  assert.deepEqual(chosen.targets.memberIds, [3])
  assert.equal('jointIds' in chosen.targets, false, '不存在的 joint id 不能变成目标')
  assert.equal('linkIds' in chosen.targets, false)
  assert.equal(chosen.nodeCount, 0)
})

test('selectionPoints / selectionAnchor：包围盒中心按构件全部控制点算（含角点 / 顶点）', () => {
  const document = sampleDocument()
  const points = selectionPoints(document, { memberIds: [3] })
  assert.deepEqual(points, [
    [0, 0, 4],
    [6, 0, 4],
  ])
  assert.deepEqual(selectionAnchor(points), [3, 0, 4])
  assert.equal(selectionAnchor([]), undefined)
})

/* ───────────────────── 纯函数：请求体 ───────────────────── */

test('buildTransformPayload：平移按米直传；毫米按 0.001 换算成米', () => {
  const metric = buildTransformPayload({
    kind: 'translate',
    targets: { memberIds: [3] },
    mode: 'auto',
    unit: 'm',
    delta: ['1', '2', '3'],
  })
  assert.equal(metric.ok, true)
  assert.deepEqual(metric.payload, {
    kind: 'translate',
    targets: { memberIds: [3] },
    mode: 'auto',
    delta: [1, 2, 3],
  })

  const millimetre = buildTransformPayload({
    kind: 'translate',
    targets: { memberIds: [3] },
    mode: 'linked',
    unit: 'mm',
    delta: ['1000', '0', '-500'],
  })
  assert.equal(millimetre.ok, true)
  assert.deepEqual(millimetre.payload.delta, [1, 0, -0.5])
  assert.equal(millimetre.payload.mode, 'linked')
})

test('buildTransformPayload：移动到点 = 目标点 − 选择包围盒中心（按单位换算）', () => {
  const result = buildTransformPayload({
    kind: 'translate',
    targets: { memberIds: [3] },
    mode: 'auto',
    unit: 'mm',
    moveTo: true,
    anchor: [3, 0, 4],
    to: ['4000', '0', '4000'],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.payload.delta, [1, 0, 0])
})

test('buildTransformPayload：旋转 pivot 三态 / 轴预设 / 自定义向量 / 角度用度', () => {
  const bbox = buildTransformPayload({
    kind: 'rotate',
    targets: { all: true },
    mode: 'auto',
    unit: 'm',
    pivotMode: 'bbox',
    axisMode: 'z',
    angle: '90',
  })
  assert.equal(bbox.ok, true)
  assert.equal('pivot' in bbox.payload, false, '包围盒中心 = 省略 pivot，由服务端算')
  assert.deepEqual(bbox.payload.axis, [0, 0, 1])
  assert.equal(bbox.payload.angle, 90)

  const origin = buildTransformPayload({
    kind: 'rotate',
    targets: { all: true },
    unit: 'm',
    pivotMode: 'origin',
    axisMode: 'x',
    angle: '-45',
  })
  assert.deepEqual(origin.payload.pivot, [0, 0, 0])
  assert.deepEqual(origin.payload.axis, [1, 0, 0])
  assert.equal(origin.payload.angle, -45)

  const point = buildTransformPayload({
    kind: 'rotate',
    targets: { all: true },
    unit: 'mm',
    pivotMode: 'point',
    pivot: ['2000', '0', '4000'],
    axisMode: 'custom',
    axis: ['0', '1', '1'],
    angle: '30',
  })
  assert.equal(point.ok, true)
  assert.deepEqual(point.payload.pivot, [2, 0, 4])
  assert.deepEqual(point.payload.axis, [0, 1, 1])
})

test('buildTransformPayload：零轴 / 非数字显式报错（不猜 0 / 不静默用默认轴）', () => {
  const zero = buildTransformPayload({
    kind: 'rotate',
    targets: { all: true },
    unit: 'm',
    pivotMode: 'bbox',
    axisMode: 'custom',
    axis: ['0', '0', '0'],
    angle: '90',
  })
  assert.equal(zero.ok, false)
  assert.equal(zero.errors[0]?.field, 'axis')
  assert.match(zero.errors[0]?.message ?? '', /零向量/)

  const bad = buildTransformPayload({
    kind: 'translate',
    targets: { all: true },
    unit: 'm',
    delta: ['abc', '0', '0'],
  })
  assert.equal(bad.ok, false)
  assert.equal(bad.errors[0]?.field, 'delta.x')

  const noAnchor = buildTransformPayload({
    kind: 'translate',
    targets: { all: true },
    unit: 'm',
    moveTo: true,
    to: ['1', '1', '1'],
  })
  assert.equal(noAnchor.ok, false)
  assert.equal(noAnchor.errors[0]?.field, 'anchor')
})

test('convertUnitValue：m → mm 乘 1000、mm → m 除 1000（保持物理量）', () => {
  assert.equal(convertUnitValue('1.5', 'm', 'mm'), '1500')
  assert.equal(convertUnitValue('1500', 'mm', 'm'), '1.5')
  assert.equal(convertUnitValue('', 'm', 'mm'), '')
  assert.equal(convertUnitValue('abc', 'm', 'mm'), 'abc')
})

test('describeTransformPreview：数字全部来自服务端计数，拆开 / 合并 / 连接 / 组引用都写出来', () => {
  const text = describeTransformPreview('translate', {
    counts: {
      joints: 3,
      members: 2,
      points: 4,
      links: 1,
      rigidLinks: 1,
      isolatedNodes: 0,
      groupRefs: 2,
      splitNodes: 2,
      mergedNodes: 1,
    },
  })
  assert.match(text, /移动 2 个构件、3 个节点/)
  assert.match(text, /拆开 2 处共享节点/)
  assert.match(text, /与 1 个已有节点合并/)
  assert.match(text, /移动 2 条连接/)
  assert.match(text, /重写 2 个组节点引用/)
})

/* ───────────────────── 对话框 ───────────────────── */

test('对话框：打开即预演（previewTransform 带 targets），并显示影响与 warning', async () => {
  const doc = createStubDocument()
  const { source, calls } = createTransformSource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }

  const handle = openTransformDialog(api, { source, store })
  assert.equal(host.opened.length, 1)
  // P155：短表单改用 standard 档（520 宽）+ 460 高，避免大窗口小内容。
  assert.equal(host.opened[0].options.size, 'standard')
  assert.equal(host.opened[0].options.height, 460)
  await flush(0)
  assert.equal(calls.preview.length, 1)
  assert.deepEqual(calls.preview[0].targets, { memberIds: [3] })
  assert.equal(calls.preview[0].kind, 'translate')
  assert.equal(calls.preview[0].mode, 'auto')
  assert.match(handle.body.textContent, /选中：1 个构件、0 个节点、0 条连接/)
  assert.match(handle.body.textContent, /移动 1 个构件、2 个节点/)
  assert.match(handle.body.textContent, /拆开 2 处共享节点/)
  assert.match(handle.body.textContent, /共享节点被拆开/)
  handle.close()
})

test('对话框：锁定态仍可打开查看，应用禁用；解锁后恢复', async () => {
  const doc = createStubDocument()
  const { source } = createTransformSource()
  const { api, host } = makeApi(doc, source)
  const listeners = new Set()
  const store = {
    state: { ...memberSelection(), locked: true },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setLocked(next) {
      store.state.locked = next
      for (const listener of [...listeners]) listener()
    },
  }
  const handle = openTransformDialog(api, { source, store })
  await flush(0)
  assert.equal(byClass(host.last().root, 'transform-apply').disabled, true)
  assert.notEqual(byClass(host.last().root, 'transform-dx-x').disabled, true)

  store.setLocked(false)
  assert.notEqual(byClass(host.last().root, 'transform-apply').disabled, true)
  handle.close()
})

test('对话框：应用 = transform（写），成功后关窗 + 刷新 + 回执', async () => {
  const doc = createStubDocument()
  const { source, calls } = createTransformSource()
  const { api, host, notifications } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openTransformDialog(api, { source, store })
  await flush(0)

  const dx = byClass(host.last().root, 'transform-dx-x')
  dx.value = '0'
  dx.dispatch('input')
  const dz = byClass(host.last().root, 'transform-dx-z')
  dz.value = '1'
  dz.dispatch('input')
  await flush(300)

  byClass(host.last().root, 'transform-apply').dispatch('click')
  await flush(0)
  assert.equal(calls.apply.length, 1)
  assert.deepEqual(calls.apply[0].delta, [0, 0, 1])
  assert.equal(host.last().isClosed(), true, '成功后关窗')
  assert.equal(calls.reload, 1, '关闭后刷新工作台快照')
  assert.match(notifications[0]?.message ?? '', /已移动 1 个构件（拆开 2 节点）/)
})

test('对话框：预览说"会被拒绝"时禁用「应用」并显示原因', async () => {
  const doc = createStubDocument()
  const { source, calls } = createTransformSource({
    preview: async (payload) => ({
      ok: true,
      kind: payload.kind,
      counts: { joints: 1, members: 1, points: 1, links: 0, rigidLinks: 0, isolatedNodes: 0, groupRefs: 0, splitNodes: 0, mergedNodes: 0 },
      warnings: [],
      issues: [],
      blocked: [{ code: 'transform-blocked-member-degenerate', message: '构件 #3 变成零长度。', field: 'member:3' }],
    }),
  })
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openTransformDialog(api, { source, store })
  await flush(0)
  assert.equal(calls.preview.length, 1)
  assert.equal(byClass(host.last().root, 'transform-apply').disabled, true)
  assert.match(handle.body.textContent, /这次变换会被拒绝/)
  assert.match(handle.body.textContent, /零长度/)
  handle.close()
})

test('对话框：参数非法（空值 / 非数字）时不发预览、禁用应用', async () => {
  const doc = createStubDocument()
  const { source, calls } = createTransformSource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openTransformDialog(api, { source, store })
  await flush(0)
  assert.equal(calls.preview.length, 1)

  const dx = byClass(host.last().root, 'transform-dx-x')
  dx.value = ''
  dx.dispatch('input')
  await flush(300)
  assert.equal(calls.preview.length, 1, '非法参数不发预览')
  assert.equal(byClass(host.last().root, 'transform-apply').disabled, true)
  assert.match(handle.body.textContent, /不是有效数字/)
  handle.close()
})

test('对话框：切换单位把已填位移换算成新单位（1 m → 1000 mm）', async () => {
  const doc = createStubDocument()
  const { source } = createTransformSource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openTransformDialog(api, { source, store })
  await flush(0)
  const dx = byClass(host.last().root, 'transform-dx-x')
  dx.value = '1'
  dx.dispatch('input')

  const unit = byClass(host.last().root, 'transform-unit')
  unit.value = 'mm'
  unit.dispatch('change')
  await flush(300)
  assert.equal(dx.value, '1000')
  assert.notEqual(byClass(host.last().root, 'transform-apply').disabled, true)
  handle.close()
})

test('对话框：旋转 tab 打开时轴默认 Z、角度默认 90，应用发 rotate', async () => {
  const doc = createStubDocument()
  const { source, calls } = createTransformSource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openTransformDialog(api, { source, store, initial: 'rotate' })
  await flush(0)
  assert.equal(calls.preview[0].kind, 'rotate')
  assert.deepEqual(calls.preview[0].axis, [0, 0, 1])
  assert.equal(calls.preview[0].angle, 90)
  assert.equal('pivot' in calls.preview[0], false, '默认 pivot = 包围盒中心（省略）')

  byClass(host.last().root, 'transform-apply').dispatch('click')
  await flush(0)
  assert.equal(calls.apply[0].kind, 'rotate')
  assert.equal(host.last().isClosed(), true)
})

test('对话框：旋转中心 / 轴的下拉值进入请求（必须每次现读，不能只用打开时的默认）', async () => {
  const doc = createStubDocument()
  const { source, calls } = createTransformSource()
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openTransformDialog(api, { source, store, initial: 'rotate' })
  await flush(0)

  const pivot = byClass(host.last().root, 'transform-pivot-mode')
  pivot.value = 'origin'
  pivot.dispatch('change')
  await flush(300)
  assert.deepEqual(calls.preview.at(-1).pivot, [0, 0, 0], '选"全局原点"后请求带 pivot=[0,0,0]')

  const axis = byClass(host.last().root, 'transform-axis-mode')
  axis.value = 'custom'
  axis.dispatch('change')
  const ax = byClass(host.last().root, 'transform-axis-x')
  ax.value = '0'
  ax.dispatch('input')
  const ay = byClass(host.last().root, 'transform-axis-y')
  ay.value = '1'
  ay.dispatch('input')
  await flush(300)
  assert.deepEqual(calls.preview.at(-1).axis, [0, 1, 1], '自定义向量进入请求')
  handle.close()
})

test('对话框：写入失败（锁定 / 会被拒绝）不关窗，原地显示服务端原因', async () => {
  const doc = createStubDocument()
  const { source } = createTransformSource({
    apply: async () => ({
      ok: false,
      issues: [],
      error: { code: 'model-locked', message: '模型已锁定：解锁后才能变换模型。' },
    }),
  })
  const { api, host } = makeApi(doc, source)
  const store = { state: { ...memberSelection(), locked: false } }
  const handle = openTransformDialog(api, { source, store })
  await flush(0)
  byClass(host.last().root, 'transform-apply').dispatch('click')
  await flush(0)
  assert.equal(host.last().isClosed(), false, '失败不关窗')
  assert.match(handle.body.textContent, /模型已锁定/)
  handle.close()
})

test('对话框：没有选中对象时不打开（给出可操作提示）', () => {
  const doc = createStubDocument()
  const { source } = createTransformSource()
  const { api, host, notifications } = makeApi(doc, source)
  const store = { state: { selection: null, selectionSet: { members: [], nodes: [] }, locked: false } }
  const result = openTransformDialog(api, { source, store })
  assert.equal(result, undefined)
  assert.equal(host.opened.length, 0)
  assert.match(notifications[0]?.message ?? '', /没有选中可变换的对象/)
})

/* ───────────────────── 功能区命令 ───────────────────── */

function makeCommandHarness(state, sourceOverrides = {}) {
  const doc = createStubDocument()
  const { source, calls } = createTransformSource(sourceOverrides)
  const store = { state, refresh() {} }
  const { api, host, notifications } = makeApi(doc, source)
  const created = createTransformCommands({ api, source, store })
  return { commands: created.commands, api, host, notifications, calls, store }
}

test('命令：空选禁用并说明原因；选中构件后启用', () => {
  const empty = makeCommandHarness({
    selection: null,
    selectionSet: { members: [], nodes: [] },
    document: sampleDocument(),
    locked: false,
  })
  const translateCommand = empty.commands.find((command) => command.id === 'struct.model.transform.translate')
  assert.ok(translateCommand !== undefined)
  assert.equal(translateCommand.enabled(), false)
  assert.match(translateCommand.disabledReason(), /选中/)

  const selected = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: false,
  })
  const rotateCommand = selected.commands.find((command) => command.id === 'struct.model.transform.rotate')
  assert.equal(rotateCommand.enabled(), true)
})

test('命令：锁定仍可打开；求解中禁用', () => {
  const locked = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: true,
  })
  const command = locked.commands[0]
  assert.equal(command.enabled(), true)

  const solving = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: false,
    analysisStatus: { phase: 'solving' },
  })
  assert.equal(solving.commands[0].enabled(), false)
  assert.match(solving.commands[0].disabledReason(), /求解/)
})

test('命令：run 打开对应初始 tab；锁定态仍打开查看', () => {
  const selected = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: false,
  })
  const move = selected.commands.find((command) => command.id === 'struct.model.transform.translate')
  move.run()
  assert.equal(selected.host.opened.length, 1)
  assert.equal(selected.host.last().options.title, translate('zh-CN', 'workbench.transform.title'))

  const locked = makeCommandHarness({
    ...memberSelection(),
    document: sampleDocument(),
    locked: true,
  })
  locked.commands[0].run()
  assert.equal(locked.host.opened.length, 1, '锁定态仍可打开窗口查看参数')
  assert.equal(locked.host.opened[0].options.title, translate('zh-CN', 'workbench.transform.title'))
})

test('命令：宿主缺 transform 接口时禁用并说明', () => {
  const api = { openDialog: () => {}, notify() {}, structWorkbench: {} }
  const store = {
    state: { ...memberSelection(), document: sampleDocument(), locked: false },
    refresh() {},
  }
  const source = { document: () => sampleDocument() }
  const created = createTransformCommands({ api, source, store })
  assert.equal(created.commands[0].enabled(), false)
  assert.match(created.commands[0].disabledReason(), /\/api\/struct\/transform/)
})

test('命令：多选 id 去重（重复 / 非法值不阻塞），选择集合替换后启用态立即更新', () => {
  const document = sampleDocument()
  const store = {
    state: {
      document,
      selection: { kind: 'node', id: 1 },
      selectionSet: { members: [3, 3, 0, -1, 2.5, 'x'], nodes: [2, 2, 0] },
      locked: false,
    },
    refresh() {},
  }
  const source = {
    document: () => document,
    transform() {},
    clone() {},
    array() {},
    mirror() {},
  }
  const created = createTransformCommands({ api: { notify() {} }, source, store })
  const copy = created.commands.find((command) => command.id === 'struct.model.transform.copy')
  const translate = created.commands.find(
    (command) => command.id === 'struct.model.transform.translate',
  )
  assert.equal(copy.enabled(), true, '重复构件 id 去重后仍有可复制构件')
  assert.equal(translate.enabled(), true, '结点集合去重后仍可变换（主选中补入）')

  store.state.selection = null
  store.state.selectionSet = { members: [0, -1, 2.5, 'x'], nodes: [0, -2, 1.5] }
  assert.equal(copy.enabled(), false, '非法 id 不构成选择')
  assert.equal(translate.enabled(), false)

  store.state.selectionSet = { members: [3], nodes: [] }
  assert.equal(copy.enabled(), true, '选择集合对象替换后缓存必须失效并重算')
})
