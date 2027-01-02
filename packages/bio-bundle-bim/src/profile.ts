import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { BIM_BUNDLE } from './manifest.ts'

export function createBimBaseProfile(): BioProfile {
  const composition = composeBundles({ base: BIM_BUNDLE })
  if (composition.profile === null) {
    throw new Error(
      `bim Base Bundle 组合失败：${composition.diagnostics.map((d) => d.message).join('；')}`,
    )
  }
  return composition.profile
}
