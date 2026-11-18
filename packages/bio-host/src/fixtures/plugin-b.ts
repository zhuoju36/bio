import { Service } from 'cordis'
import type { Context } from 'cordis'

/**
 * 测试夹具 B：与 A 提供**不同的**服务槽位。
 *
 * 需要两个同时装载的插件时必须用 B，否则第二个实例会因
 * 槽位已被占用而注册失败。
 */
export default class FixturePluginB extends Service {
  static inject = ['bio']

  constructor(ctx: Context) {
    super(ctx, 'fixtureB')
  }
}
