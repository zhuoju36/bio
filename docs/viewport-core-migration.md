# 三维视口内核迁移路线图

- 状态：规划中（不启动实现，等当前专业套件任务完成）
- 目标：把结构设计与三维建模共用的三维视口能力抽成 `@building-in-one/bio-viewport`，两个专业套件作为共同基础使用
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

### Phase 6：薄插件/能力声明（可选，0.5 周）

- `bio-plugin-viewport` 只做生命周期/能力声明
- 专业 profile 显式依赖 `viewport3d`
- 失败时明确提示，不静默降级

## 6. 验收矩阵

每个 Phase 必跑：

- 内核单测
- 契约测试
- 结构与 CAD3D 真机
- 截图对比
- 性能对比
- 全仓 build/typecheck
- 相关专业回归：
  - p235
  - p289
  - p295
  - p296
  - p301
  - p313
  - p315
  - p324
  - p326
  - p327
  - p331
  - p337
  - p338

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

等当前专业套件任务完成：

1. 建 `packages/bio-viewport` 空包 + 导出约束
2. 补 Phase 0 基线脚本
3. 从 Phase 1 开始，只抽 renderer/camera/loop/resize/fit
4. 结构试点，CAD3D 跟进
