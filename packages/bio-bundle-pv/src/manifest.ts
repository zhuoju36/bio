import type { BioBundleManifest } from '@building-in-one/bio-bundle'

export const PV_BUNDLE: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'base',
  id: 'pv',
  name: '屋顶光伏',
  description: '屋顶分布式光伏：手工平面屋面、参数化组件阵列、项目 JSON、方案摘要；不含结构 / 电气 / 出图',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  layers: [
    {
      layerId: 'ai',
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
      layerId: 'command',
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
      layerId: 'viewport',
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
      layerId: 'cad3d',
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
    {
      layerId: 'files',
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
    {
      layerId: 'pv-layout',
      manifests: [
        {
          id: 'bio-plugin-pv-layout',
          entry: '@building-in-one/bio-plugin-pv-layout',
          name: '光伏布置',
          trustLevel: 'official',
          provides: ['pvLayout'],
          capabilities: ['pv.layout'],
          client: './client/index.js',
        },
      ],
    },
    {
      layerId: 'pv-study',
      manifests: [
        {
          id: 'bio-plugin-pv-study',
          entry: '@building-in-one/bio-plugin-pv-study',
          name: '光伏方案摘要',
          trustLevel: 'official',
          provides: ['pvStudy'],
          capabilities: ['pv.summary'],
          client: './client/index.js',
          requires: ['bio-plugin-pv-layout'],
        },
      ],
    },
  ],
  capabilities: [
    'ai.chat',
    'ai.speech',
    'bio.command.dock',
    'viewport3d',
    'cad3d',
    'pv.layout',
    'pv.summary',
  ],
  permissions: ['ui.ribbon', 'cad.read', 'cad.write', 'ai.tools'],
  engines: {
    bio: '>=0.1.0',
  },
}
