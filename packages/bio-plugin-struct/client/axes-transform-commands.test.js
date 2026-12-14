/**
 * Ribbon「轴网 · 变换」三条按钮的接线测试（node --test，无 DOM / 无 three）。
 *
 * 钉住：
 *  1. id / tab / group / order(27–29) / size / title / hint / icon；
 *  2. 点击分别把 `AXMOVE` / `AXROTATE` / `AXMIRROR` 送进命令坞；
 *  3. 命令层缺席 / 没有文档 / 正在绘制时置灰并给原因，不伪造命令；
 *  4. submitCommand 返回失败或同步抛错时把原文报出来。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AXES_TRANSFORM_RIBBON_ORDER, createAxesTransformRibbonCommands } from './axes-transform-commands.js'
import { t } from './i18n.js'

function setup(overrides = {}) {
  const submitted = []
  const reported = []
  const options = {
    store: { document: { joints: [] }, selectedAxisIds: [] },
    viewport: {
      drawState: () => ({ mode: null }),
      axisDrawState: () => ({ active: false }),
    },
    submitCommand: (text) => {
      submitted.push(text)
      return { ok: true }
    },
    commandAvailable: () => true,
    report: (message, tone) => {
      reported.push({ message, tone })
    },
    ...overrides,
  }
  return { options, submitted, reported }
}

const byId = (commands, id) => commands.find((command) => command.id === id)

test('「轴网 · 变换」：3 条按钮的 id/tab/group/order/标题/尺寸', () => {
  const { options } = setup()
  const commands = createAxesTransformRibbonCommands(options)
  assert.deepEqual(
    commands.map((command) => command.id),
    ['struct.axes.move', 'struct.axes.rotate', 'struct.axes.mirror'],
  )
  for (const command of commands) {
    assert.equal(command.tab, 'define', `${command.id} tab`)
    assert.equal(command.group, 'axes', `${command.id} group`)
    assert.equal(command.groupLabel(), t('struct.group.axes'), `${command.id} groupLabel`)
    assert.equal(command.size, 'small', `${command.id} size`)
    assert.equal(typeof command.icon, 'string')
    assert.ok(command.icon.includes('<svg'), `${command.id} icon 是 inline SVG`)
    assert.equal(typeof command.hint, 'string')
  }
  assert.deepEqual(
    commands.map((command) => command.order),
    [AXES_TRANSFORM_RIBBON_ORDER.move, AXES_TRANSFORM_RIBBON_ORDER.rotate, AXES_TRANSFORM_RIBBON_ORDER.mirror],
  )
  assert.deepEqual(
    [AXES_TRANSFORM_RIBBON_ORDER.move, AXES_TRANSFORM_RIBBON_ORDER.rotate, AXES_TRANSFORM_RIBBON_ORDER.mirror],
    [27, 28, 29],
    'order 紧接「删除轴网」(26)',
  )
  assert.equal(byId(commands, 'struct.axes.move').title(), t('struct.axes.move'))
  assert.equal(byId(commands, 'struct.axes.rotate').title(), t('struct.axes.rotate'))
  assert.equal(byId(commands, 'struct.axes.mirror').title(), t('struct.axes.mirror'))
})

test('点击分别提交 AXMOVE / AXROTATE / AXMIRROR', () => {
  const { options, submitted } = setup()
  const commands = createAxesTransformRibbonCommands(options)
  for (const command of commands) {
    assert.equal(command.enabled(), true, `${command.id} 应可用`)
    command.run()
  }
  assert.deepEqual(submitted, ['AXMOVE', 'AXROTATE', 'AXMIRROR'])
})

test('命令层缺席：三条按钮置灰并给原因，run 不伪造命令', () => {
  const { options, submitted, reported } = setup({ commandAvailable: () => false })
  const commands = createAxesTransformRibbonCommands(options)
  for (const command of commands) {
    assert.equal(command.enabled(), false, `${command.id} 应禁用`)
    assert.equal(command.disabledReason(), t('struct.axes.disabled.noCommandService'))
    command.run()
  }
  assert.deepEqual(submitted, [])
  assert.equal(reported.length, 3)
  assert.equal(reported[0].tone, 'error')
  assert.equal(reported[0].message, t('struct.axes.disabled.noCommandService'))
})

test('没有文档 → 禁用并提示先打开工作区', () => {
  const { options } = setup({ store: { document: null, selectedAxisIds: [] } })
  const commands = createAxesTransformRibbonCommands(options)
  for (const command of commands) {
    assert.equal(command.enabled(), false)
    assert.equal(command.disabledReason(), t('struct.axes.disabled.noDocument'))
  }
})

test('正在绘制（点画或轴线绘制）→ 禁用并提示先按 Esc', () => {
  for (const viewport of [
    { drawState: () => ({ mode: 'member' }), axisDrawState: () => ({ active: false }) },
    { drawState: () => ({ mode: null }), axisDrawState: () => ({ active: true }) },
  ]) {
    const { options } = setup({ viewport })
    const commands = createAxesTransformRibbonCommands(options)
    for (const command of commands) {
      assert.equal(command.enabled(), false)
      assert.equal(command.disabledReason(), t('struct.axes.disabled.drawing'))
    }
  }
})

test('submitCommand 失败 / 抛错都把原文报出来', async () => {
  const failing = setup({
    submitCommand: () => Promise.resolve({ ok: false, message: '先选择轴线' }),
  })
  const commands = createAxesTransformRibbonCommands(failing.options)
  byId(commands, 'struct.axes.move').run()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(failing.reported.length, 1)
  assert.equal(failing.reported[0].message, '先选择轴线')
  assert.equal(failing.reported[0].tone, 'error')

  const throwing = setup({
    submitCommand: () => {
      throw new Error('provider exploded')
    },
  })
  byId(createAxesTransformRibbonCommands(throwing.options), 'struct.axes.rotate').run()
  assert.equal(throwing.reported.length, 1)
  assert.match(throwing.reported[0].message, /provider exploded/)
})
