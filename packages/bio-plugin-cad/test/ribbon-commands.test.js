/**
 * CAD 命令 → 外壳功能区的映射测试（P314 多页签版）。
 *
 * 守的契约：
 *  - 命令按页签映射：开始 → `cad.start`、布局 → `cad.layout`、注释 →
 *    `cad.annotate`、文件 → 平台 `file`；
 *  - 显示字段（title/group/groupLabel/icon/hint/size/order）与注册表一致；
 *  - checked 跟随视口工具/开关，enabled 跟随选择/撤销栈/空间/后端能力；
 *  - 视口不在时按钮照常显示但禁用，run 给出可读的"视口尚未就绪"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMANDS, buildRibbonTabs } from '../client/commands.js'
import {
  CAD_RIBBON_TAB_ID,
  CAD_RIBBON_TAB_ORDER,
  CAD_RIBBON_TABS,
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
    space: 'model',
    spaceName: '模型空间',
    fileName: 'plan.dxf',
    selectedViewport: null,
    xrefCount: 0,
    groupCount: 0,
    clipboard: false,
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

/** 功能区允许 title/groupLabel 用函数按当前语言求值；测试比较求值后的展示文案。 */
const labelOf = (value) => (typeof value === 'function' ? value() : value)

test('映射：可见注册表命令都有一条外壳命令，id 带插件命名空间且唯一', () => {
  const { commands } = build()
  const visible = Object.entries(COMMANDS).filter(([, entry]) => entry.hidden !== true)
  assert.equal(commands.length, visible.length)

  const ids = commands.map((command) => command.id)
  assert.equal(new Set(ids).size, ids.length, '外壳命令 id 不能重复')
  for (const id of ids) assert.match(id, /^cad\.[^\s]+$/)
  for (const command of commands) {
    assert.ok(
      ['cad.start', 'cad.manage', 'cad.layout', 'cad.annotate', 'file'].includes(command.tab),
      `未知页签 ${command.tab}`,
    )
  }
  // 隐藏的捕捉/正交开关不映射成按钮
  assert.equal(commands.some((command) => command.id === 'cad.snap.endpoint'), false)
  assert.equal(commands.some((command) => command.id === 'cad.cmd.ortho'), false)

  // 原命令 id 能无损映射：tool:line ↔ cad.tool.line
  assert.equal(shellCommandId('tool:line'), 'cad.tool.line')
  assert.equal(shellCommandId('snap:endpoint'), 'cad.snap.endpoint')
})

test('映射：页签/分组/标题/图标/提示/尺寸与 commands.js 注册表一致', () => {
  const { commands } = build()
  for (const tab of buildRibbonTabs()) {
    for (const group of tab.groups) {
      const groupCommands = commands.filter(
        (command) =>
          command.group === group.id && labelOf(command.groupLabel) === labelOf(group.label),
      )
      assert.ok(groupCommands.length > 0, `分组 ${tab.id}/${group.id} 没有映射出按钮`)
    }
  }

  const line = find(commands, 'tool:line')
  const lineSpec = COMMANDS['tool:line']
  assert.equal(labelOf(line.title), labelOf(lineSpec.label), '按钮文字沿用注册表 label')
  assert.equal(line.hint, lineSpec.hint, 'hint 原样带过去（tooltip 用得到）')
  assert.match(line.icon, /^<svg /, '图标是 Inline SVG（外壳直接 innerHTML）')
  assert.equal(line.size, 'small', '除文件页外 CAD 按钮为小按钮')
  assert.equal(line.tab, CAD_RIBBON_TAB_ID)

  // 开关类用小按钮；撤销是动作大按钮
  assert.equal(find(commands, 'cmd:grid').size, 'small')
  assert.equal(find(commands, 'cmd:undo').size, 'small', '非文件页动作也是小按钮')

  // 分组顺序：绘图在最前、视图在最后（开始页）
  const home = commands.filter((command) => command.tab === 'cad.start')
  const draws = home.filter((command) => command.group === 'draw')
  const views = home.filter((command) => command.group === 'view')
  assert.ok(Math.max(...draws.map((command) => command.order)) < Math.min(...views.map((command) => command.order)))
  assert.deepEqual(
    draws.map((command) => command.id),
    ['cad.tool.point', 'cad.tool.line', 'cad.tool.circle', 'cad.tool.arc', 'cad.tool.rectangle', 'cad.tool.polyline'],
  )
})

test('注释页签：标注/文字/引线都在「注释」页', () => {
  const { commands } = build()
  const annotate = commands.filter((command) => command.tab === 'cad.annotate')
  assert.ok(annotate.length >= 7, `注释页按钮不足：${annotate.length}`)
  const groups = new Set(annotate.map((command) => command.group))
  assert.deepEqual([...groups].sort(), ['dim', 'leader', 'text'])
  for (const id of ['dimLinear', 'dimAligned', 'dimRadius', 'dimDiameter', 'dimAngular', 'text', 'leader']) {
    assert.ok(annotate.some((command) => command.id === shellCommandId(`tool:${id}`)), `注释页缺 ${id}`)
  }
})

test('布局页签：布局/视口/空间三组齐全', () => {
  const { commands } = build()
  const layout = commands.filter((command) => command.tab === 'cad.layout')
  assert.ok(layout.some((command) => command.id === 'cad.cmd.layoutNew'))
  assert.ok(layout.some((command) => command.id === 'cad.cmd.viewportNew'))
  assert.ok(layout.some((command) => command.id === 'cad.cmd.spaceModel'))
  assert.ok(layout.some((command) => command.id === 'cad.cmd.spaceLayout'))
  // 布局导出：后端已支持 LAYOUT/VIEWPORT，布局空间里可用（模型空间提示先切过去）
  const inModel = find(commands, 'cmd:layoutExport')
  assert.equal(inModel.enabled(), false)
  assert.match(inModel.disabledReason(), /布局空间/)
  const inLayout = build({
    viewport: fakeViewport(state({ space: 'layout', spaceName: '布局1', layout: { id: 'layout-1', name: '布局1', page: { width: 420, height: 297 }, viewports: [] } })),
  })
  assert.equal(find(inLayout.commands, 'cmd:layoutExport').enabled(), true)
})

test('文件页：文件组（一大三小）+ 导入/导出组；外部参照在管理页', () => {
  const { commands } = build()
  const file = commands.filter((command) => command.tab === 'file')
  for (const id of ['cmd:fileOpen', 'cmd:fileSave', 'cmd:fileSaveAs']) {
    assert.ok(file.some((command) => command.id === shellCommandId(id)), `文件页缺 ${id}`)
  }
  const io = file.filter((command) => command.group === 'io')
  assert.deepEqual(io.map((command) => command.id), ['cad.cmd.export'])
  // 文件组：打开/保存/另存为小按钮；导出 DXF 小按钮
  for (const id of ['cmd:fileOpen', 'cmd:fileSave', 'cmd:fileSaveAs', 'cmd:export']) {
    assert.equal(find(commands, id).size, 'small', `${id} 应为小按钮`)
  }
  for (const id of ['cmd:xrefAttach', 'cmd:xrefManage', 'cmd:xrefReload', 'cmd:xrefUnload']) {
    const xref = find(commands, id)
    assert.equal(xref.tab, 'cad.manage', `${id} 应在管理页`)
    assert.equal(xref.size, 'small')
  }
})

test('checked：当前工具与栅格开关被勾选', () => {
  const snapshot = state({ tool: 'line', gridEnabled: true, orthoEnabled: true })
  const { commands } = build({ viewport: fakeViewport(snapshot) })
  assert.equal(find(commands, 'tool:line').checked(), true)
  assert.equal(find(commands, 'tool:select').checked(), false)
  assert.equal(find(commands, 'tool:dimLinear').checked(), false)
  assert.equal(find(commands, 'cmd:grid').checked(), true)
  // 非开关/非工具命令不渲染勾选槽
  assert.equal(find(commands, 'cmd:delete').checked, undefined)
})

test('enabled：选择/撤销栈/空间/后端能力决定可用性，并给出可操作原因', () => {
  const idle = build({ viewport: fakeViewport(state()) })
  assert.equal(find(idle.commands, 'cmd:delete').enabled(), false)
  assert.match(find(idle.commands, 'cmd:delete').disabledReason(), /请先选中对象/)
  assert.equal(find(idle.commands, 'cmd:undo').enabled(), false)
  assert.match(find(idle.commands, 'cmd:undo').disabledReason(), /没有可撤销的操作/)
  assert.equal(find(idle.commands, 'tool:line').enabled(), true)
  // 块：没有选中图元不能定义块；没有块定义不能插入（原因可操作）
  assert.equal(find(idle.commands, 'cmd:blockCreate').enabled(), false)
  assert.match(find(idle.commands, 'cmd:blockCreate').disabledReason(), /请先选中对象/)
  assert.equal(find(idle.commands, 'cmd:blockInsert').enabled(), false)
  assert.match(find(idle.commands, 'cmd:blockInsert').disabledReason(), /还没有块定义/)
  const withBlocks = build({
    viewport: fakeViewport(state({ selected: 2, blockCount: 1, selectedBlocks: 1 })),
  })
  assert.equal(find(withBlocks.commands, 'cmd:blockCreate').enabled(), true)
  assert.equal(find(withBlocks.commands, 'cmd:blockInsert').enabled(), true)
  assert.equal(find(withBlocks.commands, 'cmd:explode').enabled(), true)
  // 保存：夹具没有文件路径 → 提示先另存为
  const noPath = build({ viewport: fakeViewport(state({ fileName: null })) })
  assert.equal(find(noPath.commands, 'cmd:fileSave').enabled(), false)
  assert.match(find(noPath.commands, 'cmd:fileSave').disabledReason(), /另存为/)

  // 布局空间：绘图命令禁用（只读模型几何），视口命令反而可用
  const layoutSpace = build({
    viewport: fakeViewport(state({ space: 'layout', spaceName: '布局1' })),
  })
  assert.equal(find(layoutSpace.commands, 'tool:line').enabled(), false)
  assert.match(find(layoutSpace.commands, 'tool:line').disabledReason(), /布局空间只读/)
  assert.equal(find(layoutSpace.commands, 'cmd:viewportFit').enabled(), false, '未选视口时仍禁用')
  assert.equal(find(layoutSpace.commands, 'cmd:spaceModel').enabled(), true)
  assert.equal(find(layoutSpace.commands, 'cmd:fileOpen').enabled(), true)

  // 模型空间：视口命令禁用
  assert.equal(find(idle.commands, 'cmd:viewportNew').enabled(), false)
  assert.match(find(idle.commands, 'cmd:viewportNew').disabledReason(), /布局空间/)

  const busy = build({
    viewport: fakeViewport(
      state({ selected: 2, selectedPolylines: 1, canUndo: true, canRedo: true, clipboard: true }),
    ),
  })
  assert.equal(find(busy.commands, 'cmd:delete').enabled(), true)
  assert.equal(find(busy.commands, 'cmd:undo').enabled(), true)
  assert.equal(find(busy.commands, 'cmd:clipboardPaste').enabled(), true)
})

test('视口未挂载：按钮仍然显示但全部禁用，原因可操作', () => {
  const notices = []
  const commands = createCadRibbonCommands({
    viewportOf: () => null,
    notify: (message) => notices.push(message),
  })
  const visible = Object.entries(COMMANDS).filter(([, entry]) => entry.hidden !== true)
  assert.equal(commands.length, visible.length, '数据不依赖视口，按钮照常出现')
  for (const command of commands) {
    assert.equal(command.enabled(), false)
    // 后端能力不足的命令（块/布局导出）先报能力原因，其余报"视口尚未就绪"。
    const reason = command.disabledReason()
    assert.ok(
      /图纸视口尚未就绪/.test(reason) || /draft-rs/.test(reason),
      `${command.id} 的禁用原因不可操作：${reason}`,
    )
  }

  find(commands, 'tool:line').run()
  assert.equal(notices.length, 1)
  assert.match(notices[0], /图纸视口尚未就绪/)
})

test('run：把原命令 id（不是外壳 id）交给视口 executeCommand', () => {
  const { commands, viewport } = build()
  find(commands, 'tool:line').run()
  find(commands, 'cmd:grid').run()
  find(commands, 'cmd:undo').run()
  assert.deepEqual(viewport.executed, ['tool:line', 'cmd:grid', 'cmd:undo'])
})

test('页签：cadRibbonAllowed 只在非结构 profile 注册；tab 元数据稳定', () => {
  assert.equal(cadRibbonAllowed({ capabilities: { struct: true } }), false, 'struct 不注册 CAD 页签')
  assert.equal(cadRibbonAllowed({ capabilities: { struct: false } }), true, 'cad-only 注册')
  assert.equal(cadRibbonAllowed(null), true, '未知 profile 按 CAD 主工作区处理')
  assert.equal(cadRibbonAllowed(undefined), true)

  assert.equal(CAD_RIBBON_TAB_ID, 'cad.start')
  assert.ok(CAD_RIBBON_TAB_ORDER < 100, 'CAD 页签排在平台默认 order 100 之前')
  assert.deepEqual(
    CAD_RIBBON_TABS.map((tab) => tab.id),
    ['cad.start', 'cad.manage', 'cad.layout', 'cad.annotate'],
  )
})

test('构造参数缺失时在装配期报可操作错误（不是点按钮才炸）', () => {
  assert.throws(() => createCadRibbonCommands({ notify: () => {} }), /viewportOf/)
  assert.throws(() => createCadRibbonCommands({ viewportOf: () => null }), /notify/)
})
