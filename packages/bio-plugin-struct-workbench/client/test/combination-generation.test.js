/**
 * 组合自动生成控制器测试（原荷载 Ribbon 命令的能力，现由组合定义对话框调用）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createCombinationGenerator,
  normalizeGenerators,
  readCombinationGenerators,
} from '../combination-generation.js'
import { click, collectElements, createStubDocument } from './dom-stub.js'

function createApi({ openDialog } = {}) {
  const notifications = []
  const statuses = []
  return {
    notifications,
    statuses,
    api: {
      ui: { prompt: async () => null },
      notify(message, kind = 'info') {
        notifications.push({ message, kind })
      },
      setStatus(text) {
        statuses.push(text)
      },
      ...(openDialog === undefined ? {} : { openDialog }),
    },
  }
}

function createStore() {
  return { state: {} }
}

function sourceWith(overrides = {}) {
  return { ...overrides }
}

test('normalizeGenerators：接受数组 / {generators} / {list} / 字符串项，坏条目丢弃', () => {
  assert.deepEqual(normalizeGenerators([{ id: 'a', label: 'A' }, 'b']), [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'b' },
  ])
  assert.deepEqual(normalizeGenerators({ generators: [{ id: 'x' }] }), [
    { id: 'x', label: 'x' },
  ])
  assert.deepEqual(normalizeGenerators({ list: ['y'] }), [{ id: 'y', label: 'y' }])
  // 有空条目就不算"空清单"；全坏才是 undefined。
  assert.deepEqual(normalizeGenerators([null, { id: '' }, 3]), undefined)
  assert.equal(normalizeGenerators(undefined), undefined)
  assert.equal(normalizeGenerators({}), undefined)
})

test('readCombinationGenerators：读第一个可用清单方法；抛错返回 undefined', async () => {
  assert.equal(await readCombinationGenerators({}), undefined)
  assert.deepEqual(
    await readCombinationGenerators({
      combinationGenerators() {
        return [{ id: 'gb50068-auto', label: 'GB 50068 自动组合' }]
      },
    }),
    [{ id: 'gb50068-auto', label: 'GB 50068 自动组合' }],
  )
  assert.equal(
    await readCombinationGenerators({
      combinationGenerators() {
        throw new Error('注册表不可用')
      },
    }),
    undefined,
  )
})

test('生成组合：宿主没有 generateCombinations 时明说缺什么', async () => {
  const { api, notifications } = createApi()
  const controller = createCombinationGenerator({ api, source: {}, store: createStore() })
  assert.equal(await controller.generate('gb50068-auto'), false)
  assert.match(notifications[0].message, /source\.generateCombinations/)
})

test('生成组合：没有生成器清单时退回 prompt，生成后报"已生成 N 个组合"', async () => {
  const { api, statuses } = createApi()
  const asked = []
  const generated = []
  const source = sourceWith({
    generateCombinations(generatorId) {
      generated.push(generatorId)
      return { added: [1, 2], skipped: [{}, {}], notes: ['按 GB 50068'] }
    },
    reload() {},
  })
  const controller = createCombinationGenerator({
    api,
    source,
    store: createStore(),
    prompt(message, initial) {
      asked.push({ message, initial })
      return ' gb50068-auto '
    },
  })
  assert.equal(await controller.generate(), true)
  assert.deepEqual(generated, ['gb50068-auto'], 'prompt 输入的空白要 trim')
  assert.equal(asked[0].initial, 'gb50068-auto')
  assert.match(statuses.at(-1), /已生成 2 个组合，跳过 2 个/)
})

test('生成组合：取消 prompt 时不发请求', async () => {
  const { api } = createApi()
  let calls = 0
  const controller = createCombinationGenerator({
    api,
    source: {
      generateCombinations() {
        calls += 1
        return { added: [] }
      },
    },
    store: createStore(),
    prompt: () => null,
  })
  assert.equal(await controller.generate(), false)
  assert.equal(calls, 0)
})

test('生成组合：有生成器清单时用非模态对话框下拉，确认后调用对应 id', async () => {
  const doc = createStubDocument()
  const dialogs = []
  const openDialog = (options) => {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('div')
    root.append(body, footer)
    const handle = {
      options,
      body,
      root,
      footer,
      close() {
        handle.closed = true
      },
    }
    dialogs.push(handle)
    return handle
  }
  const { api } = createApi({ openDialog })
  const generated = []
  const source = {
    combinationGenerators() {
      return [
        { id: 'gb50068-auto', label: 'GB 50068 自动组合' },
        { id: 'custom', label: '自定义组合' },
      ]
    },
    generateCombinations(generatorId) {
      generated.push(generatorId)
      return { added: [1], skipped: [] }
    },
    reload() {},
  }
  const controller = createCombinationGenerator({ api, source, store: createStore() })
  const pending = controller.generate()
  // 先 await 一次：`generate()` 先读生成器清单（async），对话框在微任务后才建。
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(dialogs.length, 1)
  assert.equal(dialogs[0].options.modal, false)
  const selects = collectElements(
    dialogs[0].body,
    (element) => element.tagName === 'SELECT',
  )
  assert.equal(selects.length, 1)
  selects[0].value = 'custom'
  // P155：动作按钮进 footer（与其它对话框一致），所以按整窗检索。
  const confirm = collectElements(
    dialogs[0].root,
    (element) => element.className.includes('bio-generate-combinations-confirm'),
  )[0]
  assert.ok(confirm !== undefined)
  click(confirm)
  assert.equal(await pending, true)
  assert.deepEqual(generated, ['custom'])
  assert.equal(dialogs[0].closed, true)
})

test('生成组合：服务端拒绝时原文显示', async () => {
  const { api, notifications } = createApi()
  const controller = createCombinationGenerator({
    api,
    source: {
      generateCombinations() {
        return { ok: false, error: { message: '文档里没有恒载工况，无法判定分项系数' } }
      },
    },
    store: createStore(),
    prompt: () => 'gb50068-auto',
  })
  assert.equal(await controller.generate(), false)
  assert.deepEqual(notifications, [
    { message: '文档里没有恒载工况，无法判定分项系数', kind: 'error' },
  ])
})

test('生成组合：抛错时原样显示异常消息', async () => {
  const { api, notifications } = createApi()
  const controller = createCombinationGenerator({
    api,
    source: {
      generateCombinations() {
        throw new Error('注册表里没有生成器 gb50068-auto')
      },
    },
    store: createStore(),
    prompt: () => 'gb50068-auto',
  })
  assert.equal(await controller.generate(), false)
  assert.deepEqual(notifications, [
    { message: '注册表里没有生成器 gb50068-auto', kind: 'error' },
  ])
})
