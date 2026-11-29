# P203 AI CAD 工具阶段 3（网格 / 3dm）

> 状态：**完成（2026-11-29）**
> 关联：[p202-ai-tools-phase2.md](p202-ai-tools-phase2.md)、[p201-remesh-ui.md](p201-remesh-ui.md)、[p182-3dm.md](p182-3dm.md)。
> 验收：`docs/ui-mockups/real/p203-acceptance.mjs`（85/85）。

## 1. 工具表 43 → 52

新增 9 条：
- 网格 7：`mesh_measure`（read）、`mesh_boolean`、`mesh_simplify`、`mesh_repair`、`mesh_remesh`、`mesh_export`、`mesh_import`（写文档各一条 undo）
- 交换 2：`export_3dm`（只读/下载）、`import_3dm`（**irreversible**，整份替换文档，需确认）

参数：objectId 必须是文档网格 `ms-*`；op/format 枚举；ratio 0.05–0.95；base64 解码后 ≤8 MB；错误 `{ok:false,error}` 原文。

## 2. 实测（p203 85/85）

- 两个重叠 0.5 m 立方体网格：measure（体积 1/面积 6/12 三角/流形）→ boolean union 体积 **1.5**（源保留，一条 undo）→ remesh 12→**292** → simplify 0.5 292→**146**（undo 恢复）→ repair 脏网格焊 **28** 顶点（一条 undo）；
- mesh_export STL / export_3dm 触发真实浏览器下载（bytes 与文件大小一致，返回值不含 base64）；
- import_3dm 未确认被注册表拦（`requiresConfirmation`、文档不变）；确认后整份替换（对象/图层/单位、历史深度 0、warnings）；坏字节报错不碰文档；
- 491 client tests；0 非预期 error/0 pageerror/0 原生弹窗。

## 3. 限制

- **glTF 未添加**：没有对应 HTTP 路由（`bio-gltf` 是库），按要求不新增；
- `import_3dm` 不可撤销靠 impact 闸门（AI/用户确认），工具自身不弹窗；
- `mesh_export` filename 取内核建议名（只保证扩展名）；
- 服务端 `/api/geo/ai/tools` 那套仍未并入 AI 的 `/api/tools`；客户端 52 条已覆盖全部同名能力，故差异只剩 `create_planar_surface`（阶段 2 已加客户端）。
