# ADR-0044 AI 工具使用手册：按需查阅、生成索引与漂移校验

- 状态：**accepted（P7.6 范围，2026-11-27）**
- 关联：ADR-0016（LLM 是一等调用方 / 工具契约）、ADR-0039（AI 会话运行时与角色）、
  ADR-0043（几何移动与提示词分层）
- 交付：`docs/ai-tools/*.md`（10 篇正文 + 生成索引）、
  `scripts/gen-ai-tools-manual.mjs`、`examples/bio-demo-web/src/struct-tools-help.ts`、
  `packages/bio-plugin-ai/client/prompts/struct-domain.js`、
  `docs/ui-mockups/real/p126-acceptance.mjs`（真机验收）

## 背景

结构 AI 工具已有 25 个（23 个 `struct.*` + 2 个 `help.*`）。模型需要的不只是
参数，而是**跨工具的判断**：什么时候用整体平移、工况/组合怎么串、温度 α 从哪来、
施工阶段为什么拒绝、结果为什么过期。把这些写成“使用手册”是必要的，但**放进
系统提示词是错的**：

1. **token 成本**：10 篇手册约 30 KB，每轮请求都注入，且多数轮次用不到；
2. **必然漂移**：工具表随 profile/插件变，静态文本没人同步；工具一改，
   提示词里的流程就变成“自信的错误”；
3. **参数真相分裂**：手册若抄参数表，就有了第二份 schema；
4. **提示词已经很长**：静态结构领域段要保持 2k tokens 量级，再塞手册会挤掉
   真实文档摘要与工具结果。

向量检索/RAG 也不做：主题只有 10 篇、总量几十 KB，按 id 精确读取比检索更可靠，
也没有索引同步与召回质量的额外复杂度。

## 决策

### D1 手册是**仓库文档**，不是提示词正文

- `docs/ai-tools/*.md`，中文，每篇 30–80 行；只写“何时用哪个、怎么组合、
  坑在哪、失败怎么修”，**不复制参数表**；参数与必填项一律**以工具 schema 为准**。
- 每篇结尾给“相关工具（真实名）”清单；清单里的名字由生成脚本对照注册表校验。
- 主题固定 10 篇：总览、建模工作流、几何移动、构件/截面/材料、荷载/工况/组合、
  支座/连接/刚性连接、分析与结果、编组/施工阶段、导入导出、错误排障。
- 手册如实写明**当前没有 AI 工具**的环节（截面/材料定义、支座/Link/刚性连接编辑、
  编组/阶段编辑、DXF 导入导出、工况/组合创建）：给出工作台/HTTP 路径，而不是编
  一个工具名。

### D2 运行时：`help.list` / `help.get` 两个只读工具

- `help.list`：列主题（id / 标题 / 一句话），可选 `query` 过滤；返回 `total` 是
  全部主题数，过滤只收窄 `topics`。
- `help.get`：`{ topic }` 返回该主题 markdown；超过 16k 字符截断并在末尾标注；
  未知 topic 返回**可操作错误**（列出全部可用 + 编辑距离相近的主题），空 topic /
  非法 id / 目录不可读 / 空文件同样报错，**绝不返回空字符串**。
- 工具属性：`impact: 'read'`、服务端执行；不查模型锁、不写文档、不占撤销步。
  网关把它登记到 `structAnalysis` 能力下（cad-only 不暴露：结构手册指向的
  结构工具在该 profile 不存在，展示反而误导）。
- **内容从仓库现读**，不打包进客户端：改手册不需要重建客户端，也不会出现
  “前端一份、仓库一份”。服务端启动只确定目录，每次调用现读（十来个文件、几 KB）。
- 角色：planner / reviewer 只有只读工具，`help.*` 天然在允许集合里；modeler
  也照常可查。

### D3 生成索引 + 漂移校验（单一真相源边界）

`scripts/gen-ai-tools-manual.mjs`：

- **工具名 / impact / description** 来自**工具注册表**（import 纯函数工厂：
  结构工具插件 + 编辑 + 项目 + help），不起服务、不读 `/api/tools`；
- **主题正文**来自手写 markdown；
- 只生成 `docs/ai-tools/index.md`（主题清单、工具→主题映射；未覆盖工具标
  `待补`，明确不面向模型的工具标 `internal（理由）`），**不改手写内容**；
- `--check`（CI）四条规则：
  1. 每个已注册工具必须在手册里有归属（主题或显式 `internal`）；
  2. 手册引用的工具真实名必须存在（拼错的工具名直接失败）；
  3. 必需主题文件存在且非空，标题 / 一句话 / “相关工具”段落齐全；
  4. `index.md` 与生成结果逐字一致（漂移失败）。

工具表来源是 import，因此脚本依赖 `pnpm run build`（workspace 包经 dist 解析）。
缺失时错误明确指向构建，不伪装成“手册漂移”。`pnpm test` 先 build，再跑
`check:ai-tools`（只跑 `--check`，不在测试里写文件）。

**单一真相源边界**：

| 事实 | 唯一来源 | 手册 / 索引的角色 |
|---|---|---|
| 工具名、impact、description | 工具注册表（代码） | 索引消费，不复制 |
| 参数与必填项 | 工具 schema | 手册只提醒“以 schema 为准” |
| 跨工具工作流 / 选型 / 陷阱 | `docs/ai-tools/*.md`（手写） | 手册正文 |
| 工具→主题映射、主题清单 | 生成脚本从上面两者推导 | `index.md`（生成物） |

### D4 提示词只放“去查”的纪律，不放手冊内容

- `STRUCT_DOMAIN_PROMPT` 的工具纪律加一条：工具选型/参数用法/跨工具流程不确定时，
  先 `help.list` / `help.get`，**不要凭记忆拼流程**；参数仍以 schema 为准。
- 动态上下文加一行“手册主题：N 个（help.list 可查；help.get 读具体主题）”；
  N 由 `/api/ai/status` 的服务端读取结果下发，**不在客户端写死**；读不到就不显示。
- 不注入主题标题清单或正文：能省 token，也避免“提示词里有一份目录、文件里又有一份”。

### D5 验收

- 单测：生成脚本 `--check` 通过/漂移失败（未知工具名、缺主题、缺 index、手改
  index）；`help.list`/`help.get` 正常、过滤、截断、未知主题、空文件、目录缺失；
  提示词含 help 指引；动态上下文主题计数；planner/reviewer 只读角色可查手册。
- 真机（fake provider，`p126-acceptance.mjs`）：先 `help.get` 再
  `translate_members` 的**会话事件顺序**、结果过期解释、`help.list` 主题清单、
  4 张截图；控制台 0 非预期 error。

## 否掉的方案

1. **把 10 篇手册拼进系统提示词**：token 成本 + 必然漂移 + 挤掉真实上下文。
2. **向量检索 / RAG**：主题少、精确 id 足够；检索还要处理索引同步与召回错误。
3. **手册复制参数表**：第二份 schema，工具一改就错。
4. **把手册 markdown 打包进客户端**：改文档要重建客户端，且服务端 / 客户端两份。
5. **从工具 description 自动生成整篇手册**：description 只回答“这个工具做什么”，
   回答不了“几个工具怎么组合、坑在哪”；自动生成会产出正确但无用的散文。

## 后果

- 新增/删除工具时，`pnpm check:ai-tools` 会在 CI 拦截“没有手册归属”；
- 改手册后运行 `pnpm docs:ai-tools` 更新索引，`--check` 校验漂移；
- `help.get` 返回正文给模型、面板工具行只显示一句人话（“已加载手册…”），
  不把整篇 markdown 打进对话区；
- 手册如实暴露当前工具面缺口，不假装有编组/支座/DXF 工具。

## 遗留

1. **工具面缺口**：支座/Link/刚性连接、编组/阶段、DXF 导入导出、时程函数 /
   质量源定义仍无 AI 工具；手册给出工作台/HTTP 路径，后续补工具时需
   同步手册与 index。（材料/截面与荷载样式/工况/组合已由 P276 补齐，见文末附录。）
2. **`struct.add_member` 只支持 frame**：面/体块新建需工作台或 DXF 导入；
   手册已如实写明。
3. **主题覆盖靠人工维护**：`--check` 只能保证“工具名存在、每工具至少被提到”，
   不能判断内容是否准确；准确性靠评审与真实 provider 冒烟（无 Key 时 SKIP）。
4. **未做多语言**：手册先中文；提示词本身已是中文。

## 附录：P276 定义层工具落地（2026-11-30）

**背景**：P7.6 的遗留缺口之一是"材料/截面定义编辑、工况/组合创建没有 AI 工具"，
违反 AGENTS.md §0「AI 是一等公民：任何文档操作都必须有对应 AI 工具」。
工作台与 HTTP 端点早已具备这些能力（`/api/struct/definitions/{material,frame-section,
surface-section}`、`/api/struct/{patterns,load-cases,load-combinations}`），缺的只是
工具面。

**落点**：`examples/bio-demo-web/src/struct-tools-definitions.ts`（宿主登记，与
`struct-tools-edit.ts` 同一分层）。为什么不放进
`packages/bio-plugin-struct-tools`：这组工具必须与**应用内撤销/重做共享同一份
`DocumentSession` 历史**，而历史属于宿主；工具包只持有编排服务面。

**工具**（名字固定，16 个）：

- 只读：`struct.list_definitions`（`kind` 过滤 + 分页；材料 / 框架截面 / 面截面 /
  荷载样式 / 工况 / 组合的完整定义——写工具需要真实 id，`struct.get_document`
  只给数量）；
- 写（`impact: reversible`，每次恰好 1 步历史）：
  `struct.add_material` / `update_material` / `delete_material`、
  `struct.add_section` / `update_section` / `delete_section`、
  `struct.add_load_pattern` / `update_load_pattern` / `delete_load_pattern`、
  `struct.add_load_case` / `update_load_case` / `delete_load_case`、
  `struct.add_combination` / `update_combination` / `delete_combination`。

**关键决策**：

1. **不重写校验 / 删除保护**：工具把参数拼成与 HTTP 端点**同一条请求体**，调用
   `materialDefinitionRequest` / `sectionDefinitionRequest` / `patternRequest` /
   `caseRequest` / `combinationRequest`。引用保护（材料/截面被构件引用、样式被工况
   引用、工况被组合/续算链引用）由端点与 store 给出可操作错误，工具原样透传，
   **不级联删除**。
2. **更新是补丁语义**：底层端点是整体替换；工具先读当前定义再合并，缺键保持原值，
   `clear` 显式清空可选物理量。合并只发生在工具层，写入口仍是端点，"读-合并-
   校验-写"是同步调用，不与界面并发写错位。
3. **版本事实**：`continuesFrom` 没有"清空"的底层入口，因此工具不提供
   `clearContinuesFrom`，手册如实写明"要回到从零请新建工况"——不伪造能力。
4. **schema 完整**：必填/类型/单位写在参数与说明里；截面形状参数键并集从
   `createBuiltinSectionShapeRegistry()` 生成，不手抄（形状增删时自动跟随）。
5. **P273 兼容**：全部写工具是 `struct.*` + `reversible`，落在"可 undo 的文档层写"
   白名单内；写后 undo 深度恰好 +1，`runtime.js` 的对账能发现绕过 store 的写。

**手册**：`members-sections-materials` 增材料/截面定义章，`loads-cases-combinations`
增样式/工况/组合章；`overview` / `modeling-workflow` 的"定义只读"表述同步纠正；
`gen-ai-tools-manual.mjs` 的注册表 import 增加定义层模块，index 重新生成。
工具数 30 → 46（`--check` 通过）。

**验收**：新增 `struct-tools-definitions.test.ts`（工具表、真实模型夹具
`portal-frame`、增改删 + 引用保护 + undo、锁定、服务缺失、HTTP 端点 + 真 store
集成，16 个用例）；`pnpm test` 全绿；`p273` 真机 90/90、`p235` 真机 73/73；
`build` / `typecheck` / `check:styles` / `check:ai-tools` 均为 0。

## 附录：P279 项目 / 校验 / 模型锁工具落地（2026-11-30）

**背景**：AGENTS.md §0「AI 是一等公民」要求所有能操作模型/文档的能力都有 AI 工具。
补完定义层（P276）后仍有四类缺口：新建磁盘项目、只读文档校验、模型锁，以及
选择/单位/修复。本附录记录**做了哪些、依据哪条真实底层能力、哪些明确不做**。

**落点与工具**（4 个，工具数 57 → 61）：

| 工具 | 影响面 | 底层依据 |
|---|---|---|
| `struct.create_workspace` | `irreversible` | `createProjectWorkspace` + `resolveRequestedRoot`（与 `POST /api/workspace/create` 同源） |
| `struct.validate` | `read` | 编排服务 `check()`（现算 `validateProjectDocument`，与求解前校验同一实现） |
| `struct.set_model_lock` | `irreversible` | 宿主 `setServerModelLock` → `DocumentSession.locked`（与 `POST /api/struct/lock` 同源） |
| `struct.unlock_model` | `irreversible` | 同上 + `resultPersistence.clearResults`（与 `POST /api/struct/results/clear` 同源） |

**关键决策**：

1. **不新增写文档工具，所以没有新的 reversible/undo 语义**：这四件能力里，
   校验是只读；新建项目与锁都不在文档撤销栈里。硬把"建目录""改会话锁"塞进
   `DocumentSession` 历史，会让 Ctrl+Z 去撤销文件系统操作——那不是用户预期，
   也撤不干净（删除目录仍要用户确认）。因此它们统一标 `irreversible`：
   **含义是"不能用 struct.undo 恢复"**，不是"永远拿不回来"；解锁本身就是第二次显式确认。
2. **`struct.validate` 调 `check()` 而不是缓存**：`documentIssues()` 是最近一次
   `open/edit` 的展示快照，特化插件在 open 之后装载时会过期；模型问"现在坏在哪"
   必须现算。输出只列前 200 条（`truncated` + 全量计数），避免一份 400 条 error
   的文档挤掉上下文。
3. **新建只建、不自动打开**：创建与打开是两件事（打开会替换当前文档、清历史与结果）。
   工具返回 `workspace` id，由调用方显式 `struct.open`；失败时校验在 `mkdir` 前完成，
   写文件失败由 `createProjectWorkspace` 清理刚建的目录。
4. **解锁沿用界面语义（先删结果、再解锁）**：结果按 `inputHash` 绑定，解锁意味着
   要改模型；删除结果不可撤销。顺序是先清结果再解锁：清结果失败 → 保持锁定、
   结果原样；清结果成功但解锁失败 → 如实报"结果已删、锁仍在"，不回滚已删结果。
   求解在途直接拒绝（宿主注入 `solveBackend.isRunning() || solving`，与写路由同判据）。
5. **锁工具标 `irreversible` 是刻意的**：AI 客户端策略层（`document-policy.js`）
   对 irreversible 一律拒绝、不自动应用。若标 reversible，解锁会被自动应用并
   静默删除用户正在看的结果，也没有 undo 可对账。
6. **手册如实写缺口**：选择（`get_selection` / `select`）、单位（`set_units`）、
   文档修复（`repair`）仍无 AI 工具，原因与服务端能力边界见手册与任务报告：
   选择只在客户端 store（无反向通道）、文档层固定 SI（无单位写入口）、
   没有文档修复 API。**不伪造**。

**验证**：新增 `struct-tools-session.test.ts`（10 用例）、扩展
`struct-tools-project.test.ts`（新建工作区 4 用例）与
`packages/bio-plugin-struct-tools/src/tools.test.ts`（validate 4 用例）；
`pnpm docs:ai-tools` 重建 index（61 工具 / 10 主题），`pnpm check:ai-tools` 通过。
