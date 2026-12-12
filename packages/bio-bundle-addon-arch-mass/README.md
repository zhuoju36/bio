# `@building-in-one/bio-bundle-addon-arch-mass`

建筑方案体块语义的官方 addon（[ADR-0066](../../docs/adr/0066-arch-scheme-massing-and-levels.md)）。

只做数据与组合：暴露清单（`ARCH_MASS_ADDON`）与 `createArchSchemeArchMassProfile()`。
不包含 UI、安装或插件业务代码——客户端 UI 在
`@building-in-one/bio-plugin-arch-mass` 的 `client/` 下。

| 字段 | 值 |
|---|---|
| addon id | `arch-scheme-arch-mass` |
| 叠加顺序 | `order: 40`（日照 10 → 场地 20 → 指标 30 → 体块 40） |
| 扩展 | `arch-scheme` `^0.1.0` |
| 插件 | `bio-plugin-arch-mass`（`provides/capabilities: ['arch-mass']`，客户端入口 `./client/index.js`） |
| 权限 | `ui.ribbon`、`cad.read`、`cad.write` |

## 为什么是 addon

`modeling`（纯三维建模）是**独立装配**；体块语义进 base 会让任何组合
`arch-scheme` 的地方自动多出「体块」页签、标高/轴网/单体标注与派生楼板线。
addon 让建筑专业能力显式、可审计、可整体卸载，也让第三方 addon 走同一条
`composeBundles` 路径。

## 装配

```ts
import { ARCH_MASS_ADDON } from '@building-in-one/bio-bundle-addon-arch-mass'
import { composeBundles } from '@building-in-one/bio-bundle'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

const { profile } = composeBundles({
  base: ARCH_SCHEME_BUNDLE,
  addons: [ARCH_MASS_ADDON],
})
```

`bundle.json` 是 `src/manifest.ts` 的同源分发形态，由 `src/manifest.test.ts`
逐字段校验。
