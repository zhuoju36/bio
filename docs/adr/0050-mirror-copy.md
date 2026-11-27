# ADR-0050 镜像复制——反射只作用于副本、手性后处理、实体拒绝与非对称截面 warning

- 状态：**accepted（P7.11 范围，2026-11-27）**
- 关联：[ADR-0016](0016-llm-as-caller.md)（LLM 是一等调用方）、
  [ADR-0017](0017-struct-core-and-specializations.md)（三层数据 / 实体 id / inputHash 过期）、
  [ADR-0021](0021-sign-conventions.md)（局部轴与符号约定）、
  [ADR-0028](0028-member-dimension-terminology.md)（构件按维度命名：frame / surface / solid）、
  [ADR-0035](0035-generic-explicit-groups.md)（通用显式编组）、
  [ADR-0043](0043-geometry-move-tools-and-struct-prompt.md)（P7.5 几何移动）、
  [ADR-0047](0047-geometry-transform-tools.md)（P7.9 三维变换 / 矩阵 / 节点簇 / 预检）、
  [ADR-0048](0048-copy-and-array.md)（P7.10 clone 核心 / 支座荷载编组策略）
- 设计：[docs/architecture/geometry-transform-design.md](../architecture/geometry-transform-design.md) §10 / §12
- 交付：`packages/bio-struct-model`（`mirrorCopySelection` / `previewMirrorCopy`）、
  `examples/bio-demo-web`（`POST /api/struct/mirror-copy`、`struct.mirror_copy`、数据源桥接）、
  `packages/bio-plugin-struct-workbench/client`（镜像复制对话框 + 功能区命令 + i18n）、
  `docs/ui-mockups/real/p133-acceptance.mjs`（真机验收）

## 背景

用户明确裁决（2026-11-27）：**不做原地镜像变换**。原地反射会同时改几何与手性
（frame 的 i→j、surface 的角点序、solid 的 Jacobian），失败会破坏原模型；而工程上
更常见的需求是"复制一份镜像的模型"。因此镜像只作为**复制方式**：原件逐位不动，
生成反射副本；失败整条回滚。

P7.10 已经给了 clone 核心（`planCopy`：目标展开、id 分配、附属对象、预检、一条命令
一步撤销）与三种刚体变换（平移 / 旋转）。P7.11 在这条链上叠加**反射**：

- 反射矩阵 `R = I − 2·n·nᵀ`（`n` 单位化、平面过 `point`）；坐标与全局向量都适用；
- 反射行列式 −1，会翻转手性；手性处理**只作用于副本**；
- 与复制 / 阵列共用 `planCopy`：镜像只提供"反射映射 + 换端"，不复制一套 clone 逻辑。

## 决策

### D1 反射矩阵与平面口径

`mirrorCopySelection({ targets: { memberIds?, linkIds? }, plane: { point, normal }, options? })`：

- 平面 `{ x | (x − point)·n = 0 }`；`normal` 任意**非零**有限向量，内部归一化。
  X=0 / Y=0 / Z=0 的快捷写法是 `point [0,0,0]` + `normal [1,0,0] / [0,1,0] / [0,0,1]`；
- 坐标：`p' = p − 2·((p − point)·n)·n`；全局向量（端部刚臂偏移）：`v' = v − 2·(v·n)·n`；
- 轴对齐平面的反射是精确符号翻转（`-0` 归成 `+0`）；任意法向按上述公式；
- `targets` / `options` 与 `CloneCommand` **同一份语义**：只接受显式 id（没有
  `all`），`copySupports` / `copyLoads` 缺省 true、`addToGroups` 缺省 false；刚性连接
  照旧拒绝（MPC 复制不在范围）。
- 零法向 / 非有限 point / 非有限 normal 一律可操作拒绝（消息给出 X=0 等写法）。

### D2 手性处理：只作用于副本

| 构件种类 | 处理 | 理由 |
|---|---|---|
| `frame` | **交换 i/j**（`points` 反序、`releases` / `offsets` / `plasticHinge` 换端、`taper` 桩号反序、`beta` 保持） | 反射后保持右手局部系；端部语义（释放 / 偏心 / 铰）属于"物理端"，必须跟着换端 |
| `surface` | **反转角点顺序**（以原 `points[0]` 的镜像为起点） | 保持右手系与法向（否则面压方向反）；四角面的两个对角锚点位置不变 |
| `solid` | **显式拒绝** | 反射让单元 Jacobian 变负；femrs 装配取绝对值、不报错，结果不可解释 |

## D2a frame：i/j 交换的精确规则

- `points`：原 `[p_i, p_j]` → 副本 `[R(p_j), R(p_i)]`（副本的 i 端是原件 j 端的镜像）；
- `releases`：`i` 端释放 → 副本 `j` 端；`j` → `i`（端部释放是物理端语义）；
- `offsets`：先对向量做反射（全局向量），再换端：
  `offsets.i' = R(offsets.j)`、`offsets.j' = R(offsets.i)`；
- `plasticHinge`：`i` ↔ `j` 换端（容量是端部属性）；
- `taper`：桩号反序 `at' = 1 − at`、截面列表同步反序。不反序会让"根部 600、端部 400"
  的梁镜像后在同一物理端变成 400——副本看起来正常、截面分布整个反了；
- `segments` 不变（只是沿杆长的份数）；
- `beta` **保持不变**：beta 是"截面相对杆件局部基的安装角"，不是几何；镜像复制是
  **复制方式**，不镜像截面定义本身。对双对称截面（rect / circle / ring / box / 等翼缘 h），
  这与"精确镜像截面方位"在物理上等价；对非双对称截面见 D4 的 warning。

> 为什么不用"精确镜像截面方位"改写 beta：对垂直杆件 / 非竖直平面，精确镜像会让副本
> 的 `beta` 变成 `β + π` 之类的值——数值上等价于原方位、却会触发 `beta ≠ 0` 的
> 非线性 / 塑性铰互斥校验，把一个本来合法的模型挡在求解之外；而它带来的"更精确"
> 只对非双对称截面有意义，而那种情形本来就无法用引用原截面表达（D4）。保留 beta
> 是口径最简、可预测、且不让合法模型无故失败的选择。

## D2b surface：反转角点序与锚点连续性

- 原角点环 `[c0, c1, c2, c3]`（沿周边顺序）反射后仍是环，但绕向翻成反向；
  **反转**它以恢复右手系与法向：`normal' = R(normal)`；
- 起点选在**原 `points[0]` 的镜像**：`corners' = [R(c0), R(c_last), …, R(c1)]`；
  这样 `points'[0] = R(c0)`、`points'[2]` 仍是原对角角点的镜像，四角面的支座 /
  节点荷载继续锚在**同一物理端点**上；
- 三角面（3 角点）：`corners' = [R(c0), R(c2), R(c1)]`，`points' = [R(c0), R(c1)]`——
  原 `j` 端（`R(c2)`）不再是端点。锚在该端的支座 / 节点荷载 / 强制位移**跳过并计数**
  （`skippedSupports` / `skippedLoads`，warning 说明"镜像换端后找不到对应端点"），
  不把支座钉到错误的角点上。

## D2c solid：显式拒绝（v1 不支持的边界）

"实体镜像复制"在本轮明确不做：反射的 3×3 块行列式为 −1，hex8 / tet4 的 Jacobian
会变负；femrs 对 Jacobian 取绝对值装配，不会报错，但结果不可解释。拒绝必须是
**计划阶段**（分配 id 之前）显式失败，消息说明原因与替代路径（改用复制 / 把体块拆成
框架 / 面），文档与撤销栈都不变。

## D3 支座 / 荷载 / 编组 / 连接：与 clone 一致，额外处理"换端"

- 支座只复制 `member-end` 且目标构件在副本集合内的；端部按 D2a / D2b 的映射换端，
  映射不出来时跳过并计数；
- 荷载条目复制到**同一荷载样式**（`pattern` 引用不变）：线 / 面 / 温度 / 应变 /
  实体面压力的 `member` 重映射；**节点 / 强制位移荷载的 `end` 也跟着换端**（i ↔ j）；
- `copySupports` / `copyLoads` 缺省 true、`addToGroups` 缺省 false（与 ADR-0048 同一裁决）；
- 连接只有两端都落在副本几何内才复制（端点按反射坐标重定位）；单端跳过并计数；
- 荷载的**方向分量与温度梯度不取反**：镜像复制是"复制条目"，全局方向荷载的方向语义
  与旋转复制一致（旋转模型不等于旋转荷载方向）。要镜像荷载方向请显式改条目。

## D4 非双对称截面：显式 warning，不静默假装镜像正确

判定标准是**双对称**（沿两条截面主轴都对称）：只有 `rect` / `circle` / `ring` /
`box` 与**等翼缘** `h` 可以直接引用原截面表达镜像副本。

`tee` / `channel`（单轴对称）、`angle` / `zed`（无对称轴）、`polygon` / `composite`
（任意轮廓 / 组合）以及**不等翼缘 h**、找不到截面定义的构件，一律：

- `counts.asymmetricMembers` 计数（按**副本构件数**；同一截面用在 3 根就是 3）；
- `warnings` 按**截面去重**列出名字，并明确说明"副本仍引用原截面、形状未被镜像"，
  建议为副本**新建一个镜像截面定义**再改引用；
- **不阻断写入**：截面引用与几何都是合法的，用户可能只想先得到几何副本；
- 不做"自动新建镜像截面"：截面定义是跨构件的共享资源，自动造名字 / 自动改引用会让
  "这个副本到底用了哪个截面"变得不可追溯；由用户显式决定（明确不做）。

## D5 计数口径

`MirrorCounts` = `CloneCounts` + `asymmetricMembers`：

- `members` / `links` / `supports` / `loads` / `groups`：**新建**的条数 / 关系数（与 clone 同）；
- `mergedNodes`：副本节点与复制前已有节点重合的不同坐标数。镜像平面上的构件会与原件
  重合——这不是错误（求解会把同坐标合并），但必须报出来；
- `skipped` = `skippedLinks + skippedSupports + skippedLoads`（候选但无法安全复制的条目）；
- `asymmetricMembers`：截面非双对称的副本构件数（warning，不阻断）。

## D6 复用 clone 核心（`planCopy`）

镜像复制**不复制一套 clone 逻辑**：`planCopy(document, sources, [undefined], 1, chirality)`
只把映射换成 `reflectionMapper`，并在 `copyMember` 里做换端 / 角点序后处理：

- id 分配、名称后缀、支座 / 荷载 / 编组 / 连接策略、合并计数、预检、一条命令一步撤销
  全部与复制 / 阵列共用同一份实现；
- `previewMirrorCopy` 与 `mirrorCopySelection` 共用 `planMirror`（同源计数 / warning /
  blocked）；
- 写前只拦**本次新引入**的 error（与 ADR-0048 §D6 同口径）：坏文档里既有的 error
  不会让镜像莫名失败；失败整条回滚，文档与撤销栈都不变。

## D7 HTTP / UI / AI

- `POST /api/struct/mirror-copy`：请求 `{ targets, plane, options?, dryRun? }`；
  成功 `{ ok, action:'mirror-copy', counts, warnings, issues }`；`dryRun:true` 只算预览
  （不写文档、不占撤销步、锁定 / 求解期间也可用）；真正写入锁定态 **422**、
  求解中拒绝；内容级失败（零法向 / 实体内镜像 / 未知 id / 新引入 error）400 + issues；
- UI：建模页「变换」组「镜像复制…」——平面选择（X=0 / Y=0 / Z=0 / 自定义 point+normal）、
  复制支座 / 荷载 / 加入原编组三开关、影响预览（"将新建 N 构件；M 个非对称截面
  warning"）、应用 / 取消；空选 / 锁定 / 求解中禁用并说明；
- AI：`struct.mirror_copy`（memberIds / plane / options）——描述里写清"复制方式、
  原件不动、手性规则、实体拒绝、非对称 warning"；与 HTTP、UI 共用同一份校验与消息。

## 被否方案

| 方案 | 为何不做 |
|---|---|
| **原地镜像变换**（反射改写文档） | 用户明确裁决不做；失败会破坏原模型，工程需求也远少于"复制一份镜像模型" |
| **实体（solid）镜像复制** | Jacobian 变负；内核取绝对值不报错 → 结果不可解释。v1 显式拒绝，等有负体积检测 / 顶点重排能力再谈 |
| **自动新建镜像截面** | 截面定义跨构件共享；自动造名 / 自动改引用不可追溯。改为 warning 让用户显式决定 |
| **按 `β + π` 精确保留非对称截面的镜像方位** | 对双对称截面物理等价却会触发非线性 / 塑性铰的 `beta ≠ 0` 互斥；对非对称截面无论如何都不成立（D4） |
| **把镜像做成 `CloneTransform.kind = 'mirror'`** | 手性后处理不是几何映射的一部分（换端 / 角点序是构件语义）；混进刚体变换会让 clone / array 的路径也被迫处理"不该出现的反射" |
| **镜像复制时同步缩放 / Gizmo / 沿路径** | 明确不在本轮范围 |

## 后果

- 一处实现（`planCopy`）同时服务复制 / 阵列 / 镜像复制：三条命令的 id、附属对象、
  预检与撤销语义不会漂移；
- 手性规则集中在 `copyMember` / `assertMirrorableMember`，测试可直接断言"副本逐字段 =
  原件换端后的期望值"；
- 非双对称截面不会被静默当成正确镜像；用户必须显式建镜像截面——这是本轮接受的
  能力边界；
- 三处消费方（HTTP / UI / AI）共用 store 的同一份消息与计数；
- 遗留（明确不做）：原地镜像、实体镜像复制、镜像复制时自动建截面、缩放、Gizmo、
  沿路径阵列。实体镜像复制需要"负 Jacobian 检测 + 顶点重排"的明确设计，单独立项。
