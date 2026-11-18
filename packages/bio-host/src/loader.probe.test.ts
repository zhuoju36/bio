import { test } from 'node:test'

import { createHost } from './host.ts'

test('探针：loader 装载与热更新', async () => {
  const host = createHost()
  await host.start()

  const { default: Loader } = await import('@cordisjs/plugin-loader')
  host.ctx.plugin(Loader, { baseUrl: import.meta.dirname })
  await new Promise((resolve) => setTimeout(resolve, 200))
  console.log('  ctx.loader:', host.ctx.loader ? '有' : '无')

  const id = await host.ctx.loader.create({ name: './fixtures/configurable-plugin.ts' })
  await host.ctx.loader.await()
  const entry = host.ctx.loader.resolve(id)
  console.log('  fiber:', entry.fiber ? '已挂载' : '未挂载')

  const service = (host.ctx as never as Record<string, { resolved: unknown }>)['configurable']
  console.log('  配置:', JSON.stringify(service?.resolved))

  await host.stop()
})
