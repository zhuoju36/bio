# `@building-in-one/bio-viewport`

BiO 三维视口**内核**。Phase 1 起提供真实 three 宿主，Phase 2 起提供拾取与
选择内核，Phase 3 起提供相机预设 / 网格 / 剖切 / 变换手柄，Phase 4 起提供
色条与浮层宿主，Phase 5 起提供 provider 生命周期 / 对象所有权 / 变更广播：

- `renderer` / `scene` / `PerspectiveCamera` / `OrbitControls`
- 按需渲染循环（空闲不占 `requestAnimationFrame`）/ `resize` / DPR / `dispose`
- `fit()` / `zoomExtents()` / `flyTo()`
- `resize` / `frame` / `dispose` 事件，以及 `addFrameHandler` / `addAfterRenderHandler`
- 基线契约：`SceneProvider` / `PickProvider` / `OverlayProvider` / `SelectionChange`
- **provider v2**（Phase 5）：`ProviderOwnership` 对象所有权（倒序/幂等/防双释放）、
  `dispatchSceneChange()` 按注册顺序广播、`attach/update` 生命周期、三类 provider
  id 快照
- **拾取**：`Picker`（`THREE.Raycaster` 的唯一封装）/ 屏幕空间 AABB 索引
  （`buildScreenPointIndex` / `buildScreenSegmentIndex`）/ 框选二维几何
  （`selectInBox` / `pickScreenBox`）/ provider `pickables()` + `resolve()`
- **选择**：`SelectionStore`（replace / add / toggle、全选、清空、主选中、
  变化事件）
- **过滤**：`SelectionGate`（隐藏 / 整类隐藏 / 未激活 → 不可选；锁 → 只禁写）
  与 `isSelectionHidden`（模型树/命令选择同一口径）
- **相机**：`camera-presets.ts` —— 透视 / 立面 / 平面 / 六向 / `fit` 的纯数学
  （`cameraPresetPose` / `fitCameraPose` / `fitDistance`）与机架适配
  （`applyCameraPreset` / `applyCameraFit`，过渡走 `flyTo`）
- **网格**：`grid.ts` —— `gridLayout`、`buildGrid`（一张顶点色 `LineSegments`）、
  `buildAxes`、`createGrid`（挂场景 / 显隐 / 换布局 / 摆位 / 释放）
- **剖切**：`section.ts` —— 状态数学（offset / flip / constant）、裁剪平面、
  逐材质挂载、剖切面示意与清理（`createSection`）
- **手柄**：`gizmo.ts` —— translate / rotate / scale + 中心方块、局部/全局坐标系、
  屏幕恒定大小、按类型优先级的拾取与 `onPick` / `onHover` 回调
- **色条**：`legend.ts`（P340 布局数学：刻度左/条右、328/240、格式 hook、
  `to top` 渐变）+ `colorbar.ts`（DOM 渲染、dataset 定位器、增量写入）
- **浮层**：`overlay.ts` —— HUD 槽、顶部 toast 槽、右键菜单槽的通用宿主与
  生命周期；toast 时序 3600 + 250ms，颜色全部走 CSS 变量
- **视口截图**：`screenshot.ts` —— `captureViewportScreenshot` / `saveViewportScreenshot`
  把视口根节点的 WebGL 画布与 DOM 叠加层（图例/提示/HUD）合成 PNG 并下载；
  支持 DPR 倍率、文件名前缀与「仅画布」降级。使用截图的视口须在创建 renderer 时
  开启 `preserveDrawingBuffer`（结构 / CAD3D / BIM 已开启）。
- **只读网格快照 / 视口服务**（M0，[ADR-0064](../../docs/adr/0064-arch-scheme-sunlight-analysis.md)）：
  `scene-mesh.ts` 的 `SceneMeshSource` / `SceneMeshSnapshot` 契约（世界坐标
  `Float32Array` / `Uint32Array`，**零 three 依赖**）与 `createSceneMeshRegistry()`
  （多来源合并、`revision` 取最大值、重复 id 抛错）；`viewport-service.ts` 的
  `createViewportService()`（**先注册后 attach**、detach 不 dispose 调用方对象、
  重复 attach 抛错）——分析类插件经它拿几何，不 import 几何生产方

结构视口已默认接入 host + picker + selection + gate + 相机预设/`fit` + 网格 +
色条 + toast/菜单槽，Phase 5 起再以 4 个 provider 注册域内容
（`struct-model` / `struct-results` / `struct-pick` / `struct-overlay`）；
旧路径（`?bioViewportHost=legacy`）整段保留回退。CAD3D（P353 起）也已默认接入
host + picker + 相机预设方向 + `fit`，并用 4 个适配层 provider 注册域内容
（`cad3d-bodies` / `cad3d-results` / `cad3d-body` / `cad3d-gizmo`）；它的
剖切与工作平面网格本来就跑在本包 `createSection` / `createGrid` 上。
`Gumball` 仍由 CAD3D 领域层持有（拖拽/控制点/外部目标/撤销语义），**未**换成本包
`gizmo.ts`；曲线/曲面/网格/SDF 的批次重建也没有 provider 化（P295/P301 的合批
与 LOD 性能路径不动）。CAD3D 三维视口没有色条/HUD，Phase 4 因此只交付内核
模块与契约。接入边界与残留见
[`docs/viewport-provider-architecture.md`](../../docs/viewport-provider-architecture.md) §6。
Phase 6 新增的 [`bio-plugin-viewport`](../bio-plugin-viewport) 是装配层薄插件：
只声明 `viewport3d` 能力、提供 host 工厂/provider 注册入口与默认 DPR/循环策略，
不复制本包的 renderer/camera/loop；本包仍是视口实现的唯一来源。
路线图、Phase 1–6 执行结果与验收矩阵见
[`docs/viewport-core-migration.md`](../../docs/viewport-core-migration.md)，
Phase 1–5 性能对比见
[`docs/ui-mockups/real/p345-perf-comparison.json`](../../docs/ui-mockups/real/p345-perf-comparison.json)、
[`docs/ui-mockups/real/p347-perf.json`](../../docs/ui-mockups/real/p347-perf.json)、
[`docs/ui-mockups/real/p348-perf.json`](../../docs/ui-mockups/real/p348-perf.json)、
[`docs/ui-mockups/real/p350-perf.json`](../../docs/ui-mockups/real/p350-perf.json)，
Phase 2–4 验收见 [`p347-acceptance.md`](../../docs/ui-mockups/real/p347-acceptance.md)、
[`p348-acceptance.md`](../../docs/ui-mockups/real/p348-acceptance.md)、
[`p350-verify-log.txt`](../../docs/ui-mockups/real/p350-verify-log.txt)。

## 视口截图

```ts
import { captureViewportScreenshot, saveViewportScreenshot } from '@building-in-one/bio-viewport'

// 只取像素（上传、剪贴板或测试）
const result = await captureViewportScreenshot(viewportRoot, {
  filenamePrefix: 'struct',
})
// result: { blob, filename, width, height, includedOverlays }

// 捕获并触发浏览器下载
await saveViewportScreenshot(viewportRoot, { filenamePrefix: 'struct' })
```

`root` 是视口的 DOM 根节点（含 WebGL canvas 与图例/HUD 等 DOM 叠加层）；输出
包含根节点内可见内容，不含侧栏/功能区。`includedOverlays: false` 表示
`foreignObject` 栅格化失败后降级为只保存画布，调用方应向用户说明。
结构 / CAD3D / BIM 的命令入口见 [`docs/viewport-screenshot.md`](../../docs/viewport-screenshot.md)。

## M0：跨插件视口桥（ADR-0064）

```ts
// 1) 宿主装配层：一个应用一个实例，挂到 facade 的 api.viewport 上
import { createViewportService } from '@building-in-one/bio-viewport'
const service = createViewportService()

// 2) 几何生产方（bio-plugin-cad3d）：真实宿主就绪后附着
const detach = service.attachHost({
  addSceneProvider: (p) => host.addSceneProvider(p),
  removeSceneProvider: (id) => host.removeSceneProvider(id),
  addPickProvider: (p) => host.addPickProvider(p),
  removePickProvider: (id) => host.removePickProvider(id),
  addOverlayProvider: (p) => host.addOverlayProvider(p),
  removeOverlayProvider: (id) => host.removeOverlayProvider(id),
})

// 3) 分析插件：注册 provider / 读只读网格快照（可以比宿主先 apply）
api.viewport?.registerOverlayProvider(sunOverlay)
const snapshot = api.viewport?.sceneMesh() ?? null // null = 没有来源/交不出

// 4) 宿主销毁：先 detach（按注册倒序移除 provider，不 dispose 调用方对象）
detach()
```

`SceneMeshEntry` 的 `positions` / `normals` / `indices` 都是**世界坐标**、只读；
`lengthUnit` 沿用 `ViewportUnits.length`。生产方交不出时 `snapshot()` 返回
`null`，**不**伪造空快照；空场景则是 `meshes: []` 的合法快照——两者含义不同。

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
- `addSceneProvider` 注册时立刻 `build({ scene, units, ownership, requestRender })`；
  `addOverlayProvider` 注册时先调 `attach?.(context)`（建 DOM/资源）；
- 每个 provider 有独立 **`ProviderOwnership`**：移除/销毁时先
  `provider.dispose()`，再按登记倒序释放 `ownership` 里的资源；重复登记
  同一对象只释放一次；`build/attach` 抛错时已登记资源立即释放且不进入注册表；
- `dispatchSceneChange(change)` 按**全局注册顺序**调用所有 provider 的
  `update?()`（同一 change 只广播一次），最后 `requestRender()`；
- 三类 provider id 快照：`sceneProviderIds` / `pickProviderIds` /
  `overlayProviderIds`；
- 移除不存在的 id 是 no-op；移除已注册 provider 会调用 `dispose()`；
  单个 provider 抛错不阻断其余 provider 与 renderer/DOM 清理；
- `dispose()` 按全局注册顺序**倒序**释放 provider，只执行一次；
- 销毁后再注册 / 改交互模式 / `fit()` / `flyTo()` / `on()` / `dispatchSceneChange()`
  抛 `ViewportDisposedError`；`requestRender()` 是 no-op；
- `resize` / `frame` / `dispose` 事件是唯一的观察面，宿主不暴露内部生命周期数组。

## Phase 5 内核用法（provider v2）

```ts
import { createViewportHost, createProviderOwnership } from '@building-in-one/bio-viewport'

const host = createViewportHost({ container, units: { length: 'm' } })

// 1) 场景 provider：build 里把自有组挂进宿主；资源登记到 ownership
host.addSceneProvider({
  id: 'struct-model',
  build({ scene, ownership }) {
    ownership.add({ dispose: () => group.clear() })
    scene.add(group)
  },
  update(change) {
    if (change.kind === 'rebuild') rebuild(change.detail) // 一次 dispatch 合并重建
  },
  dispose() {
    /* 领域清理（摘组/停观察者）；资源由 ownership 兜底 */
  },
})

// 2) 拾取 provider：pickables 每次实时读；resolve 只返回领域标签
host.addPickProvider({
  id: 'struct-pick',
  pickables: () => currentMeshes(),
  resolve: (hit) => ({ kind: 'member', id: hit.object.userData.memberId }),
})

// 3) 覆盖层 provider：attach 建 DOM，render 在真实 draw 之后按帧调用
host.addOverlayProvider({
  id: 'struct-overlay',
  attach({ ownership }) {
    const bar = createColorbar({ parent: wrapper })
    ownership.add({ dispose: () => bar.destroy() })
  },
  update() { legendDirty = true },
  render() { if (legendDirty) { bar.render(spec); legendDirty = false } },
  dispose() {},
})

// 4) 一次广播：注册顺序执行，最后请求一帧
host.dispatchSceneChange({ kind: 'rebuild', detail: plan })
```

契约完整说明、所有权释放顺序与领域 provider 映射见
[`docs/viewport-provider-architecture.md`](../../docs/viewport-provider-architecture.md)。

## Phase 3 内核用法

```ts
import {
  applyCameraPreset,
  applyCameraFit,
  cameraPresetPose,
  gridLayout,
  createGrid,
  createSection,
  sectionPlaneFromPlane,
  createGizmo,
} from '@building-in-one/bio-viewport'

// 1) 相机预设 / fit：机架只要求 camera + 观察目标 + 可选 flyTo
applyCameraPreset(
  { camera: host.camera, target: host.controls.target, flyTo: host.flyTo },
  1, // 1 透视 / 2 立面 / 3 平面，或 'plan' / 'front' / 'top' …
  box,
  { animate: true, duration: 200 },
)
applyCameraFit(rig, box) // 1.2 外扩 + near/far + controls.min/maxDistance

// 2) 网格：几何建在局部 XY，位置/朝向由调用方摆到工作平面
const grid = createGrid({
  scene,
  layout: gridLayout(span, spacing), // 1→2→5→10 加粗
  visible: store.showGrid,
})
grid.setLayout(nextLayout) // 只重建几何，保留显隐/摆位
grid.setTransform(position, quaternion)

// 3) 剖切：状态 → 裁剪平面 → 逐材质挂载 + 示意面
const section = createSection({
  scene,
  materials: () => myMaterials, // 领域层给"哪些材质该被裁"
})
section.apply(sectionPlaneFromPlane(workplane, offset, flipped))
section.attach(newMaterial) // 新建材质立即继承
section.dispose() // 关剖切 = 清 clippingPlanes + 摘示意面

// 4) 变换手柄：屏幕恒定大小 + 按类型优先级拾取
const gizmo = createGizmo({
  scene,
  sizePx: 80,
  onPick: (hit) => hit && startDrag(hit.axis, hit.kind),
})
gizmo.setCenter(selectionCenter)
gizmo.setOrientation({ mode: 'local', quaternion: objectWorldQuaternion })
gizmo.updateScreenSize(camera, canvasHeight) // 每帧/相机变化后调用
gizmo.pick(picker.raycaster) // 命中 translate/rotate/scale/screen
```

## Phase 4 内核用法

```ts
import {
  createColorbar,
  createOverlayHost,
  legendLayout,
  legendGradientCss,
} from '@building-in-one/bio-viewport'

// 1) 布局 + 渐变：颜色/文字由领域层给，内核只排竖条方向与尺寸
const layout = legendLayout({ width: 1600, height: 900, windowWidth: 1600 })
// → { barHeight: 328, tickSide: 'left', barLeft, labelWidth, … }

// 2) 色条 DOM：标题 / 刻度列（左）/ 条（右）/ 可选脚注；dataset 供验收读取
const colorbar = createColorbar({ parent: wrapper })
colorbar.render(
  {
    title: '位移 (mm)',
    ticks: ['2.000', '1.000', '0.000'], // 上 → 下
    gradient: legendGradientCss(range, {
      colorAt: (value) => contourColor(value, range),
    }),
    note: '', // D/C 云图不渲染脚注
  },
  { width: wrapper.clientWidth, height: wrapper.clientHeight, windowWidth: innerWidth },
)

// 3) 浮层宿主：HUD（默认不建）/ 顶部 toast / 右键菜单槽
const overlay = createOverlayHost({ parent: wrapper, hud: false })
overlay.toast.controller.show('结果视图：弯矩 M_z', 'info')
overlay.menu.showAt(x, y) // 菜单项由领域层建在 overlay.menu.element 里
overlay.destroy() // 释放 toast 计时器 + 移除 root
```

颜色全部由 CSS 变量给（`--bio-viewport-legend-*` / `--bio-viewport-menu-*`），
内核不写死色值；深/浅色值由 `bio-ui` 的 token 两套定义。`legendLayout` 的
P340 规则：常规高度 328、窄窗口 240、刻度在左、颜色条在右、大值在上。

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

Phase 3 新增（Node，无 WebGL）：

| 文件 | 覆盖 |
|---|---|
| `src/camera-presets.test.ts` | 预设归一化/方向/up、预设与 fit 摆放数学、机架适配（瞬移/过渡/重绘）、`fitDistance`（7 项） |
| `src/grid.test.ts` | 布局序列、顶点色分组、外部材质不回收、显隐/换布局/摆位/释放、坐标轴（6 项） |
| `src/section.test.ts` | offset/flip/constant、方向+位置构造、包围盒 offset 范围、材质挂载、示意面、释放（8 项） |
| `src/gizmo.test.ts` | 手柄数量/材质、优先级、屏幕恒定大小、拾取回调、局部/全局、释放（9 项） |

真机契约在 `docs/ui-mockups/real/p345-acceptance.mjs`（Phase 1 宿主）、
`p347-acceptance.mjs`（Phase 2：内核 picker/selection/filter 浏览器契约 +
结构视口点选/框选/hover/隐藏/锁定 + A/B 性能）与
`p348-acceptance.mjs`（Phase 3：相机预设/网格/剖切/手柄内核契约 + 结构接入 +
CAD3D 剖切/网格 + A/B 相机与截图 + 性能）。

## 开发

```bash
pnpm --filter @building-in-one/bio-viewport run build
pnpm --filter @building-in-one/bio-viewport run test
pnpm --filter @building-in-one/bio-viewport run typecheck
```

根仓库的 `pnpm run build` / `pnpm run typecheck` 已接入本包。

## 非目标（现在不做）

- 不改 CAD3D 现有 Gumball 行为（Phase 3 只把 CAD3D 的剖切/工作平面网格接入内核；
  Gumball 的拖拽/控制点语义仍在领域层，内核 gizmo 尚未接管）；
- 不把结果、荷载、CAD 子对象塞进内核；
- 尚未抽取色条 / HUD / toast / overlay（Phase 4）；
- 不拆仓（拆仓条件见路线图 §9）。
