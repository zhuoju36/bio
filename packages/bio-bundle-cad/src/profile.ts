import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { CAD_BUNDLE } from './manifest.ts'

export function createCadBaseProfile(): BioProfile {
  const composition = composeBundles({ base: CAD_BUNDLE })
  if (composition.profile === null) {
    throw new Error(
      `cad-only Base Bundle 组合失败：${composition.diagnostics.map((d) => d.message).join('；')}`,
    )
  }
  return composition.profile
}
