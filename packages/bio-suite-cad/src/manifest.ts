import type { BioBundleManifest } from '@building-in-one/bio-bundle'

export const CAD_SUITE_BUNDLE: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'base',
  id: 'cad-only',
  name: '二维绘图',
  description: '不装专业插件时的 2D 图纸编辑器',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  layers: [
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
      bundle: '@building-in-one/bio-bundle-cad',
      manifests: [
        {
          id: 'bio-plugin-cad',
          entry: '@building-in-one/bio-plugin-cad',
          name: '图纸',
          trustLevel: 'official',
          provides: ['cad'],
          capabilities: ['cad.read', 'cad.write'],
          client: './client/index.js',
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
  ],
  capabilities: ['bio.command.dock', 'cad.read', 'cad.write', 'ai.chat', 'ai.speech'],
  permissions: ['ui.ribbon', 'cad.read', 'cad.write', 'ai.tools'],
  engines: {
    bio: '>=0.1.0',
  },
}
