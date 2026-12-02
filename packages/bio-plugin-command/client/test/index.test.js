/**
 * 薄插件客户端接线测试。
 *
 * 不启浏览器、不依赖 `bio-ui`：用最小 DOM 替身 + 命令服务替身，钉住
 *  - 只有存在 dock provider 时才注册标签（无 provider 不留空 tab）；
 *  - provider 后注册/注销时标签自动出现/消失；
 *  - 标签 id/key 稳定，且同一时刻只有一个「命令」标签；
 *  - 输入、取消、补全、历史回看都转发到命令服务；
 *  - 常量与 `src/index.ts` 的服务端契约一致。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  COMMAND_DOCK_CAPABILITY,
  COMMAND_DOCK_TAB_ID,
  COMMAND_DOCK_TAB_KEY,
  PLUGIN_ID,
} from '../index.js'

function fakeClassList() {
  return {
    values: new Set(),
    add(...names) {
      for (const name of names) this.values.add(name)
    },
  }
}

function fakeNode(tag = 'div') {
  const node = {
    tagName: tag,
    children: [],
    dataset: {},
    classList: fakeClassList(),
    textContent: '',
    hidden: false,
    append(...items) {
      node.children.push(...items)
    },
    remove() {},
  }
  return node
}

function fakeCommandDock() {
  const handle = {
    value: '',
    element: fakeNode(),
    historyElement: fakeNode(),
    promptElement: fakeNode(),
    input: { dataset: {}, classList: fakeClassList() },
    history: [],
    prompts: [],
    appendHistory(entry) {
      handle.history.push(entry)
    },
    setPrompt(prompt) {
      handle.prompts.push(prompt)
    },
    setValue(text) {
      handle.value = text
    },
    submit(text) {
      handle.value = text
    },
    focus() {},
    destroy() {},
  }
  return handle
}

/** 命令服务替身：只实现薄插件用到的方法。 */
function fakeService() {
  const state = {
    capabilities: [],
    providers: [],
    listeners: new Set(),
    executed: [],
    cancelled: [],
  }
  const notify = () => {
    for (const listener of state.listeners) listener([...state.providers])
  }
  return {
    state,
    declareCapability(capability) {
      state.capabilities.push(capability)
      return () => {
        const index = state.capabilities.indexOf(capability)
        if (index >= 0) state.capabilities.splice(index, 1)
      }
    },
    registerProvider(provider) {
      state.providers.push(provider)
      notify()
      return () => {
        state.providers = state.providers.filter((item) => item !== provider)
        notify()
      }
    },
    providers: () => [...state.providers],
    subscribeProviders(listener) {
      state.listeners.add(listener)
      return () => state.listeners.delete(listener)
    },
    async execute(providerId, text) {
      state.executed.push([providerId, text])
      return text === 'bad' ? { ok: false, message: '参数非法' } : { ok: true }
    },
    async cancel(providerId) {
      state.cancelled.push(providerId)
      return { ok: true }
    },
    complete(providerId, text) {
      return [`${providerId}:${text}`]
    },
    history(providerId) {
      return {
        context: providerId,
        previous: () => 'line',
        next: () => null,
        reset() {},
      }
    },
  }
}

function fakeApi(service, options = {}) {
  const state = { tabs: [], dockProps: null }
  const api = {
    ui: {
      CommandDock:
        options.CommandDock ??
        ((props) => {
          state.dockProps = props
          return options.dock ?? fakeCommandDock()
        }),
    },
    commands: service,
    registerDockTab(tab) {
      state.tabs.push(tab)
      return () => {
        state.tabs = state.tabs.filter((item) => item !== tab)
      }
    },
  }
  return { api, state }
}

function provider(overrides = {}) {
  return {
    id: 'test.provider',
    label: '测试',
    commands: () => [{ id: 'test.line', title: '直线' }],
    dock: {
      tab: { title: '命令' },
      className: 'bio-cad-cmd',
      entryClassName: 'bio-cad-cmd-entry',
      roles: {
        dock: 'cad-command-dock',
        history: 'cad-command-history',
        prompt: 'cad-command-prompt',
        input: 'cad-command-input',
      },
      classNames: {
        history: 'bio-cad-cmd-history',
        prompt: 'bio-cad-cmd-prompt',
        input: 'bio-cad-cmd-input',
      },
    },
    ...overrides,
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('薄插件：常量与 src/index.ts 的服务端契约一致', async () => {
  const server = await import('../../src/index.ts')
  assert.equal(PLUGIN_ID, server.PLUGIN_ID)
  assert.equal(COMMAND_DOCK_CAPABILITY, server.COMMAND_DOCK_CAPABILITY)
  assert.equal(COMMAND_DOCK_TAB_ID, server.COMMAND_DOCK_TAB_ID)
  assert.equal(COMMAND_DOCK_TAB_KEY, server.COMMAND_DOCK_TAB_KEY)
})

test('薄插件：宿主没有 api.commands 时不注册、不抛错', () => {
  const { api, state } = fakeApi(null)
  const warnings = []
  const originalWarn = console.warn
  console.warn = (message) => warnings.push(String(message))
  try {
    const dispose = plugin.apply({ ...api, commands: undefined })
    assert.deepEqual(state.tabs, [])
    assert.match(warnings.join('\n'), /api\.commands/u)
    dispose()
  } finally {
    console.warn = originalWarn
  }
})

test('薄插件：没有 provider 时不注册空 tab；provider 出现后注册且只注册一个', () => {
  const service = fakeService()
  const { api, state } = fakeApi(service)
  const dispose = plugin.apply(api)
  try {
    assert.deepEqual(service.state.capabilities, [COMMAND_DOCK_CAPABILITY])
    assert.deepEqual(state.tabs, [], '没有 provider 不能留空标签')

    const offProvider = service.registerProvider(provider())
    assert.equal(state.tabs.length, 1)
    assert.equal(state.tabs[0].id, COMMAND_DOCK_TAB_ID)
    assert.equal(state.tabs[0].key, COMMAND_DOCK_TAB_KEY)
    assert.equal(state.tabs[0].title, '命令')
    assert.equal(state.tabs[0].order, 90)

    // 第二个 provider 不再注册第二条命令标签（同一 dock 只允许一个 key）。
    const offSecond = service.registerProvider(
      provider({
        id: 'test.provider2',
        commands: () => [{ id: 'test.other', title: '另一条' }],
      }),
    )
    assert.equal(state.tabs.length, 1, '不能出现重复的「命令」标签')

    offSecond()
    assert.equal(state.tabs.length, 1, '注销非活动 provider 不影响当前标签')
    offProvider()
    assert.deepEqual(state.tabs, [], '最后一个 provider 注销后标签要撤掉')
  } finally {
    dispose()
  }
})

test('薄插件：只带 commands 没有 dock 的 provider 不注册 tab', () => {
  const service = fakeService()
  const { api, state } = fakeApi(service)
  const dispose = plugin.apply(api)
  try {
    service.registerProvider({ id: 'headless', label: '无界面', commands: () => [] })
    assert.deepEqual(state.tabs, [])
  } finally {
    dispose()
  }
})

test('薄插件：dock 挂载保留 2D 定位器/类名并转发执行/取消/补全/历史', async () => {
  const service = fakeService()
  const dock = fakeCommandDock()
  const { api, state } = fakeApi(service, { dock })
  const dispose = plugin.apply(api)
  try {
    service.registerProvider(provider())
    const tab = state.tabs[0]
    const container = fakeNode()
    container.ownerDocument = {}
    const unmount = tab.mount(container, { expand() {}, activate() {} })

    assert.equal(container.children[0], dock.element)
    assert.equal(dock.element.dataset.role, 'cad-command-dock')
    assert.equal(dock.historyElement.dataset.role, 'cad-command-history')
    assert.equal(dock.promptElement.dataset.role, 'cad-command-prompt')
    assert.equal(dock.input.dataset.role, 'cad-command-input')
    assert.equal(dock.historyElement.classList.values.has('bio-cad-cmd-history'), true)
    assert.equal(state.dockProps.className, 'bio-cad-cmd')
    assert.equal(state.dockProps.entryClassName, 'bio-cad-cmd-entry')
    assert.equal(state.dockProps.submitOnSpace, true)

    // 历史回看是命令库 History 适配器。
    assert.equal(state.dockProps.recall.context, 'test.provider')
    assert.equal(state.dockProps.recall.previous(), 'line')

    // 补全直接走命令服务。
    assert.deepEqual(state.dockProps.completion('li'), ['test.provider:li'])

    // 提交/取消转发到命令服务。
    state.dockProps.onSubmit('line')
    await tick()
    assert.deepEqual(service.state.executed, [['test.provider', 'line']])
    state.dockProps.onCancel()
    await tick()
    assert.deepEqual(service.state.cancelled, ['test.provider'])

    // 失败结果写回历史（带错误类）。
    state.dockProps.onSubmit('bad')
    await tick()
    assert.deepEqual(dock.history.at(-1), { kind: 'error', text: '参数非法' })

    unmount()
    assert.equal(state.tabs.length, 1, '卸载标签内容不影响注册表')
  } finally {
    dispose()
  }
})

test('薄插件：provider 的 dock.subscribe 能追加历史/设置提示/写入键入字符', () => {
  const service = fakeService()
  const dock = fakeCommandDock()
  const { api, state } = fakeApi(service, { dock })
  let sink = null
  const providerWithEvents = provider({
    dock: {
      ...provider().dock,
      subscribe(nextSink) {
        sink = nextSink
        return () => {
          sink = null
        }
      },
      initialPrompt: () => ({ text: '指定起点', active: true }),
    },
  })
  const dispose = plugin.apply(api)
  try {
    service.registerProvider(providerWithEvents)
    const eventContainer = fakeNode()
    eventContainer.ownerDocument = {}
    const unmount = state.tabs[0].mount(eventContainer, { expand() {}, activate() {} })

    assert.equal(typeof sink.append, 'function')
    assert.equal(dock.prompts.at(-1).text, '指定起点', '首屏提示在挂载时补齐')

    sink.append('echo', '命令: 直线')
    assert.deepEqual(dock.history.at(-1), { kind: 'echo', text: '命令: 直线' })
    sink.setPrompt('指定下一点', true)
    assert.equal(dock.prompts.at(-1).text, '指定下一点')
    assert.equal(dock.prompts.at(-1).active, true)
    assert.equal(dock.prompts.at(-1).chips.length, 2, '提示激活时有完成/取消两个 chips')

    unmount()
    assert.equal(sink, null, '卸载时要退订 provider 事件')
  } finally {
    dispose()
  }
})

test('薄插件：宿主 registerDockTab 抛错时不崩，并给出可读告警', () => {
  const service = fakeService()
  const { api } = fakeApi(service)
  api.registerDockTab = () => {
    throw new Error('dock 标签 key 重复：command')
  }
  const warnings = []
  const originalWarn = console.warn
  console.warn = (message) => warnings.push(String(message))
  try {
    const dispose = plugin.apply(api)
    service.registerProvider(provider())
    assert.match(warnings.join('\n'), /key 重复：command/u)
    dispose()
  } finally {
    console.warn = originalWarn
  }
})
