/**
 * 工作台侧模型锁的契约。
 *
 * 覆盖：动作矩阵（锁 / 不锁 / 未知动作）、store 的幂等与非法值、事件派发、
 * 视口镜像同步、文档替换自动解锁、功能区标题/图标、服务面写方法的兜底闸门、
 * 以及属性行内保存的"零 fetch"。
 *
 * 这里全部用最小 window 替身：`node --test` 没有浏览器 window，而 store 的
 * 事件派发在真实浏览器里走同一条路径（`CustomEvent` 在 Node 也有）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { applyLockChanged, canEditViewport, installLockMirror } from '../../../bio-plugin-struct/client/lock-guard.js'
import { STRUCT_INFO_EVENT } from '../announce.js'
import { translate } from '../i18n.js'
import {
  LOCK_CHANGED_EVENT,
  MODEL_EDIT_ACTIONS,
  RESULTS_CLEARED_EVENT,
  blockedNotice,
  canEditModel,
  createModelLockCommand,
  createModelLockStatusItem,
  guardModelEdit,
  isModelEditAction,
  withModelLock,
} from '../model-lock.js'
import { submitMemberOrientation } from '../properties.js'
import { createWorkbenchStore } from '../store.js'
import { click, createStubDocument, findByClass } from './dom-stub.js'

/** 一份最小可用的结果（`result.cases` 里有一条已完成工况）。 */
function makeRun(overrides = {}) {
  return {
    solverId: 'fake',
    inputHash: 'hash-a',
    dofs: 6,
    derivedFingerprint: 'test/v1',
    result: {
      cases: { 恒载: { kind: 'static', result: { displacements: [0] } } },
      combinations: {},
      statuses: { 恒载: 'finished' },
      problems: {},
      provenance: {
        solverId: 'fake',
        solverVersion: '0.0.0-test',
        inputHash: 'hash-a',
        elementTypes: [],
        timestamp: new Date(0).toISOString(),
      },
    },
    elapsedMs: 1,
    ranAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

/**
 * 轮转一次事件循环：`applyEvent → lockAfterSolve → requestLock` 是异步链，
 * 断言"自动锁已完成"前要先让微任务/定时器跑完。
 */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 造一个可被 store.connect 的数据源；`run` 可随时替换来模拟"刚算完"。 */
function createResultSource() {
  const handlers = new Map()
  const calls = { reload: 0, clear: 0, lock: 0 }
  /** 调用次序：清服务端必须早于 reload 与解锁。 */
  const order = []
  /** 每一次 `requestLock` 的请求值（断言"锁真的发到了服务端"）。 */
  const lockCalls = []
  const source = {
    current: undefined,
    clearResponse: { ok: true, cleared: 1 },
    /** `null` = 默认成功回执；函数/对象可注入失败或"服务端回执不同值"。 */
    lockResponse: null,
    document: () => ({ guid: 'doc-1', nextId: 1 }),
    result: () => source.current,
    stale: false,
    runChecks: () => [],
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    async reload() {
      calls.reload += 1
      order.push('reload')
    },
    async clearResults() {
      calls.clear += 1
      order.push('clear')
      if (typeof source.clearResponse === 'function') return source.clearResponse()
      return source.clearResponse
    },
    async requestLock(locked) {
      calls.lock += 1
      lockCalls.push(locked)
      order.push(`lock:${locked}`)
      if (typeof source.lockResponse === 'function') return source.lockResponse(locked)
      if (source.lockResponse !== null) return source.lockResponse
      return { ok: true, locked, changed: true }
    },
    fire(event, payload) {
      handlers.get(event)?.(payload)
    },
    calls,
    lockCalls,
    order,
  }
  return source
}

/**
 * 假的 `api.openDialog`：用 dom-stub 建 body，`close()` 会触发 onClose。
 *
 * 返回 `{ api, dialogs }`；`dialogs[0].body` 可断言文案，按钮按 class 找。
 */
function createDialogApi() {
  const dialogs = []
  const notifications = []
  const statuses = []
  let refreshes = 0
  const document = createStubDocument()
  const api = {
    notifications,
    statuses,
    get refreshes() {
      return refreshes
    },
    notify: (message, kind) => notifications.push({ message, kind }),
    setStatus: (text) => statuses.push(text),
    shell: { ribbon: { refresh: () => (refreshes += 1) } },
    openDialog(options) {
      // 与平台 DialogHandle 同形：P155 起动作按钮进 footer。
      const root = document.createElement('div')
      const body = document.createElement('div')
      const footer = document.createElement('div')
      root.append(body, footer)
      let closed = false
      const handle = {
        options,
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
      dialogs.push(handle)
      return handle
    },
  }
  return { api, dialogs }
}

/** 最小 window：add/remove/dispatch + 手动投递 inbound 事件。 */
function createWindow() {
  const listeners = new Map()
  const dispatched = []
  return {
    dispatched,
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type, handler) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((item) => item !== handler),
      )
    },
    dispatchEvent(event) {
      dispatched.push(event)
      for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event)
      return true
    },
    emit(type, detail) {
      for (const handler of [...(listeners.get(type) ?? [])]) handler({ type, detail })
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length
    },
  }
}

test('canEditModel：7 个写动作在锁定后全部禁止，解锁后全部允许', () => {
  assert.deepEqual(
    [...MODEL_EDIT_ACTIONS],
    ['property-apply', 'table-edit', 'dialog-save', 'tree-delete', 'undo', 'redo', 'generate'],
  )
  for (const action of MODEL_EDIT_ACTIONS) {
    assert.equal(canEditModel({ locked: true }, action), false, `锁定时应禁止 ${action}`)
    assert.equal(canEditModel({ locked: false }, action), true, `解锁时应允许 ${action}`)
    assert.equal(canEditModel({}, action), true, `缺 locked 字段按未锁定：${action}`)
    assert.equal(canEditModel(null, action), true, `null store 按未锁定：${action}`)
  }
})

test('canEditModel：未知动作一律拒绝（入口拼错不静默放行）', () => {
  for (const action of ['', 'select', 'save', 'property', 'constructor', '__proto__', 42, null]) {
    assert.equal(canEditModel({ locked: false }, action), false, `未知动作应拒绝：${String(action)}`)
    assert.equal(isModelEditAction(action), false)
  }
})

test('blockedNotice：两种语言都给出动作占位 + 解锁路径', () => {
  const zh = blockedNotice('property-apply')
  assert.ok(zh.includes('模型已锁定'), zh)
  assert.ok(zh.includes('应用属性修改'), zh)
  assert.ok(zh.includes('解锁'), '提示必须指出怎么解锁')
  // P7.14：锁入口在状态栏（不再要求切回「模型」页）。
  assert.ok(zh.includes('状态栏'), '提示必须指出解锁入口在状态栏')

  const en = translate('en-US', 'workbench.lock.blocked', {
    action: translate('en-US', 'workbench.lock.action.property-apply'),
  })
  assert.match(en, /locked/i)
  assert.match(en, /[Uu]nlock/)
  assert.match(en, /status bar/i)
})

test('guardModelEdit：锁定 → 提示并返回 false；解锁 → 直接放行', () => {
  const notifications = []
  assert.equal(guardModelEdit({ locked: true }, 'undo', (m, k) => notifications.push({ m, k })), false)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].k, 'info')
  assert.ok(notifications[0].m.includes('解锁'))
  assert.equal(guardModelEdit({ locked: false }, 'undo', () => assert.fail('不应提示')), true)
})

test('store.setLocked：幂等、非法值忽略、派发一次事件并通知订阅者', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })

  assert.equal(store.setLocked(true), true)
  assert.equal(store.state.locked, true)
  assert.equal(notifications, 1)
  assert.equal(win.dispatched.length, 1)
  assert.equal(win.dispatched[0].type, LOCK_CHANGED_EVENT)
  assert.deepEqual(win.dispatched[0].detail, { locked: true })

  // 同值重复：不再通知、不再派发。
  assert.equal(store.setLocked(true), false)
  assert.equal(notifications, 1)
  assert.equal(win.dispatched.length, 1)

  // 非法值：一律忽略，状态不动。
  for (const bad of ['true', 1, 0, null, undefined, {}, [], Number.NaN]) {
    assert.equal(store.setLocked(bad), false, `应忽略 ${JSON.stringify(bad)}`)
  }
  assert.equal(store.state.locked, true)
  assert.equal(notifications, 1)
  assert.equal(win.dispatched.length, 1)

  assert.equal(store.setLocked(false), true)
  assert.equal(win.dispatched.at(-1).detail.locked, false)
})

/* ───────────── P104：锁先写服务端，成功后才改本地 ───────────── */

test('requestLock：成功后按服务端回执改本地，只派发一次事件', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  store.connect(source)
  let notifications = 0
  store.subscribe(() => {
    notifications += 1
  })

  const result = await store.requestLock(true)
  assert.deepEqual(result, { ok: true, locked: true, changed: true })
  assert.deepEqual(source.lockCalls, [true], '必须真的发一次 POST（数据源 requestLock）')
  assert.equal(store.state.locked, true)
  assert.equal(store.state.lockPending, false)
  assert.equal(win.dispatched.length, 1, '成功只广播一次锁事件')
  assert.equal(win.dispatched[0].detail.locked, true)
  // 请求开始/结束各有一次 emit，加上 setLocked 的一次；至少说明 pending 变化可见。
  assert.ok(notifications >= 2, `订阅者应看到 pending/锁变化：${notifications}`)

  // 服务端回执是权威：即使请求值 true，回执说 false（另一客户端抢先）也照办。
  source.lockResponse = () => ({ ok: true, locked: false, changed: true })
  const overridden = await store.requestLock(true)
  assert.deepEqual(overridden, { ok: true, locked: false, changed: true })
  assert.equal(store.state.locked, false)
  assert.equal(win.dispatched.at(-1).detail.locked, false)
})

test('requestLock：失败不改本地，原样返回服务端原因', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  source.lockResponse = {
    ok: false,
    error: { code: 'model-locked', message: '模型已锁定：解锁后才能修改模型。' },
  }
  store.connect(source)
  assert.equal(store.state.locked, false)

  const result = await store.requestLock(true)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'model-locked')
  assert.equal(result.error.message, '模型已锁定：解锁后才能修改模型。')
  assert.equal(store.state.locked, false, '失败必须保持旧状态')
  assert.equal(win.dispatched.length, 0, '失败不广播锁变化')
  assert.equal(store.state.lockPending, false)
})

test('requestLock：在途时第二个请求被拒（防连点），只发一次 POST', async () => {
  const store = createWorkbenchStore({ targetWindow: createWindow() })
  const source = createResultSource()
  let release
  source.lockResponse = () =>
    new Promise((resolve) => {
      release = () => resolve({ ok: true, locked: true, changed: true })
    })
  store.connect(source)

  const first = store.requestLock(true)
  assert.equal(store.state.lockPending, true)
  const second = await store.requestLock(true)
  assert.equal(second.ok, false)
  assert.equal(second.error.code, 'lock-in-flight')
  assert.equal(source.lockCalls.length, 1, '在途期间不能发第二个 POST')

  release()
  await first
  assert.equal(source.lockCalls.length, 1)
  assert.equal(store.state.lockPending, false)
})

test('requestLock：宿主没有锁接口时明确失败，不假装只改本地', async () => {
  const store = createWorkbenchStore({ targetWindow: createWindow() })
  // 没有 connect / 数据源没有 requestLock：旧宿主。
  const result = await store.requestLock(true)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'lock-endpoint-missing')
  assert.match(result.error.message, /\/api\/struct\/lock/)
  assert.equal(store.state.locked, false)

  for (const bad of [undefined, null, 'true', 1, {}]) {
    const invalid = await store.requestLock(bad)
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'lock-invalid')
  }
  assert.equal(store.state.locked, false)
})

test('refresh：首屏静默同步服务端锁（不发 bio:struct-lock-changed）', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  // `createResultSource` 没有 locked getter；补一个"服务端说已锁定"的快照。
  let serverLocked = true
  Object.defineProperty(source, 'locked', { get: () => serverLocked, enumerable: true })

  store.connect(source)
  assert.equal(store.state.locked, true, '刷新后应从快照恢复锁定')
  assert.equal(win.dispatched.length, 0, '首次同步必须静默：不发锁定/解锁事件')

  // 快照后来变 false（切工作区 / 服务端解锁）：下次 refresh 静默采纳。
  serverLocked = false
  store.refresh()
  assert.equal(store.state.locked, false)
  assert.equal(win.dispatched.length, 0)
})

test('SSE lock-changed：服务端改锁 → 本地更新且广播一次；畸形载荷忽略', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  store.connect(source)
  assert.equal(store.state.locked, false)

  // 模拟 AI / 脚本在服务端 POST /api/struct/lock true，SSE 推过来。
  source.fire('struct/lock-changed', { locked: true, at: '2026-01-01T00:00:00.000Z' })
  assert.equal(store.state.locked, true, '无需刷新就变锁')
  assert.equal(win.dispatched.length, 1)
  assert.equal(win.dispatched[0].detail.locked, true)

  // 同值重复：不重复广播。
  source.fire('struct/lock-changed', { locked: true })
  assert.equal(win.dispatched.length, 1)

  // 畸形载荷：保持旧状态，不广播、不抛。
  for (const payload of [
    {},
    { locked: 'true' },
    { locked: 1 },
    { locked: null },
    { at: 'x' },
    null,
  ]) {
    assert.doesNotThrow(() => source.fire('struct/lock-changed', payload))
  }
  assert.equal(store.state.locked, true)

  source.fire('struct/lock-changed', { locked: false })
  assert.equal(store.state.locked, false)
  assert.equal(win.dispatched.at(-1).detail.locked, false)
})

test('视口镜像：工作台 setLocked 的事件真的落到视口 locked 上', () => {
  const win = createWindow()
  const workbench = createWorkbenchStore({ targetWindow: win })
  const viewport = { locked: false, emit() {} }
  installLockMirror(viewport, win)

  workbench.setLocked(true)
  assert.equal(viewport.locked, true)
  assert.equal(canEditViewport(viewport, 'draw'), false)

  workbench.setLocked(false)
  assert.equal(viewport.locked, false)
  assert.equal(canEditViewport(viewport, 'draw'), true)
})

test('applyLockChanged：只接受布尔、同值不重复 emit、畸形载荷忽略', () => {
  let emits = 0
  const viewport = {
    locked: false,
    emit() {
      emits += 1
    },
  }
  assert.equal(applyLockChanged(viewport, { locked: true }), true)
  assert.equal(emits, 1)
  assert.equal(applyLockChanged(viewport, { locked: true }), false)
  assert.equal(emits, 1)
  for (const bad of [null, undefined, 'nope', { locked: 'true' }, { locked: 1 }, {}]) {
    assert.equal(applyLockChanged(viewport, bad), false, `应忽略 ${JSON.stringify(bad)}`)
  }
  assert.equal(viewport.locked, true)
  assert.equal(emits, 1)
})

test('文档替换（replaced / opened）→ 自动解锁并提示一句', () => {
  for (const eventName of ['bio:document-replaced', 'bio:document-opened']) {
    const win = createWindow()
    const store = createWorkbenchStore({ targetWindow: win })
    const notifications = []
    store.setApi({ notify: (message, kind) => notifications.push({ message, kind }) })

    store.setLocked(true)
    notifications.length = 0
    win.emit(eventName, {})

    assert.equal(store.state.locked, false, `${eventName} 应解锁`)
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].kind, 'info')
    assert.ok(notifications[0].message.includes('自动解除'), notifications[0].message)

    // 本来就未锁：替换文档不该无端提示。
    notifications.length = 0
    win.emit(eventName, {})
    assert.equal(notifications.length, 0)
  }
})

test('createModelLockCommand：标题「锁定模型 / 解锁模型」随状态，中英词条都在', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const noted = []
  const command = createModelLockCommand({
    store,
    api: { notify: (message) => noted.push(message) },
  })

  assert.equal(command.id, 'struct.model.toggle-lock')
  assert.equal(command.tab, 'define')
  assert.equal(command.group, 'edit')
  assert.equal(command.groupLabel(), translate('zh-CN', 'workbench.group.edit'))
  assert.equal(command.title(), translate('zh-CN', 'workbench.lock.lock'))
  assert.equal(command.title(), '锁定模型')
  const lockedIcon = command.icon

  store.setLocked(true)
  assert.equal(command.title(), '解锁模型')
  assert.equal(command.title(), translate('zh-CN', 'workbench.lock.unlock'))
  // 图标是注册时快照的字符串（bio-ui 的 RibbonCommand.icon 不支持函数）：
  // 重注册由 registrar 负责，这里验证新命令拿到的是开锁图标。
  const relocked = createModelLockCommand({ store, api: {} })
  assert.notEqual(relocked.icon, lockedIcon, '锁定后图标应换成开锁')

  // 中英都注册了词条（英文不是回退成中文）。
  const en = translate('en-US', 'workbench.lock.unlock')
  assert.notEqual(en, '解锁模型')
  assert.match(en, /Unlock/)

  // 空闲时可点：锁定后这条命令是唯一的解锁入口。只在请求在途时禁用。
  assert.equal(command.enabled(), true, '空闲时模型锁命令必须可点')
  assert.equal(command.disabledReason(), translate('zh-CN', 'workbench.lock.in-flight'))
})

test('createModelLockCommand.run：先 POST 再改状态，提示、刷新功能区', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  store.connect(source)
  const notified = []
  const statuses = []
  let refreshes = 0
  const command = createModelLockCommand({
    store,
    api: {
      notify: (message, kind) => notified.push({ message, kind }),
      setStatus: (text) => statuses.push(text),
      shell: { ribbon: { refresh: () => (refreshes += 1) } },
    },
  })

  await command.run()
  assert.deepEqual(source.lockCalls, [true], '锁定必须真的写服务端')
  assert.equal(store.state.locked, true)
  assert.equal(notified.at(-1).kind, 'info')
  assert.ok(notified.at(-1).message.includes('模型已锁定'))
  assert.ok(refreshes >= 1)
  assert.deepEqual(statuses, [], '锁状态只由状态栏按钮表达，不写状态栏文字')

  await command.run()
  assert.deepEqual(source.lockCalls, [true, false], '解锁同样写服务端')
  assert.equal(store.state.locked, false)
  assert.ok(notified.at(-1).message.includes('已解锁'))
  assert.deepEqual(statuses, [], '解锁也不写状态栏文字')
})

test('createModelLockCommand：服务端拒绝时保持旧状态并显示服务端原文', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  source.lockResponse = {
    ok: false,
    error: { code: 'lock-invalid', message: '请求体必须是 {"locked": true|false}。' },
  }
  store.connect(source)
  const notified = []
  const command = createModelLockCommand({
    store,
    api: {
      notify: (message, kind) => notified.push({ message, kind }),
      setStatus: () => {},
      shell: { ribbon: { refresh: () => {} } },
    },
  })

  await command.run()
  assert.equal(source.lockCalls.length, 1)
  assert.equal(store.state.locked, false, '失败不能假装锁定')
  assert.equal(notified.at(-1).kind, 'error')
  assert.ok(notified.at(-1).message.includes('请求体必须是'), notified.at(-1).message)
})

test('createModelLockCommand：请求在途时禁用并可读拒绝第二次点击', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  let release
  source.lockResponse = () =>
    new Promise((resolve) => {
      release = () => resolve({ ok: true, locked: true, changed: true })
    })
  store.connect(source)
  const notified = []
  const command = createModelLockCommand({
    store,
    api: {
      notify: (message, kind) => notified.push({ message, kind }),
      setStatus: () => {},
      shell: { ribbon: { refresh: () => {} } },
    },
  })

  const first = command.run()
  assert.equal(store.state.lockPending, true)
  assert.equal(command.enabled(), false, '在途时必须禁用按钮')
  await command.run()
  assert.equal(source.lockCalls.length, 1, '第二次点击不得发第二个请求')
  assert.ok(notified.at(-1).message.includes('正在切换'))

  release()
  await first
  assert.equal(store.state.locked, true)
  assert.equal(command.enabled(), true)
})

test('createModelLockStatusItem：未锁 muted「锁定」，已锁 error「解锁」', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const item = createModelLockStatusItem({ store, targetWindow: win })

  // id / data-command 沿用旧命令 id：p121 / p139 等验收脚本按它找按钮。
  assert.equal(item.id, 'struct.model.toggle-lock')
  assert.equal(item.commandId, 'struct.model.toggle-lock')
  assert.equal(item.leading, true, '锁是最左的「状态即动作」入口')
  assert.equal(item.order, 10)
  assert.equal(item.text(), '锁定')
  assert.equal(item.tone(), 'muted')
  assert.equal(item.enabled(), true, '空闲时可点：它是唯一的解锁入口')
  assert.match(item.title(), /锁定后停用/)

  store.setLocked(true)
  assert.equal(item.text(), '解锁')
  assert.equal(item.tone(), 'error', '锁定态必须用红色 error tone')
  assert.match(item.title(), /模型已锁定/)
  assert.match(item.title(), /点击解锁/)

})

test('createModelLockStatusItem：请求在途时禁用（防连点），完成后恢复', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  let release
  source.lockResponse = () =>
    new Promise((resolve) => {
      release = () => resolve({ ok: true, locked: true, changed: true })
    })
  store.connect(source)
  const item = createModelLockStatusItem({ store, targetWindow: win, api: {} })

  const first = store.requestLock(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(store.state.lockPending, true)
  assert.equal(item.enabled(), false, '在途时状态项必须禁用')

  release()
  await first
  assert.equal(item.enabled(), true, '完成后恢复可点')
  assert.equal(item.text(), '解锁')
})

test('createModelLockStatusItem：点击复用 createModelLockCommand.run（先 POST 再改状态）', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  store.connect(source)
  const notified = []
  const statuses = []
  const item = createModelLockStatusItem({
    store,
    targetWindow: win,
    api: {
      notify: (message, kind) => notified.push({ message, kind }),
      setStatus: (text) => statuses.push(text),
      shell: { ribbon: { refresh: () => {} } },
    },
  })

  item.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(source.lockCalls, [true], '锁定必须真的写服务端')
  assert.equal(store.state.locked, true)
  assert.equal(item.text(), '解锁')
  assert.ok(notified.at(-1).message.includes('模型已锁定'))
  assert.deepEqual(statuses, [], '状态栏文字不重复播报锁状态')
})

test('withModelLock：求解期间写方法零调用，错误码 solve-in-progress（P93）', async () => {
  const calls = []
  const raw = {
    document: () => ({ guid: 'doc-1' }),
    saveLoad: async () => {
      calls.push('saveLoad')
      return { ok: true }
    },
    undo: async () => {
      calls.push('undo')
      return { ok: true }
    },
  }
  const guarded = withModelLock(raw, { isSolving: () => true, isLocked: () => false })
  assert.equal(guarded.document() !== undefined, true, '读方法不受求解影响')
  const saved = await guarded.saveLoad({ action: 'add' })
  assert.equal(saved.ok, false)
  assert.equal(saved.error.code, 'solve-in-progress')
  assert.match(saved.error.message, /求解进行中/)
  assert.equal((await guarded.undo()).ok, false)
  assert.deepEqual(calls, [], '求解期间一个写方法都不能真的调用')
})

test('withModelLock：锁定时写方法零调用、返回可读失败；读方法透传', async () => {
  const calls = []
  const document = { guid: 'doc-1' }
  const raw = {
    document: () => document,
    get stale() {
      return true
    },
    saveLoad: async (body) => {
      calls.push(['saveLoad', body])
      return { ok: true }
    },
    saveCase: async (body) => {
      calls.push(['saveCase', body])
      return { ok: true }
    },
    generate: async (options) => {
      calls.push(['generate', options])
      return { ok: true }
    },
    undo: async () => {
      calls.push(['undo'])
      return { ok: true }
    },
    previewGeneration: async () => ({ ok: true }),
  }
  let locked = true
  const guarded = withModelLock(raw, { isLocked: () => locked })

  assert.equal(guarded.document(), document, '读方法必须原样可用')
  assert.equal(guarded.stale, true, 'getter 不应被展开成快照')
  assert.deepEqual(await guarded.previewGeneration(), { ok: true }, '只读预览不被包装')

  const saved = await guarded.saveLoad({ action: 'remove', patternId: 1, loadIndex: 0 })
  assert.equal(saved.ok, false)
  assert.equal(saved.error.code, 'model-locked')
  assert.match(saved.error.message, /解锁/)
  assert.match(saved.error.message, /删除对象/, 'remove 载荷应写"删除"而不是"保存"')

  const generated = await guarded.generate({})
  assert.equal(generated.ok, false)
  assert.match(generated.error.message, /参数化生成/)

  const undone = await guarded.undo()
  assert.equal(undone.ok, false)
  assert.match(undone.error.message, /撤销/)

  assert.deepEqual(calls, [], '锁定期间原写方法一次都不应调用（零写请求）')

  locked = false
  assert.deepEqual(await guarded.saveCase({ action: 'create' }), { ok: true })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['saveCase', { action: 'create' }])
})

test('withModelLock：空数据源原样返回，创建包装不抛异常', () => {
  assert.equal(withModelLock(undefined), undefined)
  assert.equal(withModelLock(null), null)
  const fn = () => {}
  assert.equal(withModelLock(fn), fn)
})

test('withModelLock：非可配置只读 generate（桥接 defineProperties 形状）可读取、锁定被拦、解锁可用', async () => {
  const calls = []
  const raw = {
    document: () => ({ guid: 'doc-1' }),
    previewGeneration: async () => ({ ok: true, preview: { members: 4 } }),
  }
  // 桥接源挂 generate 的真实形状：`writable` / `configurable` 默认 false。
  // 旧实现用 Proxy，get 陷阱返回包装函数会违反"非可配置只读数据属性必须返回
  // 原值"的不变量，读 `guarded.generate` 就抛 TypeError（P78 的既有 bug）。
  Object.defineProperty(raw, 'generate', {
    value: async (options) => {
      calls.push(options)
      return { ok: true }
    },
    writable: false,
    configurable: false,
    enumerable: true,
  })
  let locked = true
  const guarded = withModelLock(raw, { isLocked: () => locked })

  assert.doesNotThrow(() => guarded.generate, '读 generate 不能触发 Proxy 不变量 TypeError')
  assert.equal(typeof guarded.generate, 'function')
  assert.equal(
    Object.getOwnPropertyDescriptor(guarded, 'generate')?.enumerable,
    true,
    '可枚举性要与源一致（功能区/对话框按方法存在性判断能力）',
  )

  const blocked = await guarded.generate({ kind: 'grid' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.code, 'model-locked')
  assert.match(blocked.error.message, /参数化生成/)
  assert.deepEqual(calls, [], '锁定期间原 generate 一次都不能调用')

  locked = false
  assert.equal(guarded.generate, raw.generate, '解锁后应透传原函数')
  assert.deepEqual(await guarded.generate({ kind: 'grid' }), { ok: true })
  assert.deepEqual(calls, [{ kind: 'grid' }])
})

test('withModelLock：桥接源三个 defineProperties 方法锁/解锁来回切换仍可用，getter 保持实时', async () => {
  const calls = []
  const raw = { _stale: false, document: () => ({ guid: 'doc-1' }) }
  Object.defineProperties(raw, {
    generate: {
      value: async () => {
        calls.push('generate')
        return { ok: true }
      },
      enumerable: true,
    },
    undo: {
      value: async () => {
        calls.push('undo')
        return { ok: true }
      },
      enumerable: true,
    },
    previewGeneration: {
      value: async () => ({ ok: true, preview: {} }),
      enumerable: true,
    },
    // 访问器用 `this` 读原对象，确保包装层确实把 get/set 转发回源，而不是复制值。
    stale: {
      get() {
        return this._stale
      },
      set(value) {
        this._stale = value
      },
      enumerable: true,
      configurable: true,
    },
  })
  let locked = true
  const guarded = withModelLock(raw, { isLocked: () => locked })

  for (let round = 1; round <= 3; round += 1) {
    locked = true
    const generated = await guarded.generate()
    assert.equal(generated.ok, false, `第 ${round} 轮锁定应拦住 generate`)
    const undone = await guarded.undo()
    assert.equal(undone.ok, false, `第 ${round} 轮锁定应拦住 undo`)
    assert.deepEqual(
      await guarded.previewGeneration(),
      { ok: true, preview: {} },
      '预览是只读方法，锁定期间照常可用',
    )

    locked = false
    assert.deepEqual(await guarded.generate(), { ok: true }, `第 ${round} 轮解锁后 generate 应可用`)
    assert.deepEqual(await guarded.undo(), { ok: true }, `第 ${round} 轮解锁后 undo 应可用`)

    raw._stale = !raw._stale
    assert.equal(guarded.stale, raw._stale, 'getter 必须实时读原对象，不能冻结成快照')
  }
  assert.deepEqual(calls, ['generate', 'undo', 'generate', 'undo', 'generate', 'undo'])

  guarded.stale = false
  assert.equal(raw._stale, false, 'setter 应转发到原对象')
})

test('submitMemberOrientation：锁定时零 fetch，并给出解锁路径', async () => {
  let fetches = 0
  const view = {
    locked: true,
    api: {
      fetch: async () => {
        fetches += 1
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  }
  const result = await submitMemberOrientation(view, 2, { beta: 0.1 })
  assert.equal(result.ok, false)
  assert.equal(fetches, 0, '锁定期间属性应用不能发出写请求')
  assert.match(result.error.message, /解锁/)
  assert.match(result.error.message, /应用属性修改/)
})

/* ─────────────── P73：求解成功自动锁 / 解锁确认后删结果 ─────────────── */

test('自动锁：result-changed 带来新结果 → 写服务端锁定一次，状态栏与功能区同步', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  store.connect(source)
  assert.equal(store.state.locked, false, '首屏读到旧结果不应自动锁（锁是"这次求解"的结果）')

  const run = makeRun()
  source.current = run
  source.fire('struct/result-changed', {})
  await flush()
  assert.deepEqual(source.lockCalls, [true], '自动锁必须真的发 POST（不是只改本地）')
  assert.equal(store.state.locked, true)
  assert.ok(api.notifications.at(-1).message.includes('求解完成'), api.notifications.at(-1).message)
  assert.ok(api.notifications.at(-1).message.includes('解锁'), '提示必须说明解锁的后果')
  assert.deepEqual(api.statuses, [], '锁状态只由状态栏按钮表达，自动锁不写状态栏文字')
  const lockChanged = win.dispatched.find((event) => event.type === LOCK_CHANGED_EVENT)
  assert.ok(lockChanged, '锁状态变化必须广播给视口')
  assert.equal(lockChanged.detail.locked, true)
  // 回执走跨插件通道：本替身没有结构插件监听 → announceInfo 退回平台通知，
  // 事件本身必须真的派发出去（有插件时就是顶部 toast）。
  assert.ok(
    win.dispatched.some((event) => event.type === STRUCT_INFO_EVENT),
    '自动锁回执应派发 bio:struct-info',
  )

  // 幂等：同一份结果再来一次事件（SSE 重连 / 两条通道）不重复请求、不重复提示。
  const notes = api.notifications.length
  source.fire('struct/result-changed', {})
  await flush()
  assert.equal(store.state.locked, true)
  assert.deepEqual(source.lockCalls, [true], '已锁定不能重复发请求')
  assert.equal(api.notifications.length, notes)
})

test('自动锁：结构插件在时回执走顶部 toast，不再弹右下角 .bio-toast', async () => {
  const win = createWindow()
  const shown = []
  win.addEventListener(STRUCT_INFO_EVENT, (event) => {
    shown.push(event.detail.message)
    event.detail.handled = true
  })
  const store = createWorkbenchStore({ targetWindow: win })
  const { api } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  store.connect(source)

  source.current = makeRun()
  source.fire('struct/result-changed', {})
  await flush()

  assert.equal(store.state.locked, true)
  assert.equal(shown.length, 1, '自动锁只回执一条')
  assert.ok(shown[0].includes('求解完成'), shown[0])
  assert.deepEqual(api.notifications, [], '顶部 toast 接住后不能再弹右下角')
})

test('手动锁定/解锁：结构插件在时回执只走顶部 toast', async () => {
  const win = createWindow()
  const shown = []
  win.addEventListener(STRUCT_INFO_EVENT, (event) => {
    shown.push(event.detail.message)
    event.detail.handled = true
  })
  const store = createWorkbenchStore({ targetWindow: win })
  const source = createResultSource()
  store.connect(source)
  const notified = []
  const command = createModelLockCommand({
    store,
    api: { notify: (message, kind) => notified.push({ message, kind }) },
    targetWindow: win,
  })

  await command.run()
  assert.equal(store.state.locked, true)
  assert.equal(shown.length, 1, '手动锁只回执一条')
  assert.ok(shown[0].includes('模型已锁定'), shown[0])
  assert.deepEqual(notified, [], '不再弹右下角 .bio-toast')

  await command.run()
  assert.equal(store.state.locked, false)
  assert.equal(shown.length, 2, '解锁同样只回执一条')
  assert.ok(shown[1].includes('已解锁'), shown[1])
  assert.deepEqual(notified, [])
})

test('自动锁：服务端拒绝时保持未锁定并如实提示（不能假装锁上）', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  source.lockResponse = {
    ok: false,
    error: { code: 'model-locked', message: '模型已锁定：服务端拒绝写入。' },
  }
  store.connect(source)

  source.current = makeRun()
  source.fire('struct/result-changed', {})
  await flush()
  assert.equal(store.state.locked, false, '服务端没锁上，本地也不能显示锁定')
  assert.equal(api.notifications.at(-1).kind, 'error')
  assert.ok(api.notifications.at(-1).message.includes('自动锁定失败'), api.notifications.at(-1).message)
  assert.ok(api.notifications.at(-1).message.includes('服务端拒绝写入'), '必须带服务端原文')
})

test('自动锁：求解失败（没有结果事件 / 结果为空）不锁', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  store.connect(source)

  // 失败路径不发 result-changed；退一步，即便宿主误发一条空载荷也不锁。
  source.fire('struct/result-changed', {})
  assert.equal(store.state.locked, false, '没有结果不能锁')
  source.fire('struct/document-changed', { invalidated: [] })
  assert.equal(store.state.locked, false)
  assert.equal(api.notifications.length, 0)
})

test('自动锁：锁定后仍允许求解，且求解成功不会重复提示/请求', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  store.connect(source)

  source.current = makeRun()
  source.fire('struct/result-changed', {})
  await flush()
  assert.equal(store.state.locked, true)
  const notes = api.notifications.length

  // 锁定不是"禁止求解"：再算一次（新的 ranAt）状态仍是锁定，不弹第二条提示。
  source.current = makeRun({ ranAt: '2026-01-01T00:00:01.000Z' })
  source.fire('struct/result-changed', {})
  await flush()
  assert.equal(store.state.locked, true)
  assert.deepEqual(source.lockCalls, [true], '已锁时不再发第二个 POST')
  assert.equal(api.notifications.length, notes, '已锁时幂等，不重复提示')
})

test('自动锁：只 connect 一份带结果的快照不锁（锁属于"本次求解"，不是"有旧结果"）', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  source.current = makeRun()
  store.connect(source)
  assert.equal(store.state.locked, false, '没有求解事件就不能替用户锁上')
  assert.equal(api.notifications.length, 0)
})

test('解锁：没有可用结果 → 直接解锁，不弹框、不调清结果接口', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api, dialogs } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  store.connect(source)
  store.setLocked(true)

  const command = createModelLockCommand({ store, api, targetWindow: win })
  await command.run()
  assert.equal(store.state.locked, false)
  assert.equal(dialogs.length, 0, '没有结果不该弹"删除结果"确认框')
  assert.equal(source.calls.clear, 0)
  assert.deepEqual(source.lockCalls, [false], '解锁必须真的写服务端')
  assert.deepEqual(source.order, ['lock:false'], '没有结果时只有一次解锁请求')
  assert.ok(api.notifications.at(-1).message.includes('已解锁'))
})

test('解锁（有结果）：确认框列出结果；取消 → 仍锁定、结果仍在', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api, dialogs } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  store.connect(source)
  store.setResult(makeRun())
  store.setLocked(true)

  const command = createModelLockCommand({ store, api, targetWindow: win })
  const pending = command.run()
  assert.equal(dialogs.length, 1, '有结果必须弹确认框')
  const dialog = dialogs[0]
  assert.equal(dialog.options.title, '解锁模型')
  assert.equal(dialog.options.modal, false, '非模态：不挡画布')
  const text = dialog.body.textContent
  assert.ok(text.includes('恒载'), `正文要列出删哪条工况：${text}`)
  assert.ok(text.includes('不可撤销'), `正文必须写明不可撤销：${text}`)
  const cancel = findByClass(dialog.root, 'bio-unlock-cancel')[0]
  const confirm = findByClass(dialog.root, 'bio-unlock-confirm')[0]
  assert.ok(cancel, '必须有取消按钮')
  assert.ok(confirm, '必须有确认按钮')

  click(cancel)
  await pending
  assert.equal(store.state.locked, true, '取消必须保持锁定')
  assert.equal(source.calls.clear, 0, '取消不能删结果')
  assert.equal(source.calls.reload, 0)
  assert.equal(win.dispatched.some((event) => event.type === RESULTS_CLEARED_EVENT), false)
})

test('解锁（有结果）：确认 → 服务端清结果、重读快照、广播清空、最后解锁', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api, dialogs } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  source.clearResponse = { ok: true, cleared: 1 }
  store.connect(source)
  store.setResult(makeRun())
  store.setLocked(true)

  const command = createModelLockCommand({ store, api, targetWindow: win })
  const pending = command.run()
  click(findByClass(dialogs[0].root, 'bio-unlock-confirm')[0])
  await pending

  assert.equal(source.calls.clear, 1, '确认后必须调清结果接口')
  assert.equal(source.calls.reload, 1, '清完必须 source.reload() 刷新面板')
  assert.equal(store.state.locked, false)
  const cleared = win.dispatched.find((event) => event.type === RESULTS_CLEARED_EVENT)
  assert.ok(cleared, '必须广播 bio:struct-results-cleared 让视口清图')
  assert.equal(cleared.detail.cleared, 1)
  // 顺序：清服务端 → reload → 广播 → 解锁。用记录到的调用次序钉死。
  assert.deepEqual(source.order, ['clear', 'reload', 'lock:false'])
  assert.ok(api.notifications.at(-1).message.includes('结果已清空'))
})

test('解锁（有结果）：服务端清失败 → 保持锁定、结果不动、提示原因', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api, dialogs } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  source.clearResponse = {
    ok: false,
    error: { code: 'clear-results-failed', message: '正在计算（已 120 ms），请等它结束' },
  }
  store.connect(source)
  store.setResult(makeRun())
  store.setLocked(true)

  const command = createModelLockCommand({ store, api, targetWindow: win })
  const pending = command.run()
  click(findByClass(dialogs[0].root, 'bio-unlock-confirm')[0])
  await pending

  assert.equal(store.state.locked, true, '结果没删掉，锁必须还在')
  assert.equal(source.calls.reload, 0)
  assert.deepEqual(source.lockCalls, [], '清结果失败不能继续调解锁接口')
  assert.equal(win.dispatched.some((event) => event.type === RESULTS_CLEARED_EVENT), false)
  assert.equal(api.notifications.at(-1).kind, 'error')
  assert.ok(api.notifications.at(-1).message.includes('正在计算'))
})

test('解锁（有结果）：清结果成功但解锁失败 → 不回滚结果、锁保持、如实提示', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api, dialogs } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  source.clearResponse = { ok: true, cleared: 2 }
  source.lockResponse = {
    ok: false,
    error: { code: 'lock-write-failed', message: '服务端写锁失败：磁盘只读。' },
  }
  store.connect(source)
  store.setResult(makeRun())
  store.setLocked(true)

  const command = createModelLockCommand({ store, api, targetWindow: win })
  const pending = command.run()
  click(findByClass(dialogs[0].root, 'bio-unlock-confirm')[0])
  await pending

  // 结果确实被删了：不回滚，也不把本地锁改成 false。
  assert.equal(source.calls.clear, 1)
  assert.equal(source.calls.reload, 1)
  assert.deepEqual(source.order, ['clear', 'reload', 'lock:false'])
  assert.equal(store.state.locked, true, '解锁失败 → 本地保持锁定（服务端仍锁着）')
  assert.ok(
    win.dispatched.some((event) => event.type === RESULTS_CLEARED_EVENT),
    '结果已清空是事实，必须广播给视口',
  )
  assert.equal(api.notifications.at(-1).kind, 'error')
  assert.ok(api.notifications.at(-1).message.includes('结果已清空'))
  assert.ok(api.notifications.at(-1).message.includes('磁盘只读'), '必须带服务端原文')
})

test('解锁（有结果）：宿主没有确认框 → 不删结果、保持锁定并说明原因', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const notifications = []
  const api = { notify: (message, kind) => notifications.push({ message, kind }) }
  const source = createResultSource()
  store.connect(source)
  store.setResult(makeRun())
  store.setLocked(true)

  const command = createModelLockCommand({ store, api, targetWindow: win })
  await command.run()
  assert.equal(store.state.locked, true, '没有明确确认就不能删结果')
  assert.equal(source.calls.clear, 0)
  assert.equal(notifications.at(-1).kind, 'error')
  assert.ok(notifications.at(-1).message.includes('确认对话框'))
})

test('解锁（有结果）：宿主没有清结果接口 → 保持锁定并指出缺哪个端点', async () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api, dialogs } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  delete source.clearResults
  store.connect(source)
  store.setResult(makeRun())
  store.setLocked(true)

  const command = createModelLockCommand({ store, api, targetWindow: win })
  const pending = command.run()
  click(findByClass(dialogs[0].root, 'bio-unlock-confirm')[0])
  await pending
  assert.equal(store.state.locked, true)
  assert.ok(api.notifications.at(-1).message.includes('/api/struct/results/clear'))
})

test('withModelLock：新增写接口（实体截面/时程/质量源/反应谱/刚性连接/变换/删单工况）锁定时均被拦截', async () => {
  const methods = [
    'saveSolidSection',
    'saveTimeFunction',
    'saveMassSource',
    'saveResponseSpectrum',
    'saveRigidLink',
    'clone',
    'array',
    'mirror',
    'deleteCaseResult',
  ]
  let calls = 0
  const raw = Object.fromEntries(
    methods.map((method) => [
      method,
      async () => {
        calls += 1
        return { ok: true }
      },
    ]),
  )
  let locked = true
  const guarded = withModelLock(raw, { isLocked: () => locked })
  for (const method of methods) {
    const blocked = await guarded[method]({})
    assert.equal(blocked.ok, false, `${method} 锁定时必须被拦`)
  }
  assert.equal(calls, 0, '锁定期间底层写接口不应被调用')
  locked = false
  for (const method of methods) {
    const allowed = await guarded[method]({})
    assert.equal(allowed.ok, true, `${method} 解锁后应放行`)
  }
  assert.equal(calls, methods.length)
})
