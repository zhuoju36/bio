/**
 * `plugin-services.ts` 的语义测试（ADR-0065 §2）。
 *
 * 这一层是插件之间的唯一跨插件通道，所以测试钉的是**契约**而不是实现：
 * 发布/取、撤销幂等、重复发布抛错、订阅立即回调、撤销回调 undefined、
 * 监听方抛错隔离、id 形状校验、撤销后别的插件可重新发布。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPluginServices, isPluginServiceId } from './plugin-services.ts'

test('发布/取/ids：发布后可取到同一个值，ids 按字典序且只读', () => {
  const services = createPluginServices()
  const context = Object.freeze({ lat: 31.2, lng: 121.5 })
  const revoke = services.provide('site.context.v1', context)

  assert.equal(services.get('site.context.v1'), context)
  assert.equal(services.get('site.missing.v1'), undefined)
  assert.deepEqual(services.ids(), ['site.context.v1'])

  services.provide('metrics.summary.v1', { far: 2.1 })
  assert.deepEqual(services.ids(), ['metrics.summary.v1', 'site.context.v1'])
  revoke()
})

test('撤销：幂等；撤销后 get 返回 undefined，订阅方只收到一次 undefined', () => {
  const services = createPluginServices()
  const values: (unknown)[] = []
  services.subscribe('site.context.v1', (value) => values.push(value))
  const revoke = services.provide('site.context.v1', { version: 1 })
  assert.equal(values.length, 1)

  revoke()
  assert.equal(services.get('site.context.v1'), undefined)
  assert.deepEqual(values, [{ version: 1 }, undefined])
  assert.deepEqual(services.ids(), [])

  // 幂等：再次撤销不重复通知。
  revoke()
  revoke()
  assert.equal(values.length, 2)
})

test('重复发布：同 id 第二次抛错，且不静默覆盖第一次的值', () => {
  const services = createPluginServices()
  const first = { owner: 'bio-plugin-site' }
  const revoke = services.provide('site.context.v1', first)

  assert.throws(
    () => services.provide('site.context.v1', { owner: 'other' }),
    /已被占用|重复发布/,
    '跨插件重复发布必须抛错，不能静默覆盖',
  )
  assert.equal(services.get('site.context.v1'), first)
  revoke()
})

test('订阅：发布前订阅不回调，发布时回调一次，退订后不再回调', () => {
  const services = createPluginServices()
  const values: (unknown)[] = []
  const unsubscribe = services.subscribe('site.context.v1', (value) => values.push(value))
  assert.deepEqual(values, [], '订阅时还没有值，不应回调')

  const revoke = services.provide('site.context.v1', 1)
  assert.deepEqual(values, [1])

  unsubscribe()
  services.provide('site.other.v1', 2)
  revoke()
  assert.deepEqual(values, [1], '退订后既收不到别的 id，也收不到本 id 的撤销')
})

test('订阅时已存在：立即回调一次当前值（不用两段式 get + subscribe）', () => {
  const services = createPluginServices()
  services.provide('site.context.v1', { north: 350 })

  const values: (unknown)[] = []
  const unsubscribe = services.subscribe('site.context.v1', (value) => values.push(value))
  assert.deepEqual(values, [{ north: 350 }])

  unsubscribe()
  assert.deepEqual(values, [{ north: 350 }], '退订本身不回调')
})

test('撤销后另一个插件可以用同一 id 再发布；旧撤销不会误删新值', () => {
  const services = createPluginServices()
  const revokeFirst = services.provide('site.context.v1', { owner: 'first' })
  revokeFirst()

  const revokeSecond = services.provide('site.context.v1', { owner: 'second' })
  assert.deepEqual(services.get('site.context.v1'), { owner: 'second' })

  // 旧撤销（已生效）再调用不能把后来发布的值删掉。
  revokeFirst()
  assert.deepEqual(services.get('site.context.v1'), { owner: 'second' })
  revokeSecond()
  assert.equal(services.get('site.context.v1'), undefined)
})

test('监听方抛错不影响其它监听方，也不把异常抛回发布/撤销方', () => {
  const services = createPluginServices()
  const originalError = console.error
  const logged: unknown[][] = []
  console.error = (...args: unknown[]) => logged.push(args)
  try {
    const healthy: (unknown)[] = []
    services.subscribe('site.context.v1', () => {
      throw new Error('listener boom')
    })
    services.subscribe('site.context.v1', (value) => healthy.push(value))

    const revoke = services.provide('site.context.v1', { version: 1 })
    assert.deepEqual(healthy, [{ version: 1 }], '第二个监听方仍然收到发布值')

    revoke()
    assert.deepEqual(healthy, [{ version: 1 }, undefined], '撤销时仍然能收到 undefined')
    assert.equal(logged.length, 2, '两次监听失败都应记录，但不向发布方抛出')
  } finally {
    console.error = originalError
  }
})

test('id 形状：必须是 <plugin>.<name>.v<major>，非法 id 在 provide/subscribe 入口抛错', () => {
  assert.equal(isPluginServiceId('site.context.v1'), true)
  assert.equal(isPluginServiceId('bio-plugin-site.context.v2'), true)
  assert.equal(isPluginServiceId('site.context.v01'), false)
  assert.equal(isPluginServiceId('site.context'), false)
  assert.equal(isPluginServiceId('site..v1'), false)
  assert.equal(isPluginServiceId('Site.Context.v1'), false)
  assert.equal(isPluginServiceId('site.context.v1.extra'), false)

  const services = createPluginServices()
  assert.throws(() => services.provide('site.context', 1), /id 非法/)
  assert.throws(() => services.subscribe('site.context', () => {}), /id 非法/)
  assert.equal(services.get('site.context'), undefined, 'get 对未知/非法 id 只返回 undefined')
})
