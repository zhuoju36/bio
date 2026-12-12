/**
 * 经济技术指标 **addon bundle** —— 建筑方案（`arch-scheme`）的专属叠加层。
 *
 * 为什么是 addon 而不是塞进 `@building-in-one/bio-bundle-arch-scheme` 的 base：
 * [ADR-0067](../../../docs/adr/0067-arch-scheme-metrics.md) §1 要求指标核算
 * **只**装配到建筑方案。`modeling`（纯三维建模）是一个**独立装配**，如果指标
 * 进 base，任何组合 `arch-scheme` 的地方都会自动得到「指标」页签与规划限值
 * 语义，纯建模工作台就多出一套经济技术指标口径。addon 让"建筑专业能力"
 * 显式、可审计、可整体卸载，也让第三方 addon 与官方 addon 走**同一条**
 * `composeBundles` 路径。
 *
 * 清单是 TS 对象而不是只有 `bundle.json`：字段改名/漏字段要参与类型检查；
 * 根目录的 `bundle.json` 是**对外分发形态**，由 `src/manifest.test.ts` 同源校验。
 *
 * 边界：本包只有数据与组合函数，不 import 任何插件实现、不碰 UI/安装。
 */

import type { BioBundleManifest } from '@building-in-one/bio-bundle'

/** 指标 addon 的 layer id（也是 addon 包名，便于装配报告/锁文件直接认出）。 */
export const METRICS_ADDON_LAYER_ID = '@building-in-one/bio-bundle-addon-metrics'

/** 官方 addon bundle：把 `bio-plugin-metrics` 叠加到 `arch-scheme`。 */
export const METRICS_ADDON: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'addon',
  id: 'arch-scheme-metrics',
  name: '经济技术指标',
  description:
    '建筑方案 addon：「指标」Ribbon 页签（order 93）、实时 KPI 看板（总建面/计容/基底/密度/FAR/限高）、' +
    '300 ms 节流重算与 unbound/over 状态灯、会话内快照比选与 Markdown/CSV/HTML 导出、metrics.* AI 工具（ADR-0067 M1–M2）',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  // 只扩展 arch-scheme 的 0.1.x：base 的层/能力变了要显式复核，而不是静默叠加。
  extends: { bundle: 'arch-scheme', range: '^0.1.0' },
  // addon 排序：日照（10）→ 场地（20）之后。M1 的「指标」Ribbon 页签 order 93
  // 落在场地(92)与日照(95)之间；数据层顺序与界面位次是两件事。
  order: 30,
  layers: [
    {
      bundle: METRICS_ADDON_LAYER_ID,
      manifests: [
        {
          id: 'bio-plugin-metrics',
          entry: '@building-in-one/bio-plugin-metrics',
          name: '经济技术指标',
          trustLevel: 'official',
          // `metrics` 是能力标签；真正的 UI 在客户端模块里（页签/命令/看板面板）。
          provides: ['metrics'],
          capabilities: ['metrics'],
          client: './client/index.js',
        },
      ],
    },
  ],
  // 面向人/索引的能力标签（lock 里会排序去重）。
  capabilities: ['metrics'],
  // 只读几何（sceneMesh 快照）与场地只读服务 + 功能区页签；不写文档、不发请求。
  permissions: ['ui.ribbon', 'cad.read'],
  engines: {
    bio: '>=0.1.0',
  },
}
