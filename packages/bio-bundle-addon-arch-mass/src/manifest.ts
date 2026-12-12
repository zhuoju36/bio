/**
 * 体块语义 **addon bundle** —— 建筑方案（`arch-scheme`）的专属叠加层。
 *
 * 为什么是 addon 而不是塞进 `@building-in-one/bio-bundle-arch-scheme` 的 base：
 * [ADR-0066](../../../docs/adr/0066-arch-scheme-massing-and-levels.md) §1 要求
 * 体块语义**只**装配到建筑方案。`modeling`（纯三维建模）是一个**独立装配**，
 * 如果体块进 base，任何组合 `arch-scheme` 的地方都会自动得到「体块」页签与
 * 标高/轴网/单体标注语义，纯建模工作台就多出一套建筑专业数据。addon 让
 * "建筑专业能力"显式、可审计、可整体卸载，也让第三方 addon 与官方 addon
 * 走**同一条** `composeBundles` 路径。
 *
 * 清单是 TS 对象而不是只有 `bundle.json`：字段改名/漏字段要参与类型检查；
 * 根目录的 `bundle.json` 是**对外分发形态**，由 `src/manifest.test.ts` 同源校验。
 *
 * 边界：本包只有数据与组合函数，不 import 任何插件实现、不碰 UI/安装。
 */

import type { BioBundleManifest } from '@building-in-one/bio-bundle'

/** 体块 addon 的 layer id（也是 addon 包名，便于装配报告/锁文件直接认出）。 */
export const ARCH_MASS_ADDON_LAYER_ID = '@building-in-one/bio-bundle-addon-arch-mass'

/** 官方 addon bundle：把 `bio-plugin-arch-mass` 叠加到 `arch-scheme`。 */
export const ARCH_MASS_ADDON: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'addon',
  id: 'arch-scheme-arch-mass',
  name: '体块',
  description:
    '建筑方案 addon：「体块」Ribbon 页签（order 91）、文档级体块语义（标高表 / 单体业态与计容 / 正交轴网）、' +
    '标高线与轴网叠加、M0 水平切片派生的楼板线（ADR-0066 M1）',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  // 只扩展 arch-scheme 的 0.1.x：base 的层/能力变了要显式复核，而不是静默叠加。
  extends: { bundle: 'arch-scheme', range: '^0.1.0' },
  // addon 排序：日照（10）→ 场地（20）→ 指标（30）之后。数据层顺序与界面位次
  // 是两件事：M1 的「体块」Ribbon 页签 order 91 落在变换(90)与场地(92)之间。
  order: 40,
  layers: [
    {
      bundle: ARCH_MASS_ADDON_LAYER_ID,
      manifests: [
        {
          id: 'bio-plugin-arch-mass',
          entry: '@building-in-one/bio-plugin-arch-mass',
          name: '体块',
          trustLevel: 'official',
          // `arch-mass` 是能力标签；真正的 UI 在客户端模块里（页签/命令/面板/叠加层）。
          provides: ['arch-mass'],
          capabilities: ['arch-mass'],
          client: './client/index.js',
        },
      ],
    },
  ],
  // 面向人/索引的能力标签（lock 里会排序去重）。
  capabilities: ['arch-mass'],
  // 读场景网格（bodyId 列表）与写文档级 userStrings；功能区页签。
  permissions: ['ui.ribbon', 'cad.read', 'cad.write'],
  engines: {
    bio: '>=0.1.0',
  },
}
