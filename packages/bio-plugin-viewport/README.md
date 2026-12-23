# `@building-in-one/bio-plugin-viewport`

三维视口的**薄插件**（Phase 6）。它只做生命周期与能力声明、外加一个用户级
「3D 视图」背景设置分区；视口实现全部在
[`@building-in-one/bio-viewport`](../bio-viewport)（库，不是插件）。

```text
profile（modeling / arch-scheme / struct）
  └── bio-plugin-viewport   capability viewport3d + ctx.viewport3d
        └── @building-in-one/bio-viewport
```

## 它做什么

- 在 profile 清单里声明 `capabilities: ['viewport3d']`、`provides: ['viewport3d']`；
- 服务端 `ctx.viewport3d` 提供 `Viewport3dService`：
  - `policy`：默认 DPR 上限 / 自动首帧 / 按需渲染（`'on-demand'`）；
  - `createHost(options)`：委托内核 `createViewportHost`，只补齐策略字段；
  - `registerProvider(host, kind, provider)`：按 `scene` / `pick` / `overlay`
    委托 host 的 `add/remove*Provider`；
- 客户端 `globalThis.__bioViewport3d`：同一份 capability / policy / 工厂 /
  provider 入口，供宿主编排与后续迁移使用；
- 客户端注册「设置 → 界面 → 3D 视图」分区：用户级背景颜色偏好
  （`default` / 自定义 `#rrggbb`），由 `@building-in-one/bio-viewport` 负责
  持久化与广播，CAD3D / 结构 / BIM 的视口统一生效。

## 它**不**做什么

- 不注册 Ribbon、面板、dock 标签、工具或 HTTP 路由；设置里只有「3D 视图」
  背景颜色一个分区（不把专业视图偏好搬进来）；
- 不复制 renderer / camera / controls / 渲染循环 / resize / DPR / dispose；
- 不要求专业插件改 import：`bio-plugin-struct` / `bio-plugin-cad3d` 继续直接
  依赖内核库，薄插件缺席时照常工作（"库可用即可"的回退）。

## 可选依赖与禁用提示

专业插件**不** `requires` / `inject` 本插件。因此：

- 禁用本插件后，struct / CAD3D 的视口行为不变（库直连）；
- profile 的 `viewport3d` 能力变为 `false`（`/api/profile` 可读）；
- 专业客户端模块会在装配时给出一条明确的降级提示（不是崩溃）。

如果未来某专业插件把本插件改成硬依赖，装配报告会以可读诊断失败；
这是那个插件的选择，不是本包的默认语义。

## 用法

服务端（宿主/测试）：

```ts
import { createHost } from '@building-in-one/bio-host'
import viewportPlugin from '@building-in-one/bio-plugin-viewport'

const host = createHost()
await host.start()
await host.use(viewportPlugin, { maxPixelRatio: 2 })
host.ctx.viewport3d.createHost({ container, units: { length: 'm' } })
```

浏览器（薄插件客户端已由 profile 下发时）：

```js
const viewport3d = globalThis.__bioViewport3d
if (viewport3d?.capability === 'viewport3d') {
  const host = viewport3d.createHost({ container, units: { length: 'm' } })
}
```

专业插件仍可直接 import 库；这条路径不依赖薄插件：

```js
import { createViewportHost } from '@building-in-one/bio-viewport'
```

## 契约

- 能力/策略/工厂的稳定常量在 `src/types.ts` / `src/policy.ts`；
- 服务在 `src/service.ts`，插件组件在 `src/index.ts`；
- 客户端镜像在 `client/index.js`，两份常量由
  `client/test/index.test.js` 钉住一致；
- 设置分区在 `client/settings.js`（偏好读写/广播委托
  `@building-in-one/bio-viewport`）；预设色数据在
  `client/background-presets.js`，中英文词条在 `client/messages.js`
  （`viewport` 命名空间）；
- 路线图与 Phase 6 结论见
  [`docs/viewport-core-migration.md`](../../docs/viewport-core-migration.md)，
  provider 边界见
  [`docs/viewport-provider-architecture.md`](../../docs/viewport-provider-architecture.md)。

许可：MIT OR Apache-2.0。
