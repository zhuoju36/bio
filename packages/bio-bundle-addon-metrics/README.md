# `@building-in-one/bio-bundle-addon-metrics`

建筑方案经济技术指标的**官方 addon bundle**（[ADR-0067](../../docs/adr/0067-arch-scheme-metrics.md) **M1**）。

```ts
import { composeBundles } from '@building-in-one/bio-bundle'
import { METRICS_ADDON } from '@building-in-one/bio-bundle-addon-metrics'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [METRICS_ADDON] })
```

## 为什么是 addon

`arch-scheme` 的 base 每被组合一次，base 里的插件就出现在结果里。指标核算属于
**建筑专业语义**（容积率、建筑密度、规划限值、业态分组），不能进 base——否则
`modeling`（纯三维建模）的独立装配会跟着多出「指标」页签与规划口径。addon 让
这层能力显式、可整体卸载，并且与第三方 addon 走同一套 `composeBundles` 规则
（官方身份不是特权）。

## 内容

- manifest：`METRICS_ADDON`（`src/manifest.ts`，`bundle.json` 与它同源）；
- 便捷组合：`createArchSchemeMetricsProfile()`；
- 装配到 `bio-plugin-metrics`（M1：Ribbon「指标」页签 `order: 93`、三条命令、
  实时 KPI 看板面板、`site.context.v1` + `sceneMesh` 节流订阅）。

addon `order: 30`，排在日照（`10`）与场地（`20`）之后；与「指标」Ribbon 页签的
`order: 93` 是两件事——一个是数据层顺序，一个是界面位次。

## 已知限制（M1）

- 基底轮廓来自每个 body 的 **XY 轴对齐包围盒**（估算），没有接
  `bio-plugin-arch-mass` 的逐层精确切片；
- 没有快照比选、导出（`metrics.export` 只提示"M2 提供"）、`metrics.*` AI 工具；
- 业态一律「未分类」——不猜。

细节见 `@building-in-one/bio-plugin-metrics` 的 README。
