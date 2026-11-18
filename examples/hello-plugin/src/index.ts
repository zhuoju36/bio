import { Service } from '@building-one/sdk'
import type { ChangePayload, PluginContext } from '@building-one/sdk'

/**
 * 最小专业插件。
 *
 * 它演示三件事：
 *
 *  1. **声明依赖** —— `static inject = ['buildingOne']` 告诉运行时
 *     "我要等平台门面就绪后才执行"。加载顺序由依赖表达，不靠手动编排。
 *  2. **注册服务** —— `super(ctx, 'hello')` 把服务挂到 `ctx.hello`，
 *     别的插件可以直接取用。
 *  3. **响应事件** —— 监听平台事件 `element.changed`，
 *     跨专业模型之间的"谁变了"就是靠它传递的。
 */
export class HelloService extends Service {
  /**
   * 依赖声明。运行时保证 `ctx.buildingOne` 就绪后才构造本服务。
   */
  static inject = ['buildingOne']

  /** 收到的事件载荷。 */
  readonly received: ChangePayload[] = []

  constructor(ctx: PluginContext) {
    super(ctx, 'hello')
    ctx.on('element.changed', (payload) => {
      this.received.push(payload)
    })
  }

  /** 一句问候。 */
  greet(name: string): string {
    return `你好，${name}（契约版本 ${this.ctx.buildingOne.contractVersion}）`
  }
}

declare module '@building-one/sdk' {
  interface PluginContext {
    hello?: HelloService
  }
}

/**
 * 默认导出即插件本体。
 *
 * 清单装载约定：`await import(entry)` 后取 `default`（缺省则取模块命名空间）。
 */
export default HelloService
