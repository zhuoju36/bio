/**
 * 「视图」页 34 条（含节点 / 框架与索 / 面 / 体块四个对象视图组）+「建模」页 3 条工作平面命令的单元测试（node --test，替身 store / 视口 / 宿主 api）。
 *
 * 这里钉住四个决策点：
 *
 *  1. **契约**：id 与骨架占位同一套、tab/group/order 与视图页布局一致；
 *  2. **行为**：run 必须调到对应的 store/viewport 函数，并给出提示条文案；
 *  3. **勾选态**：`checked()` 现读 store 的**当前值**（不是注册时快照）；
 *     标题保持纯名称，勾选态由 bio-ui 的恒定 1em 勾选槽表达——不写进标题、
 *     不改变按钮宽度（`✓` 前缀会让自适应小按钮变宽、整组按钮位移）；
 *  4. **占位冲突**：同 id 已存在时只告警一次、不打断其它命令注册，并明确写出
 *     "合并后要删 examples 里的同 id 占位"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { setLocale, translate } from './i18n.js'
import { structMessages } from './messages.js'
import { createDrawState } from './draw.js'
import { createModeCommands } from './mode-commands.js'
import { createModelCommands } from './model-commands.js'
import {
  FRAME_GROUP,
  NODE_GROUP,
  RESULT_GROUP_DEFORMATION,
  RESULT_GROUP_FORCE,
  RESULT_GROUP_FRAME_STRESS,
  RESULT_GROUP_STRESS,
  RESULT_TAB,
  SOLID_GROUP,
  VIEW_COMMAND_FEEDBACK_MS,
  VIEW_TAB,
  createResultCommands,
  createRibbonCommandRegistrar,
  createViewCommandRegistrar,
  SURFACE_GROUP,
  createViewCommands,
  displayModeLabel,
  displayModeTitle,
  projectionLabel,
  projectionTitle,
  surfaceDisplayModeLabel,
  surfaceDisplayModeTitle,
  workplaneTitle,
} from './view-commands.js'

/** 取按钮标题：R2 起标题可以是函数（切语言/状态变化时重新求值）。 */
const titleOf = (command) => (typeof command.title === 'function' ? command.title() : command.title)

/** 取勾选态：没有声明 checked 的命令返回 undefined。 */
const checkedOf = (command) =>
  typeof command.checked === 'function' ? command.checked() : undefined

/** 中文词条（默认语言的期望值，不把语言写死在断言里）。 */
const zh = (key, params) => translate('zh-CN', key, params)

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 结构数据层替身：字段是 getter（run 里现读），setter 记录调用。 */
function createStore(initial = {}) {
  const values = {
    displayMode: 'wire',
    surfaceDisplayMode: 'wire',
    solidDisplayMode: 'show',
    showLabels: false,
    showSupports: false,
    showGrid: true,
    showAxes: true,
    showNodes: true,
    showNodeLocalAxes: false,
    showFrameLocalAxes: false,
    showSurfaceLocalAxes: false,
    showSolidLocalAxes: false,
    colorMode: 'default',
    colorByGroup: false,
    projection: 'perspective',
    // 隐藏集合相关：选中集合 + 瞬态隐藏集合（命令的唯一写入口是 setHiddenMembers）
    selectedMembers: [],
    hiddenMemberIds: new Set(),
    selectedNodes: [],
    hiddenJointIds: new Set(),
    // ADR-0070 M1：轴线选择 / 视图隐藏 / 全局开关。
    selectedAxisIds: [],
    hiddenAxisIds: new Set(),
    selectedLink: null,
    lastHiddenMemberIds: new Set(),
    lastHiddenJointIds: new Set(),
    lastHiddenAxisIds: new Set(),
    ...initial,
  }
  const calls = []
  return {
    calls,
    get displayMode() {
      return values.displayMode
    },
    get surfaceDisplayMode() {
      return values.surfaceDisplayMode
    },
    get solidDisplayMode() {
      return values.solidDisplayMode
    },
    setSolidDisplayMode(mode) {
      calls.push(['setSolidDisplayMode', mode])
      values.solidDisplayMode = mode
    },
    get showLabels() {
      return values.showLabels
    },
    get showSupports() {
      return values.showSupports
    },
    get showGrid() {
      return values.showGrid
    },
    get showNodes() {
      return values.showNodes
    },
    get showNodeLocalAxes() {
      return values.showNodeLocalAxes
    },
    get showFrameLocalAxes() {
      return values.showFrameLocalAxes
    },
    get showSurfaceLocalAxes() {
      return values.showSurfaceLocalAxes
    },
    get showSolidLocalAxes() {
      return values.showSolidLocalAxes
    },
    get colorMode() {
      return values.colorMode
    },
    get colorByGroup() {
      return values.colorByGroup
    },
    get projection() {
      return values.projection
    },
    setProjection(mode) {
      calls.push(`setProjection:${String(mode)}`)
      if (mode === 'perspective' || mode === 'orthographic') values.projection = mode
    },
    get selectedMembers() {
      return values.selectedMembers
    },
    get selectedLink() {
      return values.selectedLink
    },
    get document() {
      return values.document
    },
    get lastHiddenMemberIds() {
      return values.lastHiddenMemberIds
    },
    get lastHiddenJointIds() {
      return values.lastHiddenJointIds
    },
    get lastHiddenAxisIds() {
      return values.lastHiddenAxisIds
    },
    get hiddenMemberIds() {
      return values.hiddenMemberIds
    },
    get selectedNodes() {
      return values.selectedNodes
    },
    get hiddenJointIds() {
      return values.hiddenJointIds
    },
    get showAxes() {
      return values.showAxes
    },
    get selectedAxisIds() {
      return values.selectedAxisIds
    },
    get hiddenAxisIds() {
      return values.hiddenAxisIds
    },
    setShowAxes(value) {
      calls.push(`setShowAxes:${String(value)}`)
      values.showAxes = Boolean(value)
    },
    /** 轴线视图隐藏集合：与真实 store 一样收敛成 `Set<number>`。 */
    setHiddenAxes(ids) {
      const next = new Set(ids)
      calls.push(`setHiddenAxes:${[...next].sort((a, b) => a - b).join(',')}`)
      values.hiddenAxisIds = next
    },
    /** 选中轴线（与 store 一样先清掉构件选择）。 */
    selectAxes(ids) {
      values.selectedAxisIds = [...ids]
      values.selectedMembers = []
    },
    /** 选中构件（命令的 enable/run 都现读它）。 */
    selectMembers(ids) {
      values.selectedMembers = [...ids]
    },
    recordLastHidden({ members = [], nodes = [], axes = [] } = {}) {
      values.lastHiddenMemberIds = new Set(members)
      values.lastHiddenJointIds = new Set(nodes)
      values.lastHiddenAxisIds = new Set(axes)
    },
    clearLastHidden() {
      values.lastHiddenMemberIds = new Set()
      values.lastHiddenJointIds = new Set()
      values.lastHiddenAxisIds = new Set()
    },
    /** 写隐藏集合：与真实 store 一样收敛成 `Set<number>`。 */
    setHiddenMembers(ids) {
      const next = new Set(ids)
      calls.push(`setHiddenMembers:${[...next].sort((a, b) => a - b).join(',')}`)
      values.hiddenMemberIds = next
    },
    setHiddenJoints(ids) {
      const next = new Set(ids)
      calls.push(`setHiddenJoints:${[...next].sort((a, b) => a - b).join(',')}`)
      values.hiddenJointIds = next
    },
    toggleDisplayMode() {
      calls.push('toggleDisplayMode')
      values.displayMode = values.displayMode === 'wire' ? 'solid' : 'wire'
    },
    setDisplayMode(mode) {
      calls.push(`setDisplayMode:${String(mode)}`)
      if (mode === 'wire' || mode === 'solid' || mode === 'hidden') values.displayMode = mode
    },
    setShowNodes(value) {
      calls.push(`setShowNodes:${String(value)}`)
      values.showNodes = Boolean(value)
    },
    setShowLocalAxes(category, value) {
      calls.push(`setShowLocalAxes:${String(category)}:${String(value)}`)
      values[`show${category[0].toUpperCase()}${category.slice(1)}LocalAxes`] = Boolean(value)
    },
    setColorMode(mode) {
      calls.push(`setColorMode:${String(mode)}`)
      values.colorMode = mode
      values.colorByGroup = mode === 'group'
    },
    refreshDocument() {
      calls.push('refreshDocument')
    },
    setSurfaceDisplayMode(mode) {
      calls.push(`setSurfaceDisplayMode:${String(mode)}`)
      // 与真实 store 一样：五种合法值之外一律忽略（不回写、不 emit）。
      if (
        mode === 'wire' ||
        mode === 'translucent' ||
        mode === 'filled' ||
        mode === 'solid' ||
        mode === 'hidden'
      ) {
        values.surfaceDisplayMode = mode
      }
    },
    // P304：视图页不再有「显示荷载」总开关；resetViewExtras 一次清附加显示。
    resetViewExtras() {
      calls.push('resetViewExtras')
      return true
    },
    setShowLabels(value) {
      calls.push(`setShowLabels:${String(value)}`)
      values.showLabels = Boolean(value)
    },
    setShowSupports(value) {
      calls.push(`setShowSupports:${String(value)}`)
      values.showSupports = Boolean(value)
    },
    setShowGrid(value) {
      calls.push(`setShowGrid:${String(value)}`)
      values.showGrid = Boolean(value)
    },
    setColorByGroup(value) {
      calls.push(`setColorByGroup:${String(value)}`)
      values.colorByGroup = Boolean(value)
    },
  }
}

/**
 * 视口命令替身（真实实现是 viewport.js 里的注册表）。
 *
 * `label` 是**当前**平面名，`workplane` 是 cycle 之后的名字：两者分开，
 * 才能钉住"标题现读当前值、切换后重注册才变"。
 */
function createViewport({
  preset = true,
  fit = true,
  reset = true,
  projection = true,
  workplane = '世界 XZ（立面）',
  label = workplane,
  axis = 'xy',
  groupHighlight = { links: [], jointIds: [] },
} = {}) {
  const calls = []
  /** 当前平面名；测试可改写它模拟 W / 相机预设 / 换工作区。 */
  let current = label
  let currentAxis = axis
  return {
    calls,
    get workplane() {
      return current
    },
    set workplane(next) {
      current = next
    },
    workplaneAxis() {
      return currentAxis
    },
    setWorkplane(next) {
      calls.push(`setWorkplane:${String(next)}`)
      const labels = { xy: '世界 XY（Z = 0.000）', xz: '世界 XZ（立面）', yz: '世界 YZ（侧立面）' }
      if (!Object.hasOwn(labels, next)) return null
      currentAxis = next
      current = labels[next]
      return current
    },
    preset(index) {
      calls.push(`preset:${String(index)}`)
      return preset
    },
    fit() {
      calls.push('fit')
      return fit
    },
    setProjection(mode) {
      calls.push(`setProjection:${String(mode)}`)
      return projection
    },
    resetView() {
      calls.push('resetView')
      return { changed: true, available: reset }
    },
    workplaneLabel() {
      return current
    },
    groupHighlight() {
      return {
        links: [...(groupHighlight.links ?? [])],
        jointIds: [...(groupHighlight.jointIds ?? [])],
      }
    },
    cycleWorkplane() {
      calls.push('cycleWorkplane')
      current = workplane
      return workplane
    },
  }
}

/** 宿主 api 替身：重复 id 与真实 ribbon 一样抛错。 */
function createApi(seeded = []) {
  const registered = new Map()
  const calls = []
  /** 勾选态变化应走 refresh（就地换槽），不重注册；这里记录次数。 */
  const refreshes = []
  for (const command of seeded) registered.set(command.id, command)
  return {
    registered,
    calls,
    refreshes,
    shell: {
      ribbon: {
        refresh() {
          refreshes.push('refresh')
        },
      },
    },
    registerRibbonCommand(command) {
      if (registered.has(command.id)) throw new Error(`功能区命令 id 重复：${command.id}`)
      registered.set(command.id, command)
      calls.push(`register:${command.id}`)
      return () => {
        registered.delete(command.id)
        calls.push(`unregister:${command.id}`)
      }
    },
  }
}

/** 一次性的命令生成器：返回 {commands, report, store, viewport}。 */
function build(storeOptions = {}, viewportOptions = {}) {
  const store = createStore(storeOptions)
  const viewport = createViewport(viewportOptions)
  const reports = []
  const commands = createViewCommands({
    store,
    viewport,
    report: (message) => reports.push(message),
  })
  return { store, viewport, reports, commands }
}

const byId = (commands, id) => {
  const command = commands.find((item) => item.id === id)
  assert.ok(command, `缺少命令 ${id}`)
  return command
}

/* ────────────────────────────── 契约 ────────────────────────────── */

/** 组 id 是稳定键；显示文本从词条读（测试不硬编码语言）。 */
const GROUP_LABEL_KEYS = {
  display: 'struct.group.display',
  color: 'struct.group.color',
  view: 'struct.group.view',
  workplane: 'struct.group.workplane',
  nodes: 'ribbon.tab.nodes',
  frames: 'ribbon.tab.frames',
  surfaces: 'ribbon.tab.surfaces',
  solids: 'ribbon.tab.solids',
}

const EXPECTED = [
  // 「显示」组：图层开关 + 显示/隐藏选中（不再有「点线/实体」开关）。
  ['struct.view.labels', 'display', 10],
  ['struct.view.grid', 'display', 12],
  // ADR-0070 M1：轴线全局开关，排在网格之后（order 9 只用于视觉前置，
  // 这里按注册顺序列；组序仍由组内最小 order 决定）。
  ['struct.view.axes', 'display', 9],
  ['struct.view.hide-selected', 'display', 13],
  ['struct.view.show-selected', 'display', 14],
  ['struct.view.show-all', 'display', 15],
  // P313 新「着色」组：四个互斥模式。
  ['struct.view.color.material', 'color', 20],
  ['struct.view.color.section', 'color', 21],
  ['struct.view.color.type', 'color', 22],
  ['struct.view.color.group', 'color', 23],
  // 节点视图组。
  ['struct.view.points.show', 'nodes', 40],
  ['struct.view.points.hide', 'nodes', 41],
  ['struct.view.localAxes.node', 'nodes', 42],
  ['struct.view.supports', 'nodes', 43],
  // 框架与索视图组。
  ['struct.view.frame.wire', 'frames', 50],
  ['struct.view.frame.solid', 'frames', 51],
  ['struct.view.frame.hidden', 'frames', 52],
  ['struct.view.localAxes.frame', 'frames', 53],
  ['struct.view.perspective', 'view', 30],
  ['struct.view.elevation', 'view', 31],
  ['struct.view.plan', 'view', 32],
  ['struct.view.zoom-fit', 'view', 33],
  // 投影（透视 ⇄ 轴测）：与相机预设同组，紧跟「缩放到全部」。
  ['struct.view.projection', 'view', 34],
  ['struct.view.screenshot', 'view', 35],
  // P304：「还原视图」大按钮（F4），排在视图组最后。
  ['struct.view.reset', 'display', 16],
  // 面视图组。
  ['struct.view.surface.wire', 'surfaces', 60],
  ['struct.view.surface.translucent', 'surfaces', 61],
  ['struct.view.surface.filled', 'surfaces', 62],
  ['struct.view.surface.solid', 'surfaces', 63],
  ['struct.view.surface.hidden', 'surfaces', 64],
  ['struct.view.localAxes.surface', 'surfaces', 65],
  // 体块视图组。
  ['struct.view.solid.show', 'solids', 70],
  ['struct.view.solid.hidden', 'solids', 71],
  ['struct.view.localAxes.solid', 'solids', 72],
]

/** 大按钮（P304「还原视图」）：56×70，不参与"全是 small"的断言。 */
const LARGE_COMMAND_IDS = new Set(['struct.view.reset'])

/** 动作命令（用 `enabled` 表达"现在能不能点"，不是勾选态）。 */
const ACTION_COMMAND_IDS = new Set([
  'struct.view.hide-selected',
  'struct.view.show-selected',
  'struct.view.show-all',
])

test('视图页命令 + 对象视图组 + 工作平面：分组/顺序/执行契约', () => {
  const { commands } = build()
  const viewCommands = commands.filter((command) => command.tab === 'view')
  assert.equal(viewCommands.length, 34)
  assert.deepEqual(
    viewCommands.map((command) => [command.id, command.group, command.order]),
    EXPECTED,
  )
  const workplaneCommands = commands.filter((command) => command.tab === 'define')
  assert.deepEqual(
    workplaneCommands.map((command) => [command.id, command.group, command.order]),
    [
      ['struct.model.workplane.xy', 'workplane', 10],
      ['struct.model.workplane.yz', 'workplane', 11],
      ['struct.model.workplane.zx', 'workplane', 12],
    ],
  )
  // 对象视图组集中在视图页：组 id 与对象页签同名，组名直接用页签名称。
  const objectView = [
    [NODE_GROUP, 'ribbon.tab.nodes', ['struct.view.points.show', 'struct.view.points.hide', 'struct.view.localAxes.node', 'struct.view.supports']],
    [FRAME_GROUP, 'ribbon.tab.frames', ['struct.view.frame.wire', 'struct.view.frame.solid', 'struct.view.frame.hidden', 'struct.view.localAxes.frame']],
    [SURFACE_GROUP, 'ribbon.tab.surfaces', ['struct.view.surface.wire', 'struct.view.surface.translucent', 'struct.view.surface.filled', 'struct.view.surface.solid', 'struct.view.surface.hidden', 'struct.view.localAxes.surface']],
    [SOLID_GROUP, 'ribbon.tab.solids', ['struct.view.solid.show', 'struct.view.solid.hidden', 'struct.view.localAxes.solid']],
  ]
  for (const [group, labelKey, ids] of objectView) {
    const actual = commands.filter((command) => command.tab === VIEW_TAB && command.group === group)
    assert.deepEqual(actual.map((command) => command.id), ids)
    for (const command of actual) {
      assert.equal(command.groupLabel(), translate('zh-CN', labelKey))
    }
  }
  // 这四个对象视图组不再留在对象页签。
  for (const tab of ['nodes', 'frames', 'surfaces', 'solids']) {
    for (const [group] of objectView) {
      assert.equal(
        commands.some((command) => command.tab === tab && command.group === group),
        false,
        `${tab} 页不应再有 ${group} 视图组`,
      )
    }
  }
  for (const command of viewCommands) {
    assert.equal(command.tab, VIEW_TAB)
    assert.equal(command.tab, 'view')
    // 分组标题是函数：现算出的中文必须等于词条值，而不是测试里再写一遍中文。
    assert.equal(
      command.groupLabel(),
      translate('zh-CN', GROUP_LABEL_KEYS[command.group]),
      `${command.id} 的分组标题应来自词条`,
    )
    assert.equal(
      command.size,
      LARGE_COMMAND_IDS.has(command.id) ? 'large' : 'small',
      `${command.id} 的按钮尺寸`,
    )
    assert.equal(typeof command.run, 'function', `${command.id} 必须是真命令`)
    assert.equal('planned' in command, false, `${command.id} 不能还是占位`)
    if (!ACTION_COMMAND_IDS.has(command.id)) {
      // 勾选态不能用 enabled 表达：那在 bio-ui 里等于"禁用"。
      assert.equal('enabled' in command, false, `${command.id} 不应使用 enabled 表达勾选态`)
    } else {
      // 动作命令反过来：没有 checked（不是"一直在某状态"），只用 enabled。
      assert.equal('checked' in command, false, `${command.id} 是动作，不该有勾选态`)
      assert.equal(typeof command.enabled, 'function', `${command.id} 必须声明 enabled`)
      assert.equal(typeof command.disabledReason, 'function')
    }
    assert.match(command.icon, /^<svg /)
  }
  for (const command of workplaneCommands) {
    assert.equal(command.groupLabel(), zh('struct.group.workplane'))
    assert.equal(command.size, 'small')
    assert.equal(command.checked(), command.id === 'struct.model.workplane.xy', '替身视口默认 XY，只有 XY 勾选')
    assert.equal(typeof command.run, 'function')
  }
  // 组序由组内最小 order 决定：显示 → 着色 → 视图 → 节点 → 框架与索 → 面 → 体块。
  const groupRank = new Map()
  for (const [, group, order] of EXPECTED) {
    groupRank.set(group, Math.min(groupRank.get(group) ?? Number.POSITIVE_INFINITY, order))
  }
  assert.deepEqual(
    [...groupRank.entries()].sort((left, right) => left[1] - right[1]).map(([group]) => group),
    ['display', 'color', 'view', 'nodes', 'frames', 'surfaces', 'solids'],
  )
})

test('快捷键只进 tooltip：command.shortcut 有值，但 run 不绑定键盘', () => {
  const { commands } = build()
  const shortcuts = Object.fromEntries(
    commands
      .filter((command) => command.shortcut !== undefined)
      .map((command) => [command.id, command.shortcut]),
  )
  assert.deepEqual(shortcuts, {
    'struct.view.hide-selected': 'H',
    'struct.view.show-selected': 'Shift+H',
    'struct.view.show-all': 'Shift+A',
    'struct.view.perspective': '1',
    'struct.view.elevation': '2',
    'struct.view.plan': '3',
    'struct.view.zoom-fit': 'F',
    'struct.view.projection': 'P',
    'struct.view.reset': 'F4',
  })
})

test('displayModeTitle / workplaneTitle：文案是本插件唯一来源', () => {
  assert.equal(displayModeLabel('wire'), '点线')
  assert.equal(displayModeLabel('solid'), '实体')
  assert.equal(displayModeLabel('hidden'), '隐藏')
  assert.equal(displayModeLabel('bogus'), '点线')
  assert.equal(displayModeTitle('wire'), '显示模式：点线')
  assert.equal(displayModeTitle('solid'), '显示模式：实体')
  // 面显示：与框架显示是两套文案（标题写名字，不写勾选态）。
  assert.equal(surfaceDisplayModeLabel('wire'), '线框')
  assert.equal(surfaceDisplayModeLabel('translucent'), '半透')
  assert.equal(surfaceDisplayModeLabel('filled'), '填充')
  assert.equal(surfaceDisplayModeLabel('solid'), '实体')
  assert.equal(surfaceDisplayModeLabel('hidden'), '隐藏')
  assert.equal(surfaceDisplayModeLabel('bogus'), '线框', '坏值回落默认线框')
  assert.equal(surfaceDisplayModeTitle('translucent'), '面显示：半透')
  assert.equal(surfaceDisplayModeTitle('filled'), '面显示：填充')
  assert.equal(surfaceDisplayModeTitle(null), '面显示：线框')
  // 投影：中文界面名是「透视 / 轴测」，坏值回落透视。
  assert.equal(projectionLabel('perspective'), '透视')
  assert.equal(projectionLabel('orthographic'), '轴测')
  assert.equal(projectionLabel('bogus'), '透视')
  assert.equal(projectionTitle('perspective'), '投影：透视')
  assert.equal(projectionTitle('orthographic'), '投影：轴测')
  assert.equal(projectionTitle(null), '投影：透视')
  // 工作平面标题直接写当前平面 + 标高（画布上方的下拉已删除）。
  assert.equal(workplaneTitle('世界 XY（Z = 3.000）'), '工作平面：世界 XY（Z = 3.000）')
  assert.equal(workplaneTitle('世界 XZ（立面）'), '工作平面：世界 XZ（立面）')
  assert.equal(workplaneTitle(''), '工作平面：—')
  assert.equal(workplaneTitle(null), '工作平面：—')
  assert.equal(workplaneTitle(7), '工作平面：—')
  assert.equal(VIEW_COMMAND_FEEDBACK_MS, 1500)
})

/* ────────────────────────────── 行为 ────────────────────────────── */

test('框架显示三态（P313）：线 / 实体 / 隐藏互斥，写 displayMode 并回执', () => {
  const { store, reports, commands } = build()
  const wire = byId(commands, 'struct.view.frame.wire')
  const solid = byId(commands, 'struct.view.frame.solid')
  const hidden = byId(commands, 'struct.view.frame.hidden')
  assert.equal(titleOf(wire), zh('struct.view.frame.wire'))
  assert.equal(titleOf(solid), zh('struct.view.frame.solid'))
  assert.equal(titleOf(hidden), zh('struct.view.frame.hidden'))
  assert.equal(checkedOf(wire), true, '默认线')
  assert.equal(checkedOf(solid), false)
  assert.equal(checkedOf(hidden), false)

  assert.equal(solid.run(), zh('struct.view.frame.toast', { mode: zh('struct.view.frame.solid') }))
  assert.equal(store.displayMode, 'solid')
  assert.equal(checkedOf(solid), true)
  assert.equal(checkedOf(wire), false)
  assert.deepEqual(store.calls, ['setDisplayMode:solid'])
  assert.deepEqual(reports, [zh('struct.view.frame.toast', { mode: zh('struct.view.frame.solid') })])

  assert.equal(hidden.run(), zh('struct.view.frame.toast', { mode: zh('struct.view.frame.hidden') }))
  assert.equal(store.displayMode, 'hidden')
  assert.equal(checkedOf(hidden), true)
  assert.equal(checkedOf(solid), false)

  assert.equal(wire.run(), zh('struct.view.frame.toast', { mode: zh('struct.view.frame.wire') }))
  assert.equal(store.displayMode, 'wire')
  assert.equal(checkedOf(wire), true)
})

test('点显示（P313）：显示 / 隐藏勾选态现读 store.showNodes，隐藏后不再建结点批次', () => {
  const { store, commands } = build()
  const show = byId(commands, 'struct.view.points.show')
  const hide = byId(commands, 'struct.view.points.hide')
  assert.equal(checkedOf(show), true, '默认显示结点')
  assert.equal(checkedOf(hide), false)
  assert.equal(hide.run(), zh('struct.view.points.toast', { mode: zh('struct.view.points.hide') }))
  assert.equal(store.showNodes, false)
  assert.equal(checkedOf(hide), true)
  assert.equal(checkedOf(show), false)
  assert.deepEqual(store.calls, ['setShowNodes:false'])
  assert.equal(show.run(), zh('struct.view.points.toast', { mode: zh('struct.view.points.show') }))
  assert.equal(store.showNodes, true)
})

test('着色（P313）：按材料 / 按截面 / 按类型 / 按组互斥，写 colorMode', () => {
  const { store, commands, reports } = build()
  const material = byId(commands, 'struct.view.color.material')
  const section = byId(commands, 'struct.view.color.section')
  const type = byId(commands, 'struct.view.color.type')
  const group = byId(commands, 'struct.view.color.group')
  assert.equal(checkedOf(material), false)
  assert.equal(material.run(), zh('struct.view.colorMode.toast', { mode: zh('struct.view.colorMode.material') }))
  assert.equal(store.colorMode, 'material')
  assert.equal(checkedOf(material), true)
  assert.deepEqual(store.calls, ['setColorMode:material'])
  assert.deepEqual(reports, [zh('struct.view.colorMode.toast', { mode: zh('struct.view.colorMode.material') })])
  section.run()
  assert.equal(checkedOf(section), true)
  assert.equal(checkedOf(material), false)
  type.run()
  assert.equal(store.colorMode, 'type')
  // 按组：额外重拉一次文档，保证刚改的组色立即生效。
  store.calls.length = 0
  group.run()
  assert.equal(store.colorMode, 'group')
  assert.deepEqual(store.calls, ['setColorMode:group', 'refreshDocument'])
})

test('面显示五态：写 surfaceDisplayMode、互斥勾选、不碰框架 displayMode', () => {
  const { store, reports, commands } = build()
  const wire = byId(commands, 'struct.view.surface.wire')
  const translucent = byId(commands, 'struct.view.surface.translucent')
  const filled = byId(commands, 'struct.view.surface.filled')
  const solid = byId(commands, 'struct.view.surface.solid')
  const hidden = byId(commands, 'struct.view.surface.hidden')
  // 菜单顺序 = SURFACE_DISPLAY_MODES：线框 → 半透 → 填充 → 实体 → 隐藏。
  const order = (command) => command.order
  assert.ok(order(wire) < order(translucent), '半透排在线框之后')
  assert.ok(order(translucent) < order(filled), '半透排在填充之前')
  assert.ok(order(filled) < order(solid), '填充排在实体之前')
  assert.ok(order(solid) < order(hidden), '实体排在隐藏之前')
  // 标题是纯名称；当前状态只由勾选槽表达。
  assert.equal(titleOf(wire), '线框')
  assert.equal(titleOf(translucent), '半透')
  assert.equal(titleOf(filled), '填充')
  assert.equal(titleOf(solid), '实体')
  assert.equal(titleOf(hidden), '隐藏')
  assert.equal(checkedOf(wire), true, '默认线框')
  assert.equal(checkedOf(translucent), false)
  assert.equal(checkedOf(filled), false)
  assert.equal(checkedOf(solid), false)
  assert.equal(checkedOf(hidden), false)

  assert.equal(translucent.run(), '面显示：半透')
  assert.equal(store.surfaceDisplayMode, 'translucent')
  assert.equal(checkedOf(wire), false, '五个模式互斥：勾选态现读 store')
  assert.equal(checkedOf(translucent), true)
  assert.equal(store.displayMode, 'wire', '切面模式不能顺手改框架显示模式')
  assert.deepEqual(store.calls, ['setSurfaceDisplayMode:translucent'])
  assert.deepEqual(reports, ['面显示：半透'])

  assert.equal(filled.run(), '面显示：填充')
  assert.equal(store.surfaceDisplayMode, 'filled')
  assert.equal(checkedOf(translucent), false)
  assert.equal(checkedOf(filled), true)

  assert.equal(hidden.run(), '面显示：隐藏')
  assert.equal(store.surfaceDisplayMode, 'hidden')
  assert.equal(checkedOf(solid), false)
  assert.equal(checkedOf(hidden), true)

  assert.equal(wire.run(), '面显示：线框')
  assert.equal(store.surfaceDisplayMode, 'wire')
  assert.equal(checkedOf(wire), true)
  // 旧 store 替身没有这个方法时也不抛（run 用可选调用），回执仍给出。
  const legacy = createViewCommands({
    store: { displayMode: 'wire', showLoads: false },
    viewport: createViewport(),
    report: () => {},
  })
  assert.equal(byId(legacy, 'struct.view.surface.filled').run(), '面显示：填充')
})

const TOGGLES = [
  ['struct.view.labels', 'showLabels', 'setShowLabels', 'struct.view.showLabels', '标签', false],
  ['struct.view.supports', 'showSupports', 'setShowSupports', 'struct.view.showSupports', '支座', false],
  ['struct.view.grid', 'showGrid', 'setShowGrid', 'struct.view.grid', '网格', true],
  // ADR-0070 M1：轴线全局开关（本地偏好；逐轴 visible 是文档字段）。
  ['struct.view.axes', 'showAxes', 'setShowAxes', 'struct.view.axes', '轴线', true],
]

for (const [id, key, method, labelKey, noun, initial] of TOGGLES) {
  test(`${id}：切 ${key}，勾选态走 checked()（标题保持纯名称，不用 enabled）`, () => {
    const { store, reports, commands } = build()
    const command = byId(commands, id)
    const label = zh(labelKey)
    // 标题永远是纯名称：✓ 由 bio-ui 的恒定勾选槽表达，不写进标题。
    assert.equal(titleOf(command), label)
    assert.equal(checkedOf(command), initial)
    assert.equal(command.enabled, undefined, '勾选态不是禁用态')

    assert.equal(command.run(), initial ? `已隐藏${noun}` : `已显示${noun}`)
    assert.equal(store[key], !initial)
    assert.deepEqual(store.calls, [`${method}:${String(!initial)}`])
    assert.deepEqual(reports, [initial ? `已隐藏${noun}` : `已显示${noun}`])

    // checked 现读 store：重新生成后勾选态变成相反值，标题仍不变。
    const next = createViewCommands({ store, viewport: createViewport() })
    assert.equal(checkedOf(byId(next, id)), !initial)
    assert.equal(titleOf(byId(next, id)), label)
    assert.equal(checkedOf(command), !initial, '已注册命令的 checked 也现读 store')
  })
}

test('图层开关：run 现读 store，不用注册时快照（连点两次不会都变成同一个值）', () => {
  const { store, commands } = build()
  const command = byId(commands, 'struct.view.labels')
  // 注册后、点击前，数据层被别处（设置面板/快捷键）改了：run 必须取当前值取反。
  store.setShowLabels(true)
  command.run()
  assert.equal(store.showLabels, false, 'run 必须基于当前值取反，而不是注册时的 false → true')
})

test('视图页没有「显示荷载」总开关（P304 移到荷载页三个独立开关）', () => {
  const { commands } = build()
  assert.equal(
    commands.some((command) => command.id === 'struct.view.loads'),
    false,
    '视图页不应再有 struct.view.loads',
  )
  // 三个分类开关由 load-display-commands.js 注册在荷载页；本文件不重复注册。
})

/* ──────────────── 显示/隐藏选中构件（动作命令） ──────────────── */

test('hide-selected：把选中的构件加入隐藏集合，提示"已隐藏 N 个构件"', () => {
  const { store, reports, commands } = build({ selectedMembers: [2, 5, 5] })
  const command = byId(commands, 'struct.view.hide-selected')
  assert.equal(titleOf(command), zh('struct.view.hideSelected'))
  assert.equal(command.enabled(), true)
  assert.equal(command.checked, undefined, '动作命令没有勾选态')
  assert.equal(command.run(), zh('struct.view.hideSelected.done', { count: 2 }))
  assert.deepEqual(store.calls, ['setHiddenMembers:2,5'], '重复 id 只写一次')
  assert.deepEqual(reports, ['已隐藏 2 个构件'])
  assert.deepEqual([...store.hiddenMemberIds].sort((a, b) => a - b), [2, 5])
})

test('hide-selected：只选中节点时也隐藏节点，不误报“构件已全部隐藏”', () => {
  const { store, reports, commands } = build({ selectedNodes: [7, 8, 8] })
  const command = byId(commands, 'struct.view.hide-selected')
  assert.equal(command.enabled(), true)
  assert.equal(command.run(), zh('struct.view.hideSelectedNodes.done', { count: 2 }))
  assert.deepEqual(store.calls, ['setHiddenJoints:7,8'])
  assert.deepEqual([...store.hiddenJointIds].sort((a, b) => a - b), [7, 8])
  assert.deepEqual(reports, ['已隐藏 2 个节点'])
})

test('hide-selected：构件与节点同时选中时两套隐藏集合都写', () => {
  const { store, commands } = build({ selectedMembers: [2], selectedNodes: [7] })
  const command = byId(commands, 'struct.view.hide-selected')
  assert.equal(command.run(), '已隐藏 1 个构件；已隐藏 1 个节点')
  assert.deepEqual(store.calls, ['setHiddenMembers:2', 'setHiddenJoints:7'])
})

test('show-selected：恢复上次隐藏的节点（P339 后不再读取当前选择）', () => {
  const { store, commands } = build({
    selectedNodes: [9],
    hiddenJointIds: new Set([7, 8]),
    lastHiddenJointIds: new Set([7, 8]),
  })
  const command = byId(commands, 'struct.view.show-selected')
  assert.equal(command.enabled(), true)
  assert.equal(command.run(), zh('struct.view.showSelected.done', { count: 2 }))
  assert.deepEqual(store.calls, ['setHiddenJoints:'])
  assert.equal(store.hiddenJointIds.size, 0)
  assert.equal(store.lastHiddenJointIds.size, 0, '恢复后清空历史')
})

test('hide-selected：只选中连接时隐藏连接并记录上次隐藏', () => {
  const { store, reports, commands } = build({
    selectedLink: 70,
    document: {
      members: [
        { id: 70, kind: 'link' },
        { id: 1, kind: 'frame' },
      ],
    },
  })
  const command = byId(commands, 'struct.view.hide-selected')
  assert.equal(command.enabled(), true)
  assert.equal(command.run(), zh('struct.view.hideSelected.linksDone', { count: 1 }))
  assert.deepEqual(store.calls, ['setHiddenMembers:70'])
  assert.deepEqual([...store.hiddenMemberIds], [70])
  assert.deepEqual([...store.lastHiddenMemberIds], [70])
  assert.deepEqual(reports, ['已隐藏 1 个连接'])
})

test('hide-selected：编组高亮的连接/节点成员也随隐藏一起处理', () => {
  const { store, commands } = build({
    selectedMembers: [1],
    document: {
      members: [
        { id: 1, kind: 'frame' },
        { id: 70, kind: 'link' },
      ],
    },
  }, { groupHighlight: { links: [70], jointIds: [9] } })
  const command = byId(commands, 'struct.view.hide-selected')
  assert.equal(command.run(), '已隐藏 1 个构件；已隐藏 1 个连接；已隐藏 1 个节点')
  assert.deepEqual(store.calls, ['setHiddenMembers:1,70', 'setHiddenJoints:9'])
  assert.deepEqual([...store.lastHiddenMemberIds].sort((a, b) => a - b), [1, 70])
  assert.deepEqual([...store.lastHiddenJointIds], [9])
})

test('hide-selected：隐藏后记录历史，show-selected 可恢复上次隐藏', () => {
  const { store, commands } = build({
    selectedMembers: [2],
    hiddenMemberIds: new Set([5]),
  })
  byId(commands, 'struct.view.hide-selected').run()
  assert.deepEqual([...store.lastHiddenMemberIds], [2])
  const show = byId(commands, 'struct.view.show-selected')
  assert.equal(show.enabled(), true)
  assert.equal(show.run(), zh('struct.view.showSelected.done', { count: 1 }))
  assert.deepEqual([...store.hiddenMemberIds], [5], '只恢复上次隐藏的 2，先前隐藏的 5 不动')
  assert.equal(store.lastHiddenMemberIds.size, 0)
})

test('hide-selected：没选中时禁用并给出"先选中构件"；选中项已全隐藏时也禁用', () => {
  const empty = build()
  const noSelection = byId(empty.commands, 'struct.view.hide-selected')
  assert.equal(noSelection.enabled(), false)
  assert.equal(noSelection.disabledReason(), zh('struct.view.hideShow.no-selection'))
  // 命令被脚本/快捷键直接调用时也要有可读文案，而不是假装成功。
  assert.equal(noSelection.run(), zh('struct.view.hideShow.no-selection'))
  assert.deepEqual(empty.store.calls, [], '没选中时不能写隐藏集合')

  const already = build({ selectedMembers: [3], hiddenMemberIds: new Set([3]) })
  const command = byId(already.commands, 'struct.view.hide-selected')
  assert.equal(command.enabled(), false)
  assert.equal(command.disabledReason(), zh('struct.view.hideSelected.why'))
  assert.equal(command.run(), '选中的构件已全部隐藏')
  assert.deepEqual(already.store.calls, [])
})

test('show-selected：恢复上次隐藏的构件，其它隐藏项保持不动', () => {
  const { store, reports, commands } = build({
    selectedMembers: [4],
    hiddenMemberIds: new Set([1, 3, 9]),
    lastHiddenMemberIds: new Set([1, 3]),
  })
  const command = byId(commands, 'struct.view.show-selected')
  assert.equal(titleOf(command), zh('struct.view.showSelected'))
  assert.equal(command.enabled(), true)
  assert.equal(command.run(), zh('struct.view.showSelected.done', { count: 2 }))
  assert.deepEqual(store.calls, ['setHiddenMembers:9'], '只显示历史里的 1/3，9 号仍保持隐藏')
  assert.deepEqual(reports, ['已显示上次隐藏的 2 个对象'])
})

test('show-selected：没有上次隐藏记录时禁用并说明原因', () => {
  const { store, commands } = build({
    selectedMembers: [4],
    hiddenMemberIds: new Set([7]),
    lastHiddenMemberIds: new Set([7]),
  })
  const command = byId(commands, 'struct.view.show-selected')
  // 历史里的 7 还在隐藏集合中：仍可用；演示“显示全部”清历史后才不可用。
  assert.equal(command.enabled(), true)

  const empty = build({ hiddenMemberIds: new Set([7]) })
  const none = byId(empty.commands, 'struct.view.show-selected')
  assert.equal(none.enabled(), false)
  assert.equal(none.disabledReason(), zh('struct.view.showSelected.why'))
  assert.equal(none.run(), zh('struct.view.showSelected.why'))
  assert.deepEqual(empty.store.calls, [])
})

test('show-all：清空隐藏集合；没有隐藏项时禁用并说明原因', () => {
  const { store, reports, commands } = build({ hiddenMemberIds: new Set([2, 4]) })
  const command = byId(commands, 'struct.view.show-all')
  assert.equal(titleOf(command), zh('struct.view.showAll'))
  assert.equal(command.enabled(), true)
  assert.equal(command.run(), zh('struct.view.showAll.done', { count: 2 }))
  assert.deepEqual(store.calls, ['setHiddenMembers:'])
  assert.equal(store.hiddenMemberIds.size, 0)
  assert.deepEqual(reports, ['已显示全部构件（2 个）'])

  const none = build()
  const noHidden = byId(none.commands, 'struct.view.show-all')
  assert.equal(noHidden.enabled(), false)
  assert.equal(noHidden.disabledReason(), zh('struct.view.showAll.why'))
  assert.equal(noHidden.run(), zh('struct.view.showAll.why'))
  assert.deepEqual(none.store.calls, [])
})

test('show-all：只隐藏了节点时也启用并清空节点隐藏集合', () => {
  const { store, commands } = build({ hiddenJointIds: new Set([7, 8]) })
  const command = byId(commands, 'struct.view.show-all')
  assert.equal(command.enabled(), true)
  assert.equal(
    command.run(),
    zh('struct.view.showAll.nodesDone', { count: 2 }),
  )
  assert.deepEqual(store.calls, ['setHiddenJoints:'])
  assert.equal(store.hiddenJointIds.size, 0)
})

test('轴线：hide/show-selected 走**视图状态**（hiddenAxisIds），不写文档 visible', () => {
  const hidden = build({ selectedAxisIds: [2, 5] })
  const hide = byId(hidden.commands, 'struct.view.hide-selected')
  assert.equal(hide.enabled(), true)
  assert.equal(hide.run(), zh('struct.view.hideAxes.done', { count: 2 }))
  assert.deepEqual(hidden.store.calls, ['setHiddenAxes:2,5'], '不调 setHiddenMembers')
  assert.deepEqual([...hidden.store.hiddenAxisIds].sort((a, b) => a - b), [2, 5])

  const shown = build({
    selectedAxisIds: [3],
    hiddenAxisIds: new Set([1]),
    lastHiddenAxisIds: new Set([1]),
  })
  const show = byId(shown.commands, 'struct.view.show-selected')
  assert.equal(show.enabled(), true)
  assert.equal(show.run(), zh('struct.view.showSelected.done', { count: 1 }))
  assert.deepEqual(shown.store.calls, ['setHiddenAxes:'])
  assert.equal(shown.store.hiddenAxisIds.size, 0)

  const already = build({ selectedAxisIds: [4], hiddenAxisIds: new Set([4]) })
  const alreadyHide = byId(already.commands, 'struct.view.hide-selected')
  assert.equal(alreadyHide.enabled(), false)
  assert.equal(alreadyHide.disabledReason(), zh('struct.view.hideAxes.why'))
  assert.equal(alreadyHide.run(), zh('struct.view.hideAxes.why'))

  const none = build({ selectedAxisIds: [4] })
  const noneShow = byId(none.commands, 'struct.view.show-selected')
  assert.equal(noneShow.enabled(), false)
  assert.equal(noneShow.disabledReason(), zh('struct.view.showSelected.why'))
  assert.equal(noneShow.run(), zh('struct.view.showSelected.why'))
})

test('show-all：同时清构件与轴线的视图隐藏集合', () => {
  const { store, reports, commands } = build({
    hiddenMemberIds: new Set([2]),
    hiddenAxisIds: new Set([1, 3]),
  })
  const command = byId(commands, 'struct.view.show-all')
  assert.equal(command.enabled(), true)
  assert.equal(
    command.run(),
    [zh('struct.view.showAll.done', { count: 1 }), zh('struct.view.showAll.axesDone', { count: 2 })].join(
      '；',
    ),
  )
  assert.deepEqual(store.calls, ['setHiddenMembers:', 'setHiddenAxes:'])
  assert.equal(store.hiddenMemberIds.size, 0)
  assert.equal(store.hiddenAxisIds.size, 0)
  assert.equal(reports.length, 1)

  // 只隐藏了轴线：enable 也要为真（旧实现只看 hiddenMemberIds 会禁用）。
  const axisOnly = build({ hiddenAxisIds: new Set([7]) })
  const only = byId(axisOnly.commands, 'struct.view.show-all')
  assert.equal(only.enabled(), true)
  assert.equal(only.run(), zh('struct.view.showAll.axesDone', { count: 1 }))
  assert.deepEqual(axisOnly.store.calls, ['setHiddenAxes:'])
})

test('显示/隐藏命令：enabled 现读 store（重新生成后状态跟着变）', () => {
  const store = createStore()
  const make = () =>
    createViewCommands({ store, viewport: createViewport(), report: () => {} })
  const hide = byId(make(), 'struct.view.hide-selected')
  assert.equal(hide.enabled(), false)
  store.selectMembers([1])
  assert.equal(hide.enabled(), true, '已注册命令的 enabled 也现读 store')
  assert.equal(
    byId(make(), 'struct.view.hide-selected').enabled(),
    true,
    '重新生成后同样可用',
  )
})

test('perspective / elevation / plan：等价按 1/2/3（调用视口 preset）', () => {
  const { viewport, reports, commands } = build()
  const cases = [
    ['struct.view.perspective', 1, '已切换到透视视图'],
    ['struct.view.elevation', 2, '已切换到立面视图'],
    ['struct.view.plan', 3, '已切换到平面视图'],
  ]
  for (const [id, index, message] of cases) {
    const command = byId(commands, id)
    assert.equal(command.run(), message)
    assert.deepEqual(reports.at(-1), message)
    assert.equal(viewport.calls.at(-1), `preset:${String(index)}`)
  }
})

test('perspective / elevation / plan：视口没有模型时给可操作提示，而不是假装切了', () => {
  const { viewport, reports, commands } = build({}, { preset: false })
  for (const id of ['struct.view.perspective', 'struct.view.elevation', 'struct.view.plan']) {
    assert.equal(byId(commands, id).run(), '没有可显示的模型')
  }
  assert.deepEqual(viewport.calls, ['preset:1', 'preset:2', 'preset:3'])
  assert.deepEqual(reports, ['没有可显示的模型', '没有可显示的模型', '没有可显示的模型'])
})

test('zoom-fit：等价按 F（调用视口 fit），成功后提示"已缩放到全部"', () => {
  const { viewport, reports, commands } = build()
  const command = byId(commands, 'struct.view.zoom-fit')
  assert.equal(titleOf(command), zh('struct.view.zoomFit'))
  assert.equal(command.run(), '已缩放到全部')
  assert.deepEqual(viewport.calls, ['fit'])
  assert.deepEqual(reports, ['已缩放到全部'])

  const empty = build({}, { fit: false })
  assert.equal(byId(empty.commands, 'struct.view.zoom-fit').run(), '没有可缩放的模型')
  assert.deepEqual(empty.reports, ['没有可缩放的模型'])
})

test('投影：标题/勾选态随模式，点击切换调用视口 setProjection 并写回执', () => {
  const { store, viewport, reports, commands } = build()
  const command = byId(commands, 'struct.view.projection')
  assert.equal(command.tab, 'view')
  assert.equal(command.group, 'view')
  assert.equal(command.order, 34)
  assert.equal(command.size, 'small')
  assert.equal(command.shortcut, 'P')
  assert.equal(titleOf(command), '投影：透视', '标题直接写当前模式')
  assert.equal(checkedOf(command), false, '透视时未勾选')

  // 点击：切到轴测，命令把模式交给视口（视口负责落相机 + 写 store）。
  assert.equal(command.run(), zh('struct.view.projection.toast', { mode: '轴测' }))
  assert.deepEqual(viewport.calls, ['setProjection:orthographic'])
  assert.deepEqual(reports, [zh('struct.view.projection.toast', { mode: '轴测' })])

  // 视口写回偏好后，标题 / 勾选态都跟着变（现读 store，不是注册快照）。
  store.setProjection('orthographic')
  assert.equal(titleOf(command), '投影：轴测')
  assert.equal(checkedOf(command), true, '轴测时勾选')
  assert.equal(command.run(), zh('struct.view.projection.toast', { mode: '透视' }))
  assert.deepEqual(viewport.calls, ['setProjection:orthographic', 'setProjection:perspective'])

  // 视口未挂载：不假装切换成功，给可操作警告；文案走同一词条。
  const empty = build({}, { projection: false })
  assert.equal(
    byId(empty.commands, 'struct.view.projection').run(),
    zh('struct.view.projection.not-mounted'),
  )
  assert.deepEqual(empty.reports, [zh('struct.view.projection.not-mounted')])

  // 坏偏好（外部脚本写坏 store）按透视显示，不抛。
  const broken = build({ projection: 'axonometric' })
  assert.equal(titleOf(byId(broken.commands, 'struct.view.projection')), '投影：透视')
  assert.equal(checkedOf(byId(broken.commands, 'struct.view.projection')), false)
})

test('截图：调视口捕获并回执文件名；叠加层降级/失败/未挂载都有明确回执', async () => {
  const { viewport, reports, commands } = build()
  viewport.captureScreenshot = async () => ({
    filename: 'BiO-struct-20261224-080509.png',
    width: 902,
    height: 555,
    includedOverlays: true,
  })
  const command = byId(commands, 'struct.view.screenshot')
  assert.equal(command.tab, 'view')
  assert.equal(command.group, 'view')
  assert.equal(command.order, 35)
  assert.equal(command.size, 'small')
  assert.equal(titleOf(command), zh('struct.view.screenshot'))
  assert.equal(
    await command.run(),
    zh('struct.view.screenshot.done', { filename: 'BiO-struct-20261224-080509.png' }),
  )
  assert.deepEqual(reports, [
    zh('struct.view.screenshot.done', { filename: 'BiO-struct-20261224-080509.png' }),
  ])

  const basic = build()
  basic.viewport.captureScreenshot = async () => ({
    filename: 'BiO-struct-basic.png',
    width: 902,
    height: 555,
    includedOverlays: false,
  })
  assert.equal(
    await byId(basic.commands, 'struct.view.screenshot').run(),
    zh('struct.view.screenshot.doneBasic', { filename: 'BiO-struct-basic.png' }),
  )

  const failed = build()
  failed.viewport.captureScreenshot = async () => {
    throw new Error('渲染未完成')
  }
  assert.equal(
    await byId(failed.commands, 'struct.view.screenshot').run(),
    zh('struct.view.screenshot.failed', { reason: '渲染未完成' }),
  )

  const empty = build()
  empty.viewport.captureScreenshot = () => null
  assert.equal(
    await byId(empty.commands, 'struct.view.screenshot').run(),
    zh('struct.view.screenshot.not-mounted'),
  )
})

test('还原视图：大按钮调视口 resetView（清附加显示、不碰相机），F4 只进 tooltip', () => {
  const { viewport, reports, commands } = build()
  const command = byId(commands, 'struct.view.reset')
  // 标题是纯名称；勾选态不适用（一次性动作），尺寸是大按钮。
  assert.equal(titleOf(command), zh('struct.view.reset'))
  assert.equal(command.size, 'large')
  assert.equal(command.shortcut, 'F4')
  assert.equal(command.checked, undefined, '一次性动作没有勾选态')
  assert.equal(command.run(), zh('struct.view.reset.done'))
  assert.deepEqual(viewport.calls, ['resetView'])
  assert.equal(viewport.calls.includes('fit'), false, '还原视图不得调用 fit / 重置相机')
  assert.deepEqual(reports, [zh('struct.view.reset.done')])

  // 视口未挂载 / 没有模型：不假装成功，给可读警告。
  const empty = build({}, { reset: false })
  assert.equal(byId(empty.commands, 'struct.view.reset').run(), zh('struct.view.reset.no-model'))
  assert.deepEqual(empty.reports, [zh('struct.view.reset.no-model')])
})

test('workplane：XY/YZ/ZX 三个小按钮，checked 现读视口轴、点击直接切换并 echo', () => {
  const { viewport, reports, commands } = build({}, { axis: 'xy' })
  const xy = byId(commands, 'struct.model.workplane.xy')
  const yz = byId(commands, 'struct.model.workplane.yz')
  const zx = byId(commands, 'struct.model.workplane.zx')
  assert.equal(titleOf(xy), 'XY')
  assert.equal(titleOf(yz), 'YZ')
  assert.equal(titleOf(zx), 'ZX')
  assert.equal(xy.checked(), true)
  assert.equal(yz.checked(), false)
  assert.equal(zx.checked(), false)

  assert.equal(yz.run(), '工作平面：世界 YZ（侧立面）')
  assert.deepEqual(viewport.calls, ['setWorkplane:yz'])
  assert.equal(yz.checked(), true, '切换后当前轴的 checked 立即为真')
  assert.equal(xy.checked(), false)
  assert.deepEqual(reports, ['工作平面：世界 YZ（侧立面）'])

  // ZX 在视口内部是 xz；按钮标签仍按用户要求写 ZX。
  assert.equal(zx.run(), '工作平面：世界 XZ（立面）')
  assert.deepEqual(viewport.calls, ['setWorkplane:yz', 'setWorkplane:xz'])

  const noViewport = build({}, { label: null, axis: null })
  const noCommand = byId(noViewport.commands, 'struct.model.workplane.xy')
  assert.equal(noCommand.checked(), false, '无视口时不冒充当前平面')
})

test('createViewCommands：缺 store / 视口直接给出可操作错误（装配错误不该静默）', () => {
  assert.throws(() => createViewCommands(), /store/)
  assert.throws(() => createViewCommands({ store: createStore() }), /viewportCommands/)
})

test('局部轴（P361）：四个开关独立、勾选态现读 store、回执写名词', () => {
  const { store, commands, reports } = build()
  const cases = [
    ['node', 'struct.view.localAxes.node', 'showNodeLocalAxes', '节点局部轴', NODE_GROUP],
    ['frame', 'struct.view.localAxes.frame', 'showFrameLocalAxes', '框架局部轴', FRAME_GROUP],
    ['surface', 'struct.view.localAxes.surface', 'showSurfaceLocalAxes', '面局部轴', SURFACE_GROUP],
    ['solid', 'struct.view.localAxes.solid', 'showSolidLocalAxes', '体块局部轴', SOLID_GROUP],
  ]
  for (const [category, id, field, noun, group] of cases) {
    const command = byId(commands, id)
    assert.equal(command.tab, VIEW_TAB)
    assert.equal(command.group, group)
    assert.equal(checkedOf(command), false, `${id} 默认关`)
    // P361 后续：标题统一为「局部轴」，对象由所在视图组说明；tooltip 仍写 u/v/w 方向。
    assert.equal(titleOf(command), '局部轴')
    assert.ok(String(command.hint).includes('在 u/v/w 方向显示'), `${id} 的 tooltip 写明 u/v/w 方向`)
    assert.equal(command.run(), `已显示${noun}`)
    assert.equal(store[field], true, `${id} 打开自己的字段`)
    assert.equal(checkedOf(command), true, '勾选态现读 store')
    // 其它三个开关不能被连带打开。
    for (const [otherCategory, , otherField] of cases) {
      if (otherField !== field) assert.equal(store[otherField], false, `${category} 不影响 ${otherCategory}`)
    }
    assert.equal(command.run(), `已隐藏${noun}`)
    assert.equal(store[field], false)
  }
  assert.equal(reports.length, 8)
  // 旧 store 替身没有 setShowLocalAxes 时也不抛（可选调用）。
  const legacy = createViewCommands({
    store: { displayMode: 'wire', showLoads: false },
    viewport: createViewport(),
    report: () => {},
  })
  assert.equal(byId(legacy, 'struct.view.localAxes.node').run(), '已显示节点局部轴')
})

/* ────────────────────────────── 注册器 ────────────────────────────── */

test('注册器：首次 sync 注册 37 条；状态没变时重复 sync 不重建按钮', () => {
  const api = createApi()
  const store = createStore()
  const registrar = createViewCommandRegistrar({
    api,
    store,
    viewport: createViewport(),
    warn: () => assert.fail('正常注册不应告警'),
  })
  registrar.sync()
  assert.equal(api.registered.size, 37)
  assert.equal(api.calls.filter((call) => call.startsWith('register:')).length, 37)

  registrar.sync()
  assert.equal(api.calls.filter((call) => call.startsWith('register:')).length, 37, '不该无谓重注册')

  registrar.dispose()
  assert.equal(api.registered.size, 0, 'dispose 必须注销所有命令')
})

test('注册器：report 注入后回执只走该通道（index.js 把它接到顶部 toast）', () => {
  const api = createApi()
  const store = createStore()
  const reports = []
  const registrar = createViewCommandRegistrar({
    api,
    store,
    viewport: createViewport(),
    report: (message) => reports.push(message),
  })
  registrar.sync()
  api.registered.get('struct.view.zoom-fit').run()
  api.registered.get('struct.view.labels').run()
  api.registered.get('struct.view.frame.solid').run()
  assert.deepEqual(reports, [
    '已缩放到全部',
    '已显示标签',
    zh('struct.view.frame.toast', { mode: zh('struct.view.frame.solid') }),
  ])
  registrar.dispose()
})

test('注册器：勾选态变化只 refresh（不重注册），按钮集合不变', () => {
  const api = createApi()
  const store = createStore()
  const registrar = createViewCommandRegistrar({ api, store, viewport: createViewport() })
  registrar.sync()

  // 勾选态（显示标签）变了：标题没变，不能重建按钮；只让功能区就地换槽。
  store.setShowLabels(true)
  registrar.sync()

  assert.deepEqual(api.calls.slice(37), [], '勾选态变化不应注销/重注册任何命令')
  assert.equal(api.refreshes.length, 1, '勾选态变化应调用一次 ribbon.refresh()')
  assert.equal(api.registered.get('struct.view.labels').checked(), true)
  assert.equal(titleOf(api.registered.get('struct.view.labels')), zh('struct.view.showLabels'))
  assert.equal(api.registered.size, 37)

  registrar.dispose()
})

test('注册器：可用性（enabled）变化只 refresh（不重注册），灰按钮会自己变亮', () => {
  const api = createApi()
  const store = createStore()
  const registrar = createViewCommandRegistrar({ api, store, viewport: createViewport() })
  registrar.sync()
  const hide = api.registered.get('struct.view.hide-selected')
  assert.equal(hide.enabled(), false, '没选中时「隐藏选中」是禁用态')

  // 选中构件：标题没变、也没有勾选态，只有 enabled 从 false → true。
  store.selectMembers([1])
  registrar.sync()
  assert.deepEqual(api.calls.slice(37), [], '可用性变化不能重建按钮')
  assert.equal(api.refreshes.length, 1, '必须让功能区重算 aria-disabled / tooltip')
  assert.equal(hide.enabled(), true)
  assert.equal(titleOf(hide), zh('struct.view.hideSelected'))

  // 隐藏后再 sync：可用性从 true → false，同样只 refresh。
  hide.run()
  registrar.sync()
  assert.equal(api.refreshes.length, 2)
  assert.equal(api.registered.get('struct.view.hide-selected').enabled(), false)
  registrar.dispose()
})

test('注册器：工作平面变化只 refresh 勾选态，不重建三个按钮', () => {
  const api = createApi()
  const store = createStore()
  const viewport = createViewport({ axis: 'xy' })
  const registrar = createViewCommandRegistrar({ api, store, viewport })
  registrar.sync()
  assert.equal(api.registered.get('struct.model.workplane.xy').checked(), true)
  assert.equal(api.registered.get('struct.model.workplane.yz').checked(), false)

  // 模拟 W / 相机预设 / 换工作区后 index 重跑 sync：轴变了，checked 变化只 refresh。
  viewport.setWorkplane('yz')
  registrar.sync()
  assert.deepEqual(api.calls.slice(37), [])
  assert.ok(api.refreshes.length >= 1)
  assert.equal(api.registered.get('struct.model.workplane.xy').checked(), false)
  assert.equal(api.registered.get('struct.model.workplane.yz').checked(), true)
  registrar.dispose()
})

test('注册器：同 id 骨架占位仍在时只告警一次，并点名"合并后删 examples 占位"', () => {
  const skeleton = EXPECTED.map(([id]) => ({ id, title: '规划中' }))
  const api = createApi(skeleton)
  const warnings = []
  const registrar = createViewCommandRegistrar({
    api,
    store: createStore(),
    viewport: createViewport(),
    warn: (message) => warnings.push(message),
  })

  registrar.sync()
  assert.equal(warnings.length, 1, '34 条冲突应合成一条告警，不要刷屏')
  assert.match(warnings[0], /34 条/)
  assert.match(warnings[0], /ribbon-skeleton\.js/)
  assert.match(warnings[0], /合并/)
  assert.equal(api.registered.size, 37, '占位按钮原样保留，不冒充已经接好')
  assert.equal(api.registered.get('struct.view.reset').title, '规划中')

  registrar.sync()
  assert.equal(warnings.length, 1, '已知占位冲突不重复告警/重试')
  registrar.dispose()
  assert.equal(api.registered.size, 34, 'dispose 不能误删骨架占位的命令')
})

test('注册器：只冲突一部分时，其余命令照常注册（失败不拖垮整体）', () => {
  const api = createApi([{ id: 'struct.view.labels', title: '规划中' }])
  const warnings = []
  const registrar = createViewCommandRegistrar({
    api,
    store: createStore(),
    viewport: createViewport(),
    warn: (message) => warnings.push(message),
  })
  registrar.sync()
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /1 条/)
  assert.equal(api.registered.size, 37)
  assert.equal(api.registered.get('struct.view.labels').title, '规划中')
  assert.equal(titleOf(api.registered.get('struct.view.grid')), zh('struct.view.grid'))
  registrar.dispose()
})

test('注册器：宿主没有 registerRibbonCommand 时在装配期就报错，而不是点按钮才炸', () => {
  assert.throws(
    () => createViewCommandRegistrar({ api: {}, store: createStore(), viewport: createViewport() }),
    /registerRibbonCommand/,
  )
})

/* ─────────────────────────── 「结果」页 11 条视图命令 ─────────────────────────── */

/**
 * 11 个结果视图按钮：[命令 id, store 枚举, 按钮标题, 框架应力分量?]
 * （顺序即 order 20–35；面应力 35 排在框架应力 31–34 之后）。框架应力按
 * 分量拆成 4 个按钮，共用 frameStress 视图。
 * P313：不再有「原始」按钮（与还原视图重复）。
 * 2026-12-05 二次裁决：「变形」是**变形族按钮**（勾选态同时覆盖
 * `deformation` 与 `mode`，契约在 `result-commands.test.js`），因此不在本
 * 通用「一个视图 = 一个按钮」清单里；振型由统一下拉切换。
 */
const RESULT_VIEW_COMMANDS = [
  ['struct.result.moment-mv', 'momentV', '弯矩 M_v'],
  ['struct.result.moment-mw', 'momentW', '弯矩 M_w'],
  ['struct.result.shear-v', 'shearV', '剪力 V_v'],
  ['struct.result.shear-w', 'shearW', '剪力 V_w'],
  ['struct.result.axial', 'axial', '轴力 N'],
  ['struct.result.torsion', 'torsion', '扭矩 T'],
  ['struct.result.stress', 'stress', '应力'],
  ['struct.result.frame-stress.axial', 'frameStress', '轴向应力', 'axial'],
  ['struct.result.frame-stress.shear-v', 'frameStress', 'v 向剪应力', 'shearV'],
  ['struct.result.frame-stress.shear-w', 'frameStress', 'w 向剪应力', 'shearW'],
  ['struct.result.frame-stress.von-mises', 'frameStress', '冯米斯应力', 'vonMises'],
]

/** 结果命令的 store 替身：记录 `setResultView` 的枚举。 */
function createResultStore(initial = 'deformation') {
  const calls = []
  return {
    resultView: initial,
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
  }
}

const resultTitleOf = titleOf

test('结果视图：11 条命令注册，id / tab / group / order 与用户裁决一致', () => {
  const commands = createResultCommands({ store: createResultStore() })
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(
    byId.size,
    17,
    '11 个视图按钮（框架应力 4 个分量按钮）+ 变形族按钮 + 放大/着色/原始构形 3 个命令 + 结果表 + 报告占位',
  )
  const expected = [
    ['struct.result.moment-mv', RESULT_GROUP_FORCE, 20],
    ['struct.result.moment-mw', RESULT_GROUP_FORCE, 21],
    ['struct.result.shear-v', RESULT_GROUP_FORCE, 22],
    ['struct.result.shear-w', RESULT_GROUP_FORCE, 23],
    ['struct.result.axial', RESULT_GROUP_FORCE, 24],
    ['struct.result.torsion', RESULT_GROUP_FORCE, 25],
    ['struct.result.stress', RESULT_GROUP_STRESS, 35],
    ['struct.result.frame-stress.axial', RESULT_GROUP_FRAME_STRESS, 31],
    ['struct.result.frame-stress.shear-v', RESULT_GROUP_FRAME_STRESS, 32],
    ['struct.result.frame-stress.shear-w', RESULT_GROUP_FRAME_STRESS, 33],
    ['struct.result.frame-stress.von-mises', RESULT_GROUP_FRAME_STRESS, 34],
  ]
  for (const [id, group, order] of expected) {
    const command = byId.get(id)
    assert.ok(command !== undefined, `缺少结果视图命令 ${id}`)
    // 标题是纯名称（分量在视图表里，run 的枚举在下一组测试里钉住）；勾选态由
    // checked() 表达：夹具 store 初始视图是 deformation，这 11 条视图按钮都
    // 不勾选（变形族按钮由 `result-commands.test.js` 单独钉住）。
    const [, view, label, component] = RESULT_VIEW_COMMANDS.find(
      ([commandId]) => commandId === id,
    )
    assert.equal(resultTitleOf(command), label)
    assert.equal(
      checkedOf(command),
      view === 'deformation' && (component === undefined || component === 'axial'),
    )
    assert.equal(command.tab, RESULT_TAB)
    assert.equal(command.group, group)
    assert.equal(command.order, order)
    assert.equal(typeof command.run, 'function')
    // 无结果也允许切：勾选态走 checked，不用 enabled 禁用。
    assert.equal(command.enabled, undefined)
    assert.match(command.icon, /^<svg /)
  }
  // 旧的"按控制分量择一"命令已删除，不能两套并存。
  assert.equal(byId.has('struct.result.moment'), false)
  assert.equal(byId.has('struct.result.shear'), false)
})

test('结果视图：勾选态随当前视图变化（checked()），点击调 setResultView 的正确枚举', () => {
  const store = createResultStore('deformation')
  const reports = []
  const commands = createResultCommands({
    store,
    report: (message) => reports.push(message),
  })
  const byId = new Map(commands.map((command) => [command.id, command]))

  for (const [id, view, label, component] of RESULT_VIEW_COMMANDS) {
    // 点之前：只有当前视图（且当前分量）勾选；标题始终是纯名称。
    for (const [otherId, otherView, otherLabel, otherComponent] of RESULT_VIEW_COMMANDS) {
      assert.equal(
        checkedOf(byId.get(otherId)),
        otherView === store.resultView &&
          (otherComponent === undefined || otherComponent === store.frameStressComponent),
        `${otherId} 的勾选态必须反映当前视图 ${store.resultView}/${store.frameStressComponent}`,
      )
      assert.equal(resultTitleOf(byId.get(otherId)), otherLabel, `${otherId} 的标题不得带勾选前缀`)
    }

    assert.equal(byId.get(id).run(), `结果视图：${label}`)
    // 框架应力按钮先写分量再切视图；其余视图只切视图。
    assert.deepEqual(
      store.calls,
      component === undefined ? [view] : [`component:${component}`, view],
      '点击必须落到 store 的枚举，不是按钮文案',
    )
    assert.equal(reports.at(-1), `结果视图：${label}`)
    assert.equal(checkedOf(byId.get(id)), true)
    assert.equal(resultTitleOf(byId.get(id)), label)

    store.calls.length = 0
    reports.length = 0
  }

  // 全部点完后当前视图是最后一个（框架应力 · 冯米斯）。
  assert.equal(store.resultView, 'frameStress')
  assert.equal(store.frameStressComponent, 'vonMises')
})

/* ─────────────────────────── 语言切换（R2） ─────────────────────────── */

test('i18n：分组标题随语言变化，但 group 稳定 id 不变（切语言不拆组）', () => {
  const { commands } = build()
  const before = commands.map((command) => command.group)
  setLocale('en-US')
  try {
    for (const command of commands) {
      assert.equal(command.group, before[commands.indexOf(command)], 'group 是稳定 id，切语言不变')
      assert.equal(
        command.groupLabel(),
        translate('en-US', GROUP_LABEL_KEYS[command.group]),
        `${command.id} 的英文组名应来自词条`,
      )
      assert.notEqual(command.groupLabel(), translate('zh-CN', GROUP_LABEL_KEYS[command.group]))
    }
  } finally {
    setLocale('zh-CN')
  }
  assert.deepEqual(commands.map((command) => command.group), before)
})

test('i18n：结果视图词条中英都在（缺英文会让界面漏字）', () => {
  // 词条 key 与取值同源：messages.js 是唯一来源，功能区/设置/视口都只引 key。
  for (const key of [
    'struct.result.deformation',
    'struct.settings.resultView.none',
    'struct.viewport.view.none',
  ]) {
    assert.equal(typeof structMessages['zh-CN'][key], 'string', `${key} 缺中文词条`)
    assert.equal(typeof structMessages['en-US'][key], 'string', `${key} 缺英文词条`)
    assert.notEqual(structMessages['zh-CN'][key], '')
    assert.notEqual(structMessages['en-US'][key], '')
  }
})

test('i18n：英文下结果视图标题是纯名称（无 ✓），勾选态仍现读 store；切回中文恢复', () => {
  const store = createResultStore('momentV')
  const commands = createResultCommands({ store })
  const byId = new Map(commands.map((command) => [command.id, command]))
  const moment = byId.get('struct.result.moment-mv')
  const deformation = byId.get('struct.result.deformation')

  setLocale('en-US')
  try {
    assert.equal(titleOf(moment), 'Bending M_v', '标题不带勾选前缀；M_v 是符号不翻译')
    assert.equal(checkedOf(moment), true, '勾选态与语言无关，仍由当前视图决定')
    assert.equal(titleOf(deformation), 'Deformed')
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(titleOf(moment), '弯矩 M_v')
  assert.equal(checkedOf(moment), true)
  assert.equal(titleOf(deformation), '变形')
})

test('全局：所有注册命令的标题（字符串或函数求值）都不含 ✓——勾选态只走 checked()', () => {
  const store = createStore({ showLabels: true })
  const resultStore = createResultStore('momentW')
  const modeStore = createResultStore('mode')
  // 结果/视图/振型/建模四类命令的**全部**注册来源：标题里出现任何 ✓ 都算违约。
  const commands = [
    ...createViewCommands({ store, viewport: createViewport() }),
    ...createResultCommands({ store: resultStore }),
    ...createModeCommands({ store: modeStore }).commands,
    ...createModelCommands({
      viewport: {
        drawState: () => createDrawState(),
        toggleDraw: () => ({ changed: false, active: false, message: '' }),
      },
    }),
  ]
  assert.ok(commands.length >= 24, '四类命令都应在清单里，别只测一类')
  for (const command of commands) {
    const title = titleOf(command)
    assert.equal(
      String(title).includes('✓'),
      false,
      `${command.id} 的标题「${title}」不得包含 ✓（勾选态由 checked() 表达）`,
    )
  }
  // 反向对照：被勾选的命令确实声明了 checked（不是把状态藏没了）。
  const labels = commands.find((command) => command.id === 'struct.view.labels')
  assert.equal(checkedOf(labels), true)
  const momentW = commands.find((command) => command.id === 'struct.result.moment-mw')
  assert.equal(checkedOf(momentW), true)
})

test('着色按钮：没有旧的 color-by-group 命令，勾选态统一读 store.colorMode', () => {
  const { commands } = build()
  assert.equal(
    commands.some((command) => command.id === 'struct.view.color-by-group'),
    false,
    'P313 起「按组」并入着色组，旧开关不再注册',
  )
  const group = byId(commands, 'struct.view.color.group')
  assert.equal(checkedOf(group), false, '默认 default 不勾选')
  group.run()
  assert.equal(checkedOf(group), true)
})


test('注册器：下拉 options 内容变化时只 refresh（不重注册），菜单立即更新', () => {
  const api = createApi()
  let choices = [
    { value: '恒载', label: '恒载 · 工况' },
    { value: '活载', label: '活载 · 工况' },
  ]
  const command = {
    id: 'struct.test.case-dropdown',
    kind: 'dropdown',
    title: () => `工况：${choices[0]?.value ?? '无'}`,
    tab: 'load',
    group: 'test',
    options: () => choices,
    selected: () => choices[0]?.value,
    select() {},
  }
  const registrar = createRibbonCommandRegistrar({
    api,
    commands: () => [command],
    label: '测试下拉',
  })
  registrar.sync()
  const registeredBefore = api.registered.get(command.id)
  assert.equal(api.refreshes.length, 0)

  // AI/脚本新增一条工况：标题里的当前值不变，只有 options 变了。
  choices = [...choices, { value: '风载', label: '风载 · 工况' }]
  registrar.sync()
  assert.equal(api.registered.get(command.id), registeredBefore, '不能为菜单变化重建按钮')
  assert.equal(api.refreshes.length, 1, '选项变化必须让功能区重新求值 options()')
  assert.deepEqual(api.registered.get(command.id).options().map((item) => item.value), [
    '恒载',
    '活载',
    '风载',
  ])
  registrar.dispose()
})
