# hello-plugin —— 最小插件示例

演示一个专业插件需要做的**全部三件事**。

## 运行

```bash
npm run build          # 在仓库根目录执行
npm run demo -w @building-one-example/hello-plugin
```

输出：

```
插件服务： 你好，building-one（契约版本 0.1.0）
收到事件数： 1
事件载荷： { discipline: 'arch', guids: [...], reason: 'user' }
卸载后 ctx.hello： undefined
重挂后收到事件数： 0
清单装载 hello → loaded
清单装载 too-new → skipped 契约版本 0.1.0 不满足 ^99.0.0
已登记插件： [ 'hello(official)' ]
```

## 插件要做的事

### 1. 声明依赖

```ts
export class HelloService extends Service {
  static inject = ['buildingOne']
}
```

运行时保证 `ctx.buildingOne` 就绪后才构造本服务。
**装载顺序由依赖表达，不靠手动编排**——插件可以先于平台服务被挂载。

### 2. 注册服务

```ts
constructor(ctx: PluginContext) {
  super(ctx, 'hello')
}
```

服务挂到 `ctx.hello`，别的插件可以直接取用。
卸载时该槽位自动清空。

### 3. 响应事件

```ts
ctx.on('element.changed', (payload) => {
  this.received.push(payload)
})
```

跨专业模型之间的"谁变了"就是靠平台事件传递的。
事件载荷类型来自 `@building-one/core` 的 `PlatformEvents`，在 Cordis 里获得完整类型检查。

## 插件怎么写

插件**只依赖 `@building-one/sdk`**：

```ts
import { Service } from '@building-one/sdk'
import type { ChangePayload, PluginContext } from '@building-one/sdk'
```

不要直接依赖 `cordis`——那样插件会被 Cordis 的 API 变动击穿，
而 [ADR-0002](../../docs/adr/0002-cordis-adapter-layer.md) 的全部意义就是避免这件事。

### 扩展自己的服务槽位类型

```ts
declare module '@building-one/sdk' {
  interface PluginContext {
    hello?: HelloService
  }
}
```

**插件外面**访问该槽位时，用 `pluginContext()` 收窄：

```ts
import { pluginContext } from '@building-one/sdk'
const hello = pluginContext(host.ctx).hello
```

## 清单装载

```ts
const outcomes = await host.load([
  {
    id: 'hello',
    entry: '@building-one-example/hello-plugin',
    trustLevel: 'official',
    capabilities: ['demo.greet'],
    sdkRange: '^0.1.0',
  },
])
```

`entry` 必须是**包名**（或相对宿主包的路径），
因为装载用的是 `await import(entry)`，相对路径是相对**宿主**解析的。

`outcomes` 逐条给出 `loaded / skipped / failed` 与原因——
装载失败不会被静默吞掉。
