/**
 * 日照分析 **addon bundle** —— 建筑方案（`arch-scheme`）的专属叠加层。
 *
 * 为什么是 addon 而不是塞进 `@building-in-one/bio-bundle-arch-scheme` 的 base：
 * [ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §1 要求
 * 日照**只**装配到建筑方案。`modeling`（纯三维建模）是一个**独立装配**，
 * 如果日照进 base，任何组合 `arch-scheme` 的地方都会自动得到日照页签，纯建模
 * 工作台就多出建筑规范/气象语义。addon 让"建筑专业能力"显式、可审计、可整体
 * 卸载，也让第三方 addon 与官方 addon 走**同一条** `composeBundles` 路径。
 *
 * 清单是 TS 对象而不是只有 `bundle.json`：字段改名/漏字段要参与类型检查；
 * 根目录的 `bundle.json` 是**对外分发形态**，由 `src/manifest.test.ts` 同源校验。
 *
 * 边界：本包只有数据与组合函数，不 import 任何插件实现、不碰 UI/安装。
 */

import type { BioBundleManifest } from '@building-in-one/bio-bundle'

/** 日照 addon 的 layer id（也是 addon 包名，便于装配报告/锁文件直接认出）。 */
export const SUNLIGHT_ADDON_LAYER_ID = '@building-in-one/bio-bundle-addon-sunlight'

/** 官方 addon bundle：把 `bio-plugin-sunlight` 叠加到 `arch-scheme`。 */
export const SUNLIGHT_ADDON: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'addon',
  id: 'arch-scheme-sunlight',
  name: '日照分析',
  description: '建筑方案 addon：太阳位置、「日照」Ribbon 页签、太阳轨迹球与实时阴影（ADR-0064 M1）',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  // 只扩展 arch-scheme 的 0.1.x：base 的层/能力变了要显式复核，而不是静默叠加。
  extends: { bundle: 'arch-scheme', range: '^0.1.0' },
  // addon 排序（默认 0）：后续建筑专业 addon 用正数排在日照之后即可。
  order: 10,
  layers: [
    {
      bundle: SUNLIGHT_ADDON_LAYER_ID,
      manifests: [
        {
          id: 'bio-plugin-sunlight',
          entry: '@building-in-one/bio-plugin-sunlight',
          name: '日照分析',
          trustLevel: 'official',
          // `sunlight` 是能力标签；真正的 UI 在客户端模块里（页签/面板/provider）。
          provides: ['sunlight'],
          capabilities: ['sunlight'],
          client: './client/index.js',
        },
      ],
    },
  ],
  // 面向人/索引的能力标签（lock 里会排序去重）。
  capabilities: ['sunlight'],
  // 只读建筑几何（M0 快照）与功能区页签；不写文档、不做求解。
  permissions: ['ui.ribbon', 'cad.read'],
  engines: {
    bio: '>=0.1.0',
  },
}
