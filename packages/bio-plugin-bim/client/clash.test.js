/**
 * M3 碰撞检查客户端单测：请求体（含 M2 变换）、store 持久化、结果面板与
 * 对话框交互、点击定位。
 *
 * 用 `test-support.js` 的内存假宿主 + 一个假 clash 客户端：服务端计算不在
 * 这里测（`bio-plugin-ifc/src/clash.test.ts` 覆盖引擎与 HTTP）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimClashClient } from './bim-api.js'
import { clashCheckDialog } from './bim-dialogs.js'
import {
  CLASH_PANEL_ID,
  CLASH_TAB_KEY,
  createClashDockTab,
  createClashPanel,
} from './clash-panel.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { BIM_CLASH_GROUP, createBimRibbonCommands } from './ribbon.js'
import { createProjectStore } from './project-store.js'
import {
  COLUMN_ID,
  WALL_ID,
  createFakeBimHostWithTwoLinks,
  waitFor,
} from './test-support.js'

const ARCH_PATH = '/tmp/建筑.ifc'
const STRUCT_PATH = '/tmp/结构.ifc'
const PROJECT_PATH = '/tmp/碰撞项目.biobim.json'

/** 典型宿主响应：一条硬碰撞 + 一条间隙。 */
function clashResponse(overrides = {}) {
  return {
    ok: true,
    clashes: [
      {
        id: 'clash-1',
        linkA: 'lnk-1',
        elementA: WALL_ID,
        linkB: 'lnk-2',
        elementB: COLUMN_ID,
        kind: 'hard',
        point: [1.25, 0.5, 1.5],
        severity: 'high',
      },
      {
        id: 'clash-2',
        linkA: 'lnk-1',
        elementA: WALL_ID,
        linkB: 'lnk-2',
        elementB: COLUMN_ID,
        kind: 'clearance',
        point: [2, 0.5, 1.5],
        distance: 0.04,
        severity: 'low',
      },
    ],
    stats: {
      links: 2,
      linkA: 'lnk-1',
      linkB: 'lnk-2',
      elementsA: 1,
      elementsB: 1,
      pairCandidates: 2,
      pairsTested: 2,
      trianglesTested: 24,
      elapsedMs: 12,
      coordinateSpace: 'aligned',
      truncated: false,
      truncationReasons: [],
    },
    ...overrides,
  }
}

function createFakeClashClient(responder = () => clashResponse()) {
  const calls = []
  return {
    calls,
    async run(request) {
      calls.push(request)
      return responder(request)
    },
  }
}

function createStore(options = {}) {
  const host = options.host ?? createFakeBimHostWithTwoLinks()
  const notifications = []
  const clashClient = options.clashClient ?? createFakeClashClient()
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
    clashClient,
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  return { host, store, notifications, clashClient }
}

async function importTwo(store) {
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  await store.importLink(STRUCT_PATH, { displayName: '结构', discipline: 'struct' })
  assert.ok(
    await waitFor(() => store.getState().links.length === 2 && store.getState().status === 'open'),
    '两个链接应挂进项目',
  )
  assert.ok(
    await waitFor(() =>
      store.getState().links.every(
        (link) => link.index !== null && link.geometry.loading === false,
      ),
    ),
    '两个链接的几何都应加载完成',
  )
}

function buttonOf(handle, label) {
  const buttons = collectElements(handle.footer, (element) => element.tagName === 'BUTTON')
  const found = buttons.find((element) => String(element.textContent) === label)
  assert.ok(found !== undefined, `缺少按钮「${label}」`)
  return found
}

function createDialogApi(notifications = []) {
  const opened = []
  const api = {
    openDialog(options) {
      const doc = createStubDocument()
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      root.append(body, footer)
      const handle = {
        root,
        body,
        footer,
        closed: false,
        error: null,
        close() {
          handle.closed = true
        },
        setError(message) {
          handle.error = message
        },
      }
      opened.push({ options, handle, doc })
      return handle
    },
    notify(message, kind) {
      notifications.push({ message, kind })
    },
  }
  return { api, opened }
}

test('bim-api：碰撞客户端 POST /api/bim/clash（请求体原样、错误带 code）', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => JSON.stringify({ ok: true, clashes: [], stats: { links: 2 } }),
    }
  }
  const client = createBimClashClient({ fetchImpl })
  const request = {
    linkA: 'lnk-1',
    linkB: 'lnk-2',
    clearance: 0.05,
    transformA: { translate: [0, 0, 0], rotateZ: 0, scale: 1, unitScale: 1 },
  }
  const response = await client.run(request)
  assert.equal(response.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/bim/clash')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), request)
})

test('store：碰撞请求带两条链接当前的对齐变换；结果与统计进状态并置脏', async () => {
  const { store, clashClient } = createStore()
  await importTwo(store)
  assert.equal(store.setLinkTransform('lnk-2', { translate: [5, 0, 0], rotateZ: 0, scale: 1 }), true)
  const result = await store.runClashCheck({
    linkA: 'lnk-1',
    linkB: 'lnk-2',
    clearance: 0.05,
  })
  assert.ok(Array.isArray(result))
  assert.equal(clashClient.calls.length, 1)
  const request = clashClient.calls[0]
  assert.equal(request.linkA, 'lnk-1')
  assert.equal(request.linkB, 'lnk-2')
  assert.equal(request.clearance, 0.05)
  assert.deepEqual(request.transformA, {
    translate: [0, 0, 0],
    rotateZ: 0,
    scale: 1,
    unitScale: 1,
  })
  assert.deepEqual(request.transformB, {
    translate: [5, 0, 0],
    rotateZ: 0,
    scale: 1,
    unitScale: 1,
  })

  const state = store.getState()
  assert.equal(state.clashes.length, 2)
  assert.equal(state.clashes[0].kind, 'hard')
  assert.equal(state.clashStatus, 'idle')
  assert.equal(state.dirty, true)
  assert.equal(state.clashStats.elapsedMs, 12)
  assert.equal(state.clashStats.coordinateSpace, 'aligned')
  store.dispose()
})

test('store：clearClashes 清空并置脏；运行中的重复提交被拒绝', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const clashClient = createFakeClashClient(() => gate)
  const { store, notifications } = createStore({ clashClient })
  await importTwo(store)
  const running = store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2' })
  assert.ok(await waitFor(() => store.getState().clashStatus === 'running'))
  const second = await store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2' })
  assert.equal(second, null)
  assert.ok(notifications.some((item) => /正在进行中/.test(item.message)))
  release(clashResponse())
  await running
  assert.equal(store.getState().clashes.length, 2)
  assert.equal(store.clearClashes(), true)
  assert.equal(store.getState().clashes.length, 0)
  assert.equal(store.clearClashes(), false)
  store.dispose()
})

test('持久化：保存 → 新建 → 打开，view.clashes 恢复', async () => {
  const { host, store } = createStore()
  await importTwo(store)
  await store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2' })
  assert.equal(store.getState().clashes.length, 2)
  const saved = await store.saveProject(PROJECT_PATH)
  assert.equal(saved, true)
  const raw = JSON.parse(host.projectFiles.get(PROJECT_PATH))
  assert.equal(raw.view.clashes.length, 2)
  assert.deepEqual(raw.view.clashes[0].point, [1.25, 0.5, 1.5])

  store.newProject()
  assert.equal(store.getState().clashes.length, 0)
  const opened = await store.openProject(PROJECT_PATH)
  assert.equal(opened, true)
  assert.ok(await waitFor(() => store.getState().links.length === 2))
  assert.equal(store.getState().clashes.length, 2)
  assert.equal(store.getState().clashes[0].id, 'clash-1')
  assert.equal(store.getState().clashes[1].kind, 'clearance')
  store.dispose()
})

test('focusClash：跨链接选中两个构件 + 相机飞向碰撞点', async () => {
  const { store } = createStore()
  await importTwo(store)
  await store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2' })
  const focused = []
  store.registerViewport({
    focusPoint(point) {
      focused.push(point)
      return true
    },
  })
  assert.equal(store.focusClash('clash-1'), true)
  assert.deepEqual(focused, [[1.25, 0.5, 1.5]])
  const selection = store.getSelection()
  assert.equal(selection.entries.length, 2)
  assert.deepEqual(
    selection.entries.map((entry) => entry.linkId).sort(),
    ['lnk-1', 'lnk-2'],
  )
  assert.equal(store.focusClash('clash-404'), false)
  store.dispose()
})

test('结果面板：空态/计数/行内容；点击一行触发定位', async () => {
  const { store } = createStore()
  await importTwo(store)
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const panel = createClashPanel(store, {})
  assert.equal(panel.id, CLASH_PANEL_ID)
  const dispose = panel.mount(container)
  const empty = collectElements(container, (element) => element.dataset.bimClashEmpty !== undefined)[0]
  assert.ok(empty !== undefined)
  assert.equal(empty.hidden, false)
  assert.match(String(empty.textContent), /还没有碰撞结果/)

  await store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2' })
  const rows = collectElements(container, (element) => element.dataset.bimClash !== undefined)
  assert.equal(rows.length, 2)
  assert.match(String(rows[0].textContent), /硬碰撞/)
  assert.match(String(rows[1].textContent), /间隙/)
  assert.match(String(rows[1].textContent), /40 mm/)
  assert.equal(empty.hidden, true)

  const focused = []
  store.registerViewport({
    focusPoint(point) {
      focused.push(point)
      return true
    },
  })
  rows[0].dispatch('click')
  assert.deepEqual(focused, [[1.25, 0.5, 1.5]])
  dispose()
  store.dispose()
})

test('结果 dock 标签：在 AI 右侧，内容不重复标题，仍渲染结果与空态', async () => {
  const { store } = createStore()
  await importTwo(store)
  const tab = createClashDockTab(store, {})
  assert.equal(tab.id, CLASH_PANEL_ID)
  assert.equal(tab.key, CLASH_TAB_KEY)
  assert.equal(tab.title, '碰撞结果')
  assert.equal(tab.icon, '⚠')
  assert.ok(tab.order > 5, 'AI 的 dock order=5，碰撞结果排在其右侧')

  const doc = createStubDocument()
  const container = doc.createElement('div')
  const dispose = tab.mount(container, {})
  assert.equal(
    collectElements(
      container,
      (element) => String(element.className).split(/\s+/).includes('bio-bim-title'),
    ).length,
    0,
    'dock 标签已经写了标题，内容里不再重复标题行',
  )
  const empty = collectElements(container, (element) => element.dataset.bimClashEmpty !== undefined)[0]
  assert.ok(empty !== undefined)
  assert.match(String(empty.textContent), /还没有碰撞结果/)

  await store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2' })
  const rows = collectElements(container, (element) => element.dataset.bimClash !== undefined)
  assert.equal(rows.length, 2)
  assert.equal(empty.hidden, true)
  dispose()
  store.dispose()
})

test('结果面板：已计算但 0 条时明确提示「没有发现碰撞」，不显示成「还没算过」', async () => {
  const clashClient = createFakeClashClient(() => ({
    ok: true,
    clashes: [],
    stats: {
      links: 2, elementsA: 1, elementsB: 1, pairCandidates: 0, pairsTested: 0,
      trianglesTested: 0, elapsedMs: 3, coordinateSpace: 'file', truncated: false,
      truncationReasons: [],
    },
  }))
  const { store } = createStore({ clashClient })
  await importTwo(store)
  await store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2', clearance: 0.05 })
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const dispose = createClashPanel(store, {}).mount(container)
  assert.equal(store.getState().clashes.length, 0)
  const empty = collectElements(container, (element) => element.dataset.bimClashEmpty !== undefined)[0]
  assert.match(String(empty.textContent), /没有发现碰撞/)
  const status = collectElements(container, (element) => element.dataset.bimClashStatus !== undefined)[0]
  assert.match(String(status.textContent), /共 0 条/)
  dispose()
  store.dispose()
})

test('对话框：链接选择 + mm→m 换算；运行中禁用并显示进度；成功后关窗', async () => {
  const { store } = createStore()
  await importTwo(store)
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  let received = null
  const promise = clashCheckDialog(api, {
    links: store.getLinks(),
    onRun: async (input) => {
      received = input
      return { ok: true }
    },
  })
  const { handle } = opened.at(-1)
  const selects = collectElements(handle.body, (element) => element.tagName === 'SELECT')
  const inputs = collectElements(handle.body, (element) => element.tagName === 'INPUT')
  assert.equal(selects.length, 3, '两个链接 + 单位')
  assert.equal(inputs.length, 1, '只有 clearance 输入框')
  selects[0].value = 'lnk-1'
  selects[1].value = 'lnk-2'
  inputs[0].value = '50'
  selects[2].value = 'mm'
  buttonOf(handle, '运行').dispatch('click')
  assert.equal(await promise, true)
  assert.deepEqual(received, { linkA: 'lnk-1', linkB: 'lnk-2', clearance: 0.05 })
  assert.equal(handle.closed, true)
  store.dispose()
})

test('对话框：运行中禁用输入并显示进度；失败留在对话框里显示原因', async () => {
  const { store } = createStore()
  await importTwo(store)
  const { api, opened } = createDialogApi([])
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const promise = clashCheckDialog(api, {
    links: store.getLinks(),
    onRun: () => gate,
  })
  const { handle } = opened.at(-1)
  const confirm = buttonOf(handle, '运行')
  const inputs = collectElements(handle.body, (element) => element.tagName === 'INPUT')
  confirm.dispatch('click')
  assert.equal(confirm.disabled, true)
  assert.equal(inputs[0].disabled, true)
  const progress = collectElements(
    handle.body,
    (element) => String(element.className).includes('bio-bim-clash-progress'),
  )[0]
  assert.ok(progress !== undefined)
  assert.equal(progress.hidden, false)
  assert.match(String(progress.textContent), /正在计算/)

  release({ ok: false, message: '计算失败（测试）' })
  // 失败时对话框**不关**：等异步链跑完再断言（promise 仍 pending）。
  assert.ok(await waitFor(() => confirm.disabled === false))
  assert.equal(handle.closed, false)
  assert.equal(inputs[0].disabled, false)
  const error = collectElements(
    handle.body,
    (element) => String(element.className).includes('bio-bim-dialog-error'),
  )[0]
  assert.match(String(error.textContent), /计算失败（测试）/)
  buttonOf(handle, '取消').dispatch('click')
  assert.equal(await promise, null)
  assert.equal(handle.closed, true)
  store.dispose()
})

test('功能区：碰撞检查需要 ≥2 链接；有结果后「清除结果」可用，组名为「碰撞」', async () => {
  const { store } = createStore()
  const commands = createBimRibbonCommands({ store, api: {} })
  const check = commands.find((item) => item.id === 'bim.clash-check')
  const clear = commands.find((item) => item.id === 'bim.clash-clear')
  assert.ok(check !== undefined && clear !== undefined)
  assert.equal(check.group, BIM_CLASH_GROUP.id)
  assert.equal(check.groupLabel, '碰撞')
  assert.equal(check.enabled(), false)
  assert.match(check.disabledReason(), /两个/)

  await importTwo(store)
  assert.equal(check.enabled(), true)
  assert.equal(clear.enabled(), false)
  await store.runClashCheck({ linkA: 'lnk-1', linkB: 'lnk-2' })
  assert.equal(clear.enabled(), true)
  store.dispose()
})
