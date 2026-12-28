/**
 * 多高层结构 **addon bundle** —— `struct` 套件的专属叠加层（ADR-0085）。
 *
 * 为什么是 addon 而不是塞进 `@building-in-one/bio-suite-struct` 的 base：
 * 通用结构套件服务桥梁、空间网壳、塔架、工业构筑物等多类结构，不应默认
 * 携带多高层特化（ADR-0017 / ADR-0033 / ADR-0071）。addon 让多高层能力显式、
 * 可审计、可整体卸载，并让用户从 npm（`BIO_SUITES_DIR`）按需安装。
 *
 * 清单是 TS 对象而不是只有 `bundle.json`：字段改名 / 漏字段要参与类型检查；
 * 根目录的 `bundle.json` 是对外分发形态，由 `src/manifest.test.ts` 同源校验。
 */

import type { BioBundleManifest } from '@building-in-one/bio-bundle'

/** addon 的 layer id（也是 addon 包名，便于装配报告/锁文件直接认出）。 */
export const STRUCT_MULTISTORY_ADDON_LAYER_ID =
  '@building-in-one/bio-bundle-addon-struct-multistory'

/** 官方 addon bundle：把 `bio-plugin-struct-multistory` 叠加到 `struct`。 */
export const STRUCT_MULTISTORY_ADDON: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'addon',
  id: 'struct-multistory',
  name: '多高层结构',
  description: '结构 addon：显式楼层编组、楼层指标与「多高层」Ribbon 页签（ADR-0085 M1）',
  version: '0.1.0',
  publisher: {
    id: 'bio',
    official: true,
    verified: true,
  },
  // 只扩展 struct 的 0.1.x：base 的层/能力变了要显式复核，而不是静默叠加。
  extends: { bundle: 'struct', range: '^0.1.0' },
  // addon 排序（默认 0）：后续结构专业 addon 用正数排在多高层之后即可。
  order: 10,
  layers: [
    {
      bundle: STRUCT_MULTISTORY_ADDON_LAYER_ID,
      manifests: [
        {
          id: 'bio-plugin-struct-multistory',
          entry: '@building-in-one/bio-plugin-struct-multistory',
          name: '多高层结构',
          trustLevel: 'official',
          // 与 base 中的 workbench 共用特化/指标两张注册表；硬依赖写清楚，
          // 装配报告里缺工作台是可读错误，而不是点开「多高层」才失败。
          provides: ['structSpecializations', 'structMetrics'],
          capabilities: ['struct.specialization.multistory'],
          requires: ['bio-plugin-struct-workbench'],
          client: './client/index.js',
        },
      ],
    },
  ],
  capabilities: ['struct.specialization.multistory'],
  permissions: ['ui.ribbon', 'struct.read', 'struct.write'],
  engines: {
    bio: '>=0.1.0',
  },
}
