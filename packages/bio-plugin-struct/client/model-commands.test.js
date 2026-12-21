/**
 * 「建模」页点画命令 + 自动成面的**注册契约**。
 *
 * 支座不在其中：它是结点属性，编辑入口在「指定」页（见 assign-commands 测试）。
 *
 * 锁的是用户能看到的：按钮 id 与骨架占位一致、绘制态由 checked() 画勾选槽
 * （标题始终是工具名，不因勾选变宽/截断）、再次点击同一命令退出、视口未挂载/
 * 文档未载入时把原因说出来（不是静默无反应）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DRAW_MODES, createDrawState, toggleDrawMode } from './draw.js'
import { translate } from './i18n.js'
import {
  MODEL_ICONS,
  MODEL_TAB,
  createModelCommandRegistrar,
  createModelCommands,
} from './model-commands.js'

/** 视口替身：绘制态就是 `draw.js` 的状态机（与视口里同一份）。 */
function createFakeViewport() {
  let state = createDrawState()
  const calls = []
  let autoSurfaceResult = { changed: true, message: '' }
  let autoSurfaceCalls = 0
  return {
    state: () => state,
    calls,
    drawState: () => state,
    autoSurface() {
      autoSurfaceCalls += 1
      return autoSurfaceResult
    },
    autoSurfaceCalls: () => autoSurfaceCalls,
    setAutoSurfaceResult(result) {
      autoSurfaceResult = result
    },
    toggleDraw(mode) {
      calls.push(mode)
      const result = toggleDrawMode(state, mode)
      if (!result.changed) {
        return { changed: false, active: false, message: `未知模式 ${mode}` }
      }
      state = result.state
      return {
        changed: true,
        active: state.mode !== null,
        message: state.mode === null ? '已退出绘制态' : '点取起点',
      }
    },
    setMode(mode) {
      state = toggleDrawMode(createDrawState(), mode).state
    },
  }
}

test('七条命令：id / 选项卡 / 分组 / 图标与骨架占位同形', () => {
  const viewport = createFakeViewport()
  const commands = createModelCommands({ viewport })
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'struct.model.member',
      'struct.model.cable',
      'struct.model.surface-triangle',
      'struct.model.surface-quad',
      'struct.model.surface-auto',
      'struct.model.node',
      'struct.model.link',
    ],
  )
  const expectedTabs = ['frames', 'frames', 'surfaces', 'surfaces', 'surfaces', 'nodes', 'links']
  for (const [index, command] of commands.entries()) {
    assert.equal(command.tab, expectedTabs[index])
    assert.equal(command.size, 'large')
    assert.match(command.icon, /^<svg /)
  }
  // 标题是函数：注册器每次 refresh 都现读绘制态。
  assert.equal(commands[0].title(), '框架')
  assert.equal(commands[1].title(), '索')
  assert.equal(commands[2].title(), '三角形面')
  assert.equal(commands[3].title(), '四边形面')
  assert.equal(commands[4].title(), '自动成面')
  assert.equal(commands[5].title(), '节点')
  assert.equal(commands[6].title(), '连接')
  assert.equal(MODEL_ICONS.node.includes('<circle'), true)
  assert.equal(MODEL_ICONS.link.includes('<path'), true)
  assert.equal(MODEL_ICONS.surfaceAuto.includes('<path'), true)
})

test('「连接」命令：在连接页「绘制」组', () => {
  const commands = createModelCommands({ viewport: createFakeViewport() })
  const link = commands.find((command) => command.id === 'struct.model.link')
  assert.equal(link.tab, 'links')
  assert.equal(link.group, 'draw')
  assert.equal(link.groupLabel(), translate('zh-CN', 'struct.group.draw'))
  assert.equal(link.size, 'large')
})

test('面构件组：三角形面 / 四边形面 / 自动成面同组，order 连续', () => {
  const commands = createModelCommands({ viewport: createFakeViewport() })
  const triangle = commands.find((command) => command.id === 'struct.model.surface-triangle')
  const quad = commands.find((command) => command.id === 'struct.model.surface-quad')
  const auto = commands.find((command) => command.id === 'struct.model.surface-auto')
  assert.equal(triangle.tab, 'surfaces')
  assert.equal(triangle.group, 'draw')
  assert.equal(triangle.groupLabel(), translate('zh-CN', 'struct.group.draw'))
  assert.equal(triangle.title(), '三角形面')
  assert.equal(quad.group, 'draw')
  assert.equal(quad.title(), '四边形面')
  assert.equal(auto.group, 'draw')
  assert.equal(auto.title(), '自动成面')
  assert.equal(triangle.order + 1, quad.order)
  assert.equal(quad.order + 1, auto.order)
})

test('点击「连接」进入绘制态 → 勾选槽 checked()=true，标题仍是纯工具名；再点退出', () => {
  const viewport = createFakeViewport()
  const link = createModelCommands({ viewport }).find(
    (command) => command.id === 'struct.model.link',
  )
  link.run()
  assert.deepEqual(viewport.calls, [DRAW_MODES.link])
  assert.equal(link.title(), '连接', '标题不得带 ✓（会改变按钮宽度）')
  assert.equal(link.checked(), true)
  link.run()
  assert.equal(link.title(), '连接')
  assert.equal(link.checked(), false)
})

test('点击「构件」进入绘制态 → checked()=true（标题不再变「绘制中」）；再点退出', () => {
  const viewport = createFakeViewport()
  const [member] = createModelCommands({ viewport })
  assert.equal(member.title(), '框架')
  assert.equal(member.checked(), false)

  member.run()
  assert.deepEqual(viewport.calls, [DRAW_MODES.member])
  assert.equal(member.title(), '框架', '绘制态不靠改标题表达，否则大按钮会截断/重注册')
  assert.equal(member.checked(), true)

  member.run()
  assert.deepEqual(viewport.calls, [DRAW_MODES.member, DRAW_MODES.member])
  assert.equal(member.title(), '框架')
  assert.equal(member.checked(), false)
})

test('切换工具：同一时刻只有一个命令的 checked() 为 true，标题都不变', () => {
  const viewport = createFakeViewport()
  const [member, , , , , node] = createModelCommands({ viewport })
  member.run()
  assert.equal(member.checked(), true)
  node.run()
  assert.equal(node.checked(), true)
  assert.equal(member.checked(), false, '同一时刻只有一个绘制态')
  assert.equal(node.title(), '节点')
  assert.equal(member.title(), '框架')
})

test('自动成面：一次性动作不进入绘制态；无候选原因交给提示条', () => {
  const reported = []
  const viewport = createFakeViewport()
  const commands = createModelCommands({ viewport, report: (message) => reported.push(message) })
  const auto = commands.find((command) => command.id === 'struct.model.surface-auto')
  assert.equal(auto.checked, undefined, '自动成面不是绘制态，不声明 checked()')
  assert.equal(auto.run(), '')
  assert.equal(viewport.autoSurfaceCalls(), 1)
  assert.deepEqual(reported, [])
  viewport.setAutoSurfaceResult({ changed: false, message: '所选框架构件未围成三角形或四边形环' })
  assert.equal(auto.run(), '所选框架构件未围成三角形或四边形环')
  assert.equal(viewport.autoSurfaceCalls(), 2)
  assert.deepEqual(reported, ['所选框架构件未围成三角形或四边形环'])
})

test('视口未挂载 / 切换失败：把原因交给提示条（不静默）', () => {
  const reported = []
  const viewport = {
    drawState: () => createDrawState(),
    toggleDraw: () => ({ changed: false, active: false, message: '视口尚未挂载，无法开始绘制' }),
  }
  const [member] = createModelCommands({ viewport, report: (message) => reported.push(message) })
  const result = member.run()
  assert.equal(result, '视口尚未挂载，无法开始绘制')
  assert.deepEqual(reported, ['视口尚未挂载，无法开始绘制'])
})

test('进入绘制态不调用 report（提示条由视口维护下一步指引）', () => {
  const reported = []
  const viewport = createFakeViewport()
  const [member] = createModelCommands({ viewport, report: (message) => reported.push(message) })
  member.run()
  assert.deepEqual(reported, [])
})

test('注册器：注册七条命令；绘制态变化只 refresh（不重注册），同 id 占位只告警一次', () => {
  const viewport = createFakeViewport()
  const registered = new Map()
  const warns = []
  const refreshes = []
  let seq = 0
  const api = {
    shell: {
      ribbon: {
        refresh() {
          refreshes.push('refresh')
        },
      },
    },
    registerRibbonCommand(command) {
      if (registered.has(command.id)) throw new Error(`功能区命令 id 重复：${command.id}`)
      const entry = { command, seq: (seq += 1) }
      registered.set(command.id, entry)
      return () => {
        if (registered.get(command.id) === entry) registered.delete(command.id)
      }
    },
  }
  const registrar = createModelCommandRegistrar({
    api,
    viewport,
    warn: (message) => warns.push(message),
  })
  registrar.sync()
  assert.deepEqual([...registered.keys()], [
    'struct.model.member',
    'struct.model.cable',
    'struct.model.surface-triangle',
    'struct.model.surface-quad',
    'struct.model.surface-auto',
    'struct.model.node',
    'struct.model.link',
  ])
  const firstSeq = registered.get('struct.model.member').seq

  // 绘制态变化后 sync：标题不变（仍是「构件」），只让功能区就地换勾选槽。
  viewport.setMode(DRAW_MODES.member)
  registrar.sync()
  assert.equal(registered.get('struct.model.member').seq, firstSeq, '勾选态变化不能重注册按钮')
  assert.equal(registered.get('struct.model.member').command.title(), '框架')
  assert.equal(registered.get('struct.model.member').command.checked(), true)
  assert.equal(refreshes.length, 1, '勾选态变化应调用一次 ribbon.refresh()')

  // 勾选态没变时 sync 既不再重注册、也不重复 refresh。
  const stableSeq = registered.get('struct.model.node').seq
  registrar.sync()
  assert.equal(registered.get('struct.model.node').seq, stableSeq)
  assert.equal(refreshes.length, 1)

  registrar.dispose()
  assert.equal(registered.size, 0)
})

test('注册器：同 id 骨架占位挡住时告警一次，其它命令照常注册', () => {
  const viewport = createFakeViewport()
  const registered = new Map()
  const warns = []
  const api = {
    registerRibbonCommand(command) {
      // 模拟主分支尚未删除占位：`struct.model.*` 全部已被占。
      if (command.id.startsWith('struct.model.')) {
        throw new Error(`功能区命令 id 重复：${command.id}`)
      }
      registered.set(command.id, command)
      return () => registered.delete(command.id)
    },
  }
  const registrar = createModelCommandRegistrar({ api, viewport, warn: (message) => warns.push(message) })
  registrar.sync()
  registrar.sync()
  assert.equal(registered.size, 0)
  assert.equal(warns.length, 1, '每个失败只告警一次，不刷屏')
  assert.match(warns[0], /骨架占位/)
})
