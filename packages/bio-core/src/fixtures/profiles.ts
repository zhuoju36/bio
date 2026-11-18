/**
 * 内置 profile 示例。
 *
 * 这些是**官方提供的组合**；院级定制应放在用户数据目录（ADR-0012 §七），
 * 不经由仓库。
 */
import type { BioProfile, ProfileLayer } from '../profile.ts'
import type { PluginManifest } from '../plugins.ts'

const manifest = (id: string, extra: Partial<PluginManifest> = {}): PluginManifest => ({
  id,
  entry: `@zhuoju36/bio-${id}`,
  ...extra,
})

/** CAD 基线：每个专业 profile 都含（ADR-0011 的"零号专业"）。 */
export const CAD_BASELINE: ProfileLayer = {
  bundle: '@zhuoju36/bio-bundle-cad',
  manifests: [
    manifest('bio-draft', { provides: ['sheet.io'], trustLevel: 'official' }),
    manifest('bio-cad', { provides: ['draft.editor'], trustLevel: 'official' }),
    manifest('bio-ui', { provides: ['ui.shell'], trustLevel: 'official' }),
  ],
}

/** 结构专业。 */
export const STRUCT_PROFILE: BioProfile = {
  id: 'struct',
  name: '结构设计',
  description: '结构模型 + femrs 求解 + 结构面板；含 CAD 基线',
  layers: [
    CAD_BASELINE,
    {
      bundle: '@zhuoju36/bio-bundle-struct',
      manifests: [
        manifest('bio-struct-analysis', { trustLevel: 'official' }),
        manifest('bio-struct-model', { requires: ['bio-struct-analysis'], trustLevel: 'official' }),
        manifest('bio-struct-solver-femrs', {
          requires: ['bio-struct-analysis'],
          recommends: ['bio-cad'],
          trustLevel: 'official',
        }),
        manifest('bio-struct-from-draft', { recommends: ['bio-cad'], trustLevel: 'official' }),
      ],
    },
  ],
}

/** 建筑专业（示例：只装建筑模型 + 基线）。 */
export const ARCH_PROFILE: BioProfile = {
  id: 'arch',
  name: '建筑设计',
  description: '建筑模型 + 建筑面板；含 CAD 基线',
  layers: [
    CAD_BASELINE,
    {
      bundle: '@zhuoju36/bio-bundle-arch',
      manifests: [manifest('bio-arch-model', { recommends: ['bio-cad'], trustLevel: 'official' })],
    },
  ],
}

/** 仅 CAD（不装任何专业）。 */
export const CAD_ONLY_PROFILE: BioProfile = {
  id: 'cad-only',
  name: '仅 CAD',
  description: '不装任何专业插件时的 2D 图纸编辑器',
  layers: [CAD_BASELINE],
}
