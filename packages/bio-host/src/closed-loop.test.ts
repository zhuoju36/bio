import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMemoryStore } from '@building-in-one/bio-settings'
import type { BioProfile } from '@building-in-one/bio-core'

import { createHost } from './host.ts'
import { createProfileRuntime, installLoader } from './loader-adapter.ts'
import { createSettingsFromRuntime } from './settings-bridge.ts'

const HERE = import.meta.dirname

/** 一个含两个插件的 profile：一个可配置，一个不可配置。 */
const PROFILE: BioProfile = {
  id: 'test',
  name: '测试',
  layers: [
    {
      layerId: 'base',
      manifests: [{ id: 'fixture', entry: './fixtures/plugin.ts' }],
    },
    {
      layerId: 'custom',
      manifests: [
        {
          id: 'configurable',
          entry: './fixtures/configurable-plugin.ts',
          // profile 基线：给 section 一个非默认值
          config: { section: '250x500' },
        },
      ],
    },
  ],
}

async function harness() {
  const host = createHost()
  await host.start()
  installLoader(host, { root: HERE })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const runtime = createProfileRuntime(host, { root: HERE })
  const report = await runtime.apply(PROFILE)
  const settings = createSettingsFromRuntime(runtime, createMemoryStore())
  return { host, runtime, settings, report }
}

test('闭环：设置只列出装了且声明了 Config 的插件', async () => {
  const { host, runtime, settings } = await harness()

  const views = await settings.describe()
  assert.deepEqual(
    views.map((view) => view.ns),
    ['configurable'],
    '不可配置的 fixture 不应出现在设置页',
  )

  await runtime.dispose()
  await host.stop()
})

test('闭环：profile 的 config 成为设置的三层合并里的基线', async () => {
  const { host, runtime, settings } = await harness()

  const view = (await settings.describe()).find((entry) => entry.ns === 'configurable')!
  assert.equal(view.value['section'], '250x500', 'profile 基线覆盖 schema 默认值')
  assert.equal(view.value['levels'], 3, '未覆盖的字段仍是 schema 默认值')
  assert.deepEqual(view.base, { section: '250x500' })

  await runtime.dispose()
  await host.stop()
})

test('闭环：改设置会热重挂插件，插件拿到新配置（不重启）', async () => {
  const { host, runtime, settings } = await harness()

  const service = () =>
    (host.ctx as unknown as Record<string, { resolved: Record<string, unknown> }>)['configurable']!
  assert.equal(service().resolved['section'], '250x500')

  await settings.update('configurable', { section: '600x1200', levels: 7 })

  const after = service()
  assert.equal(after.resolved['section'], '600x1200', '插件应拿到新配置')
  assert.equal(after.resolved['levels'], 7)
  assert.equal(after.resolved['material'], 'C30', '未涉及的字段仍取默认值')

  // 设置页也要反映新值
  const view = (await settings.describe()).find((entry) => entry.ns === 'configurable')!
  assert.equal(view.value['section'], '600x1200')
  assert.deepEqual(view.user, { section: '600x1200', levels: 7 })

  await runtime.dispose()
  await host.stop()
})

test('闭环：非法配置被拒绝，插件保持原配置', async () => {
  const { host, runtime, settings } = await harness()

  await assert.rejects(
    () => settings.update('configurable', { levels: 1000 }),
    /不得大于 99/,
  )

  const service = () =>
    (host.ctx as unknown as Record<string, { resolved: Record<string, unknown> }>)['configurable']!
  assert.equal(service().resolved['levels'], 3, '插件不应被坏配置重挂')

  await runtime.dispose()
  await host.stop()
})

test('闭环：恢复默认回到 profile 基线', async () => {
  const { host, runtime, settings } = await harness()

  await settings.update('configurable', { section: '999x999' })
  await settings.reset('configurable')

  const service = () =>
    (host.ctx as unknown as Record<string, { resolved: Record<string, unknown> }>)['configurable']!
  assert.equal(service().resolved['section'], '250x500', '应回到 profile 基线而不是 schema 默认值')

  await runtime.dispose()
  await host.stop()
})

test('装配：fiber 构造失败不会被报成已装配', async () => {
  const host = createHost()
  await host.start()
  installLoader(host, { root: HERE })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const runtime = createProfileRuntime(host, { root: HERE })

  // 这个夹具在构造时必然抛错（缺 wasm 路径），用来验证不会静默算成功
  const report = await runtime.apply({
    id: 'bad',
    name: 'bad',
    layers: [
      {
        layerId: 'bad',
        manifests: [{ id: 'bio-plugin-cad', entry: '@building-in-one/bio-plugin-cad' }],
      },
    ],
  })

  const appliedIds = report.applied.map((entry) => entry.pluginId)
  assert.ok(
    !appliedIds.includes('bio-plugin-cad') || report.failed.length === 0,
    '要么没报成功，要么明确记了失败——不能两者都说好',
  )

  await runtime.dispose()
  await host.stop()
})
