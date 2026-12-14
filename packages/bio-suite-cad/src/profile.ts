import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { CAD_SUITE_BUNDLE } from './manifest.ts'

export function createCadSuiteProfile(): BioProfile {
  const composition = composeBundles({ base: CAD_SUITE_BUNDLE })
  if (composition.profile === null) {
    throw new Error(
      `cad-only suite 组合失败：${composition.diagnostics.map((d) => d.message).join('；')}`,
    )
  }
  return composition.profile
}
