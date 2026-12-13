/**
 * Ribbon「轴网」组命令的接线测试（node --test，无 DOM / 无 three / 无网络）。
 *
 * 为什么 import `axes-edit-dialog.js` 而不是 `index.js`：`index.js` 的 import
 * 图里有 `three` 与浏览器绝对路径 `/vendor/jsm/…`，Node 解析不了；描述符
 * 工厂放在轴网 UI 模块里就是为了能在 Node 里钉住按钮契约（见该文件头）。
 *
 * 钉住：
 *  1. 6 条命令的 id / tab / group / order / title / size；
 *  2. 三条绘制按钮分别把 `AX` / `AXP` / `AXA` 送进命令坞，删除送 `AXD`，
 *     编辑打开对话框，导入打开导入对话框；
 *  3. 命令层缺席时绘制 / 删除**禁用并给原因**，不会伪造命令；编辑不依赖
 *     命令层，仍然可用；
 *  4. 没有文档 / 正在绘制时的 enabled 与 disabledReason；
 *  5. AXD 的语义：没有选中轴线也能进入命令（它自己支持「全部」）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AXES_RIBBON_ORDER, createAxesRibbonCommands } from './axes-edit-dialog.js'
import { t } from './i18n.js'

/** 构造一次完整的最小依赖集合，测试按需覆盖。 */
function setup(overrides = {}) {
  const submitted = []
  const reported = []
  const calls = { import: 0, edit: 0 }
  const options = {
    store: { document: { joints: [] }, selectedAxisIds: [] },
    viewport: { drawState: () => ({ mode: null }) },
    submitCommand: (text) => {
      submitted.push(text)
      return { ok: true }
    },
    openImport: () => {
      calls.import += 1
      return { close() {} }
    },
    openEdit: () => {
      calls.edit += 1
      return { close() {} }
    },
    commandAvailable: () => true,
    report: (message, tone) => {
      reported.push({ message, tone })
    },
    ...overrides,
  }
  return { options, submitted, reported, calls }
}

const byId = (commands, id) => commands.find((command) => command.id === id)

test('「轴网」组：6 条命令的 tab/group/order/标题/尺寸', () => {
  const { options } = setup()
  const commands = createAxesRibbonCommands(options)
  assert.equal(commands.length, 6)
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'struct.axes.import',
      'struct.axes.line',
      'struct.axes.polyline',
      'struct.axes.arc',
      'struct.axes.edit',
      'struct.axes.delete',
    ],
  )
  for (const command of commands) {
    assert.equal(command.tab, 'define', `${command.id} tab`)
    assert.equal(command.group, 'axes', `${command.id} group`)
    assert.equal(command.groupLabel(), t('struct.group.axes'), `${command.id} groupLabel`)
    assert.equal(typeof command.icon, 'string', `${command.id} icon`)
    assert.ok(command.icon.includes('<svg'), `${command.id} icon 是 inline SVG`)
    assert.equal(typeof command.hint, 'string', `${command.id} hint`)
  }
  // order：21 是上一个任务已占用的「导入轴网」，本次五个按钮 22–26。
  assert.deepEqual(
    Object.fromEntries(commands.map((command) => [command.id, command.order])),
    {
      'struct.axes.import': AXES_RIBBON_ORDER.import,
      'struct.axes.line': AXES_RIBBON_ORDER.line,
      'struct.axes.polyline': AXES_RIBBON_ORDER.polyline,
      'struct.axes.arc': AXES_RIBBON_ORDER.arc,
      'struct.axes.edit': AXES_RIBBON_ORDER.edit,
      'struct.axes.delete': AXES_RIBBON_ORDER.delete,
    },
  )
  assert.deepEqual(
    [AXES_RIBBON_ORDER.import, AXES_RIBBON_ORDER.line, AXES_RIBBON_ORDER.polyline, AXES_RIBBON_ORDER.arc, AXES_RIBBON_ORDER.edit, AXES_RIBBON_ORDER.delete],
    [21, 22, 23, 24, 25, 26],
  )
  assert.equal(byId(commands, 'struct.axes.import').size, 'large')
  assert.equal(byId(commands, 'struct.axes.edit').size, 'large')
  assert.equal(byId(commands, 'struct.axes.line').size, 'small')
  assert.equal(byId(commands, 'struct.axes.polyline').size, 'small')
  assert.equal(byId(commands, 'struct.axes.arc').size, 'small')
  assert.equal(byId(commands, 'struct.axes.delete').size, 'small')
  // 标题是纯名称（不把快捷键/提示塞进按钮文字）。
  assert.equal(byId(commands, 'struct.axes.line').title(), t('struct.axes.line'))
  assert.equal(byId(commands, 'struct.axes.polyline').title(), t('struct.axes.polyline'))
  assert.equal(byId(commands, 'struct.axes.arc').title(), t('struct.axes.arc'))
  assert.equal(byId(commands, 'struct.axes.edit').title(), t('struct.axes.edit'))
  assert.equal(byId(commands, 'struct.axes.delete').title(), t('struct.axes.delete'))
})

test('绘制按钮：点击分别送 AX / AXP / AXA；删除送 AXD', () => {
  const { options, submitted } = setup()
  const commands = createAxesRibbonCommands(options)
  for (const [id, expected] of [
    ['struct.axes.line', 'AX'],
    ['struct.axes.polyline', 'AXP'],
    ['struct.axes.arc', 'AXA'],
    ['struct.axes.delete', 'AXD'],
  ]) {
    const command = byId(commands, id)
    assert.equal(command.enabled(), true, `${id} 应可用`)
    command.run()
    assert.equal(submitted.at(-1), expected, `${id} → ${expected}`)
  }
  assert.deepEqual(submitted, ['AX', 'AXP', 'AXA', 'AXD'])
})

test('编辑 / 导入按钮：调用注入的对话框入口，不经过命令服务', () => {
  const { options, submitted, calls } = setup()
  const commands = createAxesRibbonCommands(options)
  byId(commands, 'struct.axes.edit').run()
  byId(commands, 'struct.axes.import').run()
  assert.equal(calls.edit, 1)
  assert.equal(calls.import, 1)
  assert.deepEqual(submitted, [], '编辑 / 导入不发送命令')
})

test('命令层缺席：绘制 / 删除禁用并给原因，编辑仍可用', () => {
  const { options, submitted, reported } = setup({ commandAvailable: () => false })
  const commands = createAxesRibbonCommands(options)
  for (const id of ['struct.axes.line', 'struct.axes.polyline', 'struct.axes.arc', 'struct.axes.delete']) {
    const command = byId(commands, id)
    assert.equal(command.enabled(), false, `${id} 应禁用`)
    assert.equal(
      command.disabledReason(),
      t('struct.axes.disabled.noCommandService'),
      `${id} 禁用原因`,
    )
    // 即使绕过功能区直接调用 run，也只报告原因、不伪造命令。
    command.run()
  }
  assert.deepEqual(submitted, [], '没有命令服务时不能调用 submit')
  assert.equal(reported.length, 4)
  assert.equal(reported[0].tone, 'error')
  assert.equal(reported[0].message, t('struct.axes.disabled.noCommandService'))
  // 编辑不依赖命令层。
  assert.equal(byId(commands, 'struct.axes.edit').enabled(), true)
})

test('没有文档：绘制 / 编辑 / 删除都禁用，原因是「请先打开工作区」', () => {
  const { options } = setup({ store: { document: null, selectedAxisIds: [] } })
  const commands = createAxesRibbonCommands(options)
  for (const command of commands) {
    if (command.id === 'struct.axes.import') continue
    assert.equal(command.enabled(), false, `${command.id} 应禁用`)
    assert.equal(
      command.disabledReason(),
      t('struct.axes.disabled.noDocument'),
      `${command.id} 禁用原因`,
    )
  }
  // 导入不依赖文档（对话框自己读服务端）。
  assert.equal(byId(commands, 'struct.axes.import').enabled, undefined)
})

test('正在绘制：绘制 / 编辑 / 删除禁用，原因是「先按 Esc」', () => {
  const { options } = setup({ viewport: { drawState: () => ({ mode: 'member' }) } })
  const commands = createAxesRibbonCommands(options)
  for (const id of ['struct.axes.line', 'struct.axes.polyline', 'struct.axes.arc', 'struct.axes.edit', 'struct.axes.delete']) {
    const command = byId(commands, id)
    assert.equal(command.enabled(), false, `${id} 应禁用`)
    assert.equal(
      command.disabledReason(),
      t('struct.axes.disabled.drawing'),
      `${id} 禁用原因`,
    )
  }
})

test('删除按钮不要求已选中轴线：AXD 自己支持「全部」', () => {
  const { options } = setup({ store: { document: { joints: [] }, selectedAxisIds: [] } })
  const commands = createAxesRibbonCommands(options)
  assert.equal(byId(commands, 'struct.axes.delete').enabled(), true)
  // 提示里写明「没有选中时可输入 全部」，不把 AXD 说成"必须先选"。
  assert.match(byId(commands, 'struct.axes.delete').hint, /全部/u)
})

test('submitCommand 返回失败（Promise）时把原因报出来；同步抛错也不拖垮功能区', async () => {
  const { options, reported } = setup({
    submitCommand: () => Promise.resolve({ ok: false, message: '轴线绘制失败：视口未就绪' }),
  })
  const commands = createAxesRibbonCommands(options)
  byId(commands, 'struct.axes.line').run()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(reported.length, 1)
  assert.equal(reported[0].message, '轴线绘制失败：视口未就绪')
  assert.equal(reported[0].tone, 'error')

  const throwing = setup({
    submitCommand: () => {
      throw new Error('provider exploded')
    },
  })
  createAxesRibbonCommands(throwing.options)
  byId(createAxesRibbonCommands(throwing.options), 'struct.axes.line').run()
  assert.equal(throwing.reported.length, 1)
  assert.match(throwing.reported[0].message, /provider exploded/u)
})
