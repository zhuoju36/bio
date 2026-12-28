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
  readonly dialogs: { message?: string }[]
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
  // P155：确认走分区上下文的统一消息对话框（ui.confirm），替身记录请求对象。
  const { doc, ui, dialogs } = createSettingsTestUi()
  const globals = globalThis as unknown as {
    document: unknown
    location?: unknown
  }
  const originalDocument = globals.document
  globals.document = doc

  let plugins = options.plugins ?? fixtures()
  const toggles: { id: unknown; enabled: unknown; confirm: unknown }[] = []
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

    const dialog = harness.dialogs[0]?.message ?? ''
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
  // P155：取消由 `ui.confirm` 回答 false 模拟；不再改 globalThis.confirm。
  const { doc, ui } = createSettingsTestUi({ answer: false })
  const globals = globalThis as unknown as { document: unknown }
  const originalDocument = globals.document
  globals.document = doc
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
    globalThis.fetch = originalFetch
  }
})

/** 构造流式 SSE Response；chunkTexts 分块推送以便观测进度态。 */
function sse(chunkTexts: readonly string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunkTexts) {
        controller.enqueue(encoder.encode(chunk))
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
}

const byRole = (root: TestElement, role: string): TestElement | undefined =>
  all(root).find((element) => data(element, 'role') === role)

const byAction = (root: TestElement, action: string, pluginId?: string): TestElement | undefined =>
  all(root).find(
    (element) =>
      data(element, 'action') === action &&
      (pluginId === undefined || data(element, 'pluginId') === pluginId),
  )

interface ExternalHarness {
  readonly container: TestElement
  readonly unmount: () => void
  readonly dialogs: { title?: string; message?: string; tone?: string }[]
  readonly calls: { url: string; method: string; body?: unknown }[]
  readonly replacedUrls: string[]
  readonly getReloadCount: () => number
  readonly userStatusText: () => string
  readonly userPluginsTable: () => TestElement | undefined
}

function renderExternalHarness(options: {
  readonly plugins?: Record<string, unknown>[]
  readonly userPluginsDir?: string
  readonly userPluginErrors?: Record<string, unknown>[]
  readonly confirmAnswer?: boolean
  readonly onPost?: (
    url: string,
    body: Record<string, unknown>,
    state: { plugins: Record<string, unknown>[] },
  ) => Response
  readonly onHealth?: () => Response
  readonly onCatalog?: (url: string) => Response
}): ExternalHarness {
  const { doc, ui, dialogs } = createSettingsTestUi({ answer: options.confirmAnswer ?? true })
  const globals = globalThis as unknown as {
    document: unknown
    location?: { replace?: (url: string) => void; reload?: () => void } | undefined
  }
  const originalDocument = globals.document
  const originalLocation = globals.location
  const originalFetch = globalThis.fetch

  const replacedUrls: string[] = []
  let reloadCount = 0
  globals.document = doc
  globals.location = {
    replace: (url: string) => {
      replacedUrls.push(url)
    },
    reload: () => {
      reloadCount += 1
    },
  }

  const state: { plugins: Record<string, unknown>[] } = {
    plugins: [...(options.plugins ?? fixtures())],
  }
  const calls: { url: string; method: string; body?: unknown }[] = []

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url === '/api/plugins' && method === 'GET') {
      calls.push({ url, method })
      return json({
        ok: true,
        profile: { id: 'struct', name: '结构设计' },
        plugins: state.plugins,
        userPluginsDir: options.userPluginsDir ?? '/home/test/.bio/plugins',
        userPluginErrors: options.userPluginErrors ?? [],
        disabled: state.plugins.filter((item) => item['enabled'] === false).map((item) => item['id']),
        warnings: [],
      })
    }
    if (url === '/api/health' && method === 'GET') {
      calls.push({ url, method })
      return options.onHealth ? options.onHealth() : json({ ok: true })
    }
    if (url.startsWith('/api/plugins/catalog') && method === 'GET') {
      calls.push({ url, method })
      if (options.onCatalog) return options.onCatalog(url)
      throw new Error(`未提供 onCatalog mock：${url}`)
    }
    const parsedBody =
      typeof init?.body === 'string' && init.body !== ''
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {}
    calls.push({ url, method, body: parsedBody })
    if (options.onPost) {
      return options.onPost(url, parsedBody, state)
    }
    throw new Error(`未预期的请求：${method} ${url}`)
  }) as typeof fetch

  const section = createPluginManagerSection()
  const container = doc.createElement('div')
  const unmount = section.render(container as never, { ui } as never)

  return {
    container,
    unmount: () => {
      unmount()
      globals.document = originalDocument
      globals.location = originalLocation
      globalThis.fetch = originalFetch
    },
    dialogs: dialogs as { title?: string; message?: string; tone?: string }[],
    calls,
    replacedUrls,
    getReloadCount: () => reloadCount,
    userStatusText: () => byRole(container, 'user-plugins-status')?.textContent ?? '',
    userPluginsTable: () =>
      all(container).find(
        (element) => element.tagName === 'TABLE' && data(element, 'role') === 'user-plugins-table',
      ),
  }
}

test('外部插件卡片标题不重复「插件管理」，展示目录、外部插件与扫描异常', async () => {
  const harness = renderExternalHarness({
    plugins: [
      ...fixtures(),
      {
        id: 'ext-beam',
        name: '外部梁插件',
        requires: [],
        client: true,
        server: true,
        enabled: true,
        source: 'user',
        version: '1.0.0',
        packageName: '@acme/bio-plugin-beam',
      },
    ],
    userPluginsDir: '/home/demo/.bio/plugins',
    userPluginErrors: [
      {
        location: '/home/demo/.bio/plugins/broken-ext',
        id: 'broken-ext',
        reason: '缺少入口文件',
      },
    ],
  })
  try {
    await waitFor(
      () => (harness.userPluginsTable()?.textContent ?? '').includes('外部梁插件'),
      '外部用户插件子表渲染',
    )
    const cardTitles = all(harness.container)
      .filter((element) => element.classList.contains('bio-ui-card-title') && !element.hidden)
      .map((element) => element.textContent)
    assert.ok(
      cardTitles.every((title) => title !== '插件管理'),
      `卡片标题不能与分区标题「插件管理」重复：${cardTitles.join('|')}`,
    )
    assert.ok(cardTitles.includes('外部用户插件'), '应显示外部用户插件独立卡片标题')
    assert.ok(
      (byRole(harness.container, 'user-plugins-dir')?.textContent ?? '').includes('/home/demo/.bio/plugins'),
      '应展示 userPluginsDir',
    )
    const tableText = harness.userPluginsTable()?.textContent ?? ''
    assert.ok(tableText.includes('v1.0.0'), '应显示外部插件版本')
    assert.ok(tableText.includes('@acme/bio-plugin-beam'), '应显示包名')
    assert.ok(tableText.includes('broken-ext'), '应显示异常外部插件')
    assert.ok(tableText.includes('缺少入口文件'), '应显示异常原因')
    assert.ok(byAction(harness.container, 'update-user-plugin', 'ext-beam'), '行内应有更新按钮')
    assert.ok(byAction(harness.container, 'remove-user-plugin', 'ext-beam'), '行内应有卸载按钮')
  } finally {
    harness.unmount()
  }
})

test('检查外部插件更新（POST /api/plugins/check-updates）更新状态条与子表版本标记', async () => {
  const harness = renderExternalHarness({
    plugins: [
      ...fixtures(),
      {
        id: 'ext-beam',
        name: '外部梁插件',
        requires: [],
        client: true,
        server: false,
        enabled: true,
        source: 'user',
        version: '1.0.0',
        packageName: '@acme/bio-plugin-beam',
      },
    ],
    onPost: (url) => {
      if (url === '/api/plugins/check-updates') {
        return json({
          ok: true,
          updates: [
            {
              id: 'ext-beam',
              packageName: '@acme/bio-plugin-beam',
              currentVersion: '1.0.0',
              latestVersion: '1.2.0',
              hasUpdate: true,
            },
          ],
        })
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })
  try {
    await waitFor(
      () => (harness.userPluginsTable()?.textContent ?? '').includes('外部梁插件'),
      '等待外部插件渲染',
    )
    assert.equal(harness.calls.length, 1, '挂载时仅发一次 GET /api/plugins')
    const checkBtn = byRole(harness.container, 'plugin-check-updates-btn')
    assert.ok(checkBtn)
    checkBtn.dispatch('click')
    await waitFor(
      () => harness.userStatusText().includes('1 个外部插件可更新'),
      '状态条显示可用更新数量',
    )
    assert.ok(
      (harness.userPluginsTable()?.textContent ?? '').includes('v1.2.0'),
      '子表应显示可升级目标版本',
    )
  } finally {
    harness.unmount()
  }
})

test('安装外部插件：处理 409 unsaved-changes 确认重放、SSE 进度展示与 reload:true 整页重载', async () => {
  const seenStatuses: string[] = []
  let installAttempts = 0
  const harness = renderExternalHarness({
    onPost: (url, body) => {
      if (url === '/api/plugins/install') {
        installAttempts += 1
        if (installAttempts === 1) {
          assert.deepEqual(body, { target: '@acme/bio-plugin-new' })
          return json(
            {
              error: {
                code: 'unsaved-changes',
                message: '当前项目存在未保存修改，确定继续安装外部插件吗？',
              },
            },
            409,
          )
        }
        assert.deepEqual(body, { target: '@acme/bio-plugin-new', confirm: true })
        return sse([
          'event: progress\ndata: {"stage":"install","detail":"正在安装 @acme/bio-plugin-new…"}\n\n',
          'event: result\ndata: {"ok":true,"reload":true}\n\n',
        ])
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })
  try {
    const installBtn = byRole(harness.container, 'plugin-install-btn')!
    await waitFor(() => !installBtn.disabled, '等待初始加载完成且安装按钮可用')
    const input = byRole(harness.container, 'plugin-install-input')!
    input.value = '@acme/bio-plugin-new'
    input.dispatch('input')
    installBtn.dispatch('click')

    const poll = setInterval(() => {
      const text = harness.userStatusText()
      if (text) seenStatuses.push(text)
    }, 5)
    try {
      await waitFor(() => harness.replacedUrls.includes('/'), 'reload:true 触发 location.replace("/")')
    } finally {
      clearInterval(poll)
    }

    assert.equal(installAttempts, 2, '409 unsaved-changes 确认后应重放 install 请求')
    assert.equal(harness.dialogs.length, 1, '应弹出一次未保存确认框')
    assert.equal(harness.dialogs[0]?.tone, 'danger', '未保存确认框应使用 danger 语气')
    assert.ok(
      (harness.dialogs[0]?.message ?? '').includes('未保存修改'),
      '确认框应显示服务端提示原文',
    )
    assert.ok(
      seenStatuses.some((text) => text.includes('正在安装 @acme/bio-plugin-new')),
      `SSE progress 应刷新到状态芯片：${seenStatuses.join(' | ')}`,
    )
    assert.equal(input.value, '', '安装成功后应清空输入框')
  } finally {
    harness.unmount()
  }
})

test('外部插件更新与卸载：SSE restartRequired 显露重启按钮并轮询 /api/health 重载', async () => {
  let healthHits = 0
  const harness = renderExternalHarness({
    plugins: [
      ...fixtures(),
      {
        id: 'ext-beam',
        name: '外部梁插件',
        requires: [],
        client: true,
        server: true,
        enabled: true,
        source: 'user',
        version: '1.0.0',
        packageName: '@acme/bio-plugin-beam',
      },
    ],
    onPost: (url, body, state) => {
      if (url === '/api/plugins/update') {
        if (body['id'] !== undefined) {
          assert.deepEqual(body, { id: 'ext-beam', confirm: true })
        } else {
          assert.deepEqual(body, { confirm: true })
        }
        return sse([
          'event: progress\ndata: {"stage":"npm","detail":"正在更新 @acme/bio-plugin-beam…"}\n\n',
          'event: result\ndata: {"ok":true,"restartRequired":true,"message":"外部插件更新完成，请重启应用生效。"}\n\n',
        ])
      }
      if (url === '/api/plugins/remove') {
        assert.deepEqual(body, { id: 'ext-beam', confirm: true })
        state.plugins = state.plugins.filter((item) => item['id'] !== 'ext-beam')
        return json({ ok: true, restartRequired: true, message: '外部插件已卸载，请重启应用生效。' })
      }
      if (url === '/api/system/update/restart') {
        return json({ ok: true, restarting: true }, 202)
      }
      throw new Error(`未预期的 POST：${url}`)
    },
    onHealth: () => {
      healthHits += 1
      return json({ ok: true })
    },
  })
  try {
    await waitFor(
      () => {
        const btn = byAction(harness.container, 'update-user-plugin', 'ext-beam')
        return btn !== undefined && !btn.disabled
      },
      '等待外部插件行操作按钮渲染并可用',
    )
    const restartBtn = byRole(harness.container, 'plugin-restart-btn')!
    assert.equal(restartBtn.hidden, true, '初始时重启按钮应隐藏')

    // 1. 单行更新
    byAction(harness.container, 'update-user-plugin', 'ext-beam')!.dispatch('click')
    await waitFor(
      () => restartBtn.hidden === false && !restartBtn.disabled,
      'update 返回 restartRequired 后显露重启按钮并结束忙碌态',
    )
    assert.equal(harness.dialogs.length, 1, '单行更新应先弹确认框')

    // 2. 全部更新
    byRole(harness.container, 'plugin-update-all-btn')!.dispatch('click')
    await waitFor(
      () =>
        harness.calls.filter((call) => call.url === '/api/plugins/update').length === 2 &&
        !byRole(harness.container, 'plugin-update-all-btn')!.disabled,
      '全部更新完成并恢复按钮可用态',
    )
    assert.equal(harness.dialogs.length, 2, '全部更新应先弹确认框')

    // 3. 卸载（danger confirm）并刷新表格移除该行
    byAction(harness.container, 'remove-user-plugin', 'ext-beam')!.dispatch('click')
    await waitFor(
      () =>
        !(harness.userPluginsTable()?.textContent ?? '').includes('外部梁插件') &&
        !restartBtn.disabled,
      '卸载后刷新列表不再显示外部梁插件',
    )
    assert.equal(harness.dialogs[2]?.tone, 'danger', '卸载确认框应为 danger 语气')

    // 4. 点击重启按钮 → POST /api/system/update/restart + /api/health + location.reload()
    restartBtn.dispatch('click')
    await waitFor(() => harness.getReloadCount() === 1, '健康检查通过后触发整页 reload')
    assert.ok(healthHits >= 1, '应轮询 /api/health')
  } finally {
    harness.unmount()
  }
})

test('SSE 流提前结束（缺少 result/error 帧）显示错误且不标记成功，实时输入优先于缓存', async () => {
  const harness = renderExternalHarness({
    onPost: (url, body) => {
      if (url === '/api/plugins/install') {
        assert.deepEqual(body, { target: '@acme/bio-plugin-live' })
        return sse([
          'event: progress\ndata: {"stage":"install","detail":"正在准备安装…"}\n\n',
        ])
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })
  try {
    const installBtn = byRole(harness.container, 'plugin-install-btn')!
    await waitFor(() => !installBtn.disabled, '等待初始加载完成')
    const input = byRole(harness.container, 'plugin-install-input')!
    // 先触发一次 input 缓存旧值，再直接改 input.value 验证以实时 DOM 值为准
    input.value = '@acme/stale-pkg'
    input.dispatch('input')
    input.value = '@acme/bio-plugin-live'
    installBtn.dispatch('click')

    const statusChip = byRole(harness.container, 'user-plugins-status')!
    await waitFor(
      () => !installBtn.disabled && statusChip.classList.contains('bio-ui-chip--error'),
      'SSE 提前结束应进入错误态',
    )
    assert.ok(
      harness.userStatusText().includes('提前结束'),
      `应提示响应流提前结束：${harness.userStatusText()}`,
    )
    assert.equal(harness.replacedUrls.length, 0, '流异常结束不应重载页面')
    assert.equal(input.value, '@acme/bio-plugin-live', '失败后应保留输入框内容')
  } finally {
    harness.unmount()
  }
})

test('check-updates 后：已禁用项优先显示「已禁用」，user-dropin 不显示「最新」', async () => {
  const harness = renderExternalHarness({
    plugins: [
      ...fixtures(),
      {
        id: 'ext-disabled',
        name: '已禁用外部插件',
        requires: [],
        client: true,
        server: false,
        enabled: false,
        source: 'user',
        version: '1.0.0',
        packageName: '@acme/bio-plugin-disabled',
      },
      {
        id: 'ext-dropin',
        name: '本地目录插件',
        requires: [],
        client: true,
        server: false,
        enabled: true,
        source: 'user',
        pluginSource: 'user-dropin',
      },
    ],
    onPost: (url) => {
      if (url === '/api/plugins/check-updates') {
        return json({
          ok: true,
          updates: [
            {
              id: 'ext-disabled',
              source: 'user-package',
              packageName: '@acme/bio-plugin-disabled',
              currentVersion: '1.0.0',
              latestVersion: '1.0.0',
              hasUpdate: false,
            },
            {
              id: 'ext-dropin',
              source: 'user-dropin',
              currentVersion: null,
              latestVersion: null,
              hasUpdate: false,
            },
          ],
        })
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })
  try {
    const checkBtn = byRole(harness.container, 'plugin-check-updates-btn')!
    await waitFor(() => !checkBtn.disabled, '等待初始加载完成')
    checkBtn.dispatch('click')
    await waitFor(
      () => !checkBtn.disabled && harness.userStatusText().includes('最新版本'),
      'check-updates 完成',
    )

    const rows = all(harness.userPluginsTable()!).filter((element) => element.tagName === 'TR')
    const disabledRow = rows.find((row) => data(row, 'pluginId') === 'ext-disabled')
    const dropinRow = rows.find((row) => data(row, 'pluginId') === 'ext-dropin')
    assert.ok(disabledRow && dropinRow, '应渲染 disabled 与 dropin 两行')

    assert.ok(disabledRow.textContent.includes('已禁用'), '已禁用插件应优先显示「已禁用」')
    assert.ok(!disabledRow.textContent.includes('最新'), '已禁用插件不应被「最新」覆盖')
    assert.ok(dropinRow.textContent.includes('已加载'), 'user-dropin 应显示「已加载」')
    assert.ok(!dropinRow.textContent.includes('最新'), 'user-dropin 不应显示「最新」')
    assert.equal(
      byAction(harness.container, 'update-user-plugin', 'ext-dropin')?.disabled,
      true,
      'user-dropin 不支持 npm 更新按钮',
    )
  } finally {
    harness.unmount()
  }
})

test('发现插件目录：按需加载、实时搜索筛选与一键安装外部插件', async () => {
  const harness = renderExternalHarness({
    plugins: [
      {
        id: 'bio-plugin-ai',
        name: 'AI 助手',
        category: 'feature',
        dependsOn: [],
        server: true,
        enabled: true,
        source: 'builtin',
      },
    ],
    onCatalog: () =>
      json({
        ok: true,
        source: 'https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/plugins.json',
        cached: false,
        stale: false,
        offline: false,
        plugins: [
          {
            id: 'bio-plugin-ai',
            packageName: '@building-in-one/bio-plugin-ai',
            name: 'AI 助手',
            description: '对话式工程副驾驶',
            category: 'ai',
            tags: ['ai'],
            official: true,
            status: 'available',
            installed: true,
            installedSource: 'builtin',
          },
          {
            id: 'bio-plugin-extra',
            packageName: '@acme/bio-plugin-extra',
            name: '扩展工具集',
            description: '外部社区插件示例',
            category: 'utility',
            tags: ['community', 'extra'],
            official: false,
            status: 'available',
            installed: false,
          },
          {
            id: 'bio-plugin-python-sandbox',
            packageName: '@building-in-one/bio-plugin-python-sandbox',
            name: 'Python 沙箱计算',
            description: 'Pyodide WASM 运行时',
            category: 'ai',
            tags: ['python'],
            official: true,
            status: 'coming-soon',
            installed: false,
          },
        ],
      }),
    onPost: (url, body, state) => {
      if (url === '/api/plugins/install') {
        assert.equal(body['target'], '@acme/bio-plugin-extra')
        state.plugins.push({
          id: 'bio-plugin-extra',
          name: '扩展工具集',
          category: 'feature',
          dependsOn: [],
          server: false,
          enabled: true,
          source: 'user',
          pluginSource: 'user-package',
          packageName: '@acme/bio-plugin-extra',
          version: '1.0.0',
        })
        return sse([
          'event: progress\ndata: {"stage":"install","detail":"正在安装 @acme/bio-plugin-extra…"}\n\n',
          'event: result\ndata: {"ok":true,"reload":false,"restartRequired":false}\n\n',
        ])
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })

  try {
    const loadBtn = byRole(harness.container, 'plugin-catalog-load-btn')!
    const searchInput = byRole(harness.container, 'plugin-catalog-search')!
    const catalogStatus = byRole(harness.container, 'plugin-catalog-status')!

    await waitFor(() => !loadBtn.disabled, '等待初始加载完成')

    // 默认不发网络请求
    assert.equal(
      harness.calls.some((c) => c.url.startsWith('/api/plugins/catalog')),
      false,
      '挂载阶段不应自动拉取外部插件目录',
    )

    loadBtn.dispatch('click')
    await waitFor(() => catalogStatus.textContent.includes('3 个目录插件'), '目录加载完成')

    const catalogTable = all(harness.container).find(
      (element) => element.tagName === 'TABLE' && data(element, 'role') === 'plugin-catalog-table',
    )!
    const rows = () =>
      all(catalogTable).filter(
        (element) => element.tagName === 'TR' && data(element, 'catalogPluginId') !== undefined,
      )
    assert.equal(rows().length, 3, '应渲染 3 个目录插件')
    assert.ok(rows()[0]!.textContent.includes('已内置'), '内置插件应显示「已内置」')
    assert.ok(rows()[2]!.textContent.includes('即将推出'), 'coming-soon 插件应显示「即将推出」')

    // 目录加载完成后不输入搜索词，安装按钮也必须可用（不能永久停在 catalogLoading 的禁用态）
    const extraRow = rows().find(
      (element) => data(element, 'catalogPluginId') === 'bio-plugin-extra',
    )!
    const installBeforeSearch = all(extraRow).find(
      (element) =>
        element.tagName === 'BUTTON' && data(element, 'action') === 'install-catalog-plugin',
    )!
    assert.equal(
      installBeforeSearch.disabled,
      false,
      '目录加载完成后、未输入搜索时安装按钮应可用',
    )

    // 搜索筛选
    searchInput.value = 'community'
    searchInput.dispatch('input')
    assert.equal(rows().length, 1, '按标签筛选后应仅剩 1 条匹配插件')
    assert.equal(data(rows()[0]!, 'catalogPluginId'), 'bio-plugin-extra')

    // 一键安装
    const installBtn = all(rows()[0]!).find(
      (element) => element.tagName === 'BUTTON' && data(element, 'action') === 'install-catalog-plugin',
    )!
    installBtn.dispatch('click')
    await waitFor(
      () => rows()[0]!.textContent.includes('已安装'),
      '安装并刷新后目录行应切换为「已安装」',
    )
    assert.ok(
      harness.calls.some((c) => c.url === '/api/plugins/install' && c.method === 'POST'),
      '应通过 /api/plugins/install 安装所选目录插件',
    )
  } finally {
    harness.unmount()
  }
})
