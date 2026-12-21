import type { BioBundleManifest } from '@building-in-one/bio-bundle'

export const BIM_SUITE_BUNDLE: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'base',
  id: 'bim',
  name: 'BIM 查看',
  description: '只读查看 IFC：模型树 / 属性 / 三维视口；不做建模、荷载与求解',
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
      bundle: '@building-in-one/bio-bundle-bim',
      manifests: [
        {
          id: 'bio-plugin-ifc',
          entry: '@building-in-one/bio-plugin-ifc',
          name: 'IFC 解析',
          trustLevel: 'official',
          provides: ['ifc'],
          capabilities: ['ifc.read', 'ifc.geometry'],
        },
        {
          id: 'bio-plugin-bim',
          entry: '@building-in-one/bio-plugin-bim',
          name: 'BIM 查看',
          trustLevel: 'official',
          provides: ['bim'],
          capabilities: ['bim.view'],
          client: './client/index.js',
          requires: ['bio-plugin-ifc'],
        },
      ],
    },
    {
      bundle: '@building-in-one/bio-bundle-files',
      manifests: [
        {
          id: 'bio-plugin-files',
          entry: '@building-in-one/bio-plugin-files',
          name: '文件管理器',
          trustLevel: 'official',
          client: './client/index.js',
        },
      ],
    },
  ],
  capabilities: ['ai.chat', 'ai.speech', 'viewport3d', 'ifc.read', 'ifc.geometry', 'bim.view'],
  permissions: ['ui.ribbon', 'ai.tools'],
  engines: {
    bio: '>=0.1.0',
  },
}
