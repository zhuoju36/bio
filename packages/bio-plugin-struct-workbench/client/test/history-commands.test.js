/**
 * 「编辑」组撤销 / 重做命令（`history-commands.js`）的契约测试。
 *
 * 钉住的决策点：
 *
 *  1. **注册契约**：id / tab / group / groupLabel 与「模型」页编辑组一致；
 *  2. **enabled 的来源**：服务端快照的 `history.canUndo / canRedo`，不是本地猜；
 *     历史为空 / 宿主没有接口时禁用并给出可操作 tooltip；
 *  3. **锁定态**：按钮仍可点，`run` 被 `guardModelEdit` 拦住、**零请求**，只给
 *     可读原因（与模型锁其它入口同一原则）；
 *  4. **执行**：调 `source.undo()/redo()`，成功后用服务端 `label` 提示、重读快照、
 *     刷新功能区；失败把服务端原文交给提示条，不在这里改写措辞；
 *  5. **重入**：双击只发一次请求。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HISTORY_COMMAND_IDS,
  HISTORY_TAB,
  createHistoryCommands,
} from '../history-commands.js'
import { translate } from '../i18n.js'

/** 宿主 facade 替身：收集提示 / 功能区刷新。 */
function createApi() {
  const notifications = []
  let refreshes = 0
  const api = {
    notify(message, kind = 'info') {
      notifications.push({ message, kind })
    },
    shell: {
      ribbon: {
        refresh() {
          refreshes += 1
        },
      },
    },
  }
  return { api, notifications, refreshCount: () => refreshes }
}

/** store 替身：命令只读 `history` / `locked`，成功后调 `refresh()`。 */
function createStore({ history, locked = false } = {}) {
  let refreshes = 0
  return {
    state: {
      history: history ?? { canUndo: false, canRedo: false, undoSteps: 0, redoSteps: 0 },
      locked,
    },
    refreshes: () => refreshes,
    refresh() {
      refreshes += 1
    },
  }
}

/** 数据源替身：记录调用次数与返回值。 */
function createSource(overrides = {}) {
  const calls = { undo: 0, redo: 0 }
  const source = {
    async undo() {
      calls.undo += 1
      return { ok: true, direction: 'undo', label: '删除构件 #5', canUndo: false, canRedo: true }
    },
    async redo() {
      calls.redo += 1
      return { ok: true, direction: 'redo', label: '删除构件 #5', canUndo: true, canRedo: false }
    },
    ...overrides,
  }
  return { source, calls }
}

function commandById(commands, id) {
  const found = commands.find((candidate) => candidate.id === id)
  assert.ok(found, `缺少命令 ${id}`)
  return found
}

/* ───────────────────────────── 注册契约 ───────────────────────────── */

test('注册契约：撤销 / 重做同在「模型」页的编辑组，id 稳定、大按钮', () => {
  const { api } = createApi()
  const { source } = createSource()
  const store = createStore({
    history: { canUndo: true, canRedo: true, undoSteps: 1, redoSteps: 1 },
  })
  const { commands } = createHistoryCommands({ api, source, store })
  assert.equal(commands.length, 2)

  const undo = commandById(commands, HISTORY_COMMAND_IDS.undo)
  const redo = commandById(commands, HISTORY_COMMAND_IDS.redo)
  for (const command of [undo, redo]) {
    assert.equal(command.tab, HISTORY_TAB)
    assert.equal(command.group, 'edit')
    assert.equal(command.size, 'large')
    assert.equal(command.groupLabel(), translate('zh-CN', 'workbench.group.edit'))
    assert.equal(typeof command.icon, 'string')
    assert.match(command.icon, /^<svg/)
  }
  assert.equal(undo.title(), translate('zh-CN', 'workbench.edit.undo'))
  assert.equal(redo.title(), translate('zh-CN', 'workbench.edit.redo'))
  assert.equal(undo.order, 5)
  assert.equal(redo.order, 6)
})

/* ───────────────────────────── enabled ───────────────────────────── */

test('enabled 读服务端快照：canUndo / canRedo 各自控制，空历史禁用并说明原因', () => {
  const { api } = createApi()
  const { source } = createSource()
  const empty = createStore()
  const commands = createHistoryCommands({ api, source, store: empty }).commands
  const undo = commandById(commands, HISTORY_COMMAND_IDS.undo)
  const redo = commandById(commands, HISTORY_COMMAND_IDS.redo)
  assert.equal(undo.enabled(), false)
  assert.equal(redo.enabled(), false)
  assert.equal(undo.disabledReason(), translate('zh-CN', 'workbench.edit.nothing-to-undo'))
  assert.equal(redo.disabledReason(), translate('zh-CN', 'workbench.edit.nothing-to-redo'))

  const partial = createStore({
    history: { canUndo: true, canRedo: false, undoSteps: 2, redoSteps: 0 },
  })
  const partialCommands = createHistoryCommands({ api, source, store: partial }).commands
  assert.equal(commandById(partialCommands, HISTORY_COMMAND_IDS.undo).enabled(), true)
  assert.equal(commandById(partialCommands, HISTORY_COMMAND_IDS.redo).enabled(), false)
})

test('宿主没有撤销接口：禁用并指出缺哪个端点（不是静默什么都不做）', async () => {
  const { api, notifications } = createApi()
  const store = createStore({
    history: { canUndo: true, canRedo: true, undoSteps: 1, redoSteps: 1 },
  })
  const { commands, run } = createHistoryCommands({ api, source: {}, store })
  const undo = commandById(commands, HISTORY_COMMAND_IDS.undo)
  const redo = commandById(commands, HISTORY_COMMAND_IDS.redo)
  assert.equal(undo.enabled(), false)
  assert.equal(redo.enabled(), false)
  assert.match(undo.disabledReason(), /\/api\/struct\/undo/)
  assert.match(redo.disabledReason(), /\/api\/struct\/redo/)

  // run 被直接调用（灰按钮挡不住脚本）也不能抛出，给一句可操作原因。
  await run('undo')
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0]?.message, translate('zh-CN', 'workbench.edit.no-undo-api'))
})

/* ───────────────────────────── 执行 ───────────────────────────── */

test('撤销成功：调用 source.undo()、提示服务端 label、重读快照并刷新功能区', async () => {
  const { api, notifications, refreshCount } = createApi()
  const { source, calls } = createSource()
  const store = createStore({
    history: { canUndo: true, canRedo: false, undoSteps: 1, redoSteps: 0 },
  })
  const { run } = createHistoryCommands({ api, source, store })

  await run('undo')
  assert.equal(calls.undo, 1)
  assert.equal(calls.redo, 0)
  assert.deepEqual(notifications, [
    {
      message: translate('zh-CN', 'workbench.edit.undone', { label: '删除构件 #5' }),
      kind: 'info',
    },
  ])
  assert.equal(store.refreshes(), 1, '成功后立刻重读快照（按钮 enabled 跟着新栈状态）')
  assert.ok(refreshCount() >= 2, '执行前后各刷新一次功能区（运行中 / 结束）')
})

test('重做成功：调用 source.redo()，提示「已重做：…」', async () => {
  const { api, notifications } = createApi()
  const { source, calls } = createSource()
  const store = createStore({
    history: { canUndo: false, canRedo: true, undoSteps: 0, redoSteps: 1 },
  })
  const { run } = createHistoryCommands({ api, source, store })

  await run('redo')
  assert.equal(calls.redo, 1)
  assert.equal(calls.undo, 0)
  assert.equal(notifications[0]?.message, translate('zh-CN', 'workbench.edit.redone', { label: '删除构件 #5' }))
})

test('失败：服务端原因原样显示；栈空 / 锁定按"事实"用 info，其它失败用 error', async () => {
  const { api, notifications } = createApi()
  const store = createStore()
  const nothingToUndo = createSource({
    undo: async () => ({
      ok: false,
      error: { code: 'nothing-to-undo', message: '没有可撤销的操作：历史里没有编辑或模型替换。' },
      canUndo: false,
      canRedo: false,
    }),
  })
  await createHistoryCommands({ api, source: nothingToUndo.source, store }).run('undo')
  assert.deepEqual(notifications.at(-1), {
    message: '没有可撤销的操作：历史里没有编辑或模型替换。',
    kind: 'info',
  })

  const failed = createSource({
    undo: async () => ({
      ok: false,
      error: { code: 'undo-failed', message: '撤销失败：正在计算（已 12 ms），请等它结束。' },
    }),
  })
  await createHistoryCommands({ api, source: failed.source, store }).run('undo')
  assert.deepEqual(notifications.at(-1), {
    message: '撤销失败：正在计算（已 12 ms），请等它结束。',
    kind: 'error',
  })
})

test('数据源抛错：折成可读的「撤销失败：…」，不把异常抛给命令按钮', async () => {
  const { api, notifications } = createApi()
  const store = createStore()
  const { source } = createSource({
    undo: async () => {
      throw new Error('网络断开')
    },
  })
  await createHistoryCommands({ api, source, store }).run('undo')
  assert.equal(notifications.length, 1)
  assert.equal(
    notifications[0]?.message,
    translate('zh-CN', 'workbench.edit.undo-failed', { message: '网络断开' }),
  )
  assert.equal(notifications[0]?.kind, 'error')
})

/* ───────────────────────────── 锁定 / 重入 ───────────────────────────── */

test('锁定态：run 被拦住、零请求，提示里给出解锁路径', async () => {
  const { api, notifications } = createApi()
  const { source, calls } = createSource()
  const store = createStore({
    locked: true,
    history: { canUndo: true, canRedo: true, undoSteps: 1, redoSteps: 1 },
  })
  const { run } = createHistoryCommands({ api, source, store })

  await run('undo')
  await run('redo')
  assert.deepEqual(calls, { undo: 0, redo: 0 }, '锁定期间一个请求都不发')
  assert.equal(notifications.length, 2)
  for (const item of notifications) {
    assert.equal(item.kind, 'info')
    assert.match(item.message, /模型已锁定/)
    assert.match(item.message, /解锁/)
  }
})

test('重入：一次双击只发一次撤销请求', async () => {
  const { api } = createApi()
  let resolveUndo
  const pending = new Promise((resolve) => {
    resolveUndo = resolve
  })
  let undoCalls = 0
  const source = {
    undo: async () => {
      undoCalls += 1
      return pending
    },
  }
  const store = createStore({
    history: { canUndo: true, canRedo: false, undoSteps: 1, redoSteps: 0 },
  })
  const { run } = createHistoryCommands({ api, source, store })
  const first = run('undo')
  const second = run('undo')
  resolveUndo({ ok: true, label: '删除构件 #5', canUndo: false, canRedo: true })
  await Promise.all([first, second])
  assert.equal(undoCalls, 1)
})
