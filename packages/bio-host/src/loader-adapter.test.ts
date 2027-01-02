import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { BioProfile, ProfileLayer } from '@building-in-one/bio-core'
import { defineConfig } from '@building-in-one/bio-core'
import type FixturePlugin from './fixtures/plugin.ts'
import type FixturePluginB from './fixtures/plugin-b.ts'
import { createHost } from './host.ts'
import { createProfileRuntime, installLoader } from './loader-adapter.ts'

declare module 'cordis' {
  interface Context {
    /** 夹具插件在运行时注册的服务槽位（`super(ctx, 'fixture')` / `'fixtureB'`）。 */
    fixture?: FixturePlugin
    fixtureB?: FixturePluginB
  }
}

const HERE = import.meta.dirname

/** 一层测试夹具清单。 */
function layer(layerId: string, entries: readonly [string, string][]): ProfileLayer {
  return {
    layerId,
    manifests: entries.map(([id, entry]) => ({ id, entry })),
  }
}

async function harness() {
  const host = createHost()
  await host.start()
  installLoader(host, { root: HERE })
  await new Promise((resolve) => setTimeout(resolve, 100))
  const runtime = createProfileRuntime(host, { root: HERE })
  return { host, runtime }
}

test('装配：profile 的条目被 loader 逐个挂载', async () => {
  const { host, runtime } = await harness()

  const profile: BioProfile = {
    id: 'test',
    name: '测试',
    layers: [layer('base', [['fixture', './fixtures/plugin.ts']])],
  }

  const report = await runtime.apply(profile)

  assert.equal(report.failed.length, 0, `不应有失败：${JSON.stringify(report.failed)}`)
  assert.deepEqual(
    report.applied.map((e) => e.pluginId),
    ['fixture'],
  )
  // 插件真的挂上了：服务槽位存在
  assert.ok(host.ctx.fixture, 'ctx.fixture 应出现')

  await runtime.dispose()
  await host.stop()
})

test('装配：热改配置生效，不需要重建 host', async () => {
  const { host, runtime } = await harness()

  await runtime.apply({
    id: 'test',
    name: '测试',
    layers: [layer('base', [['configurable', './fixtures/configurable-plugin.ts']])],
  })

  const service = () => (host.ctx as unknown as Record<string, { resolved: Record<string, unknown> }>)['configurable']!
  assert.deepEqual(service().resolved, { section: '300x600', levels: 3, material: 'C30' })

  await runtime.updateConfig('configurable', { section: '500x900', levels: 5 })

  assert.deepEqual(
    service().resolved,
    { section: '500x900', levels: 5, material: 'C30' },
    '热改后配置应更新，且未提供的字段仍取默认值',
  )

  await runtime.dispose()
  await host.stop()
})

test('装配：硬依赖缺失时不静默跳过，记入 failed', async () => {
  const { host, runtime } = await harness()

  const report = await runtime.apply({
    id: 'test',
    name: '测试',
    layers: [
      layer('base', [['needs-missing', './fixtures/plugin.ts']]),
    ],
  })
  // 先把 requires 补上：manifest 里 requires 指向不存在的插件
  const layerWithRequires: ProfileLayer = {
    layerId: 'base',
    manifests: [{ id: 'needs-missing', entry: './fixtures/plugin.ts', requires: ['不存在'] }],
  }
  const report2 = await runtime.apply({ id: 't2', name: 't2', layers: [layerWithRequires] })

  assert.ok(report2.failed.length > 0, '硬依赖缺失应记入 failed')
  assert.match(report2.failed[0]!.reason, /不存在/)

  await runtime.dispose()
  await host.stop()
  void report
})

test('装配：软依赖缺失只记降级，仍然装配成功', async () => {
  const { host, runtime } = await harness()

  const report = await runtime.apply({
    id: 'test',
    name: '测试',
    layers: [
      {
        layerId: 'base',
        manifests: [
          { id: 'fixture', entry: './fixtures/plugin.ts', recommends: ['bio-cad'] },
        ],
      },
    ],
  })

  assert.equal(report.applied.length, 1, '软依赖缺失不应阻止装配')
  assert.deepEqual(report.degraded, [{ id: 'fixture', missing: ['bio-cad'] }])
  assert.ok(host.ctx.fixture, '插件应正常挂载')

  await runtime.dispose()
  await host.stop()
})

test('装配：被 profile 禁用的条目不装配，但记入报告', async () => {
  const { host, runtime } = await harness()

  const report = await runtime.apply({
    id: 'test',
    name: '测试',
    layers: [
      layer('base', [['fixture', './fixtures/plugin.ts']]),
      { layerId: '定制', manifests: [{ id: 'fixture', entry: './fixtures/plugin.ts', disabled: true }] },
    ],
  })

  assert.equal(report.applied.length, 0, '禁用项不应装配')
  assert.deepEqual(report.disabled, [{ id: 'fixture', layerId: '定制' }])
  assert.equal(host.ctx.fixture, undefined, '禁用后服务槽位不应存在')

  await runtime.dispose()
  await host.stop()
})

test('装配：dispose 卸载全部条目', async () => {
  const { host, runtime } = await harness()

  await runtime.apply({
    id: 'test',
    name: '测试',
    layers: [
      layer('base', [
        ['fixture', './fixtures/plugin.ts'],
        ['fixtureB', './fixtures/plugin-b.ts'],
      ]),
    ],
  })
  assert.ok(host.ctx.fixture)
  assert.ok(host.ctx.fixtureB)

  await runtime.dispose()
  assert.equal(host.ctx.fixture, undefined, 'dispose 后服务槽位应消失')
  assert.equal(host.ctx.fixtureB, undefined)

  await host.stop()
})

test('实现约定：插件可以用 defineConfig 声明配置并被 loader 校验', async () => {
  // 这一条把 ADR-0013 与 ADR-0014 缝在一起：
  // 设置页的输入（defineConfig）就是这么进到热更新路径的。
  const schema = defineConfig({
    label: '演示',
    fields: { level: { kind: 'number', label: '层级', default: 1, min: 0 } },
  })
  const result = schema['~standard'].validate({ level: 7 })
  // ConfigResult 是可辨识联合：成功分支才有 value，先用成员检查收窄
  if (!('value' in result)) {
    assert.fail(`应校验成功，实际问题：${JSON.stringify(result.issues)}`)
  }
  assert.deepEqual(result.value, { level: 7 })
})
