/**
 * 官方 Base Bundle 的便捷入口：**组合出 `arch-scheme` profile**。
 *
 * 组合器允许失败（清单可能在未来被改坏），但 Base Bundle 单独组合失败是**包内 bug**，
 * 不是用户输入问题——所以这里直接抛错，而不是返回一个"可能为 null"的结果
 * 让宿主到处判空。宿主要显示诊断时用 `composeBundles` 拿原始结果。
 */

import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { ARCH_SCHEME_BUNDLE } from './manifest.ts'

/** 由 Base Bundle 组合出 `arch-scheme` profile（失败即抛错，表示本包数据坏了）。 */
export function createArchSchemeBaseProfile(): BioProfile {
  const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE })
  if (!composition.ok || composition.profile === null) {
    const messages = composition.diagnostics.map((diagnostic) => diagnostic.message).join('；')
    throw new Error(`arch-scheme Base Bundle 组合失败：${messages}`)
  }
  return composition.profile
}
