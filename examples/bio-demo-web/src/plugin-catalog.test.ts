import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PluginCatalogClient,
  BundleCatalogClient,
  parsePluginCatalogPayload,
  parseBundleCatalogPayload,
} from './plugin-catalog.ts'

test('parsePluginCatalogPayload：校验 schemaVersion 并过滤非法包名与危险链接', () => {
  const bad = parsePluginCatalogPayload({ schemaVersion: 2, plugins: [] })
  assert.equal(bad.ok, false)

  const parsed = parsePluginCatalogPayload({
    schemaVersion: 1,
    updatedAt: '2026-12-02T00:00:00Z',
    plugins: [
      {
        id: 'bio-plugin-ai',
        packageName: '@building-in-one/bio-plugin-ai',
        name: 'AI 助手',
        nameEn: 'AI Assistant',
        description: '对话式工程副驾驶',
        category: 'ai',
        tags: ['ai', 'copilot'],
        official: true,
        homepage: 'https://github.com/zhuoju36/bio',
        status: 'available',
      },
      {
        id: 'bio-plugin-xss',
        packageName: '@example/bio-plugin-xss',
        name: 'XSS 测试',
        description: '应剥离 javascript: 链接',
        homepage: 'javascript:alert(1)',
        status: 'coming-soon',
      },
      {
        id: '../escape',
        packageName: '@example/bad',
        name: '非法 ID',
        description: '应被丢弃',
      },
      {
        id: 'bad-pkg',
        packageName: 'pkg && rm -rf /',
        name: '非法包名',
        description: '应被丢弃',
      },
    ],
  })

  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.plugins.length, 2)
  assert.equal(parsed.plugins[0]?.id, 'bio-plugin-ai')
  assert.equal(parsed.plugins[0]?.homepage, 'https://github.com/zhuoju36/bio')
  assert.equal(parsed.plugins[1]?.id, 'bio-plugin-xss')
  assert.equal(parsed.plugins[1]?.homepage, undefined)
  assert.equal(parsed.plugins[1]?.status, 'coming-soon')
})

test('PluginCatalogClient：命中 TTL 缓存、支持 forceRefresh、离线时回退到 stale 缓存', async () => {
  let calls = 0
  let failNext = false
  let nowMs = 1_000

  const client = new PluginCatalogClient({
    defaultUrl: 'https://example.test/plugins.json',
    cacheTtlMs: 60_000,
    now: () => nowMs,
    fetchImpl: async () => {
      calls += 1
      if (failNext) throw new Error('network down')
      return new Response(
        JSON.stringify({
          schemaVersion: 1,
          updatedAt: '2026-12-02T00:00:00Z',
          plugins: [
            {
              id: 'bio-plugin-ai',
              packageName: '@building-in-one/bio-plugin-ai',
              name: 'AI 助手',
              description: '工程副驾驶',
              category: 'ai',
              official: true,
              status: 'available',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
  })

  const first = await client.fetchCatalog()
  assert.equal(first.ok, true)
  assert.equal(first.cached, false)
  assert.equal(first.plugins.length, 1)
  assert.equal(calls, 1)

  // TTL 内命中缓存
  nowMs += 10_000
  const second = await client.fetchCatalog()
  assert.equal(second.ok, true)
  assert.equal(second.cached, true)
  assert.equal(second.stale, false)
  assert.equal(calls, 1)

  // 强制刷新且断网：回退到 stale 缓存
  failNext = true
  const third = await client.fetchCatalog({ forceRefresh: true })
  assert.equal(third.ok, true)
  assert.equal(third.cached, true)
  assert.equal(third.stale, true)
  assert.equal(third.offline, true)
  assert.equal(third.plugins.length, 1)
  assert.equal(calls, 2)

  // 拒绝非 http/https 地址
  const badUrl = await client.fetchCatalog({ url: 'file:///etc/passwd' })
  assert.equal(badUrl.ok, false)
  assert.equal(badUrl.plugins.length, 0)
})

test('parseBundleCatalogPayload 与 BundleCatalogClient：校验 addon extends 并拉取 Bundle 目录', async () => {
  const parsed = parseBundleCatalogPayload({
    schemaVersion: 1,
    updatedAt: '2026-12-14T00:00:00Z',
    bundles: [
      {
        id: 'struct',
        packageName: '@building-in-one/bio-bundle-struct',
        kind: 'base',
        name: '结构设计',
        description: '结构工作台 Profile',
        category: 'structural',
        official: true,
        status: 'available',
      },
      {
        id: 'broken-addon',
        packageName: '@example/broken-addon',
        kind: 'addon',
        name: '缺少 extends 的 Addon',
        description: '应被丢弃',
      },
    ],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.bundles.length, 1)
  assert.equal(parsed.bundles[0]?.kind, 'base')

  const client = new BundleCatalogClient({
    defaultUrl: 'https://example.test/bundles.json',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          bundles: [
            {
              id: 'modeling',
              packageName: '@building-in-one/bio-bundle-modeling',
              kind: 'base',
              name: '三维建模',
              description: '三维建模工作台',
              official: true,
              status: 'available',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  })
  const res = await client.fetchCatalog()
  assert.equal(res.ok, true)
  assert.equal(res.bundles.length, 1)
  assert.equal(res.bundles[0]?.id, 'modeling')
})

test('外站旧目录：suites 字段与 bio-suite-* 包名只在数据边界映射为 Bundle', () => {
  const parsed = parseBundleCatalogPayload({
    schemaVersion: 1,
    suites: [
      {
        id: 'struct',
        packageName: '@building-in-one/bio-suite-struct',
        kind: 'base',
        name: '结构设计',
        description: '结构设计工作台',
        official: true,
        status: 'available',
      },
    ],
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.bundles.length, 1)
  assert.equal(parsed.bundles[0]?.packageName, '@building-in-one/bio-bundle-struct')
})
