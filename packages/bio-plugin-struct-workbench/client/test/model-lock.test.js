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
