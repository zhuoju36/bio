/**
 * 最小演示。
 *
 * 两种装载方式：
 *  1. **程序化** —— 直接 `host.use(Plugin)`，适合嵌入与测试；
 *  2. **清单驱动** —— `host.load([...])`，按 `requires` 拓扑序装载，
 *     并做契约版本兼容性检查与可信级别登记。
 *
 * 运行：`npm run demo -w @building-in-one/bio-example-hello-plugin`
 */
import { createHost, newGuid, pluginContext } from '@building-in-one/bio-sdk'

/** 仓库根目录：workspace 包都链接在这里。 */
const WORKSPACE_ROOT = new URL('../../../', import.meta.url).pathname

import { HelloService } from './index.ts'

// ── 1. 程序化装载 ────────────────────────────────────────────────

const host = createHost()

const fiber = host.use(HelloService)
await fiber

host.ctx.emit('element.changed', {
  discipline: 'arch',
  guids: [newGuid(), newGuid()],
  reason: 'user',
})

const hello = pluginContext(host.ctx).hello!
console.log('插件服务：', hello.greet('BiO'))
console.log('收到事件数：', hello.received.length)
console.log('事件载荷：', hello.received[0])

// ── 2. 卸载：服务槽位清空，事件监听解除 ────────────────────────────

await fiber.dispose()
console.log('卸载后 ctx.hello：', pluginContext(host.ctx).hello)

// ── 3. 重新挂载（热重载语义）：干净状态 ────────────────────────────

const second = host.use(HelloService)
await second
console.log('重挂后收到事件数：', pluginContext(host.ctx).hello!.received.length)

await host.stop()

// ── 4. 清单驱动装载 ──────────────────────────────────────────────

// 插件入口按包名给出，因此解析基准必须是"应用根目录"。
// 这个示例的应用就是仓库根（示例本身是 workspace 包，被链接到根 node_modules）。
const manifestHost = createHost({ pluginRoot: WORKSPACE_ROOT })
await manifestHost.start()

const outcomes = await manifestHost.load([
  {
    id: 'hello',
    entry: '@building-in-one/bio-example-hello-plugin',
    name: '问候插件',
    trustLevel: 'official',
    capabilities: ['demo.greet'],
    sdkRange: '^0.1.0',
  },
  {
    id: 'too-new',
    entry: '@building-in-one/bio-example-hello-plugin',
    sdkRange: '^99.0.0',
  },
])

for (const outcome of outcomes) {
  console.log(`清单装载 ${outcome.id} → ${outcome.status}`, outcome.reason ?? '')
}

console.log('已登记插件：', manifestHost.bio.plugins.list().map((p) => `${p.id}(${p.trustLevel})`))

await manifestHost.stop()
