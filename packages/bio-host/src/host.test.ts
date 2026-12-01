import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Service } from 'cordis'
import type { Context } from 'cordis'

import { createHost } from './host.ts'
import { CONTRACT_VERSION } from './services.ts'
import type { ChangePayload } from '@building-in-one/bio-core'

/** 测试插件：声明依赖、注册服务、响应平台事件。 */
class ProbeService extends Service {
  static inject = ['bio']

  /** 构造时平台门面是否已就绪。 */
  sawPlatform = false
  /** 收到的事件载荷。 */
  received: ChangePayload[] = []

  constructor(ctx: Context) {
    super(ctx, 'probe')
    // 若 inject 未生效，这里会因 bio 未就绪而抛错
    this.sawPlatform = ctx.bio !== undefined
    ctx.on('element.changed', (payload) => {
      this.received.push(payload)
    })
  }
}

declare module 'cordis' {
  interface Context {
    probe?: ProbeService
  }
}

function change(discipline: string, count: number): ChangePayload {
  return {
    discipline,
    guids: Array.from({ length: count }, (_, i) => `guid-${i}` as never),
    reason: 'user',
  }
}

test('宿主启动后平台门面服务可用', async () => {
  const host = createHost()
  await host.start()

  assert.ok(host.bio, '平台门面服务应可用')
  assert.equal(host.bio.contractVersion, CONTRACT_VERSION)
  assert.ok(host.bio.spatial)
  assert.ok(host.bio.coordination)
  assert.ok(host.bio.profiles)
  assert.ok(host.bio.tools)

  await host.stop()
})

test('工具注册表挂在平台门面上，插件不需要互相 import', async () => {
  const host = createHost()
  await host.start()

  const handle = host.bio.tools.register({
    name: 'probe.echo',
    description: '回显',
    parameters: {},
    execution: 'server',
    impact: 'reversible',
    execute: (args: unknown) => args,
  })
  assert.equal(host.bio.tools.get('probe.echo')?.name, 'probe.echo')
  assert.deepEqual(
    host.bio.tools.list().map((tool) => tool.name),
    ['probe.echo'],
  )

  handle()
  assert.equal(host.bio.tools.get('probe.echo'), undefined)

  await host.stop()
})

test('宿主侧的 bio 引用在多次访问间稳定', async () => {
  const host = createHost()
  await host.start()

  assert.equal(host.bio, host.bio, '宿主应缓存门面引用')

  await host.stop()
})

test('Cordis 服务是逐次新建的 traceable proxy（语义记录，非缺陷）', async () => {
  const host = createHost()
  await host.start()

  // Cordis 每次属性访问都新建代理，因此身份比较不成立——这是它的既定语义。
  // 插件侧请比较属性，不要比较引用。
  const first = host.ctx.bio
  const second = host.ctx.bio
  assert.notEqual(first, second)
  assert.equal(first.contractVersion, second.contractVersion)

  await host.stop()
})

test('插件声明 inject 后，构造时平台门面已就绪', async () => {
  const host = createHost()
  const fiber = host.use(ProbeService)
  await fiber

  const probe = host.ctx.probe
  assert.ok(probe, '插件提供的服务应出现在 ctx.probe')
  assert.equal(probe.sawPlatform, true, '插件构造时 bio 应已就绪')

  await host.stop()
})

test('插件可响应平台事件', async () => {
  const host = createHost()
  const fiber = host.use(ProbeService)
  await fiber

  host.ctx.emit('element.changed', change('arch', 2))

  const probe = host.ctx.probe!
  assert.equal(probe.received.length, 1)
  assert.equal(probe.received[0]!.discipline, 'arch')

  await host.stop()
})

test('卸载插件会撤销其注册的服务与事件监听', async () => {
  const host = createHost()
  const fiber = host.use(ProbeService)
  await fiber

  host.ctx.emit('element.changed', change('arch', 1))
  assert.equal(host.ctx.probe!.received.length, 1)

  await fiber.dispose()

  assert.equal(host.ctx.probe, undefined, '卸载后服务槽位应清空')

  host.ctx.emit('element.changed', change('arch', 1))
  assert.equal(host.ctx.probe, undefined)

  await host.stop()
})

test('卸载后重新挂载（热重载语义）不会残留旧状态', async () => {
  const host = createHost()
  const first = host.use(ProbeService)
  await first
  host.ctx.emit('element.changed', change('arch', 1))
  assert.equal(host.ctx.probe!.received.length, 1)

  await first.dispose()

  const second = host.use(ProbeService)
  await second

  const probe = host.ctx.probe!
  assert.notEqual(probe, undefined)
  assert.equal(probe.received.length, 0, '新挂载的插件应是干净状态')

  host.ctx.emit('element.changed', change('struct', 3))
  assert.equal(probe.received.length, 1)
  assert.equal(probe.received[0]!.discipline, 'struct')

  await host.stop()
})

test('宿主停止后全部插件被卸载', async () => {
  const host = createHost()
  await host.use(ProbeService)
  assert.ok(host.ctx.probe)

  await host.stop()
  assert.equal(host.ctx.probe, undefined)
})

test('插件可使用平台门面提供的协调服务', async () => {
  const host = createHost()
  await host.start()

  const handle = host.bio.coordination.registerChecker({
    rule: 'test.rule',
    severity: 'info',
    description: '测试规则',
    check: () => [],
  })

  assert.equal(host.bio.coordination.list().length, 0)
  handle.dispose()

  await host.stop()
})
