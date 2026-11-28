/**
 * 设置页「插件管理」分区的 DOM 契约（Node 单测）。
 *
 * 真机（真实 HTTP + Playwright + 整页重载）由
 * `docs/ui-mockups/real/p154-acceptance.mjs` 覆盖；这里钉住浏览器侧的决策：
 *
 *  - 打开分区 → GET `/api/plugins` → 表格按服务端清单渲染（含禁用项）；
 *  - 禁用前用**前端可见的级联**（从列表 `requires` 推导）弹确认，
 *    **不静默级联**；
 *  - POST `/api/plugins/toggle` 带 `confirm:true`；失败（409/500）只显示服务端
 *    原文并把开关**回写**成原值，不重载页面；
 *  - 成功且 `reload:true` 才整页重载（Node 里 location 不存在，走替身断言）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPluginManagerSection } from '../public/settings-sections.js'
import { createSettingsTestUi, TestElement } from './settings-test-ui.js'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function all(node: TestElement): TestElement[] {
  const result: TestElement[] = []
  const visit = (current: TestElement): void => {
    result.push(current)
    for (const child of current.children) visit(child as TestElement)
  }
  visit(node)
  return result
}

const data = (element: TestElement, key: string): string | undefined =>
  (element.dataset as Record<string, string | undefined>)[key]

const waitFor = async (run: () => boolean, label: string): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < 3000) {
    if (run()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`等待超时：${label}`)
}

/** 三个插件：b requires a，c requires b（用于断言级联）。 */
function fixtures() {
  return [
    { id: 'a', name: 'A 插件', requires: [], client: true, server: true, enabled: true },
    { id: 'b', name: 'B 插件', requires: ['a'], client: false, server: true, enabled: true },
    { id: 'c', name: 'C 插件', requires: ['b'], client: true, server: false, enabled: true },
  ]
}

interface Harness {
  readonly container: TestElement
  readonly unmount: () => void
  readonly dialogs: string[]
  readonly toggles: { id: unknown; enabled: unknown; confirm: unknown }[]
  readonly findSwitch: (id: string) => TestElement | undefined
  readonly statusText: () => string
}

/** 渲染分区并接上 fetch/confirm 替身；POST 行为由 `onToggle` 决定。 */
function render(
  options: {
    readonly plugins?: ReturnType<typeof fixtures>
    readonly onToggle?: (body: { id: unknown; enabled: unknown; confirm: unknown }) =>
      | { readonly status: number; readonly body: unknown }
      | undefined
  } = {},
): Harness {
  const { doc, ui } = createSettingsTestUi()
  const globals = globalThis as unknown as {
    document: unknown
    confirm: unknown
    location?: unknown
  }
  const originalDocument = globals.document
  const originalConfirm = globals.confirm
  globals.document = doc

  let plugins = options.plugins ?? fixtures()
  const dialogs: string[] = []
  const toggles: { id: unknown; enabled: unknown; confirm: unknown }[] = []
  globals.confirm = (message: string): boolean => {
    dialogs.push(message)
    return true
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/plugins' && (init?.method ?? 'GET') === 'GET') {
      return json({
        ok: true,
        profile: { id: 'struct', name: '结构设计' },
        plugins,
        disabled: plugins.filter((item) => !item.enabled).map((item) => item.id),
        warnings: [],
      })
    }
    if (url === '/api/plugins/toggle') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        id: unknown
        enabled: unknown
        confirm: unknown
      }
      toggles.push(body)
      const scripted = options.onToggle?.(body)
      const status = scripted?.status ?? 200
      const payload = scripted?.body ?? { ok: true, reload: false, unchanged: true }
      if (status === 200 && (payload as { ok?: unknown }).ok === true) {
        // 模拟服务端生效：用于断言成功后重新拉取会反映新状态。
        plugins = plugins.map((item) =>
          item.id === body.id && body.id === 'b'
            ? { ...item, enabled: body.enabled === true }
            : item,
        )
        if (body.id === 'c') {
          plugins = plugins.map((item) =>
            item.id === 'c' ? { ...item, enabled: body.enabled === true } : item,
          )
        }
      }
      return json(payload, status)
    }
    throw new Error(`未预期的请求：${url}`)
  }) as typeof fetch

  const section = createPluginManagerSection()
  const container = doc.createElement('div')
  const unmount = section.render(container as never, { ui } as never)

  return {
    container,
    unmount: () => {
      unmount()
      globals.document = originalDocument
      globals.confirm = originalConfirm
      globalThis.fetch = originalFetch
    },
    dialogs,
    toggles,
    findSwitch: (id) =>
      all(container).find(
        (element) => data(element, 'role') === 'plugin-toggle' && data(element, 'pluginId') === id,
      ),
    statusText: () =>
      all(container).find((element) => data(element, 'role') === 'plugin-manager-status')
        ?.textContent ?? '',
  }
}

test('插件管理：GET 后渲染全部插件（含被禁用项），类型/依赖列来自服务端', async () => {
  const harness = render({
    plugins: [
      ...fixtures(),
      { id: 'd', name: 'D 插件', requires: [], client: true, server: false, enabled: false },
    ],
  })
  try {
    await waitFor(
      () => all(harness.container).filter((element) => element.tagName === 'TR').length >= 4,
      '表格渲染',
    )
    const table = all(harness.container).find(
      (element) => element.tagName === 'TABLE' && data(element, 'role') === 'plugin-manager-table',
    )
    assert.ok(table, '应有插件管理表格')
    const text = table.textContent
    for (const expected of ['A 插件', 'B 插件', 'C 插件', 'D 插件', 'a', 'b', 'c', 'd']) {
      assert.ok(text.includes(expected), `表格应显示 ${expected}`)
    }
    assert.ok(text.includes('服务端 + 客户端'), 'A 两者都有')
    assert.ok(text.includes('服务端'), 'B 服务端')
    assert.ok(text.includes('客户端'), 'C/D 客户端')
    assert.ok(text.includes('requires'), '表头有 requires')
    assert.equal(harness.findSwitch('b')?.getAttribute('aria-checked'), 'true')
    assert.equal(harness.findSwitch('d')?.getAttribute('aria-checked'), 'false', '禁用项开关为关')
  } finally {
    harness.unmount()
  }
})

test('禁用前确认框列出级联项；成功（reload:false）后重新拉取反映新状态', async () => {
  const harness = render()
  try {
    await waitFor(() => harness.findSwitch('b') !== undefined, '渲染开关')
    harness.findSwitch('b')?.dispatch('click')
    await waitFor(() => harness.toggles.length === 1, '发出 toggle')
    await waitFor(() => harness.dialogs.length === 1, '弹确认框')

    const dialog = harness.dialogs[0] ?? ''
    assert.ok(dialog.includes('B 插件'), '确认框点名目标插件')
    assert.ok(dialog.includes('C 插件'), '确认框列出级联禁用的 C（从 requires 推导）')
    assert.ok(dialog.includes('级联'), '确认框说明"级联"而不是静默')
    assert.ok(dialog.includes('关闭'), '确认框说明会关闭项目')

    assert.deepEqual(harness.toggles[0], { id: 'b', enabled: false, confirm: true })
    await waitFor(
      () => harness.findSwitch('b')?.getAttribute('aria-checked') === 'false',
      '成功后表格反映 b 已禁用',
    )
  } finally {
    harness.unmount()
  }
})

test('服务端 409：状态行原样显示 message，开关回写为原值（不重载/不丢状态）', async () => {
  const harness = render({
    plugins: [
      { id: 'a', name: 'A 插件', requires: [], client: true, server: true, enabled: true },
      { id: 'b', name: 'B 插件', requires: ['a'], client: false, server: true, enabled: false },
    ],
    onToggle: () => ({
      status: 409,
      body: {
        error: {
          code: 'plugin-toggle-needs-dependency',
          message: '启用「B 插件」前必须先启用它依赖的插件：A 插件（a）。',
        },
      },
    }),
  })
  try {
    await waitFor(() => harness.findSwitch('b') !== undefined, '渲染开关')
    assert.equal(harness.findSwitch('b')?.getAttribute('aria-checked'), 'false')
    harness.findSwitch('b')?.dispatch('click')
    await waitFor(() => harness.statusText().includes('先启用'), '显示服务端 409 原文')
    assert.match(harness.statusText(), /A 插件（a）/)
    assert.equal(
      harness.findSwitch('b')?.getAttribute('aria-checked'),
      'false',
      '失败后开关回写（不能显示成已启用）',
    )
  } finally {
    harness.unmount()
  }
})

test('取消确认：不发 toggle 请求，开关回写', async () => {
  const { doc, ui } = createSettingsTestUi()
  const globals = globalThis as unknown as { document: unknown; confirm: unknown }
  const originalDocument = globals.document
  const originalConfirm = globals.confirm
  globals.document = doc
  globals.confirm = () => false
  const originalFetch = globalThis.fetch
  let posts = 0
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url === '/api/plugins') {
      return json({
        ok: true,
        profile: { id: 'struct', name: '结构设计' },
        plugins: fixtures(),
        disabled: [],
        warnings: [],
      })
    }
    posts += 1
    throw new Error(`取消后不应发出请求：${url}`)
  }) as typeof fetch
  const section = createPluginManagerSection()
  const container = doc.createElement('div')
  const unmount = section.render(container as never, { ui } as never)
  try {
    const findSwitch = () =>
      all(container).find(
        (element) =>
          data(element, 'role') === 'plugin-toggle' && data(element, 'pluginId') === 'a',
      )
    await waitFor(() => findSwitch() !== undefined, '渲染开关')
    findSwitch()?.dispatch('click')
    await waitFor(
      () => (findSwitch()?.getAttribute('aria-checked') ?? '') === 'true',
      '回写为原值',
    )
    assert.equal(posts, 0, '取消后不应 POST /api/plugins/toggle')
  } finally {
    unmount()
    globals.document = originalDocument
    globals.confirm = originalConfirm
    globalThis.fetch = originalFetch
  }
})
