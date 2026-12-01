# P325 真机验收：对话框全域覆盖 + 2D 图层色持久化 + CAD3D 错误条

> 脚本：`p325-acceptance.mjs`；日志：`p325-verify-log.txt`。
> 设计说明：`docs/design-system-p325-coverage.md`。

## 运行

```bash
pnpm run build
node docs/ui-mockups/real/p325-acceptance.mjs
```

脚本按顺序自起三段隔离的演示服务（独立 `/tmp/p325-acc-*` 数据目录与随机端口）：

| 阶段 | profile | 覆盖 |
|---|---|---|
| ① | `struct` | 12 个结构工作台对话框统一走平台壳：标题/正文/页脚/`role=dialog`、尺寸档宽度、页脚 Button 原语、Esc 关窗、单实例、说明行、正文滚动容器且无横向滚动 |
| ② | `cad-only` | 2D 命令坞壳（P319 回归）；图层颜色：改色 → 快照 → 色块 → 另存 DXF → **服务端按文件回读** → 刷新页面重开仍保留；页面内 harness 验证壳的尺寸档 / 滚动 / `role=alert` 错误条 / **焦点归还** |
| ③ | `arch-scheme` | CAD3D 剖切对话框：平台壳、不再自建 `.bio-geo-inline-error`；非法输入 → 平台错误条（`role=alert` + `aria-invalid` + 不关窗 + 零写入）；改对后提交关窗；单实例 + Esc |

## 结果

**97 / 97 PASS**，三段均 **0 非预期 pageerror / console error**。
（`cad-only` / `arch-scheme` 的 `/api/struct/state` 503 是既有预期探测：这两个
profile 未装配 struct 插件；脚本按 URL 单独忽略，不计入错误。）

关键断言摘录：

- `PASS ① 「阵列」走统一壳（标题/正文/页脚/role）`
- `PASS ① 「工况」宽度落在档位内（bio-dialog--wide=720，实测 722）`
- `PASS ① 同一命令重复打开只有一份窗口（单实例）：1`
- `PASS ① 对话框正文是滚动容器（overflow:auto，长内容可滚）`
- `PASS ② 命令坞走 CommandDock 壳（.bio-ui-command-dock）`
- `PASS ② 图层改色成功：图层「梁」颜色：#12ab34`
- `PASS ② DXF 图层表保留真彩色（#12ab34）：{"name":"梁","rgb":"#12ab34"}`
- `PASS ② 刷新后重新打开该图纸成功`
- `PASS ② 重开图纸后图层颜色仍在（不是会话级）：#12ab34`
- `PASS ② 壳：关闭后焦点回到打开者（focus restore）`
- `PASS ③ 不再自建 .bio-geo-inline-error`
- `PASS ③ 平台错误条显示可操作原因：偏移（m） 不是有效数字，请输入米制小数。`
- `PASS ③ 非法输入零写入（对象数不变）`
- `PASS ③ Esc 关闭几何对话框`

## 未覆盖 / 已知限制

- **CAD3D 命令坞未迁**（P325 的 C 项明确不做，见设计说明 §6）：本脚本 ② 的
  命令坞断言只覆盖 2D；3D 命令坞保持 P302/P319 的现状。
- 结构对话框的**业务错误仍各自内联**（本轮只统一"打开方式"与壳能力）。
- 旧脚本 `p169` / `p201` 等仍按 `.bio-geo-inline-error` 定位，需改为
  `.bio-dialog-error`；本轮要求的回归脚本不依赖它。

## 回归

见 `docs/design-system-p325-coverage.md` §5（p235 / p289 / p294 / p297 /
p298 / p301 / p314 各自 `*-verify-log.txt`）：

| 脚本 | 结果 |
|---|---|
| p235 | 73 / 73 |
| p289 | 105 / 105 |
| p294 | 62 / 62 |
| p297 | 69 / 70（1 项 main 既有：P312 已把网格导入/导出移出 Ribbon，脚本未同步） |
| p298 | 84 / 84 |
| p301 | 65 / 65 |
| p314 | 149 / 149（工具数 62 → 63） |
