# P6.4 DXF 导出的验证证据

- 分支：`feat-dxf-export`（worktree `bio-wt/dxf-export`，基于 `main` **f9fa242**）
- 契约：[ADR-0037](../adr/0037-dxf-export.md)
- 交付说明：[P6.4 DXF 导出交付](../../archive/deliveries/p6.4-dxf-export-delivery.md)
- 真机验收：[p117-acceptance.mjs](../../ui-mockups/real/p117-acceptance.mjs) +
  截图 p117-01…05 + [p117-verify-log.txt](../../ui-mockups/real/p117-verify-log.txt)

## 1. 验证命令与结果

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm run build` | 通过 | [build.txt](build.txt) |
| `pnpm test` | 3096 / 289 / 553 / 1011 / 708，**全 0 fail / 0 skip** | [pnpm-test-summary.txt](pnpm-test-summary.txt) |
| `pnpm run typecheck` | 通过（21 个 tsconfig.test + 3 个检查脚本） | [typecheck.txt](typecheck.txt) |
| `pnpm run check:styles` | 新增违规 **0** | [check-styles.txt](check-styles.txt) |
| `node docs/ui-mockups/real/p117-acceptance.mjs` | **109/109 PASS**，控制台 0 非预期 error | [p117-acceptance-log.txt](p117-acceptance-log.txt) |

测试基线（main f9fa242）：3073 / 289 / 553 / 994 / 695。本次增加：

- `packages/*/src/*.test.ts`：+23（导出转换 19 + 真实往返 4）；
- `packages/*/client/test/*.test.js`：+17（导出对话框 14 + 文件命令 / 客户端 3）；
- `examples/bio-demo-web/src/*.test.ts`：+13（端点契约 13）。

## 2. 转换层 / 服务端 / 客户端决策点

| 层 | 测试文件 | 项数 | 覆盖 |
|---|---|---|---|
| 转换 | `bio-struct-from-draft/src/export-dxf.test.ts` | 19 | 框架 / 面 / 体块棱 / 连接 / 支座 / 节点；三种图层；mm / precision；选择范围；空模型；3 角点；不可表达项；体块面 skipped；畸形输入；确定性；写盘 JSON |
| 往返 | `.../export-dxf.roundtrip.test.ts` | 4 | 导出 → `write_dxf` → `read_drawing`：图元 / 图层 / 2D 坐标 / `points3d` / `elevation` 一致；mm ×1000；三种模式图层数 |
| 服务端 | `bio-demo-web/src/dxf-export.test.ts` | 13 | 成功且字节可被读回；锁定只读；选择范围 / 未知 id；mm；三种图层；缺内核 503；缺 `write_dxf` 503；写失败 422；错误参数；空模型 422 |
| 客户端 | `client/test/dxf-export-dialog.test.js` | 14 | 表单 → payload；选中范围；base64 解码；成功下载；服务端拒绝；锁定可导出；无对话框 / 无下载 |
| 命令 | `client/test/file-commands.test.js` | +3 | 9 条命令注册；导出 payload / 下载；无对话框提示；`createFileClient.exportDxf` |

## 3. 真机验收（109/109）

脚本自起服务（端口 5179 / 无模块服务 5180，隔离 `/tmp/p117-dxf-*`），
用 `StructModelStore` 造混合模型：

- 框架 ×2（水平、可回读）；
- 面 ×1（四角点，z = 4）；
- hex8 / tet4 各 1（18 条棱）；
- 连接 ×1、支座 ×2、孤立节点 ×1；
- 显式编组 ×2（其中框架 #1 属于两个组）。

覆盖：

1. **导出全部** → base64 → `read_drawing`：46 图元 / 6 图层 / 7（含默认 `0`）；
   框架 / 面 / 体块棱 / 连接 / 支座 / 节点的二维坐标与 `points3d` 逐点可比；
   面 `elevation = 4`；体块面 skipped 10；notes 说明 Z 边界；
2. **mm**：坐标与 `points3d` ×1000；图层标高仍以米报告；
3. **三种图层模式**：kind / section（`FRAME-10`、`SURFACE-11`、无 `UNSET`）/
   group（`GROUP-1`、`GROUP-2`、`UNGROUPED`；多组取第一个并报告）；
4. **选择范围**：只导 #1，连接不导出，支座导出；
5. **错误参数**：scope / units / layerMode / 布尔 → 400；
6. **锁定只读**：锁定后导出仍 200；
7. **往返导入**：FRAME / LINK 回读（frames 2 / links 1），SURFACE + SOLID
   19 个图元如实记 `layer-ignored`；FRAME-F1 坐标回到 (0,0,0)-(6,0,0)；
   一步撤销回到 5 构件 / 1 连接；
8. **真浏览器**：文件页「导出 DXF…」→ 默认值截图 → mm / 按截面 / 含支座节点
   → 真实下载 → `read_drawing` 解析下载文件 → 选一根构件按「当前选中」导出 →
   空模型导出 422 且对话框显示可读错误并保持打开；
9. **没有 `DXF_MODULE`**：服务照常启动，导出 503 且文案给出构建 / 配置步骤；
10. **控制台 0 非预期 error**；页面唯一 4xx 是空模型导出的预期 422。

## 4. 截图

| 截图 | 内容 |
|---|---|
| [p117-01-export-dialog.png](../../ui-mockups/real/p117-01-export-dialog.png) | 导出对话框默认值（全部 / m / kind / 含连接） |
| [p117-02-export-options.png](../../ui-mockups/real/p117-02-export-options.png) | mm + 按截面 + 含支座 / 节点 |
| [p117-03-exported.png](../../ui-mockups/real/p117-03-exported.png) | 下载完成 + 成功提示 |
| [p117-04-selection-scope.png](../../ui-mockups/real/p117-04-selection-scope.png) | 当前选中构件范围 |
| [p117-05-empty-model-error.png](../../ui-mockups/real/p117-05-empty-model-error.png) | 空模型导出的可读错误 |

## 5. 已知边界

- P6.1 导入不消费 `points3d`，Z 仍由图层规则 `z` 给出（ADR-0037 D4/D9）；
- 体块只写线框，面进 `solid-face-not-exported`；
- 3DFACE / 面网格 / 图层样式 / DWG 明确不做；
- 3 角点面在运行时按 3 点闭合导出并记 note（当前文档契约仍是四角点）。
