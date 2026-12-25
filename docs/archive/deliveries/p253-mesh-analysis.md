# P253 网格 M5：只读分析 / 显示

> 状态：**完成（M5 分析/显示）**
> 关联：[p246-mesh-weld.md](p246-mesh-weld.md)（M1 编辑）、
> [p248-mesh-smooth.md](p248-mesh-smooth.md)（M2 减面/平滑/重建）、
> [p250-mesh-boolean.md](p250-mesh-boolean.md)（M3 布尔/切割/修剪）、
> [p188-analysis.md](p188-analysis.md)（M7 剖切/斑马线/显示模式）、
> [p179-mesh-document.md](p179-mesh-document.md)（网格文档层）、
> [p180-solid-mesh-api.md](p180-solid-mesh-api.md)（HTTP 路由）、
> [roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5/M7。
> 验收：`docs/ui-mockups/real/p253-acceptance.mjs`（57/57，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）；回归 p250 76/76、p248 68/68、
> p246 64/64、p240 69/69、p235 81/81。

## 1. 范围

在 M1（Weld/清理/补洞/边界）、M2（减面/平滑/重建）、M3（布尔/切割/修剪）之后
补齐 Rhino 式网格**只读分析 + 显示开关**：

| 命令 | 语义 | 内核 |
|---|---|---|
| `mesh.curvature gaussian\|mean` | 高斯/平均曲率着色（离散近似） | `analyzeMeshCurvature` |
| `mesh.draft [x\|y\|z\|±…]` | 拔模角着色（倒扣/竖直/水平 + 逐面值） | `analyzeMeshDraft` |
| `mesh.analysis edges\|boundary\|nonmanifold` | 边界边/非流形边高亮 | `analyzeMeshEdges` |
| `mesh.stats run\|inertia on\|off` | 体积/面积/质心/惯性矩 | `computeMeshStatistics` |
| `mesh.display normals\|backface\|wireframe\|smooth on\|off` | 网格显示开关 | 客户端材质/覆盖层 |

三条硬约束：

1. **只读**：分析不产生新 `meshId`、不写文档、不占 undo；切换显示也不写文档。
2. **可开关的预览**：分析结果画在独立覆盖层上，`off` / Esc 关闭；文档/选择
   重建覆盖层时自动清空（不把过期几何的画面对上新对象），再次运行命令即恢复。
3. **口径唯一**：数字来自 `bio-mesh` 纯函数，面板、命令、HTTP 与验收脚本读到
   同一份结果；客户端不再写第二套曲率/惯性矩公式。

```
mesh.curvature                 # 高斯曲率着色（默认）
mesh.curvature mean            # 平均曲率着色
mesh.curvature off             # 只关显示，文档/面板缓存不变
mesh.draft x                   # 按 +X 拉拔方向算拔模角
mesh.stats run                 # 体积/面积/质心/惯性矩（面板 + dock 摘要）
mesh.stats inertia off         # 不算惯性矩（更快）
mesh.analysis edges            # 同时高亮边界边与非流形边
mesh.analysis nonmanifold      # 只看非流形边
mesh.display normals on        # 顶点法向线（当前选中网格）
mesh.display wireframe on      # 网格线框
mesh.display smooth off        # 平面着色
```

`?mesh.curvature` / `?mesh.draft` / `?mesh.stats` / `?mesh.analysis` /
`?mesh.display` 给出用法与全部选项；功能区「网格 → 查看」组新增 5 个按钮；
属性面板的「曲率 / 拔模角 / 边分析 / 网格统计」四行是**面板入口**（点击即跑
同一函数）；dock 提示行给出可点击的切换项。三条入口共用同一个会话方法。

## 2. 内核（`bio-mesh/src/analysis.ts`）

### 2.1 曲率（高斯 / 平均，离散近似）

- **高斯曲率**：角亏 `K_v = (fullAngle − Σθ_v) / A_mixed`；内部顶点
  `fullAngle = 2π`，边界顶点用 `π`；`A_mixed` 取相邻三角形面积的三分之一之和
  （Barycentric 重心面积，不是 Voronoi 面积）。
- **平均曲率**：余切 Laplace–Beltrami `Δp = 1/(2A) Σ w_ij (p_j − p_i)`，
  `H = −(Δp · n)/2`（n 为面积加权顶点法向，外向球面为正）。边界顶点缺少半邻域，
  余切权重不可靠：值记 0、统计排除，并上报 `boundaryVertices`。
- 输出逐顶点 `values`（Float32Array）+ min/max/mean + 角亏总和。闭合可定向网格
  的总角亏恒为 `4π(1−genus)`——验收用这个**与三角化无关的不变量**钉住公式。

数值实测（16×8 UV 球，r=1）：总角亏 `12.566371 = 4π`，高斯均值 `1.0385`，
平均曲率均值 `1.0074`；立方体总角亏同样 `4π`。

### 2.2 拔模角

- 逐三角面：`draft = asin(clamp(n·d))`（度），`n` 是三角面单位法向（随绕向），
  `d` 是归一化拉拔方向。
- 符号口径：竖直面（法向 ⟂ 拉拔方向）`0°`，同向水平面 `+90°`，背向 `−90°`；
  **负值 = 倒扣**。容差缺省 0.5°：`|角| ≤ 容差` 记竖直面、`|角| ≥ 90−容差`
  记水平面；`undercutFaces` 统计 `角 < 0`。
- 输出逐面 `values`、min/max/mean、倒扣/竖直/水平计数、退化面数。
  实测 +Z 拉拔单位立方体：竖直 8、水平 4、倒扣 2，范围 −90..90。

### 2.3 网格统计（体积 / 面积 / 质心 / 惯性矩）

- 计数/面积/有向体积/包围盒复用 `geometry.ts` 同口径函数；`edgeCount` 不计自环，
  与客户端 `buildMeshTopology` 一致。
- **面积质心**恒有定义（面积为 0 时为 null）；**体积质心与惯性矩**用四面体分解：
  以包围盒中心为参考点，累加带符号体积、一阶矩与二阶矩，再平移到质心；
  密度取 1（质量 = |有向体积|）。单位 kg·m²。
- 惯性矩张量 `I = trace(S_c)·E − S_c`（`S_c` 为绕质心的二阶矩），非对角分量
  `xy/xz/yz` 按惯性积惯例取负。朝内网格累计量整体变号，用 `sign` 还原为正。
- 只有 `watertight=true` 时结果代表实体；非闭合网格照算但在 `warnings` 明说
  「有向积分，不代表实体」，不把 0 或估计值伪装成实体性质。
  实测单位立方体：体积 1、面积 6、质心 (0.5,0.5,0.5)、绕质心
  `Ixx=Iyy=Izz=1/6`；平移到 (10,20,30) 后惯性矩不变（平行轴定理生效）。

### 2.4 边界 / 非流形边

`analyzeMeshEdges` 与 `countBoundaryEdges` / `countNonManifoldEdges` 同口径：
只被 1 个三角形使用 = 边界边；被 3 个及以上使用（或自环）= 非流形边。
`includeSegments:true` 时额外返回世界坐标线段，供视口直接画。
实测开口平面 8 条边界边、非流形扇 1 条非流形边。

### 2.5 不新增内核 SPI 的理由

分析是**纯几何数学**：HTTP 层先 `readMesh(meshId)` 取回几何，再调 `bio-mesh`
纯函数。不动 `MeshKernel` 接口、不产生新网格 id、不需要 manifold wasm 参与计算；
假内核（测试）同样能走通这条路径。这与 `bio-mesh` 文档里「纯函数可在 HTTP 层
独立复核内核数字」的定位一致。

## 3. HTTP（`/api/mesh/analyze`）

```
POST /api/mesh/analyze { meshId, kind:'curvature',
                        curvature?:'gaussian'|'mean' }        → {analysis}
POST /api/mesh/analyze { meshId, kind:'draft',
                        direction?:[x,y,z], toleranceDeg? }   → {analysis}
POST /api/mesh/analyze { meshId, kind:'statistics',
                        includeInertia?:boolean }             → {analysis}
POST /api/mesh/analyze { meshId, kind:'edges',
                        includeSegments?:boolean }            → {analysis}
```

- `analysis.kind` 与请求 kind 一致；`curvature` 额外带 `curvature:'gaussian'|'mean'`。
- `values` 是**普通数字数组**（`Float32Array` 显式转数组，避免 JSON 序列化成
  `{"0":…}` 对象）。
- 校验分工与 M1/M2/M3 相同：HTTP 边界先判 kind/curvature/direction/tolerance/
  布尔开关与未知 meshId（坏请求零 wasm 分析），纯函数再判一次参数（服务非 HTTP
  调用方），两处口径一致。
- **只读**：路由只调 `readMesh`；测试用 measure 前后不变证明没有副作用。

## 4. 客户端

- **会话**（`geo-mesh-session.js`）：新增 `analyzeObject(objectId, request)`。
  参数在**零请求**时先拒绝（未知 kind、非法曲率、零方向、容差越界、布尔开关
  类型），请求成功后把规范化结果缓存进记录 `analysis`，面板经
  `getInfo(id).analysis` 读取；结果不进 `pendingEdit`、不触发文档 update。
- **视口**（`geo-viewport.js`）：新增独立 `bio-geo-mesh-analysis` Group（只画
  不拾取，不随文档 `rebuild` 混入 root）：
  - 曲率：逐顶点色带（蓝→青→绿→黄→红，按 min..max 线性映射）；
  - 拔模角：逐三角面着色（红=倒扣、橙=0..3° 拔模不足、绿=≥3°）；
  - 边界/非流形：同一 LineSegments 顶点色（黄=边界、红=非流形），可分开展示；
  - 法向：顶点法向短线，长度取包围盒对角线 4%。
  显示开关：`setMeshDisplayOptions` 只刷新网格面材质（背面=DoubleSide/FrontSide、
  线框、`flatShading`），不碰点/线/曲面材质；法向覆盖层作用于当前选中网格。
- **命令**：`geo-commandoptions` 新增 5 族；`index.js` 复用「选中唯一网格」的
  目标规则，全部走 `meshSession.analyzeObject`，提示行/通知/面板缓存共用一份
  摘要格式；Esc 关闭分析覆盖层（零写入）。
- **面板**：网格属性区新增「曲率 / 拔模角 / 边分析 / 网格统计」四行（可点击 =
  分析入口），统计后追加「质心 / 惯性矩（密度 1） / 统计提示」只读行。
- **修正（顺带）**：`addMesh` 原来先 `computeVertexNormals()` 再 `setIndex()`，
  非索引几何上 8 顶点立方体只有前 6 个顶点拿到正确法向（法向覆盖层只画出 6 条
  线暴露了它）。现已改为**先 setIndex 再算面积加权顶点法向**，法向覆盖层 8/8。

## 5. 实测（p253 57/57）

- 夹具：1 m 立方体、2×2 开口平面、非流形扇（3 三角共用 1 边）、16×8 UV 球
  （114 顶点 / 224 三角）。
- API：球面总角亏 `4π`、高斯均值 `1.0385`、平均曲率均值 `1.0074`；立方体
  +Z 拔模竖直 8/水平 4/倒扣 2；体积 1、面积 6、质心 0.5、`Ixx=1/6`；开口
  平面边界边 8；非流形扇非流形边 1 + 线段 6 个数；`includeInertia:false` 惯性矩
  null；未知 kind/零方向 400 + 精确 field；未知 meshId 404；连跑两次 measure 不变。
- 命令：`?mesh.curvature` / `?mesh.display` 帮助；球面曲率覆盖层
  `vertexValueCount=114`、min/max 有区间；dock 摘要含「离散近似」；undo 深度
  不变、对象数不变、网格字节不变。
- 拔模：+X 覆盖层 `direction=[1,0,0]`、12 个面值；dock「倒扣 2 / 竖直 8」；
  切 +Z 后水平 4。
- 统计：dock 含体积/质心/惯性矩；面板四行数字（1.000 m³ / 0.500 / 0.1667）。
- 边：非流形扇覆盖层 `nonManifoldEdges=1`、线段 7 段；平面边界 8；`off` 关闭。
- 显示开关：法向 8 条线进渲染层；线框 `wireframeMaterialCount≥1`；平面着色
  `flatShadingCount≥1` 且可还原 0；背面关 `doubleSideCount=0`、开恢复。
- 面板入口：点击「曲率」行 → 覆盖层显示、objectId 正确。
- Esc：关闭覆盖层、undo 深度仍 0。
- 控制台：0 pageerror / 0 非预期 console error / 0 原生 dialog。

## 6. 限制与未做（如实报告）

### 6.1 近似

- 曲率是**离散近似**：重心面积、角亏、均匀/余切权重在粗网格上单顶点偏差可以
  很大（凸球面单点值 0.80..1.06，而解析值 1.0）；只有积分量（总角亏 = 4π）与
  均值可信。平均曲率在钝角三角形上余切权重为负（这是 Laplace–Beltrami 的正常
  现象），没有额外钳制，边界顶点值记 0。
- 拔模角按**三角面**计算，不是 B-Rep 连续曲面的解析拔模角；粗三角化会让角度
  分布「台阶化」。容差只用于分类竖直/水平，不改变角度本身。
- 体积/面积/质心/惯性矩是三角网格离散积分；惯性矩密度固定 1、参考实体是
  **四面体分解**结果，非闭合/非流形网格的数字只具有向积分意义（有 warning）。
- 客户端颜色映射是**显示约定**（曲率 min..max 线性、拔模 0/3° 阈值），不是
  分析数字本身；不同网格之间颜色不可直接比较（各自归一化）。

### 6.2 未做

- **碰撞/间隙分析未实现**（任务里为可选项）。要做「两网格最小间隙/碰撞」需要
  三角形 BVH + 精确三角形对距离/相交测试（或引入第三方库），并定义容差、
  穿透深度与报告口径；当前没有可复核的数字口径，所以没有注册命令、没有用
  AABB 距离冒充精确间隙。需要时按「BVH + 三角对距离 + 验收夹具」单独立项。
- 曲率/拔模**不做颜色图例（legend）与阈值自定义**；面板只给 min/max/mean。
- 分析结果**不持久化**（换文档/重新加载后清空），也不进历史/撤销；需要复现时
  用同一命令再跑一次。
- 显示开关是**会话级**：线框/背面/平滑作用于全部文档网格面，法向只作用于当前
  选中网格；不写文档、不随保存恢复（与 P188 的显示模式同一取舍）。
- 分析覆盖层在文档/选择 `rebuild` 时清空（不自动重算）；命令层再次运行即恢复。
- 法向覆盖层在重建后回到「关」（依赖具体网格几何）；线框/背面/平滑是材质级
  开关，重建后由新材质继承。
- 不做四边面/SubD：内核契约 `MeshData` 只有三角形（与 M2 的结论一致）。

## 7. 提交

1. `feat(mesh)：M5 只读分析纯函数（曲率/拔模/统计/惯性矩/边）与测试（P253）`
2. `feat(mesh-api)：/api/mesh/analyze 只读分析路由与契约测试（P253）`
3. `feat(cad3d)：mesh.curvature/draft/stats/analysis/display 命令、覆盖层与面板入口（P253）`
