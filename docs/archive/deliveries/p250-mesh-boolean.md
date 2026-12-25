# P250 网格 M3：布尔 / 切割 / 修剪 / 合并 / 边线

> 状态：**完成（M3）**
> 关联：[p246-mesh-weld.md](p246-mesh-weld.md)（M1 编辑）、
> [p248-mesh-smooth.md](p248-mesh-smooth.md)（M2 减面/平滑/重建）、
> [p179-mesh-document.md](p179-mesh-document.md)（网格文档层）、
> [p180-solid-mesh-api.md](p180-solid-mesh-api.md)（HTTP 路由）、
> [roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5/M7。
> 验收：`docs/ui-mockups/real/p250-acceptance.mjs`（76/76，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）；回归 p248 68/68、p246 64/64、
> p240 69/69、p235 81/81。

## 1. 范围

在 M1（Weld/清理/补洞/边界）与 M2（减面/平滑/重建）之上补齐 Rhino 式网格
**组合与切割**命令：

| 命令 | 语义 | 内核 |
|---|---|---|
| `mesh.boolean` | 实体布尔 union / difference / intersection；输入对象保留 | `boolean`（manifold-3d） |
| `mesh.split` | 按工作平面（+offset）切成两份；`cap` 可封口 | `split`（纯函数） |
| `mesh.trim` | 按工作平面保留一侧，或按选中**闭合多段线**保留内/外 | `trim`（平面纯函数 / 边界实体布尔） |
| `mesh.join` | 选中 ≥2 个网格，焊接重合顶点后合成 1 个；输入被替换 | `join`（纯函数） |
| `mesh.extractedges` | 提边界环/折痕特征线并创建多段线对象 | `extractEdges`（只读） |

五条命令统一走 dock **预览 → 应用 / 取消**（布尔/切割/修剪/合并），
`mesh.extractedges` 是只读提取 + 一次 `createBatch`（一条 undo）。参数用动词
选项，`?mesh.boolean` / `?mesh.split` / `?mesh.trim` / `?mesh.join` /
`?mesh.extractedges` 给出全部选项。

```
mesh.boolean union          # 预览并集（输入保留）
mesh.boolean apply          # 只创建结果对象（一条 undo）
mesh.split offset 0.5       # 在工作平面 +0.5 m 处切
mesh.split cap on           # 记住上一次 offset，切口封口
mesh.trim offset 0.5        # 保留正向侧
mesh.trim boundary          # 选中网格 + 闭合多段线：保留边界内部
mesh.trim outside           # 保留边界外部
mesh.join tolerance 0.01    # 焊接 1 cm 内的重合顶点
mesh.extractedges boundary feature angle 30
```

功能区的原「网格布尔…」对话框**保留**：表单一次提交即写文档，与命令行共用
同一会话端点与同一套校验口径，不是两套实现。

## 2. 内核（`bio-mesh` / `bio-mesh-manifold`）

### 2.1 水密检查

`checkWatertight(mesh)` 是 M3 的统一验收口径：**每条边恰好 2 个面、朝向一致、
没有边界边/非流形边**。`MeshInfo.manifold` 只表示流形（允许边界）；水密更严，
单独用 `MeshWatertightCheck` 报告：

```ts
{ manifold, boundaryEdges, nonManifoldEdges, watertight }
```

布尔/合并/边界修剪处于闭合实体时 `watertight=true`；平面切割/修剪默认不封口，
如实报 `false` 与边界边数——**不把「切开了」说成「坏了」**。

### 2.2 平面切割（`splitMeshByPlane`）

三角形按有符号距离 \(d = (p - origin)·normal\) 分类，跨平面的三角形被裁成
三角形+四边形（扇形三角化），两侧各自生成新 `MeshData`：

- 分类容差按输入包围盒对角线 `1e-9` 缩放，不假设模型尺度；
- **完全贴合平面**的三角形只归正侧（两侧都放会变成重复面/非流形）；
- 切点按**无向边键**缓存，两侧拿到完全相同的坐标，避免切缝两侧错位；
- 输入不要求闭合流形：开放面片/壳也能切；
- `cap:true` 只给「所有顶点都落在切割平面上」的边界环补中心扇形盖，**不碰
  输入本来就有的洞**；
- 平面正好贴着一侧（一侧为空）时客户端明确拒绝并提示调整 offset，不把原对象
  换成一个壳。

统计 `MeshSplitStats`：输入/两侧三角数、两侧来源三角数、切口边数、切点数、
封口环数、两侧水密检查。

### 2.3 修剪（`trim`）

- **平面模式**复用 `trimMeshByPlane`（与切割同一套切法），`keepSide` 决定保留
  法线正向/反向；`removedTriangles` 只数**完全**落在被丢弃一侧的输入三角形
  （直接 `输入 − 输出` 会因为切割让保留侧变多而得到负数）。
- **边界模式**把闭合折线拉伸成棱柱切割体（`buildBoundaryCutter`：
  Newell 法向 → 最佳拟合平面 2D 化 → 耳切三角化两端盖 → 侧面四边形，
  拉伸高度取目标网格对角线 ×4），再走 manifold 实体布尔：`keepInside` 取交集、
  否则取差集。因此边界模式要求**输入与切割体都是闭合流形**，开口网格报
  `mesh-not-manifold`。
- 非平面折线会投影到最佳拟合平面，`planarityError` 返回实际偏离（不静默）。

### 2.4 合并（`joinMeshes`）

Join 不是布尔：只把多个网格的顶点/三角拼进一个对象，并按 `tolerance`
（缺省 0 = 只合并完全重合点）焊接。**不删除输入面、不做 union、不做自交检查**：

- 两个分离的闭合立方体 join 后仍水密（每条边 2 面），体积相加；
- 两个共享一个面的立方体 join 会暴露共享面为被 4 个三角形使用的边，
  统计里 `watertight=false`、`nonManifoldEdges≥4`，不假装成功。

### 2.5 边线提取（`extractEdgeLines`）

- **边界线**：只被 1 个三角形使用的边，串成闭合环/开放链；
- **特征线**：恰好 2 个面、两个面法向夹角 > `angleDeg`（缺省 30°，与 Unweld
  同口径）的边；
- 输出**世界坐标折线**（首尾相接时 `closed:true`，不重复尾点）。折痕图在岔路
  处断开成多条开放链，不硬凑一条自交折线。

### 2.6 SPI 变化

```ts
boolean(op, a, b): Promise<MeshBooleanResult>   // 原 Promise<MeshInfo>，补 stats
split(id, plane, options?): Promise<MeshSplitResult>      // 两个新 id
trim(id, options): Promise<MeshTrimResult>                // 平面/边界
join(ids, options?): Promise<MeshJoinResult>              // ≥2 个输入
extractEdges(id, options?): Promise<MeshEdgeExtraction>   // 只读
```

所有产新网格的操作仍然「输入保留、调用方自己 dispose」；平面切割/修剪/合并是
纯函数，边界修剪才触 wasm。

## 3. HTTP（`/api/mesh/*`）

```
POST /api/mesh/boolean       {op, a, b}                       → {info, stats}
POST /api/mesh/split         {meshId, plane, cap?, tolerance?} → {positive, negative, stats}
POST /api/mesh/trim          {meshId, mode:'plane'|'boundary',
                              plane, keepSide?, cap?, tolerance? |
                              boundary:{points, closed:true}, keepInside?} → {info, stats}
POST /api/mesh/join          {meshIds:[≥2], tolerance?}       → {info, stats}
POST /api/mesh/extract-edges {meshId, boundary?, feature?, angleDeg?} → {edges}
```

校验分工与 M1/M2 相同：HTTP 边界先判形状/范围（plane 零法线、重复 meshId、
两种 trim 模式互斥、closed:true），坏请求零 wasm 装载；内核纯函数再判一次。

## 4. 客户端

- **会话**（`geo-mesh-session.js`）：`pendingEdit` 升级为 `parts[]`（切割两份、
  布尔/修剪/合并各一份）。预览不写文档；`applyEdit` 按 op 分派：
  - 布尔：一条 `create`；
  - 切割：`create` 两份 + `delete` 原对象（一条 undo）；
  - 合并：`create` 一份 + `delete` 全部输入（一条 undo）；
  - 修剪：`update` 原对象（对象 id/图层/名称保留）。
  每条脚本事务都只占**一条 undo**；预览后任一输入几何变化会清空 pending，
  `applyEdit` 拒绝覆盖新几何。
- **命令**：`geo-commandoptions` 新增 `mesh.boolean/split/trim/join/extractedges`
  五族（含 short alias）；`index.js` 的预览/应用/取消复用 M1/M2 通道。
  切割/修剪记住上一次 offset，`mesh.split cap on` 不会跳回 offset 0。
- **面板**：网格统计新增**水密**一行（客户端拓扑判断闭合 + 朝向一致）；布尔/
  边界修剪/封口修剪显示「是」，平面切开/开口面片显示「否」。

## 5. 实测（p250 76/76）

- 夹具：2 个错位立方体（布尔）、独立立方体（切割/修剪/合并）、闭合矩形多段线
  （边界修剪）、2×2 开口平面（边线）+ 一条直线（回归）。
- API：布尔 union 1.5 m³ 且水密；`split cap` 两半各 0.5 m³ 且水密；平面/边界
  修剪各 0.5 m³；合并 2 m³；立方体 12 条特征边。
- 命令行：`?mesh.*` 五族帮助；布尔预览 dock 文本/5 个选项、视口半透明预览、
  预览 undo 深度不变；apply 后输入保留、结果 1.5 m³、面板「水密 是」、一条 undo。
- 切割：预览 `partCount=2`、切口边 8、视口两份半透明；apply 创建 2 个新对象、
  删除原对象、包围盒 z 边界 0/0.5 与 0.5/1，一条 undo；`cap on` 两半都水密
  （22+22 三角、封 2 环）。
- 修剪：平面 `12 → 14` 三角、丢弃 2、边界边 8、不水密；apply 后 z 从 0.5 起、
  面板水密「否」、一条 undo；`cap on` 水密、封 1 环。边界模式（网格 + 闭合矩形）
  得 0.5 m³ 水密半块、x 最大 12.5、面板水密「是」、一条 undo。
- 合并：2 个网格 → 24 三角、水密；apply 创建 1 个新对象并删除 2 个输入，
  体积 2 m³，一条 undo 恢复两个输入。
- 边线：开口平面提取 1 条闭合多段线，一条 undo。
- 失败保留：`mesh.split offset abc` 客户端拒绝、同对象布尔
  `mesh-invalid-parameter`、无闭合边界按边界修剪被拒绝；undo 深度不变、无 pending。
  Esc 取消切割预览后原网格仍在。
- 控制台：0 pageerror / 0 非预期 console error / 0 原生 dialog。

## 6. 限制

- 平面切割是**三角网格离散切割**：切口边数取决于三角化（立方体侧面 8 条切边，
  不是 4），封口是中心扇形，非平面/凹边界环可能产生重叠三角形；大洞仍建议重网格。
- 边界修剪只接受**一条闭合折线**，非平面折线会投影到最佳拟合平面并回报偏离；
  自交/共线/去重后不足 3 点显式拒绝。要求输入与切割体都是闭合流形（实体布尔前提）。
- `join` 不做 union：共享面/重叠体会变成非流形或内部重复面，统计如实报告；
  需要实体合并请用 `mesh.boolean union`。
- 切割/修剪默认不封口（与 Rhino MeshSplit/MeshTrim 一致）；要水密实体必须
  `cap on`（平面模式）或直接用边界模式。
- 边线提取的特征判定只看二面角，UV 缝/材质分界不参与；提取结果是多段线对象，
  不是 B-Rep 边。
- 预览同一时刻只保留一个；切换对象/文档几何变化会清空未应用的预览。

## 7. 提交

1. `feat(mesh)：M3 平面切割/修剪/合并/边线纯函数与 manifold 内核（P250）`（内核 + 测试）
2. `feat(mesh-api)：/api/mesh 新增 split/trim/join/extract-edges 与布尔水密统计（P250）`（HTTP + 测试）
3. `feat(cad3d)：mesh.boolean/split/trim/join/extractedges 命令与 dock 预览、水密面板（P250）`（客户端 + 验收 + 文档）
