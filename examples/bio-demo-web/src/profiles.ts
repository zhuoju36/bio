import type { BioProfile } from '@zhuoju36/bio-core'

/**
 * 演示用的专业 profile。
 *
 * 按 [ADR-0012](../../../docs/adr/0012-discipline-profiles.md)：
 * **同一二进制，不同 profile 得到不同工作环境。**
 * CAD 基线 bundle 进入每个 profile，专业 bundle 叠在它上面。
 */

/** CAD 基线：每个 profile 都含（ADR-0011 的"零号专业"）。 */
const CAD_BASELINE = {
  bundle: '@zhuoju36/bio-bundle-cad',
  manifests: [
    {
      id: 'bio-plugin-cad',
      entry: '@zhuoju36/bio-plugin-cad',
      name: '图纸',
      trustLevel: 'official' as const,
      provides: ['cad'],
      capabilities: ['cad.read', 'cad.write'],
      client: './client/index.js',
    },
  ],
}

/**
 * AI 助手：与 CAD 平行的一层插件。
 *
 * 对 CAD 只有**软依赖**（ADR-0016 §六）：没有图纸能力时 AI 插件照常加载，
 * 只是会说"当前没有图纸能力"，而不是消失或给假按钮。
 */
const AI_LAYER = {
  bundle: '@zhuoju36/bio-bundle-ai',
  manifests: [
    {
      id: 'bio-plugin-ai',
      entry: '@zhuoju36/bio-plugin-ai',
      name: 'AI 助手',
      trustLevel: 'official' as const,
      provides: ['ai'],
      capabilities: ['ai.chat'],
      client: './client/index.js',
      recommends: ['bio-plugin-cad'],
    },
  ],
}

/** 结构专业。 */
export const STRUCT_PROFILE: BioProfile = {
  id: 'struct',
  name: '结构设计',
  description: 'CAD 基线 + 结构提取与求解',
  layers: [
    CAD_BASELINE,
    AI_LAYER,
    {
      bundle: '@zhuoju36/bio-bundle-struct',
      manifests: [
        {
          id: 'bio-plugin-struct',
          entry: '@zhuoju36/bio-plugin-struct',
          name: '结构',
          trustLevel: 'official',
          provides: ['struct'],
          capabilities: ['struct.extract', 'struct.solve'],
          client: './client/index.js',
          // 软依赖：有 CAD 就从图纸提取，没装也能手工建模
          recommends: ['bio-plugin-cad'],
        },
      ],
    },
  ],
}

/** 只装 CAD，不装任何专业。 */
export const CAD_ONLY_PROFILE: BioProfile = {
  id: 'cad-only',
  name: '仅 CAD',
  description: '不装专业插件时的 2D 图纸编辑器',
  layers: [CAD_BASELINE, AI_LAYER],
}

/** 全部内置 profile。 */
export const PROFILES: readonly BioProfile[] = [STRUCT_PROFILE, CAD_ONLY_PROFILE]

/** 按 id 找 profile。 */
export function findProfile(id: string): BioProfile {
  const profile = PROFILES.find((candidate) => candidate.id === id)
  if (profile === undefined) {
    throw new Error(
      `未知 profile：${id}。可用：${PROFILES.map((p) => p.id).join(' / ')}`,
    )
  }
  return profile
}
