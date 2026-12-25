# P6.1 DXF 导入验收证据

- 日期：2026-11-27
- 分支：`feat-p6-dxf`（基于 `main` 6928737；worktree `bio-wt/p6-dxf`）
- 契约：[ADR-0031](../adr/0031-dxf-import.md)
- 交付说明：[docs/archive/deliveries/p6.1-dxf-import-delivery.md](../../archive/deliveries/p6.1-dxf-import-delivery.md)
- 上游内核：`draft-rs` 的 `pkg/draft_io.js`（wasm；**draft-rs 未修改**）

## 1. 复现命令

```bash
cd /home/zhuoju36/software-automation/bio-wt/p6-dxf

pnpm run build          # → build.txt
pnpm run typecheck      # → typecheck.txt
pnpm run check:styles   # → check-styles.txt
pnpm test               # → pnpm-test-summary.txt

# 真机验收（自起服务 5189 + 隔离 /tmp 数据；DRAFT_MODULE 指向 draft-rs pkg）
node docs/ui-mockups/real/p111-acceptance.mjs
# → p111-acceptance-log.txt（93 项 PASS/FAIL）、
#   docs/ui-mockups/real/p111-01…05*.png
```

单包（本轮新增测试）：

```bash
node --test packages/bio-struct-from-draft/src/*.test.ts
node --test examples/bio-demo-web/src/dxf-import.test.ts
node --test packages/bio-plugin-struct-workbench/client/test/dxf-import-dialog.test.js
# → package-tests.txt
```

## 2. 结果

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm run build` | ✅ 通过 | [build.txt](build.txt) |
| `pnpm run typecheck` | ✅ 通过（21 个 tsconfig.test + 3 个检查脚本） | [typecheck.txt](typecheck.txt) |
| `pnpm run check:styles` | ✅ 新增违规 0 | [check-styles.txt](check-styles.txt) |
| `pnpm test` | ✅ 3022 / 289 / 887 / 658（pass 3001 / fail 0） | [pnpm-test-summary.txt](pnpm-test-summary.txt) |
| `p111-acceptance.mjs` | ✅ **93/93 PASS** | [p111-acceptance-log.txt](p111-acceptance-log.txt) |
| 新增单测 | ✅ 26（转换层）+ 15（端点）+ 14（客户端） | [package-tests.txt](package-tests.txt) |

## 3. 验收覆盖（真机，逐项 PASS 见日志）

- **夹具**：`draft_io.write_dxf` 生成 mm 单位 DXF（4 梁 + 2 柱 + 1 圆 + 1 闭合
  多段线 + 重复线 + 相差 0.5 mm 的端点 + 1 连接 + 文字 + 点），13 个图元、
  51009 字节。
- **预览**：框架 26 / 连接 1 / 吸附 2 对 / 去重 2 段 / 跳过 2 个 / 弦高
  9.607 mm；按层统计逐层核对；预览不写文档。
- **拒绝路径**：坏 base64（400）、超过 20 MB（413）、锁定（422 + 解锁指引）、
  候选文档校验失败（422 + `section-missing`，不写）、无可导入内容（422）——
  文档始终 4 构件。
- **真浏览器**：文件页「导入 DXF…」→ 图层表 7 层 → 映射 → 预览 → 确认导入
  （截图 `p111-01`、`p111-02`）；导入后 30 构件 + 1 连接，坐标精确到 1e-6 m
  （梁 / 圆弧首段 / 闭合段 / 连接刚度逐个断言）；模型树（框架 30、约束 1、
  BEAM-F1）与构件表（#12）显示（截图 `p111-03`）。
- **一次撤销**：26 构件 + 1 连接全部回退（4 构件、连接键消失），撤销标签
  「导入 DXF」（截图 `p111-04`）。
- **求解**：再导入（只映射梁/柱/连接）→ 2 个固定支座 + F 点 +10 kN →
  `/api/solve` 200，max|u| = 1.074 mm，无 `MATRIX_SINGULAR`；结果表显示恒载
  （截图 `p111-05`）。
- **内核缺失**：第二台没有 `DXF_MODULE` 的服务照常启动（profile / state /
  open 全 200），导入端点 503 并给出构建/配置步骤。
- **控制台**：浏览器 0 非预期 error，页面 0 意外 4xx/5xx。

## 4. 截图

| 文件 | 内容 |
|---|---|
| [p111-01-dxf-layer-mapping.png](../../ui-mockups/real/p111-01-dxf-layer-mapping.png) | 文件页「导入 DXF…」对话框：单位 / 吸附容差 / 分段 + 图层映射表 |
| [p111-02-dxf-preview-report.png](../../ui-mockups/real/p111-02-dxf-preview-report.png) | 预览报告：框架 26 / 连接 1 / 吸附 2 对 / 去重 2 / 弦高 / 按层统计 |
| [p111-03-after-import-tree.png](../../ui-mockups/real/p111-03-after-import-tree.png) | 导入后模型树：框架 30、约束 1 |
| [p111-04-after-undo.png](../../ui-mockups/real/p111-04-after-undo.png) | 一次撤销后：回到 4 构件、导入构件消失 |
| [p111-05-solved-results.png](../../ui-mockups/real/p111-05-solved-results.png) | 加支座 + 荷载后求解结果（恒载 1.074 mm，结果表） |

## 5. 已知限制

见 ADR-0031 §偏差与交付说明 §5：2D 无真实 Z、闭合多段线依赖重复首顶点、
面/特殊点不在 P6.1、DWG 不承诺、不猜截面材料。
