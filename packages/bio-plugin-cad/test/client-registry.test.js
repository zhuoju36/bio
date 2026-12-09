/**
 * CAD 客户端插件 → 应用工具注册表（P1）的接线测试。
 *
 * 钉三件事：
 *  1. `apply(api)` 把 **71 个** CAD 工具登记进 `api.tools`（不再只靠全局变量）；
 *  2. `window.__draftTools` 兼容层由注册表派生，内容与注册表一致；
 *  3. 卸载后工具注销、兼容层移除（换 profile = 整页重载，旧工具不能残留）。
 *
 * 用假视口 + 假 API：不启浏览器、不碰 DOM。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'

import { DRAWING } from './helpers.js'

/** 最小工具注册表替身：与 bio-ui 的 `ClientToolRegistry` 同形（只实现用到的方法）。 */
function fakeRegistry() {
  const tools = new Map()
  const history = []
  return {
    tools,
    history,
    register(descriptor) {
      if (tools.has(descriptor.name)) throw new Error(`工具重名：${descriptor.name}`)
      tools.set(descriptor.name, descriptor)
      history.push(descriptor.name)
      return () => {
        tools.delete(descriptor.name)
      }
    },
    list: () => [...tools.values()],
    functions: () =>
      [...tools.values()].map((descriptor) => ({
        name: descriptor.name,
        description: descriptor.description,
        parameters: { type: 'object', properties: {} },
      })),
    async call(name, args, options) {
      const descriptor = tools.get(name)
      if (descriptor === undefined) return { ok: false, error: `工具不存在：${name}` }
      return descriptor.handler(args ?? {}, options)
    },
  }
}

/** 假视口：与 tool-bridge 的测试夹具同形（editor / state / refresh / fit）。 */
function fakeViewport() {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  return {
    editor,
    refresh() {},
    fit() {},
    state() {
      return {
        tool: 'select',
        snapEnabled: true,
        orthoEnabled: false,
        gridEnabled: true,
        selected: editor.selection.size,
      }
    },
  }
}

/** 造一个只够 CAD 插件用的 facade。 */
function fakeApi(registry) {
  const panels = []
  return {
    tools: registry,
    params: new URLSearchParams(),
    registerPanel: (panel) => {
      panels.push(panel.id)
      return () => {}
    },
  }
}

test('CAD 插件：71 个工具全部登记进 api.tools，前 15 个名字与影响面不变', async () => {
  globalThis.window = {
    __draftViewportApi: fakeViewport(),
    addEventListener: () => {},
  }
  const { default: plugin } = await import('../client/index.js')
  const registry = fakeRegistry()
  plugin.apply(fakeApi(registry))

  assert.equal(registry.history.length, 71)
  assert.deepEqual(registry.history.slice(0, 15), [
    'cad.get_state',
    'cad.query_entities',
    'cad.select',
    'cad.move',
    'cad.copy',
    'cad.rotate',
    'cad.scale',
    'cad.mirror',
    'cad.delete',
    'cad.array_rect',
    'cad.array_polar',
    'cad.create_line',
    'cad.undo',
    'cad.redo',
    'cad.fit_view',
  ])
  for (const descriptor of registry.list()) {
    assert.equal(descriptor.namespace, 'cad')
    assert.equal(typeof descriptor.handler, 'function')
    assert.match(descriptor.name, /^cad\.[a-z_]+$/)
  }
  // 阶段 5 收尾的 enter/cancel 是 read（不写文档、不产生 undo），save 是 reversible。
  assert.equal(registry.list().filter((tool) => tool.impact === 'read').length, 13)
})

test('CAD 插件：__draftTools 兼容层由注册表派生，call 走同一条路径', async () => {
  globalThis.window = {
    __draftViewportApi: fakeViewport(),
    addEventListener: () => {},
  }
  const { default: plugin } = await import('../client/index.js')
  const registry = fakeRegistry()
  plugin.apply(fakeApi(registry))

  const legacy = globalThis.window.__draftTools
  assert.ok(legacy !== null && typeof legacy === 'object')
  assert.equal(legacy.list().length, 71)
  assert.equal(legacy.functions().length, 71)

  const outcome = await legacy.call('cad.get_state', {})
  assert.equal(outcome.ok, true, outcome.ok === false ? outcome.error : '')
  assert.equal(typeof outcome.value.entities, 'number')
  assert.equal(typeof outcome.value.version, 'number')
})

test('CAD 插件：卸载后工具注销、兼容层移除', async () => {
  globalThis.window = {
    __draftViewportApi: fakeViewport(),
    addEventListener: () => {},
  }
  const { default: plugin } = await import('../client/index.js')
  const registry = fakeRegistry()
  const dispose = plugin.apply(fakeApi(registry))
  assert.equal(registry.list().length, 71)

  dispose()
  assert.equal(registry.list().length, 0)
  assert.equal(globalThis.window.__draftTools, undefined)
})
