/**
 * 体块 addon 的便捷组合入口：**base（arch-scheme）+ 体块 addon**。
 *
 * 组合器允许失败（清单可能被改坏），但官方 base + 官方 addon 组合失败是
 * **包数据 bug**，不是用户输入问题，所以这里直接抛错；宿主要展示诊断时用
 * `composeBundles` 拿原始结果。
 */

import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

import { ARCH_MASS_ADDON } from './manifest.ts'

/** 由 base + 体块 addon 组合出 `arch-scheme` profile（失败即抛错）。 */
export function createArchSchemeArchMassProfile(): BioProfile {
  const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [ARCH_MASS_ADDON] })
  if (!composition.ok || composition.profile === null) {
    const messages = composition.diagnostics.map((diagnostic) => diagnostic.message).join('；')
    throw new Error(`arch-scheme + 体块 addon 组合失败：${messages}`)
  }
  return composition.profile
}
