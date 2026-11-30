# P290：结构三维视图的真实截面实体

> 范围：框架构件在「实体」显示模式下按 `frameSections[].shape` 画**真实截面**
> 挤出体；不涉及体块 / 面壳的显示，也不改求解器。

## 1. 问题

实体模式长期给每根构件套 `THREE.BoxGeometry(length, b, h)`：

- `circle` / `ring` / `box` / `h` / `tee` / `channel` / `angle` / `zed` /
  `polygon` 全部被画成实心矩形，圆管没有孔、H 型钢没有翼缘凹口；
- `beta` 只能靠 `bDir` 碰巧把盒子转一点，缺 `bDir` 时固定世界 `[0,1,0]`，
  水平梁 / 竖杆的默认截面朝向与内核 `frameAxes` 不一致；
- `member.offsets.i/j`（全局端部刚臂）完全没画，端面停在节点上；
- 变截面构件每段都按同一个矩形盒子画。

## 2. 决策

### 2.1 轮廓在纯几何层生成

新增 `packages/bio-plugin-struct/client/section-profile.js`（不 import three）：

| `shape` | 轮廓 | 备注 |
|---|---|---|
| `rect` | 矩形 | 精确 |
| `circle` | 32 段正多边形 | 面积误差约 0.64%，视觉足够 |
| `ring` | 外圆 + 内圆孔 | 内圈顺时针（Earcut 约定） |
| `box` | 外矩形 + 内矩形孔 | 同上 |
| `h` | 12 点凹轮廓 | 支持 `bb/tb` 不等翼缘 |
| `tee` | 8 点凹轮廓 | 翼缘在上 |
| `channel` | 8 点 C 形 | 腹板在左、翼缘向 +x |
| `angle` | 6 点 L 形 | 原点在两肢外角（与文档公式同坐标） |
| `zed` | 9 点 Z 形 | 腹板居中、上下翼缘反向 |
| `polygon` | `FrameSectionDef.outline` | 点列平移成形心 |

轮廓统一：外圈**逆时针**、孔洞**顺时针**；点列平移到**形心**，因为内核的杆轴
就是形心轴（ADR-0021，“控制点即形心轴”）。`centroidOffset`（形心 − 包围盒中心）
与 `section-shapes.ts` 的公式同口径，单测逐形状对拍。

### 2.2 挤出与缓存

`scene.js` 用 `THREE.Shape` + `THREE.Path`（孔洞）+ `ExtrudeGeometry` 挤出
**单位长度**棱柱：

- 凹截面 / 孔洞的三角化交给 three 的 Earcut，不自己写三角化；
- 几何按 `profile.key = 形状 + 排序参数 + outline` 缓存；长度用
  `mesh.scale.z` 表达，同截面参数只建一份几何；
- 缓存满时不驱逐正在使用的几何（新轮廓不缓存、随 Mesh 释放），避免
  100k 构件场景下 dispose 掉画面仍在引用的几何；
- 云图 `paintUtilization` 会给几何写顶点色：遇到共享几何先克隆一份
  “这一根自己的”，否则同截面构件会被一起染色。

### 2.3 beta：用派生局部轴，不再硬套世界方向

- 优先用 `/api/state` 的 `bDir` / `hDir`（派生已含 beta；`hDir` 为 P290 新增）；
- 缺 `bDir` 时用 `defaultSectionWidth`（与内核 `frameAxes` 同式：水平/斜杆
  `Z × 轴`、竖杆全局 x），再按文档 `beta` 绕杆轴转一次；
- `bDir` 已含 beta 时**不再**二次旋转（单测钉住 2β 回归）。

### 2.4 i/j 端部偏移

`member.offsets.i/j`（或派生 `offI/offJ`）是**全局坐标**，直接加在节点坐标上：

```text
from = 节点_i + offsets.i
to   = 节点_j + offsets.j
```

再按偏移后的两个端点重算杆长、中心与局部基（两端偏移不同会改变轴向）。
变截面 / 多段构件的**中间段不吃整根刚臂偏移**（`sectionEndFlags` 只让首末段吃），
否则一根杆会被撕成错位的折线。

### 2.5 变截面

`taperSectionAt` 与派生 `planTaperedMember` 同一口径：

- `stepped`：取段中点所在区间的下侧桩号截面；
- `linear`：两端同形状且 params 键一致时按尺寸线性插值；否则退回下侧截面
  （派生此时改为插值特性，几何无法可靠还原）；
- 组合 / 多边形不插值。

当前按派生**分段常截面**绘制（每段取段中点截面），画布提示
「N 根变截面构件按派生分段常截面显示（每段取段中点截面；连续渐变未细分）」。
连续渐变曲面没有细分，这是明确限制。

### 2.6 明确不支持

| 情况 | 行为 |
|---|---|
| `shape: 'composite'`（多材料组合截面） | 暂无单一三维轮廓；按外接矩形降级并提示 |
| 只给 `properties`、没有 `shape` / `params` | 无法还原几何；按 `b×h` 或默认 300×500 降级并提示 |
| 截面参数非法 / 自相矛盾 | 同上，提示“截面参数不完整或非法” |
| 连续渐变变截面 | 按分段常截面近似并提示 |

降级路径都会在画布左下角写一条可操作提示，不静默画假截面。

## 3. 视口接线

- `buildMemberMesh(frame, profile, material, cache)`：局部 `x`=截面宽、`y`=截面高、
  `z`=杆轴；`mesh.scale.z = 杆长`；
- 选中：`selectedMeshes` / `updateSelection` 的发光棱边按 `mesh.matrixWorld` 烘焙，
  自动包含缩放；
- 包围盒：`Box3.expandByObject` 读的是新 Mesh 的实际几何；
- 拾取：Raycaster 打的是挤出棱柱的三角面；
- 云图：见 2.2 的克隆；
- 未激活幽灵的虚线边把 `mesh.scale` 烘焙进边几何，虚线间距不随杆长拉伸；
- 点线模式路径**完全未改**：仍不建实体几何，10 万构件的性能契约保留。

`viewportCommands.solidDiagnostics()` 新增真机验收探针：返回每根实体的形状、
轮廓面积 / 宽高 / 点数 / 孔洞数、偏移后的端点与局部基、Mesh 顶点数、屏幕投影点、
选中集合顶点数与包围盒。只保留前 64 根细节，其余按形状聚合计数。

## 4. 测试与验收

### 纯几何单测

- `client/section-profile.test.js`（19 条）：逐形状轮廓、面积、包围盒、形心 /
  `centroidOffset`、孔洞朝向、圆/圆环面积误差、坏文档 issue、缓存复用、
  `nominalSectionSize`、变截面桩号插值；
- `client/geometry.test.js`（+7 条）：默认局部基与内核同式、`hDir` 正交化 /
  右手校正、beta 旋转、i/j 偏移、偏移后轴向重算、`sectionEndFlags`、
  非矩形 `sectionSize`；
- `examples/bio-demo-web/src/state.test.ts`（+1 条）：`/api/state` 透出
  `sectionId` / `hDir` / `offI` / `offJ`，缺 `bDir` 时给空数组而不是伪造 `[1,0,0]`。

### P290 真机验收

```bash
pnpm run build
node docs/ui-mockups/real/p290-acceptance.mjs
```

夹具含矩形、H、圆、箱形、beta=30° 的 H 梁、i/j 偏移柱、线性变截面柱，
以及一根**暂不支持轮廓的组合截面**（验证降级提示）；
自动断言 **67 / 67 PASS**，0 pageerror / 0 console error：

- `/api/state` 11 个派生单元、beta 的 `bDir/hDir`、偏移字段；
- 实体 11 个 Mesh，形状计数 rect 7 / h 2 / circle 1 / box 1（rect 含变截面
  4 段与组合截面降级盒子）；
- `composite` 登记为 `unsupportedShapes.composite = 1`，画布提示
  “暂无三维轮廓，按外接矩形显示”；`invalidProfiles = 0`；
- H 12 点、圆 32 点、箱形 1 条孔、面积与公式逐一对拍；
- beta 宽向 `[0, cos30, sin30]`、高向 `[0, -sin30, cos30]`；
- 偏移端点、中心、长度按偏移后的轴线重算；
- 变截面 4 段、段高在 0.6–0.9 之间插值、画布有分段常截面提示；
- 包围盒覆盖偏移后的端面；点击拾取 / 双击缩放到选中；
- 切回点线后实体 Mesh 清零，实体与点线截图哈希不同。

回归：`node docs/ui-mockups/real/p235-acceptance.mjs` 72/72、
`node docs/ui-mockups/real/p282-acceptance.mjs`（结构工作台面构件）86/86。

截图（运行时生成，不入库）：`/tmp/p290-01-solid-sections.png`、
`p290-02-box-selected.png`（箱形内孔）、`p290-03-h-beta.png`（H 型钢 + beta）、
`p290-04-wire.png`。

## 5. 边界

- 变截面是“分段常截面”近似，不是连续渐变曲面；
- `composite` / 显式 `properties` 截面按外接矩形降级并提示；
- 截面圆角、倒角不画（文档形状公式同样按名义尺寸、不含圆角）；
- 实体模式仍是“每根构件一个 Mesh”，不把 100k 构件合并成 InstancedMesh；
  点线模式才是大模型默认路径。
