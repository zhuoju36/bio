import { Service } from 'cordis'
import type { Context } from 'cordis'

import { defineConfig } from '@building-in-one/bio-core'

/**
 * 测试夹具：声明了 Config schema 的插件。
 *
 * 验证 BiO 自写的零依赖 schema 能被 cordis 当作 `Component.Config` 直接使用
 * （cordis 的 `resolveConfig` 调 `Config["~standard"].validate`），
 * 不需要适配器，也不需要 schemastery。
 */
export const CONFIG_SPEC = defineConfig({
  label: '可配置插件',
  fields: {
    section: { kind: 'string', label: '截面', default: '300x600', volatile: true },
    levels: { kind: 'number', label: '层数', default: 3, min: 1, max: 99 },
    material: { kind: 'select', label: '材料', default: 'C30', values: ['C30', 'C40'] },
  },
})

export default class ConfigurablePlugin extends Service {
  static inject = ['bio']
  static Config = CONFIG_SPEC

  /** cordis 校验并补默认值之后的配置。 */
  readonly resolved: Record<string, unknown>

  constructor(ctx: Context, config: Record<string, unknown> = {}) {
    super(ctx, 'configurable')
    this.resolved = config
  }
}
