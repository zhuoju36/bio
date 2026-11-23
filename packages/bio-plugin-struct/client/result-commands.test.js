/**
 * 「结果」页命令的单元测试（`node --test`，替身 store / 宿主）。
 *
 * 钉住：
 *
 *  1. 5 条结果视图命令调 `store.setResultView(...)`，**无结果也允许切**
 *     （不禁用、不弹"还没有结果"）；
 *  2. 勾选态在**标题**里（`✓ 弯矩`），不是 `enabled: false`；
 *  3. 结果表命令只在宿主真的切了标签时宣布成功，否则提示用户点底栏
 *     ——**不假装切换**；
 *  4. 「报告…」是无 `run` 的显式占位（`planned: '后续阶段'`）；
 *  5. 注册器按解析后的标题文本判断是否重注册（函数标题也能生效）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RESULT_TABLE_TAB,
  RESULT_TAB,
  SHOW_TABLE_TAB_EVENT,
  createResultCommands,
  createRibbonCommandRegistrar,
  requestTableTab,
  resultViewTitle,
} from './view-commands.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

function createStore(initial = 'deformation') {
  const calls = []
  return {
    resultView: initial,
    calls,
    setResultView(view) {
      calls.push(view)
      this.resultView = view
    },
  }
}

function createApi(existing = new Set()) {
  const commands = new Map()
  const calls = []
  return {
    commands,
    calls,
    api: {
      registerRibbonCommand(command) {
        if (existing.has(command.id)) {
          throw new Error(`功能区命令 id ${command.id} 已存在（骨架占位仍在）`)
        }
        commands.set(command.id, command)
        calls.push(`register:${command.id}`)
        return () => {
          commands.delete(command.id)
          calls.push(`unregister:${command.id}`)
        }
      },
    },
  }
}

const titleOf = (command) => (typeof command.title === 'function' ? command.title() : command.title)

/* ────────────────────────────── 纯函数 ────────────────────────────── */

test('resultViewTitle：当前视图加 ✓ 前缀，不是禁用态', () => {
  assert.equal(resultViewTitle('弯矩', 'moment', 'moment'), '✓ 弯矩')
  assert.equal(resultViewTitle('弯矩', 'moment', 'deformation'), '弯矩')
  assert.equal(resultViewTitle('变形', 'deformation', null), '变形')
})

test('requestTableTab：监听器把 handled 置 true 才算切换成功', () => {
  const target = new EventTarget()
  let received = null
  target.addEventListener(SHOW_TABLE_TAB_EVENT, (event) => {
    received = event.detail
    event.detail.handled = true
  })
  assert.equal(requestTableTab(RESULT_TABLE_TAB, target), true)
  assert.deepEqual(received, { tab: RESULT_TABLE_TAB, handled: true })

  // 没有监听器：返回 false（调用方据此提示，不假装切了）。
  assert.equal(requestTableTab(RESULT_TABLE_TAB, new EventTarget()), false)
  assert.equal(requestTableTab(RESULT_TABLE_TAB, undefined), false)
})

/* ────────────────────────────── 注册契约 ────────────────────────────── */

test('结果页 7 条命令：id / tab / group / order 与骨架占位一致', () => {
  const commands = createResultCommands({ store: createStore() })
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(byId.size, 7)
  const expected = [
    ['struct.result.deformation', '显示', 10],
    ['struct.result.moment', '显示', 11],
    ['struct.result.shear', '显示', 12],
    ['struct.result.axial', '显示', 13],
    ['struct.result.stress', '显示', 14],
    ['struct.result.table', '输出', 20],
    ['struct.result.report', '输出', 21],
  ]
  for (const [id, group, order] of expected) {
    const command = byId.get(id)
    assert.ok(command !== undefined, `缺少命令 ${id}`)
    assert.equal(command.tab, RESULT_TAB)
    assert.equal(command.group, group)
    assert.equal(command.order, order)
  }
  // 6 条真命令 + 1 个占位。
  for (const id of [
    'struct.result.deformation',
    'struct.result.moment',
    'struct.result.shear',
    'struct.result.axial',
    'struct.result.stress',
    'struct.result.table',
  ]) {
    assert.equal(typeof byId.get(id).run, 'function', `${id} 应有 run`)
  }
  assert.equal(byId.get('struct.result.report').run, undefined)
  assert.equal(byId.get('struct.result.report').planned, '后续阶段')
})

test('结果视图：无结果也允许切换（不设置 enabled 禁用）', () => {
  const commands = createResultCommands({ store: createStore() })
  for (const command of commands.slice(0, 5)) {
    assert.equal(command.enabled, undefined, `${command.id} 不该用 enabled 表达"有结果"`)
  }
})

/* ────────────────────────────── 行为 ────────────────────────────── */

test('结果视图：点击调 setResultView 并提示当前视图；标题随视图变化', () => {
  const store = createStore('deformation')
  const reports = []
  const commands = createResultCommands({
    store,
    report: (message) => reports.push(message),
  })
  const byId = new Map(commands.map((command) => [command.id, command]))

  assert.equal(titleOf(byId.get('struct.result.deformation')), '✓ 变形')
  assert.equal(titleOf(byId.get('struct.result.moment')), '弯矩')

  byId.get('struct.result.moment').run()
  assert.deepEqual(store.calls, ['moment'])
  assert.equal(reports.at(-1), '结果视图：弯矩')
  assert.equal(titleOf(byId.get('struct.result.moment')), '✓ 弯矩')
  assert.equal(titleOf(byId.get('struct.result.deformation')), '变形')
})

test('结果表：宿主切换成功时宣布成功；没有入口时提示用户点底栏', () => {
  const switched = []
  const target = new EventTarget()
  target.addEventListener(SHOW_TABLE_TAB_EVENT, (event) => {
    switched.push(event.detail.tab)
    event.detail.handled = true
  })
  const reports = []
  const [table] = createResultCommands({
    store: createStore(),
    report: (message) => reports.push(message),
    target,
  }).filter((command) => command.id === 'struct.result.table')
  assert.equal(table.run(), '已切到底栏「结果表」')
  assert.deepEqual(switched, [RESULT_TABLE_TAB])

  // 没有监听器：明确提示，不能返回"已切换"。
  const [unavailable] = createResultCommands({
    store: createStore(),
    report: () => {},
    target: new EventTarget(),
  }).filter((command) => command.id === 'struct.result.table')
  assert.match(unavailable.run(), /请在底栏点「结果表」/)
})

/* ────────────────────────────── 注册器 ────────────────────────────── */

test('注册器：函数标题按解析后的文本比较，只有标题真的变了才重注册', () => {
  const { api, commands, calls } = createApi()
  const store = createStore('deformation')
  const registrar = createRibbonCommandRegistrar({
    api,
    commands: () => createResultCommands({ store }),
    label: '「结果」',
  })
  registrar.sync()
  assert.equal(commands.size, 7)
  assert.equal(calls.filter((call) => call.startsWith('register:')).length, 7)
  assert.equal(titleOf(commands.get('struct.result.deformation')), '✓ 变形')

  // 状态没变：重复 sync 不重建。
  registrar.sync()
  assert.equal(calls.filter((call) => call.startsWith('register:')).length, 7)

  // 切到弯矩：只有 deformation / moment 两条标题变化。
  store.resultView = 'moment'
  registrar.sync()
  const after = calls.slice(7)
  assert.deepEqual(after.sort(), [
    'register:struct.result.deformation',
    'register:struct.result.moment',
    'unregister:struct.result.deformation',
    'unregister:struct.result.moment',
  ])
  assert.equal(titleOf(commands.get('struct.result.moment')), '✓ 弯矩')
  assert.equal(titleOf(commands.get('struct.result.deformation')), '变形')

  registrar.dispose()
  assert.equal(commands.size, 0)
})

test('注册器：同 id 骨架占位仍在时只告警一次并点名要删的占位文件', () => {
  const { api } = createApi(new Set(['struct.result.moment']))
  const warnings = []
  const registrar = createRibbonCommandRegistrar({
    api,
    commands: () => createResultCommands({ store: createStore() }),
    label: '「结果」',
    warn: (message) => warnings.push(message),
  })
  registrar.sync()
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /1 条「结果」命令/)
  assert.match(warnings[0], /ribbon-skeleton\.js/)
  assert.match(warnings[0], /合并/)
  registrar.sync()
  assert.equal(warnings.length, 1, '已知占位冲突不重复告警')
  registrar.dispose()
})

test('注册器：装配错误（缺 registerRibbonCommand / commands）在装配期就报错', () => {
  assert.throws(
    () => createRibbonCommandRegistrar({ api: {}, commands: () => [] }),
    /registerRibbonCommand/,
  )
  assert.throws(
    () => createRibbonCommandRegistrar({ api: createApi().api }),
    /commands\(\)/,
  )
})
