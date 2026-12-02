# `@building-in-one/bio-viewport`

BiO 三维视口**内核**。Phase 0 只落地契约骨架：类型、版本号、假宿主与契约测试，
**没有** renderer / camera / 渲染循环实现，也**没有** three 依赖。

路线图与迁移验收见 [`docs/viewport-core-migration.md`](../../docs/viewport-core-migration.md)，
Phase 0 基线数据见 [`docs/ui-mockups/real/p343-baseline.json`](../../docs/ui-mockups/real/p343-baseline.json)。

## 边界（硬约束，由 `src/boundary.test.ts` 钉住）

本包是内核，不是业务插件。运行时源码（`src/**/*.ts`，测试文件除外）：

1. **只允许相对 `import`**。不 import `three`、不 import `bio-ui`、不 import
   任何 `bio-plugin-*`、不 import 任何结构/CAD 领域包或领域类型；
2. `package.json` **没有** `three` 依赖，也**没有** three `peerDependency`
   （Phase 0 明确不碰 three；Phase 1 抽取 `ViewportHost` 时才按路线图引入）；
3. 三个不透明句柄（`ViewportScene` / `ViewportCamera` / `ViewportControls` /
   `ViewportObject`）现在都是 `unknown`，避免把 three 类型写进公开 API；
4. `exports` 只暴露 `.` 与 `./testing`，不暴露内部文件路径；
5. 设计 token 不在这里消费：后续通过 CSS 变量 / adapter 注入，内核不 import
   `bio-ui`。

领域层（`bio-plugin-struct`、`bio-plugin-cad3d`）只实现 provider 契约，**反向
依赖禁止**。Phase 1 之前两个专业视口实现保持原样，本包不接线、不改行为。

## Phase 0 交付

```text
src/
  index.ts            只导出类型 + BIO_VIEWPORT_VERSION
  contracts.ts        ViewportHost / SceneProvider / PickProvider / OverlayProvider
  testing/fake-host.ts  内存版假宿主（生命周期语义的唯一真值）
  testing/index.ts      `@building-in-one/bio-viewport/testing` 入口
  boundary.test.ts    边界防回归
  fake-host.test.ts   生命周期 / 销毁 / 重复注册契约
```

## 契约语义

- **同 kind 重复 id 抛错**：`ProviderRegistrationError`（带 `providerKind` /
  `providerId`）；跨 kind 同 id 允许（一个场景 provider 和一个 overlay
  provider 可以都叫 `struct`）。
- **移除不存在的 id 是 no-op**；移除已注册 provider 会调用它的 `dispose()`。
- **销毁按全局注册顺序倒序**释放 provider（后注册先释放），并清空注册表。
- **`dispose()` 幂等**：第二次调用不重复释放 provider。
- 销毁后再注册 / 移除 / 改交互模式 / `fit()` 抛 `ViewportDisposedError`。
- 交互模式只接受 `'select' | 'gumball' | 'draw'`，非法值抛
  `ViewportInteractionModeError` 且不落地。
- 拾取按 provider 逐个询问，**不共享** resolve 实现：结构是对象级，CAD 是
  对象 + 面/边/控制点，两者语义不同。

这些错误类目前在 `contracts.ts` 里定义、从 `./testing` 导出，**不从主入口导出**
（主入口 Phase 0 只有类型与版本）。Phase 1 加 `createViewportHost` 时再决定
错误类的公开路径。

## 使用

Phase 0 没有运行时工厂，主入口只有类型：

```ts
import type {
  ViewportHost,
  SceneProvider,
  PickProvider,
  OverlayProvider,
} from '@building-in-one/bio-viewport'
import { BIO_VIEWPORT_VERSION } from '@building-in-one/bio-viewport'
```

契约测试用假宿主：

```ts
import { createFakeViewportHost } from '@building-in-one/bio-viewport/testing'

const host = createFakeViewportHost({
  container: element,
  units: { length: 'm', force: 'kN' },
})
```

## 开发

```bash
pnpm --filter @building-in-one/bio-viewport run build
pnpm --filter @building-in-one/bio-viewport run test
pnpm --filter @building-in-one/bio-viewport run typecheck
```

根仓库的 `pnpm run build` / `pnpm run typecheck` 已接入本包。

## 非目标（现在不做）

- 不重写结构视口 / CAD 视口，不改变现有交互语义；
- 不把结果、荷载、CAD 子对象塞进内核；
- 不一次性抽完 renderer/camera/gizmo/色条（Phase 1 只抽
  renderer/camera/loop/resize/fit）；
- 不拆仓（拆仓条件见路线图 §9）。
