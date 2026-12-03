/**
 * 结果视图窗口事件监听（P7.15）的单元测试。
 *
 * 钉住的决策点：
 *
 *  1. **只认已知视图**：`view` 必须是 `RESULT_VIEWS` 里的值；缺字段、非字符串、
 *     拼错的视图名一律忽略（不能落到某个"默认视图"）；
 *  2. **不抢反方向的事件**：别的插件派发 `{ component }`（本插件结果视图命令
 *     让底栏表格跟随）时，这里什么都不做；
 *  3. **dispose 摘监听**：重挂/卸载后同一个事件不会被两个监听处理；
 *  4. `setResultView` 抛错不影响事件循环。
 *
 * 用 Node 自带的 `EventTarget` + `CustomEvent`（与浏览器同形），不需要 DOM。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RESULT_VIEWS } from './loads.js'
import { RESULT_VIEW_EVENT, listenResultView, resultViewOf } from './result-view.js'

function createStore() {
  const views = []
  const calls = []
  return {
    views,
    calls,
    resetViewExtras(options) {
      calls.push({ method: 'resetViewExtras', options })
      return true
    },
    setResultView(view) {
      calls.push({ method: 'setResultView', view })
      views.push(view)
    },
  }
}

const dispatchView = (target, detail) => {
  target.dispatchEvent(new CustomEvent(RESULT_VIEW_EVENT, { detail }))
}

test('resultViewOf：只接受白名单里的字符串 view，畸形载荷返回 undefined', () => {
  assert.equal(resultViewOf({ view: 'deformation' }), 'deformation')
  for (const view of RESULT_VIEWS) assert.equal(resultViewOf({ view }), view)
  for (const value of [
    undefined,
    null,
    {},
    { view: 'bogus' },
    { view: '' },
    { view: 42 },
    { component: 'displacement' },
    'deformation',
  ]) {
    assert.equal(resultViewOf(value), undefined, `畸形载荷应忽略：${JSON.stringify(value)}`)
  }
})

test('listenResultView：合法 view → store.setResultView；未知/反方向事件忽略', () => {
  const target = new EventTarget()
  const store = createStore()
  const dispose = listenResultView({ store, targetWindow: target })

  dispatchView(target, { view: 'deformation' })
  assert.deepEqual(store.views, ['deformation'])

  // 反方向（结构插件自己的结果视图命令）：只带 component，不能把画布切走。
  dispatchView(target, { component: 'displacement', handled: false })
  // 未知视图：忽略，不落到默认。
  dispatchView(target, { view: 'not-a-view' })
  dispatchView(target, { view: 42 })
  dispatchView(target, undefined)
  assert.deepEqual(store.views, ['deformation'], '只有合法 view 才切视图')

  // 已知的其它视图也可以被请求（事件契约不限于 deformation）。
  dispatchView(target, { view: 'stress' })
  assert.deepEqual(store.views, ['deformation', 'stress'])

  dispose()
})

test('listenResultView（P360）：先 resetViewExtras({fitCamera:true}) 再 setResultView', () => {
  const target = new EventTarget()
  const store = createStore()
  const dispose = listenResultView({ store, targetWindow: target })

  dispatchView(target, { view: 'deformation' })
  assert.deepEqual(
    store.calls.map((call) => call.method),
    ['resetViewExtras', 'setResultView'],
    '顺序必须是先还原视图、再进入结果视图',
  )
  assert.deepEqual(store.calls[0].options, { fitCamera: true }, '还原时请求视口 fit all')
  assert.deepEqual(store.views, ['deformation'])

  // 畸形载荷不触发任何还原（否则一次坏事件就会把用户视图清掉）。
  store.calls.length = 0
  dispatchView(target, { view: 'not-a-view' })
  dispatchView(target, { component: 'displacement' })
  assert.deepEqual(store.calls, [], '未知视图不还原、不切视图')
  dispose()
})

test('listenResultView（P360）：旧 store 没有 resetViewExtras 时仍能切视图', () => {
  const target = new EventTarget()
  const views = []
  const dispose = listenResultView({
    store: {
      setResultView(view) {
        views.push(view)
      },
    },
    targetWindow: target,
  })
  assert.doesNotThrow(() => dispatchView(target, { view: 'deformation' }))
  assert.deepEqual(views, ['deformation'], '还原是增强，缺它不能挡住切视图')
  dispose()
})

test('listenResultView：dispose 摘监听且重复调用安全；重挂后只有一个监听', () => {
  const target = new EventTarget()
  const store = createStore()
  const dispose = listenResultView({ store, targetWindow: target })
  dispose()
  dispose()
  dispatchView(target, { view: 'deformation' })
  assert.deepEqual(store.views, [], 'dispose 之后不再处理事件')

  // 模拟插件重挂：新监听装上去，一个事件只处理一次。
  const disposeAgain = listenResultView({ store, targetWindow: target })
  dispatchView(target, { view: 'deformation' })
  assert.deepEqual(store.views, ['deformation'], '重挂不会重复处理同一个事件')
  disposeAgain()
})

test('listenResultView：setResultView 抛错不冒泡；缺 target/store 时返回安全 noop', () => {
  const target = new EventTarget()
  let calls = 0
  const dispose = listenResultView({
    store: {
      setResultView() {
        calls += 1
        throw new Error('viewport not mounted')
      },
    },
    targetWindow: target,
  })
  assert.doesNotThrow(() => dispatchView(target, { view: 'deformation' }))
  assert.equal(calls, 1)
  dispose()

  // 没有 window / store：返回 noop，调用方可以无脑 push 进 disposers。
  assert.equal(typeof listenResultView({}), 'function')
  assert.doesNotThrow(() => listenResultView({}).call(undefined))
  assert.equal(typeof listenResultView({ store: createStore(), targetWindow: null }), 'function')
  assert.equal(typeof listenResultView({ store: {}, targetWindow: target }), 'function')
})
