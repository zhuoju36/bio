# P293 文档级 NURBS 曲面（控制点编辑的最小闭环）

> 状态：**完成（2026-11-30）**
> 关联：[p208-nurbs-doc.md](p208-nurbs-doc.md)、[p209-nurbs-ui.md](p209-nurbs-ui.md)、
> [p258-surface-net.md](p258-surface-net.md)、[p287-surface-quality.md](p287-surface-quality.md)、
> [ADR-0054](../../adr/0054-occt-wasm-first-3d-cad-kernel.md)。
> 验收：`docs/ui-mockups/real/p293-acceptance.mjs`（native 61/61、无 native 38/38）。

## 1. 目标与边界

S5/P258 的原生控制网是**临时会话**：曲面只在 sidecar 里存在，拖极点不写文档、
不占 undo，关掉就没了。P293 把它升级成**文档级最小 NURBS 曲面**：控制网随文档
保存/重开/撤销，拖极点是一条 undo。

为什么新增 `nurbs-surface` 而不是给 planar/extrude/revolve/loft/sweep/patch 加
可选 `controlNet`：那些曲面的几何真值是「曲线引用 + 生成参数」，再加一份控制网
会出现两套真值谁优先的问题，删除保护/重建链/校验都要按 kind 分叉。新 kind 与
`nurbs-curve` 同构：自包含、可精确重建、不破坏参数曲面。

**本期明确不做**（见 §7）：极点插入/删除、节点插入/删除、权重编辑、任意节点向量、
一般曲面（planar/extrude/…）转 NURBS、wasm 后端的 B 样条构造。

## 2. 文档对象

```ts
{ kind:'nurbs-surface', id:'sf-N', layerId,
  degreeU, degreeV,                       // 1..25，且 < 对应方向极点数
  poles: Vec3[][],                        // poles[u][v]，2..64 行/列
  weights?: number[][],                   // 形状同 poles、全正；缺省 = 非有理
  knotsU, multiplicitiesU, knotsV, multiplicitiesV,
  closedU, closedV, style? }
```

- 与内核 `Geom_BSplineSurface_1` 同口径：非周期 `sum(multsU) = 行数 + degreeU + 1`，
  V 同理；首尾重数 ≤ degree+1、内部 ≤ degree。
- **本阶段只接受 clamped 均匀节点**（与 native `createBsplineSurface` 生成的节点
  完全一致）：任意节点向量还没有构造入口，手改文档会被校验器拒绝并说明原因，
  而不是让显示与文档悄悄不一致。
- `closedU`/`closedV` 必须显式写布尔值；`true` 时校验器要求第 0 行与最后一行
  （或第 0 列与最后一列）在文档容差内逐点重合——闭合是几何事实，不能只靠标志。
- 极点是坐标、不引用 point：移动极点 = 改这个数组，与 `nurbs-curve` 同一条路径。
- 共用 `counters.surface` / `sf-` 前缀；`refsOf` 为空（自包含），删除保护/图层/
  保存/撤销与其它对象一致。

校验错误码 `geo-nurbs-surface-invalid`；畸形输入（缺字段、null、NaN、非矩形网格、
次数越界、权重非正、重数对不上、非 clamped、闭合不一致）**逐条报问题、不抛异常**。

## 3. 查询 / 重建链

`resolveSurfaceChain` 对 `nurbs-surface` 返回单步：

```ts
{ type:'control-net', surface:{ kind:'nurbs', degreeU, degreeV, poles, weights?,
  knotsU, multiplicitiesU, knotsV, multiplicitiesV, closedU, closedV } }
```

- `GET /api/geo/surface-spec?objectId=sf-N` 原样透出该步骤；
- 该步骤**由客户端送 native sidecar**（`POST /api/native/surface`），wasm 曲面
  内核没有 B 样条构造入口；
- 与 trim/sew/offset/shell 组合时链解析**明确拒绝**（`WASM B-rep 重建链不能
  修剪/缝合/偏移/加厚控制网面`），不把"未知步骤"丢给内核；
- 包围盒/取景用极点网格（B 样条落在控制网凸包内）；面板的剖面点就是极点网格；
- 块定义里可以放控制网面：仿射变换对 B 样条封闭，展开时极点整体变换、权/节点/
  闭合标志不变，结果是精确的相似变换。

## 4. 客户端

### 4.1 显示（native-only 能力）

`geo-surface-session.js` 新增第三条路径：`surface-spec` 的单步 `control-net` →
`POST /api/native/surface` → sidecar 的 `createBsplineSurface` + 未修剪面，
网格/面积进曲面会话（与其它曲面共用视口、选择、面板）。

- **只改极点坐标**时按极点差异逐点 `POST /api/native/surface/pole`（响应同时回
  控制网与重建后的面），不新建 sidecar 曲面（避免 256 张上限被拖拽刷满）；
- 次数/极点数量/权重变化才重新 `create`（旧 native 面留在 session，由 close 释放；
  没有逐张 dispose 的端点，代码里有注释说明）；
- native 不可用：`503` 原文进会话 `error`，视口不画、面板显示原因，**不伪造网格/面积**。

### 4.2 控制点编辑

- `cad3d.surface.control-pole-edit`：选中 1 张 NURBS 曲面 → 覆盖层显示极点网
  （面由曲面会话画，覆盖层只画网/极点），并开启极点选择与框选；
  命令是**切换式**（再点一次退出）。
- 单选：点击极点；多选：Shift/Ctrl 点击加选/移出；框选：空白处拖矩形（窗口=左→右，
  交叉=右→左；对点而言两者等价）。
- 拖动：拖动平面过主极点、法向为相机视线（任意视角不飞），`Shift` 锁轴；若主极点
  在已选集里，**整批选中极点一起平移**，松手一次 `session.update`（一条 undo）。
- 拖动中和松手前只改本地预览网；松手才写文档，失败零写入；Esc 取消。
- 选中极点用橙色大标记、未选为青绿色，命令层持有选择集作为唯一事实来源。

### 4.3 命令与功能区

「曲面 → NURBS」组两条命令：

| 命令 id | 作用 | 可用条件 |
|---|---|---|
| `cad3d.surface.nurbs` | 新建默认 3×3 控制网（4 m × 2 m、双 2 度），一条 undo | 文档已加载 |
| `cad3d.surface.control-pole-edit` | 控制点编辑（显示极点网、拖极点写文档） | native sidecar 可用 |

关于「native 缺失禁用」：**控制点编辑**需要 native 重建面，缺 sidecar 时禁用并
把 `BIO_OCCT_NATIVE_BIN` 原因写进 title；**创建**写的是文档数据，缺 sidecar 时
仍可创建/保存（数据不丢），只是不显示面并在面板给出原因——这是能力表的真实分工，
不是静默降级。

## 5. AI 工具

| 工具 | 影响面 | 说明 |
|---|---|---|
| `cad.create_nurbs_surface` | reversible | `poles` 二维网格 + 可选 `degreeU/degreeV/weights/closedU/closedV`；节点由 clamped 均匀规则生成（不能手填）；一条 undo |
| `cad.edit_surface_poles` | reversible | `objectId` + `moves[{u,v,point}]`（0 基、米）；整批写成一个完整极点网格，一条 undo；越界整批拒绝 |

手册：`docs/ai-tools/cad-geometry.md` §5.2；`pnpm docs:ai-tools` 重新生成索引。

## 6. 验收

`docs/ui-mockups/real/p293-acceptance.mjs` 自起演示服务（端口 5423），两种模式：

**native 可用（61/61 PASS）**：
① HTTP 创建 200、id 前缀、极点/节点落文档、一条 undo、非法节点 422 零写入；
② 功能区「NURBS」组两条命令；
③ 命令创建默认 3×3/双 2 度并选中；原生重建面（面积 8 m²、faceCount ≥ 1）；
④ AI 创建/移动极点各一条 undo；
⑤ 控制点编辑：9 个极点标记、单击选 1、Shift 加选 2、真实鼠标拖动两个极点一起
移动（一条 undo）、undo/redo、框选全选 9、退出清覆盖层；
⑥ 保存/重开：极点/节点/闭合标志保留、历史清空、native 面重建；
⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog。

**native 缺失（38/38 PASS）**：
控制点编辑禁用且 title 含 `BIO_OCCT_NATIVE_BIN`；点击不发 `/api/native/surface/*`；
会话记录可读原因且`hasMesh !== true`；文档创建/保存/重开仍保留控制网。

回归：`p257`（曲面高级/分析）、`p282`（面构件）、`p235`（曲面编辑 UI）脚本照常跑。

## 7. 未做 / 已知限制

1. **插入/删除极点**：需要节点插入/删除并同步 knots/mults，本期未做（与 P209 曲线
   同一限制）；命令/工具都没有入口。
2. **权重编辑**：文档对象支持 `weights`（校验/保存/原生构造都通过），但客户端
   没有权重编辑入口（只读显示有理/非有理），AI 工具也不写权重。
3. **任意节点向量**：文档校验只接受 clamped 均匀节点；节点插入/删除、升阶、重建
   未做。手改文档会被 422 拒绝。
4. **一般曲面转 NURBS**：平面四边面**没有**自动转换命令；本期只从默认控制网或 AI
   工具创建。S5 的「控制网曲面…」仍是**临时会话**（不写文档），两条路径并存。
5. **wasm 后端**：`GeoSurfaceSpec` 没有 B 样条 kind，控制网能力表仍是 native-only
   （`surfaceControlNet` 在 wasm 恒 false）。因此控制网面在 wasm-only 部署里
   `surface-spec` 能解析、但不显示面。
6. **native session 上限**：sidecar 每会话最多 256 张曲面；只改极点走 `setPole`
   不会增长，次数/极点数量变化才新建（旧面留到 close）。这是已知的有界泄漏，
   已在 `geo-surface-session.js` 注释与本节说明。
7. 3dm/glTF 导出暂不包含控制网面（与 nurbs-curve 同一限制，导出器未接线）。
