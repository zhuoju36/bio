import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioBundleManifest } from '@building-in-one/bio-bundle'
import { ARCH_MASS_ADDON } from '@building-in-one/bio-bundle-addon-arch-mass'
import { METRICS_ADDON } from '@building-in-one/bio-bundle-addon-metrics'
import { SITE_ADDON } from '@building-in-one/bio-bundle-addon-site'
import { SUNLIGHT_ADDON } from '@building-in-one/bio-bundle-addon-sunlight'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

const addons = [SUNLIGHT_ADDON, SITE_ADDON, METRICS_ADDON, ARCH_MASS_ADDON] as const
const composed = composeBundles({
  base: ARCH_SCHEME_BUNDLE,
  addons: [...addons],
})

if (composed.profile === null || composed.lock === null) {
  throw new Error(
    `arch-scheme suite 预组合失败：${composed.diagnostics.map((d) => d.message).join('；')}`,
  )
}

export const ARCH_SCHEME_SUITE_BUNDLE: BioBundleManifest = {
  ...ARCH_SCHEME_BUNDLE,
  description: '建筑方案三维设计：三维 CAD + AI 助手 + 日照分析 / 场地规划 / 经济技术指标 / 体块语义',
  layers: composed.profile.layers,
  capabilities: composed.lock.capabilities,
}
