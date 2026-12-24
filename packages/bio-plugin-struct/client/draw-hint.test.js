/**
 * 点画提示路由的单元测试（node --test，无 DOM、无 three）。
 *
 * 视口依赖 three.js，Node 里实例化不了；所以路由收在 `draw-hint.js` 的纯函数里，
 * 这里用**记录型假提示条**断言真正会被用户看到的分工：
 *
 *  - 点画每一步只写**底部**建模提示条（`.bio-vhint`）：进入有起点提示、
 *    点第一下后是终点提示 + 长度；顶部提示条始终 idle（视图页回声的位置不变）。
 *  - 退出点画（mode → null）底部立即 idle；即使顶部成功回执还在 1.8s 内，
 *    也不能把底部停在上一条提示上。
 *  - 点画错误走底部 error + 同一个取消回调。
 *  - 成功回执显示期间（顶部 command）pointermove 不抢底部——保留上一条。
 *  - 见 `controls.test.js` 的先例：three 侧的接线用一条源码断言兜底，保证
 *    `viewport.js` 真的把 `.bio-vbottom` / `.bio-vhint` 用在上面，而不是只测
 *    一个没人调用的纯函数。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { DRAW_MODES, clickDraw, createDrawState, failDraw, moveDrawCursor, toggleDrawMode } from './draw.js'
import { syncDrawPrompt } from './draw-hint.js'

const CLIENTS = dirname(fileURLToPath(import.meta.url))

/** 与 `createPromptBar` 同形状的记录型假实例；`state` 供路由判断回执是否在屏。 */
class FakePrompt {
  constructor() {
    this.state = 'idle'
    this.calls = []
    this.last = null
  }

  idle() {
    this.state = 'idle'
    this.last = { kind: 'idle' }
    this.calls.push(['idle'])
    return this
  }

  command(message, extra) {
    this.state = 'command'
    this.last = { kind: 'command', message, extra }
    this.calls.push(['command', message, extra])
    return this
  }

  error(message, extra) {
    this.state = 'error'
    this.last = { kind: 'error', message, extra }
    this.calls.push(['error', message, extra])
    return this
  }
}

/** 与 draw.test.js 同形的吸附结果（网格点，屏幕坐标无关）。 */
const snapAt = (point) => ({ kind: 'grid', point, screen: [0, 0] })

/* ─────────────────────── 点画进入 / 中途 / 退出 ─────────────────────── */

test('进入点画：只写底部提示条（起点提示），顶部提示条保持 idle', () => {
  const top = new FakePrompt()
  const bottom = new FakePrompt()
  const { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)

  const routed = syncDrawPrompt({ state, top, bottom, noticeTimer: 0, cancel: () => {} })

  assert.equal(routed, 'command')
  assert.equal(bottom.state, 'command')
  assert.match(bottom.last.message, /起点/)
  assert.equal(top.state, 'idle', '点画提示不能占用顶部提示条')
  assert.deepEqual(top.calls, [], '顶部提示条一次都不该被调用')
})

test('点第一下后：底部提示条更新为终点 + 长度，顶部仍保持 idle', () => {
  const top = new FakePrompt()
  const bottom = new FakePrompt()
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  state = clickDraw(state, snapAt([0, 0, 0])).state
  state = moveDrawCursor(state, snapAt([3, 0, 4]))

  const routed = syncDrawPrompt({ state, top, bottom, noticeTimer: 0 })

  assert.equal(routed, 'command')
  assert.match(bottom.last.message, /终点/)
  assert.match(bottom.last.message, /点取/)
  assert.match(bottom.last.extra.hint, /5\.000 m/, '长度提示必须在底部行内更新')
  assert.deepEqual(top.calls, [])
})

test('退出点画：底部立即 idle——即使顶部成功回执还在 1.8s 内，也不能停在最后一条', () => {
  const top = new FakePrompt()
  const bottom = new FakePrompt()
  bottom.command('点取构件终点', { hint: '长度 5.000 m' })
  top.command('构件 #7 已创建', { cancel: () => {} })

  // noticeTimer 非 0 + 顶部 command = 成功回执还在屏上；退出仍然优先。
  const routed = syncDrawPrompt({
    state: createDrawState(),
    top,
    bottom,
    noticeTimer: 1800,
    cancel: () => {},
  })

  assert.equal(routed, 'idle')
  assert.equal(bottom.state, 'idle')
  assert.equal(bottom.last.kind, 'idle')
  assert.equal(top.state, 'command', '顶部回执不归点画退出管，仍显示到计时结束')
  assert.equal(top.calls.length, 1, '退出点画不该调用顶部提示条')
})

test('成功回执显示期间 pointermove 不抢底部：保留上一条提示', () => {
  const top = new FakePrompt()
  const bottom = new FakePrompt()
  const { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  top.command('节点 #2 已创建')

  const routed = syncDrawPrompt({ state, top, bottom, noticeTimer: 1800 })

  assert.equal(routed, 'skipped')
  assert.deepEqual(bottom.calls, [], '回执期间不该重写底部提示条')
})

test('点画错误：底部 error + 同一个取消回调', () => {
  const top = new FakePrompt()
  const bottom = new FakePrompt()
  const cancel = () => {}
  const { state } = toggleDrawMode(createDrawState(), DRAW_MODES.member)
  const failed = failDraw(state, '没有可用截面')

  const routed = syncDrawPrompt({ state: failed, top, bottom, noticeTimer: 0, cancel })

  assert.equal(routed, 'error')
  assert.equal(bottom.state, 'error')
  assert.equal(bottom.last.message, '没有可用截面')
  assert.equal(bottom.last.extra.cancel, cancel)
  assert.deepEqual(top.calls, [])
})

/* ─────────────────────────── 容错 / 缺省 ─────────────────────────── */

test('畸形 state：当成"没有点画"收起底部（不抛、不误写顶部）', () => {
  const top = new FakePrompt()
  const bottom = new FakePrompt()
  bottom.command('旧提示')

  assert.equal(syncDrawPrompt({ state: null, top, bottom }), 'idle')
  assert.equal(bottom.state, 'idle')
  assert.equal(syncDrawPrompt({ state: 'oops', top, bottom }), 'idle')
  assert.equal(syncDrawPrompt({ state: createDrawState(), top, bottom }), 'idle')
  assert.deepEqual(top.calls, [])
})

test('没有底部提示条实例：给出可操作错误（而不是静默把点画提示丢掉）', () => {
  assert.throws(() => syncDrawPrompt({ state: createDrawState() }), /bottom prompt/)
  assert.throws(() => syncDrawPrompt({ state: createDrawState(), bottom: {} }), /bottom prompt/)
})

/* ─────────────── 源码断言：视口真的把两个实例接上了 ─────────────── */

test('viewport.js：底部行含坐标读数、轴网开关、命令 HUD 与独立 .bio-vhint 实例', () => {
  const source = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')

  // 底部行：与坐标读数同一行、左右各留 12px、8px 间距、在画布之上但可穿透。
  assert.match(source, /className = 'bio-vbottom'/)
  assert.match(
    source,
    /position:absolute;left:12px;right:12px;bottom:12px;display:flex;/,
    '底部行必须贴在画布底边（与旧坐标读数同一位置）',
  )
  assert.match(source, /align-items:center;gap:8px;pointer-events:none;z-index:14;/)

  // 提示条宿主：占满右侧、可压缩、隐藏态由提示条自己切成 flex。
  assert.match(source, /className = 'bio-vhint'/)
  assert.match(source, /flex:1 1 auto;min-width:0;display:none;height:32px;/)
  assert.match(
    source,
    /const drawPromptBar = createPromptBar\(hintHost\)/,
    '必须为底部建独立实例（不能复用顶部 prompt）',
  )

  // 命令 HUD（.bio-vprompt）也放进底部行，与坐标读数、建模提示条同一行；
  // 它不再自己 absolute 贴在画布顶部。
  assert.match(source, /bottomRow\.append\(cursorReadout, axisToggle, promptBar, hintHost\)/)
  assert.doesNotMatch(source, /top:48px;height:32px;display:none;/)
  assert.match(source, /promptBar\.style\.cssText = 'flex:1 1 auto;min-width:0;display:none;height:32px;'/)

  // 坐标读数被放进底部行，且不再自己 absolute 定位；9ch 定宽仍在数值 span 上。
  assert.match(source, /wrapper\.append\(bottomRow\)/)
  assert.doesNotMatch(
    source,
    /cursorReadout\.style\.cssText =\s*'position:absolute;left:12px;bottom:12px/,
    '坐标读数的定位交给底部行，不再自己 absolute（否则不在同一行）',
  )
  assert.match(source, /cursorReadout\.style\.cssText =\s*'flex:0 0 auto;/)
  assert.match(source, /min-width:9ch;text-align:right;/)

  // 三维视图内的轴网显隐开关：与坐标读数同一底部行，读写 store.showAxes。
  assert.match(source, /className = 'bio-vaxes-toggle'/)
  assert.match(source, /bottomRow\.append\(cursorReadout, axisToggle, promptBar, hintHost\)/)
  assert.match(source, /axisToggle\.setAttribute\('aria-pressed'/)
  assert.match(source, /store\.setShowAxes\?\.\(next\)/)

  // 路由：点画两处落到 drawPromptBar，命令 HUD 仍是另一条通道。
  assert.match(
    source,
    /syncDrawPrompt\(\{\s*state: drawState,\s*top: prompt,\s*bottom: drawPromptBar,/,
  )
  const routing = source.slice(
    source.indexOf('const updateDrawPrompt'),
    source.indexOf('const renderDraw'),
  )
  assert.doesNotMatch(routing, /prompt\.(command|error)\(/, '点画提示不得再写顶部提示条')
  assert.match(routing, /drawPromptBar/, '点画提示必须落到独立实例')

  // 点画成功回执仍走 1.8s，但到点必须主动收起：node 模式（单击建节点、
  // 继续留在绘制态）再也没有"下一次 renderDraw 用点画提示覆盖回执"了。
  const notice = source.slice(
    source.indexOf('const notifyDraw'),
    source.indexOf('let deletingObjects'),
  )
  assert.match(notice, /prompt\.idle\(\)/, '回执计时器到点必须收起命令 HUD')
  assert.match(notice, /if \(drawState\.mode !== null\) renderDraw\(\)/, '仍留在绘制态时继续刷新底部提示')
})
