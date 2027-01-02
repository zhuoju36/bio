/**
 * 设置页「AI 助手」分区的关键 DOM 行为（Node 单测）。
 *
 * 真机截图/交互由 `docs/ui-mockups/real/p98-acceptance.mjs` 覆盖；这里钉住
 * 状态机：未配置 chip / 测试连接禁用 → 填 Key 保存后变已配置 → 点击测试
 * 连接真的打 `/api/ai/verify` 并把服务端结论画进 chip。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import '@building-in-one/bio-plugin-ai/client/messages.js'

import {
  createPluginSettingsSections,
  createPythonSandboxSection,
  createUpdatesSection,
  modelSettings,
} from '../public/settings-sections.js'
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

const byClass = (node: TestElement, className: string): TestElement[] =>
  all(node).filter((element) => element.classList.contains(className))

/** 替身的 dataset 是 {}，这里统一收窄成可读字典。 */
const data = (element: TestElement, key: string): string | undefined =>
  (element.dataset as Record<string, string | undefined>)[key]

const waitFor = async (run: () => boolean, label: string): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < 5000) {
    if (run()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`等待超时：${label}`)
}

test('AI 分区：未配置 chip/禁用测试连接 → 填 Key 保存 → 测试连接显示服务端结论', async () => {
  const { doc, ui } = createSettingsTestUi()
  // 分区模块在浏览器里走全局 document/window；Node 单测装上最小替身。
  const globals = globalThis as unknown as {
    document: unknown
    window: { dispatchEvent: () => void }
  }
  const originalDocument = globals.document
  const originalWindow = globals.window
  globals.document = doc
  globals.window = { dispatchEvent: () => {} }
  const originalFetch = globalThis.fetch
  let configured = false
  let verifyCalls = 0
  const entry = {
    ns: 'bio-plugin-ai',
    label: 'AI 助手',
    description: '用对话驱动图纸编辑。',
    revision: 0,
    value: { provider: 'deepseek', baseUrl: '', model: '', apiKey: '' },
    user: {},
    secrets: { apiKey: false },
    schema: {
      label: 'AI 助手',
      fields: [
        { key: 'provider', field: { kind: 'select', label: '服务商', default: 'deepseek', values: ['deepseek', 'kimi'] } },
        { key: 'baseUrl', field: { kind: 'string', label: '接口地址', default: '' } },
        { key: 'model', field: { kind: 'string', label: '模型', default: '' } },
        { key: 'apiKey', field: { kind: 'string', label: 'API Key', default: '', secret: true } },
      ],
    },
  }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/settings') return json({ ok: true, entries: [entry] })
    if (url === '/api/ai/status') {
      return json(
        configured
          ? { configured: true, provider: 'deepseek', providerLabel: 'DeepSeek', model: 'fake-model' }
          : { configured: false, provider: 'deepseek', providerLabel: 'DeepSeek', model: '' },
      )
    }
    if (url === '/api/settings/update') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        patch?: { apiKey?: unknown }
      }
      if (body.patch?.apiKey !== undefined) configured = String(body.patch.apiKey) !== ''
      entry.secrets = { apiKey: configured }
      return json({ ok: true, entries: [entry] })
    }
    if (url === '/api/ai/verify') {
      verifyCalls += 1
      return json({ ok: true, latencyMs: 5, model: 'fake-model' })
    }
    throw new Error(`未预期的请求：${url}`)
  }) as typeof fetch

  try {
    const sections = await createPluginSettingsSections().load()
    const aiSection = sections.find((section) => section.id === 'plugin.bio-plugin-ai')
    assert.ok(aiSection, '应有 AI 助手分区')
    const container = doc.createElement('div')
    const unmount = aiSection.render(container as never, { ui } as never)
    const status = all(container).find((element) => data(element, 'role') === 'ai-settings-status')
    assert.ok(status, '应有服务端状态 chip')
    await waitFor(() => status.textContent.includes('未检测到'), '首屏服务端状态')
    assert.equal(byClass(container, 'bio-ui-chip').length >= 3, true, '状态/结论/密钥 chip 都在')
    const testButton = all(container).find(
      (element) => data(element, 'role') === 'ai-test-connection',
    )
    assert.ok(testButton, '应有测试连接按钮')
    assert.equal(testButton.disabled, true, '未配置时测试连接禁用')
    assert.equal(verifyCalls, 0)

    // 填 Key：schema 表单的 change 回调 → /api/settings/update → 状态 chip 已配置
    const keyInput = all(container).find(
      (element) => data(element, 'key') === 'apiKey' && element.tagName === 'INPUT',
    )
    assert.ok(keyInput, '应有 API Key 输入框')
    keyInput.value = 'sk-test-only'
    keyInput.dispatch('change')
    await waitFor(() => configured === true, '保存 Key')
    await waitFor(() => status.textContent.includes('服务端已读到'), '状态 chip 已配置')
    assert.equal(
      all(container).some((element) => element.textContent === '已配置'),
      true,
      'API Key 字段显示已配置 chip',
    )
    assert.equal(testButton.disabled, false, '已配置后测试连接可点')

    testButton.dispatch('click')
    await waitFor(() => verifyCalls === 1, '调用 /api/ai/verify')
    const detail = all(container).find((element) => data(element, 'role') === 'ai-test-detail')
    assert.ok(detail, '应有测试结论 chip')
    await waitFor(() => detail.textContent.includes('连接成功'), '显示连接成功')
    assert.match(detail.textContent, /fake-model/u)
    assert.equal(detail.hidden, false, '有结论时 chip 可见')

    unmount()
    assert.equal(container.children.length, 0, '卸载后 DOM 清空')
  } finally {
    globalThis.fetch = originalFetch
    globals.document = originalDocument
    globals.window = originalWindow
  }
})

test('AI 分区：选服务商后自动读取模型 / 思考强度 / 最大上下文并自动填入', async () => {
  const { doc, ui } = createSettingsTestUi()
  const globals = globalThis as unknown as { document: unknown; window: unknown }
  const originalDocument = globals.document
  const originalWindow = globals.window
  globals.document = doc
  globals.window = { dispatchEvent: () => {} }
  const originalFetch = globalThis.fetch
  let provider = 'deepseek'
  let revision = 1
  const entry = {
    ns: 'bio-plugin-ai',
    label: 'AI 助手',
    description: '用对话驱动图纸编辑。',
    revision,
    value: {
      provider: 'deepseek',
      baseUrl: '',
      model: '',
      reasoningEffort: '',
      contextWindow: 0,
      apiKey: '',
    },
    user: {},
    secrets: { apiKey: true },
    schema: {
      label: 'AI 助手',
      fields: [
        { key: 'provider', field: { kind: 'select', label: '服务商', default: 'deepseek', values: ['deepseek', 'kimi', 'custom'] } },
        { key: 'baseUrl', field: { kind: 'string', label: '接口地址', default: '' } },
        { key: 'model', field: { kind: 'string', label: '模型', default: '' } },
        { key: 'reasoningEffort', field: { kind: 'string', label: '思考强度', default: '' } },
        { key: 'contextWindow', field: { kind: 'number', label: '最大上下文（tokens）', default: 0 } },
        { key: 'apiKey', field: { kind: 'string', label: 'API Key', default: '', secret: true } },
      ],
    },
  }
  const catalog = {
    deepseek: [
      {
        id: 'deepseek-flash',
        name: 'DeepSeek Flash',
        contextWindow: 1000000,
        reasoningEfforts: ['high', 'max'],
        defaultReasoningEffort: 'high',
      },
    ],
    kimi: [
      {
        id: 'kimi-k3.1-pro',
        name: 'Kimi K3.1 Pro',
        contextWindow: 256000,
        reasoningEfforts: ['low', 'high', 'max'],
        defaultReasoningEffort: 'max',
      },
    ],
  }
  let modelFetches = 0
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/settings') return json({ ok: true, entries: [entry] })
    if (url === '/api/ai/models') {
      modelFetches += 1
      if (provider === 'custom') {
        return json({ ok: false, error: '自定义服务商需要填写接口地址' }, 400)
      }
      return json({
        ok: true,
        provider,
        providerLabel: provider === 'deepseek' ? 'DeepSeek' : 'Kimi',
        model: catalog[provider as keyof typeof catalog][0]!.id,
        latencyMs: 1,
        models: catalog[provider as keyof typeof catalog],
      })
    }
    if (url === '/api/settings/update') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { patch?: Record<string, unknown> }
      entry.value = { ...entry.value, ...(body.patch ?? {}) }
      if (typeof body.patch?.provider === 'string') provider = body.patch.provider
      revision += 1
      entry.revision = revision
      return json({ ok: true, entries: [entry] })
    }
    if (url === '/api/ai/status') {
      return json({
        configured: true,
        provider,
        providerLabel: provider === 'deepseek' ? 'DeepSeek' : 'Kimi',
        model: catalog[provider as keyof typeof catalog][0]!.id,
      })
    }
    throw new Error(`未预期的请求：${url}`)
  }) as typeof fetch

  try {
    const sections = await createPluginSettingsSections().load()
    const aiSection = sections.find((section) => section.id === 'plugin.bio-plugin-ai')
    assert.ok(aiSection, '应有 AI 助手分区')
    const container = doc.createElement('div')
    const unmount = aiSection.render(container as never, { ui } as never)
    const modelSelect = all(container).find(
      (element) => data(element, 'role') === 'ai-model-select',
    )
    const effortSelect = all(container).find(
      (element) => data(element, 'role') === 'ai-reasoning-select',
    )
    assert.ok(modelSelect, '应有模型下拉')
    assert.ok(effortSelect, '应有思考强度下拉')
    await waitFor(() => modelFetches >= 1, '首屏读取模型列表')
    await waitFor(
      () => all(modelSelect).some((element) => element.textContent?.includes('deepseek-flash')),
      '模型下弹出服务商返回的模型',
    )
    assert.equal(
      all(effortSelect).some((element) => element.textContent?.includes('high')),
      true,
      '思考强度下拉来自模型元数据',
    )

    const providerSelect = all(container).find(
      (element) => data(element, 'key') === 'provider' && element.tagName === 'SELECT',
    )
    assert.ok(providerSelect, '应有服务商下拉')
    providerSelect.value = 'kimi'
    providerSelect.dispatch('change')
    await waitFor(() => modelFetches >= 2, '切换服务商后重新读取模型列表')
    await waitFor(
      () => all(modelSelect).some((element) => element.textContent?.includes('kimi-k3.1-pro')),
      '模型列表切换为 Kimi 的模型',
    )
    await waitFor(() => entry.value.model === 'kimi-k3.1-pro', '自动选中 Kimi 默认模型')
    assert.equal(entry.value.contextWindow, 256000, '最大上下文自动填入模型元数据')
    assert.equal(
      all(effortSelect).some((element) => element.textContent?.includes('max')),
      true,
      '思考强度下拉切换为 Kimi 的档位',
    )

    providerSelect.value = 'custom'
    providerSelect.dispatch('change')
    await waitFor(() => provider === 'custom', '切换到自定义服务商')
    await waitFor(
      () => {
        const field = all(container).find(
          (element) => data(element, 'role') === 'ai-manual-model',
        )
        return field !== undefined && field.hidden === false
      },
      '自定义服务商提供手动模型入口',
    )
    const manual = all(container).find(
      (element) => data(element, 'role') === 'ai-manual-model',
    )
    assert.ok(manual, '应有手动模型输入')
    manual.value = 'my-openai-compatible-model'
    manual.dispatch('change')
    await waitFor(() => entry.value.model === 'my-openai-compatible-model', '手动模型写入配置')
    unmount()
    assert.equal(container.children.length, 0, '卸载后 DOM 清空')
  } finally {
    globalThis.fetch = originalFetch
    globals.document = originalDocument
    globals.window = originalWindow
  }
})

test('AI 私网模型地址：提交先弹风险确认，确认后带标记重试；取消则恢复已保存值', async () => {
  const { doc, ui, dialogs } = createSettingsTestUi({
    confirm: async (request: Record<string, unknown>) => {
      dialogs.push(request)
      return dialogs.length === 1
    },
  })
  const globals = globalThis as unknown as {
    document: unknown
    window: { dispatchEvent: () => void }
  }
  const originalDocument = globals.document
  const originalWindow = globals.window
  globals.document = doc
  globals.window = { dispatchEvent: () => {} }
  const originalFetch = globalThis.fetch
  const entry = {
    ns: 'bio-plugin-ai',
    label: 'AI 助手',
    description: '用对话驱动图纸编辑。',
    revision: 0,
    value: { provider: 'custom', baseUrl: 'https://public.example.com/v1', apiKey: '' },
    user: {},
    secrets: { apiKey: false },
    schema: {
      label: 'AI 助手',
      description: '用对话驱动图纸编辑。',
      fields: [
        { key: 'provider', field: { kind: 'select', label: '服务商', default: 'custom', values: ['deepseek', 'custom'] } },
        { key: 'baseUrl', field: { kind: 'string', label: '接口地址', default: '' } },
        { key: 'apiKey', field: { kind: 'string', label: 'API Key', default: '', secret: true } },
      ],
    },
  }
  const updates: Array<Record<string, unknown>> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/settings') return json({ ok: true, entries: [entry] })
    if (url === '/api/settings/update') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        patch?: { baseUrl?: unknown }
        acknowledgePrivateNetwork?: unknown
      }
      updates.push(body as Record<string, unknown>)
      if (
        typeof body.patch?.baseUrl === 'string' &&
        body.patch.baseUrl.startsWith('http://192.168.1.') &&
        body.acknowledgePrivateNetwork !== true
      ) {
        return json(
          {
            ok: false,
            error: '模型接口地址指向私网或本机网络；请确认风险后再保存。',
            code: 'ai-private-network-confirmation-required',
            risk: 'private',
            host: '192.168.1.20',
          },
          409,
        )
      }
      if (typeof body.patch?.baseUrl === 'string') {
        entry.value = { ...entry.value, baseUrl: body.patch.baseUrl }
      }
      entry.revision += 1
      return json({ ok: true, entries: [entry] })
    }
    if (url === '/api/ai/status') {
      return json({
        configured: true,
        provider: 'custom',
        providerLabel: '自定义',
        model: 'mock',
      })
    }
    if (url === '/api/ai/verify') return json({ ok: true, latencyMs: 1 })
    throw new Error(`未预期的请求：${url}`)
  }) as typeof fetch

  try {
    const sections = await createPluginSettingsSections().load()
    const aiSection = sections.find((section) => section.id === 'plugin.bio-plugin-ai')
    assert.ok(aiSection, '应有 AI 助手分区')
    const container = doc.createElement('div')
    const unmount = aiSection.render(container as never, { ui } as never)
    const baseUrlInput = all(container).find(
      (element) => data(element, 'key') === 'baseUrl' && element.tagName === 'INPUT',
    )
    assert.ok(baseUrlInput, '应有接口地址输入')

    baseUrlInput.value = 'http://192.168.1.20:8000/v1'
    baseUrlInput.dispatch('change')
    await waitFor(() => dialogs.length === 1, '私网地址保存前弹出风险确认')
    assert.match(String(dialogs[0]?.title), /确认使用私网模型地址/u)
    assert.match(String(dialogs[0]?.message), /192\.168\.1\.20/u)
    assert.match(String(dialogs[0]?.detail), /明文传输|API Key/u)
    assert.equal(dialogs[0]?.tone, 'danger')
    await waitFor(() => entry.value.baseUrl === 'http://192.168.1.20:8000/v1', '确认后保存私网地址')
    assert.equal(updates.length, 2, '第一次被 409 拦下，确认后重试一次')
    assert.equal(updates[0]?.acknowledgePrivateNetwork, undefined, '未确认时不得携带确认标记')
    assert.equal(updates[1]?.acknowledgePrivateNetwork, true, '确认后重试必须带确认标记')

    // 第二次改成另一个私网地址：这次取消确认，必须回到已保存的地址。
    baseUrlInput.value = 'http://192.168.1.21:8000/v1'
    baseUrlInput.dispatch('change')
    await waitFor(() => dialogs.length === 2, '再次修改私网地址仍要确认')
    await waitFor(
      () => all(container).some((element) => element.textContent?.includes('已取消，未保存')),
      '取消确认的状态提示',
    )
    assert.equal(entry.value.baseUrl, 'http://192.168.1.20:8000/v1', '取消不能改动已保存配置')
    const restored = all(container).find(
      (element) => data(element, 'key') === 'baseUrl' && element.tagName === 'INPUT',
    )
    assert.equal(restored?.value, 'http://192.168.1.20:8000/v1', '取消后输入框恢复已保存值')
    assert.equal(updates.length, 3, '取消后不应再发起确认重试')
    unmount()
  } finally {
    globalThis.fetch = originalFetch
    globals.document = originalDocument
    globals.window = originalWindow
  }
})

test('Python 沙箱分区：首屏状态与下载按钮使用注入的 Button/StatusChip 句柄', async () => {
  const { doc, ui } = createSettingsTestUi()
  const globals = globalThis as unknown as { document: unknown; window: unknown }
  const originalDocument = globals.document
  const originalWindow = globals.window
  globals.document = doc
  globals.window = { dispatchEvent: () => {} }
  const originalFetch = globalThis.fetch
  let installs = 0
  const status = {
    ready: false,
    version: '0.27.5',
    source: 'missing',
    runtimeDir: '/tmp/pyodide',
    totalBytes: 0,
    numpyAvailable: false,
    actionableHint: '缺少核心资产',
  }
  const ready = {
    ...status,
    ready: true,
    source: 'cache',
    totalBytes: 1024,
    numpyAvailable: true,
    actionableHint: '',
  }
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url === '/api/python-sandbox/status') return json({ ok: true, status })
    if (url === '/api/python-sandbox/install') {
      installs += 1
      return new Response(
        `event: result\ndata: ${JSON.stringify({ ok: true, version: '0.27.5', status: ready })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }
    throw new Error(`未预期的请求：${url}`)
  }) as typeof fetch

  try {
    const section = createPythonSandboxSection()
    const container = doc.createElement('div')
    const unmount = section.render(container as never, { ui } as never)
    const statusChip = all(container).find(
      (element) => data(element, 'role') === 'python-sandbox-status',
    )
    assert.ok(statusChip, '应有 Python 沙箱状态 chip')
    await waitFor(() => statusChip.textContent.includes('运行时未就绪'), '首屏状态')

    const install = all(container).find(
      (element) => data(element, 'role') === 'python-sandbox-install',
    )
    assert.ok(install, '应有下载/校验运行时按钮')
    install.dispatch('click')
    await waitFor(() => installs === 1, '点击后发起下载请求')
    await waitFor(
      () => statusChip.textContent.includes('已下载并校验通过'),
      'SSE result 写回状态',
    )
    unmount()
  } finally {
    globalThis.fetch = originalFetch
    globals.document = originalDocument
    globals.window = originalWindow
  }
})

interface DesktopUpdateFixture {
  supported: boolean
  currentVersion: string
  latestVersion: string | null
  hasUpdate: boolean
  downloaded: boolean
  phase: string
  progressPercent: number | null
  checkedAt: string | null
  error: string | null
  autoCheckEnabled: boolean
  unsupportedReason: string | null
}

test('桌面本体更新分区：检查 → 下载 → 退出并安装，并持久化自动检查偏好', async () => {
  const { doc, ui, dialogs } = createSettingsTestUi()
  const globals = globalThis as unknown as {
    document: unknown
    window: unknown
    __BIO_HOST__?: unknown
  }
  const originalDocument = globals.document
  const originalWindow = globals.window
  const originalHost = globals.__BIO_HOST__
  globals.document = doc
  globals.window = { dispatchEvent: () => {} }

  let state: DesktopUpdateFixture = {
    supported: true,
    currentVersion: '0.1.11-nightly.20261225',
    latestVersion: null,
    hasUpdate: false,
    downloaded: false,
    phase: 'idle',
    progressPercent: null,
    checkedAt: null,
    error: null,
    autoCheckEnabled: true,
    unsupportedReason: null,
  }
  const listeners = new Set<(next: DesktopUpdateFixture) => void>()
  let releasePageCalls = 0
  const publish = (patch: Partial<DesktopUpdateFixture>): void => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener(state)
  }
  const desktopUpdater = {
    getState: async () => state,
    check: async () => {
      publish({ phase: 'checking' })
      publish({
        phase: 'available',
        latestVersion: '0.1.11-nightly.20261226',
        hasUpdate: true,
        checkedAt: '2026-12-27T01:00:00.000Z',
      })
      return state
    },
    download: async () => {
      publish({ phase: 'downloading', progressPercent: 42 })
      publish({ phase: 'downloaded', downloaded: true, progressPercent: 100 })
      return state
    },
    install: async () => {
      publish({ phase: 'installing' })
      return state
    },
    setAutoCheck: async (enabled: boolean) => {
      publish({ autoCheckEnabled: enabled })
      return state
    },
    openReleasePage: async () => {
      releasePageCalls += 1
      return { ok: true }
    },
    onState: (listener: (next: DesktopUpdateFixture) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  globals.__BIO_HOST__ = { desktopUpdater }

  const statusChanges: DesktopUpdateFixture[] = []
  try {
    const section = createUpdatesSection({
      onStatusChange: (next: DesktopUpdateFixture) => statusChanges.push(next),
    })
    const container = doc.createElement('div')
    const unmount = section.render(container as never, { ui } as never)
    const status = all(container).find((element) => data(element, 'role') === 'updates-status')
    assert.ok(status, '应有桌面更新状态 chip')
    await waitFor(() => status.textContent.includes('尚未检查桌面本体更新'), '首屏空闲状态')
    assert.equal(status.title, status.textContent, '状态 chip 的 title 应提供完整文案')
    assert.match(container.textContent, /v0\.1\.11-nightly\.20261225/u)

    const autoSwitch = all(container).find(
      (element) => data(element, 'role') === 'updates-auto-check',
    )
    assert.ok(autoSwitch, '应有自动检查开关')
    assert.equal(autoSwitch.getAttribute('aria-checked'), 'true')
    autoSwitch.dispatch('click')
    await waitFor(() => state.autoCheckEnabled === false, '关闭自动检查')
    assert.equal(autoSwitch.getAttribute('aria-checked'), 'false')

    const releaseBtn = all(container).find(
      (element) => data(element, 'role') === 'updates-release-btn',
    )
    assert.ok(releaseBtn, '应有打开发布页的手动兜底入口')
    releaseBtn.dispatch('click')
    await waitFor(() => releasePageCalls === 1, '打开发布页')

    const checkBtn = all(container).find((element) => data(element, 'role') === 'updates-check-btn')
    const applyBtn = all(container).find((element) => data(element, 'role') === 'updates-apply-btn')
    assert.ok(checkBtn, '应有检查更新按钮')
    assert.ok(applyBtn, '应有下载/安装按钮')
    assert.equal(applyBtn.hidden, true, '未发现更新时隐藏下载/安装按钮')

    checkBtn.dispatch('click')
    await waitFor(() => applyBtn.hidden === false, '发现更新后显示下载按钮')
    assert.equal(applyBtn.textContent, '下载更新')
    assert.match(status.textContent, /发现新版本 v0\.1\.11-nightly\.20261226/u)
    assert.equal(dialogs.length, 0, '下载前不应弹退出确认')

    applyBtn.dispatch('click')
    await waitFor(() => applyBtn.textContent === '退出并安装', '下载完成后切换为安装按钮')
    assert.match(status.textContent, /已下载完成/u)
    assert.equal(checkBtn.disabled, false, 'downloaded 态仍允许手动复检更新（ADR-0083 P3-2）')
    assert.equal(
      statusChanges.some((item) => item.hasUpdate === true && item.latestVersion === '0.1.11-nightly.20261226'),
      true,
      '桌面更新状态变化应透传给 onStatusChange 驱动状态栏角标（ADR-0083 P1-1）',
    )

    // 双击「退出并安装」在确认弹窗期间应防重入（仅弹一次确认框，ADR-0083 P2-2）
    applyBtn.dispatch('click')
    applyBtn.dispatch('click')
    await waitFor(() => dialogs.length === 1, '安装前请求退出确认')
    assert.equal(dialogs.length, 1, '双击不应重复弹出退出确认框')
    assert.match(String(dialogs[0]?.message), /退出 BiO 并安装 v0\.1\.11-nightly\.20261226/u)
    await waitFor(() => state.phase === 'installing', '确认后进入安装状态')
    assert.match(status.textContent, /正在退出并安装桌面更新/u)
    assert.equal(applyBtn.hidden, true, '安装中隐藏按钮')
    assert.equal(releaseBtn.disabled, false, '安装中打开发布页兜底按钮绝不禁用（ADR-0083 P0-3）')

    unmount()
    assert.equal(listeners.size, 0, '卸载后取消状态订阅')
    assert.equal(container.children.length, 0, '卸载后 DOM 清空')
  } finally {
    globals.document = originalDocument
    globals.window = originalWindow
    if (originalHost === undefined) {
      Reflect.deleteProperty(globals, '__BIO_HOST__')
    } else {
      globals.__BIO_HOST__ = originalHost
    }
  }
})

/* ───────────────────────── 模型与单位分区（i18n） ───────────────────────── */

test('模型与单位分区：标题/说明随 locale 动态求值，切回中文恢复', () => {
  setLocale('en-US')
  try {
    assert.equal(modelSettings.title, 'Model & units')
    assert.equal(
      modelSettings.description,
      'Platform conventions (L1s shared base services), not owned by any single discipline plugin.',
    )
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(modelSettings.title, '模型与单位')
  assert.equal(
    modelSettings.description,
    '平台级约定（L1s 共享基础服务），不属于任何单个专业插件。',
  )
})

test('设置分区标题/说明是 getter：同一对象切 locale 后立即换成新语言', () => {
  const updates = createUpdatesSection()
  const python = createPythonSandboxSection()
  assert.equal(updates.title, '版本与更新')
  assert.equal(python.title, 'Python 沙箱')
  setLocale('en-US')
  try {
    assert.equal(updates.title, 'Version & Updates')
    assert.equal(python.title, 'Python Sandbox')
    assert.match(updates.description, /desktop or suite updates/u)
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(updates.title, '版本与更新')
})
