# `@building-in-one/bio-viewport`

BiO 三维视口**内核**。Phase 1 起提供真实 three 宿主，Phase 2 起提供拾取与
选择内核：

- `renderer` / `scene` / `PerspectiveCamera` / `OrbitControls`
- 按需渲染循环（空闲不占 `requestAnimationFrame`）/ `resize` / DPR / `dispose`
- `fit()` / `zoomExtents()` / `flyTo()`
- `resize` / `frame` / `dispose` 事件，以及 `addFrameHandler` / `addAfterRenderHandler`
- 基线契约：`SceneProvider` / `PickProvider` / `OverlayProvider` / `SelectionChange`
- **拾取**：`Picker`（`THREE.Raycaster` 的唯一封装）/ 屏幕空间 AABB 索引
  （`buildScreenPointIndex` / `buildScreenSegmentIndex`）/ 框选二维几何
  （`selectInBox` / `pickScreenBox`）/ provider `pickables()` + `resolve()`
- **选择**：`SelectionStore`（replace / add / toggle、全选、清空、主选中、
  变化事件）
- **过滤**：`SelectionGate`（隐藏 / 整类隐藏 / 未激活 → 不可选；锁 → 只禁写）
  与 `isSelectionHidden`（模型树/命令选择同一口径）

结构视口已默认接入 host + picker + selection + gate；旧路径保留回退。
CAD3D 尚未接入（Phase 2 边界）。
路线图、Phase 1/2 执行结果与验收矩阵见
[`docs/viewport-core-migration.md`](../../docs/viewport-core-migration.md)，
Phase 1/2 性能对比见
[`docs/ui-mockups/real/p345-perf-comparison.json`](../../docs/ui-mockups/real/p345-perf-comparison.json)、
[`docs/ui-mockups/real/p347-perf.json`](../../docs/ui-mockups/real/p347-perf.json)，
Phase 2 验收见 [`p347-acceptance.md`](../../docs/ui-mockups/real/p347-acceptance.md)。

## Phase 2 内核用法

```ts
import {
  Picker,
  SelectionStore,
  SelectionGate,
  buildScreenPointIndex,
  nearestScreenPoint,
  pickScreenBox,
  cameraProjectionKey,
} from '@building-in-one/bio-viewport'

const picker = new Picker({ camera, domElement: canvas })
picker.setFromClient(event.clientX, event.clientY) // 或 setFromNdc / setFromCssPoint

// 1) provider 路径：内核只按 provider 声明的对象求交，解析交回领域层
const hit = picker.pickProviders([structPickProvider, cadPickProvider])
// → { providerId, hit, selection } | null

// 2) 屏幕空间路径（上万构件）：索引在几何/相机变化时建一次，之后只查询
const index = buildScreenPointIndex(points, (world) => project(world))
const hit = nearestScreenPoint(index, cursor, {
  radiusPx: coarseRadius,
  ray: picker.ray,
  threshold: worldTolerance,
  isSelectable: (id) => gate.isSelectable({ kind: 'member', id }),
})

// 3) 框选：窗口 / 交叉 + 统一过滤
const picked = pickScreenBox(actors, normalizedBox, 'crossing', (id, role) =>
  gate.isSelectable({ kind: role === 'point' ? 'node' : 'member', id }),
)

// 4) 选择状态机：合并/主选中/事件；领域 store 仍是最终真相
const selection = new SelectionStore({
  primaryKindOrder: ['member', 'node'],
  isSelectable: (item) => gate.isSelectable(item),
})
selection.apply([{ kind: 'member', id: 5 }], { mode: 'add', source: 'box' })
```

领域层**不再**自建 `THREE.Raycaster`：点选/框选/hover 的射线、粗筛、框选几何
都在内核，领域层只保留"结点 → 构件 / 批次下标反查 / 写回 store"这类结构语义。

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
ResizeObserver 在 Node 里验证真实宿主的同一套语义；契约类型与假宿主仍在
`@building-in-one/bio-viewport/testing`，供其他包做无 WebGL 的生命周期测试。

Phase 2 新增（Node，无 WebGL）：

| 文件 | 覆盖 |
|---|---|
| `src/box-select.test.ts` | 窗口/交叉语义、退化矩形、板多边、坏输入（11 项） |
| `src/screen-index.test.ts` | 索引 vs 全量扫描逐条对拍、阈值边界、tie-break、坏投影、查询加速比（7 项） |
| `src/picker.test.ts` | 真实相机/真实 three 网格：射线、世界距离、provider pickables/resolve、屏幕点/线段拾取、框选、投影签名（8 项） |
| `src/selection.test.ts` | replace/add/toggle、主选中、清空、过滤计数、事件、不可变快照（11 项） |
| `src/hidden-filter.test.ts` | 隐藏/整类隐藏/未激活/锁定口径、kind 命名空间、快照、模型树判定（7 项） |

真机契约在 `docs/ui-mockups/real/p345-acceptance.mjs`（Phase 1 宿主）与
`p347-acceptance.mjs`（Phase 2：内核 picker/selection/filter 浏览器契约 +
结构视口点选/框选/hover/隐藏/锁定 + A/B 性能）。

## 开发

```bash
pnpm --filter @building-in-one/bio-viewport run build
pnpm --filter @building-in-one/bio-viewport run test
pnpm --filter @building-in-one/bio-viewport run typecheck
```

根仓库的 `pnpm run build` / `pnpm run typecheck` 已接入本包。

## 非目标（现在不做）

- 不改 CAD3D 现有视口（Phase 2 只把结构接入 picker/selection/filter）；
- 不把结果、荷载、CAD 子对象塞进内核；
- 尚未抽取 gizmo / 实现子物选择 / 色条 / 相机预设（Phase 3–4）；
- 不拆仓（拆仓条件见路线图 §9）。
