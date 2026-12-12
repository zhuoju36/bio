# `@building-in-one/bio-bundle-addon-site`

建筑方案场地规划的**官方 addon bundle**（[ADR-0065](../../docs/adr/0065-arch-scheme-site-planning.md) M0）。

```ts
import { composeBundles } from '@building-in-one/bio-bundle'
import { SITE_ADDON } from '@building-in-one/bio-bundle-addon-site'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [SITE_ADDON] })
```

## 为什么是 addon

`arch-scheme` 的 base 每被组合一次，base 里的插件就出现在结果里。场地属于
**建筑专业语义**（经纬度、真北、规划控高/退距、红线角色），不能进 base——
否则 `modeling`（纯三维建模）的独立装配会跟着多出场地参数。addon 让这层
能力显式、可整体卸载，并且与第三方 addon 走同一套 `composeBundles` 规则
（官方身份不是特权）。

## 内容

- manifest：`SITE_ADDON`（`src/manifest.ts`，`bundle.json` 与它同源）；
- 便捷组合：`createArchSchemeSiteProfile()`；
- 装配到 `bio-plugin-site`（M0：只读服务 `site.context.v1`，不注册 Ribbon）。

addon `order: 20`，排在日照 addon（`10`）之后；与 M1 的「场地」Ribbon 页签
（`order: 92`）不冲突——一个是数据层顺序，一个是界面位次。

## 已知限制

M0 只有契约/持久化：没有 Ribbon/UI、退界线生成、控高包络、周边白模、地形、
`site.*` AI 工具与 cad3d 变更事件联动（详见 `bio-plugin-site` README）。
