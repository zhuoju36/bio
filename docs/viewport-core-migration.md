# 三维视口内核迁移路线图

- 状态：**Phase 1–6 已执行并结项；Phase 7（CAD3D Host + 适配层 provider）已完成**（见 §5 Phase 7 执行结果）
- 目标：把结构设计与三维建模共用的三维视口能力抽成 `@building-in-one/bio-viewport`，两个 Bundle 作为共同基础使用
- 非目标：把结构结果、CAD 子对象、SDF、命令交互合并成一个“万能视口插件”

## 1. 现状基线

| 文件 | 行数 | 说明 |
|---|---:|---|
| `packages/bio-plugin-struct/client/viewport.js` | 8513 | 结构视口：模型、荷载、结果、色标、选择 |
| `packages/bio-plugin-cad3d/client/geo-viewport.js` | 8003 | CAD 视口：曲线/曲面/实体/SDF、批处理、Gizmo |
| `packages/bio-plugin-cad3d/client/index.js` | 13237 | CAD 命令、交互、渲染接线 |
| `packages/bio-plugin-cad3d/client/viewport.js` | - | CAD 自建 renderer/camera/controls |

已确认重复：

- `WebGLRenderer`
- `PerspectiveCamera`
- `OrbitControls`
- `Raycaster`
- 渲染循环 / resize / DPR
- 点选 / 框选 / hover / 选择高亮
- Gizmo / 变换
- 相机预设 / fit
- 网格 / 剖切
- 色条 / HUD / toast
- 材质与批处理

差异：

- 结构：节点/框架/面/体块、荷载、结果、组合、变形、色标
- CAD：曲线/NURBS/曲面/实体/网格/SDF、子对象、绘制预览、捕捉、块/图层
- 单位与尺度：结构 m/kN，CAD 图纸单位/mm
- 选择语义：结构对象级；CAD 对象 + 面/边/控制点
- 撤销/结果生命周期不同

## 2. 目标架构

```text
@building-in-one/bio-viewport
  src/
    host/            renderer / scene / camera / controls / loop / resize / dispose
    camera/          fit / presets / view cube
    picker/          raycast / point / box / hover
    selection/       选择集 / 高亮 / 隐藏过滤
    gizmo/           translate / rotate / scale
    grid/
    section/         剖切 / 裁剪
    legend/          色条 / 刻度布局
    materials/       批处理材质 / 颜色
    overlay/         HUD / toast / 菜单槽
    providers/       领域 provider 契约
    testing/         契约测试 / 夹具
    index.ts
```

领域层保留：

```text
bio-plugin-struct/
  scene/       节点/框架/面/体块/支座/连接
  loads/       荷载箭头/工况/组合
  results/     变形/内力/应力/D-C/色标

bio-plugin-cad3d/
  scene/       曲线/曲面/实体/网格/SDF
  subobject/   面/边/控制点
  commands/    绘制/捕捉/预览
```

## 3. 契约

### ViewportHost

```ts
createViewportHost({
  container,
  units,
  rendererOptions,
  onPick,
  onHover,
  onSelectionChange,
})

host.scene
host.camera
host.controls
host.addSceneProvider(provider)
host.addPickProvider(provider)
host.addOverlayProvider(provider)
host.setInteractionMode('select' | 'gumball' | 'draw')
host.fit()
host.dispose()
```

### SceneProvider

```ts
{
  id: string
  build(ctx): void
  update?(change): void
  dispose(): void
}
```

### PickProvider

```ts
{
  id: string
  pickables(): THREE.Object3D[]
  resolve(hit): { kind, id, subId? } | null
}
```

### OverlayProvider

```ts
{
  id: string
  render(ctx): void
  dispose(): void
}
```

### 约束

- 内核不 import 任何 `bio-plugin-*`
- 内核不 import `bio-ui`
- 内核不 import 结构/CAD 领域类型
- 设计 token 通过 CSS 变量或 adapter
- three.js 作为 peerDependency
- 只暴露 `exports`，不暴露内部路径
- 领域插件只依赖公开 API

## 4. 迁移原则

1. 不一次性重写
2. 先包壳，后替换
3. 每个阶段保持两个专业可用
4. 每个阶段有契约测试 + 截图 + 性能基线
5. 领域行为不迁移，只迁移引擎/交互
6. 先结构专业试点，再 CAD3D
7. 迁移期间保留旧路径，直到验收通过

## 5. 路线图

### Phase 0：基线（0.5–1 周）

交付：

- 两份视口截图基线
- 相机/选择/Gizmo/色条行为清单
- 性能基线：
  - 启动时间
  - 首帧时间
  - 10k 选中
  - 100k 曲线/构件 draw calls
  - 视口内存
- 契约测试骨架

退出条件：

- 基线可在 CI/脚本复现
- 两个专业都有回归入口

### Phase 0 执行结果（2026-12-02，基线提交 `40488106`）

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 新包空骨架 | [`packages/bio-viewport`](../packages/bio-viewport/README.md) | ✅ 只导出类型 + 版本，无 three 依赖/peerDependency |
| 契约类型 | `packages/bio-viewport/src/contracts.ts` | ✅ `ViewportHost` / `SceneProvider` / `PickProvider` / `OverlayProvider` |
| 假宿主 + 契约测试 | `packages/bio-viewport/src/testing/fake-host.ts`、`src/fake-host.test.ts` | ✅ 生命周期 / 销毁幂等 / 重复注册 / 非法模式，11 项通过 |
| 边界防回归 | `packages/bio-viewport/src/boundary.test.ts` | ✅ 禁 three / bio-ui / bio-plugin-* / 领域包；exports 只留 `.` 与 `./testing` |
| 基线脚本 | [`docs/viewport-core-migration-baseline.mjs`](viewport-core-migration-baseline.mjs) | ✅ 自起 struct / arch-scheme 演示、采集、截图、写 JSON |
| 基线数据 | [`docs/ui-mockups/real/p343-baseline.json`](ui-mockups/real/p343-baseline.json) | ✅ 两侧 renderer / 首帧 / 帧计数 / 尺寸 / 10k 选中 |
| 截图 | `docs/ui-mockups/real/p343-struct.png`、`p343-cad3d.png` | ✅ 本地生成；按仓库策略 `.png` 不入库（见 `.gitignore` 第 13 行） |

接线：根 `tsconfig.json` references、`package.json` 的 `typecheck`、发布意图清单
（`docs/legal/publish-intent.json`）与 `pnpm-lock.yaml` 已按 `bio-command` 的方式接好；
本阶段**不修改** struct / cad3d 现有视口实现。

#### 采集环境

- 采集机：Linux x64，Node v24.19.0，headless Chromium（Playwright 1.64，本机路径）
- 渲染后端：ANGLE + **SwiftShader 软件光栅**（`unmaskedRenderer` 见 JSON），
  因此首帧 / draw calls / triangles 是软件光栅下的数字，不代表真实 GPU 机器
- 页面视口 1600×1000，画布 1002×605 CSS px，DPR = 1（renderer pixelRatio 1）

#### 基线数据

`draw calls` / `triangles` 是 GL 层一个动画帧内的全部 draw（含 gizmo 等额外 pass）；
`geometries` / `textures` 取 three `renderer.info.memory`；首帧 = 页面内第一次
WebGL draw 相对 navigationStart 的时间。

| 指标 | struct（三层框架，75 构件） | CAD3D（5 直线 + 1 圆 + 立方体 + 圆柱） |
|---|---:|---:|
| 首帧（第一次 WebGL draw） | 2635.8 ms | 3469.4 ms |
| First Contentful Paint（参照） | 412 ms | 376 ms |
| 每帧 draw calls | 15 | 20 |
| 每帧 triangles | 302 | 436 |
| geometries | 9 | 14 |
| textures | 4 | 4 |
| programs | 7 | 6 |
| 整页 JS 堆 | 20.6 MB | 20.5 MB |
| WebGL | WebGL 2.0 / SwiftShader | WebGL 2.0 / SwiftShader |
| console error | 0 | 1（原生 OCCT sidecar 未设置的 503，属预期） |

10k 选中（struct，10×10 跨 × 30 层 = **10230 根构件**；CDP `ScriptDuration` 差值，
5 轮中位数 / p90，单位 ms；单次采集，宿主负载会让数字上下浮动，Phase 1 对比
只认同机/同 flags 的趋势，不把个位数 ms 当门禁）：

| 口径 | 选中 1 根 | 选中 50 根 |
|---|---:|---:|
| viewportOnly（只到视口 sync） | 15.76 / 15.90 | 13.09 / 13.52 |
| withWorkbench（整页含模型树/属性） | 78.95 / 91.78 | 80.21 / 109.77 |
| frameViewport（选择 + 下一帧） | 12.67 / 16.23 | 16.85 / 19.79 |

配套的 10k 模型耗时：生成 213 ms、`/api/struct/open` 响应 1532 ms、客户端进入
store 并稳定 4025 ms；10k 模型每帧仍是 14 draw calls / 302 triangles（批处理生效，
但本阶段不做门禁）。

#### Phase 0 未测 / 限制

- **未测 100k 曲线/构件的 draw calls**：本阶段没有可复现的 100k 夹具；不伪造数字。
- **未单独产出「相机/选择/Gizmo/色条行为清单」**：Phase 0 只交付契约类型 + 截图
  + 数值基线；逐项行为对比留到 Phase 1–4 的验收矩阵，随抽取补齐，不在本阶段
  伪造一份没验证过的清单。
- **回归入口是"可复现采集"而非自动断言**：脚本用 `--profile` 分别采 struct /
  cad3d 并写同一份 JSON，但没有阈值断言；快照对比/门禁在 Phase 1 接入。
- 截图为 headless 软件光栅，天然与真机 GPU 有差异；Phase 1 起截图回归应在同一
  环境（同 Chrome/同 flags）比较。
- 脚本依赖本机 Playwright（不在仓库依赖里）。缺 Playwright 时以退出码 2 **明确
  失败**并打印提供方式；CI 尚**未**接入该脚本，"基线可在 CI 复现"这一条只完成了
  本地/脚本可复现。

复现：

```bash
pnpm run build
node docs/viewport-core-migration-baseline.mjs            # 两侧都采
node docs/viewport-core-migration-baseline.mjs --profile=struct
P343_SKIP_PERF=1 node docs/viewport-core-migration-baseline.mjs   # 跳 10k 选中
```

### Phase 1：renderer / camera / loop / resize / fit（1–2 周）

抽取：

- `ViewportHost`
- renderer / scene / camera / controls
- 渲染循环 / DPR / resize
- fit / zoom extents
- dispose

改造：

- 结构先接 host
- CAD3D 后接 host
- 旧视口保留适配层

退出条件：

- renderer/camera/controls 重复创建为 0
- 首帧/相机/缩放与旧行为一致
- 截图基线通过
- 两专业回归通过

#### Phase 1 执行结果（2026-12-02，分支 `feat-p345`，基线 `481a97b3`）

范围与边界：

- ✅ 交付**真实 three 宿主**：`packages/bio-viewport` 的 `createViewportHost`；
- ✅ **结构视口默认接入** host（`renderer` / `scene` / `camera` / `OrbitControls` /
  渲染循环 / resize / DPR / dispose / fit 全部归内核）；
- ✅ 旧路径整段保留，可用 `?bioViewportHost=legacy` 或
  `localStorage['bio.struct.viewportHost.v1']='legacy'` 一键回退（默认新路径）；
- ⛔ **不改 CAD3D**：`bio-plugin-cad3d` 一行未动，Phase 1 的 host 只服务结构；
- ⛔ 拾取 / 选择 / Gizmo / 色条仍留在结构插件（Phase 2–4 才抽）。

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 真实宿主 | `packages/bio-viewport/src/host/viewport-host.ts`、`src/host/types.ts` | ✅ renderer/scene/camera/controls/loop/resize/DPR/dispose/fit/zoom extents + `resize`/`frame`/`dispose` 事件 |
| 公开入口 | `packages/bio-viewport/src/index.ts` | ✅ `createViewportHost` + `RealViewportHost` + 契约错误类 |
| 契约测试（Node） | `packages/bio-viewport/src/viewport-host.test.ts` | ✅ 31 项：创建/循环/resize/DPR/帧钩子/overlay/provider 生命周期/重复 dispose/fit/flyTo |
| 边界防回归 | `packages/bio-viewport/src/boundary.test.ts` | ✅ 允许 `three` + 禁止 `bio-ui`/`bio-plugin-*`/领域包；three 必须是 peerDependency |
| three 依赖 | `packages/bio-viewport/package.json` | ✅ `peerDependencies.three` + devDependency（构建/测试用） |
| 结构开关 | `packages/bio-plugin-struct/client/viewport-host-mode.js`、`.test.js` | ✅ URL → localStorage → `globalThis.__BIO_VIEWPORT_HOST__` → 默认 `host`；7 项纯函数测试 |
| 结构接线 | `packages/bio-plugin-struct/client/viewport.js` | ✅ 复用宿主实例；保留场景/灯光/结果/选择/材质/预设/raycast/HUD；诊断增加 `viewportHost` 与隐藏过滤证据 |
| 浏览器接线 | `examples/bio-demo-web/server.ts`、`public/index.html` | ✅ `/vendor/bio-viewport/` 静态下发 + importmap；`three/examples/jsm/` 映射到 `/vendor/jsm/` |
| 真机验收 | `docs/ui-mockups/real/p345-acceptance.mjs`、`p345-verify-log.txt` | ✅ **72/72 PASS** |
| 性能对比 | `docs/ui-mockups/real/p345-baseline.json`、`p345-perf-comparison.json` | ✅ 首帧/ draw calls / 10k 选中 |
| 基线脚本可选参数 | `docs/viewport-core-migration-baseline.mjs` | ✅ `--out=`、`--shot-prefix=`、`--viewport-host=`，可 A/B 且不覆盖 Phase 0 基线 |

宿主所有权（结构诊断可验证）：

`viewportCommands.viewportDiagnostics().viewportHost` 在 host 路径下给出
`{ mode:'host', frameCount, width, height, pixelRatio, disposed, canvasConnected,
rendererMatches, cameraMatches, controlsMatches }`。其中三个 `*Matches` 证明结构
视口用的 renderer / camera / controls 就是宿主的同一实例——**不是两套各建一份**。
legacy 路径下该字段为 `null`。

渲染循环映射（行为与旧路径逐项对齐）：

| 旧结构视口 | 新宿主 |
|---|---|
| `requestAnimationFrame(frame)` + `dirty` | `requestRender()` 合并同帧请求，空闲不占帧 |
| `controls.update()` / `change` 事件置脏 | 宿主的 `controls.update()` + `change` 监听，折进 `frame` 事件的 `moved` |
| `stepTween()` 相机过渡 | `host.flyTo()`（同一 ease-in-out / 200ms） |
| `resize()` 设 size/aspect/DPR + 结构侧胖线/色标/吸附索引 | `host.resize()` 设 size/aspect/DPR 并广播 `resize`；结构只订阅事件做自己的重排 |
| `renderer.render(scene, camera)` + `renderGizmo()` | 宿主主场景 render + `addAfterRenderHandler(renderGizmo)` |
| `applyFit()` 的包围盒/裁剪面/距离限制数学 | `host.fit(box, { margin:1.2, nearFactor:0.01, minDistanceFactor:0.15, maxDistanceFactor:40 })` |
| `renderer.dispose()` + `forceContextLoss()` + 摘 controls | `host.dispose()`（幂等） |

行为一致性证据：

- 相机：同一夹具 `fit all` 后 legacy 与 host 的 `position` 差 < 1e-13，`target`
  完全相同；
- 截图：同夹具、同 fit 状态下，对画布区域逐像素比较 **0 diff**（`p345-acceptance.mjs`）；
- draw calls / triangles / geometries / textures / programs 全部与 Phase 0 相同
  （15 / 302 / 9 / 4 / 7）；
- 选择语义不变：仍是对象级 `{ kind:'member', id }`；选中高亮仍由结构插件的
  胖线层负责。

性能（同机、同 flags、headless Chromium + SwiftShader；取 3 轮 host 中位数；
详见 `p345-perf-comparison.json`）：

| 指标 | Phase 0（p343） | Phase 1 host 中位数 | 变化 |
|---|---:|---:|---:|
| 首帧（第一次 WebGL draw） | 2635.8 ms | 2498.2 ms | −5.2% |
| draw calls / 帧 | 15 | 15 | 0% |
| triangles / 帧 | 302 | 302 | 0% |
| geometries / textures / programs | 9 / 4 / 7 | 9 / 4 / 7 | 0% |
| 10k 选中 · 1 根 viewportOnly | 15.76 ms | 15.25 ms | −3.2% |
| 10k 选中 · 50 根 viewportOnly | 13.09 ms | 13.33 ms | +1.8% |
| 10k 选中 · 50 根 frameViewport | 16.85 ms | 16.22 ms | −3.7% |

> 首帧单次采样波动很大（同一二进制 2.49–3.35 s；host 与 legacy 交替跑都能看到）。
> 上表用中位数；首帧 >10% 的结论**只在多轮中位数上成立**，不拿单次数字当门禁。
> 整页 JS 堆在 19.5–23.8 MB 间随 GC 时机波动（host2 19.51 MB ≈ legacy 19.54 MB），
> 不是宿主新增的结构性内存；GPU/视口显存在本阶段仍未单独测量。

验收与回归（全部在本 worktree 真机跑过，host 为默认路径）：

- `p345-acceptance.mjs`：72/72（宿主浏览器契约 26 项 + 结构 41 项 + 截图对比等）；
- 回归：`p235` 73/73、`p295` 54/54、`p296` 131/131、`p301` 65/65、
  `p313` 71/71、`p315` 73/73、`p324` 87/87、`p331` 80/80、`p338` 38/38；
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全 0；
- `bio-viewport` 31 项、`bio-plugin-struct` client 813 项 Node 测试全过。

复现：

```bash
pnpm run build
node docs/ui-mockups/real/p345-acceptance.mjs
node docs/viewport-core-migration-baseline.mjs --profile=struct   --out=docs/ui-mockups/real/p345-baseline.json --shot-prefix=p345
# A/B：显式走旧路径
node docs/viewport-core-migration-baseline.mjs --profile=struct   --viewport-host=legacy --out=/tmp/p345-legacy.json --shot-prefix=p345-legacy
```

Phase 1 未做 / 风险（如实）：

- **CAD3D 未接入**：`bio-plugin-cad3d` 的 renderer/camera/controls 仍自建；
  Phase 1 的 host 已满足复用条件，但按任务边界不动它。
- **provider 契约先落、结构尚未 provider 化**：宿主已实现
  Scene/Pick/Overlay provider 生命周期，结构当前是"直接拿宿主句柄"的适配层
  （Phase 5 才拆成 provider）；因此本阶段还不能宣称"领域 switch 已清零"。
- **拾取仍是结构自己的 Raycaster**：Phase 2 才抽 picker；本阶段只保证循环/尺寸
  换宿主后点选行为不变（回归已覆盖）。
- **截图单帧时序**：headless + SwiftShader 下 WebGL 画布截图可能落后一次合成；
  `p345-acceptance.mjs` 的隐藏断言改用 `viewportDiagnostics().model`
  （与 `rebuildModel` 同一份 `hiddenMemberSet()`）+ `hiddenMembersForView()`，
  不把不稳的像素时序当门禁；legacy 路径同样存在该时序。
- **three 版本是 peer**：消费方必须自备 `three@^0.187.0`（演示宿主已依赖）；
  缺 three 时宿主不会静默降级，模块解析直接失败。
- **样式门禁**：宿主对 canvas 元素本身的 `display/width/height/touch-action`
  内联样式进了 `scripts/check-design-tokens.mjs` 的 inlineStyle 白名单
  （理由：renderer 挂载的画布结构样式，不是主题色/设计 token）。
- **CI 仍未接 Playwright**：验收脚本沿用 Phase 0 的"本机 Playwright"约定，
  缺依赖时以退出码 2 明确失败。

### Phase 2：picker / selection / hidden filter（1–2 周）

抽取：

- Raycaster
- 点选 / 框选 / hover
- 选择集 / 多选 / 取消
- 隐藏/锁定过滤
- 选择高亮

退出条件：

- 隐藏对象不可选中
- 框选/点选性能不低于基线
- 结构对象级与 CAD 子对象语义均保留

#### Phase 2 执行结果（2026-12-02，分支 `feat-p347`，基线 `f42513fb`）

范围与边界：

- ✅ 新增内核模块：`picker.ts`（`THREE.Raycaster` 唯一封装 + provider pickables +
  屏幕空间拾取）/ `screen-index.ts`（屏幕空间 AABB BVH，从结构插件移入）/
  `box-select.ts`（窗口/交叉二维几何，从结构插件移入）/ `selection.ts`
  （选择集合、多选、全选、清空、变化事件、主选中）/ `hidden-filter.ts`
  （统一可见/锁定闸门 + 模型树隐藏判定）；
- ✅ 契约扩展：`SelectionChange` / `SelectionMode` / `SelectionSource`（`PickHit` /
  `PickProvider` 沿用 Phase 0 契约，`PickProvider.pickables()/resolve()` 在
  `Picker.pickProviders()` 里真正落地）；
- ✅ **结构视口接入**：点选 / 框选 / hover 全部走内核 picker；隐藏/未激活/锁定
  过滤统一到 `SelectionGate`；选择集合合并/主选中/变化来源统一到
  `SelectionStore`；`store` 仍是领域真相（内核永不反向调用 store）；
- ✅ **保留 P301 性能实现**：屏幕空间索引、批次下标反查、框选二维判定都在，
  只是搬到内核；
- ✅ **保留 P295/P312 选择语义**：对象级 `{ kind:'member', id }`、Shift 追加、
  Ctrl 翻转、Esc/点空白清空、隐藏不可选；
- ⛔ **不改 CAD3D**：`bio-plugin-cad3d` 一行未动；
- ⛔ 不改结果/荷载/命令语义；不重建视口。

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 拾取内核 | `packages/bio-viewport/src/picker.ts` | ✅ Raycaster 封装 / provider / 屏幕点与线段拾取 / 框选入口 / 投影签名 |
| 屏幕空间索引 | `packages/bio-viewport/src/screen-index.ts` | ✅ 从 `bio-plugin-struct/client/spatial-index.js` 移入（纯逻辑，无 three） |
| 框选几何 | `packages/bio-viewport/src/box-select.ts` | ✅ 从 `bio-plugin-struct/client/box-select.js` 移入（纯逻辑） |
| 选择集 | `packages/bio-viewport/src/selection.ts` | ✅ `SelectionStore` + `normalizeSelectionIds` / `mergeSelectionIds`（store 复用同一实现） |
| 可见/锁定过滤 | `packages/bio-viewport/src/hidden-filter.ts` | ✅ `SelectionGate`（隐藏/整类隐藏/未激活/逐对象锁/模型锁）+ `isSelectionHidden` |
| 契约 | `packages/bio-viewport/src/contracts.ts` | ✅ `SelectionChange` / `SelectionMode` / `SelectionSource` |
| 内核单测 | `packages/bio-viewport/src/*.test.ts` | ✅ **74 项**（宿主 31 + Phase 2 43） |
| 结构接线 | `packages/bio-plugin-struct/client/viewport.js` | ✅ 删除自建 Raycaster / 索引 / 框选几何 import；新增 `selectionDiagnostics()`、`memberScreenPoint()` 只读探针 |
| 结构选择/隐藏口径 | `packages/bio-plugin-struct/client/store.js`、`hidden-members.js` | ✅ 委托内核 `mergeSelectionIds` / `normalizeSelectionIds` / `isSelectionHidden` / `combineIdSets` |
| 旧模块下线 | `bio-plugin-struct/client/spatial-index.js`、`box-select.js`（含测试） | ✅ 删除（实现与测试搬到内核） |
| 真机验收 | `docs/ui-mockups/real/p347-acceptance.mjs`、`p347-verify-log.txt` | ✅ 60/60 PASS（见下） |
| 性能对比 | `docs/ui-mockups/real/p347-perf.json` | ✅ 同机 A/B（Phase 1 客户端源码） |
| 浏览器下发 | `examples/bio-demo-web/server.ts` | ✅ 未改：`/vendor/bio-viewport/` 已下发 dist（新增模块随 `index.js` 导出） |

结构接入映射（行为逐项对齐）：

| 旧结构视口 | 新内核 |
|---|---|
| `new THREE.Raycaster()`（line 4905） | `new Picker({ camera, domElement })`（内核，唯一 Raycaster） |
| `cameraProjectionKey()` 闭包 | `cameraProjectionKey(camera, w, h)`（内核，量化 1e-6） |
| `ensureWirePickIndex` 的投影 + BVH | `buildScreenPointIndex` / `buildScreenSegmentIndex`（内核） |
| `pickWire` 的逐候选射线距离 + 沿射线排序 | `nearestScreenPoint` / `nearestScreenSegment`（内核：粗筛 + 世界阈值 + 可选性） |
| `memberAtNode` 的隐藏/未激活排除 | `SelectionGate.isSelectableId('member', …)` |
| `pickFilledSurface` / 实体 `pickAt` 的 `intersectObjects` | `Picker.nearestObject` + 统一闸门 |
| `screenActors` 的隐藏/未激活跳过 | `SelectionGate.isSelectableId`（同一份并集） |
| `selectInBox(...)` | `pickScreenBox(..., isSelectable)` |
| `store.selectMany(..., {mode})` | `SelectionStore.apply(...)` → 写回 `store.selectMany(..., 'replace')` |
| `store.select(null)` / Esc | `SelectionStore.clear(source)` + `store.select(null)` |
| `hidden-members.js` 的 `combinedHiddenMemberIds` | `combineIdSets`（内核）；类别规则仍留在领域 |
| `store.applySelectRequest` 的隐藏判断 | `isSelectionHidden`（内核，与点选/框选同口径） |

验收与回归（全部在本 worktree 真机跑过，host 为默认路径）：

- `p347-acceptance.mjs`：**64/64**（内核浏览器契约 15 项 + 结构接入 38 项 +
  性能/环境 11 项）；
- 回归（本 worktree 真机跑过，全部 PASS）：`p235` 73/73、`p295` 54/54、
  `p296` 131/131、`p301` 65/65、`p312` 68/68、`p313` 71/71、`p315` 73/73、
  `p324` 87/87、`p331` 80/80、`p338` 38/38；
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全 0；
- `bio-viewport` 74 项（Phase 1 31 + 新增 43）、`bio-plugin-struct` client 797 项
  全过（框选 10 项、屏幕索引 7 项测试随实现搬进内核）。

性能（同机、同 flags、headless Chromium + SwiftShader；**同进程 A/B**：
基线页把 `/plugins/bio-plugin-struct/**` 路由到 Phase 1 提交 `f42513fb` 的
worktree，其余完全相同；详见 `p347-perf.json`）：

| 指标 | Phase 1 源码（A/B 基线） | Phase 2（host） | 变化 |
|---|---:|---:|---:|
| 3 层夹具点选（1000 次/轮，9 轮最小） | 0.014 ms | 0.015 ms | +7.1% |
| 10k 框选（端到端脚本，9 轮最小） | 13.14 ms | 11.98 ms | −8.8% |
| 10k 选中 1 根 viewportOnly | 13.20 ms | 13.60 ms | +3.0% |
| 10k 选中 50 根 viewportOnly | 13.86 ms | 14.24 ms | +2.7% |
| 10k 选中 1 根 frameViewport | 13.09 ms | 13.76 ms | +5.1% |
| 10k 选中 50 根 frameViewport | 14.48 ms | 14.26 ms | −1.5% |

> 门禁是**同机 A/B ≤ +10%**（点选 / 框选 / 10k 选择）。Phase 1 已提交数字
> （`p345-baseline.json`）在同一张表里只作趋势参考：跨运行交叉采样波动 ±20%，
> p345 文档已声明不拿个位数 ms 当绝对门禁。本轮 host 的 10k 选中
> one/fifty viewportOnly 为 13.60 / 14.24 ms（Phase 1 提交值 14.66 / 13.47 ms），
> 同一量级。

Phase 2 未做 / 风险（如实）：

- **CAD3D 未接入**：`geo-viewport.js` 仍自建 Raycaster 与选择；内核已满足
  对象 + 子对象拾取的条件（`PickHit` / `viewSelectionItem.subId`），但按任务
  边界不动它；
- **结构尚未 provider 化**：`PickProvider` 的 provider 路径已在内核落地并有
  契约测试，但结构视口仍是"直接拿内核低层 API"的适配层（Phase 5 才拆
  Scene/Pick/Overlay provider）；
- **选中高亮仍在领域层**：胖线/发光层仍在 `bio-plugin-struct`（Phase 3/4 才
  决定是否抽 `selection/` 的高亮渲染）；
- **锁是模型级**：结构 v1 只有整模型锁，没有逐对象锁；内核 `SelectionGate`
  已支持逐对象锁（CAD 图层会用），结构侧 `locked` 集合恒为空；
- **Esc 会触发演示外壳布局变化**：画布高度 605→806 px 后投影改变，验收脚本
  因此在 Esc 后重新 fit + 重新投影（这不是内核/视口行为，是外壳既有行为）；
- **框选性能含选择高亮**：10k 框选的 A/B 是端到端（拾取 + 写回 + 高亮重建），
  不单独拆高亮成本；Phase 1 基线没有该指标，A/B 用同代码同夹具互比；
- **A/B 依赖 git worktree**：首次运行会 `git worktree add /tmp/p347-baseline
  f42513fb`（只读客户端源码，不构建）；离线/裸仓环境需设
  `P347_BASELINE_REPO` 指向已有 Phase 1 checkout；
- **CI 仍未接 Playwright**：沿用 Phase 0/1 的"本机 Playwright"约定，缺依赖时
  脚本以退出码 2 明确失败。

复现：

```bash
pnpm run build
node docs/ui-mockups/real/p347-acceptance.mjs
BIO_P347_SKIP_PERF=1 node docs/ui-mockups/real/p347-acceptance.mjs   # 跳性能 A/B
```

### Phase 3：gizmo / camera presets / grid / section（1–2 周）

抽取：

- Gizmo translate/rotate/scale
- 局部/全局坐标系
- 相机预设 / 视图立方体
- 网格 / 坐标轴
- 剖切 / clipping

退出条件：

- Gizmo 屏幕尺寸、拾取、拖拽一致
- 相机预设有截图对比
- 剖切不破坏结果云图

#### Phase 3 执行结果（2026-12-02，分支 `feat-p348`，基线 `8d4015b2`）

范围与边界：

- ✅ 新增内核模块：`camera-presets.ts`（透视/立面/平面/六向/`fit` 的纯相机数学 +
  机架适配）/ `grid.ts`（布局、顶点色网格、世界坐标轴、场景对象生命周期）/
  `section.ts`（剖切状态数学、裁剪平面、逐材质挂载、示意面与清理）/
  `gizmo.ts`（translate/rotate/scale + 中心方块、局部/全局坐标系、屏幕恒定大小、
  按类型优先级的拾取与 `onPick`/`onHover` 回调）；
- ✅ `fitDistance` 从宿主搬到 `camera-presets.ts` 成为**唯一实现**；宿主 `fit()` /
  结构视口预设与 fit 全部走同一个公式；
- ✅ **结构视口接入**：`1/2/3` 相机预设与 `fit` 走内核（方向/up/距离/near-far/
  控制器距离限制），工作平面网格走内核（保留显示/隐藏、1 m 格距与 200ms 平面
  过渡），`applyPreset` 的"预设 2/3 联动工作平面"仍留在领域层；
- ✅ **CAD3D 接入**：剖切走内核（`geo-section.js` 数学改为转出内核；
  几何覆盖层与 B-rep 实体视口都用 `createSection` 挂裁剪平面/画示意面）；
  CPlane 工作平面网格走内核 `createGrid`（显隐不重建、切平面换朝向）；
- ⛔ **Gizmo 未接入 CAD3D**：CAD3D 的 `Gumball` 绑定拖拽/控制点/外部目标
  （实体/SDF）/数值输入与提交撤销，行为面远大于"画三根轴+拾取"。本阶段只交付
  内核契约与测试，不改 CAD3D Gumball 一行行为（选择/拖拽/提交保持原样）；
- ⛔ **CAD3D 没有接入 camera-presets**：CAD3D 现有的是**工作平面（CPlane）预设**，
  不是相机视图预设；新增相机预设入口会改变命令/交互语义，按任务边界不做；
- ⛔ 结构没有剖切功能，因此结构侧没有 `section` 接线（保持"无"）；
- ⛔ 不改命令/结果/加载语义；不重建视口；旧路径
  `?bioViewportHost=legacy` 整段保留。

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 相机预设内核 | `packages/bio-viewport/src/camera-presets.ts` | ✅ 预设/方向/up、预设与 fit 摆放、机架适配、`fitDistance` 唯一实现 |
| 网格内核 | `packages/bio-viewport/src/grid.ts` | ✅ `gridLayout` / `buildGrid` / `buildAxes` / `createGrid`（显隐/布局/摆位/释放） |
| 剖切内核 | `packages/bio-viewport/src/section.ts` | ✅ 状态数学 + `THREE.Plane[]` + 逐材质挂载 + 示意面 + 清理 |
| 手柄内核 | `packages/bio-viewport/src/gizmo.ts` | ✅ 三类手柄 + 中心方块、局部/全局、80px 屏幕恒定大小、优先级拾取/回调 |
| 内核单测 | `packages/bio-viewport/src/*.test.ts` | ✅ **104 项**（Phase 1 31 + Phase 2 43 + Phase 3 30） |
| 宿主去重 | `packages/bio-viewport/src/host/viewport-host.ts` | ✅ `fitDistance` 改为转出 `camera-presets.ts` |
| 结构接入 | `packages/bio-plugin-struct/client/viewport.js`、`workplane.js` | ✅ 预设/fit/网格走内核；`workplaneGridLayout` 转出内核；诊断增加 `camera.up` 与 `grid` |
| CAD3D 剖切 | `packages/bio-plugin-cad3d/client/geo-section.js`、`geo-viewport.js`、`viewport.js` | ✅ 状态数学/裁剪平面/示意面走内核 |
| CAD3D 网格 | `packages/bio-plugin-cad3d/client/geo-viewport.js` | ✅ CPlane 网格走内核；诊断透出 position/quaternion |
| 依赖 | `packages/bio-plugin-cad3d/package.json`、`pnpm-lock.yaml` | ✅ CAD3D 声明 `@building-in-one/bio-viewport` |
| 真机验收 | `docs/ui-mockups/real/p348-acceptance.mjs`、`p348-verify-log.txt` | ✅ **70/70 PASS** |
| 性能对比 | `docs/ui-mockups/real/p348-perf.json` | ✅ 同机 A/B（Phase 2 客户端源码） |
| 浏览器下发 | `examples/bio-demo-web/server.ts` | ✅ 未改：`/vendor/bio-viewport/` 已按 dist 文件下发，新模块随 `index.js` 导出 |

结构接入映射（行为逐项对齐）：

| 旧结构视口 | 新内核 |
|---|---|
| `applyPreset` 的 `directions` / `ups` / `G.fitDistance(radius, fov, aspect, 1.25)` | `applyCameraPreset(rig, 1/2/3, box)`（`camera-presets.ts`） |
| `applyFit` 的 1.2 外扩 / near / far / min-maxDistance | `applyCameraFit(rig, box, { margin:1.2, … })` |
| `buildWorkplaneGrid(layout, palette.workplaneGrid)` | `createGrid({ layout, material: palette.workplaneGrid })` |
| `workplaneGridLayout(span, spacing)` | `gridLayout(span, spacing)`（结构侧只保留同名转出） |
| `grid.position/quaternion` + 200ms tween | `grid.setTransform(...)` / `grid.object.position.quaternion` + 同一 tween |
| `disposeObject(grid)` | `grid.dispose()`（共享 palette 材质标记为外部材质，不回收） |
| 预设 2/3 的 `applyWorkplane({ axis })` | 留在结构视口（领域语义） |

CAD3D 接入映射：

| 旧 CAD3D | 新内核 |
|---|---|
| `geo-section.js` 的 `sectionPlaneFromCPlane` / `sectionOffsetLimits` / `createSectionState` | 转出 `section.ts` 的同名数学（`constant` 口径不变） |
| `geo-viewport.setSection` 的 `makeSectionPlanes` + 材质遍历 + 示意面重建/释放 | `createSection({ scene, materials })` + `apply()` / `attach()` / `dispose()` |
| `viewport.setClippingPlanes` 的 `THREE.Plane` 数组 + `applyClippingToMaterials` | `createSection({ helper:false, materials })`（描述 → 方向+平面上一点 → 状态） |
| `cplaneGridSegments` + 两段 `LineSegments` + `disposeCPlaneGrid` | `createGrid({ layout, colors, majorEvery:0 })` + `setLayout` / `setVisible` / `setTransform` |

验收与回归（全部在本 worktree 真机跑过，host 为默认路径）：

- `p348-acceptance.mjs`：**70/70**（内核浏览器契约 19 项 + 结构接入 20 项 +
  同机 A/B 行为/截图 13 项 + 性能门禁 3 项 + legacy 旧路径 5 项 + CAD3D 9 项 +
  环境 1 项；明细见 `p348-verify-log.txt`）；
- 回归（本 worktree 真机跑过，全部 PASS）：`p235` 73/73、`p289` 105/105、
  `p295` 54/54、`p296` 131/131、`p301` 65/65、`p312` 68/68、`p313` 71/71、
  `p315` 73/73、`p324` 87/87、`p331` 80/80、`p338` 38/38；
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全 0；
- `bio-viewport` 104 项、`bio-plugin-struct` client 797 项、`bio-plugin-cad3d`
  client 1165 项 Node 测试全过。

性能（同机、同 flags、headless Chromium + SwiftShader；**同进程 A/B**：
基线页把 `/plugins/bio-plugin-struct/**` 路由到 Phase 2 提交 `8d4015b2` 的
worktree，其余完全相同；详见 `p348-perf.json`）：

| 指标 | Phase 2 源码（A/B 基线） | Phase 3（host） | 变化 |
|---|---:|---:|---:|
| 相机预设过渡（端到端，5 轮中位数） | 325.4 ms | 309.0 ms | −5.0% |
| fit 过渡（端到端，5 轮中位数） | 331.0 ms | 330.5 ms | −0.2% |
| 网格重建（15 轮最小） | 4.0 ms | 3.9 ms | −2.5% |

> 门禁是**同机 A/B ≤ +10%**。预设/fit 过渡由 200ms 动画主导，端到端差异主要来自
> 帧调度噪声；网格重建走最小轮（与 p347 微基准同一口径）。

Phase 3 未做 / 风险（如实）：

- **CAD3D Gumball 未接入内核 gizmo**：内核 `gizmo.ts` 已实现契约/生命周期/屏幕
  恒定大小/拾取回调/局部全局坐标系，但 CAD3D 的 Gumball 还绑定拖拽预览、
  控制点变换、外部目标（实体/SDF）提交、Tab 轴锁与数值输入。把这套行为迁进
  内核远超 1–2 周且会直接改变既有拖拽/撤销语义；本阶段按任务允许的边界只交付
  内核契约与测试；
- **CAD3D 无相机视图预设**：只有工作平面（CPlane）预设；新增"前/后/左/右/俯/
  仰"按钮属于新增命令与交互，Phase 3 不做（内核已具备 `applyCameraPreset`，
  未来 CAD3D 接宿主时可直接用）；
- **结构无剖切**：结构视口本来没有裁剪/剖切入口，本阶段没有凭空新增；
- **结构网格"隐藏"仍释放几何**：与旧行为一致（`store.showGrid=false` 时几何
  被释放，重新显示重建，generation 重置）；CAD3D 的 P271 语义是"只改 visible
  不重建"，两者各自保留原语义，内核 `setVisible` / `setLayout` 都覆盖；
- **CAD3D 实体视口只支持一个剖切面**：旧接口传数组、实际命令层只传 1 个；
  内核 `section` 状态也是单平面。多平面剖切需要扩契约，不在本阶段伪装支持；
- **CAD3D B-rep 材质裁剪在空文档下计数为 0**：内核会正确给已存在材质挂裁剪，
  但验收页没有实体时 `clippedMaterialCount=0`；验收只断言"裁剪开关 + 平面数量"
  与状态清理，不伪造材质计数；
- **截图口径**：`.bio-viewport` 的 DOM 浮层（坐标读数/提示条）会被 element
  screenshot 一并截入；验收截图前 `visibility:hidden` 这些浮层，只比较 WebGL
  画面。浮层自身由 p295/p296 等 DOM 验收覆盖；
- **A/B 依赖 git worktree**：首次运行会 `git worktree add /tmp/p348-baseline
  8d4015b2`（只读客户端源码，不构建）；离线/裸仓环境需设 `P348_BASELINE_REPO`；
- **CI 仍未接 Playwright**：沿用 Phase 0–2 的"本机 Playwright"约定，缺依赖时
  脚本以退出码 2 明确失败（本脚本未单独实现，按运行环境报错失败）。

复现：

```bash
pnpm run build
node docs/ui-mockups/real/p348-acceptance.mjs
BIO_P348_SKIP_PERF=1 node docs/ui-mockups/real/p348-acceptance.mjs        # 跳性能 A/B
BIO_P348_SKIP_SCREENSHOT=1 node docs/ui-mockups/real/p348-acceptance.mjs  # 跳截图对比
```

### Phase 4：colorbar / HUD / toast / overlay（1 周）

抽取：

- 色条布局：刻度左、色条右
- 高度/窄屏规则
- HUD / toast / 右键菜单槽
- 图例 provider

退出条件：

- 结构结果、钢/混凝土 D/C 云图色条一致
- 无脚注/重复说明
- 深浅色一致

#### Phase 4 执行结果（2026-12-02，分支 `feat-p350`，基线 `07a60f73`）

范围与边界：

- ✅ 新增内核模块：`legend.ts`（P340 色条布局数学：刻度左/条右、328/240、
  label 对齐、数值格式 hook、渐变方向）、`colorbar.ts`（DOM 渲染 + 稳定
  dataset 定位器，不 import bio-ui / 领域）、`overlay.ts`（HUD 槽、顶部 toast
  槽、右键菜单槽的通用宿主/生命周期、toast 时序与 tone 归一化）；
- ✅ **结构视口接入**：色条 DOM/定位/渐变方向改走内核；顶部 toast 与右键
  菜单改用内核 overlay 槽；HUD 槽显式关闭（保留 P160「画布上不再有左上角
  HUD 图例」的裁决）；
- ✅ **保留 P340 色条规则**：刻度在左、颜色条在右；高度 328 / 窄屏 240；
  D/C 云图无 provider 脚注；钢/混凝土 D/C 与结构变形共用同一布局函数；
- ✅ 深浅色：色条/菜单颜色全部走 CSS 变量（`bio-ui` 的 `tokens.ts` 新增
  `viewportLegend*` / `viewportMenu*` token，dark/light 两套）；内核不写死色值；
- ⛔ **CAD3D 视口未接入**：`bio-plugin-cad3d` 的三维视口本来**没有色条/HUD**，
  只有模型树侧栏的右键菜单与外壳平台 toast；本轮按任务允许的边界只交付
  内核模块 + 契约 + 结构试点，不动 CAD3D 一行行为（详见风险清单）；
- ⛔ 不改结果/荷载/选择/命令语义；旧路径 `?bioViewportHost=legacy` 整段保留。

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 色条布局内核 | `packages/bio-viewport/src/legend.ts` | ✅ 布局常量/`legendLayout`/`legendTicks`/`formatLegendValue`/`legendGradientCss`；单条 memo 缓存 |
| 色条 DOM 渲染 | `packages/bio-viewport/src/colorbar.ts` | ✅ 标题 → 刻度列（左）→ 条（右）→ 可选脚注；`data-tick-side`/`data-bar-height`/`data-bar-width`/`data-has-note`；DOM 写入增量更新 |
| 浮层宿主 | `packages/bio-viewport/src/overlay.ts` | ✅ `createOverlayHost` / `createToastSlot` / `createMenuSlot` / `createHudSlot` / `createToast` / `createResultToast` |
| 深浅色 token | `packages/bio-ui/src/tokens.ts` | ✅ `viewportLegend*` 8 个 + `viewportMenu*` 6 个，dark/light 两套；深色值逐字沿用 P340 |
| 公开入口 | `packages/bio-viewport/src/index.ts`、`src/testing/index.ts` | ✅ 导出新模块；testing 增加无 jsdom 的 DOM 替身 |
| 内核单测 | `packages/bio-viewport/src/{legend,colorbar,overlay}.test.ts` | ✅ 35 项（内核合计 139 项） |
| 结构接入 | `packages/bio-plugin-struct/client/viewport.js`、`index.js` | ✅ 色条/toast/菜单走内核；`legend-layout.js`、`toast.js` 及测试删除（实现与测试搬进内核） |
| 样式门禁 | `scripts/check-design-tokens.mjs` | ✅ 只把 `colorbar.ts` / `overlay.ts` 列入 inlineStyle 白名单（运行时坐标/显隐），颜色仍全部变量 |
| 真机验收 | `docs/ui-mockups/real/p350-acceptance.mjs`、`p350-verify-log.txt` | ✅ **49/49 PASS** |
| 性能对比 | `docs/ui-mockups/real/p350-perf.json` | ✅ 同机 A/B（Phase 3 `legend-layout.js` + 旧 paintColorbar 同构实现） |

结构接入映射（行为逐项对齐）：

| 旧结构视口 | 新内核 |
|---|---|
| `legend-layout.js` 的 `legendLayout` / `legendGradientCss` | `legend.ts` 同名函数；渐变颜色由 `colorAt` hook 传 `contourColor` / `utilizationColor` |
| `paintColorbar` 的内联 `innerHTML` 拼接 | `createColorbar().render(spec, input)`（DOM 只建一次，textContent 写文字） |
| `toast.js` 的 `createToast` / `createResultToast` | `overlay.ts` 同名导出（时序 3600 + 250ms、tone、`visible` 语义不变） |
| `.bio-vtoast` / `.bio-vcontext-menu` 节点创建 | `createOverlayHost({ parent, hud:false })` 的 toast/menu 槽 |
| `menu.style.left/top/display` | `overlay.menu.showAt(x,y)` / `hide()`；定位夹取仍留在结构层 |
| `.bio-viewport-hud`（P160 已删） | HUD 槽默认不建；结构显式 `hud:false`，p160/p153 断言继续成立 |

验收与回归（全部在本 worktree 真机跑过，host 为默认路径）：

- `p350-acceptance.mjs`：**49/49**（内核浏览器契约 21 + 结构接入 12 +
  钢/混凝土 8 + legacy 2 + 性能 3 + 环境 2 + 服务 1）；
- 回归（本 worktree 真机跑过，全部 PASS）：`p235` 73/73、`p296` 131/131、
  `p326` 91/91、`p327` 127/127（0.1.10 重跑）、`p331` 80/80、`p337` 142/142、`p340` 70/70；
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全 0；
- `bio-viewport` 139 项、`bio-plugin-struct` client 770 项、
  `bio-plugin-cad3d` client 1165 项、`bio-ui` token/theme 17 项全过。

性能（同机、同 flags、headless Chromium + SwiftShader；详见 `p350-perf.json`）：

| 指标 | Phase 3 源码（A/B 基线） | Phase 4（内核） | 变化 |
|---|---:|---:|---:|
| 色条布局（12000 次中位数） | 2.3 ms | 0.7 ms | −69.6% |
| 色条渲染（2000 次，交替两种内容） | 31.7 ms | 21.7 ms | −31.5% |

> 门禁是**同机 A/B ≤ +10%**。布局是纯函数，内核加了一条"最后一次输入尺寸"
> 缓存（resize 之间重复 `renderLegend` 直接命中）；渲染改为复用刻度 span、
> 样式/文字/dataset 只在变化时写，并短路完全相同的签名。基线用 Phase 3
> 提交的 `legend-layout.js` + `viewport.js` 里旧 `paintColorbar` 的同构
> innerHTML 实现，同一进程/同一夹具比较。

Phase 4 未做 / 风险（如实）：

- **CAD3D 没有色条/HUD 可接**：CAD3D 三维视口（`geo-viewport.js`）没有
  色条、HUD 或视口 toast；`geo-browser.js` 的右键菜单是**模型树侧栏**菜单、
  toast 走外壳平台通道，迁到视口 overlay 会改变侧栏交互语义，按任务边界
  本轮不动 CAD3D。内核 `overlay.ts` / `colorbar.ts` 契约与测试已就绪，未来
  CAD3D 有色条/HUD 需求可直接接入；
- **HUD 槽是契约不是产品入口**：结构视口按 P160 继续不建 `.bio-viewport-hud`；
  HUD 槽只有显隐/纯文本，不实现领域内容（图例/计数由领域层自己填）；
- **P340/P326/P327/P337 回归脚本的就绪判定打了补丁**：P339 起工作区下拉挂在
  文件面板顶部，默认右栏未展开时不在 DOM 里；这些旧脚本仍等
  `.bio-workspace-select`，在**基线 `07a60f73` 上同样超时**（已用主仓 base
  复现 p340 同样失败）。本轮把它们改判功能区页签就绪；p327 原来用下拉切
  workspace，改成 URL `?workspace=concrete-frame`（与下拉最终触发的
  `selectWorkspace` 同一条宿主路径）后重选混凝土页签；
- **色条默认渐变与领域色阶分离**：内核 `legendGradientCss` 无 `colorAt` 时
  只用主题变量（`--bio-viewport-legend-ramp-*`）；结构生产路径始终传
  `contourColor` / `utilizationColor`，所以结构/钢/混凝土的实际色阶逐字不变；
- **性能微基准只测布局+渲染**：不覆盖"切结果视图"的全链路（几何/顶点色/
  材质重建），后者由 p326/p331/p337 的行为回归覆盖；A/B 数字只认同机趋势；
- **截图仍不入库**：`p350-01..04` 截图本地生成；仓库策略 `.png` 不入库，
  真机外观由脚本几何/文字断言 + 截图人工复核；
- **CI 仍未接 Playwright**：沿用 Phase 0–3 的"本机 Playwright"约定；
- **legacy 路径只验证宿主回退**：legacy 页只断言 `viewportHost===null`、
  色条元素仍存在、HUD 不存在；不重复跑一遍钢/混凝土云图（同一套内核色条
  已在 host 路径验证）。

复现：

```bash
pnpm run build
node docs/ui-mockups/real/p350-acceptance.mjs
BIO_P350_SKIP_PERF=1 node docs/ui-mockups/real/p350-acceptance.mjs   # 跳性能 A/B
P350_BASELINE_REPO=/tmp/p350-baseline node ...                      # 复用已有基线 worktree
```

### Phase 5：领域 provider 化（2–3 周）

结构：

- SceneProvider：节点/框架/面/体块/支座/连接
- OverlayProvider：荷载/变形/内力/应力/云图
- PickProvider：对象级选择

CAD3D：

- SceneProvider：曲线/曲面/实体/网格/SDF
- PickProvider：对象 + 面/边/控制点
- OverlayProvider：绘制预览/捕捉

退出条件：

- 视口内核不出现领域 switch
- 专业插件只通过 provider 注册
- 两专业功能不回归

#### Phase 5 执行结果（2026-12-02，分支 `feat-p351`，基线 `7b27890a`）

范围与边界：

- ✅ **provider 契约 v2**：`SceneProvider.build/update/dispose` + 对象所有权
  `ProviderOwnership`（倒序/幂等/防双释放）；`PickProvider.pickables/resolve`
  之外的 `update?/dispose?`；`OverlayProvider.attach/update/render/dispose`；
  `dispatchSceneChange()` 按**全局注册顺序**广播；宿主暴露三类 provider id 快照；
- ✅ **结构视口四 provider**：`struct-model`（节点/框架/面/体块/支座/连接/标签/
  选中）、`struct-results`（荷载/变形/内力/振型/结果复用批次）、`struct-pick`
  （实体网格/填充面 → `{kind:'member', id}`）、`struct-overlay`（结果/荷载/
  变形色条 + 数据问题清单 DOM）；
- ✅ **旧路径回退**：`?bioViewportHost=legacy` 不注册宿主，但**复用同一批
  provider 实例**（build/attach/update 由视口直接调用），不是第二套域逻辑；
- ✅ **行为保持**：store 仍是唯一真相；重建顺序、云图烘焙、P301 线框拾取
  性能路径、P340 色条规则均未改；
- ⛔ **重建实现未搬进 provider**：`rebuildModel/rebuildLoads/rebuildResults`
  仍在 `viewport.js`，provider 是适配层（诚实残留见 §5 与
  [`viewport-provider-architecture.md`](viewport-provider-architecture.md)）；
- ⛔ **CAD3D 明确后置**：`bio-plugin-cad3d` 一行未改（理由与接入面见
  [`viewport-provider-architecture.md`](viewport-provider-architecture.md) §6）。

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 所有权作用域 | `packages/bio-viewport/src/provider-ownership.ts` | ✅ 倒序/幂等/防双释放/销毁后登记立即释放 |
| 契约 v2 | `packages/bio-viewport/src/contracts.ts` | ✅ context 注入 ownership/requestRender；overlay attach/update；pick update/dispose；id 快照；dispatchSceneChange |
| 真实宿主 | `packages/bio-viewport/src/host/viewport-host.ts` | ✅ 每 provider 独立 ownership、build/attach 失败清理、倒序释放、单 provider 抛错不阻断其余清理 |
| 假宿主 | `packages/bio-viewport/src/testing/fake-host.ts` | ✅ 与真实宿主同一生命周期语义（注册即 build/attach、倒序释放、广播顺序） |
| 内核单测 | `src/provider-ownership.test.ts`、`src/provider-contract.test.ts`、`src/fake-host.test.ts`、`src/viewport-host.test.ts` | ✅ 新增所有权/广播/attach/build 失败/真实 Picker provider 等 20+ 项（内核合计 160 项） |
| 结构 provider 适配层 | `packages/bio-plugin-struct/client/viewport-{scene,pick,overlay}-provider.js` | ✅ 纯 JS、Node 可测；生命周期/批次/结构拾取语义/色条增量渲染 |
| 结构接线 | `packages/bio-plugin-struct/client/viewport.js` | ✅ 四 provider 注册/legacy 直调；sync 改为一次 `dispatchSceneChange(plan)`；诊断新增 `providers` |
| 结构单测 | `packages/bio-plugin-struct/client/viewport-providers.test.js` | ✅ 9 项（生命周期/kind 过滤/结点→构件/色条签名/所有权释放） |
| 真机验收 | `docs/ui-mockups/real/p351-acceptance.mjs`、`p351-verify-log.txt` | ✅ **43/43 PASS**（≥40 门禁） |
| 性能基线/门禁 | `p351-baseline.json`、`p351-perf.json` | ✅ draw calls 15（持平）；首帧 −7.3%；10k 选中 +0.6%（同机基线 JSON 对照） |
| 文档 | [`viewport-provider-architecture.md`](viewport-provider-architecture.md) | ✅ 契约 v2 / 映射 / 残留 / CAD3D 后置理由 |

结构 provider 映射（行为逐项对齐）：

| provider | 拥有内容 | 变更入口 |
|---|---|---|
| `struct-model` | 节点/框架/面/体块/支座/连接/标签/选中组 + 场景组挂载 | `rebuild` + `plan.model`：结点索引 → `rebuildModel` |
| `struct-results` | 荷载/变形/内力/振型/结果复用批次 | `rebuild`：全量分支 荷载→结果→选中；快速分支按 Phase 3/4 原顺序 |
| `struct-pick` | 实体网格 / 填充面 | `pickables()` 实时读；`resolve()` 过 `SelectionGate` |
| `struct-overlay` | 右缘色条 DOM + 左下问题清单 DOM | `update()` 标脏；`render()` 按内容签名增量写 |

验收与回归（本 worktree 真机）：

- `p351-acceptance.mjs`：**43/43 PASS**（内核 provider 契约 11 + 结构接入 17 +
  钢 D/C 4 + legacy 3 + CAD3D 后置 3 + 性能 3 + 环境 2）；
- 回归（同 worktree 顺序执行，全部 PASS）：`p235` 73/73、`p289` 105/105、
  `p295` 54/54、`p296` 133/133、`p301` 65/65、`p312` 68/68、`p313` 74/74、
  `p315` 73/73、`p324` 87/87、`p326` 91/91、`p331` 80/80、`p337` 142/142、
  `p338` 38/38、`p340` 70/70、`p347` 64/64；
  - 说明：`p347` 首次运行时 10k 单根选中中位数 14.68 ms vs 同轮基线 13.12 ms
    （+11.9%，门禁 10%）判定失败；同机复跑为 64/64（该指标在 headless
    SwiftShader 下 5 轮中位数波动大，首轮 `one` 含 20.1 ms 离群值）。这里如实
    记录首轮失败与复跑通过，不把单次中位数当成稳定门禁。
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全 0；
- `bio-viewport` 160 项、`bio-plugin-struct` client 779 项、`bio-plugin-cad3d` client 1165 项、`bio-ui` 468 项 Node 测试全过。

性能（同机 headless Chromium + SwiftShader；`p351-baseline.json` 为本 worktree
真机采集，参考值取 Phase 0/1 同机基线 JSON 的较大者，门禁 ≤ +10%）：

| 指标 | 参考值 | Phase 5 | 变化 |
|---|---:|---:|---:|
| draw calls / 帧 | 15 | 15 | 0% |
| 首帧 | 2818.4 ms（p345） | 2613.8 ms | −7.3% |
| 10k 选中（1 根） | 15.76 ms（p343） | 15.85 ms | +0.6% |
| 10k 选中（50 根） | 13.47 ms（p345） | 14.15 ms | +5.0% |

Phase 5 未做 / 风险（如实）：

- **适配层而非彻底搬移**：重建函数体、重建 plan、线框屏幕空间拾取仍在
  结构视口；provider 负责"谁拥有/什么时候执行/怎么释放"。彻底搬移需要拆
  8k 行闭包及其 palette/sectionGeometry/result-reuse 依赖，风险远大于收益；
- **CAD3D 后置**：自建 renderer/loop + B-rep 子对象拾取 + Gumball 行为面大，
  本轮只保留契约，未接入 Host/provider（p295/p301/p312 回归另行覆盖）；
- **toast/右键菜单**仍由视口直接使用内核 overlay host，不是域 OverlayProvider；
- **灯光/背景/坐标轴 gizmo/网格/剖切**仍由视口直接建（网格/剖切走内核模块）；
- **首帧单次噪声大**：`p351-baseline.json` 是单轮采集，文档按"不劣化 >10%"
  引用且与 p345 对比；不把单次首帧当绝对门禁；
- **截图不入库**：`p351-01..03` 本地生成（仓库 `.png` 策略）；
- **CI 仍未接 Playwright**：沿用 Phase 0–4 的本机 Playwright 约定。

复现：

```bash
pnpm run build
node docs/viewport-core-migration-baseline.mjs --profile=struct \
  --out=docs/ui-mockups/real/p351-baseline.json --shot-prefix=p351
node docs/ui-mockups/real/p351-acceptance.mjs
BIO_P351_SKIP_PERF=1 node docs/ui-mockups/real/p351-acceptance.mjs   # 跳性能门禁
```

### Phase 6：薄插件/能力声明（0.5 周）

> **后续变更（0.1.9）**：Phase 6 当时没有客户端 UI；0.1.9 起
> `bio-plugin-viewport` 客户端通过 `api.registerSettingsSection` 注册
> 「设置 → 界面 → 3D 视图」背景偏好分区。共享存储/广播和应用 helper 在
> `@building-in-one/bio-viewport`，CAD3D / 结构 / BIM 接入；BIM 默认背景
> 仍跟随 `--bio-bg`。本节的“无 UI”只描述 Phase 6 当时基线；现状以
> [`packages/bio-plugin-viewport/README.md`](../packages/bio-plugin-viewport/README.md) 为准。

- `bio-plugin-viewport` 只做生命周期/能力声明
- 专业 profile 显式声明 `viewport3d`
- 失败时明确提示，不静默降级

#### Phase 6 执行结果（2026-12-03，分支 `feat-p352`，基线 `a1e53363`）

**结论：薄插件已交付并接入 `modeling` / `arch-scheme` / `struct`；它是
可选依赖，不是专业插件的硬依赖。CAD3D 不要求在 Phase 6 迁移，视口行为不变。**

范围与决策（如实）：

- ✅ **新包** `packages/bio-plugin-viewport`：独立 package.json / README /
  构建与测试配置；只依赖 `@building-in-one/bio-viewport` 库，不复制实现；
- ✅ **能力**：清单声明 `provides: ['viewport3d']` +
  `capabilities: ['viewport3d']`；装配报告与 `/api/profile.capabilities`
  都能读到；
- ✅ **薄插件 apply**：服务端 `ctx.viewport3d` 提供 `Viewport3dService`——
  默认 DPR 上限 2 / 自动首帧 / 按需渲染策略、`createHost()` 工厂、
  `registerProvider(host, kind, provider)` 入口；Phase 6 当时**不**注册 Ribbon、
  面板、设置分区、工具或 HTTP 路由（0.1.9 起新增 3D 视图设置分区）；
- ✅ **服务端 entry 无副作用**：不访问 DOM/`window`，不创建 renderer/
  WebGL 上下文；只有真正调用 `createHost()` 才创建视口（Node 装配/测试合法）；
- ✅ **客户端半边**：`client/index.js` 把 capability/policy/工厂挂到
  `globalThis.__bioViewport3d`，卸载时摘掉；Phase 6 时无 UI 注册（0.1.9 起
  注册 3D 视图背景设置分区）；
- ✅ **profile 装配**：`arch-scheme` base bundle 新增
  `@building-in-one/bio-bundle-viewport` 层（`modeling` 直接复用其 layers），
  `struct` 在 AI 层与结构层之间新增同内容层；`cad-only`（二维）不装；
- ✅ **回退**：专业插件**不** `requires` / `inject` 薄插件
  （`bio-plugin-struct` / `bio-plugin-cad3d` 继续直接 import 内核库）。
  薄插件禁用/缺席时视口照常工作，profile 装配不失败，能力如实变 false；
- ✅ **禁用提示**：`bio-plugin-struct` / `bio-plugin-cad3d` 客户端在
  `api.profile.plugins` 不含 `bio-plugin-viewport` 时输出明确降级提示
  （console.warn + 平台通知），不崩溃；
- ⛔ **CAD3D 未迁移到薄插件**：CAD3D 视口仍自建 renderer/loop、直接依赖
  内核库；薄插件只提供后续可用的能力/工厂/注册入口，不改变其行为
  （见 [`viewport-provider-architecture.md`](viewport-provider-architecture.md) §6）；
- ⛔ **薄插件不是必需依赖**：因此不存在"装配失败要可读"的默认路径；
  未来若某个专业插件把它改成 `requires`，loader 的 `failed` 会给出可读
  诊断（profile 测试已覆盖可读失败的通用机制）。

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 薄插件服务端 | [`packages/bio-plugin-viewport/src/index.ts`](../packages/bio-plugin-viewport/src/index.ts) | ✅ 组件 id/capability/apply，provide `ctx.viewport3d` |
| 策略与常量 | `src/types.ts`、`src/policy.ts` | ✅ `viewport3d`、DPR 上限/自动首帧/按需渲染、非法值抛错 |
| 编排服务 | `src/service.ts` | ✅ `createHost` 委托内核；provider 注册入口委托 host |
| 客户端薄插件 | [`packages/bio-plugin-viewport/client/index.js`](../packages/bio-plugin-viewport/client/index.js) | ✅ 全局注册表 + 卸载；Phase 6 时无 UI（0.1.9 起设置分区） |
| 包文档 | [`packages/bio-plugin-viewport/README.md`](../packages/bio-plugin-viewport/README.md) | ✅ 职责/非目标/回退/用法 |
| arch-scheme 清单 | `packages/bio-bundle-arch-scheme/src/manifest.ts`、`bundle.json` | ✅ 新增 viewport 层（AI → 命令 → 视口 → 三维 CAD） |
| struct 清单 | `examples/bio-demo-web/src/profiles.ts` | ✅ AI → 视口 → 结构 |
| 能力映射 | `examples/bio-demo-web/src/profile-switch.ts` | ✅ `ProfileCapabilities.viewport3d` 由装配报告推导 |
| 单测 | `packages/bio-plugin-viewport/src/*.test.ts`、`client/test/*.test.js` | ✅ 14 项（服务端 9 + 客户端 5） |
| profile 装配测试 | `examples/bio-demo-web/src/profile-assembly.test.ts` | ✅ 4 项（含禁用薄插件的回退路径） |
| 真机冒烟 | [`p352-acceptance.mjs`](ui-mockups/real/p352-acceptance.mjs)、`p352-verify-log.txt` | ✅ 27/27 PASS（struct / 禁用回退 / arch-scheme） |

能力与回退语义：

| 场景 | `/api/profile.capabilities.viewport3d` | 视口 | 装配 |
|---|---|---|---|
| `modeling` / `arch-scheme` / `struct` 正常 | `true` | 正常 | 全部 applied |
| 上述 profile 禁用薄插件 | `false` | 正常（库直连） | 全部 applied，`failed=[]` |
| `cad-only`（二维） | `false` | 无三维视口 | 不装薄插件 |

测试与验收（本 worktree）：

- `bio-plugin-viewport`：14/14（服务端 apply/卸载/策略/工厂/provider 注册；
  Phase 6 时客户端无 UI 注册/注册表/卸载/常量一致）；
- `bio-bundle-arch-scheme`：7/7（清单合法性、bundle.json 同源、层顺序、
  lock capabilities）；
- demo profile：`profile-assembly` 4/4、`profile-bundle` 4/4、
  `profile-switch` / `tool-gateway` / `python-batch` / `python-context` 全过；
- `p352-acceptance.mjs`：**27/27 PASS**（struct 能力可见 + 视口就绪、
  禁用薄插件后回退 + 明确提示、arch-scheme CAD3D 视口就绪 + 能力可见）；
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` /
  `pnpm run check:ai-tools` 全 0。

Phase 6 未做 / 风险（如实）：

- **能力是声明，不是运行时探针**：`viewport3d=true` 只说明薄插件装上了；
  视口是否真的能画仍由专业插件/内核决定。文档与前端都不应把它当"WebGL 可用"；
- **客户端是全局桥，不是依赖注入**：`globalThis.__bioViewport3d` 沿用
  `window.__draftTools` / `__draftViewportApi` 的既有约定；宿主 facade 没有
  可选能力注册表，Phase 6 不为此改 `ClientPluginApi`。后续若要正式化，
  应给 facade 增加可注销的 capability 服务，而不是继续加全局键；
- **客户端/服务端常量各一份**：客户端模块不能 import `dist`，策略与常量在
  `client/index.js` 镜像；由 `client/test/index.test.js` 钉住一致，仍属
  双份维护；
- **薄插件客户端 import 内核库**：浏览器侧会随薄插件加载 three（与专业插件
  已加载的是同一份 import map 模块），不创建 renderer；没有 UI 副作用，
  但会增加一个模块解析点；
- **CAD3D 迁移仍未做**：薄插件不改变 CAD3D 自建视口；这是路线图里唯一
  明确后置的专业接入，见 provider 架构文档 §6；
- **截图/CI**：沿用本机 Playwright 约定，冒烟脚本不入 CI；截图按仓库策略
  本地生成、`.png` 不入库。

复现：

```bash
pnpm run build
node docs/ui-mockups/real/p352-acceptance.mjs
```

### Phase 7（P353）：CAD3D 接入 Host + 适配层 provider（2026-12-03，分支 `feat-p353`，基线 `53a6111f`）

**结论：CAD3D 的 renderer / scene / camera / OrbitControls / 渲染循环 / resize /
DPR / dispose / fit 已归 `createViewportHost`；拾取改为内核 `Picker` +
`PickProvider`；四个适配层 provider 注册到宿主。曲线/曲面/网格/SDF 的批次重建、
`Gumball`、选择/隐藏过滤语义**没有**迁移（见“未接入/残留”）。**

范围与决策（如实）：

- ✅ **宿主**：`createSolidViewportPanel` 在 `host` 模式只取宿主实例；旧路径
  （`?bioViewportHost=legacy` / `localStorage['bio.cad3d.viewportHost.v1']` /
  `__BIO_CAD3D_VIEWPORT_HOST__`）整段保留并复用同一批 provider；
- ✅ **拾取**：删除 CAD 自建 `new THREE.Raycaster()`，改 `Picker.setFromClient` +
  `pickProviders([cad3d-body])`；内核 `PickHit` 新增可选 `faceIndex`（Mesh 命中时
  透传），provider 用 `faceIdOfTriangle` 解析 `subId=面号`。**面拾取（Alt）语义
  不变**，`pickBody` 仍返回 `{bodyId, faceId, triangleIndex, distance}`；
- ✅ **相机**：标准视图方向 / `camera.up` 用内核 `cameraPresetDirection` /
  `cameraPresetUp`；**距离保持 CAD 语义（只换方向）**；未知名字仍返回 `null`；
- ✅ **fit**：宿主 `fit()`（内核 `fitDistance`）替代自建距离公式，方向/外扩保持
  `[0.8,-0.8,0.65]` / 1.35、`animate:false`；
- ✅ **provider（Phase 5 适配层）**：
  `cad3d-bodies` / `cad3d-results`（Scene，组挂载 + 快照分发）、
  `cad3d-body`（Pick，对象级 + 面号）、`cad3d-gizmo`（Overlay，主场景后的坐标轴
  pass）；旧路径手动 `build/attach/update/render`，域逻辑一份；
- ✅ **剖切 / 工作平面网格 / SDF / 实体 / 显示模式**：未改行为（p353 真机覆盖）；
- ⛔ **Gumball 未换内核 `gizmo.ts`**：CAD 手柄绑定拖拽预览、控制点/控制网极点、
  外部 body 目标、数值输入、撤销；内核 gizmo 契约覆盖不到这些语义。保留领域实现，
  真机断言“选中实体仍显示外部目标手柄、X 轴可命中”；
- ⛔ **批次重建未 provider 化**：`geo-viewport.js`（约 8k 行）的曲线/曲面/网格/
  SDF `rebuild()` 含 P295/P301 的合批、LOD、屏幕空间选择索引；拆成 provider
  等于重写性能实现；
- ⛔ **选择/隐藏过滤仍领域层**：CAD 对象 id 是 `string | number`，内核
  `SelectionGate` 用正整数；强转会改变选择语义。实体隐藏过滤由 provider
  `pickables()`（只给可见体）承担；
- ⛔ **没有色条/HUD**：CAD3D 视口本来就没有，Phase 4 的 overlay 只用于坐标轴 pass。

交付物：

| 交付 | 路径 | 状态 |
|---|---|---|
| 宿主接线 | [`packages/bio-plugin-cad3d/client/viewport.js`](../packages/bio-plugin-cad3d/client/viewport.js) | ✅ host/legacy 双路径；`requestRender`/`fit`/`setView`/拾取/诊断 |
| 开关 | `packages/bio-plugin-cad3d/client/viewport-host-mode.js`、`client/test/viewport-host-mode.test.js` | ✅ 9 项纯函数测试（含与结构视口键隔离） |
| provider 适配层 | `packages/bio-plugin-cad3d/client/viewport-providers.js`、`client/test/viewport-providers.test.js` | ✅ Scene/Pick/Overlay 生命周期、可见性过滤、faceIndex→面号，18 项 |
| 内核扩展 | `packages/bio-viewport/src/contracts.ts`、`src/picker.ts`、`src/picker.test.ts` | ✅ `PickHit.faceIndex?` + Mesh 命中透传 + 契约断言；内核 160/160 |
| 调试入口 | `packages/bio-plugin-cad3d/client/index.js` | ✅ `__cad3dGeo.hostDiagnostics()` / `requestRender()` |
| 真机验收 | [`p353-acceptance.mjs`](ui-mockups/real/p353-acceptance.mjs)、`p353-verify-log.txt` | ✅ **71/71 PASS**（host / legacy / 相机 / fit / resize / pick / 隐藏 / 剖切 / 网格 / SDF / dispose） |
| 100k 基准 | `p295-bench-353-baseline.json`、`p295-bench-353-after.json`、[`p353-perf.json`](ui-mockups/real/p353-perf.json) | ✅ draw calls 9→9、raycast/selection 未退化 |
| 基准页内核映射 | `examples/bio-demo-web/public/bench-curves.html`、`docs/ui-mockups/real/p295-benchmark.mjs` | ✅ 补 `three/examples/jsm/` 与 `@building-in-one/bio-viewport` 映射（P348 后基准页必需） |

宿主诊断（`__cad3dGeo.hostDiagnostics()`，真机断言依据）：

```text
{ mode:'host', hostFailure:null,
  frameCount, width, height, pixelRatio, disposed, canvasConnected,
  rendererMatches, cameraMatches, controlsMatches,
  sceneProviderIds:['cad3d-bodies','cad3d-results'],
  pickProviderIds:['cad3d-body'],
  overlayProviderIds:['cad3d-gizmo'],
  providers:{ bodies:{buildCount,updateCount,...}, results:{...},
              pick:{pickablesCalls,resolveCalls,lastHit}, gizmo:{renderCalls,...} } }
```

`rendererMatches/cameraMatches/controlsMatches` 证明产品视口用的就是宿主实例；
legacy 路径这三个字段为 `null`，`mode='legacy'`。

#### 行为保持证据（p353 真机 71/71）

- 宿主：默认 `host`、4 个 provider 注册、renderer/camera/controls 同实例、
  canvas 已挂载、DPR=min(dpr,2)、尺寸已测量、已画帧；
- 按需渲染：6 次 `requestRender` 同帧只画 1 帧；空闲 700ms 至多 1 帧领域补画
  （无常驻 rAF）；
- 相机：top(+Z/up=+Y)、front(-Y/up=+Z)、right(+X)、iso(内核 `[0.75,-0.85,0.6]`)，
  四个方向切换距离不变（误差 <1e-6）；fov/投影不变；未知名字 `null`；
- fit：包围盒中心 = 轨道目标（`[15,0,0]`）、方向 = `[0.8,-0.8,0.65]`；
- resize：902→602→902，宿主尺寸 = 画布 CSS 尺寸，坐标轴仍贴左上 14px；
- 拾取：曲线 `pickAt` 命中；实体 `pickBody` 走 provider（`pickablesCalls`/
  `resolveCalls` 增长），返回 `{bodyId, faceId:2, triangleIndex:4}`；隐藏实体
  `pickables()` 过滤 → `null`，恢复后可再拾取；单击选中 / Esc 取消不变；
- Gumball（领域）：选中实体 → `visible:true`、`target:'external'`、X 轴命中；
- 剖切：`planeCount=1`、`materialCount=1`、`localClippingEnabled=true`；关闭 → 0；
- 显示模式：wireframe → shaded；网格 `present/visible` 与隐藏；SDF 预览
  35 292 三角形仍绘制；
- legacy：`mode='legacy'`、无宿主句柄、provider 手动 build 一次、曲线拾取 /
  标准视图照常、0 pageerror；
- dispose（真实宿主）：`state.disposed=true`、canvas 摘除、2 个 provider 释放、
  所有权释放一次、dispose 后再注册被拒、id 快照清空；
- 0 pageerror / 0 非预期 console error。

#### 性能（100k 曲线，见 `p353-perf.json`）

| 指标（100k line/polyline） | 基线 `53a6111f` | P353 | 变化 |
|---|---:|---:|---:|
| draw calls | 9 | 9 | 0% |
| raycast（pickMs） | 4.30 ms | 3.80 ms | -11.6% |
| selection | 0.10 ms | 0.10 ms | 0% |
| camera Δgeometry | 0 | 0 | 0 |
| heap Δ | 110.4 MB | 109.3 MB | -1.0% |
| frame CPU（单次） | 0.60 ms | 0.20 ms | -66.7% |

5k 采样场景：draw calls 9→9、raycast 1.15→1.20 ms（+4.3%）、selection 0→0；
`frameCpuMs` 0.10→0.15 ms 属 0.05 ms 级采样噪声（低于 SwiftShader 计时粒度）。

**口径**：基准页直接 import 产品同一份 `createGeoViewportOverlay`，P353 **没有
改 `geo-viewport.js`**；这组 A/B 证明“被迁移的宿主/实体路径没有污染 10 万曲线
覆盖层路径”。`rebuildMs` 单次采样波动大（历史 2.7–3.9 s），不作为门禁。门禁
按 draw calls / raycast / selection / camera Δgeometry 判定为通过。

#### 未接入 / 残留（如实）

1. `Gumball` 未换内核 gizmo（语义缺口：拖拽预览/控制点/外部目标/撤销）。
2. 曲线/曲面/网格/SDF 批次重建仍是 `geo-viewport.js` 的整层 `rebuild()`。
3. 选择与隐藏过滤仍由命令层/覆盖层负责（string id 与内核正整数 gate 不兼容）。
4. `iso` 方向从 `[0.8,-0.8,0.65]` 变为内核 `[0.75,-0.85,0.6]`（差几度）。
5. `fit` 数字口径改用内核 `fitDistance`（宽/窄窗口取更挤的一侧，并设
   `controls.minDistance/maxDistance`）；p353 只断言目标点/方向，不承诺逐位相同。
6. 旧路径仍保留（按任务要求保留到验收；本轮不删除）。

#### 回归（本轮真机重跑，全部 exit 0）

| 脚本 | 结果 | 覆盖 |
|---|---:|---|
| p235 | 73/73 | 底部 dock / 命令 + AI |
| p289 | 105/105 | 几何覆盖层 / 绘制 |
| p294 | 62/62 | CAD3D 坐标轴 gizmo / resize / 导入 |
| p295 | 54/54 | CAD3D 10 万曲线覆盖层 / 拾取 / 相机 |
| p296 | 133/133 | 钢结构 D/C 结果 |
| p297 | 124/124 | 钢构件 / 节点 |
| p298 | 84/84 | 混凝土 / 结构工具 |
| p301 | 65/65 | CAD3D 命令 / 拾取 / DXF |
| p312 | 68/68 | CAD3D 实体 / SDF / 选择 / Gumball |
| p313 | 74/74 | 结构工作台 |
| p315 | 73/73 | 多高层 |
| p324 | 87/87 | 结构工具链 |
| p328 | 84/84 | CAD3D 命令面板 / 交互 |
| p338 | 38/38 | 荷载 / 材料面板 |
| p348 | 70/70 | Phase 3 相机 / 网格 / 剖切 A/B |

- ✅ `p353-acceptance.mjs` 71/71（CAD3D host + legacy 双路径）
- ✅ 内核 `bio-viewport`：160/160；CAD3D provider/开关单测：27/27；
  结构 provider/开关单测：16/16
- ✅ `pnpm run build` / `typecheck` / `check:styles` / `check:ai-tools` 全 0

## 6. 验收矩阵

每个 Phase 必跑：

- 内核单测
- 契约测试
- 结构与 CAD3D 真机
- 截图对比
- 性能对比（Phase 2 起含同机 A/B 基线）
- 全仓 build/typecheck
- 相关专业回归：
  - p235
  - p289
  - p294（CAD3D 视口/gizmo/resize）
  - p295（CAD3D 覆盖层/拾取/相机）
  - p296
  - p297
  - p298
  - p301（CAD3D 命令/拾取/DXF）
  - p312（CAD3D 实体/SDF/选择/Gumball）
  - p313
  - p315
  - p324
  - p326
  - p327
  - p328
  - p331
  - p337
  - p338
  - p348（Phase 3 相机/网格/剖切 A/B）
  - p353（Phase 7 CAD3D Host/provider）

## 7. 性能目标

- draw calls 不超过基线 +5%
- 10k 选中不慢于基线
- 100k 曲线/构件批处理不退化
- 首帧不慢于基线 +10%
- 视口内存不高于基线 +10%
- 隐藏/隔离不触发全量重建

## 8. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 两个 8000 行文件迁移冲突 | 先包壳，后逐段替换 |
| 相机/控件行为差异 | 截图 + 数值基线 |
| 选择语义不同 | PickProvider 分层，不共用 resolve |
| 单位/尺度差异 | host 接受 units/scale adapter |
| 设计 token 耦合 | CSS 变量/adapter，不 import bio-ui |
| 性能回退 | 每 Phase 性能门禁 |
| 验收脚本大量 DOM 依赖 | 保留类名/角色，逐脚本迁移 |
| 迁移期双路径维护 | 明确删除旧路径的 Phase 退出条件 |

## 9. 版本与仓库策略

### 当前

- 先做 monorepo 内 `packages/bio-viewport`
- 不单独开仓库
- 发布仍走主仓 npm 流程

### 拆仓条件

满足全部再拆：

1. 接口连续 2–3 个 minor 无破坏性变更
2. 至少 3 个独立消费方
3. 内核不依赖 bio 插件/token
4. 有独立契约测试/性能基线
5. 发布节奏确实需要独立
6. 有明确维护人

### 拆仓形态（未来）

```text
bio-viewport/
  packages/core
  packages/interaction
  packages/overlay
  packages/testing
  examples/
  docs/
```

## 10. 当前不做

- 不重写结构视口
- 不重写 CAD 视口
- 不改变现有命令/交互语义
- 不把结果/荷载/子对象塞进内核
- 不立即拆仓

## 11. 下一步

1. ✅ 建 `packages/bio-viewport` 空包 + 导出约束（Phase 0）
2. ✅ 补 Phase 0 基线脚本与数据（Phase 0，见 §5 Phase 0 执行结果）
3. ✅ Phase 1：真实 `createViewportHost` + 结构视口默认接入 + 旧路径回退
   （见 §5 Phase 1 执行结果）
4. ✅ Phase 2：picker / selection / hidden filter 抽取；结构接入（见 §5 Phase 2
   执行结果）
5. ✅ Phase 3：相机预设 / 网格 / 剖切 / 手柄抽入内核；结构接入相机与网格，
   CAD3D 接入剖切与工作平面网格，Gizmo 只落内核契约（见 §5 Phase 3 执行结果）
6. ✅ Phase 4：colorbar / HUD / toast / overlay 抽取；结构接入，CAD3D 无色条/HUD
   可接（见 §5 Phase 4 执行结果）
7. ✅ Phase 5：领域 provider 化（Scene/Pick/Overlay）；结构接入、CAD3D 后置
   （见 §5 Phase 5 执行结果）
8. ✅ Phase 6：薄插件 / `viewport3d` 能力声明；modeling/arch-scheme/struct
   接入，保持可选依赖与库直连回退（见 §5 Phase 6 执行结果）
9. ✅ Phase 7（P353）：CAD3D 接入 Host + Picker + 适配层 provider（Scene/Pick/
   Overlay）；fit/相机方向走内核；Gumball、曲线/曲面/网格/SDF 批次、选择与
   隐藏过滤按 §5 Phase 7“未接入/残留”如实后置（见 §5 Phase 7 执行结果）

**路线图状态：Phase 1–7 完成，本路线图结项。** 两个专业的三维视口都已默认
使用 `createViewportHost`（各自可用 `?bioViewportHost=legacy` 回退），CAD3D 的
实体拾取走内核 `Picker` + `PickProvider`，坐标轴 pass 走 `OverlayProvider`。
仍未迁移（不属于本路线图退出条件、已在 Phase 7 记录）：CAD3D `Gumball` 与
8k 行批次重建、结构重建函数体彻底搬进 provider、toast/菜单改域 OverlayProvider。
