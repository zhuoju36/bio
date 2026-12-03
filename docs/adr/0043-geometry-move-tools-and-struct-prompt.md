# ADR-0043 几何移动命令、写工具参数校验与结构专业提示词

- 状态：**accepted（P7.5 范围，2026-11-27）**
- 后续：**节点 / 构件几何形状已被 [ADR-0056](0056-struct-document-v7-joints-first.md) 取代**
  （v7 起文档有 joint 实体，编辑按 joint id；本 ADR 里的 `points/corners/vertices`、
  `isolatedNodes` 与 `member-end` 描述是 v6 口径，保留为当时的决策记录）
- 关联：ADR-0016（LLM 是一等调用方）、ADR-0017（三层数据 / inputHash 过期）、
  ADR-0019（术语：节点 joint vs 结点 node）、ADR-0035（通用编组）、
  ADR-0036（施工阶段只激活构件）、ADR-0039（AI 会话运行时与角色）
- 交付：`packages/bio-struct-model`（`moveJoint` / `translateMembers`）、
  `examples/bio-demo-web`（HTTP 端点、AI 工具、`struct.list_joints`、提案预览）、
  `packages/bio-plugin-ai`（写工具参数校验、提示词分层、动态上下文）、
  `docs/ui-mockups/real/p125-acceptance.mjs`（真机验收）

## 背景

用户在前端让 AI“整个模型向上移动 1 m”，模型发出一个**空参数写调用**，客户端仍然
生成了确认卡：卡上没有参数，影响面却写“inputHash 变化 · 现有结果将标记过期”。
用户看不到它到底要改什么，也无从判断该不该点“应用”。

这不是一个孤立的提示词问题，而是四个缺口同时出现：

1. **工具集没有几何移动入口**：`update_members` 是“同一补丁批量”，表达不了
   “每根构件各自的新坐标”；模型只能逐根 `update_member` 拼，必然碎成 N 步历史，
   中途失败还会留下半移动的模型。
2. **没有“节点”的文档对象模型**：文档层没有结点实体，节点是构件 `points` /
   面 `corners` / 体块 `vertices`、Link / 刚性连接 `positions`、`isolatedNodes`
   这些**坐标簇**。模型不知道“移动节点”要同时改所有引用对象。
3. **客户端不校验必填参数**：`{}` 也会进入提案，确认卡上“没有参数”却被当成一次
   正常变更。
4. **系统提示词只有通用规则**：没有结构领域术语、对象关系、单位与符号、能力边界；
   模型只能靠猜。

## 决策

### D1 节点 = 坐标簇；`moveJoint` 一次平移全部引用

`StructModelStore.moveJoint({ from, delta })`：

- 按 `nodeKey`（1e-6 m，与派生合并结点同一口径）找到 `from` 对应的节点；
- 平移该坐标上**全部**引用：构件 `points` 端点、面 `corners` 角点、体块
  `vertices` 顶点、`DocumentLink.positions`、`DocumentRigidLink.positions`、
  `isolatedNodes`。支座与结点荷载锚在构件端点上，随构件一起移动；
- **一条命令 = 一步撤销**，返回分类计数
  `{ members, points, links, rigidLinks, isolatedNodes }`（口径写进类型注释：
  `points` 数的是控制点**引用**，面 `points[0]` 与 `corners[0]` 分属两个字段，
  两处都要写、因此计 2）；
- 节点不存在时显式失败，列出前若干可用坐标并指向 `struct.list_joints`；
- `delta` 全 0 不占撤销步，但**仍检查节点是否存在**（否则“移动不存在的节点”
  会因增量为 0 静默成功）。

**为什么不提供“只改一根构件端点”的节点移动**：那会把共享节点拆成两个，用户看到
的是“移动了，但梁和柱脱开了”。需要单根构件移动时应使用 `translateMembers`。

### D2 `translateMembers`：省略 ids = 整体平移，给定 ids = 只动构件

`StructModelStore.translateMembers({ ids?, delta })`：

| 输入 | 范围 |
|---|---|
| 省略 `ids` | **全部构件几何** + 全部 Link / 刚性连接端点 + 全部 `isolatedNodes` |
| 给定 `ids` | 只平移这些构件的 `points` / `corners` / `vertices`；连接与孤立节点不动 |

- 一条命令 / 一步撤销，返回同一份分类计数；
- `ids` 为空、含非正整数、重复或未知构件 → 可操作错误；空数组不是“什么都不动”；
- 零增量不占撤销步。**整体平移是“整个模型移动 1 m”的唯一正确做法**，禁止用逐根
  `update_member` 拼。

### D3 预检：只拦“本次新引入”的 error

两条命令在写入前都构造候选文档并跑 `validateProjectDocument`。判定不是“文档有没有
error”，而是**候选文档比当前文档多出来的 error**：

- editable 打开的文档本来就可能带内容层 error（缺材料、悬空引用）——移动几何不该
  因为**既有**问题被拒绝，否则会形成“文档坏了 → 挪不动 → 永远修不了”的死锁；
- 但移动造成的新 error（`member-degenerate` 零长度构件、`rigid-link-anchor-missing`
  子集平移把连接锚点挪空等）必须拦下：整条命令拒绝，文档与撤销栈都不变。

“回滚”在这里是**不提交**：候选文档只在内存里算过，拒绝时没有写入、也没有压历史。

### D4 HTTP：`nodes.move` / `members.translate` 与既有端点同形

不新增路由，复用点画编辑端点：

```
POST /api/struct/nodes    { action:'move', from:[x,y,z], delta:[dx,dy,dz] }
POST /api/struct/members  { action:'translate', ids?:number[], delta:[dx,dy,dz] }
```

- 成功响应与既有编辑端点同形：`{ ok:true, action, issues, counts }`；
- 锁定态：几何移动返回 **422 `model-locked`**（与 groups / dxf-apply 同约定），
  原有 `create/update/remove` 保持 P89 的 **409**（p104 验收钉住）；服务端先解析
  `action` 再判锁；
- 求解进行中仍由 `respondSolveInProgress` 拒绝；
- 撤销标签：`移动节点 (x, y, z)` / `平移 N 个构件` / `整体平移模型`。

### D5 写工具参数校验：无效调用不进入提案

客户端 `agent.js` 在**生成提案之前**，对 `impact !== 'read'` 的调用按工具声明的
`parameters`（属性上的 `required: true`）校验：

- 缺失 / 空对象 / `null` 必填 → 不生成确认卡；工具**一次都不调用**；错误同时回给
  模型（`tool` 消息，带 `issues`）与用户（`tool` 事件，`invalidArguments: true`）；
- 最小类型检查：非有限数（`NaN` / `Infinity`）、非整数、空数组、空字符串、对象里
  缺少必填子字段都显式报错；**不静默补值、不把 `undefined` 转成 0**；
- 只读工具不受此校验影响（空参由服务端给领域错误）；
- 没有 `parameters` 声明的旧工具桥跳过校验，避免把“不知道”当成“非法”。

提案卡随之调整：有效写调用优先用工具 `preview` 的 `impact` 文案；没有参数时不再
显示“（这次调用没有参数）”——无参工具（撤销 / 重做）只显示影响面。

### D6 工具面：`move_joint` / `translate_members` / `list_joints` + 只读预览

- `struct.move_joint`（reversible）：`from` / `delta` 必填；描述写清“节点是坐标簇、
  会同时移动所有引用对象；先用 `list_joints` 查坐标；禁止逐根 `update_member` 拼
  节点移动”。
- `struct.translate_members`（reversible）：`ids?` + `dx/dy/dz`；描述写清“整体平移
  用这个；省略 ids 时连接 / 孤立锚点一起平移”。
- `struct.list_joints`（read）：文档级节点清单——坐标 + 构件端点/角点/顶点、Link、
  刚性连接、孤立节点引用 + 锚在该节点上的支座/结点荷载；`limit`（1–200，缺省 50）
  + `offset` 分页。
- **提案预览**新增一条通用通路：`bio-core` 的 `ToolDefinition` 可选 `preview(args)`
  （只读，返回 `target / changes / impact / warning`），宿主新增
  `POST /api/tools/preview`，客户端合并工具表透传。移动工具据此给出
  “将平移 4 个构件（Δt = (0, 0, 1) m）；一条命令 = 一步撤销；现有结果将过期”。
  预览不是执行：不写文档、不占撤销步，也不要求用户确认。

### D7 提示词分层：通用规则 + 结构领域段 + 角色段 + 动态上下文

新增 `packages/bio-plugin-ai/client/prompts/struct-domain.js`：

```
DEFAULT_SYSTEM_PROMPT（agent.js 通用规则）
  + STRUCT_DOMAIN_PROMPT（静态领域段，≤2k tokens 量级）
  + 角色提示（roles.js：planner / modeler / reviewer）
  + 【动态上下文】（buildDynamicContext）
```

- 静态段覆盖：身份/边界、术语（**节点 joint** vs **结点 node**；frame / surface /
  solid 及单元限制）、文档对象关系（移动节点=平移坐标簇、整体平移范围、编组/阶段、
  inputHash 过期、禁止逐根拼移动）、单位/坐标/符号（SI、Z 向上、局部 x 从 i→j、
  beta、右手序、向下为负）、能力边界、工作流、工具纪律（先只读后写、空参无效、
  锁/求解中不写）、错误处理、结果解读、规范验算、汇报模板；
- **工具清单不写进静态文本**：动态上下文按运行时实际工具表渲染（角色过滤后的视图），
  工具随 profile / 插件变化；
- 动态插槽渲染：文档摘要、当前选择、派生指纹、最近结果 inputHash、结果是否过期、
  可分析性、模型锁、profile 能力、工具表问题、文档校验 error / warning（各取前 6 条）。
  缺失字段不显示、不编造；读不到上下文时明确“先用只读工具确认”；
- 组装入口唯一：`buildStructSystemPrompt()`；三个角色都经过它，领域段不会漏掉。

### D8 术语 lint 扩展到提示词

`scripts/check-joint-node-wording.mjs` 的扫描范围加入
`packages/bio-plugin-ai/client` 与 `client/prompts`。术语定义行（“结点 node =
派生有限元结点”与单元“结点数”）按行显式白名单并写明理由；模型实体（joint）一律
写“节点”。

## 后果

- “整个模型向上移动 1 m”现在是**一次可撤销命令**：4 根构件一起 +1 m，旧结果过期，
  撤销一次全回；
- 空参数写调用**不可能再生成确认卡**：用户看到的是一条明确的“缺少参数：dx”；
- 模型有了结构领域的对象关系与边界，移动节点 / 整体平移 / 能力限制不再靠猜；
- 代价：每次写工具调用多一次内存参数校验（可忽略）；`validateProjectDocument`
  移动预检在超大模型上多做两次校验（与编辑后校验同一量级）；`translateMembers`
  整体平移会重派生一次（与批量编辑一致）。

## 边界与后续

- 文档层仍**没有结点实体**：节点按坐标引用，移动后若要“只改一端”必须用构件工具；
  提升节点为文档实体是更大的 schema 变更，不在本轮（延续 `ProjectDocument.isolatedNodes`
  的技术债说明）；
- 锁定态与求解中拒绝沿用既有会话锁语义；多用户 / 多进程互斥不在本轮；
- 真实 provider 的随机性仍是边界：p125 真机用 fake 脚本确定性钉住三条口令，
  `p125-real-smoke.mjs` 只证明真实模型能正确调用两个移动工具（无 Key 时 SKIP）。
