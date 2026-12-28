/**
 * 多高层 addon 的便捷组合入口：**base（struct）+ 多高层 addon**。
 *
 * 组合器允许失败（清单可能被改坏），但官方 base + 官方 addon 组合失败是
 * 包数据 bug，不是用户输入问题，所以这里直接抛错；宿主要展示诊断时用
 * `composeBundles` 拿原始结果。
 */

import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'
import { STRUCT_SUITE_BUNDLE } from '@building-in-one/bio-suite-struct'

import { STRUCT_MULTISTORY_ADDON } from './manifest.ts'

/** 由 base + 多高层 addon 组合出 `struct` profile（失败即抛错）。 */
export function createStructMultistoryProfile(): BioProfile {
  const composition = composeBundles({
    base: STRUCT_SUITE_BUNDLE,
    addons: [STRUCT_MULTISTORY_ADDON],
  })
  if (!composition.ok || composition.profile === null) {
    const messages = composition.diagnostics.map((diagnostic) => diagnostic.message).join('；')
    throw new Error(`struct + 多高层 addon 组合失败：${messages}`)
  }
  return composition.profile
}
