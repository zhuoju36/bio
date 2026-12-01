import type { BioConfigSchema } from '@building-in-one/bio-core'
import { createSettingsService } from '@building-in-one/bio-settings'
import type { Json, SettingsService, SettingsStore } from '@building-in-one/bio-settings'

import type { ProfileRuntime } from './loader-adapter.ts'

/**
 * 把设置服务接到 profile 运行时上。
 *
 * 这是 ADR-0012 / ADR-0013 / ADR-0014 的缝合点：
 *
 * ```
 * profile 装配出插件条目          → 设置页只出现装了的插件
 * 插件类上的 static Config        → 表单自动生成，插件不写界面代码
 * 写入 → loader.entry.update()    → 插件原地重挂，不重启
 * ```
 *
 * 来源与生效方式都在这里绑定，`@building-in-one/bio-settings` 本身不依赖 cordis。
 */
export function createSettingsFromRuntime(
  runtime: ProfileRuntime,
  store: SettingsStore,
): SettingsService {
  return createSettingsService({
    source: {
      entries: () =>
        runtime.entries().map((entry) => ({
          ns: entry.pluginId,
          ...(entry.schema !== undefined ? { schema: entry.schema as BioConfigSchema } : {}),
          ...(entry.base !== undefined ? { base: entry.base as Record<string, Json> } : {}),
        })),
    },
    store,
    // 热改：校验过的有效值直接交给 loader，插件原地重挂
    apply: (ns, config) => runtime.updateConfig(ns, config as Record<string, unknown>),
  })
}
