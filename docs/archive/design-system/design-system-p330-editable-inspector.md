# 设计系统 P330：可编辑 PropertyInspector · 荷载表 · β / 偏心内联编辑

> **2026-12-29 后续修订**：三角面 + `none`（只导荷）已按
> [ADR-0090](../../adr/0090-triangle-load-only.md) 放开；下文“三角面不给只导荷”的
> 规则只代表 P330 交付时状态。

> 分支 `feat-p330`，基线 `main@9b9f335f`（P319 模式组件 + P324 虚拟化 + P325 对话框之后）。
> 范围：把 P319 的 `PropertyInspector` 从"只读属性表"扩成**受控可编辑组件**，
> 并迁回结构属性面板的三块编辑（β / 端部偏心 / 面行为）与**荷载表**（样式 →
> 工况 → 条目）。**不新增业务命令**：写文档仍走属性面板 / 「指定」页既有的
> `submitMemberOrientation` / `submitMemberSurfaceBehavior` 与荷载编辑器，
> 一次编辑仍是服务端一条 undo。

## 0. 结论

1. **`PropertyInspector` 新增可编辑契约**（`packages/bio-ui/src/property-inspector.ts`）：
   - 行级 `validate(value, row)` 同步校验：失败**不调用** `onChange`（宿主因此零写入），
     行内 `role="alert"` + `aria-invalid`，保留用户草稿；
   - `unit` / `step` / `min` / `max` 同时是显示后缀与原生控件属性；number 非数字 /
     越界是行内错误（复用 `bio-ui.number.3/4/5`），空输入仍是 `null`；
   - 脏值 / 提交 / 取消：`is-dirty` 标记、`onDirtyChange`、`handle.commit(id)` /
     `handle.cancel(id)` / `isDirty` / `dirtyRowIds` / `focusRow`；
   - 跨列分组行 `PropertyGroup.subgroups`（荷载"样式"层）与跨列备注行（"工况"层）；
   - 行尾动作 `PropertyRow.action`（荷载条目「编辑」）；
   - `update()` 跨重绘保留焦点 / 草稿 / 滚动位置（大表不跳回顶部）。
2. **能力探测**：`PropertyInspector.capabilities` 静态标记。结构插件只在宿主检查器
   声明 `editable/validate/subgroups/actions` 时才装配编辑行；旧宿主（P319 版检查器）
   **整块退回只读表 + 「去『指定』修改」引导**，不半装配。
3. **结构属性面板迁移**：
   - 几何页 β → number（°）；偏心摘要行 → 跨列分组下 6 个 number（mm，step=1）；
   - 物理页面行为 → select（三角面不给「只导荷」，与「指定」页同一规则）；
   - 荷载页 → 检查器：样式 = 跨列分组行（保留 `data-role="load-group"`）、
     工况 = 跨列备注、条目 = 只读值 + 「编辑」动作（打开既有荷载编辑器）；
   - 其余字段保持只读（P7.3.2 的边界不扩大）。
4. **一次编辑一条 undo**：Enter 后浏览器补发的 `change` 被去重，一次用户操作
   只发一个写请求；串行队列保证连改两格的 undo 顺序与操作顺序一致。
5. **测试**：bio-ui **430 / 430**（本分支新增 9 条可编辑用例）；结构工作台客户端
   **1142 / 1142**（新增 12 条）；真机验收 `p330-acceptance.mjs` **84 / 84**
   （三段 0 非预期 pageerror / console error），日志 `p330-verify-log.txt`。
6. **回归**：p235 / p295 / p313 / p316 / p319 / p324 全绿（见 §6）。
7. **构建**：`build` / `typecheck` / `check:styles` 退出码 0，样式基线新增 0。

## 1. `PropertyInspector` 可编辑契约

### 1.1 新增/扩展的字段

| 字段 | 语义 |
|---|---|
| `PropertyRow.kind` | `readonly` / `text` / `number` / `select` / `checkbox`（P319 已有） |
| `PropertyRow.unit` | 后缀显示，**不换算**；可编辑行也显示 |
| `PropertyRow.step` / `min` / `max` | 写到原生 `<input type=number>`；number 行内校验复用同一上下限 |
| `PropertyRow.validate` | `(value, row) => string \| undefined`；非空即拒绝，**零写入** |
| `PropertyRow.action` | `{ label, onActivate, id?, title?, disabled? }`，按钮 `data-action=id` |
| `PropertyRow.controlClassName` | 业务定位器（如 `bio-properties-beta-input`） |
| `PropertyGroup.subgroups` | `{ id, title, description?, note?, rows, dataset? }`；渲染为 `th colspan=2 scope=colgroup`，`note` 为跨列备注行 |
| `PropertyInspector.capabilities` | `{ editable, validate, dirty, subgroups, actions, preserveFocus }` 静态标记 |

### 1.2 提交/取消语义

- `text` / `number`：`input` 只标脏；`change`（失焦）、Enter 提交；Esc 撤回上次提交值。
- `select` / `checkbox`：`change` 立即提交；校验失败把控件回滚到上次提交值并显示错误。
- 提交成功：控件值规范化为提交值，脏标记清除，调用行级 `onChange`（缺省全局）。
- 提交失败：不调用 `onChange`；错误显示在行内（`role=alert`、`aria-invalid`、
  `aria-describedby`）；文本草稿保留，跨 `update()` 不丢。
- **去重**：值未变且没有草稿时 `change` 是 no-op——浏览器在 number 输入里按 Enter
  会再次派发 `change`，不去重会让一次编辑变成两条 undo。
- 外部 `row.error`（服务端原文）与组件内校验错误分开：合法输入不会悄悄清掉
  服务端错误；行内错误优先显示本地校验。

### 1.3 焦点 / 滚动 / 草稿

`update()` 重绘行之前记录：

1. 焦点所在的行 id、控件类型与选区；
2. 本组件与最多 5 层祖先容器的 `scrollTop/scrollLeft`；
3. 每行的草稿（未提交文本）。

重绘后按顺序恢复滚动 → 焦点（`focus({ preventScroll: true })`，不把用户滚走的
视口拽回编辑行）→ 草稿。宿主面板"先画新树、再 `replaceChildren`"会把焦点短暂
移到 `body`，所以还排一个微任务：只有焦点确实落回 `body` / 已被移除的元素时才
再还一次焦点，不抢用户的其它点击。

## 2. 结构属性面板迁移

### 2.1 迁移清单

| 位置 | 迁移前 | 迁移后 |
|---|---|---|
| `client/properties.js` 几何页 β | 只读行（P7.3.2 后无输入框） | 检查器 number 行（°），提交走 `submitMemberOrientation` |
| 几何页偏心 | 只读摘要 `i (…) · j (…)` | 跨列分组 `端部偏心（局部坐标）` + 6 个 number（mm），按当前局部系换算成全局 offsets |
| 物理页面行为 | 只读行 | 检查器 select，提交走 `submitMemberSurfaceBehavior` |
| 荷载页 | vnode 语义表（只读） | 检查器跨列分组（样式 / 工况 / 条目），条目带「编辑」动作打开既有荷载编辑器 |
| 其余几何 / 物理字段 | 只读 | 只读（不扩大 P7.3.2 的可编辑范围） |

### 2.2 业务命令与 undo

- β / 偏心 / 面行为：复用 `submitMemberOrientation` / `submitMemberSurfaceBehavior`
  （`POST /api/struct/members`），服务端 `edit()` 一次事务 = 一条 undo；
- 荷载条目：复用 `openLoadEditorDialog({ initial })`，保存走
  `POST /api/struct/loads { action:'update' }`，同样一条 undo；
- 失败（服务端 4xx / 网络 / 模型锁）只写行内或对话框错误，**不调用 `refresh()`**
  （服务端没写，文档不变）；
- 连续提交走 `view.ui.enqueue` 串行队列，保证请求顺序 = 用户操作顺序。

### 2.3 边界（有意不做）

- **多选不内联编辑**：每根构件有自己的局部系，一个输入框统一改会把方向写错；
  批量仍走「指定」页对话框（逐根换算）。
- **模型锁定**：不构造编辑行（提交闸门与服务端仍会再拒一次）。
- **荷载值不在表里内联改**：一条荷载是多个分量/坐标系/位置，单值输入框会把
  "改哪个物理量"变成猜测；「编辑」打开既有编辑器，业务语义与校验都在原处。
- **顶层（无样式归属）荷载**没有 `patternId`，既有编辑器按样式定位，这里不
  编造入口。
- **面行为三角面**不给 `none`（45° 屈服线按矩形四边推导），与「指定」页一致。

## 3. 回退矩阵

| 宿主 | 检查器 | 行为 |
|---|---|---|
| 新宿主（本分支 bio-ui） | `capabilities.editable === true` | 几何/物理/荷载走可编辑检查器 |
| 旧宿主（P319 检查器，无能力标记） | 有 `PropertyInspector` | 只读检查器 + 「去『指定』修改」引导 |
| 更旧宿主（无 `api.ui` 原语） | 无 | 原 vnode 只读表 + 引导 |
| 锁定 / 多选 / 非构件 | — | 只读行 |

## 4. 单测

| 文件 | 覆盖 |
|---|---|
| `bio-ui/src/property-inspector.test.ts` | 原有 P319 4 条 + P330 9 条：可编辑 unit/step/min-max、脏值/Esc/Enter/onDirtyChange、行级校验零写入（错误 aria/role/草稿）、number 非数字/上下限、select/checkbox 失败回滚、update 保留草稿/焦点/滚动、跨列分组+备注+动作、commit/cancel/focusRow/能力标记、Enter+change 去重 |
| `client/test/properties-inspector.test.js` | 单选才可编辑、β/偏心/面行为编辑行的形状与校验、β 一次请求、失败零写入与行内错误、锁定零请求、偏心局部→全局换算与清零、面行为 select（三角面过滤）、荷载表分组/备注/动作、编辑动作打开既有编辑器、锁定/无对话框/顶层荷载不给入口 |

## 5. 真机验收（P330）

`docs/ui-mockups/real/p330-acceptance.mjs` → **84 / 84 PASS**，日志
`p330-verify-log.txt`。三段：

1. `struct` 几何页：能力标记、β number + 单位、6 个偏心 number（step/单位）、
   跨列分组；β=90° 只发一个 `/api/struct/members`（弧度写入）、一次 undo 回原值；
   空 β 行级拒绝（零请求、文档不变）；路由注入 400 → 行内原文、文档不变；
   偏心 100 mm → 全局 offsets 非零、一次 undo 清除；重绘后焦点仍在 β 行。
2. `struct` 荷载页：样式分组行（`data-role="load-group"`）、工况备注、条目值、
   「编辑」打开既有编辑器并预填 -60 kN；空值禁用「确定」且零请求；路由注入 400
   → 页脚原文、文档不变；改 -80 只发一个 `/api/struct/loads`，一次 undo 回 -60。
3. 页面内 harness：200 行大表、分组行 `scope=colgroup/colspan=2`、`data-role`、
   备注行跨列、step/min/max/单位、动作按钮、脏值/提交/取消、校验零写入、
   `update` 后草稿/焦点/滚动（420）保持、readonly 行无输入框。

## 6. 回归

| 脚本 | 结果 |
|---|---|
| p235 | 73 / 73 PASS |
| p295 | 54 / 54 PASS（0 SKIP / 0 FAIL） |
| p313 | 71 / 71 PASS |
| p316 | 155 / 155 PASS |
| p319 | 60 / 60 PASS（属性面板仍走 PropertyInspector） |
| p324 | 83 / 83 PASS（材料树 / 底栏虚拟表 / 属性面板） |

## 7. 未迁移 / 风险（如实）

1. **属性面板重新开放了三类编辑**：P7.3.2 曾把属性面板改为完全只读。P330 只对
   β / 偏心 / 面行为恢复内联编辑（其余字段仍只读 + 引导），且只在宿主声明
   检查器能力时启用；这是**产品边界变化**，回归脚本按"这类行可编辑"验证。
2. **大表没有虚拟化**：检查器仍是"全部行建 DOM"。200 行的验收只证明滚动/焦点/
   草稿跨重绘稳定；数千行属性表需要分页或虚拟窗口，本轮不做（属性面板实际
   行数 < 30）。
3. **荷载表编辑不是单元格内联**：一条荷载多分量 + 坐标系 + 位置，单元格内联
   会把"改哪个量"变成猜测；编辑走既有对话框（一次编辑一条 undo）。
4. **荷载对话框关闭后焦点不一定回到「编辑」按钮**：保存会触发文档刷新、检查器
   重建，对话框的"关闭还焦点"检测到打开者已被替换就放弃（P325 语义：已卸载
   的打开者不抢焦点）。面板焦点在标量编辑路径上已由检查器保持。
5. **面行为只做了行内 select**：服务端派生错误仍通过行内 `error` 显示；面积
   几何 / 倾斜 / 三角面的说明文案仍在只读区，未搬进检查器。
6. **检查器不支持异步 `validate`**：需要服务端判定的规则仍走提交后的 `row.error`；
   本轮没有把"输入中实时请求服务端"引入受控组件。
7. **p101 等既有失效脚本未改**：与 P319/P324 记录一致，本轮只保证列出的回归脚本。
