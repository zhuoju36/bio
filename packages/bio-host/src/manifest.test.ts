import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createHost } from './host.ts'
import { resolvePluginEntry, orderManifests, validateManifest } from './manifest.ts'

const FIXTURE = './fixtures/plugin.ts'
const FIXTURE_B = './fixtures/plugin-b.ts'
/** 夹具相对于宿主包源码目录；显式给出解析基准，避免依赖运行时 cwd。 */
const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url))

function makeHost() {
  return createHost({ pluginRoot: PLUGIN_ROOT })
}

test('清单校验：缺 id 或 entry 时显式失败', () => {
  assert.equal(validateManifest({ entry: 'x' }).ok, false)
  assert.equal(validateManifest({ id: 'x' }).ok, false)
  assert.equal(validateManifest('not-an-object').ok, false)
  assert.equal(validateManifest({ id: 'x', entry: 'y' }).ok, true)
})

test('清单校验：非法 trustLevel 被拒绝并给出可选值', () => {
  const result = validateManifest({ id: 'x', entry: 'y', trustLevel: 'boss' })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.match(result.reason, /trustLevel 非法/)
    assert.match(result.reason, /official/)
  }
})

test('清单校验：缺省 trustLevel 视为 community', () => {
  const result = validateManifest({ id: 'x', entry: 'y' })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.manifest.trustLevel, undefined)
  }
})

test('依赖排序：按 requires 做拓扑排序', () => {
  const { ordered, error } = orderManifests([
    { id: 'c', entry: 'c', requires: ['b'] },
    { id: 'b', entry: 'b', requires: ['a'] },
    { id: 'a', entry: 'a' },
  ])
  assert.equal(error, undefined)
  assert.deepEqual(ordered.map((m) => m.id), ['a', 'b', 'c'])
})

test('依赖排序：环与缺失依赖都显式失败', () => {
  const cyclic = orderManifests([
    { id: 'a', entry: 'a', requires: ['b'] },
    { id: 'b', entry: 'b', requires: ['a'] },
  ])
  assert.match(cyclic.error ?? '', /环/)

  const missing = orderManifests([{ id: 'a', entry: 'a', requires: ['ghost'] }])
  assert.match(missing.error ?? '', /不在清单中/)

  const duplicated = orderManifests([
    { id: 'a', entry: 'a' },
    { id: 'a', entry: 'a' },
  ])
  assert.match(duplicated.error ?? '', /重复/)
})

test('装载：插件被加载并登记到插件注册表', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([
    { id: 'fixture', entry: FIXTURE, name: '夹具插件', trustLevel: 'official', capabilities: ['test'] },
  ])

  assert.equal(outcomes.length, 1)
  assert.equal(outcomes[0]!.status, 'loaded')
  assert.equal(outcomes[0]!.trustLevel, 'official')

  const registered = host.bio.plugins.get('fixture')
  assert.ok(registered)
  assert.equal(registered!.name, '夹具插件')
  assert.deepEqual(registered!.capabilities, ['test'])

  await host.stop()
})

test('装载：契约版本不匹配的插件被跳过并说明原因', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([
    { id: 'old', entry: FIXTURE, sdkRange: '^99.0.0' },
  ])

  assert.equal(outcomes[0]!.status, 'skipped')
  assert.match(outcomes[0]!.reason ?? '', /不满足/)

  await host.stop()
})

test('装载：被禁用的插件被跳过', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([{ id: 'off', entry: FIXTURE, disabled: true }])

  assert.equal(outcomes[0]!.status, 'skipped')
  assert.equal(outcomes[0]!.reason, '已被禁用')

  await host.stop()
})

test('装载：入口模块不存在时如实报告失败', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([{ id: 'ghost', entry: './fixtures/does-not-exist.ts' }])

  assert.equal(outcomes[0]!.status, 'failed')
  assert.ok(outcomes[0]!.reason)

  await host.stop()
})

test('装载：清单非法时失败且不影响其他插件', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([
    { entry: FIXTURE },
    { id: 'fixture', entry: FIXTURE },
  ])

  assert.equal(outcomes.length, 2)
  assert.equal(outcomes[0]!.status, 'failed')
  assert.equal(outcomes[1]!.status, 'loaded')

  await host.stop()
})

test('装载：插件声明的 provides 被登记，供其它插件与 UI 发现', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([
    {
      id: 'ui-base',
      entry: FIXTURE,
      trustLevel: 'official',
      capabilities: ['ui.components'],
      provides: ['ui.components.axis', 'ui.components.floor'],
    },
  ])

  assert.equal(outcomes[0]!.status, 'loaded')
  const registered = host.bio.plugins.get('ui-base')
  assert.deepEqual(registered!.provides, ['ui.components.axis', 'ui.components.floor'])
  // capabilities 是能力标签，provides 是服务槽位，两者分开登记
  assert.deepEqual(registered!.capabilities, ['ui.components'])

  await host.stop()
})

test('清单校验：provides 非字符串数组时被拒绝', () => {
  const result = validateManifest({ id: 'x', entry: 'y', provides: [1, 2] })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.reason, /provides 必须是字符串数组/)
})

test('软依赖：recommends 缺失时降级装载并如实报告', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([
    { id: 'struct-model', entry: FIXTURE, recommends: ['bio-cad'] },
  ])

  assert.equal(outcomes[0]!.status, 'loaded', '软依赖缺失不应导致装载失败')
  assert.deepEqual(outcomes[0]!.degraded, ['bio-cad'], '必须如实报告降级')

  await host.stop()
})

test('软依赖：recommends 满足时不报降级，且被推荐者先装载', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([
    { id: 'struct-model', entry: FIXTURE, recommends: ['bio-cad'] },
    { id: 'bio-cad', entry: FIXTURE_B },
  ])

  const byId = Object.fromEntries(outcomes.map((o) => [o.id, o]))
  assert.equal(byId['bio-cad']!.status, 'loaded')
  assert.equal(byId['struct-model']!.status, 'loaded')
  assert.equal(byId['struct-model']!.degraded, undefined, '依赖已满足，不应报降级')

  await host.stop()
})

test('软依赖：硬依赖缺失仍然失败（与 recommends 语义区分）', async () => {
  const host = makeHost()
  await host.start()

  const outcomes = await host.load([
    { id: 'struct-model', entry: FIXTURE, requires: ['bio-cad'] },
  ])

  assert.equal(outcomes[0]!.status, 'failed')
  assert.match(outcomes[0]!.reason ?? '', /不在清单中/)

  await host.stop()
})

test('清单校验：recommends 非字符串数组时被拒绝', () => {
  const result = validateManifest({ id: 'x', entry: 'y', recommends: [1] })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.reason, /recommends 必须是字符串数组/)
})

test('两锚点解析：profile 目录优先于应用根', () => {
  // 两个锚点都能解析 ./fixtures/plugin.ts 时，取第一个
  const first = resolvePluginEntry('./fixtures/plugin.ts', [PLUGIN_ROOT, process.cwd()])
  assert.match(first, /^file:/)
  assert.ok(first.includes('plugin.ts'))
})

test('两锚点解析：第一个锚点缺文件时回落到第二个', () => {
  const bogus = resolve(PLUGIN_ROOT, '不存在的目录')
  const resolved = resolvePluginEntry('./fixtures/plugin.ts', [bogus, PLUGIN_ROOT])
  assert.ok(resolved.includes(PLUGIN_ROOT.replace(/\\/g, '/')), '应选用第二个锚点')
})

test('两锚点解析：全部失败时列出试过的每个锚点', () => {
  const a = resolve(PLUGIN_ROOT, '不存在A')
  const b = resolve(PLUGIN_ROOT, '不存在B')
  assert.throws(
    () => resolvePluginEntry('./nope.ts', [a, b]),
    (error: unknown) => {
      const message = String((error as Error).message)
      return message.includes(a) && message.includes(b)
    },
    '错误信息应列出全部锚点',
  )
})

test('两锚点解析：包名解析也按锚点顺序尝试', () => {
  // @building-in-one/bio-core 装在仓库根，从宿主包目录应能沿两锚点解析到
  const resolved = resolvePluginEntry('@building-in-one/bio-core', [PLUGIN_ROOT])
  assert.match(resolved, /^file:/)
})

test('两锚点解析：空锚点列表显式报错', () => {
  assert.throws(() => resolvePluginEntry('./x.ts', []), /至少需要一个锚点/)
})
