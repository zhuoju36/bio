/**
 * 设置页「插件市场」分区的 DOM 契约（Node 单测）。
 *
 * 市场只做三件事：展示官方 Addon / 官方插件 / 外部用户插件，并把操作转给
 * 既有 HTTP 路由。这里钉住浏览器侧决策：状态分类、Base Bundle 缺失提示、
 * 内置插件不出现假卸载、操作后刷新已安装状态，以及空/离线/失败态与设置页注册。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import {
  OFFICIAL_BUNDLED_ADDON_ENTRIES,
  createPluginManagerSection,
  createPluginMarketSection,
  createBundleManagerSection,
} from '../public/settings-sections.js'
import { createSettingsTestUi, TestElement } from './settings-test-ui.js'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

type JsonRecord = Record<string, unknown>

interface MarketState {
  plugins: JsonRecord[]
  userPluginErrors: JsonRecord[]
  builtInProfiles: JsonRecord[]
  installedBundles: JsonRecord[]
  availableProfiles: JsonRecord[]
  bundleErrors: JsonRecord[]
  profileId: string
  pluginCatalog: JsonRecord[]
  bundleCatalog: JsonRecord[]
}

interface RenderMarketOptions {
  readonly plugins?: JsonRecord[]
  readonly userPluginErrors?: JsonRecord[]
  readonly builtInProfiles?: JsonRecord[]
  readonly installedBundles?: JsonRecord[]
  readonly availableProfiles?: JsonRecord[]
  readonly bundleErrors?: JsonRecord[]
  readonly profileId?: string
  readonly pluginCatalog?: JsonRecord[]
  readonly bundleCatalog?: JsonRecord[]
  readonly confirmAnswer?: boolean
  readonly onPluginsState?: (url: string, state: MarketState) => Response | undefined
  readonly onPluginCatalog?: (url: string, state: MarketState) => Response | undefined
  readonly onBundleCatalog?: (url: string, state: MarketState) => Response | undefined
  readonly onPost?: (url: string, body: JsonRecord, state: MarketState) => Response
}

interface MarketHarness {
  readonly container: TestElement
  readonly unmount: () => void
  readonly dialogs: { title?: string; message?: string; tone?: string }[]
  readonly calls: { url: string; method: string; body?: unknown }[]
  readonly replacedUrls: string[]
  readonly getReloadCount: () => number
}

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
  while (Date.now() - started < 5000) {
    if (run()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`等待超时：${label}`)
}

const byRole = (root: TestElement, role: string): TestElement | undefined =>
  all(root).find((element) => data(element, 'role') === role)

const marketRows = (root: TestElement, key: 'addonId' | 'pluginId'): TestElement[] =>
  all(root).filter(
    (element) => element.tagName === 'TR' && data(element, key) !== undefined,
  )

const tableByRole = (root: TestElement, role: string): TestElement | undefined =>
  all(root).find((element) => element.tagName === 'TABLE' && data(element, 'role') === role)

const rowsInTable = (
  root: TestElement,
  tableRole: string,
  key: 'addonId' | 'pluginId',
): TestElement[] => {
  const table = tableByRole(root, tableRole)
  if (table === undefined) return []
  return all(table).filter(
    (element) => element.tagName === 'TR' && data(element, key) !== undefined,
  )
}

const findAction = (
  root: TestElement,
  action: string,
  attr?: readonly [string, string],
): TestElement | undefined =>
  all(root).find(
    (element) =>
      element.tagName === 'BUTTON' &&
      data(element, 'action') === action &&
      (attr === undefined || data(element, attr[0]) === attr[1]),
  )

function renderMarket(options: RenderMarketOptions = {}): MarketHarness {
  const { doc, ui, dialogs } = createSettingsTestUi({
    answer: options.confirmAnswer ?? true,
  })
  const globals = globalThis as unknown as {
    document: unknown
    location?: { replace?: (url: string) => void; reload?: () => void } | undefined
  }
  const originalDocument = globals.document
  const originalLocation = globals.location
  const originalFetch = globalThis.fetch

  const state: MarketState = {
    plugins: [...(options.plugins ?? [])],
    userPluginErrors: [...(options.userPluginErrors ?? [])],
    builtInProfiles: [...(options.builtInProfiles ?? [])],
    installedBundles: [...(options.installedBundles ?? [])],
    availableProfiles: [...(options.availableProfiles ?? [])],
    bundleErrors: [...(options.bundleErrors ?? [])],
    profileId: options.profileId ?? 'modeling',
    pluginCatalog: [...(options.pluginCatalog ?? [])],
    bundleCatalog: [...(options.bundleCatalog ?? [])],
  }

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

  const calls: { url: string; method: string; body?: unknown }[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const parsedBody =
      typeof init?.body === 'string' && init.body.trim() !== ''
        ? (JSON.parse(init.body) as JsonRecord)
        : undefined
    calls.push({ url, method, ...(parsedBody !== undefined ? { body: parsedBody } : {}) })

    if (url === '/api/plugins' && method === 'GET') {
      const custom = options.onPluginsState?.(url, state)
      if (custom !== undefined) return custom
      return json({
        ok: true,
        profile: { id: state.profileId, name: '结构设计' },
        plugins: state.plugins,
        userPluginsDir: '/home/test/.bio/plugins',
        userPluginErrors: state.userPluginErrors,
        disabled: state.plugins
          .filter((item) => item['enabled'] === false)
          .map((item) => item['id']),
        warnings: [],
      })
    }
    if (url === '/api/profile' && method === 'GET') {
      return json({ profile: { id: state.profileId, name: '结构设计' } })
    }
    if (url === '/api/bundles' && method === 'GET') {
      return json({
        ok: true,
        bundlesDir: '/tmp/bio-bundles',
        builtInProfiles: state.builtInProfiles,
        installedBundles: state.installedBundles,
        availableProfiles: state.availableProfiles,
        errors: state.bundleErrors,
        warnings: [],
      })
    }
    if (url.startsWith('/api/plugins/catalog') && method === 'GET') {
      const custom = options.onPluginCatalog?.(url, state)
      if (custom !== undefined) return custom
      return json({
        ok: true,
        cached: false,
        stale: false,
        offline: false,
        plugins: state.pluginCatalog,
      })
    }
    if (url.startsWith('/api/bundles/catalog') && method === 'GET') {
      const custom = options.onBundleCatalog?.(url, state)
      if (custom !== undefined) return custom
      return json({
        ok: true,
        cached: false,
        stale: false,
        offline: false,
        bundles: state.bundleCatalog,
      })
    }
    if (url === '/api/health' && method === 'GET') {
      return json({ ok: true })
    }
    if (options.onPost !== undefined) {
      return options.onPost(url, parsedBody ?? {}, state)
    }
    throw new Error(`未预期的请求：${method} ${url}`)
  }) as typeof fetch

  const section = createPluginMarketSection()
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
  }
}

const builtinAiPlugin = {
  id: 'bio-plugin-ai',
  name: 'AI 助手',
  requires: [],
  client: true,
  server: true,
  enabled: true,
  source: 'built-in',
}

const builtinAiCatalogEntry = {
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
  enabled: true,
}

test('官方 Addon：列表字段齐全、缺失 Base Bundle 可安装，并走 /api/bundles/{install,update,remove} 流程', async () => {
  const basePackage = '@building-in-one/bio-bundle-struct'
  const addonPackage = '@building-in-one/bio-bundle-addon-struct-multistory'
  const harness = renderMarket({
    plugins: [builtinAiPlugin],
    pluginCatalog: [],
    profileId: 'arch-scheme',
    installedBundles: [
      {
        id: 'sunlight',
        kind: 'addon',
        name: '日照分析扩展',
        version: '0.1.0',
        source: 'user-package',
        packageName: '@building-in-one/bio-bundle-addon-sunlight',
      },
    ],
    availableProfiles: [{ id: 'arch-scheme', name: '建筑方案' }],
    bundleCatalog: [
      {
        id: 'struct',
        kind: 'base',
        packageName: basePackage,
        name: '结构设计',
        description: '结构分析 Bundle',
        official: true,
        status: 'available',
        installed: false,
      },
      {
        id: 'arch-scheme',
        kind: 'base',
        packageName: '@building-in-one/bio-bundle-arch-scheme',
        name: '建筑方案',
        description: '建筑方案 Bundle',
        official: true,
        status: 'available',
        installed: true,
      },
      {
        id: 'struct-multistory',
        kind: 'addon',
        extends: 'struct',
        packageName: addonPackage,
        name: '多高层扩展',
        description: '多高层结构扩展',
        official: true,
        status: 'available',
        installed: false,
      },
      {
        id: 'sunlight',
        kind: 'addon',
        extends: 'arch-scheme',
        packageName: '@building-in-one/bio-bundle-addon-sunlight',
        name: '日照分析扩展',
        description: '日照分析扩展包',
        official: true,
        status: 'available',
        installed: true,
      },
    ],
    onPost: (url, body, state) => {
      if (url === '/api/bundles/install') {
        if (body['target'] === basePackage) {
          state.installedBundles.push({
            id: 'struct',
            kind: 'base',
            name: '结构设计',
            version: '0.1.0',
            source: 'user-package',
            packageName: basePackage,
          })
          state.availableProfiles.push({ id: 'struct', name: '结构设计' })
        } else if (body['target'] === addonPackage) {
          state.installedBundles.push({
            id: 'struct-multistory',
            kind: 'addon',
            extends: 'struct',
            name: '多高层扩展',
            version: '0.2.0',
            source: 'user-package',
            packageName: addonPackage,
          })
        }
        return json({ ok: true, message: '安装完成。' })
      }
      if (url === '/api/bundles/check-updates') {
        return json({
          ok: true,
          updates: [
            {
              id: 'struct-multistory',
              packageName: addonPackage,
              currentVersion: '0.2.0',
              latestVersion: '0.3.0',
              hasUpdate: true,
            },
          ],
        })
      }
      if (url === '/api/bundles/update') {
        assert.deepEqual(body, { id: 'struct-multistory', confirm: true })
        state.installedBundles = state.installedBundles.map((bundle) =>
          bundle['id'] === 'struct-multistory' ? { ...bundle, version: '0.3.0' } : bundle,
        )
        return json({ ok: true, message: '更新完成。' })
      }
      if (url === '/api/bundles/remove') {
        assert.deepEqual(body, { id: 'struct-multistory', confirm: true })
        state.installedBundles = state.installedBundles.filter(
          (bundle) => bundle['id'] !== 'struct-multistory',
        )
        return json({ ok: true, message: '卸载完成。' })
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })

  const addonRow = (id: string): TestElement | undefined =>
    marketRows(harness.container, 'addonId').find((row) => data(row, 'addonId') === id)

  try {
    await waitFor(
      () =>
        addonRow('struct-multistory') !== undefined && addonRow('sunlight') !== undefined,
      '渲染 Addon 行',
    )

    const multistory = addonRow('struct-multistory')
    assert.ok(multistory)
    const multistoryText = multistory.textContent
    for (const expected of [
      '多高层扩展',
      addonPackage,
      '扩展目标：struct · 结构设计',
      '未安装',
      '安装 Base Bundle',
      '需要 Base Bundle「结构设计」（struct）',
    ]) {
      assert.ok(multistoryText.includes(expected), `Addon 行应包含 ${expected}`)
    }
    assert.ok(findAction(multistory, 'install-addon'), '未安装时应提供安装按钮')
    assert.ok(
      findAction(multistory, 'install-base-bundle', ['bundleId', 'struct']),
      '缺失 Base Bundle 时应在市场内提供安装 Base Bundle 入口',
    )
    assert.equal(findAction(multistory, 'remove-addon'), undefined, '未安装时不应有卸载按钮')

    const sunlight = addonRow('sunlight')
    assert.ok(sunlight)
    assert.ok(sunlight.textContent.includes('v0.1.0'), '已安装 Addon 应显示版本')
    assert.ok(sunlight.textContent.includes('已激活'), 'Base Bundle 当前激活时应显示已激活')
    assert.ok(findAction(sunlight, 'update-addon'), '已安装 npm Addon 应可更新')
    assert.ok(findAction(sunlight, 'remove-addon'), '已安装 Addon 应可卸载')
    assert.equal(
      all(sunlight).some((element) => data(element, 'role') === 'market-addon-base-hint'),
      false,
      'Base Bundle 已安装时不应显示缺失提示',
    )

    // 1. 先装 Base Bundle：同一市场内完成，不需要跳到「Bundle」分区
    findAction(multistory, 'install-base-bundle', ['bundleId', 'struct'])!.dispatch('click')
    await waitFor(
      () =>
        marketRows(harness.container, 'addonId')
          .find((row) => data(row, 'addonId') === 'struct-multistory')
          ?.textContent.includes('需要 Base Bundle') === false,
      'Base Bundle 安装后缺失提示消失',
    )
    assert.deepEqual(
      harness.calls.find(
        (call) => call.url === '/api/bundles/install' && call.method === 'POST',
      )?.body,
      { target: basePackage },
    )
    const afterBase = addonRow('struct-multistory')!
    assert.ok(afterBase.textContent.includes('未安装'), 'Base Bundle 安装后 Addon 仍待安装')
    assert.equal(
      findAction(afterBase, 'install-base-bundle'),
      undefined,
      'Base Bundle 装好后不再显示 Base Bundle 安装按钮',
    )

    // 2. 安装 Addon；成功后刷新已安装状态
    findAction(afterBase, 'install-addon')!.dispatch('click')
    await waitFor(
      () =>
        marketRows(harness.container, 'addonId')
          .find((row) => data(row, 'addonId') === 'struct-multistory')
          ?.textContent.includes('已安装') === true &&
        findAction(addonRow('struct-multistory')!, 'remove-addon') !== undefined,
      'Addon 安装后状态刷新为已安装',
    )
    assert.deepEqual(
      harness.calls.filter((call) => call.url === '/api/bundles/install').at(-1)?.body,
      { target: addonPackage },
    )

    // 3. 检查更新 → 显示可更新目标版本
    byRole(harness.container, 'market-addons-check-updates')!.dispatch('click')
    await waitFor(
      () => addonRow('struct-multistory')?.textContent.includes('v0.3.0') === true,
      '检查更新后显示可更新版本',
    )
    assert.ok(
      addonRow('struct-multistory')?.textContent.includes('可更新'),
      '应显示可更新标记',
    )

    // 4. 更新：确认后 POST /api/bundles/update {id, confirm:true}
    findAction(addonRow('struct-multistory')!, 'update-addon')!.dispatch('click')
    await waitFor(
      () =>
        !addonRow('struct-multistory')?.textContent.includes('可更新') &&
        addonRow('struct-multistory')?.textContent.includes('v0.3.0') === true,
      '更新后版本刷新且可更新标记消失',
    )
    assert.equal(harness.dialogs.length, 1, '更新前应弹确认框')
    assert.match(String(harness.dialogs[0]?.message), /多高层扩展/u)

    // 5. 卸载：danger 确认后刷新列表，回到未安装
    findAction(addonRow('struct-multistory')!, 'remove-addon')!.dispatch('click')
    await waitFor(
      () =>
        addonRow('struct-multistory')?.textContent.includes('未安装') === true &&
        findAction(addonRow('struct-multistory')!, 'install-addon') !== undefined,
      '卸载后刷新为未安装',
    )
    assert.equal(harness.dialogs.length, 2, '卸载前应弹确认框')
    assert.equal(harness.dialogs[1]?.tone, 'danger', '卸载确认使用 danger 语气')
  } finally {
    harness.unmount()
  }
})

test('官方插件：区分内置/已安装/可安装/coming-soon，内置只切换启停，用户插件可安装/更新/卸载', async () => {
  const harness = renderMarket({
    plugins: [
      builtinAiPlugin,
      {
        id: 'bio-plugin-extra',
        name: '扩展工具集',
        requires: [],
        client: true,
        server: false,
        enabled: true,
        source: 'user',
        pluginSource: 'user-package',
        packageName: '@acme/bio-plugin-extra',
        version: '1.0.0',
      },
    ],
    pluginCatalog: [
      builtinAiCatalogEntry,
      {
        id: 'bio-plugin-extra',
        packageName: '@acme/bio-plugin-extra',
        name: '扩展工具集',
        description: '社区扩展插件',
        category: 'utility',
        tags: ['community'],
        official: true,
        status: 'available',
        installed: true,
        installedSource: 'user',
        installedVersion: '1.0.0',
        enabled: true,
      },
      {
        id: 'bio-plugin-community',
        packageName: '@acme/bio-plugin-community',
        name: '社区插件',
        description: '目录里的非官方条目不应出现在官方插件卡片',
        category: 'utility',
        tags: ['community'],
        official: false,
        status: 'available',
        installed: false,
      },
      {
        id: 'bio-plugin-new',
        packageName: '@building-in-one/bio-plugin-new',
        name: '新插件',
        description: '新功能插件',
        category: 'feature',
        tags: ['new'],
        official: true,
        status: 'available',
        installed: false,
      },
      {
        id: 'bio-plugin-soon',
        packageName: '@building-in-one/bio-plugin-soon',
        name: '即将推出插件',
        description: '稍后上线',
        category: 'feature',
        tags: [],
        official: true,
        status: 'coming-soon',
        installed: false,
      },
    ],
    onPost: (url, body, state) => {
      if (url === '/api/plugins/install') {
        assert.deepEqual(body, { target: '@building-in-one/bio-plugin-new' })
        state.plugins.push({
          id: 'bio-plugin-new',
          name: '新插件',
          requires: [],
          client: true,
          server: false,
          enabled: true,
          source: 'user',
          pluginSource: 'user-package',
          packageName: '@building-in-one/bio-plugin-new',
          version: '1.0.0',
        })
        return json({ ok: true, message: '安装完成。' })
      }
      if (url === '/api/plugins/check-updates') {
        return json({
          ok: true,
          updates: [
            {
              id: 'bio-plugin-extra',
              packageName: '@acme/bio-plugin-extra',
              currentVersion: '1.0.0',
              latestVersion: '1.5.0',
              hasUpdate: true,
              source: 'user-package',
            },
          ],
        })
      }
      if (url === '/api/plugins/update') {
        assert.deepEqual(body, { id: 'bio-plugin-extra', confirm: true })
        state.plugins = state.plugins.map((plugin) =>
          plugin['id'] === 'bio-plugin-extra' ? { ...plugin, version: '1.5.0' } : plugin,
        )
        return json({ ok: true, message: '更新完成。' })
      }
      if (url === '/api/plugins/remove') {
        assert.deepEqual(body, { id: 'bio-plugin-extra', confirm: true })
        state.plugins = state.plugins.filter(
          (plugin) => plugin['id'] !== 'bio-plugin-extra',
        )
        return json({ ok: true, message: '卸载完成。' })
      }
      if (url === '/api/plugins/toggle') {
        assert.deepEqual(body, {
          id: 'bio-plugin-ai',
          enabled: false,
          confirm: true,
        })
        return json({ ok: true, reload: true })
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })

  const pluginRow = (id: string): TestElement | undefined =>
    rowsInTable(harness.container, 'market-plugins-table', 'pluginId').find(
      (row) => data(row, 'pluginId') === id,
    )

  try {
    await waitFor(
      () => rowsInTable(harness.container, 'market-plugins-table', 'pluginId').length === 4,
      '渲染插件行',
    )

    const ai = pluginRow('bio-plugin-ai')!
    assert.ok(ai.textContent.includes('已内置'), '内置插件应显示「已内置」')
    assert.ok(findAction(ai, 'toggle-plugin'), '内置插件应提供启用/禁用按钮')
    assert.equal(findAction(ai, 'remove-plugin'), undefined, '内置插件不应出现假卸载')
    assert.equal(findAction(ai, 'update-plugin'), undefined, '内置插件不提供 npm 更新')

    const extra = pluginRow('bio-plugin-extra')!
    assert.ok(extra.textContent.includes('已安装'), '已安装用户插件应显示「已安装」')
    assert.ok(extra.textContent.includes('v1.0.0'), '应显示已安装版本')
    assert.ok(findAction(extra, 'update-plugin'), '已安装插件应可更新')
    assert.ok(findAction(extra, 'remove-plugin'), '已安装插件应可卸载')

    const fresh = pluginRow('bio-plugin-new')!
    assert.ok(fresh.textContent.includes('可安装'), '未安装可用插件应显示「可安装」')
    assert.ok(findAction(fresh, 'install-plugin'), '未安装插件应提供安装按钮')

    const soon = pluginRow('bio-plugin-soon')!
    assert.ok(soon.textContent.includes('即将推出'), 'coming-soon 应显示「即将推出」')
    assert.equal(findAction(soon, 'install-plugin'), undefined, 'coming-soon 不应可安装')
    assert.equal(
      pluginRow('bio-plugin-community'),
      undefined,
      '官方插件卡片只展示 official === true 的目录条目',
    )

    // 安装官方目录里的插件 → 刷新本地已安装状态
    findAction(pluginRow('bio-plugin-new')!, 'install-plugin')!.dispatch('click')
    await waitFor(
      () =>
        pluginRow('bio-plugin-new')?.textContent.includes('已安装') === true &&
        findAction(pluginRow('bio-plugin-new')!, 'remove-plugin') !== undefined,
      '安装后插件行刷新为已安装',
    )
    // 官方插件卡片操作改变了 /api/plugins，外部插件摘要必须同步重算（与插件卡片回执分开）
    await waitFor(
      () =>
        (byRole(harness.container, 'market-external-status')?.textContent ?? '').includes(
          '已加载 2 个外部用户插件',
        ),
      '安装新插件后外部用户插件摘要同步为 2',
    )

    // 检查更新 → 显示目标版本与可更新标记
    byRole(harness.container, 'market-plugins-check-updates')!.dispatch('click')
    await waitFor(
      () => pluginRow('bio-plugin-extra')?.textContent.includes('v1.5.0') === true,
      '检查插件更新后显示最新版本',
    )
    assert.ok(pluginRow('bio-plugin-extra')?.textContent.includes('可更新'))

    // 更新用户插件：带确认，成功后刷新版本
    findAction(pluginRow('bio-plugin-extra')!, 'update-plugin')!.dispatch('click')
    await waitFor(
      () =>
        !pluginRow('bio-plugin-extra')?.textContent.includes('可更新') &&
        pluginRow('bio-plugin-extra')?.textContent.includes('v1.5.0') === true,
      '更新后版本刷新且标记消失',
    )

    // 卸载用户插件：danger 确认后回到可安装
    findAction(pluginRow('bio-plugin-extra')!, 'remove-plugin')!.dispatch('click')
    await waitFor(
      () =>
        pluginRow('bio-plugin-extra')?.textContent.includes('可安装') === true &&
        findAction(pluginRow('bio-plugin-extra')!, 'install-plugin') !== undefined,
      '卸载后回到可安装状态',
    )
    await waitFor(
      () =>
        (byRole(harness.container, 'market-external-status')?.textContent ?? '').includes(
          '已加载 1 个外部用户插件',
        ),
      '卸载用户插件后外部摘要同步为 1',
    )
    assert.equal(harness.dialogs.length, 2, '更新/卸载各弹一次确认')
    assert.equal(harness.dialogs[1]?.tone, 'danger', '卸载确认使用 danger 语气')
    assert.equal(
      harness.calls.some(
        (call) =>
          call.url === '/api/plugins/remove' &&
          (call.body as JsonRecord | undefined)?.['id'] === 'bio-plugin-ai',
      ),
      false,
      '内置插件永远不应发出卸载请求',
    )

    // 内置插件：禁用前确认并走 /api/plugins/toggle；reload:true 触发整页重载
    findAction(pluginRow('bio-plugin-ai')!, 'toggle-plugin')!.dispatch('click')
    await waitFor(() => harness.replacedUrls.includes('/'), '内置插件切换触发整页重载')
    assert.equal(harness.dialogs.length, 3, '内置切换前应弹确认框')
    assert.match(String(harness.dialogs[2]?.message), /重建运行时/u)
  } finally {
    harness.unmount()
  }
})

test('外部用户插件：安装/检查更新/更新/卸载复用现有流程，restartRequired 显露重启按钮', async () => {
  const harness = renderMarket({
    plugins: [
      {
        id: 'ext-beam',
        name: '外部梁插件',
        requires: [],
        client: true,
        server: true,
        enabled: true,
        source: 'user',
        pluginSource: 'user-package',
        packageName: '@acme/bio-plugin-beam',
        version: '1.0.0',
      },
    ],
    onPost: (url, body, state) => {
      if (url === '/api/plugins/install') {
        assert.deepEqual(body, { target: '@acme/bio-plugin-new' })
        state.plugins.push({
          id: 'ext-new',
          name: '新外部插件',
          requires: [],
          client: true,
          server: false,
          enabled: true,
          source: 'user',
          pluginSource: 'user-package',
          packageName: '@acme/bio-plugin-new',
          version: '1.0.0',
        })
        return json({
          ok: true,
          restartRequired: true,
          message: '外部插件安装完成，请点击「重启应用生效」。',
        })
      }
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
              source: 'user-package',
            },
          ],
        })
      }
      if (url === '/api/plugins/update') {
        assert.deepEqual(body, { id: 'ext-beam', confirm: true })
        state.plugins = state.plugins.map((plugin) =>
          plugin['id'] === 'ext-beam' ? { ...plugin, version: '1.2.0' } : plugin,
        )
        return json({ ok: true, message: '外部插件更新完成。' })
      }
      if (url === '/api/plugins/remove') {
        const id = body['id']
        assert.equal(id === 'ext-beam' || id === 'ext-new', true, `意外卸载目标：${String(id)}`)
        state.plugins = state.plugins.filter((plugin) => plugin['id'] !== id)
        return json({ ok: true, message: '外部插件已卸载。' })
      }
      if (url === '/api/system/update/restart') {
        return json({ ok: true, restarting: true }, 202)
      }
      throw new Error(`未预期的 POST：${url}`)
    },
  })

  const externalTable = (): TestElement | undefined =>
    all(harness.container).find(
      (element) =>
        element.tagName === 'TABLE' && data(element, 'role') === 'market-external-table',
    )
  const externalRow = (id: string): TestElement | undefined =>
    all(externalTable() ?? harness.container).find(
      (element) => element.tagName === 'TR' && data(element, 'pluginId') === id,
    )

  try {
    await waitFor(
      () => (externalTable()?.textContent ?? '').includes('外部梁插件'),
      '渲染外部用户插件表',
    )
    assert.ok(
      (externalTable()?.textContent ?? '').includes('@acme/bio-plugin-beam'),
      '应展示外部插件包名',
    )
    assert.ok(
      (externalTable()?.textContent ?? '').includes('v1.0.0'),
      '应展示外部插件版本',
    )

    const restartBtn = byRole(harness.container, 'market-external-restart')!
    assert.equal(restartBtn.hidden, true, '初始不应显示重启按钮')

    // 安装外部插件（restartRequired → 提示重启并刷新列表）
    const input = byRole(harness.container, 'market-external-input')!
    input.value = '@acme/bio-plugin-new'
    input.dispatch('input')
    byRole(harness.container, 'market-external-install')!.dispatch('click')
    await waitFor(
      () => restartBtn.hidden === false && input.value === '',
      '安装返回 restartRequired 后清空输入并显露重启按钮',
    )
    assert.ok(
      (externalTable()?.textContent ?? '').includes('新外部插件'),
      '安装成功后刷新外部插件列表',
    )
    await waitFor(
      () =>
        (byRole(harness.container, 'market-external-status')?.textContent ?? '').includes(
          '已加载 2 个外部用户插件',
        ),
      '安装后外部摘要重算为 2',
    )
    const externalReceipt = byRole(harness.container, 'market-external-receipt')!
    assert.match(externalReceipt.textContent, /重启应用生效/u)

    // 检查更新并更新单行
    byRole(harness.container, 'market-external-check-updates')!.dispatch('click')
    await waitFor(
      () => (externalRow('ext-beam')?.textContent ?? '').includes('v1.2.0'),
      '检查更新后显示可升级版本',
    )
    findAction(externalRow('ext-beam')!, 'update-user-plugin')!.dispatch('click')
    await waitFor(
      () =>
        !(externalRow('ext-beam')?.textContent ?? '').includes('可更新') &&
        (externalRow('ext-beam')?.textContent ?? '').includes('v1.2.0'),
      '更新后版本刷新且标记消失',
    )

    // 卸载单行
    findAction(externalRow('ext-beam')!, 'remove-user-plugin')!.dispatch('click')
    await waitFor(
      () => !(externalTable()?.textContent ?? '').includes('外部梁插件'),
      '卸载后刷新列表',
    )
    await waitFor(
      () =>
        (byRole(harness.container, 'market-external-status')?.textContent ?? '').includes(
          '已加载 1 个外部用户插件',
        ),
      '卸载后外部摘要重算为 1',
    )
    assert.equal(harness.dialogs.length, 2, '更新与卸载各弹一次确认')
    assert.equal(harness.dialogs[1]?.tone, 'danger', '卸载使用 danger 确认')

    // 卸载最后一项后摘要回到空态（回执与摘要分开，摘要必须重算）
    findAction(externalRow('ext-new')!, 'remove-user-plugin')!.dispatch('click')
    await waitFor(
      () =>
        (byRole(harness.container, 'market-external-status')?.textContent ?? '').includes(
          '暂无外部用户插件',
        ),
      '卸载最后一项后外部摘要回到空态',
    )

    // 重启按钮走现有重启+健康检查流程
    restartBtn.dispatch('click')
    await waitFor(() => harness.getReloadCount() === 1, '健康检查通过后触发整页 reload')
  } finally {
    harness.unmount()
  }
})

test('空目录、离线缓存与加载失败：状态条和表内说明都给出明确原因与下一步', async () => {
  const empty = renderMarket({ plugins: [], pluginCatalog: [], bundleCatalog: [] })
  try {
    await waitFor(
      () =>
        (byRole(empty.container, 'market-addons-status')?.textContent ?? '').includes(
          '已加载 4 个官方扩展',
        ),
      '远程目录为空时官方 Addon 兜底条目仍应加载',
    )
    assert.equal(
      marketRows(empty.container, 'addonId').length,
      4,
      '远程 bundles.json 无 addon 时应展示 4 个内置兜底 Addon',
    )
    const addonSearch = byRole(empty.container, 'market-addons-search')!
    addonSearch.value = '不存在的扩展名'
    addonSearch.dispatch('input')
    const addonEmpty = all(empty.container).find(
      (element) =>
        element.tagName === 'TR' && element.textContent.includes('没有匹配当前筛选条件的扩展'),
    )
    assert.ok(addonEmpty, '筛选无匹配时应给出明确空态')

    await waitFor(
      () =>
        (byRole(empty.container, 'market-plugins-status')?.textContent ?? '').includes(
          '已加载 0 个目录插件',
        ),
      '空插件目录加载完成',
    )
    const pluginEmpty = all(empty.container).find(
      (element) => element.tagName === 'TR' && element.textContent.includes('还没有插件'),
    )
    assert.ok(pluginEmpty, '空插件目录应给出原因与「插件管理」入口提示')
    assert.ok(
      pluginEmpty.textContent.includes('插件管理'),
      '空态应提示下一步入口',
    )
    assert.ok(
      (byRole(empty.container, 'market-external-status')?.textContent ?? '').includes(
        '暂无外部用户插件',
      ),
      '外部插件空态应说明可输入包名安装',
    )
  } finally {
    empty.unmount()
  }

  const offline = renderMarket({
    plugins: [builtinAiPlugin],
    pluginCatalog: [],
    bundleCatalog: [
      {
        id: 'struct-multistory',
        kind: 'addon',
        extends: 'struct',
        packageName: '@building-in-one/bio-bundle-addon-struct-multistory',
        name: '多高层扩展',
        description: '多高层结构扩展',
        official: true,
        status: 'available',
        installed: false,
      },
    ],
    onBundleCatalog: (_url, state) =>
      json({
        ok: true,
        cached: true,
        stale: true,
        offline: true,
        message: '拉取最新 Bundle 目录失败，当前展示缓存结果。',
        bundles: state.bundleCatalog,
      }),
    onPluginCatalog: () =>
      json({
        ok: false,
        offline: true,
        message: '无法拉取插件目录（网络不可用）；离线时仍可在上方直接输入 npm 包名安装。',
      }),
  })
  try {
    await waitFor(
      () => marketRows(offline.container, 'addonId').length >= 5,
      '缓存 Addon 仍应可列出',
    )
    const addonStatus = byRole(offline.container, 'market-addons-status')!
    assert.ok(addonStatus.classList.contains('bio-ui-chip--warn'), '缓存态使用 warn')
    assert.match(addonStatus.textContent, /缓存扩展目录/u)

    const pluginStatus = byRole(offline.container, 'market-plugins-status')!
    assert.ok(pluginStatus.classList.contains('bio-ui-chip--warn'), '离线失败使用 warn')
    assert.match(pluginStatus.textContent, /下方「外部用户插件」卡片/u)
    assert.doesNotMatch(
      pluginStatus.textContent,
      /上方直接输入|下方输入 npm 包名/u,
      '离线文案不能指向市场里不存在的输入入口',
    )
    assert.equal(
      marketRows(offline.container, 'pluginId').length,
      0,
      '插件目录未加载时不渲染伪造的插件行',
    )
  } finally {
    offline.unmount()
  }
})

test('加载失败后可重试：刷新按钮重新拉取目录并恢复列表', async () => {
  let pluginFail = true
  let bundleFail = true
  const harness = renderMarket({
    plugins: [builtinAiPlugin],
    pluginCatalog: [
      {
        ...builtinAiCatalogEntry,
      },
    ],
    bundleCatalog: [
      {
        id: 'struct-multistory',
        kind: 'addon',
        extends: 'struct',
        packageName: '@building-in-one/bio-bundle-addon-struct-multistory',
        name: '多高层扩展',
        description: '多高层结构扩展',
        official: true,
        status: 'available',
        installed: false,
      },
    ],
    onPluginCatalog: (_url, state) => {
      if (pluginFail) throw new Error('plugin catalog offline')
      return json({
        ok: true,
        cached: false,
        stale: false,
        offline: false,
        plugins: state.pluginCatalog,
      })
    },
    onBundleCatalog: (_url, state) => {
      if (bundleFail) throw new Error('bundle catalog offline')
      return json({
        ok: true,
        cached: false,
        stale: false,
        offline: false,
        bundles: state.bundleCatalog,
      })
    },
  })

  try {
    await waitFor(
      () =>
        (byRole(harness.container, 'market-plugins-status')?.textContent ?? '').includes(
          'plugin catalog offline',
        ),
      '插件目录失败显示原因',
    )
    await waitFor(
      () =>
        (byRole(harness.container, 'market-addons-status')?.textContent ?? '').includes(
          'bundle catalog offline',
        ),
      'Addon 目录失败显示原因',
    )
    assert.ok(
      byRole(harness.container, 'market-plugins-status')!.classList.contains(
        'bio-ui-chip--error',
      ),
      '加载失败使用 error 语气',
    )

    // 重试：刷新按钮带 refresh=1 重新请求，成功后恢复列表
    pluginFail = false
    bundleFail = false
    const pluginRefresh = byRole(harness.container, 'market-plugins-refresh')!
    assert.equal(pluginRefresh.disabled, false, '失败后刷新按钮应可重试')
    pluginRefresh.dispatch('click')
    await waitFor(
      () =>
        marketRows(harness.container, 'pluginId').length === 1 &&
        (byRole(harness.container, 'market-plugins-status')?.textContent ?? '').includes(
          '已加载 1 个目录插件',
        ),
      '重试后插件目录恢复',
    )
    assert.ok(
      harness.calls.some((call) => call.url === '/api/plugins/catalog?refresh=1'),
      '刷新按钮应强制刷新目录',
    )

    byRole(harness.container, 'market-addons-refresh')!.dispatch('click')
    await waitFor(
      () =>
        marketRows(harness.container, 'addonId').length === 5 &&
        (byRole(harness.container, 'market-addons-status')?.textContent ?? '').includes(
          '已加载 5 个官方扩展',
        ),
      '重试后 Addon 目录恢复',
    )
  } finally {
    harness.unmount()
  }
})

test('官方 Addon 兜底：arch-scheme 捆绑 Addon 只读展示，无安装/更新/卸载动作', async () => {
  const bundledIds = [
    'arch-scheme-sunlight',
    'arch-scheme-site',
    'arch-scheme-metrics',
    'arch-scheme-arch-mass',
  ]
  const assertBundledRows = async (
    harness: MarketHarness,
    packageOverrideId: string | undefined = undefined,
  ): Promise<void> => {
    await waitFor(
      () => marketRows(harness.container, 'addonId').length === 4,
      '渲染 4 个内置捆绑 Addon',
    )
    for (const id of bundledIds) {
      const row = marketRows(harness.container, 'addonId').find(
        (candidate) => data(candidate, 'addonId') === id,
      )
      assert.ok(row, `应展示内置捆绑 Addon ${id}`)
      const text = row.textContent
      assert.ok(text.includes('已内置'), `${id} 应显示已内置状态`)
      assert.ok(
        text.includes('随建筑方案 Bundle 提供'),
        `${id} 应说明随建筑方案 Bundle 提供`,
      )
      assert.equal(text.includes('未安装'), false, `${id} 不得显示未安装`)
      assert.equal(text.includes('等待 Base Bundle'), false, `${id} 不得提示等待 Base Bundle`)
      assert.ok(text.includes('扩展目标：arch-scheme'), `${id} 应显示 extends 目标`)
      for (const action of [
        'install-addon',
        'update-addon',
        'remove-addon',
        'install-base-bundle',
      ]) {
        assert.equal(
          findAction(row, action),
          undefined,
          `${id} 不应提供 ${action} 动作`,
        )
      }
      assert.equal(
        all(row).some((element) => data(element, 'role') === 'market-addon-base-hint'),
        false,
        `${id} 不应提示安装 Base Bundle`,
      )
      if (id === packageOverrideId) {
        assert.ok(text.includes('远程日照'), '远程同 id 条目应覆盖兜底名称')
        assert.ok(text.includes('@override/bio-bundle-addon-sunlight'))
      }
    }
  }

  // 已安装内置 arch-scheme 的真实状态
  const installedBase = renderMarket({
    plugins: [builtinAiPlugin],
    pluginCatalog: [],
    profileId: 'arch-scheme',
    builtInProfiles: [{ id: 'arch-scheme', name: '建筑方案', installed: true }],
    availableProfiles: [{ id: 'arch-scheme', name: '建筑方案' }],
  })
  try {
    await assertBundledRows(installedBase)
    const sunlight = marketRows(installedBase.container, 'addonId').find(
      (row) => data(row, 'addonId') === 'arch-scheme-sunlight',
    )!
    assert.ok(sunlight.textContent.includes('日照分析'))
    assert.ok(sunlight.textContent.includes('@building-in-one/bio-bundle-addon-sunlight'))
    assert.equal(
      installedBase.calls.some((call) => call.url === '/api/bundles/install'),
      false,
      '内置捆绑 Addon 不应触发安装请求',
    )
  } finally {
    installedBase.unmount()
  }

  // 没有 arch-scheme 时也不能把这 4 个 Addon 引导到别的 base 安装
  const missingBase = renderMarket({
    plugins: [],
    pluginCatalog: [],
    profileId: 'modeling',
    builtInProfiles: [{ id: 'arch-scheme', name: '建筑方案', installed: false }],
    availableProfiles: [],
  })
  try {
    await assertBundledRows(missingBase)
  } finally {
    missingBase.unmount()
  }

  // 远程目录同 id 条目覆盖元数据，但仍按内置捆绑只读处理
  const override = renderMarket({
    plugins: [],
    pluginCatalog: [],
    bundleCatalog: [
      {
        id: 'arch-scheme-sunlight',
        kind: 'addon',
        extends: 'arch-scheme',
        packageName: '@override/bio-bundle-addon-sunlight',
        name: '远程日照',
        description: '远程目录覆盖条目',
        official: true,
        status: 'available',
        installed: false,
      },
    ],
  })
  try {
    await assertBundledRows(override, 'arch-scheme-sunlight')
  } finally {
    override.unmount()
  }
})

test('官方 Addon 兜底元数据与各 bundle.json / package.json 对齐', () => {
  const dirs = ['sunlight', 'site', 'metrics', 'arch-mass']
  assert.equal(OFFICIAL_BUNDLED_ADDON_ENTRIES.length, dirs.length)
  for (const dir of dirs) {
    const bundle = JSON.parse(
      readFileSync(
        new URL(`../../../packages/bio-bundle-addon-${dir}/bundle.json`, import.meta.url),
        'utf8',
      ),
    ) as JsonRecord
    const pkg = JSON.parse(
      readFileSync(
        new URL(`../../../packages/bio-bundle-addon-${dir}/package.json`, import.meta.url),
        'utf8',
      ),
    ) as JsonRecord
    const extendsInfo =
      typeof bundle['extends'] === 'object' && bundle['extends'] !== null
        ? (bundle['extends'] as JsonRecord)
        : null
    assert.equal(bundle['kind'], 'addon')
    const entry = OFFICIAL_BUNDLED_ADDON_ENTRIES.find(
      (candidate) => candidate.packageName === pkg['name'],
    )
    assert.ok(entry, `兜底条目应覆盖 ${String(pkg['name'])}`)
    assert.equal(entry.id, bundle['id'], `${dir} 的 id 应与 bundle.json 一致`)
    assert.equal(
      entry.extends,
      extendsInfo?.['bundle'],
      `${dir} 的 extends 应与 bundle.json 一致`,
    )
    assert.equal(
      entry.packageName,
      pkg['name'],
      `${dir} 的 packageName 应与 package.json 一致`,
    )
    assert.equal(entry.kind, 'addon')
    assert.equal(entry.official, true)
  }
})

test('user-dropin 与缺少 npm 包名的已安装插件只保留卸载，不出现更新按钮', async () => {
  const harness = renderMarket({
    plugins: [
      builtinAiPlugin,
      {
        id: 'bio-plugin-dropin',
        name: '本地目录插件',
        requires: [],
        client: true,
        server: false,
        enabled: true,
        source: 'user',
        pluginSource: 'user-dropin',
      },
      {
        id: 'bio-plugin-nopkg',
        name: '无包名插件',
        requires: [],
        client: true,
        server: false,
        enabled: true,
        source: 'user',
        pluginSource: 'user-package',
      },
    ],
    pluginCatalog: [
      builtinAiCatalogEntry,
      {
        id: 'bio-plugin-dropin',
        packageName: '@acme/bio-plugin-dropin',
        name: '本地目录插件',
        description: '本地解包目录安装',
        official: true,
        status: 'available',
        installed: true,
        installedSource: 'user-dropin',
        enabled: true,
      },
      {
        id: 'bio-plugin-nopkg',
        packageName: '@acme/bio-plugin-nopkg',
        name: '无包名插件',
        description: '扫描结果缺少 packageName',
        official: true,
        status: 'available',
        installed: true,
        installedSource: 'user-package',
        enabled: true,
      },
    ],
  })
  const pluginRow = (id: string): TestElement | undefined =>
    rowsInTable(harness.container, 'market-plugins-table', 'pluginId').find(
      (row) => data(row, 'pluginId') === id,
    )
  try {
    await waitFor(
      () =>
        pluginRow('bio-plugin-dropin') !== undefined &&
        pluginRow('bio-plugin-nopkg') !== undefined,
      '渲染 dropin 与无包名插件行',
    )
    for (const id of ['bio-plugin-dropin', 'bio-plugin-nopkg']) {
      const row = pluginRow(id)!
      assert.ok(row.textContent.includes('已安装'), `${id} 应显示已安装`)
      assert.equal(
        findAction(row, 'update-plugin'),
        undefined,
        `${id} 不应出现会被 /api/plugins/update 拒绝的更新按钮`,
      )
      assert.ok(findAction(row, 'remove-plugin'), `${id} 仍应可卸载`)
    }
  } finally {
    harness.unmount()
  }
})

test('离线目录失败：市场文案指向真实的外部插件卡片与 Bundle 入口', async () => {
  const harness = renderMarket({
    plugins: [builtinAiPlugin],
    pluginCatalog: [],
    bundleCatalog: [],
    onBundleCatalog: () =>
      json({
        ok: false,
        offline: true,
        message: '无法拉取 Bundle 目录；离线时仍可在下方输入 npm 包名或本地目录安装。',
      }),
    onPluginCatalog: () =>
      json({
        ok: false,
        offline: true,
        message: '无法拉取插件目录；离线时仍可在上方直接输入 npm 包名安装。',
      }),
  })
  try {
    await waitFor(
      () =>
        (byRole(harness.container, 'market-addons-status')?.textContent ?? '').includes(
          '无法拉取官方扩展目录',
        ),
      'Addon 离线失败文案',
    )
    const addonStatus = byRole(harness.container, 'market-addons-status')!
    assert.ok(addonStatus.classList.contains('bio-ui-chip--warn'))
    assert.ok(addonStatus.textContent.includes('「Bundle」分区'))
    assert.ok(addonStatus.textContent.includes('刷新目录'))
    assert.doesNotMatch(addonStatus.textContent, /下方输入 npm 包名/u)

    const pluginStatus = byRole(harness.container, 'market-plugins-status')!
    assert.ok(pluginStatus.classList.contains('bio-ui-chip--warn'))
    assert.ok(pluginStatus.textContent.includes('下方「外部用户插件」卡片'))
    assert.ok(pluginStatus.textContent.includes('刷新目录'))
    assert.doesNotMatch(pluginStatus.textContent, /上方直接输入/u)
  } finally {
    harness.unmount()
  }
})

test('插件状态刷新失败时保留错误摘要，不被旧 entries 覆盖', async () => {
  let failState = false
  const harness = renderMarket({
    plugins: [
      builtinAiPlugin,
      {
        id: 'ext-beam',
        name: '外部梁插件',
        requires: [],
        client: true,
        server: false,
        enabled: true,
        source: 'user',
        pluginSource: 'user-package',
        packageName: '@acme/bio-plugin-beam',
        version: '1.0.0',
      },
    ],
    pluginCatalog: [],
    onPluginsState: () =>
      failState
        ? json(
            {
              ok: false,
              error: { code: 'state-read-failed', message: '读取插件状态失败' },
            },
            500,
          )
        : undefined,
  })
  try {
    await waitFor(
      () =>
        (byRole(harness.container, 'market-external-status')?.textContent ?? '').includes(
          '已加载 1 个外部用户插件',
        ),
      '初始外部插件摘要加载成功',
    )
    failState = true
    byRole(harness.container, 'market-plugins-refresh')!.dispatch('click')
    await waitFor(
      () =>
        (byRole(harness.container, 'market-external-status')?.textContent ?? '').includes(
          '读取插件状态失败',
        ),
      '状态刷新失败后外部摘要保留错误',
    )
    const summary = byRole(harness.container, 'market-external-status')!
    assert.ok(
      summary.classList.contains('bio-ui-chip--error'),
      '状态刷新失败摘要应使用 error 语气',
    )
    assert.equal(
      summary.textContent.includes('已加载 1 个外部用户插件'),
      false,
      '旧 entries 的成功计数不得覆盖错误摘要',
    )
  } finally {
    harness.unmount()
  }
})

test('英文界面列表分隔符按 locale 处理（确认框中的级联列表）', async () => {
  const { doc, ui, dialogs } = createSettingsTestUi({ answer: true })
  const globals = globalThis as unknown as {
    document: unknown
    location?: unknown
  }
  const originalDocument = globals.document
  const originalLocation = globals.location
  const originalFetch = globalThis.fetch
  globals.document = doc
  globals.location = { replace: () => {}, reload: () => {} }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url === '/api/plugins' && method === 'GET') {
      return json({
        ok: true,
        profile: { id: 'struct', name: 'Struct' },
        plugins: [
          { ...builtinAiPlugin, id: 'a', name: 'Plugin A' },
          { ...builtinAiPlugin, id: 'b', name: 'Plugin B' },
          {
            ...builtinAiPlugin,
            id: 'c',
            name: 'Plugin C',
            requires: ['b'],
          },
          {
            ...builtinAiPlugin,
            id: 'd',
            name: 'Plugin D',
            requires: ['b'],
          },
        ],
        userPluginsDir: '',
        userPluginErrors: [],
        warnings: [],
      })
    }
    if (url === '/api/profile' && method === 'GET') {
      return json({ profile: { id: 'struct', name: 'Struct' } })
    }
    if (url === '/api/bundles' && method === 'GET') {
      return json({
        ok: true,
        bundlesDir: '',
        builtInProfiles: [],
        installedBundles: [],
        availableProfiles: [],
        errors: [],
        warnings: [],
      })
    }
    if (url.startsWith('/api/plugins/catalog') && method === 'GET') {
      return json({
        ok: true,
        cached: false,
        stale: false,
        offline: false,
        plugins: [
          { ...builtinAiCatalogEntry, id: 'b', name: 'Plugin B' },
          { ...builtinAiCatalogEntry, id: 'c', name: 'Plugin C' },
          { ...builtinAiCatalogEntry, id: 'd', name: 'Plugin D' },
        ],
      })
    }
    if (url.startsWith('/api/bundles/catalog') && method === 'GET') {
      return json({
        ok: true,
        cached: false,
        stale: false,
        offline: false,
        bundles: [],
      })
    }
    throw new Error(`未预期的请求：${method} ${url}`)
  }) as typeof fetch
  setLocale('en-US')
  try {
    const section = createPluginMarketSection()
    const container = doc.createElement('div') as unknown as TestElement
    const unmount = section.render(container as never, { ui } as never)
    try {
      await waitFor(
        () =>
          rowsInTable(container, 'market-plugins-table', 'pluginId').some(
            (row) => data(row, 'pluginId') === 'b',
          ),
        '渲染内置插件 b',
      )
      const toggle = findAction(
        rowsInTable(container, 'market-plugins-table', 'pluginId').find(
          (row) => data(row, 'pluginId') === 'b',
        )!,
        'toggle-plugin',
      )!
      toggle.dispatch('click')
      await waitFor(() => dialogs.length === 1, '弹出禁用确认框')
      const message = String(dialogs[0]?.message ?? '')
      assert.ok(message.includes('Plugin C (c)'), `英文级联项应使用英文括号：${message}`)
      assert.ok(message.includes('Plugin D (d)'), `英文级联项应包含第二项：${message}`)
      assert.ok(message.includes(', '), `英文级联列表应使用逗号分隔：${message}`)
      assert.equal(message.includes('、'), false, '英文界面不应出现中文顿号')
    } finally {
      unmount()
    }
  } finally {
    setLocale('zh-CN')
    globals.document = originalDocument
    globals.location = originalLocation
    globalThis.fetch = originalFetch
  }
})

test('设置页注册与 i18n：导出插件市场分区并由 app.js 注册，中英标题正确', () => {
  const section = createPluginMarketSection()
  assert.equal(section.id, 'bio.plugins.market')
  assert.equal(section.group, 'plugin-management')
  assert.equal(section.title, '插件市场')
  assert.equal(typeof section.description, 'string')
  assert.ok(section.description.length > 0, '分区应有说明')
  assert.equal(section.order, 80)
  assert.equal(section.icon, '◈')

  const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  assert.match(
    appSource,
    /createPluginMarketSection\s*,/u,
    'app.js 应从 settings-sections.js 导入插件市场分区工厂',
  )
  assert.match(
    appSource,
    /shell\.registerSettingsSection\(\s*createPluginMarketSection\(\)\s*\)/u,
    'app.js 必须把插件市场注册进设置页',
  )

  setLocale('en-US')
  try {
    const english = createPluginMarketSection()
    assert.equal(english.title, 'Plugin marketplace')
  } finally {
    setLocale('zh-CN')
  }
})

test('设置页分组：插件市场、Bundle、插件管理同属独立的「插件管理」组', () => {
  for (const section of [
    createPluginMarketSection(),
    createBundleManagerSection(),
    createPluginManagerSection(),
  ]) {
    assert.equal(section.group, 'plugin-management', `${section.id} 应归入插件管理组`)
  }
})
