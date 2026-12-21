/**
 * 建筑方案 base bundle —— **清单的单一事实来源**。
 *
 * 为什么是 TS 对象而不是 `bundle.json`：清单要参与类型检查（`ProfileLayer` /
 * `PluginManifest` 字段改名时这里会红），而 JSON 只会静默漂移。根目录的
 * `bundle.json` 是**对外分发形态**，由 `src/manifest.test.ts` 同源校验：
 * 两者不一致即测试失败，避免"仓库里两份清单"的经典事故。
 *
 * 层与插件的现状（不改插件业务代码，只做装配数据）：
 *
 *  - `@building-in-one/bio-bundle-ai`：AI 助手层（P167 起与 CAD 并列装配）；
 *  - `@building-in-one/bio-bundle-command`：命令运行时层（P344 起）；
 *  - `@building-in-one/bio-bundle-viewport`：三维视口薄插件层（Phase 6 起）；
 *  - `@building-in-one/bio-bundle-arch`：三维 CAD 层（ADR-0054 / P8.0 内核）。
 *
 * 命令运行时放在三维 CAD **之前**：`bio-plugin-command` 先声明能力并订阅
 * provider，`bio-plugin-cad3d` 后装时注册 3D `CommandProvider` 即出现「命令」
 * 标签。两个插件不再各自抢同一个 dock key——注册权只在薄插件。
 *
 * 视口薄插件放在三维 CAD **之前**：它只声明 `viewport3d` 能力并提供
 * `ctx.viewport3d`，不注册 UI、不创建 renderer；CAD3D 本轮仍直接 import
 * `@building-in-one/bio-viewport`，所以顺序不是硬依赖，只是让"能力先于
 * 使用它的专业插件出现在装配报告里"。
 *
 * 既有 layer id（P167 起写进 `ARCH_SCHEME_PROFILE.layers`）不改名：改名会
 * 同时动到装配报告顺序之外的既有断言与文档，而 bundle 的价值在"清单可分发"，
 * 不在给历史层重新贴标签。`bio-bundle-viewport` 是 Phase 6 新增的第四层。
 *
 * 有意**不**把 SDF / 注释加成独立 layer：它们是 cad3d 插件的内置能力，
 * 拆层要等 AI 工具面（P168）或真实使用需求出现，避免为了"看起来模块化"
 * 制造空层。
 */

import type { BioBundleManifest } from '@building-in-one/bio-bundle'

/** 官方 base bundle：建筑方案（三维 CAD + AI 助手）。 */
export const ARCH_SCHEME_BUNDLE: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'base',
  id: 'arch-scheme',
  name: '建筑方案',
  description: '建筑方案三维设计：三维 CAD + AI 助手；不含结构 / CAD2D',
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
  // 面向人/索引的能力标签；lock 里会排序去重。
  capabilities: ['cad3d', 'ai.chat', 'ai.speech', 'bio.command.dock', 'viewport3d'],
  // 声明权限（第一版只校验 overrides 需要 profile.override，不做运行时授权）。
  permissions: ['ui.ribbon', 'cad.read', 'cad.write', 'ai.tools'],
  engines: {
    bio: '>=0.1.0',
  },
}
