import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { MODELING_SUITE_BUNDLE } from './manifest.ts'

export function createModelingSuiteProfile(): BioProfile {
  const composition = composeBundles({ base: MODELING_SUITE_BUNDLE })
  if (composition.profile === null) {
    throw new Error(
      `modeling suite 组合失败：${composition.diagnostics.map((d) => d.message).join('；')}`,
    )
  }
  return composition.profile
}
