# `@building-in-one/bio-plugin-sunlight`

建筑方案日照分析插件（[ADR-0064](../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M1）。

## 装到哪

**只**通过官方 addon `@building-in-one/bio-bundle-addon-sunlight` 叠加到
`arch-scheme`；`modeling`（纯三维建模）、`cad-only`、`struct`、`bim` 都不装。
`examples/bio-demo-web/src/profile-bundle.test.ts` 用真实 addon 钉住"不泄漏"。

## M1 提供什么

| 贡献 | 位置 |
|---|---|
| 「日照」Ribbon 页签（`order: 95`） | `client/index.js` |
| `sunlight.toggle` / `.now` / `.date` / `.shadow` | `client/index.js` |
| 「日照参数」面板（右栏 `analysis`） | `client/panel.js` |
| 方向光（`castShadow`）+ 太阳轨迹 `LineSegments` + 太阳小球 | `client/scene-provider.js` |
| 太阳位置天文算法（PSA 低精度，±0.1°） | `client/solar-position.js` |
| 一天轨迹采样（单位方向向量） | `client/sun-path.js` |

## 边界

- 客户端模块是浏览器 ESM：只 import 相对路径、`three`、`@building-in-one/bio-i18n`；
  不 import `bio-ui`，也不 import `bio-plugin-cad3d`；
- 几何来自 `api.viewport.sceneMesh()` 的**只读三角网格快照**（M0 契约），
  阴影相机用它定 near/far/left/right；
- `api.viewport` 缺席时降级：面板显示「三维视口未就绪」，命令禁用并在 tooltip
  说明原因——不假装成功。

## 测试

```bash
pnpm test                                   # 根门禁（含本包 client/test）
node --test packages/bio-plugin-sunlight/client/test/*.test.js
```

M2（Worker BVH 累计日照云图）与 M3（规范判定 / 报告 / AI 工具）尚未实施。
