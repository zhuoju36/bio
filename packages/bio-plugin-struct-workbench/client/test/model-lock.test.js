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
import { translate } from '../i18n.js'
import {
  LOCK_CHANGED_EVENT,
  MODEL_EDIT_ACTIONS,
  RESULTS_CLEARED_EVENT,
  blockedNotice,
  canEditModel,
  createModelLockCommand,
  createModelLockRegistrar,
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

/** 造一个可被 store.connect 的数据源；`run` 可随时替换来模拟"刚算完"。 */
function createResultSource() {
  const handlers = new Map()
  const calls = { reload: 0, clear: 0 }
  /** 调用次序：清服务端必须早于 reload 与解锁。 */
  const order = []
  const source = {
    current: undefined,
    clearResponse: { ok: true, cleared: 1 },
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
    fire(event, payload) {
      handlers.get(event)?.(payload)
    },
    calls,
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
      const body = document.createElement('div')
      const footer = document.createElement('div')
      let closed = false
      const handle = {
        options,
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
  assert.ok(zh.includes('「模型」'), '提示必须指出解锁按钮在哪一页')

  const en = translate('en-US', 'workbench.lock.blocked', {
    action: translate('en-US', 'workbench.lock.action.property-apply'),
  })
  assert.match(en, /locked/i)
  assert.match(en, /[Uu]nlock/)
  assert.match(en, /Model tab/)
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
  assert.equal(command.tab, 'model')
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

  // 按钮永远可点：锁定后这条命令必须还能用来解锁。
  assert.equal(command.enabled, undefined, '模型锁命令不能设成禁用')
})

test('createModelLockCommand.run：切换状态、提示、刷新功能区', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const notified = []
  let refreshes = 0
  const command = createModelLockCommand({
    store,
    api: {
      notify: (message, kind) => notified.push({ message, kind }),
      setStatus: () => {},
      shell: { ribbon: { refresh: () => (refreshes += 1) } },
    },
  })

  command.run()
  assert.equal(store.state.locked, true)
  assert.equal(notified.at(-1).kind, 'info')
  assert.ok(notified.at(-1).message.includes('模型已锁定'))
  assert.equal(refreshes, 1)

  command.run()
  assert.equal(store.state.locked, false)
  assert.ok(notified.at(-1).message.includes('已解锁'))
})

test('createModelLockRegistrar：锁变化时重注册（图标/标题跟着换），dispose 注销', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const registered = []
  const disposed = []
  let refreshes = 0
  const api = {
    registerRibbonCommand(command) {
      registered.push(command)
      return () => disposed.push(command.id)
    },
    shell: { ribbon: { refresh: () => (refreshes += 1) } },
    notify: () => {},
  }
  const registrar = createModelLockRegistrar({ api, store, targetWindow: win })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].title(), '锁定模型')

  store.setLocked(true)
  assert.equal(registered.length, 2, '锁定后应重注册（图标是注册时快照）')
  assert.equal(registered[1].title(), '解锁模型')
  assert.notEqual(registered[1].icon, registered[0].icon)
  assert.equal(disposed.length, 1)
  assert.equal(refreshes, 1)

  registrar.dispose()
  assert.equal(disposed.length, 2)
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

test('自动锁：result-changed 带来新结果 → 锁定一次，状态栏与功能区同步', () => {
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
  assert.equal(store.state.locked, true)
  assert.ok(api.notifications.at(-1).message.includes('求解完成'), api.notifications.at(-1).message)
  assert.ok(api.notifications.at(-1).message.includes('解锁'), '提示必须说明解锁的后果')
  assert.ok(api.statuses.at(-1).includes('模型已锁定'))
  assert.equal(win.dispatched.at(-1).type, LOCK_CHANGED_EVENT)
  assert.equal(win.dispatched.at(-1).detail.locked, true)

  // 幂等：同一份结果再来一次事件（SSE 重连 / 两条通道）不重复提示。
  const notes = api.notifications.length
  source.fire('struct/result-changed', {})
  assert.equal(store.state.locked, true)
  assert.equal(api.notifications.length, notes)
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

test('自动锁：锁定后仍允许求解，且求解成功不会重复提示', () => {
  const win = createWindow()
  const store = createWorkbenchStore({ targetWindow: win })
  const { api } = createDialogApi()
  store.setApi(api)
  const source = createResultSource()
  store.connect(source)

  source.current = makeRun()
  source.fire('struct/result-changed', {})
  assert.equal(store.state.locked, true)
  const notes = api.notifications.length

  // 锁定不是"禁止求解"：再算一次（新的 ranAt）状态仍是锁定，不弹第二条提示。
  source.current = makeRun({ ranAt: '2026-01-01T00:00:01.000Z' })
  source.fire('struct/result-changed', {})
  assert.equal(store.state.locked, true)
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
  const cancel = findByClass(dialog.body, 'bio-unlock-cancel')[0]
  const confirm = findByClass(dialog.body, 'bio-unlock-confirm')[0]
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
  click(findByClass(dialogs[0].body, 'bio-unlock-confirm')[0])
  await pending

  assert.equal(source.calls.clear, 1, '确认后必须调清结果接口')
  assert.equal(source.calls.reload, 1, '清完必须 source.reload() 刷新面板')
  assert.equal(store.state.locked, false)
  const cleared = win.dispatched.find((event) => event.type === RESULTS_CLEARED_EVENT)
  assert.ok(cleared, '必须广播 bio:struct-results-cleared 让视口清图')
  assert.equal(cleared.detail.cleared, 1)
  // 顺序：清服务端 → reload → 广播 → 解锁。用记录到的调用次序钉死。
  assert.deepEqual(source.order, ['clear', 'reload'])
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
  click(findByClass(dialogs[0].body, 'bio-unlock-confirm')[0])
  await pending

  assert.equal(store.state.locked, true, '结果没删掉，锁必须还在')
  assert.equal(source.calls.reload, 0)
  assert.equal(win.dispatched.some((event) => event.type === RESULTS_CLEARED_EVENT), false)
  assert.equal(api.notifications.at(-1).kind, 'error')
  assert.ok(api.notifications.at(-1).message.includes('正在计算'))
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
  click(findByClass(dialogs[0].body, 'bio-unlock-confirm')[0])
  await pending
  assert.equal(store.state.locked, true)
  assert.ok(api.notifications.at(-1).message.includes('/api/struct/results/clear'))
})
