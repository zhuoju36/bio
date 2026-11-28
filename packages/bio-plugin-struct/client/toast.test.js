/**
 * 顶部居中 toast 的单元测试（node --test，DOM 替身，无浏览器）。
 *
 * 这里钉住的是**用户能看到的行为与契约**：
 *
 *  - show → 保持 3600ms → 淡出（opacity 0）→ 再过 250ms → 隐藏；
 *  - tone 写到 dataset：info / warn / error，未知值回落 info；
 *  - 连续 show 重置计时并替换文本（不排队、不叠加）；
 *  - 空串 / 非字符串忽略，且不打断正在显示的旧消息；
 *  - destroy 清计时、清 DOM，之后所有方法都是安全空操作；
 *  - `visible` 在淡出过程中仍为 true，隐藏后为 false；
 *  - 结果命令的反馈路由：toast 接住就不重复 notify。
 *
 * DOM 替身只实现本模块用到的 API（textContent / style / dataset / offsetWidth）：
 * 模块若用了没实现的 API，测试会以 TypeError 失败，而不是在浏览器里才崩。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  TOAST_FADE_MS,
  TOAST_HOLD_MS,
  createResultToast,
  createToast,
  normalizeTone,
} from './toast.js'

/* ────────────────────────────── 替身 ────────────────────────────── */

/** 只记录属性写入的 host：位置/外观由视口负责，模块只碰这几个字段。 */
function makeHost() {
  return {
    textContent: '',
    style: {},
    dataset: {},
    // 浏览器里读 offsetWidth 会强制布局；替身返回 0 即可。
    offsetWidth: 0,
  }
}

/**
 * 假计时器：`advance(ms)` 按到期时间顺序执行回调，可断言 hold/fade 的顺序与
 * clearTimeout 次数。`log` 记录 `set:<delay>` / `clear:<id>`。
 */
class FakeTimers {
  constructor() {
    this.now = 0
    this.nextId = 1
    this.jobs = new Map()
    this.log = []
  }

  setTimeout(callback, delay) {
    const id = this.nextId++
    this.jobs.set(id, { id, at: this.now + delay, callback })
    this.log.push(`set:${delay}`)
    return id
  }

  clearTimeout(id) {
    this.log.push(`clear:${id}`)
    this.jobs.delete(id)
  }

  /** 推进时间：按到期顺序执行；同一时刻按插入顺序。 */
  advance(ms) {
    const target = this.now + ms
    for (;;) {
      let next = null
      for (const job of this.jobs.values()) {
        if (job.at > target) continue
        if (next === null || job.at < next.at) next = job
      }
      if (next === null) break
      this.jobs.delete(next.id)
      this.now = next.at
      next.callback()
    }
    this.now = target
  }

  pending() {
    return this.jobs.size
  }
}

function mountToast(options = {}) {
  const host = makeHost()
  const timers = new FakeTimers()
  const toast = createToast(host, { timers, ...options })
  return { host, timers, toast }
}

const setCalls = (timers) => timers.log.filter((entry) => entry.startsWith('set:'))
const clearCalls = (timers) => timers.log.filter((entry) => entry.startsWith('clear:'))

/* ────────────────────────────── 参数 / 初始态 ────────────────────────────── */

test('createToast：没有合法容器直接给出可操作错误', () => {
  assert.throws(() => createToast(null), /\.bio-vtoast/)
  assert.throws(() => createToast({}), /\.bio-vtoast/)
})

test('createToast：创建即隐藏（display:none / opacity 0 / data-state=idle / visible=false）', () => {
  const { host, toast } = mountToast()
  assert.equal(host.style.display, 'none')
  assert.equal(host.style.opacity, '0')
  assert.equal(host.dataset.state, 'idle')
  assert.equal(host.textContent, '')
  assert.equal(toast.visible, false)
})

/* ────────────────────────────── 时序 ────────────────────────────── */

test('show→hold→fade→hide：3600ms 后淡出，再 250ms 后隐藏（顺序与次数固定）', () => {
  const { host, timers, toast } = mountToast()
  const shown = toast.show('结果视图：弯矩 M_z')

  assert.equal(shown, true)
  assert.equal(host.textContent, '结果视图：弯矩 M_z')
  assert.equal(host.style.display, 'block', 'show 后必须立即可见')
  assert.equal(host.style.opacity, '1')
  assert.equal(host.dataset.state, 'shown')
  assert.equal(toast.visible, true)
  assert.equal(TOAST_HOLD_MS, 3600)
  assert.equal(TOAST_FADE_MS, 250)
  assert.deepEqual(setCalls(timers), ['set:3600'], 'show 只应排一个 hold 计时器')

  // 还差 1ms：仍在保持阶段。
  timers.advance(3599)
  assert.equal(host.style.opacity, '1')
  assert.equal(host.style.display, 'block')
  assert.equal(toast.visible, true)
  assert.equal(timers.pending(), 1)

  // 到 hold：开始淡出（只改 opacity，DOM 还在），并排 fade 计时器。
  timers.advance(1)
  assert.equal(host.style.opacity, '0', 'hold 到期后开始淡出')
  assert.equal(host.dataset.state, 'fading')
  assert.equal(host.style.display, 'block', '淡出过程中 DOM 不能先收起，否则看不到过渡')
  assert.equal(toast.visible, true, '淡出过程中仍算可见')
  assert.deepEqual(setCalls(timers), ['set:3600', 'set:250'], 'hold 之后再排 fade')
  assert.equal(timers.pending(), 1)

  // 还差 1ms：仍在淡出。
  timers.advance(249)
  assert.equal(host.style.display, 'block')

  // 到 fade：最终隐藏。
  timers.advance(1)
  assert.equal(host.style.display, 'none')
  assert.equal(host.style.opacity, '0')
  assert.equal(host.dataset.state, 'idle')
  assert.equal(toast.visible, false)
  assert.equal(timers.pending(), 0, '隐藏后不应留下计时器')
})

test('连续 show：撤掉上一轮计时、替换文本、从新消息重新计时（不叠加、不排队）', () => {
  const { host, timers, toast } = mountToast()
  toast.show('第一条')
  timers.advance(600)
  assert.equal(setCalls(timers).length, 1)

  // 600ms 时换成第二条：hold 计时器必须被清掉并重排。
  assert.equal(toast.show('第二条'), true)
  assert.equal(host.textContent, '第二条')
  assert.equal(host.style.opacity, '1')
  assert.equal(host.dataset.state, 'shown')
  assert.equal(clearCalls(timers).length, 1, '上一轮 hold 必须被清掉')
  assert.equal(timers.pending(), 1, '同一时刻只能有一个计时器')

  // 第一条本应在 t=3600 淡出；现在从第二条起算，t=3600 时仍可见。
  timers.advance(600)
  assert.equal(host.style.opacity, '1')
  assert.equal(toast.visible, true)

  // t=4200（第二条的 3600ms）才开始淡出；t=4450 隐藏。
  timers.advance(3000)
  assert.equal(host.style.opacity, '0')
  assert.equal(host.dataset.state, 'fading')
  timers.advance(250)
  assert.equal(host.style.display, 'none')
  assert.equal(toast.visible, false)
  assert.equal(clearCalls(timers).length, 1, '正常走完 hold 后再 show 不需要清已经触发的计时器')
})

test('淡出中再次 show：回到 opacity 1 并重新 hold（不把下一轮淡出提前）', () => {
  const { host, timers, toast } = mountToast({ holdMs: 500, fadeMs: 200 })
  toast.show('旧消息')
  timers.advance(500)
  assert.equal(host.dataset.state, 'fading')

  toast.show('新消息')
  assert.equal(host.textContent, '新消息')
  assert.equal(host.style.opacity, '1')
  assert.equal(host.dataset.state, 'shown')
  assert.equal(clearCalls(timers).length, 1, '淡出计时器也要被清掉')
  assert.equal(timers.pending(), 1)

  timers.advance(499)
  assert.equal(host.style.opacity, '1')
  timers.advance(1)
  assert.equal(host.style.opacity, '0')
  timers.advance(200)
  assert.equal(host.style.display, 'none')
})

/* ────────────────────────────── 空消息 / 生命周期 ────────────────────────────── */

test('空串 / 非字符串消息忽略，且不打断正在显示的旧消息', () => {
  const { host, timers, toast } = mountToast()
  toast.show('正在显示')

  for (const bad of ['', '   ', null, undefined, 42, {}, []]) {
    assert.equal(toast.show(bad), false, `坏消息 ${JSON.stringify(bad)} 必须被忽略`)
  }
  assert.equal(host.textContent, '正在显示', '坏消息不能顶掉旧文本')
  assert.equal(host.style.opacity, '1')
  assert.equal(timers.pending(), 1, '坏消息不能重置计时器')

  // 旧消息仍按原 hold 正常结束。
  timers.advance(3600)
  timers.advance(250)
  assert.equal(host.style.display, 'none')
})

test('hide：立即收起（不淡出）并清计时', () => {
  const { host, timers, toast } = mountToast()
  toast.show('马上收起')
  toast.hide()

  assert.equal(host.style.display, 'none')
  assert.equal(host.style.opacity, '0')
  assert.equal(host.dataset.state, 'idle')
  assert.equal(toast.visible, false)
  assert.equal(timers.pending(), 0)
  timers.advance(5000)
  assert.equal(toast.visible, false)
})

test('destroy：清计时、清 DOM；销毁后所有方法都是安全空操作', () => {
  const { host, timers, toast } = mountToast()
  toast.show('将被销毁')
  assert.equal(timers.pending(), 1)

  toast.destroy()
  assert.equal(timers.pending(), 0, 'destroy 必须清掉排队中的计时器')
  assert.equal(host.textContent, '', 'destroy 必须清 DOM')
  assert.equal(host.style.display, 'none')
  assert.equal(host.style.opacity, '0')
  assert.equal(host.dataset.state, 'idle')
  assert.equal(toast.visible, false)

  // 销毁后再调用：不抛、不重建内容。
  assert.equal(toast.show('再显示'), false)
  toast.hide()
  toast.destroy()
  assert.equal(host.textContent, '')
  assert.equal(host.style.display, 'none')
  assert.deepEqual(setCalls(timers), ['set:3600'], '销毁后不能再排计时器')
})

test('visible：show 后 true，淡出中仍 true，隐藏后 false；hide 立刻 false', () => {
  const { timers, toast } = mountToast()
  assert.equal(toast.visible, false)
  toast.show('状态')
  assert.equal(toast.visible, true)
  timers.advance(3600)
  assert.equal(toast.visible, true, '淡出过程中用户仍看得到')
  timers.advance(250)
  assert.equal(toast.visible, false)
  toast.show('再来')
  timers.advance(100)
  toast.hide()
  assert.equal(toast.visible, false)
})

test('timers 可省略（默认走全局 setTimeout/clearTimeout）', () => {
  const host = makeHost()
  // holdMs 设 1ms，让全局 timer 很快结束；这里只证明不注入 timer 也能工作。
  const toast = createToast(host, { holdMs: 1, fadeMs: 1 })
  assert.equal(toast.show('默认计时'), true)
  assert.equal(host.style.display, 'block')
  toast.destroy()
  assert.equal(host.style.display, 'none')
})

/* ────────────────────────────── 严重程度（tone） ────────────────────────────── */

test('tone：show 默认 info，warn / error 原样写进 dataset；未知值回落 info', () => {
  const { host, toast } = mountToast()
  toast.show('普通回执')
  assert.equal(host.dataset.tone, 'info')
  toast.show('降级提示', 'warn')
  assert.equal(host.dataset.tone, 'warn')
  toast.show('失败', 'error')
  assert.equal(host.dataset.tone, 'error')
  for (const bad of ['fatal', '', null, undefined, 42, {}]) {
    toast.show('坏 tone', bad)
    assert.equal(host.dataset.tone, 'info', `未知 tone ${JSON.stringify(bad)} 必须回落 info`)
  }
  assert.equal(normalizeTone('warn'), 'warn')
  assert.equal(normalizeTone('error'), 'error')
  assert.equal(normalizeTone('info'), 'info')
  assert.equal(normalizeTone('nope'), 'info')
})

test('tone：换消息同时换 tone，颜色不残留在上一条', () => {
  const { host, toast } = mountToast()
  toast.show('成功', 'info')
  toast.show('失败', 'error')
  assert.equal(host.dataset.tone, 'error')
  toast.show('又成功')
  assert.equal(host.dataset.tone, 'info')
})

/* ────────────────────────────── 结果命令路由 ────────────────────────────── */

test('createResultToast：toast 接住时只走 toast，不再调平台通知', () => {
  const calls = []
  const report = createResultToast({
    toast: (message, tone) => {
      calls.push(`toast:${tone}:${message}`)
      // 模拟"视口没挂载"：只有这一条返回 false，触发 notify 兜底。
      return message !== '没有视口'
    },
    notify: (message, tone) => calls.push(`notify:${tone}:${message}`),
  })
  assert.equal(report('结果视图：弯矩 M_z'), true)
  assert.deepEqual(calls, ['toast:info:结果视图：弯矩 M_z'])
  // 显式 tone 原样传到两条通道；非法 tone 归一成 info。
  assert.equal(report('暂无结果', 'warn'), true)
  assert.equal(report('没有视口', 'error'), false)
  assert.equal(report('坏 tone', 'fatal'), true)
  assert.deepEqual(calls, [
    'toast:info:结果视图：弯矩 M_z',
    'toast:warn:暂无结果',
    'toast:error:没有视口',
    'notify:error:没有视口',
    'toast:info:坏 tone',
  ])
})

test('createResultToast：没有视口（toast 返回 false）时退回平台通知，且只报一次', () => {
  const calls = []
  const report = createResultToast({
    toast: (message) => {
      calls.push(`toast:${message}`)
      return false
    },
    notify: (message) => calls.push(`notify:${message}`),
  })
  assert.equal(report('第 1 阶振型：f = 3.21 Hz'), false)
  assert.deepEqual(calls, ['toast:第 1 阶振型：f = 3.21 Hz', 'notify:第 1 阶振型：f = 3.21 Hz'])
})

test('createResultToast：没有 notify 也不会抛错（平台能力可选）', () => {
  const report = createResultToast({ toast: () => false })
  assert.doesNotThrow(() => report('没有通知通道'))
  assert.equal(report('没有通知通道'), false)
})

test('createResultToast：没有合法的 toast 通道直接给出可操作错误', () => {
  assert.throws(() => createResultToast({}), /viewportCommands\.toast/)
  assert.throws(() => createResultToast(), /viewportCommands\.toast/)
})
