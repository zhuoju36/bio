import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { ARCH_SCHEME_SUITE_BUNDLE } from './manifest.ts'

export function createArchSchemeSuiteProfile(): BioProfile {
  const composition = composeBundles({ base: ARCH_SCHEME_SUITE_BUNDLE })
  if (composition.profile === null) {
    throw new Error(
      `arch-scheme suite 组合失败：${composition.diagnostics.map((d) => d.message).join('；')}`,
    )
  }
  return composition.profile
}
