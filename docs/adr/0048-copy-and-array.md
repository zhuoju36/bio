# ADR-0048 复制（clone 核心）与阵列、支座 / 荷载 / 编组策略、撤销与失败回滚

- 状态：**accepted（P7.10 范围，2026-11-27）**
- 关联：[ADR-0016](0016-llm-as-caller.md)（LLM 是一等调用方）、
  [ADR-0017](0017-struct-core-and-specializations.md)（三层数据 / 实体 id / inputHash 过期）、
  [ADR-0028](0028-member-dimension-terminology.md)（构件按维度命名）、
  [ADR-0035](0035-generic-explicit-groups.md)（通用显式编组：成员存在对象侧）、
  [ADR-0043](0043-geometry-move-tools-and-struct-prompt.md)（P7.5 几何移动）、
  [ADR-0047](0047-geometry-transform-tools.md)（P7.9 三维变换：矩阵 / 节点簇 / 预检同源）
- 设计：[docs/architecture/geometry-transform-design.md](../architecture/geometry-transform-design.md) §12
- 交付：`packages/bio-struct-model`（`cloneSelection` / `arraySelection` / 预览）、
  `examples/bio-demo-web`（`POST /api/struct/clone`、`POST /api/struct/array`、
  `struct.copy_members` / `struct.array_members`、数据源桥接）、
  `packages/bio-plugin-struct-workbench/client`（复制 / 阵列对话框 + 功能区命令 + i18n）、
  `docs/ui-mockups/real/p132-acceptance.mjs`（真机验收）

## 背景

P7.5 / P7.9 给了移动、旋转与节点移动，但**不能"再放一份相同的东西"**：

1. 用户最常见的建模动作之一是"这根梁再来三根"。用 `add_member` 逐根手抄，必须
   自己抄截面 / 材料 / beta / 释放 / 分段 / 面行为，任何一处漏抄都是"看起来对、
   算出来不同"的静默错误；而且逐根调用会写 N 步历史、中途失败留下半个模型。
2. 支座与荷载锚在**构件端**（ADR-0017 §七）。复制一根带支座的柱却得到一个没有
   支座的副本，用户几乎必然要手动补，补的时候还要重新找端点。
3. 设计文档 §12 已裁决：复制与阵列共用同一个 clone 核心；镜像复制（反射）是
   后续 P7.11；Gizmo / 缩放 / 沿路径阵列不做。

本 ADR 记录本轮**已实现**的复制 / 阵列表述与计数口径，供 UI、HTTP、AI 工具、
验收脚本共用——三处各算一份必然漂移。

## 决策

### D1 复制 = 新 id 副本，原件不动；共用一份计划函数

`cloneSelection({ targets, transform?, options? })`：

- `targets = { memberIds?, linkIds? }`，至少一个非空数组；**没有 `all`**：
  "复制整个模型"没有对应的用户动作，也不知道副本该放哪，一次复制必须有明确目标。
- 每个新实体都从文档级 `nextId` 高水位顺序发号（`allocateEntityId`，与
  `addMember` 同一个发号器，删除的编号不复用）；**原件逐位不变**（撤销后与调用前
  逐字段一致，包括 `nextId`）。
- 复制可附带一次性刚体变换 `transform`：`{kind:'translate', delta}` 或
  `{kind:'rotate', pivot?, axis?, angle}`（角度用度、轴任意非零向量、`pivot` 省略 =
  源几何包围盒中心）。**不做反射 / 缩放**：镜像会翻转手性（frame 交换 i/j、面角点
  反向），属于 P7.11 的"镜像复制"，本轮显式拒绝并指向后续任务。
- 载荷 / 阵列的判定由 `planCopy` 一份纯函数给出；`previewClone` / `previewArray`
  与写入**同源**（复用 P7.9 已证明必要的模式，ADR-0047 §D5）。

### D2 id 分配：构件 / 连接 / 支座走 `nextId`；荷载条目没有 id

- 构件、`DocumentLink`、`Support` 都有文档内唯一数字 id，全部经 `nextId` 分配。
- **荷载条目没有 id**：`LoadPattern.loads` 按数组下标寻址（契约如此，`Load` 联合里
  没有 `id`）。因此复制的荷载条目被**追加到同一荷载样式**末尾，`pattern` 引用不变、
  不新建样式；`LoadPattern.id` 也不消耗新号。任务书写"荷载条目分配新 id"是口误，
  以契约为准（在此显式记录，避免下游误以为存在荷载 id）。
- `nextId` 的检查与 `addMember` 共用 `#assertNextIdFresh`：计数器不新鲜时拒绝写入
  并提示应改到多少。

### D3 构件复制：字段全覆盖 + 名称后缀 + 手性保持

- 用 `...member` 展开再替换几何 / 名称 / id，**不手抄字段清单**：手抄清单每加一个
  构件字段就漏一次。复制覆盖 `kind`、`sectionId` / `materialId`、`beta`、端部刚臂
  `offsets`、`releases`、`segments`、`surface`、`taper` / `taperSegments`、
  `plasticHinge`、`groupIds`（见 D4）、`origin` 等全部字段。
- 几何（`points` / `corners` / `vertices`）逐点映射；旋转复制时 `offsets` 作为
  **全局向量**一起转（端面必须跟着构件转），平移复制不改向量。
- 名称：有名称的构件复制后加 `-副本`（阵列第 k 份 `-副本k`），与文档里已有名称
  **避让**再追加序号（`B1-副本2`…）；无名构件保持无名（不硬造名字）。名称只是
  显示与溯源，不参与计算，但两份同名构件在模型树里无法区分。
- 不做任何手性处理（复制即刚体变换，行列式恒 +1）。

### D4 支座 / 荷载 / 编组的策略（缺省值与跳过计数）

| 附属对象 | 缺省 | 语义 |
|---|---|---|
| 支座 `copySupports` | **true** | 只复制 `SupportTarget.kind === 'member-end'` 且目标构件在副本集合内的支座；目标构件端 i/j 不变，`member` 换成副本 id。锚点无法解析（畸形 `end` / 构件缺控制点）→ **跳过并计数**，不静默丢弃 |
| 荷载 `copyLoads` | **true** | 引用副本构件的荷载条目复制到**同一荷载样式**：节点 / 强制位移的 `member` 重映射、`end` 不变；线 / 面 / 温度 / 应变 / 实体面压力的 `member` 重映射。`pattern` 引用不变 |
| 编组 `addToGroups` | **false** | true 时副本保留原 `groupIds`（构件 + 连接），按"新增的构件—编组关系数"计数；缺省 false 的理由是编组是**用户显式定义的集合**（ADR-0035），复制几何不等于"也把副本算进这个组" |
| 连接 Link | 随 `targets.linkIds` | 只有**两端**都落在该份副本的构件几何上才复制（端点按副本几何重映射）；单端 → **跳过并计数** |
| 刚性连接 | 拒绝 | `targets.linkIds` 传入刚性连接 id 时显式失败并说明：MPC 复制要同时决定主从结点集合，不在本轮范围 |

计数口径（`CloneCounts`，写死在类型注释里）：

- `members` / `links` / `supports` / `loads` / `groups`：**新建**的条数 / 关系数；
- `mergedNodes`：副本节点坐标与**复制前**文档已有节点坐标重合（1e-6 m 容差）的
  **不同坐标数**。重合不是错误（求解本来就会把同坐标合并成同一结点），但必须报
  出来——"想偏移 1 m 却忘了填"会得到一堆叠在一起的构件；
- `skipped` = `skippedLinks + skippedSupports + skippedLoads`，即候选但无法安全复制的
  条目（每条都进 warning，不静默丢弃）。

### D5 阵列：`count` 不含原件；圆形步长 = totalAngle / count；上限 200

`arraySelection({ memberIds, linkIds?, kind, direction?, spacing?, center?, axis?, totalAngle?, count?, options? })`：

- **`count` = 生成的副本份数，不含原件**（已定口径）。线性：第 k 份沿 `direction`
  偏移 `spacing × k`；圆形：第 k 份绕 `center` / `axis` 旋转
  `totalAngle × k / count` 度。
- **圆形角度步长 = `totalAngle / count`**（不是 `/(count-1)`）：总角度描述的是排布
  覆盖的扇区，原件占扇区起点；`360° / 3` 得到 120° / 240° / 360° 三份副本，正好绕
  一圈且不与原件重合。`/(count-1)` 会让 360° 的最后一份与原件重合，也把"原件也在
  角度范围内"表达错了。
- `count` 上限 **200**：超限**显式拒绝**（不截断——"我填了 500"悄悄变成 200 份是
  不可接受的静默降级）。200 是防误操作上限，不是性能上限；更大的排布请分批。
- 线性 `spacing = 0`、圆形 `totalAngle = 0`、方向 / 轴零向量都拒绝（会产生完全重合
  的副本，没有工程意义）。
- 阵列每份都是完整复制（几何 + 可选支座 / 荷载 / 编组），但**整批一条命令 = 一步
  撤销**：不存在"撤销一次只退一份"。

### D6 撤销、预检与失败回滚

- 复制 / 阵列各是**一条** `defineCommand`：撤销整体恢复旧文档（含 `nextId`），重做
  重放同一条命令。demo 侧撤销标签：
  `复制 N 个构件` / `线性阵列 N 个副本` / `圆形阵列 N 个副本`（store 标签只数构件，
  没有构件时退成连接条数；支座 / 荷载条数在 `counts` 与预览里）。
- 写前用 `validateProjectDocument` 只拦**本次新引入**的 error（零长度 / 端点几何
  退化 / 引用悬空）：坏文档里既有的 error 不会让复制莫名失败（与 P7.9 同一口径）。
  失败整条回滚，文档与撤销栈都不变。
- 预览（`dryRun`）**不写文档、不占撤销步、不发事件**，锁定 / 求解期间也可用；
  真正写入受锁与求解互斥（锁定 422、求解中拒绝）。
- 性能：一次扫描源集合、一次拼新文档、一次预检；**不为每个副本单独 commit / undo**。

### D7 三处入口共用一条链

- Store：`cloneSelection` / `arraySelection` / `previewClone` / `previewArray`；
- HTTP：`POST /api/struct/clone`、`POST /api/struct/array`（含 `dryRun`），响应
  `{ ok, counts, warnings, issues, blocked? }`，锁定 422、内容级失败 400；
- AI：`struct.copy_members` / `struct.array_members`（描述写清"新 id、原件不动、
  支座 / 荷载复制选项、数量上限、count 不含原件"）；
- UI：建模页「变换」组「复制…」「阵列…」，影响预览与执行同源；
- 错误一律可操作：未知 id、端点越界（连接 `positions` 无法解析）、数量超限、
  与既有节点重合（合并计数 + warning）、零长度 / 几何退化（由预检给出）。

## 理由

1. **一个核心三种用法**：复制、阵列、后续的镜像复制共用同一份"发号 + 复制字段 +
   附件策略 + 预检"；分成三套实现必然让"复制带不带支座"在不同入口给出不同答案。
2. **原件不动 + 新 id** 是复制与"原地改"的清晰分界：失败 / 撤销都不破坏原模型。
3. **缺省复制支座 / 荷载**符合工程直觉（复制一根带支座的柱）；**缺省不加入编组**
   符合 ADR-0035 的显式集合语义。
4. **`count` 不含原件**是 SAP2000 / ETABS 一类软件的通用口径，也让"原件保留"
   这件事在参数上就成立（不需要一个 `includeOriginal` 开关）。
5. **整批一步撤销**是阵列能被用户信任的前提：200 份副本撤销 200 次是不可用的。

## 被否方案

- **逐份调用 `cloneSelection` 实现阵列**：会写 N 步历史、每份各做一次文档校验与
  依赖重建；阵列 200 份会把一次用户动作变成 200 步历史。否。
- **`count` 含原件（默认带上原件）**：用户说"阵列 3 个"时通常指"再多 3 个"；
  含原件的口径要么加 `includeOriginal` 开关（多一种写法），要么让最后一份与原件
  重合。否，采用"不含原件 + 文档写清"。
- **圆形步长 `totalAngle / (count-1)`**：360° 时最后一份与原件重合、且把"原件不
  在角度范围内"表达错。否。
- **复制荷载时新建一个样式**：会平白多出一层"恒载-副本"样式，工况引用还得跟着
  改；同一荷载样式里追加条目才是"同一批荷载"的语义。否。
- **复制支座时按坐标匹配**：`SupportTarget` 只认 `member-end`，按坐标猜"这个支座
  属于哪根构件"会制造第二套身份；只复制目标构件在副本集合内的支座。否。
- **默认把副本加入原编组**：会让"编组 = 我选的这些"悄悄失效（ADR-0035）。否。
- **本轮顺带做镜像复制**：手性处理（frame 交换 i/j、面角点反向、solid 拒绝）是
  独立且高风险的一期，按设计文档 §12 拆到 P7.11。否。

## 后果

- 复制 / 阵列的计数与"跳过了什么"对用户可见（preview、warning、counts），不再有
  "看起来复制了、实际少了一条连接 / 支座"的静默丢失。
- 荷载条目没有 id 这件事被显式记录；将来若给 `Load` 加 id，需要重审本 ADR 的 D2。
- 镜像复制（P7.11）直接复用 `planCopy` 的骨架：在 `transform` 上叠加反射、并按
  `kind` 处理手性；阵列的"沿路径 / 曲线"模式、Gizmo、缩放仍不做。
- 复制不复制刚性连接是一个已记录的能力边界；后续要么扩展 `counts.rigidLinks`，
  要么在 P7.11 一并处理。

## 关联

- 设计：[geometry-transform-design.md](../architecture/geometry-transform-design.md) §10、§12
- 交付说明：[docs/p7.10-copy-array-delivery.md](../archive/deliveries/p7.10-copy-array-delivery.md)
- 验收：`docs/ui-mockups/real/p132-acceptance.mjs`（复制 / 阵列真机）
- AI 手册：`docs/ai-tools/geometry-move.md` §6–§7
