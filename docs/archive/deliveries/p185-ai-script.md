# P185 几何 AI 工具 + 脚本（M8）

> 状态：**完成（2026-11-29）**（工具/脚本层；LLM 接线未做）。
> 关联：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M8。
> 验收：`docs/ui-mockups/real/p185-acceptance.mjs`（63/63）。

## 1. 脚本事务
`POST /api/geo/script {actions:[create|update|delete]}`：
- 在局部文档按顺序试算，全部成功才 **一次 #commit**；失败零写入；整次一条 undo；
- `create` 复用 createObjects（id/计数器/当前层）；`update` 复用 updateObjects；`delete` 复用引用保护；
- 同一删除集合内部互引不算“仍被引用”，可一次删线+删点；
- 空 actions 不产生历史。

## 2. AI 工具表/调用（10 项）
`GET /api/geo/ai/tools` → 每项 `{name,description,inputSchema,impact}`：

| impact | 工具 |
|---|---|
| read | `cad.get_state`、`cad.list_objects` |
| create | `cad.create_point`、`cad.create_line`、`cad.create_circle`、`cad.create_spline`、`cad.create_planar_surface`、`cad.create_extrude_surface`、`cad.run_script` |
| destructive | `cad.delete_objects`（必须 `confirm:true`） |

`POST /api/geo/ai/call {tool,args,confirm?}`：
- read 返回状态/对象摘要；create 走批量一条 undo；destructive 未确认 **409 `geo-confirm-required`**（message 列出 id/数量）；
- 未知工具 404、参数 400、引用/语义 422、capability 503。

## 3. UI
- `cad3d.geo.script` 运行脚本…：JSON actions 对话框（示例/填入示例），成功 notify ids/undo；
- `cad3d.geo.ai-tools` AI 工具…：工具下拉 + args JSON + confirm 勾选；服务端 409 原文内联；
- 两者未加载/忙禁用。

## 4. 实测（p185 63/63）
- 工具表 10 项；AI 线长 **5**；AI 圆 r=**2**、圆心 [10,0,0]；拉伸轮廓周长 10+向量 4 → 侧面积 **40**；
- 删除未确认 409 且对象仍在；确认后删除一条 undo；
- 脚本 create 3 点 + update + delete → 一条 undo 全部还原（pt-2 回来、pt-1 回 [0,0,0]、新建点消失、depth 回 8）；
- 空 actions 不写历史；引用非法 422 零写入；UI 脚本/工具对话框可跑示例；
- store 42 + geo-api 55 + client 265 = 362 tests 全绿；typecheck/styles 0。

## 5. 边界

- **未接 LLM**：本批只提供工具表 + HTTP 调用面（供 AI 插件/外部 agent 调用）；自然语言到工具调用的接线未做。
- 脚本 `update` 只能改提交前已存在对象；同脚本内 update 本次 create 的对象会 404（拆两条脚本）。
- 脚本 delete 未知 id 404；引用保护 409。
- DWG 3D 未做（无许可库）；glTF 未做；M7 的 CPlane/命令行/斑马/剖切未做。
