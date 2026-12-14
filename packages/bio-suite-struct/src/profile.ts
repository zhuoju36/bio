import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { STRUCT_SUITE_BUNDLE } from './manifest.ts'

export function createStructSuiteProfile(): BioProfile {
  const composition = composeBundles({ base: STRUCT_SUITE_BUNDLE })
  if (composition.profile === null) {
    throw new Error(
      `struct suite 组合失败：${composition.diagnostics.map((d) => d.message).join('；')}`,
    )
  }
  return composition.profile
}
