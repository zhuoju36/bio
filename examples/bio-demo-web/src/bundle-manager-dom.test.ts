/**
 * 设置页「Bundle」分区的 DOM 契约（Node 单测）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBundleManagerSection } from '../public/settings-sections.js'
import { createSettingsTestUi, TestElement } from './settings-test-ui.js'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const sse = (events: Array<{ readonly event: string; readonly data: unknown }>): Response => {
  const payload = events
    .map((item) => `event: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`)
    .join('')
  return new Response(payload, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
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
  while (Date.now() - started < 3000) {
    if (run()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`等待超时：${label}`)
}

test('createBundleManagerSection: 渲染 Bundle 表、按需加载商店、SSE 安装与切换工作台', async () => {
  const { doc, ui, dialogs } = createSettingsTestUi()
  const globals = globalThis as unknown as {
    document: unknown
    location: unknown
  }
  const originalDocument = globals.document
  const originalLocation = globals.location
  const originalFetch = globalThis.fetch

  const replacedUrls: string[] = []
  globals.document = doc
  globals.location = {
    replace: (url: string) => {
      replacedUrls.push(url)
    },
    reload: () => {},
  }

  let installedBundles = [
    {
      id: 'modeling',
      kind: 'base',
      name: '三维建模',
      version: '0.1.1',
      description: '三维建模工作台',
      officialVerified: true,
      source: 'user-package',
      packageName: '@building-in-one/bio-bundle-modeling',
    },
  ]
  const requests: Array<{ readonly url: string; readonly body?: unknown }> = []

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const parsedBody =
      typeof init?.body === 'string' && init.body.trim() !== ''
        ? (JSON.parse(init.body) as unknown)
        : undefined
    requests.push({ url, ...(parsedBody !== undefined ? { body: parsedBody } : {}) })

    if (url === '/api/bundles') {
      return json({
        ok: true,
        bundlesDir: '/tmp/bio-bundles',
        builtInProfiles: [
          { id: 'modeling', name: '三维建模', description: '三维建模', installed: true },
          { id: 'struct', name: '结构设计', description: '结构设计', installed: false },
        ],
        installedBundles,
        availableProfiles: installedBundles.map((s) => ({ id: s.id, name: s.name })),
        errors: [],
        warnings: [],
      })
    }
    if (url === '/api/profile') {
      return json({ profile: { id: 'modeling', name: '三维建模' } })
    }
    if (url === '/api/bundles/catalog') {
      return json({
        ok: true,
        cached: false,
        stale: false,
        offline: false,
        bundles: [
          {
            id: 'modeling',
            packageName: '@building-in-one/bio-bundle-modeling',
            kind: 'base',
            name: '三维建模',
            description: '三维建模工作台',
            official: true,
            status: 'available',
            installed: true,
            active: true,
          },
          {
            id: 'struct',
            packageName: '@building-in-one/bio-bundle-struct',
            kind: 'base',
            name: '结构设计',
            description: 'fem-rs 结构分析 Bundle',
            official: true,
            status: 'available',
            installed: false,
            active: false,
          },
        ],
      })
    }
    if (url === '/api/bundles/install') {
      installedBundles = [
        ...installedBundles,
        {
          id: 'struct',
          kind: 'base',
          name: '结构设计',
          version: '0.1.1',
          description: '结构设计',
          officialVerified: true,
          source: 'user-package',
          packageName: '@building-in-one/bio-bundle-struct',
        },
      ]
      return sse([
        { event: 'progress', data: { detail: '正在安装 @building-in-one/bio-bundle-struct…' } },
        { event: 'result', data: { ok: true, restartRequired: false, message: '结构 Bundle 安装完成。' } },
      ])
    }
    if (url === '/api/profile/switch') {
      return json({ ok: true, profileId: 'struct', reload: true })
    }
    throw new Error(`Unexpected fetch URL: ${url}`)
  }) as typeof fetch

  try {
    const container = doc.createElement('div') as unknown as TestElement
    const section = createBundleManagerSection()
    const unmount = section.render(container as never, { ui })

    await waitFor(
      () => all(container).some((el) => data(el, 'bundleId') === 'struct'),
      'bundles table renders struct row',
    )

    // 加载商店目录
    const loadCatalogBtn = all(container).find((el) => data(el, 'role') === 'bundle-catalog-load-btn')
    assert.ok(loadCatalogBtn)
    loadCatalogBtn.dispatch('click')

    await waitFor(
      () =>
        all(container).some(
          (el) =>
            data(el, 'action') === 'install-catalog-bundle' &&
            data(el, 'packageName') === '@building-in-one/bio-bundle-struct',
        ),
      'catalog table renders struct install button',
    )

    // 点击商店安装按钮
    const catalogInstallBtn = all(container).find(
      (el) =>
        data(el, 'action') === 'install-catalog-bundle' &&
        data(el, 'packageName') === '@building-in-one/bio-bundle-struct',
    )
    assert.ok(catalogInstallBtn)
    catalogInstallBtn.dispatch('click')

    await waitFor(
      () =>
        all(container).some(
          (el) => data(el, 'action') === 'switch-bundle' && data(el, 'bundleId') === 'struct',
        ),
      'struct bundle becomes installed and switchable',
    )

    // 点击切换到结构设计
    const switchBtn = all(container).find(
      (el) => data(el, 'action') === 'switch-bundle' && data(el, 'bundleId') === 'struct',
    )
    assert.ok(switchBtn)
    switchBtn.dispatch('click')

    await waitFor(() => replacedUrls.length > 0, 'profile switch reloads page')
    assert.deepEqual(replacedUrls, ['/'])
    assert.equal(dialogs.length, 1)

    const switchReq = requests.find((r) => r.url === '/api/profile/switch')
    assert.deepEqual(switchReq?.body, { profileId: 'struct', confirm: true })

    unmount?.()
  } finally {
    globalThis.fetch = originalFetch
    globals.document = originalDocument
    globals.location = originalLocation
  }
})
