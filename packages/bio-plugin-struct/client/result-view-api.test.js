/**
 * 结果视图切换 API 的单测（P331）。
 *
 * 钉住：
 *  1. `open` 只认已注册 provider；成功时先选 provider 再切 `resultColor`，
 *     失败时不改任何状态（不出现"视图切了但没有数据源"）；
 *  2. `list` 返回纯数据摘要（label 现求值、缺字段归一化）；
 *  3. facade 挂载/卸载只动自己那个键，重复卸载安全。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  STRUCT_RESULT_VIEW_API_KEY,
  createStructResultViewApi,
  installStructResultViewApi,
} from './result-view-api.js'

const PROVIDERS = [
  { id: 'concrete.dc', label: '混凝土 D/C', group: '混凝土', unit: 'D/C', order: 50 },
  {
    id: 'steel-utilization',
    label: () => '钢结构 D/C 利用率',
    order: 40,
  },
]

function fakeStore() {
  return {
    calls: [],
    resultColorProviderId: null,
    resultView: 'none',
    setResultColorProvider(id) {
      this.calls.push(['provider', id])
      this.resultColorProviderId = id
      return true
    },
    setResultView(view) {
      this.calls.push(['view', view])
      this.resultView = view
    },
  }
}

function fakeProviders() {
  const map = new Map(PROVIDERS.map((provider) => [provider.id, provider]))
  return {
    get: (id) => map.get(id) ?? null,
    list: () => [...map.values()],
  }
}

test('open：已注册 provider 先选后切，返回 true', () => {
  const store = fakeStore()
  const api = createStructResultViewApi({ store, providers: fakeProviders() })
  assert.equal(api.open('steel-utilization'), true)
  assert.deepEqual(store.calls, [
    ['provider', 'steel-utilization'],
    ['view', 'resultColor'],
  ])
  assert.equal(store.resultColorProviderId, 'steel-utilization')
  assert.equal(store.resultView, 'resultColor')
})

test('open：未注册 / 坏参数 / 没有 store 能力 → false 且不改状态', () => {
  const store = fakeStore()
  const api = createStructResultViewApi({ store, providers: fakeProviders() })
  for (const id of ['', 'not-registered', null, undefined, 42, {}]) {
    assert.equal(api.open(id), false)
  }
  assert.deepEqual(store.calls, [])
  assert.equal(store.resultView, 'none')

  const noMethods = createStructResultViewApi({
    store: {},
    providers: fakeProviders(),
  })
  assert.equal(noMethods.open('steel-utilization'), false)
})

test('open：store 抛异常按失败处理（专业插件据此回退对话框）', () => {
  const calls = []
  const api = createStructResultViewApi({
    store: {
      setResultColorProvider() {
        throw new Error('boom')
      },
      setResultView() {
        calls.push('view')
      },
    },
    providers: fakeProviders(),
  })
  assert.equal(api.open('steel-utilization'), false)
  assert.deepEqual(calls, [])
})

test('list：按注册表顺序给纯数据摘要，函数 label 现取', () => {
  const api = createStructResultViewApi({
    store: fakeStore(),
    providers: fakeProviders(),
  })
  assert.deepEqual(api.list(), [
    { id: 'concrete.dc', label: '混凝土 D/C', group: '混凝土', unit: 'D/C' },
    { id: 'steel-utilization', label: '钢结构 D/C 利用率', group: null, unit: null },
  ])
  // 返回的是新对象，调用方改它不会污染注册表。
  const first = api.list()[0]
  first.label = 'changed'
  assert.equal(api.list()[0].label, '混凝土 D/C')
})

test('install：挂到 facade，卸载只删自己那个键', () => {
  const api = {}
  const viewApi = createStructResultViewApi({
    store: fakeStore(),
    providers: fakeProviders(),
  })
  const dispose = installStructResultViewApi(api, viewApi)
  assert.equal(api[STRUCT_RESULT_VIEW_API_KEY], viewApi)
  dispose()
  assert.equal(STRUCT_RESULT_VIEW_API_KEY in api, false)
  // 幂等：已经删掉后再调用也不抛。
  dispose()

  // 同键被新实例替换后，旧注销函数不能把新实例删掉。
  const oldApi = createStructResultViewApi({
    store: fakeStore(),
    providers: fakeProviders(),
  })
  const newApi = createStructResultViewApi({
    store: fakeStore(),
    providers: fakeProviders(),
  })
  const oldDispose = installStructResultViewApi(api, oldApi)
  installStructResultViewApi(api, newApi)
  oldDispose()
  assert.equal(api[STRUCT_RESULT_VIEW_API_KEY], newApi)
})

test('ready：provider 对当前上下文给出非空数据才为 true，坏 store/抛错为 false', () => {
  const store = {
    resultColorContext: () => ({ documentGuid: 'doc', inputHash: 'h' }),
  }
  let value = null
  const providers = {
    get: (id) => (id === 'steel-utilization' ? { id: 'steel-utilization', label: 'x', get: () => value } : null),
    list: () => [],
  }
  const api = createStructResultViewApi({ store, providers })
  assert.equal(api.ready('steel-utilization'), false, 'null = 未就绪')
  value = { values: new Map() }
  assert.equal(api.ready('steel-utilization'), true)
  assert.equal(api.ready(''), false)
  assert.equal(api.ready('missing'), false)
  assert.equal(api.ready(42), false)

  const noContext = createStructResultViewApi({
    store: {},
    providers: { get: () => ({ id: 'x', label: 'x', get: () => ({}) }), list: () => [] },
  })
  assert.equal(noContext.ready('x'), false, '没有 resultColorContext 时不能猜')
  const throwing = createStructResultViewApi({
    store: {
      resultColorContext() {
        throw new Error('boom')
      },
    },
    providers: { get: () => ({ id: 'x', label: 'x', get: () => ({}) }), list: () => [] },
  })
  assert.equal(throwing.ready('x'), false)
})
