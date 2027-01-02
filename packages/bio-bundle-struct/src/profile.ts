import { composeBundles } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { STRUCT_BUNDLE } from './manifest.ts'

export function createStructBaseProfile(): BioProfile {
  const composition = composeBundles({ base: STRUCT_BUNDLE })
  if (composition.profile === null) {
    throw new Error(
      `struct Base Bundle 组合失败：${composition.diagnostics.map((d) => d.message).join('；')}`,
    )
  }
  return composition.profile
}
