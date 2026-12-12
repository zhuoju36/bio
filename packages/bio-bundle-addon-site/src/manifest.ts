/**
 * 场地规划 **addon bundle** —— 建筑方案（`arch-scheme`）的专属叠加层。
 *
 * 为什么是 addon 而不是塞进 `@building-in-one/bio-bundle-arch-scheme` 的 base：
 * [ADR-0065](../../../docs/adr/0065-arch-scheme-site-planning.md) §1 要求场地
 * **只**装配到建筑方案。`modeling`（纯三维建模）是一个**独立装配**，如果场地
 * 进 base，任何组合 `arch-scheme` 的地方都会自动得到经纬度/真北/规划控制
 * 语义，纯建模工作台就多出建筑规范参数。addon 让"建筑专业能力"显式、可审计、
 * 可整体卸载，也让第三方 addon 与官方 addon 走**同一条** `composeBundles` 路径。
 *
 * 清单是 TS 对象而不是只有 `bundle.json`：字段改名/漏字段要参与类型检查；
 * 根目录的 `bundle.json` 是**对外分发形态**，由 `src/manifest.test.ts` 同源校验。
 *
 * 边界：本包只有数据与组合函数，不 import 任何插件实现、不碰 UI/安装。
 */

import type { BioBundleManifest } from '@building-in-one/bio-bundle'

/** 场地 addon 的 layer id（也是 addon 包名，便于装配报告/锁文件直接认出）。 */
export const SITE_ADDON_LAYER_ID = '@building-in-one/bio-bundle-addon-site'

/** 官方 addon bundle：把 `bio-plugin-site` 叠加到 `arch-scheme`。 */
export const SITE_ADDON: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'addon',
  id: 'arch-scheme-site',
  name: '场地规划',
  description:
    '建筑方案 addon：场地 Ribbon 页签、SiteContext（经纬度/真北/规划控制）契约与持久化、红线绑定/退距生成/控高包络与只读服务（ADR-0065 M1）',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  // 只扩展 arch-scheme 的 0.1.x：base 的层/能力变了要显式复核，而不是静默叠加。
  extends: { bundle: 'arch-scheme', range: '^0.1.0' },
  // addon 排序：日照（10）之后。M1 起「场地」Ribbon 页签 order 92 落在体块(91)
  // 与指标(93)之间，与这里的数据层顺序一致。
  order: 20,
  layers: [
    {
      bundle: SITE_ADDON_LAYER_ID,
      manifests: [
        {
          id: 'bio-plugin-site',
          entry: '@building-in-one/bio-plugin-site',
          name: '场地规划',
          trustLevel: 'official',
          // `site` 是能力标签；真正的只读服务在客户端模块里发布
          // （`site.context.v1`）。M1 起客户端模块注册「场地」Ribbon 页签（order 92）。
          provides: ['site'],
          capabilities: ['site'],
          client: './client/index.js',
        },
      ],
    },
  ],
  // 面向人/索引的能力标签（lock 里会排序去重）。
  capabilities: ['site'],
  // 读建筑几何（红线闭合曲线）、写文档/对象 userStrings 与功能区页签。
  permissions: ['ui.ribbon', 'cad.read', 'cad.write'],
  engines: {
    bio: '>=0.1.0',
  },
}
