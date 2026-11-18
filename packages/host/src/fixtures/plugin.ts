import { Service } from 'cordis'
import type { Context } from 'cordis'

/**
 * 测试夹具：一个最简插件。
 *
 * 它的默认导出即插件本体，符合 `loadPlugins` 的装载约定：
 * `await import(entry)` 后取 `default`（缺省则取模块命名空间）。
 */
export default class FixturePlugin extends Service {
  static inject = ['buildingOne']

  constructor(ctx: Context) {
    super(ctx, 'fixture')
  }
}
