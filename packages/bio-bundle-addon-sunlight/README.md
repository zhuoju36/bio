# `@building-in-one/bio-bundle-addon-sunlight`

建筑方案日照分析的**官方 addon bundle**（[ADR-0064](../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M1）。

```ts
import { composeBundles } from '@building-in-one/bio-bundle'
import { SUNLIGHT_ADDON } from '@building-in-one/bio-bundle-addon-sunlight'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [SUNLIGHT_ADDON] })
```

## 为什么是 addon

`arch-scheme` 的 base 每被组合一次，base 里的插件就出现在结果里。日照属于
**建筑专业语义**（气象城市、规范日、报告），不能进 base——否则 `modeling`
（纯三维建模）的独立装配会跟着多出日照页签。addon 让这层能力显式、可整体
卸载，并且与第三方 addon 走同一套 `composeBundles` 规则（官方身份不是特权）。

## 内容

- manifest：`SUNLIGHT_ADDON`（`src/manifest.ts`，`bundle.json` 与它同源）；
- 便捷组合：`createArchSchemeSunlightProfile()`；
- 装配到 `bio-plugin-sunlight`（客户端页签 / 面板 / 场景 provider）。

M1 只有即时阴影预览；M2/M3 的累计日照、规范判定与 AI 工具尚未实施。
