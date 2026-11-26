# 术语 P3：演示 / 夹具 / 历史验收脚本 / 外部响应字段迁移

> **状态**：已完成（2026-11-26）。对应 [ADR-0028](../../adr/0028-member-dimension-terminology.md)。
> 基线 `main@e924d9f`（P1 已合并）；分支 `feat-terms-p3`。
>
> P1 已落：`MemberKind` 只剩 `frame/surface/solid`，`surface.behavior` 含 `none`，
> 模型级 `segmentsPerMember` 删除，文档读 v4|v5、写 v5，图纸提取响应统计改为 `frames`。

## 1. 审计：仍指向旧契约的位置

审计命令（范围：演示、验收脚本、图纸提取、根 README / docs）：

```bash
git grep -n -E "\b(beam|column|brace|truss|wall|slab|foundation|segmentsPerMember)\b" \
  -- examples/bio-demo-web docs/ui-mockups/real packages/bio-struct-from-draft README.md docs
```

| 位置 | 旧契约 | 处理 |
|---|---|---|
| `p48-acceptance.mjs` | v4 文档（`formatVersion: 4`）、`kind:'beam'`、`discretization.segmentsPerMember` | 改 v5 + `frame`，`discretization:{}`（该字段仍是必填对象） |
| `p49-acceptance.mjs` | v4、`beam/column/wall/slab`、`segmentsPerMember`、英文探针等 `Members` 文案 | 改 v5 + `frame`×2 / `surface`×2（`behavior:'shell'`），删除旧细分键；locale 探针改读 `select[name=locale].value` |
| `p50-acceptance.mjs` | v4、`beam/column/column/slab/wall`、`segmentsPerMember` | 改 v5 + `frame`×3 / `surface`×2（`behavior:'shell'`） |
| `p70-table-bench.mjs` | 造 `kind:'beam'` 的结果表夹具 | 改 `frame` |
| `p77-acceptance.mjs` | 断言磁盘 `project.json` 是 v4 | 改 v5 |
| `p75/p78/p79/p80` | 树就绪等 `[data-group-header="members"]`（P2 会把分组改成 frames） | 改为任一 `.bio-tree-group-header` 的计数徽标，不绑定 key/文案 |
| `examples/bio-demo-web/src/model.ts` | 注释/描述仍是 v4、"必须用 beam"、"板/墙棱柱"、`beam/frame3d` | 改 v5 / frame / 面（surface）表述；不改模型几何与数值 |
| `examples/bio-demo-web/README.md` | 工作区表缺 `space-truss`、`ProjectDocument v2；v1 自动升级`、板描述只写 shell4 | 补 `space-truss` 行、v5（读 v4|v5）、面 + shell4 说明 |
| `examples/bio-demo-web/src/space-truss.test.ts` | 断言消息"必须是 beam" | 改"必须是一维框架（kind=frame）" |
| `examples/bio-demo-web/src/struct-edit.ts` | 通用错误文案"板 / 墙 / 基础" | 改"面 / 体块" |
| `packages/bio-struct-from-draft` | 规则名仍是 `beams/columns`（角色输入，P6 迁多高层）；**输出已是 `members` + `frame`**，无外部消费方 | 不改输入规则；`/api/draft/extract` 响应的 `frames` 已在 P1 落 |

**仍然存在的旧词**（有意保留）：

- 历史脚本/验收文档中的"梁 / 柱 / 板 / 墙"：历史存档，不改写历史；
- `generate-frame.ts` 的 `want.beams/columns/slabs` 选项、图纸提取的 `beams/columns`
  规则：多高层假设，ADR-0028 明确留到 P6；
- 演示 `bench.ts` 的 `columns/beams` 统计：按名称前缀统计角色，注释已说明不再依赖
  `kind`；属性能夹具口径，未改；
- 客户端 UI 文案与 `ribbon-skeleton.js` 的板/墙占位命令：P2 所有权，本任务不动。

## 2. 脚本迁移清单

| 文件 | 变更 |
|---|---|
| `p48-acceptance.mjs` | v4→v5（`frame`）；`segmentsPerMember`→`discretization:{}` |
| `p49-acceptance.mjs` | v4→v5；`beam/column`→`frame`；`wall/slab`→`surface`+`behavior:'shell'`；删除 `segmentsPerMember`；locale 探针与文案解耦（读 select 值） |
| `p50-acceptance.mjs` | v4→v5；`beam/column`→`frame`；`wall/slab`→`surface`+`behavior:'shell'`；删除 `segmentsPerMember` |
| `p70-table-bench.mjs` | 夹具 kind `beam`→`frame` |
| `p77-acceptance.mjs` | 磁盘文档断言 v4→v5（两处注释同步） |
| `p75-verify.mjs` | 树就绪改为任意组头的计数徽标；头注释同步 |
| `p78-acceptance.mjs` | 同上（组头等待） |
| `p79-acceptance.mjs` | 同上（组头等待） |
| `p80-acceptance.mjs` | 同上（组头等待） |

**未迁移 / 历史存档**：`p36,p37,p39–p47,p51–p67,p70,p71–p74,p76,th`。原因：需要手工
起服务、断言的是各自时代的布局/文案/端点（如 `p51/p52` 的「构件 / 板·墙」、
`p64` 的分组顺序、`th` 的 `.case-list-item` 工序），且 P2 即将改 UI 文案——按任务
边界只迁移契约，不重写各代验收脚本，统一在 README 标为“历史存档，不再随主线运行”。

## 3. 演示夹具 / 工作区

- 5 个工作区的 `kind` 全部已是 `frame/surface`（P1 机械替换），本次只改**名称/描述/注释**：
  - `plate`：描述明确"16 个 `surface`（派生 `shell4`）、面厚 150 mm"，不再写"板/墙棱柱"；
  - `space-truss`：描述改为"刚接框架单元（`frame` / `frame3d`）"，并说明只受轴力需两端
    `ry`+`rz` 释放（本性能夹具不补，避免改变 IR/验收数值）；
  - 注释里的 v4 → v5、`beam` → `frame`。
- **未新增** `surface.none` / `solid` 算例：现有 5 个夹具语义已覆盖 `frame/surface`，
  `surface.none`（只导荷）与 `solid`（fail-closed）没有合适的现成语义，按"不新增功能"不动。

## 4. 外部响应字段（破坏性变更）

`POST /api/draft/extract` 的响应统计字段：

```diff
- beams: <count of kind==='beam'>
- columns: <count of kind==='column'>
+ frames: <count of kind==='frame'>
```

- P1 已落；本仓内**没有**脚本/客户端消费 `beams/columns`（已 grep 确认）；
- 外部调用方若读旧字段需改为 `frames`；`members`（总数）与 `skipped` 不变；
- 图纸提取的**规则输入** `beams/columns` 未改（P6 迁入多高层特化）。

## 5. 运行结果

服务端口：本任务统一用 5187–5192（P2 占 5163；未抢 5163–5186）。外部脚本用
手工服务 `PORT=5162` + 隔离 `/tmp/p3-*` 数据目录。

### 5.1 自起服务脚本（迁移后重跑）

| 脚本 | 端口 | 结果 | 说明 |
|---|---:|---|---|
| `p75-verify.mjs` | 5189 | **PASS 32/32** | 树就绪改为任意组头计数后通过；9800 网架打开 15.7 s |
| `p78-acceptance.mjs` | 5190 | **PASS 24/24** | 模型锁 × 轴网生成（与术语无关，回归确认） |
| `p79-acceptance.mjs` | 5191 | **PASS 48/48** | 端部释放编辑（回归确认） |
| `p80-acceptance.mjs` | 5187 | **PASS 33/33** | 构件级细分；4/64 段端位移/端力与 1 段一致 |
| `p81-acceptance.mjs` | 5188 | **PASS 60/60** | 撤销/重做（回归确认） |
| `p69-open-perf.mjs` | 5192 | **FAIL（超时）** | 通过工作区下拉切到 `space-truss` 后，240 s 内等不到树文本含 `9800`；同一算例 p75 用 URL 直接打开 15.7 s 通过。属 p69 的“下拉切换 + 等整树文本”旧路径，与本次契约迁移无关，未改 |

### 5.2 外部服务脚本（手工 `PORT=5162` + `/tmp/p3-*` 隔离数据）

| 脚本 | 结果 | 说明 |
|---|---|---|
| `p77-acceptance.mjs` | **PASS 46/46** | 磁盘文档断言已迁 v5；`BIO_WORKSPACE_DIR` 与服务端一致、预建 `子目录A` 后通过 |
| `p70-table-bench.mjs` | **PASS（基准输出）** | M_z 29,400 行构建 477 ms（首跑）/ 0.1 ms（稳态）；无断言 |
| `p48-acceptance.mjs` | **FAIL（迁移段通过）** | v5 文档打开 200、时程工况保存并求解 `finished`；随后在 `.case-list-item[data-case-name="地震时程"]` 等 30 s 超时——工况列表交互已改版，属历史脚本 |
| `p49-acceptance.mjs` | **FAIL（迁移段通过）** | β/偏心、面（surface）不显示 β/偏心两行的断言全过；末尾切英文时旧左栏齿轮设置入口已迁到「文件→设置」，超时 |
| `p50-acceptance.mjs` | **FAIL（迁移段通过）** | ①–⑤（构件/面/支座/孤立节点删除、Ctrl+Z）全过；⑥ 约束组行被虚拟列表滚出 DOM，直接点组头超时 |

### 5.3 未运行（历史存档）

`p36,p37,p39–p47,p51–p67,p70,p71–p74,p76,th` 及 `p3/p35`（无 .mjs）：
按任务边界标为历史存档，不保证当前可复跑；其中 `p51/p52/p64` 直接断言
「构件 / 板·墙」分组与删除文案，等 P2 合并后再决定是否复活。

> 说明：所有脚本运行都会写回自身截图/日志；本提交**不包含**重跑产生的 PNG/日志
> （已还原），只把结论写在本文件。端口统一 5187–5192，未使用 P2 的 5163。


### 5.4 全仓验证

| 命令 | 结果 |
|---|---|
| `pnpm run build`（`tsc -b`） | 通过 |
| `pnpm test` | 通过（exit 0）：`packages/*/src/*.test.ts` **2671** 条（2648 pass / 0 fail / 其余 skip）、workbench client **720/720**、demo **463/463**、analysis **804/804**、model **489/489** |
| `pnpm run typecheck` | 通过：`check-joint-node-wording`（121 个 UI 源文件）+ 21 个 `tsconfig.test.json` 检查 + 全包 `tsc --noEmit` |
| `node scripts/i18n-coverage.mjs` | **62.2%**（1659 / 2666），满足 ≥62.2% |

> 全仓测试数字与 P1 后基线一致（src 2671 / workbench 720 / demo 463 / analysis 804 / model 489），
> 说明本次只改脚本/文档/夹具描述，没有改变测试覆盖面。

## 6. P2 合并后待重截的截图

P2 会改构件类型/分组/删除菜单/面行为行等文案；以下截图含这些文案，**P2 合并后需重截**
（其余截图只含网络摘要/变形图/色标/状态，不因文案失效）：

| 编号 | 待重截文件 | 原因 |
|---|---|---|
| p75 | `p75-01-open-raw.png`、`p75-05-space-truss-raw.png` | 左树分组标题/构件行文案 |
| p77 | `p77-03-workspace-created.png` | 新建后左树分组标题 |
| p79 | `p79-01-release-editor.png` | 属性面板类型/释放行 |
| p80 | `p80-01-segments-field.png`、`p80-02-segmented-model.png` | 属性面板类型行、左树构件行 |
| p81 | `p81-01-undo-redo-buttons.png`、`p81-02-undo-member.png`、`p81-03-redo-member.png`、`p81-05-history-cleared.png` | 功能区「建模」组按钮、左树构件行 |
| p36–p67 / p3 / p35 / th | 全部历史截图 | 历史存档；若 P2 后复跑对应脚本，按新 UI 全部重截 |

不依赖 P2 文案、本次重跑后仍有效的：`p75-02/03/04`、`p78-01/02`、
`p79-02/03/03b/04`、`p80-03/04`、`p81-04/06`。`p69-*` 不含构件文案，但本次
p69 运行超时、未重截，仍按历史证据保留。

## 7. 遗留

1. **p48/p49/p50 的迁移只到"文档契约"层**：三者都用当前服务打开 v5 文档，核心断言
   （p48 时程求解、p49 β/偏心与面不显示两行、p50 构件/面/支座/孤立节点删除）已通过，
   但后续步骤撞上各自时代之后的 UI 变更（p48 工况列表选择器、p49 设置入口从左栏齿轮
   迁到「文件→设置」、p50 约束组被虚拟列表滚出 DOM）。按"历史存档"处理，不强行修
   老脚本的选择器；如需复活，先按当前 UI 重写交互段。
2. **P2 后重截**见 §6；P2 合并后本目录的 README 与截图登记需再更新一次。
3. 客户端 UI/i18n、求解/派生/schema、`bio-struct-from-draft` 规则输入未改。
