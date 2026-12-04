/**
 * 荷载页「显示荷载」组（P304 / 需求 5）的单元测试：三个独立开关 + 样式/方向下拉。
 *
 * 钉住四件事：
 *  1. **独立**：点 / 框架 / 面三个开关互不牵连（不是"总开关 + 分类"）；
 *  2. **勾选态**标题纯名称、`checked()` 现读 store（与其它图层开关同契约）；
 *  3. **过滤纯函数**：分类与方向（重力 / 全局轴 / 局部轴）由 `loads.js` 唯一口径，
 *     测试直接对表格，不经过视口；
 *  4. 样式下拉**只写** `store.loadDisplayPatternId`：切荷载显示样式不会改结果页
 *     的 `caseName`；选值通过 `bio:struct-load-display-pattern` 广播
 *     （`patternId: null` = 全部样式）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { setLocale, translate } from './i18n.js'
import {
  LOAD_DIRECTION_FILTERS,
  loadCaseNames,
  loadCombinationNames,
  loadDirectionCategory,
  loadDisplayAllowed,
  loadDisplayCategory,
  loadDisplayDirectionClass,
} from './loads.js'
import {
  LOAD_DISPLAY_GROUP,
  LOAD_DISPLAY_TAB,
  createLoadDisplayCommands,
  loadDirectionFilterLabel,
} from './load-display-commands.js'
import {
  LOAD_DISPLAY_PATTERN_EVENT,
  LOAD_PATTERN_ALL,
  loadPatternChoices,
} from './load-patterns.js'

const zh = (key, params) => translate('zh-CN', key, params)
const titleOf = (command) => (typeof command.title === 'function' ? command.title() : command.title)
const checkedOf = (command) =>
  typeof command.checked === 'function' ? command.checked() : undefined
const byId = (commands, id) => {
  const command = commands.find((item) => item.id === id)
  assert.ok(command, `缺少命令 ${id}`)
  return command
}

const DOCUMENT = {
  frameSections: [],
  patterns: [
    { id: 10, name: '恒载样式', kind: 'dead', loads: [{ kind: 'nodal', joint: 1 }] },
    { id: 11, name: '风载样式', kind: 'wind', loads: [] },
    { id: 11, name: '重复 id 应被忽略', kind: 'wind', loads: [] },
    null,
    { id: 0, name: '坏 id' },
  ],
  // 结果层的工况仍存在，但荷载显示不再读它们；保留是为了证明下拉不会列出来。
  loadCases: [{ name: '恒载' }, { name: '风载' }],
  loadCombinations: [{ name: '基本组合' }],
}

function createStore(initial = {}) {
  const values = {
    document: DOCUMENT,
    caseName: null,
    loadDisplayPatternId: null,
    showPointLoads: false,
    showFrameLoads: false,
    showSurfaceLoads: false,
    loadDirectionFilter: 'all',
    ...initial,
  }
  const calls = []
  return {
    calls,
    get document() {
      return values.document
    },
    get caseName() {
      return values.caseName
    },
    get loadDisplayPatternId() {
      return values.loadDisplayPatternId
    },
    get showPointLoads() {
      return values.showPointLoads
    },
    get showFrameLoads() {
      return values.showFrameLoads
    },
    get showSurfaceLoads() {
      return values.showSurfaceLoads
    },
    get loadDirectionFilter() {
      return values.loadDirectionFilter
    },
    get showLoads() {
      return values.showPointLoads || values.showFrameLoads || values.showSurfaceLoads
    },
    loadDisplayPatternOf() {
      // 与真实 store 同口径：选中 id 合法就用它；'all' 原样；否则第一条样式。
      const patterns = Array.isArray(values.document?.patterns)
        ? values.document.patterns.filter(
            (pattern) => pattern !== null && typeof pattern === 'object' && Number.isInteger(pattern.id) && pattern.id > 0,
          )
        : []
      if (values.loadDisplayPatternId === LOAD_PATTERN_ALL) return LOAD_PATTERN_ALL
      if (
        Number.isInteger(values.loadDisplayPatternId) &&
        patterns.some((pattern) => pattern.id === values.loadDisplayPatternId)
      ) {
        return values.loadDisplayPatternId
      }
      return patterns.length > 0 ? patterns[0].id : null
    },
    setLoadDisplayPatternId(selection) {
      calls.push(`setLoadDisplayPatternId:${String(selection)}`)
      values.loadDisplayPatternId = selection
      return true
    },
    setLoadVisibility(patch) {
      const before = `${values.showPointLoads},${values.showFrameLoads},${values.showSurfaceLoads}`
      if (typeof patch.point === 'boolean') values.showPointLoads = patch.point
      if (typeof patch.frame === 'boolean') values.showFrameLoads = patch.frame
      if (typeof patch.surface === 'boolean') values.showSurfaceLoads = patch.surface
      calls.push(`setLoadVisibility:${patch.point},${patch.frame},${patch.surface}`)
      return before !== `${values.showPointLoads},${values.showFrameLoads},${values.showSurfaceLoads}`
    },
    setShowPointLoads(value) {
      calls.push(`setShowPointLoads:${String(value)}`)
      values.showPointLoads = Boolean(value)
    },
    setShowFrameLoads(value) {
      calls.push(`setShowFrameLoads:${String(value)}`)
      values.showFrameLoads = Boolean(value)
    },
    setShowSurfaceLoads(value) {
      calls.push(`setShowSurfaceLoads:${String(value)}`)
      values.showSurfaceLoads = Boolean(value)
    },
    setLoadDirectionFilter(value) {
      calls.push(`setLoadDirectionFilter:${String(value)}`)
      values.loadDirectionFilter = value
    },
    setCase(value) {
      calls.push(`setCase:${String(value)}`)
      values.caseName = value
    },
  }
}

function build(storeOptions = {}, extra = {}) {
  const store = createStore(storeOptions)
  const reports = []
  const commands = createLoadDisplayCommands({
    store,
    report: (message) => reports.push(message),
    ...extra,
  })
  return { store, reports, commands }
}

/* ───────────────────────────── 纯函数 ───────────────────────────── */

test('loadDisplayCategory：nodal→point / line→frame / surface→surface / 温度不画', () => {
  assert.equal(loadDisplayCategory({ kind: 'nodal' }), 'point')
  assert.equal(loadDisplayCategory({ kind: 'line' }), 'frame')
  assert.equal(loadDisplayCategory({ kind: 'surface' }), 'surface')
  assert.equal(loadDisplayCategory({ kind: 'temperature' }), null, '温度以约束应变参与，不画箭头')
  for (const bad of [null, undefined, {}, { kind: 'x' }]) {
    assert.equal(loadDisplayCategory(bad), null)
  }
})

test('loadDirectionCategory：gravity / 全局轴 / 局部轴，未知方向不猜', () => {
  assert.equal(loadDirectionCategory('gravity'), 'gravity')
  for (const name of ['global-X', 'global-Y', 'global-Z']) {
    assert.equal(loadDirectionCategory(name), 'global')
  }
  for (const name of ['local-x', 'local-y', 'local-z']) {
    assert.equal(loadDirectionCategory(name), 'local')
  }
  for (const bad of ['', 'down', null, 1]) assert.equal(loadDirectionCategory(bad), null)
})

test('loadDisplayAllowed：三个分类开关独立；方向过滤 all/gravity/global/local', () => {
  const point = { kind: 'nodal', components: { fz: -1000 } }
  const line = { kind: 'line', direction: 'local-y' }
  const surface = { kind: 'surface', direction: 'global-Z' }
  const all = { point: true, frame: true, surface: true, direction: 'all' }
  assert.equal(loadDisplayAllowed(point, all), true)
  assert.equal(loadDisplayAllowed(line, all), true)
  assert.equal(loadDisplayAllowed(surface, all), true)

  // 独立：只开一个分类时，另外两类必须被排除（不是"任一开关就全画"）。
  assert.equal(loadDisplayAllowed(point, { ...all, point: false }), false)
  assert.equal(loadDisplayAllowed(line, { ...all, frame: false }), false)
  assert.equal(loadDisplayAllowed(surface, { ...all, surface: false }), false)
  assert.equal(loadDisplayAllowed(point, { frame: true, surface: true }), false)
  assert.equal(loadDisplayAllowed(point, { point: true }), true)

  // 方向过滤：按方向名归类，不按分类。
  assert.equal(loadDisplayAllowed(point, { ...all, direction: 'gravity' }), true)
  assert.equal(loadDisplayAllowed(line, { ...all, direction: 'gravity' }), false)
  assert.equal(loadDisplayAllowed(line, { ...all, direction: 'local' }), true)
  assert.equal(loadDisplayAllowed(surface, { ...all, direction: 'global' }), true)
  assert.equal(loadDisplayAllowed(surface, { ...all, direction: 'local' }), false)
  // 未知方向：all 下照画；指定类别时排除；未知 kind 一律不画。
  assert.equal(loadDisplayAllowed({ kind: 'line', direction: 'down' }, all), true)
  assert.equal(loadDisplayAllowed({ kind: 'line', direction: 'down' }, { ...all, direction: 'local' }), false)
  assert.equal(loadDisplayAllowed({ kind: 'temperature', direction: 'gravity' }, all), false)
  assert.equal(loadDisplayAllowed({ kind: 'nodal', components: { mz: 500 } }, { ...all, direction: 'global' }), false)
  assert.equal(loadDisplayAllowed(point, null), false, '坏 filters 当"全关"，不画越权')
})

test('loadDisplayDirectionClass：结点荷载按全局力分量归类（重力 / 全局轴 / 无力矩方向）', () => {
  // 纯向下结点力 = 重力方向；带水平分量 = 全局轴；只有力矩 = 没有平动方向。
  assert.equal(loadDisplayDirectionClass({ kind: 'nodal', components: { fz: -1000 } }), 'gravity')
  assert.equal(
    loadDisplayDirectionClass({ kind: 'nodal', components: { fx: 1000, fz: -1000 } }),
    'global',
  )
  assert.equal(loadDisplayDirectionClass({ kind: 'nodal', components: { mz: 500 } }), null)
  assert.equal(loadDisplayDirectionClass({ kind: 'line', direction: 'local-y' }), 'local')
  assert.equal(loadDisplayDirectionClass({ kind: 'surface', direction: 'global-Z' }), 'global')
  // 方向过滤真的包含/排除结点荷载：重力过滤下纯向下结点力保留。
  const gravityPoint = { kind: 'nodal', components: { fz: -1000 } }
  const localPoint = { kind: 'nodal', components: { fx: 800 } }
  const all = { point: true, frame: true, surface: true, direction: 'gravity' }
  assert.equal(loadDisplayAllowed(gravityPoint, all), true)
  assert.equal(loadDisplayAllowed(localPoint, all), false)
})

test('loadCaseNames / loadCombinationNames：文档顺序、去重、坏条目跳过', () => {
  assert.deepEqual(loadCaseNames(DOCUMENT), ['恒载', '风载'])
  assert.deepEqual(loadCombinationNames(DOCUMENT), ['基本组合'])
  for (const bad of [null, {}, { loadCases: 'x' }]) {
    assert.deepEqual(loadCaseNames(bad), [])
    assert.deepEqual(loadCombinationNames(bad), [])
  }
})

test('loadPatternChoices：只列荷载样式，id 去重、不列工况/组合（需求 5）', () => {
  assert.deepEqual(loadPatternChoices(DOCUMENT), [
    { value: '10', label: '恒载样式' },
    { value: '11', label: '风载样式' },
  ])
  assert.equal(loadPatternChoices(DOCUMENT).some((choice) => choice.value === '恒载'), false)
  assert.deepEqual(loadPatternChoices(null), [])
})

/* ───────────────────────────── 命令 ───────────────────────────── */

test('五条命令：tab/group/order 固定，「显示荷载」组独立', () => {
  const { commands } = build()
  assert.deepEqual(
    commands.map((command) => [command.id, command.tab, command.group, command.order]),
    [
      ['struct.load.display.point', LOAD_DISPLAY_TAB, LOAD_DISPLAY_GROUP, 60],
      ['struct.load.display.frame', LOAD_DISPLAY_TAB, LOAD_DISPLAY_GROUP, 61],
      ['struct.load.display.surface', LOAD_DISPLAY_TAB, LOAD_DISPLAY_GROUP, 62],
      ['struct.load.display.pattern', LOAD_DISPLAY_TAB, LOAD_DISPLAY_GROUP, 59],
      ['struct.load.display.direction', LOAD_DISPLAY_TAB, LOAD_DISPLAY_GROUP, 64],
    ],
  )
  for (const command of commands) {
    assert.equal(command.groupLabel(), zh('struct.load.display.group'))
    assert.equal(command.tab, 'load')
  }
  assert.equal(byId(commands, 'struct.load.display.pattern').kind, 'dropdown')
  assert.equal(byId(commands, 'struct.load.display.direction').kind, 'dropdown')
})

test('三个开关独立：run 只改自己那一类，勾选态现读 store', () => {
  const { store, reports, commands } = build()
  const point = byId(commands, 'struct.load.display.point')
  const frame = byId(commands, 'struct.load.display.frame')
  const surface = byId(commands, 'struct.load.display.surface')
  assert.equal(titleOf(point), zh('struct.load.display.point'), '标题是纯名称')
  assert.equal(checkedOf(point), false)
  assert.equal(point.enabled, undefined, '勾选态不是禁用态')

  assert.equal(point.run(), zh('struct.view.toggle.shown', { label: zh('struct.load.display.noun.point') }))
  assert.equal(store.showPointLoads, true)
  assert.equal(store.showFrameLoads, false, '开点荷载不能捎带开框架荷载')
  assert.equal(store.showSurfaceLoads, false)
  assert.equal(checkedOf(point), true)
  assert.equal(checkedOf(frame), false)

  assert.equal(frame.run(), zh('struct.view.toggle.shown', { label: zh('struct.load.display.noun.frame') }))
  assert.equal(store.showPointLoads, true, '开框架荷载保留点荷载')
  assert.equal(store.showFrameLoads, true)
  assert.equal(store.showSurfaceLoads, false)

  // 关掉点荷载只影响点荷载。
  assert.equal(point.run(), zh('struct.view.toggle.hidden', { label: zh('struct.load.display.noun.point') }))
  assert.equal(store.showPointLoads, false)
  assert.equal(store.showFrameLoads, true)
  assert.equal(store.showSurfaceLoads, false)

  assert.deepEqual(
    reports,
    [
      zh('struct.view.toggle.shown', { label: zh('struct.load.display.noun.point') }),
      zh('struct.view.toggle.shown', { label: zh('struct.load.display.noun.frame') }),
      zh('struct.view.toggle.hidden', { label: zh('struct.load.display.noun.point') }),
    ],
  )
})

test('打开某一类荷载不写样式选择：画布由 loadDisplayPatternOf 回落到第一条', () => {
  const { store, commands } = build({ caseName: null, loadDisplayPatternId: null })
  byId(commands, 'struct.load.display.surface').run()
  assert.equal(store.showSurfaceLoads, true)
  assert.equal(store.caseName, null, '结果当前工况不能被荷载开关改写')
  assert.equal(store.loadDisplayPatternId, null, '没有点下拉就不伪造样式选择')
  assert.deepEqual(store.calls, ['setShowSurfaceLoads:true'])

  // 已有样式/结果工况时同样不动：开关只改显示，不改"看哪条样式/工况"。
  const ready = build({ caseName: '风载', loadDisplayPatternId: 11 })
  byId(ready.commands, 'struct.load.display.point').run()
  assert.equal(ready.store.caseName, '风载')
  assert.equal(ready.store.loadDisplayPatternId, 11)
  assert.equal(ready.store.calls.includes('setCase:风载'), false)
  assert.equal(ready.store.calls.includes('setLoadDisplayPatternId:11'), false)
})

test('荷载样式下拉：只写 loadDisplayPatternId，结果 caseName 不变', () => {
  const { store, commands, reports } = build({ caseName: '基本组合', loadDisplayPatternId: null })
  const command = byId(commands, 'struct.load.display.pattern')
  assert.deepEqual(command.options(), [
    { value: LOAD_PATTERN_ALL, label: zh('struct.load.display.pattern-all') },
    { value: '10', label: '恒载样式' },
    { value: '11', label: '风载样式' },
  ])
  assert.equal(command.selected(), '10', '没有选择时回落到第一条样式')
  assert.equal(command.enabled(), true)
  assert.equal(titleOf(command), zh('struct.load.display.pattern', { pattern: '恒载样式' }))

  command.select('11')
  assert.equal(store.loadDisplayPatternId, 11)
  assert.equal(store.caseName, '基本组合', '切荷载显示样式不能改结果当前工况')
  assert.deepEqual(store.calls, ['setLoadDisplayPatternId:11'])
  assert.equal(titleOf(command), zh('struct.load.display.pattern', { pattern: '风载样式' }), '标题现读样式名')
  assert.deepEqual(reports, [zh('struct.load.display.pattern.toast', { pattern: '风载样式' })])

  // 全部样式：store 收到 'all'；事件 detail 发 null（与工作台契约一致）。
  command.select(LOAD_PATTERN_ALL)
  assert.equal(store.loadDisplayPatternId, LOAD_PATTERN_ALL)
  assert.equal(titleOf(command), zh('struct.load.display.pattern', { pattern: zh('struct.load.display.pattern-all') }))

  // 过期 / 非法值：不写 store。
  command.select('999')
  command.select('')
  assert.equal(store.loadDisplayPatternId, LOAD_PATTERN_ALL)
  assert.deepEqual(store.calls, ['setLoadDisplayPatternId:11', 'setLoadDisplayPatternId:all'])
})

test('样式下拉：没有文档 / 没有样式时禁用并给出可操作原因', () => {
  const emptyDoc = build({ document: null })
  const command = byId(emptyDoc.commands, 'struct.load.display.pattern')
  assert.deepEqual(command.options(), [{ value: LOAD_PATTERN_ALL, label: zh('struct.load.display.pattern-all') }])
  assert.equal(command.enabled(), false)
  assert.equal(command.disabledReason(), zh('struct.load.display.pattern.no-document'))

  const noPatterns = build({ document: { patterns: [], loadCases: [{ name: '恒载' }] } })
  const empty = byId(noPatterns.commands, 'struct.load.display.pattern')
  assert.equal(empty.enabled(), false)
  assert.equal(empty.disabledReason(), zh('struct.load.display.pattern.empty'))
})

test('方向下拉：四个选项（全部 / 重力 / 全局轴 / 局部轴），白名单外忽略', () => {
  const { store, reports, commands } = build()
  const command = byId(commands, 'struct.load.display.direction')
  assert.deepEqual(
    command.options().map((choice) => choice.value),
    [...LOAD_DIRECTION_FILTERS],
  )
  assert.equal(command.selected(), 'all')
  assert.equal(loadDirectionFilterLabel('all'), zh('struct.load.display.direction.all'))
  assert.equal(loadDirectionFilterLabel('bogus'), zh('struct.load.display.direction.all'))
  // 标题不带当前值：tooltip 由 bio-ui 拼成「方向（当前：全部方向）」，
  // 标题里再写一次当前值就会重复。
  assert.equal(titleOf(command), zh('struct.load.display.direction-title'))

  command.select('gravity')
  assert.equal(store.loadDirectionFilter, 'gravity')
  assert.deepEqual(store.calls, ['setLoadDirectionFilter:gravity'])
  assert.deepEqual(reports, [
    zh('struct.load.display.direction.toast', { direction: zh('struct.load.display.direction.gravity') }),
  ])
  assert.equal(command.selected(), 'gravity')

  command.select('down')
  assert.equal(store.loadDirectionFilter, 'gravity', '非法方向不改状态')
  assert.deepEqual(store.calls, ['setLoadDirectionFilter:gravity'])
})

test('i18n：英文下五个命令标题都来自词条（不留半句中文）', () => {
  const { commands } = build()
  setLocale('en-US')
  try {
    assert.equal(titleOf(byId(commands, 'struct.load.display.point')), 'Show point loads')
    assert.equal(titleOf(byId(commands, 'struct.load.display.frame')), 'Show frame loads')
    assert.equal(titleOf(byId(commands, 'struct.load.display.surface')), 'Show surface loads')
    assert.match(String(titleOf(byId(commands, 'struct.load.display.pattern'))), /^Pattern:/)
    assert.equal(titleOf(byId(commands, 'struct.load.display.direction')), 'Direction')
    assert.equal(byId(commands, 'struct.load.display.pattern').groupLabel(), 'Show loads')
  } finally {
    setLocale('zh-CN')
  }
})
