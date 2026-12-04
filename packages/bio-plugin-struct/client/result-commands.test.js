/**
 * 「结果」页非视图命令的单元测试（`node --test`，替身 store / 宿主）。
 *
 * 11 条结果**视图**按钮（注册、标题随当前视图变化、点击落到正确枚举）在
 * `view-commands.test.js`；本文件覆盖同一模块的其余部分：
 *
 *  1. 「变形 / 振型」合并下拉（用户 2026-12-05 裁决）：options / selected /
 *     select / enabled，以及无模态数据时的提示；
 *  2. 结果表命令只在宿主真的切了标签时宣布成功，否则提示用户点底栏
 *     ——**不假装切换**；
 *  3. 「报告…」是无 `run` 的显式占位（`planned: '后续阶段'`）；
 *  4. 注册器按解析后的标题文本判断是否重注册（函数标题也能生效），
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
    // 「变形 / 振型」下拉的提示要用到：模态数据 + 当前阶次 + 屈曲结果。
    modal: null,
    buckling: null,
    modeOrder: 1,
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

/** 取下拉当前选中值：不是下拉/没有 selected 的命令返回 undefined。 */
const selectedOf = (command) =>
  typeof command.selected === 'function' ? command.selected() : undefined

/** 有模态数据的替身结果（频率用于短文案断言）。 */
const MODAL = {
  frequencies: [8.2, 3.417, 12.5],
  modes: [
    [3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ],
  converged: true,
}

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
  // 12 个视图（框架应力拆成 4 个分量按钮；P313 不再有「原始」）+
  // 放大/着色/原始构形 3 个命令 + 结果表 + 报告占位。视图命令本身在
  // view-commands.test.js。
  assert.equal(byId.size, 17)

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


/* ─────────────────────── 「变形 / 振型」合并下拉 ─────────────────────── */

/** 从一组结果命令里取「变形」下拉（合并后的唯一视图入口）。 */
const deformationOf = (commands) =>
  commands.find((command) => command.id === 'struct.result.deformation')

test('变形下拉：kind / id / order / options 契约（用户 2026-12-05 裁决）', () => {
  const byId = new Map(
    createResultCommands({ store: createStore() }).map((command) => [command.id, command]),
  )
  const deformation = byId.get('struct.result.deformation')
  assert.ok(deformation !== undefined)
  assert.equal(deformation.kind, 'dropdown')
  assert.equal(deformation.tab, RESULT_TAB)
  assert.equal(deformation.group, RESULT_GROUP_DEFORMATION)
  assert.equal(deformation.groupLabel(), translate('zh-CN', 'struct.group.deformation'))
  assert.equal(deformation.order, 10, '合并后 order 仍是 10，不挪组')
  assert.equal(deformation.size, 'small')
  assert.match(deformation.icon, /^<svg /)
  assert.equal(deformation.run, undefined, '下拉没有 run；选择走 select()')
  assert.equal(
    deformation.checked,
    undefined,
    '下拉的选中态由 selected() 的按钮文字表达，不再有勾选槽',
  )
  assert.deepEqual(deformation.options(), [
    { value: 'deformation', label: '变形' },
    { value: 'mode', label: '振型' },
  ])
  assert.equal(deformation.selected(), 'deformation')
  assert.equal(deformation.enabled(), true, '无结果也允许切：不能因为没模态数据就禁用')
  // 独立「振型」按钮已删除；命令总数不变（原来两个按钮 = 现在一条下拉）。
  assert.equal(byId.has('struct.result.mode'), false)
  assert.equal(byId.size, 17)
})

test('变形下拉：selected() 现读 resultView——振型 → mode，其余 → deformation', () => {
  for (const [view, expected] of [
    ['deformation', 'deformation'],
    ['mode', 'mode'],
    ['momentY', 'deformation'],
    ['none', 'deformation'],
  ]) {
    const deformation = deformationOf(createResultCommands({ store: createStore(view) }))
    assert.equal(deformation.selected(), expected, `当前视图 ${view} 时下拉应显示 ${expected}`)
  }
})

test('变形下拉：选「变形」切回 deformation 并刷新功能区，非法值忽略', () => {
  const store = createStore('mode')
  const refresh = createApi()
  const deformation = deformationOf(createResultCommands({ store, api: refresh.api }))

  deformation.select('deformation')
  assert.equal(store.resultView, 'deformation')
  assert.deepEqual(store.calls, ['deformation'])
  assert.equal(refresh.refreshes.length, 1, 'select 后刷新功能区（按钮文字跟着变）')

  for (const bad of ['', 'none', undefined, null, { value: 'mode' }]) deformation.select(bad)
  assert.deepEqual(store.calls, ['deformation'], '非法值不写 resultView')
  assert.equal(refresh.refreshes.length, 1)
})

test('变形下拉：选「振型」切视图并按当前阶次给短文案（不追加「结果视图：X」）', () => {
  const store = createStore('deformation')
  store.modal = MODAL
  store.modeOrder = 2
  const refresh = createApi()
  const reports = []
  const deformation = deformationOf(
    createResultCommands({ store, report: (message) => reports.push(message), api: refresh.api }),
  )

  deformation.select('mode')
  assert.equal(store.resultView, 'mode')
  assert.deepEqual(store.calls, ['mode'])
  assert.equal(reports.at(-1), '第 2 阶振型：f = 3.417 Hz', '短文案只保留阶次与频率')
  assert.equal(reports.length, 1)
  assert.equal(refresh.refreshes.length, 1)
})

test('变形下拉：无模态数据选「振型」仍切视图并明确说原因（下拉不禁用）', () => {
  const store = createStore('deformation')
  const reports = []
  const deformation = deformationOf(
    createResultCommands({ store, report: (message) => reports.push(message) }),
  )
  deformation.select('mode')
  assert.equal(store.resultView, 'mode', '无模态数据也允许切：视口会写「暂无结果」')
  assert.equal(reports.at(-1), '当前结果没有模态数据（先做模态分析）')
})

test('变形下拉：无可用结果时不追加提示（不盖掉 store 的求解指路 toast）', () => {
  const store = createStore('none')
  store.hasAvailableResult = () => false
  const reports = []
  const refresh = createApi()
  const deformation = deformationOf(
    createResultCommands({ store, report: (message) => reports.push(message), api: refresh.api }),
  )
  deformation.select('mode')
  assert.deepEqual(reports, [], '报告通道保持安静：store 已经弹了「暂无结果…」')
  assert.equal(store.resultView, 'mode', '视图状态照常切换')
  assert.equal(refresh.refreshes.length, 1)
})

test('变形下拉：有屈曲结果但无模态数据时，提示补「屈曲只有因子、没有模态向量」', () => {
  const store = createStore('deformation')
  store.buckling = { factors: [2.31], referenceCase: '恒载' }
  const reports = []
  const deformation = deformationOf(
    createResultCommands({ store, report: (message) => reports.push(message) }),
  )
  deformation.select('mode')
  assert.match(reports.at(-1), /^当前结果没有模态数据（先做模态分析）/)
  assert.match(reports.at(-1), /屈曲结果只有屈曲因子/)
  assert.match(reports.at(-1), /没有屈曲模态向量/)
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
  assert.equal(commands.size, 17)
  assert.equal(calls.filter((call) => call.startsWith('register:')).length, 17)
  assert.equal(titleOf(commands.get('struct.result.deformation')), '变形')
  assert.equal(selectedOf(commands.get('struct.result.deformation')), 'deformation')

  // 状态没变：重复 sync 不重建，也不刷新。
  registrar.sync()
  assert.equal(calls.filter((call) => call.startsWith('register:')).length, 17)
  assert.equal(refreshes.length, 0)

  // 切到弯矩 M_z：勾选态转移，但**标题全部不变** → 一条都不重注册；
  // 只调用一次 ribbon.refresh() 让功能区就地更新勾选槽（不重建按钮 = 不位移）。
  store.resultView = 'momentZ'
  registrar.sync()
  assert.deepEqual(calls.slice(17), [], '切视图不应注销/重注册任何命令')
  assert.equal(refreshes.length, 1)
  assert.equal(checkedOf(commands.get('struct.result.moment-mz')), true)
  assert.equal(selectedOf(commands.get('struct.result.deformation')), 'deformation')
  assert.equal(titleOf(commands.get('struct.result.moment-mz')), '弯矩 M_z')
  assert.equal(titleOf(commands.get('struct.result.deformation')), '变形')

  // 切到原始模型（none）同样只 refresh：P313 没有「原始」按钮，因此
  // 没有任何命令被勾选（状态仍合法，由「还原视图」进入）。
  store.resultView = 'none'
  registrar.sync()
  assert.deepEqual(calls.slice(17), [])
  assert.equal(refreshes.length, 2)
  assert.equal(
    [...commands.values()].some((command) => checkedOf(command) === true),
    false,
    'none 视图不应勾选任何结果按钮',
  )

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
  assert.equal(undeformed.run(), '已显示原始')
  assert.deepEqual(store.calls, ['undeformed:true'])
  assert.equal(undeformed.checked(), true)
  assert.equal(undeformed.run(), '已隐藏原始，只看变形图')
  assert.deepEqual(store.calls, ['undeformed:true', 'undeformed:false'])
  assert.equal(undeformed.checked(), false)
  assert.deepEqual(reports, ['已显示原始', '已隐藏原始，只看变形图'])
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
