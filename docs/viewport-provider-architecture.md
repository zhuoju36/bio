# 视口 Phase 5–6：领域 provider 化与薄插件边界

- 状态：**结构已接入**（`struct-model` / `struct-results` / `struct-pick` /
  `struct-overlay` 四个 provider 注册到 `createViewportHost`）；**CAD3D 明确后置**；
  Phase 6 补了装配层的 `bio-plugin-viewport`（能力/工厂/注册入口），不改变
  provider 契约。
- 分支：`feat-p351`（Phase 5）/ `feat-p352`（Phase 6），Phase 6 基线 `a1e53363`。
- 相关：契约与路线图见 [`viewport-core-migration.md`](viewport-core-migration.md)；
  真机验收见 [`docs/ui-mockups/real/p351-acceptance.mjs`](ui-mockups/real/p351-acceptance.mjs)。

## 1. 一句话结论

Phase 5 交付的是**适配层 provider + 旧路径回退**，不是把结构视口的 8k 行
领域重建整体搬进内核：

- 内核新增了真正可用的 provider 生命周期（`build/attach → update → dispose`）、
  **对象所有权作用域**（`ProviderOwnership`）、按注册顺序广播
  （`dispatchSceneChange`）和三类 provider 的 id 快照；
- 结构视口把**域内容的所有权与变更入口**拆成 4 个 provider，宿主路径与
  `?bioViewportHost=legacy` 旧路径**共用同一批 provider 实例**，不重复写域逻辑；
- 结构视口的重建顺序、云图烘焙、P301 线框拾取性能路径**原样保留**；
  残留的领域分支在 §5 逐条列出，不宣称"内核里一个领域 switch 都没有"；
- CAD3D 的 `geo-viewport.js` / `viewport.js` 一行未改（§6 说明原因与后续接入面）。

## 2. provider 契约 v2（Phase 5 强化）

### 2.1 SceneProvider

```ts
interface SceneProviderContext {
  scene: ViewportScene
  units: ViewportUnits
  ownership: ProviderOwnership // 新增：对象所有权作用域
  requestRender(): void        // 新增：声明下一帧要画
}

interface SceneProvider {
  id: string
  build(ctx: SceneProviderContext): void  // 注册时调用一次
  update?(change: SceneChange): void      // 广播变更（kind 由领域约定）
  dispose(): void                         // 移除/销毁时调用一次
}
```

### 2.2 PickProvider

```ts
interface PickProvider {
  id: string
  pickables(): readonly ViewportObject[]     // 每次拾取实时读取
  resolve(hit: PickHit): ViewportSelectionItem | null
  update?(change: SceneChange): void         // 新增：变更通知
  dispose?(): void                           // 新增：可选释放
}
```

### 2.3 OverlayProvider

```ts
interface OverlayProviderContext {
  scene: ViewportScene
  camera: ViewportCamera
  units: ViewportUnits
  ownership: ProviderOwnership
  requestRender(): void
}

interface OverlayProvider {
  id: string
  attach?(ctx: OverlayProviderContext): void // 新增：注册时建 DOM/资源
  update?(change: SceneChange): void          // 新增：变更标脏
  render(ctx: OverlayRenderContext): void     // 真实 draw 之后按帧调用
  dispose(): void
}
```

### 2.4 对象所有权

`ProviderOwnership`（`packages/bio-viewport/src/provider-ownership.ts`）：

- `add(resource)`：登记（同一对象重复登记只算一次，防宿主/provider 双释放）；
- `release(resource)`：立即释放并摘掉；
- `dispose()`：按**登记倒序**释放；单个资源抛错不阻断其余资源；
- 销毁后再 `add()`：立即释放，绝不把"宿主已销毁"变成泄漏。

宿主为**每个 provider** 建独立作用域，释放顺序是：

```text
provider.dispose()   ← 领域清理（摘组/停观察者/清缓存）
然后 ownership.dispose() ← 资源兜底释放（几何/材质/DOM）
```

顺序不能反：provider 的领域清理往往还要读自己的对象。`build/attach` 抛错时，
该 provider 已登记的资源立即释放，且不进入注册表（不留半截状态）。

### 2.5 注册顺序 / 批次 / 多 provider

- 同一 kind 的 id 唯一（重复 → `ProviderRegistrationError`）；跨 kind 同 id 允许；
- `dispatchSceneChange(change)` 按**全局注册顺序**（scene / pick / overlay 混排）
  逐个调用 `update?()`，同一 change 只广播一次，最后 `requestRender()`；
- 一次 `sync` 只 dispatch 一次 `{kind:'rebuild', detail:plan}`，结构侧两个场景
  provider 按注册顺序各执行自己那一半重建——这就是"批处理"的落点：
  同一帧不会因为"模型变了 + 结果变了"触发两次全量重建；
- `dispose()` 按注册倒序释放，单个 provider 抛错不阻断其余 provider 与
  renderer/DOM 清理；
- `sceneProviderIds` / `pickProviderIds` / `overlayProviderIds` 是只读快照，
  诊断/验收据此证明"域内容真的注册进来了"。

## 3. 结构视口 provider 映射

| provider | kind | 拥有内容 | `update` 行为 |
|---|---|---|---|
| `struct-model` | Scene | 节点/框架/面/体块/支座/连接/标签/选中组；场景组挂载（含结果组） | 命中 `rebuild` 且 `plan.model`：结点索引 → `rebuildModel` |
| `struct-results` | Scene | 荷载/变形/内力/振型/结果复用批次 | 命中 `rebuild`：全量分支 `rebuildLoads → rebuildResults → updateSelection`；快速分支按 Phase 3/4 原顺序执行结果/面/线框云图/荷载/支座/网格/选中/可见性 |
| `struct-pick` | Pick | 实体网格 / 填充面 → `{kind:'member', id}`；可见性 + `SelectionGate` | 无（`pickables()` 实时读，模型换批次立即生效） |
| `struct-overlay` | Overlay | 右缘色条 DOM + 左下角数据问题清单 DOM | 标脏；下一帧按内容签名增量重画（相机转动不重写色条） |

生命周期：

```text
mount()
  ├─ host !== null:
  │    host.addSceneProvider(struct-model)   → build: 挂组
  │    host.addSceneProvider(struct-results) → build: 无操作（组已挂）
  │    host.addPickProvider(struct-pick)
  │    host.addOverlayProvider(struct-overlay) → attach: 建色条/问题清单
  └─ legacy:
       同一批 provider 实例直接 build/attach（ownership 由视口持有）
sync() → 算 plan → host.dispatchSceneChange({kind:'rebuild', detail:plan})
        （legacy: 直接调 provider.update）
unmount()
  ├─ host: host.dispose() 按注册倒序释放 provider + ownership
  └─ legacy: overlay/model/results.dispose() + ownership.dispose()
```

## 4. 行为保持（store / 命令 / 选择语义不变）

- `store` 仍是唯一真相：provider 不 import store，也不反向写 store；选择仍由
  `SelectionStore` 写回 `store.selectedMembers/selectedNodes`；
- 选择仍是**结构对象级** `{kind:'member', id}`；实体/填充面走
  `Picker.pickProviders([structPickProvider])`，线框路径仍走 P301 的屏幕空间
  索引（性能实现未改）；
- 结果/荷载/变形/色条的**文案、刻度、色阶、显隐规则**全部留在结构侧
  （`renderLegend` / `rebuildResults`），provider 只接管 DOM 与增量渲染；
- 命令行/功能区/右键菜单/框选/toast 语义未改；
- `?bioViewportHost=legacy` 仍可整段回退（provider 生命周期改由视口持有，
  域逻辑同一份）。

## 5. 残留：哪些领域分支仍在视口里（如实）

1. **重建实现本身**：`rebuildModel` / `rebuildLoads` / `rebuildResults` /
   `updateSelection` / `rebuildSurfaces` 等仍在
   `packages/bio-plugin-struct/client/viewport.js`。`applyModelSceneRebuild` /
   `applyResultSceneRebuild` 是 provider 的 rebuild hook，但函数体仍在闭包里读
   视口的相机/材质/缓存。真正把实现搬进 provider 需要拆 8k 行闭包与它依赖的
   palette/sectionGeometry/result-reuse 生命周期，风险与收益不匹配（Phase 5
   任务允许的"适配层 provider"边界）。
2. **重建计划（plan）仍在 `sync` 里计算**：provider 只负责"什么时候执行"；
   领域条件（geometry/document/solution/cloud/view…）仍在视口。
3. **线框屏幕空间拾取**：`ensureWirePickIndex` / `pickWire` 仍在视口，使用内核
   `nearestScreenPoint/nearestScreenSegment`；`PickProvider` 覆盖的是实体/填充面
   对象级解析与结点→构件语义（已模块化，纯函数可测）。CAD 子对象拾取需要时
   可直接实现同一契约（`subId` 字段已保留）。
4. **toast / 右键菜单**仍由视口直接用内核 `createOverlayHost`（不是领域
   OverlayProvider）；它们是交互回执，不是结果/荷载内容。
5. **灯光/背景/坐标轴 gizmo/工作平面网格/剖切**仍由视口直接建；网格/剖切走
   内核模块，但生命周期不经过 provider。0.1.9 起视口背景颜色另由
   `bio-viewport` 的用户级偏好/controller 驱动（CAD3D / 结构 / BIM 接入），
   但仍是在视口设置背景，不经过 provider，因此不改变此边界。
6. **选中高亮胖线层**（`selectionGlowLayer`）直接挂 `scene`，由视口管理。

这些残留都在真机回归里被覆盖（结果/荷载/选择/隐藏/色条/网格/预设/fit）。

## 6. CAD3D：P353 接入 Host + 适配层 provider（Gumball/批次后置）

**历史**：Phase 5（P351）把 CAD3D 明确后置，`bio-plugin-cad3d` 零改动；理由是
`viewport.js` 自建 renderer/loop、`geo-viewport.js` 8k 行批次/子对象/Gumball 都
绑在自建相机上，风险高于收益。

**P353 结论**：把**宿主与交互引擎**接进来，把**领域批次重建**继续留在原地：

| 项 | P353 做法 | 风险 |
|---|---|---|
| renderer / scene / camera / OrbitControls / loop / resize / DPR / dispose / fit | 全部归 `createViewportHost`（`client/viewport.js` 只取同一实例） | 低：两条路径共用同一套 domain 逻辑 |
| 实体拾取 | 内核 `Picker` + `cad3d-body` PickProvider；`PickHit.faceIndex` 新增可选字段，provider 用 `faceIdOfTriangle` 解析面号 → `subId` | 中：等价替换旧自建 `Raycaster`，p301/p312 覆盖 |
| 场景所有权 | `cad3d-bodies` / `cad3d-results` SceneProvider：mount/unmount 两个 `THREE.Group`，`rebuild` 只在 detail 带自己键时执行 | 低 |
| 坐标轴 gizmo（左上角指示器） | `cad3d-gizmo` OverlayProvider：主场景 render 后画小视口 pass（与旧实现同一 pass 顺序） | 低 |
| 标准视图 | `cameraPresetDirection` / `cameraPresetUp` 给方向与 up，**距离仍按 CAD 语义不变**；`iso` 用内核 `[0.75,-0.85,0.6]`（与旧 `[0.8,-0.8,0.65]` 差几度） | 低 |
| fit | `host.fit(box, {animate:false, direction:[0.8,-0.8,0.65], margin:1.35})` | 低（数字行为见 §8） |
| 剖切 / 工作平面网格 | 早已是内核 `createSection` / `createGrid`，P353 不改 | — |
| 曲线/曲面/网格/SDF 批次 | **不动**：仍在 `geo-viewport.js`，P295/P301 的合批/LOD/选择索引原样保留 | 这是"未 provider 化"的残留，见下 |
| `Gumball` | **不换内核 gizmo**：拖拽预览、控制点、外部目标提交、撤销语义全部保留 | 风险高，明确后置 |

如实残留（不宣称"全接完"）：

1. **批次重建没有 SceneProvider 化**：曲线/曲面/网格/SDF 的 `rebuild()` 是
   `geo-viewport.js` 的整层重建（含合批/LOD/选择索引），provider 只接管
   `bodies` / `results` 两个组的挂载与快照分发。把 8k 行批次拆成 provider
   会重写 P295/P301 的性能实现，收益不匹配。
2. **`Gumball` 未接内核 `gizmo.ts`**：CAD3D 的手柄同时服务外部 body 目标、
   控制点/控制网极点、数值输入、撤销；内核 gizmo 只覆盖"三轴平移/旋转/缩放 +
   onPick"，语义缺口大。P353 保留领域实现，并诚实标注为"未接"。
3. **选择/隐藏过滤仍由命令层与覆盖层负责**：CAD 对象 id 是 `string | number`
   （`body-1` / `cv-1`），内核 `SelectionGate` 的口径是正整数；强行映射会
   引入一套 id 转换并可能改变选择语义，因此本批不接。实体拾取的**隐藏过滤**
   已通过 provider `pickables()`（只给可见体）实现。
4. **相机预设**只用了方向/up 的纯函数，没有用 `applyCameraPreset` 的包围盒
   距离：CAD 标准视图的既有语义是"只换方向、距离不变"，改成 fit 距离会改变
   缩放体验。
5. **`fit` 数字口径**：宿主用 `fitDistance`（宽/窄窗口取更挤的一侧）并设
   `controls.minDistance/maxDistance`；旧 CAD fit 只按垂直视场、不设距离限制。
   p353 验收断言"目标点 = 包围盒中心、方向 = 默认机位"，不把距离限制写死成
   逐位相同。

生命周期（两条路径共用同一批 provider 实例）：

```text
mount()
  ├─ host:    addSceneProvider(cad3d-bodies) → mount bodies 组
  │           addSceneProvider(cad3d-results) → mount results 组
  │           addPickProvider(cad3d-body)
  │           addOverlayProvider(cad3d-gizmo) → attach（无 DOM）
  └─ legacy:  同一批 provider 直接 build/attach（ownership 由视口持有）
session.subscribe → syncSolid  → host.dispatchSceneChange({kind:'rebuild', detail:{solid}})
brep.subscribe    → syncBrep   → host.dispatchSceneChange({kind:'rebuild', detail:{brep}})
       (legacy: 直接 provider.update；provider 只处理带自己 detail 键的批次)
unmount()
  ├─ host:    host.dispose()（倒序释放 provider → 摘组 → gizmo.dispose）
  └─ legacy:  provider.dispose() + ownership.dispose() + renderer.dispose()
```

## 7. 性能

见 `docs/ui-mockups/real/p351-baseline.json`（本 worktree、同机、headless
Chromium + SwiftShader）与 Phase 1 `p345-baseline.json` 的 A/B：

- draw calls 与 Phase 0/1 相同（场景对象数没变；provider 只改所有权）；
- 首帧 / 10k 选中用同机基线 JSON 对照，门禁 ≤ +10%（单次首帧噪声大，
  文档按中位数/多轮口径引用，不拿单次当门禁）；
- 色条/问题清单从"每次 sync 重写 DOM"改为"内容签名变化才重写"，相机转动
  不重排色条（`overlay.stats().legendSkips` 可查）。

真机验收明细见 `p351-verify-log.txt`。

## 8. 验收结果（2026-12-12，`feat-p351`）

- `p351-acceptance.mjs`：**43/43 PASS**（内核 provider 契约 11 + 结构接入 17 +
  钢 D/C 4 + legacy 3 + CAD3D 后置 3 + 性能 3 + 环境 2）；
- 回归（同 worktree）：`p235` 73/73、`p289` 105/105、`p295` 54/54、
  `p296` 133/133、`p301` 65/65、`p312` 68/68、`p313` 74/74、`p315` 73/73、
  `p324` 87/87、`p326` 91/91、`p331` 80/80、`p337` 142/142、`p338` 38/38、
  `p340` 70/70、`p347` 64/64（`p347` 首轮 10k 单根中位数含离群值 +11.9%
  判定失败，复跑通过；详见迁移文档 Phase 5 结果的说明）；
- Node 测试：`bio-viewport` 160、`bio-plugin-struct` client 779、
  `bio-plugin-cad3d` client 1165、`bio-ui` 468，全过；
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全 0；
- 性能：draw calls 15（持平）、首帧 −7.3%、10k 单根 +0.6%
  （`p351-baseline.json` vs `p343`/`p345` 同机基线，门禁 ≤ +10%）。

## 9. Phase 6：薄插件与能力声明（不改变 provider 边界）

Phase 6 新增 `@building-in-one/bio-plugin-viewport`，它是**装配层**的薄插件，
不是 provider 的新实现：

```text
profile（modeling / arch-scheme / struct）
  └── bio-plugin-viewport   capability viewport3d + ctx.viewport3d
        └── @building-in-one/bio-viewport（库）
              ├── ViewportHost / createViewportHost
              └── SceneProvider / PickProvider / OverlayProvider 契约
```

- **服务面**：`ctx.viewport3d` 只提供默认 DPR/循环策略、`createHost()` 工厂、
  `registerProvider(host, kind, provider)` 入口；三者都委托内核，薄插件里没有
  renderer/camera/loop/provider 所有权实现；
- **能力声明**：profile 清单显式写 `provides: ['viewport3d']` +
  `capabilities: ['viewport3d']`；`/api/profile.capabilities.viewport3d` 由
  装配报告推导，供宿主/验收判断"这个 profile 有没有声明三维视口"；
- **可选依赖**：`bio-plugin-struct` / `bio-plugin-cad3d` **不** `requires` /
  `inject` 薄插件，继续直接 import 内核库。禁用/缺席薄插件时：
  - 视口照常工作（库直连回退），profile 装配不失败；
  - `viewport3d` 能力为 false；
  - 专业客户端输出明确降级提示（console.warn + 平台通知），不崩溃；
- **不改变 CAD3D 后置结论**：CAD3D 仍自建 renderer/loop，不经过
  `bio-plugin-viewport`；薄插件只为未来迁移提供能力/工厂/注册入口。
  本文件的 §6 仍然有效。

验收：`p352-acceptance.mjs` 27/27（struct 能力可见 + 视口、禁用薄插件回退 +
明确提示、arch-scheme CAD3D 视口），详见迁移路线图 Phase 6 执行结果。
