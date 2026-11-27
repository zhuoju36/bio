/**
 * 「结果」页非视图命令的单元测试（`node --test`，替身 store / 宿主）。
 *
 * 8 条结果**视图**命令（注册、标题随当前视图变化、点击落到正确枚举）在
 * `view-commands.test.js`；本文件覆盖同一模块的其余部分：
 *
 *  1. 结果表命令只在宿主真的切了标签时宣布成功，否则提示用户点底栏
 *     ——**不假装切换**；
 *  2. 「报告…」是无 `run` 的显式占位（`planned: '后续阶段'`）；
 *  3. 注册器按解析后的标题文本判断是否重注册（函数标题也能生效），
 *     同 id 骨架占位只告警一次。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { translate } from './i18n.js'
import { structMessages } from './messages.js'
import {
  RESULT_GROUP_DEFORMATION,
  RESULT_GROUP_FRAME_STRESS,
  RESULT_GROUP_OUTPUT,
  RESULT_GROUP_STRESS,
  RESULT_TABLE_TAB,
  RESULT_TAB,
  RESULT_VIEW_COMPONENTS,
  RESULT_VIEW_EVENT,
  SHOW_TABLE_TAB_EVENT,
  createResultCommands,
  createRibbonCommandRegistrar,
  requestTableTab,
} from './view-commands.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

function createStore(initial = 'deformation') {
  const calls = []
  return {
    resultView: initial,
    showUndeformed: false,
    frameStressComponent: 'axial',
    calls,
    setResultView(view) {
      calls.push(view)
      this.resultView = view
    },
    setFrameStressComponent(value) {
      calls.push(`component:${String(value)}`)
      this.frameStressComponent = value
    },
    setShowUndeformed(value) {
      calls.push(`undeformed:${String(value)}`)
      this.showUndeformed = value === true
    },
  }
}

function createApi(existing = new Set()) {
  const commands = new Map()
  const calls = []
  /** 勾选态变化应走 ribbon.refresh()（就地换槽），不重注册。 */
  const refreshes = []
  return {
    commands,
    calls,
    refreshes,
    api: {
      shell: {
        ribbon: {
          refresh() {
            refreshes.push('refresh')
          },
        },
      },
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

/** 取勾选态：没有声明 checked 的命令返回 undefined。 */
const checkedOf = (command) =>
  typeof command.checked === 'function' ? command.checked() : undefined

/* ────────────────────────────── 纯函数 ────────────────────────────── */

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

test('结果表 / 报告占位：id / tab / group / order 与结果页布局一致', () => {
  const commands = createResultCommands({ store: createStore() })
  const byId = new Map(commands.map((command) => [command.id, command]))
  // 13 个视图（框架应力拆成 4 个分量按钮）+ 放大/着色/原始构形 3 个命令 +
  // 结果表 + 报告占位。视图命令本身在 view-commands.test.js。
  assert.equal(byId.size, 18)

  const table = byId.get('struct.result.table')
  assert.ok(table !== undefined)
  assert.equal(table.tab, RESULT_TAB)
  assert.equal(table.group, RESULT_GROUP_OUTPUT)
  assert.equal(table.groupLabel(), translate('zh-CN', 'struct.group.output'))
  assert.equal(table.order, 40)
  assert.equal(typeof table.run, 'function')

  const report = byId.get('struct.result.report')
  assert.ok(report !== undefined)
  assert.equal(report.tab, RESULT_TAB)
  assert.equal(report.group, RESULT_GROUP_OUTPUT)
  assert.equal(report.groupLabel(), translate('zh-CN', 'struct.group.output'))
  assert.equal(report.order, 41)
  assert.equal(report.run, undefined, '报告是占位：不要给它 run')
  assert.equal(report.planned, '后续阶段')

  // 原始构形开关：变形组的勾选命令（默认关，标题纯名称）。
  const undeformed = byId.get('struct.result.undeformed')
  assert.ok(undeformed !== undefined)
  assert.equal(undeformed.tab, RESULT_TAB)
  assert.equal(undeformed.group, RESULT_GROUP_DEFORMATION)
  assert.equal(undeformed.order, 15)
  assert.equal(typeof undeformed.checked, 'function')
  assert.equal(typeof undeformed.run, 'function')
})

/* ────────────────────────────── 行为 ────────────────────────────── */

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

test('原始模型：RESULT_VIEW_COMPONENTS 没有 none，切过去不派发 component', () => {
  // 「原始模型」不是某个结果分量的图：点它只清空视口结果图层，**不许**把
  // 用户当前的结果表分量切走（否则切回来时表已经换了列）。
  assert.equal(Object.hasOwn(RESULT_VIEW_COMPONENTS, 'none'), false)
  assert.equal(RESULT_VIEW_COMPONENTS.none, undefined)

  const target = new EventTarget()
  const events = []
  target.addEventListener(RESULT_VIEW_EVENT, (event) => events.push(event.detail))
  const store = createStore()
  const none = createResultCommands({ store, target }).find(
    (command) => command.id === 'struct.result.none',
  )
  assert.equal(none.run(), '结果视图：原始模型')
  assert.equal(store.resultView, 'none')
  assert.deepEqual(events, [], '切原始模型不得派发结果表分量事件')

  // 对照：切「弯矩 M_z」才派发 M_z（证明上面的空数组不是监听器挂错了）。
  const momentZ = createResultCommands({ store, target }).find(
    (command) => command.id === 'struct.result.moment-mz',
  )
  momentZ.run()
  assert.deepEqual(events, [{ component: 'M_z', handled: false }])
})

test('无可用结果时切结果视图：不再报告「结果视图：X」（不盖掉 store 的求解指路 toast）', () => {
  const store = createStore('none')
  store.hasAvailableResult = () => false
  const reports = []
  const deformation = createResultCommands({ store, report: (message) => reports.push(message) }).find(
    (command) => command.id === 'struct.result.deformation',
  )
  assert.equal(deformation.run(), '')
  assert.deepEqual(reports, [], '报告通道保持安静：store 已经弹了「暂无结果…」')
  assert.equal(store.resultView, 'deformation', '视图状态照常切换')
})

/* ────────────────────────────── 注册器 ────────────────────────────── */

test('注册器：切结果视图只 refresh（勾选态就地换槽），标题不变就不重注册', () => {
  const { api, commands, calls, refreshes } = createApi()
  const store = createStore('deformation')
  const registrar = createRibbonCommandRegistrar({
    api,
    commands: () => createResultCommands({ store }),
    label: '「结果」',
  })
  registrar.sync()
  assert.equal(commands.size, 18)
  assert.equal(calls.filter((call) => call.startsWith('register:')).length, 18)
  assert.equal(titleOf(commands.get('struct.result.deformation')), '变形')
  assert.equal(checkedOf(commands.get('struct.result.deformation')), true)

  // 状态没变：重复 sync 不重建，也不刷新。
  registrar.sync()
  assert.equal(calls.filter((call) => call.startsWith('register:')).length, 18)
  assert.equal(refreshes.length, 0)

  // 切到弯矩 M_z：勾选态转移，但**标题全部不变** → 一条都不重注册；
  // 只调用一次 ribbon.refresh() 让功能区就地更新勾选槽（不重建按钮 = 不位移）。
  store.resultView = 'momentZ'
  registrar.sync()
  assert.deepEqual(calls.slice(18), [], '切视图不应注销/重注册任何命令')
  assert.equal(refreshes.length, 1)
  assert.equal(checkedOf(commands.get('struct.result.moment-mz')), true)
  assert.equal(checkedOf(commands.get('struct.result.deformation')), false)
  assert.equal(titleOf(commands.get('struct.result.moment-mz')), '弯矩 M_z')
  assert.equal(titleOf(commands.get('struct.result.deformation')), '变形')

  // 切到没有关联表格的视图（none）同样只 refresh。
  store.resultView = 'none'
  registrar.sync()
  assert.deepEqual(calls.slice(18), [])
  assert.equal(refreshes.length, 2)
  assert.equal(checkedOf(commands.get('struct.result.none')), true)

  registrar.dispose()
  assert.equal(commands.size, 0)
})

test('注册器：同 id 骨架占位仍在时只告警一次并点名要删的占位文件', () => {
  // 当前分支的骨架已没有结果占位；用一条仍在清单里的 id 模拟"合并前占位未删"。
  const { api } = createApi(new Set(['struct.result.moment-mz']))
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


test('原始构形开关：勾选态读 store，点击切换并回执（默认关）', () => {
  const store = createStore('deformation')
  const reports = []
  const undeformed = createResultCommands({
    store,
    report: (message) => reports.push(message),
  }).find((command) => command.id === 'struct.result.undeformed')
  assert.equal(undeformed.checked(), false, '默认不叠加原始构形')
  assert.equal(undeformed.run(), '已显示原始构形')
  assert.deepEqual(store.calls, ['undeformed:true'])
  assert.equal(undeformed.checked(), true)
  assert.equal(undeformed.run(), '已隐藏原始构形，只看变形图')
  assert.deepEqual(store.calls, ['undeformed:true', 'undeformed:false'])
  assert.equal(undeformed.checked(), false)
  assert.deepEqual(reports, ['已显示原始构形', '已隐藏原始构形，只看变形图'])
})


/* ─────────────────────────── 框架应力（P148） ─────────────────────────── */

test('框架应力：四个分量按钮，独立「框架应力」分组，order 31–34', () => {
  const store = createStore('frameStress')
  const byId = new Map(
    createResultCommands({ store }).map((command) => [command.id, command]),
  )
  const defs = [
    ['struct.result.frame-stress.axial', 31, 'axial', 'struct.frameStress.component.axial'],
    ['struct.result.frame-stress.shear-y', 32, 'shearY', 'struct.frameStress.component.shearY'],
    ['struct.result.frame-stress.shear-z', 33, 'shearZ', 'struct.frameStress.component.shearZ'],
    ['struct.result.frame-stress.von-mises', 34, 'vonMises', 'struct.frameStress.component.vonMises'],
  ]
  for (const [id, order, component, labelKey] of defs) {
    const command = byId.get(id)
    assert.ok(command !== undefined, `缺少 ${id}`)
    assert.equal(command.tab, RESULT_TAB)
    assert.equal(command.group, RESULT_GROUP_FRAME_STRESS)
    assert.equal(command.order, order)
    assert.equal(command.title(), translate('zh-CN', labelKey))
    assert.match(command.icon, /^<svg /)
    assert.equal(command.kind, undefined, '是按钮，不是下拉')
    // 夹具当前分量是 axial：只有轴向按钮勾选。
    assert.equal(command.checked(), component === 'axial', `${id} 的勾选态必须比分量`)
  }
  // 旧的单按钮 + 分量下拉不能残留（否则同一功能两套入口）。
  assert.equal(byId.has('struct.result.frame-stress'), false)
  assert.equal(byId.has('struct.result.frame-stress-component'), false)
})

test('框架应力：点按钮先写分量再切视图；四个按钮互斥勾选', () => {
  const store = createStore('stress')
  const reports = []
  const commands = createResultCommands({ store, report: (message) => reports.push(message) })
  const byId = new Map(commands.map((command) => [command.id, command]))

  assert.equal(byId.get('struct.result.frame-stress.shear-z').run(), '结果视图：z 向剪应力')
  assert.deepEqual(store.calls, ['component:shearZ', 'frameStress'], '先分量、后视图')
  assert.equal(store.frameStressComponent, 'shearZ')
  // 只有 z 向剪勾选，其余三个不勾。
  for (const id of [
    'struct.result.frame-stress.axial',
    'struct.result.frame-stress.shear-y',
    'struct.result.frame-stress.shear-z',
    'struct.result.frame-stress.von-mises',
  ]) {
    const expected = id === 'struct.result.frame-stress.shear-z'
    assert.equal(byId.get(id).checked(), expected, `${id} 勾选态`)
  }

  // 点另一个分量：只换分量，不重复弹「结果视图」以外的提示。
  store.calls.length = 0
  reports.length = 0
  assert.equal(byId.get('struct.result.frame-stress.von-mises').run(), '结果视图：冯米斯应力')
  assert.deepEqual(store.calls, ['component:vonMises', 'frameStress'])
  assert.equal(byId.get('struct.result.frame-stress.von-mises').checked(), true)
  assert.equal(byId.get('struct.result.frame-stress.shear-z').checked(), false)
})

test('i18n：框架应力按钮 / 分量 / 禁用原因 / 图例中英都在', () => {
  const keys = [
    'struct.group.frameStress',
    'struct.frameStress.component.axial',
    'struct.frameStress.component.shearY',
    'struct.frameStress.component.shearZ',
    'struct.frameStress.component.vonMises',
    'struct.viewport.frameStress.title',
    'struct.viewport.frameStress.note',
    'struct.viewport.frameStress.loading',
    'struct.viewport.frameStress.empty',
    'struct.viewport.frameStress.error',
    'struct.viewport.frameStress.no-members',
    'struct.viewport.frameStress.degenerate',
  ]
  for (const key of keys) {
    assert.equal(typeof structMessages['zh-CN'][key], 'string', `${key} 缺中文`)
    assert.equal(typeof structMessages['en-US'][key], 'string', `${key} 缺英文`)
    assert.notEqual(structMessages['zh-CN'][key], '')
    assert.notEqual(structMessages['en-US'][key], '')
  }
})
