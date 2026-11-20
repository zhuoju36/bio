import assert from 'node:assert/strict'
import { test } from 'node:test'

import ConfigurablePlugin, { CONFIG_SPEC } from './fixtures/configurable-plugin.ts'
import { createHost } from './host.ts'

declare module 'cordis' {
  interface Context {
    /** 夹具插件在运行时注册的服务槽位（插件内 `super(ctx, 'configurable')`）。 */
    configurable?: ConfigurablePlugin
  }
}

test('cordis 接受 bio 的零依赖 schema 作为 Component.Config', async () => {
  const host = createHost()
  await host.start()

  // 只给部分配置，其余应被补上默认值
  const fiber = host.use(ConfigurablePlugin, { section: '400x800' })
  await fiber

  const service = host.ctx.configurable
  assert.ok(service, 'ctx.configurable 应出现')
  assert.deepEqual(service.resolved, {
    section: '400x800',
    levels: 3,
    material: 'C30',
  })

  await host.stop()
})

test('cordis 拒绝不合法配置（异步失败，不是静默放行）', async () => {
  const host = createHost()
  await host.start()

  // cordis 的 fiber 失败是异步的：use() 返回 thenable，拒绝时才算失败。
  // 关键不在于"同步抛"，而在于**不合法配置不会静默通过**。
  await assert.rejects(
    async () => {
      await host.use(ConfigurablePlugin, { levels: '不是数字' })
    },
    /levels/,
  )

  await host.stop()
})

test('schema 可描述成表单（设置页的输入）', () => {
  const described = CONFIG_SPEC.describe()
  assert.equal(described.label, '可配置插件')
  assert.equal(described.fields.length, 3)
  // 表单描述必须能过 JSON 往返——它要发给浏览器
  assert.deepEqual(JSON.parse(JSON.stringify(described)), described)
})

test('volatile 字段可热改，非 volatile 需重算', () => {
  assert.equal(CONFIG_SPEC.isVolatile(['section']), true)
  assert.equal(CONFIG_SPEC.isVolatile(['levels']), false)
})
