import type { BioBundleManifest } from '@building-in-one/bio-bundle'

export const MODELING_SUITE_BUNDLE: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'base',
  id: 'modeling',
  name: '三维建模',
  description: '纯三维建模：AI + 三维 CAD；与建筑方案的 base 一致，不含日照/场地/指标/体块等建筑专业 addon',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  layers: [
    {
      bundle: '@building-in-one/bio-bundle-ai',
      manifests: [
        {
          id: 'bio-plugin-ai',
          entry: '@building-in-one/bio-plugin-ai',
          name: 'AI 助手',
          trustLevel: 'official',
          provides: ['ai'],
          capabilities: ['ai.chat'],
          client: './client/index.js',
        },
        {
          id: 'bio-plugin-speech',
          entry: '@building-in-one/bio-plugin-speech',
          name: '语音识别',
          trustLevel: 'official',
          provides: ['speech'],
          capabilities: ['ai.speech'],
        },
      ],
    },
    {
      bundle: '@building-in-one/bio-bundle-command',
      manifests: [
        {
          id: 'bio-plugin-command',
          entry: '@building-in-one/bio-plugin-command',
          name: '命令运行时',
          trustLevel: 'official',
          capabilities: ['bio.command.dock'],
          client: './client/index.js',
        },
      ],
    },
    {
      bundle: '@building-in-one/bio-bundle-viewport',
      manifests: [
        {
          id: 'bio-plugin-viewport',
          entry: '@building-in-one/bio-plugin-viewport',
          name: '三维视口',
          trustLevel: 'official',
          provides: ['viewport3d'],
          capabilities: ['viewport3d'],
          client: './client/index.js',
        },
      ],
    },
    {
      bundle: '@building-in-one/bio-bundle-arch',
      manifests: [
        {
          id: 'bio-plugin-cad3d',
          entry: '@building-in-one/bio-plugin-cad3d',
          name: '三维 CAD',
          trustLevel: 'official',
          provides: ['cad3d'],
          capabilities: ['cad3d'],
          client: './client/index.js',
        },
      ],
    },
  ],
  capabilities: ['ai.chat', 'ai.speech', 'bio.command.dock', 'viewport3d', 'cad3d'],
  permissions: ['ui.ribbon', 'cad.read', 'cad.write', 'ai.tools'],
  engines: {
    bio: '>=0.1.0',
  },
}
