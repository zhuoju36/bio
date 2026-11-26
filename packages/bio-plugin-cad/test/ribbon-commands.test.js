/**
 * CAD 命令 → 外壳功能区的映射测试。
 *
 * 守的是 P90 的核心契约：
 *  - 每个 CAD 命令都以 `<plugin-id>.<name>` 的 id 注册到 **CAD 自己的页签**
 *    （不是平台 tab，也不能出现第二条 ribbon 的 DOM）；
 *  - 显示字段（title/group/groupLabel/icon/hint/size/order）与 `commands.js`
 *    注册表一致；
 *  - checked 跟随视口工具/捕捉开关，enabled 跟随选择/撤销栈；
 *  - 视口不在时按钮照常显示但禁用，run 给出可读的"视口尚未就绪"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMANDS, buildRibbonTabs } from '../client/commands.js'
import {
  CAD_RIBBON_TAB_ID,
  CAD_RIBBON_TAB_ORDER,
  cadRibbonAllowed,
  createCadRibbonCommands,
  shellCommandId,
} from '../client/ribbon-commands.js'

/** 一份完整的视口状态快照（字段与 viewport.js 的 commandState() 一致）。 */
function state(overrides = {}) {
  return {
    ready: true,
    drawingLoaded: true,
    tool: 'select',
    snapEnabled: true,
    orthoEnabled: false,
    gridEnabled: false,
    snapOptions: {
      endpoint: true,
      midpoint: true,
      intersection: true,
      center: true,
      quadrant: true,
      perpendicular: true,
      tangent: true,
      nearest: false,
    },
    selected: 0,
    selectedPolylines: 0,
    canUndo: false,
    canRedo: false,
    entityCount: 5,
    ...overrides,
  }
}

/** 假视口：记录收到的命令 id，并返回给定快照。 */
function fakeViewport(snapshot = state()) {
  const executed = []
  return {
    executed,
    executeCommand(commandId) {
      executed.push(commandId)
      return true
    },
    commandState() {
      return snapshot
    },
  }
}

function build(options = {}) {
  const viewport = options.viewport ?? fakeViewport()
  const notices = []
  const commands = createCadRibbonCommands({
    viewportOf: () => viewport,
    notify: (message) => notices.push(message),
  })
  return { commands, viewport, notices }
}

function find(commands, commandId) {
  const shellId = shellCommandId(commandId)
  const command = commands.find((candidate) => candidate.id === shellId)
  assert.ok(command !== undefined, `缺少命令 ${shellId}`)
  return command
}

test('映射：每个注册表命令都有一条外壳命令，id 带插件命名空间且唯一', () => {
  const { commands } = build()
  assert.equal(commands.length, Object.keys(COMMANDS).length)

  const ids = commands.map((command) => command.id)
  assert.equal(new Set(ids).size, ids.length, '外壳命令 id 不能重复')
  for (const id of ids) assert.match(id, /^cad\.[^\s]+$/)
  for (const command of commands) assert.equal(command.tab, CAD_RIBBON_TAB_ID)

  // 原命令 id 能无损映射：tool:line ↔ cad.tool.line
  assert.equal(shellCommandId('tool:line'), 'cad.tool.line')
  assert.equal(shellCommandId('snap:endpoint'), 'cad.snap.endpoint')
})

test('映射：页签/分组/标题/图标/提示/尺寸与 commands.js 注册表一致', () => {
  const { commands } = build()
  const [home] = buildRibbonTabs()

  for (const group of home.groups) {
    const groupCommands = commands.filter((command) => command.group === group.id)
    assert.ok(groupCommands.length > 0, `分组 ${group.id} 没有映射出按钮`)
    for (const command of groupCommands) {
      assert.equal(command.groupLabel, group.label)
    }
  }

  const line = find(commands, 'tool:line')
  const lineSpec = COMMANDS['tool:line']
  assert.equal(line.title, lineSpec.label, '按钮文字沿用注册表 label')
  assert.equal(line.hint, lineSpec.hint, 'hint 原样带过去（tooltip 用得到）')
  assert.match(line.icon, /^<svg /, '图标是 Inline SVG（外壳直接 innerHTML）')
  assert.equal(line.size, 'large', '绘制动作是 AutoCAD 大按钮')
  assert.equal(line.tab, CAD_RIBBON_TAB_ID)

  // 开关类用小按钮（外壳列布局里 3 个一列），不与动作按钮抢宽度
  assert.equal(find(commands, 'snap:endpoint').size, 'small')
  assert.equal(find(commands, 'cmd:osnap').size, 'small')
  assert.equal(find(commands, 'cmd:undo').size, 'large')

  // 组顺序沿用 RIBBON_GROUPS：绘制在最前、文件在最后
  const draws = commands.filter((command) => command.group === 'draw')
  const files = commands.filter((command) => command.group === 'file')
  assert.ok(Math.max(...draws.map((c) => c.order)) < Math.min(...files.map((c) => c.order)))
  // 组内按注册顺序排
  assert.deepEqual(
    draws.map((command) => command.id),
    ['cad.tool.point', 'cad.tool.line', 'cad.tool.circle', 'cad.tool.arc', 'cad.tool.rectangle', 'cad.tool.polyline'],
  )
})

test('checked：当前工具与捕捉/正交/栅格开关被勾选', () => {
  const snapshot = state({ tool: 'line', orthoEnabled: true })
  const { commands } = build({ viewport: fakeViewport(snapshot) })

  assert.equal(find(commands, 'tool:line').checked(), true)
  assert.equal(find(commands, 'tool:select').checked(), false)
  assert.equal(find(commands, 'cmd:ortho').checked(), true)
  assert.equal(find(commands, 'snap:endpoint').checked(), true)
  assert.equal(find(commands, 'snap:nearest').checked(), false)
  assert.equal(find(commands, 'cmd:grid').checked(), false)

  // 非开关/非工具命令不渲染勾选槽
  assert.equal(find(commands, 'cmd:delete').checked, undefined)
})

test('enabled：选择/撤销栈决定可用性，并给出可操作原因', () => {
  const idle = build({ viewport: fakeViewport(state()) })
  assert.equal(find(idle.commands, 'cmd:delete').enabled(), false)
  assert.match(find(idle.commands, 'cmd:delete').disabledReason(), /请先选中对象/)
  assert.equal(find(idle.commands, 'cmd:undo').enabled(), false)
  assert.match(find(idle.commands, 'cmd:undo').disabledReason(), /没有可撤销的操作/)
  assert.equal(find(idle.commands, 'cmd:explode').enabled(), false)
  assert.match(find(idle.commands, 'cmd:explode').disabledReason(), /多段线/)
  // 绘图/视图类不依赖选择
  assert.equal(find(idle.commands, 'tool:line').enabled(), true)
  assert.equal(find(idle.commands, 'cmd:fit').enabled(), true)

  const busy = build({
    viewport: fakeViewport(state({ selected: 2, selectedPolylines: 1, canUndo: true, canRedo: true })),
  })
  assert.equal(find(busy.commands, 'cmd:delete').enabled(), true)
  assert.equal(find(busy.commands, 'cmd:delete').disabledReason(), '')
  assert.equal(find(busy.commands, 'cmd:undo').enabled(), true)
  assert.equal(find(busy.commands, 'cmd:redo').enabled(), true)
  assert.equal(find(busy.commands, 'cmd:explode').enabled(), true)
})

test('视口未挂载：按钮仍然显示但全部禁用，原因可操作', () => {
  const notices = []
  const commands = createCadRibbonCommands({
    viewportOf: () => null,
    notify: (message) => notices.push(message),
  })
  assert.equal(commands.length, Object.keys(COMMANDS).length, '数据不依赖视口，按钮照常出现')
  for (const command of commands) {
    assert.equal(command.enabled(), false)
    assert.match(command.disabledReason(), /图纸视口尚未就绪/)
  }

  find(commands, 'tool:line').run()
  assert.equal(notices.length, 1)
  assert.match(notices[0], /图纸视口尚未就绪/)
})

test('run：把原命令 id（不是外壳 id）交给视口 executeCommand', () => {
  const { commands, viewport } = build()
  find(commands, 'tool:line').run()
  find(commands, 'snap:endpoint').run()
  find(commands, 'cmd:undo').run()
  assert.deepEqual(viewport.executed, ['tool:line', 'snap:endpoint', 'cmd:undo'])
})

test('页签：cadRibbonAllowed 只在非结构 profile 注册；tab 元数据稳定', () => {
  assert.equal(cadRibbonAllowed({ capabilities: { struct: true } }), false, 'struct 不注册 CAD 页签')
  assert.equal(cadRibbonAllowed({ capabilities: { struct: false } }), true, 'cad-only 注册')
  assert.equal(cadRibbonAllowed(null), true, '未知 profile 按 CAD 主工作区处理')
  assert.equal(cadRibbonAllowed(undefined), true)

  assert.equal(CAD_RIBBON_TAB_ID, 'cad.start')
  assert.ok(CAD_RIBBON_TAB_ORDER < 100, 'CAD 页签排在平台默认 order 100 之前')
})

test('构造参数缺失时在装配期报可操作错误（不是点按钮才炸）', () => {
  assert.throws(
    () => createCadRibbonCommands({ notify: () => {} }),
    /viewportOf/,
  )
  assert.throws(
    () => createCadRibbonCommands({ viewportOf: () => null }),
    /notify/,
  )
})
