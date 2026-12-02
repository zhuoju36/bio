# `@building-in-one/bio-viewport`

BiO 三维视口**内核**。Phase 1 起提供真实 three 宿主：

- `renderer` / `scene` / `PerspectiveCamera` / `OrbitControls`
- 按需渲染循环（空闲不占 `requestAnimationFrame`）/ `resize` / DPR / `dispose`
- `fit()` / `zoomExtents()` / `flyTo()`
- `resize` / `frame` / `dispose` 事件，以及 `addFrameHandler` / `addAfterRenderHandler`
- 基线契约：`SceneProvider` / `PickProvider` / `OverlayProvider`

结构视口已默认接入；旧路径保留回退。CAD3D 尚未接入。
路线图、Phase 1 执行结果与验收矩阵见
[`docs/viewport-core-migration.md`](../../docs/viewport-core-migration.md)，
Phase 1 性能对比见
[`docs/ui-mockups/real/p345-perf-comparison.json`](../../docs/ui-mockups/real/p345-perf-comparison.json)。

## 边界（硬约束，由 `src/boundary.test.ts` 钉住）

本包是内核，不是业务插件。运行时源码（`src/**/*.ts`，测试文件除外）：

1. **只允许相对 `import` 与 `three`**。不 import `bio-ui`、不 import 任何
   `bio-plugin-*`、不 import 任何结构/CAD 领域包或领域类型；
2. `three` 是 **peerDependency**（`^0.187.0`），另以 devDependency 供本仓构建/测试；
   消费方必须自备同一份 three，避免浏览器里出现两个 `WebGLRenderer`/两套
   `Object3D` 类型；
3. `exports` 只暴露 `.` 与 `./testing`，不暴露内部文件路径；
4. 设计 token 不在这里消费：canvas 只做结构性的 `display/尺寸/touch-action`
   内联样式（已在样式门禁白名单说明），颜色/主题仍由部署方 CSS 提供。

领域层（`bio-plugin-struct`、`bio-plugin-cad3d`）只实现 provider 契约，**反向
依赖禁止**。

## 真实宿主用法

```ts
import { createViewportHost } from '@building-in-one/bio-viewport'

const host = createViewportHost({
  container: element, // HTMLElement 或 CSS 选择器
  units: { length: 'm', force: 'kN' },
  rendererOptions: { antialias: true },
  cameraOptions: { fov: 45, near: 0.1, far: 500, position: [13, -10, 9], up: [0, 0, 1] },
  controlsOptions: { target: [3, 0, 2], enableDamping: false, screenSpacePanning: true },
  // autoStart 默认 true：创建后立刻请求首帧
})

host.scene.add(myObject)
host.on('resize', ({ width, height, pixelRatio }) => {
  // 只做领域层自己的重排（宽高、DPR 已由宿主写进 renderer/camera）
})
host.on('frame', ({ frameCount, moved }) => {
  // 真正 draw 之后才发；空闲帧不发
})
host.addFrameHandler(({ moved }) => {
  // 在 render 之前；返回 { render, continue } 合并"这一帧画不画 / 继不继续"
  return { render: false }
})
host.addAfterRenderHandler(() => {
  // gizmo 等额外 pass（主场景已画完）
})

host.fit(box3)              // 包围盒 → 相机（target=球心、near/far/距离限制）
host.zoomExtents()          // 用整个 scene 的包围盒
host.flyTo(position, target, 200)
host.requestRender()        // 按需渲染；重复调用合并成同帧一次
host.resize()               // 立即重算容器尺寸 / aspect / DPR
host.dispose()              // 幂等：取消帧、释放 provider、controls、renderer、画布
```

### 生命周期语义

- 同 kind 重复 id → `ProviderRegistrationError`；跨 kind 同 id 允许；
- `addSceneProvider` 注册时立刻 `build({ scene, units })`；
- 移除不存在的 id 是 no-op；移除已注册 provider 会调用 `dispose()`；
- `dispose()` 按全局注册顺序**倒序**释放 provider，只执行一次；
- 销毁后再注册 / 改交互模式 / `fit()` / `flyTo()` / `on()` 抛
  `ViewportDisposedError`；`requestRender()` 是 no-op；
- `resize` / `frame` / `dispose` 事件是唯一的观察面，宿主不暴露内部生命周期数组。

## 契约测试

`src/viewport-host.test.ts` 用假 renderer / 假 controls / 手动 rAF / 假
ResizeObserver 在 Node 里验证真实宿主的同一套语义（31 项）；契约类型与假宿主仍在
`@building-in-one/bio-viewport/testing`，供其他包做无 WebGL 的生命周期测试。

真机契约在 `docs/ui-mockups/real/p345-acceptance.mjs`：在真实 Chromium 里创建隔离
宿主，验证 canvas、尺寸/aspect、帧循环、resize 事件、fit、幂等 dispose 与销毁后
注册抛错。

## 开发

```bash
pnpm --filter @building-in-one/bio-viewport run build
pnpm --filter @building-in-one/bio-viewport run test
pnpm --filter @building-in-one/bio-viewport run typecheck
```

根仓库的 `pnpm run build` / `pnpm run typecheck` 已接入本包。

## 非目标（现在不做）

- 不改 CAD3D 现有视口（Phase 1 只服务结构）；
- 不把结果、荷载、CAD 子对象塞进内核；
- 尚未抽取 picker / selection / gizmo / 色条 / 相机预设（Phase 2–4）；
- 不拆仓（拆仓条件见路线图 §9）。
