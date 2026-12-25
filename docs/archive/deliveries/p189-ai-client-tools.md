# P189 CAD 客户端 AI 工具注册（M8 收口）

> 状态：**完成（2026-11-29）**
> 关联：[p185-ai-script.md](p185-ai-script.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M8。
> 验收：`docs/ui-mockups/real/p189-acceptance.mjs`（70/70；脚本已迁移到 v4 坐标语义）。

## 1. 工具表（10 个 cad.*）

| impact | 工具 |
|---|---|
| read | `cad.get_state`、`cad.list_objects`、`cad.get_selection` |
| reversible | `cad.create_point`、`cad.create_line`、`cad.create_circle`、`cad.create_spline`、`cad.create_extrude_surface`、`cad.run_script` |
| irreversible | `cad.delete_objects` |

- 定义在 `client/geo-ai-client-tools.js`（纯逻辑、可注入 session），通过宿主 `api.tools.register` 注册；
- 创建走 `createBatch/create`（v4 曲线坐标直写、一条 undo）；删除走脚本事务（一条 undo）；
- 服务端失败 message 原文透传；注册 disposer 在卸载时释放；
- 调试钩子：`__cad3dGeo.aiTools()`、`callAiTool(name,args)`。

## 2. AI 合并层（真机确认）

- `bio-plugin-ai` 的合并工具表读到 **客户端 10 · 服务端 0**，AI 面板「本轮上下文」显示 10 个 `cad.*` chip；
- 未配置 provider 时面板显示“未配置 API Key”，不发起模型调用（配置 provider 后模型可直接调用这些工具）。

## 3. 实测（p189 70/70）

- `aiTools()` ≥10、impact 分类正确；
- `callAiTool` 建点/线（长 5）/圆（r=2）/样条/拉伸面（侧面积 40），读写一致且各一条 undo；
  v4 下直线/圆/样条只返回自身 1 个对象（端点/圆心/拟合点自带坐标），拉伸面 `profile`
  指向服务端同批生成的闭合 4 点轮廓折线；
- 删除未确认：注册表返回 `requiresConfirmation=true`、`impact=irreversible`，文档不动；`confirmed:true` 后删除成功、一条 undo；
- `run_script` 建 2 点一条 undo 且 undo 还原；`get_state/list_objects/get_selection` 正常；未知工具/坏坐标可读错误；
- 322 client tests 全绿；build/typecheck/styles 0；0 pageerror，控制台仅预期 503（arch-scheme 无结构探针）。

## 4. 限制

- **未配置真实 provider**（环境无 API Key），因此验收只到“工具表可见 + 注册表可执行”，未让模型实际调用；
- `ParamShape` 无 union：`cad.create_line` 的 start/end 只声明坐标数组，点 id 形式可 handler/注册表调用但模型侧会拒绝字符串；
- `layerId` 参数传非当前层会返回可操作错误（服务端对象创建只进当前层）；
- 删除确认在注册表/AI agent 层，工具 handler 看不到 `confirmed`；
- 3MF、DWG、M2b join/投影、M3 曲面修剪仍未做。
