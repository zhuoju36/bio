# @building-in-one/bio-plugin-struct-drawings

结构制图插件：在 struct profile 增加 Ribbon「绘图」页签与「结构体系构成图…」命令，
按**显式编组**分层轴测生成 A3 黑白工程图，导出 SVG / DXF / PNG。

- 独立插件：`client/index.js` 只通过宿主 facade 注册 Ribbon 页签/命令；服务端
  `src/index.ts` 是最小空组件，不注册服务、不开路由。
- 导出型工具：每次打开只读当前结构项目（`GET /api/struct/document.json`），
  在浏览器里生成；**不写项目文档、不保存图定义、不改模型**。
- 只列 `membership === 'explicit'` 的编组，默认全部不选；楼层等 `resolved`
  编组不出现。当前版本只绘制 `kind === 'frame'` 的构件；非框架成员会明确
  提示并跳过，不静默当成 0。

## 交互

1. 「绘图」→「结构体系构成图…」打开对话框；读取当前项目并列出显式编组。
2. 勾选编组（按勾选顺序自下而上组成 A/B/C… 层序；可用 ↑/↓ 调整，重叠构件
   归属层序靠下的编组，不重复绘制）。
3. 选择表达方式、方位角/俯角、层间间距、图名/图号/日期、PNG DPI。
4. 「生成预览」显示整页 A3；「导出 DXF / PNG / SVG」触发真实文件下载。

编组选择每次默认全部不选；视角/表达/间距/PNG DPI/图名/图号会记在
`localStorage` 的 `bio.struct-drawings.settings.v1`（读写失败自动回退默认）。
日期不记，默认当天。

## 图面口径

- A3 竖版 297 × 420 mm，白底黑线；正交轴测，默认方位角 **40°**、俯角 **35.3°**
  （40° 可避开 45° 网格重叠），Z 保持竖向；图面右上标注当前方位/俯角。
- 每组按原始 Z 投影后按选定层序爆炸展开，默认层间间距 **30 m**（投影单位）；
  视图自上而下堆叠，层序自下而上 A/B/C…。层间位移是制图表达，不代表真实
  标高或安装顺序。
- 中心线：每杆一条轴线，线宽按层序区分（0.45/0.30/0.20/0.15… mm）。
- 真实截面外轮廓：从 `frameSections[].parts[0].width/height` 取外框；按局部
  水平/竖向轴取方，每杆 12 条盒体棱线投影，**未消隐**；线宽更细
  （0.25/0.18/0.13/0.10… mm）。模型没有绕杆轴转角，按水平/竖向局部轴取方；
  非 box / 缺尺寸截面退化为外接矩形并在备注/诊断/界面提示。
- 图面含图框、页眉、编组括号/圆圈标签、轴三角、编组统计表（动态 3/4 组以上，
  行高与字号自适应）、标题栏（含“绘制 BiO 自动生成”）、备注。文案明确
  “示意、不按比例、不用于施工”，不含“样例”字样。
- 标题栏工程名称取 `document.name`；图名默认「结构体系构成图」；图号默认
  `S-COMP-01`；比例「示意，不按比例」；日期默认当前日期。
- 统计的构件数、长度、原标高、主要截面全部基于**实际画出的成员**（已跳过
  非框架/无效构件并去除组间重叠）。

## 导出

- **DXF**：R2000（AC1015）ASCII，模型空间 A3 页面坐标（mm，Y 向上）；图层
  `FRAME` / `RULE` / `TABLE` / `NOTE` / `TEXT` 与各组 `A-FRAME`…，图层线宽随
  表达方式区分；中文文字用 CN 样式。
- **PNG**：浏览器 canvas 渲染**整页** SVG（含图框/表格/标题栏），150/200/300 dpi，
  默认 200；像素尺寸按 297 × 420 mm 换算（200 dpi ≈ 2339 × 3307）。
- **SVG**：A3 viewBox、黑白线稿，可作为预览与可选导出。

## 模块

| 文件 | 内容 |
|---|---|
| `client/composition.js` | 纯 JS 生成核心：投影、编组选择/去重、动态版面、SVG/DXF、统计与诊断 |
| `client/composition-dialog.js` | 对话框：加载/空态/错误/生成/导出；可注入 fetch/storage/download/renderPng |
| `client/png.js` | 整页 SVG → PNG（canvas）、A3 DPI 像素尺寸 |
| `client/download.js` | Blob + `<a download>` 下载、文件名清理 |
| `client/settings.js` | 非编组参数记忆（localStorage，可选） |
| `client/ui.js` / `client/styles.js` | 最小 DOM 适配与 `--bio-*` token 样式 |
| `client/i18n.js` / `client/messages.js` | `struct-drawings` 命名空间词条（zh-CN / en-US） |

## 开发

```bash
pnpm --filter @building-in-one/bio-plugin-struct-drawings run build
pnpm --filter @building-in-one/bio-plugin-struct-drawings run test
pnpm --filter @building-in-one/bio-plugin-struct-drawings run typecheck
```

测试在 Node 24 下运行（生成核心单测、假 DOM 对话框交互、DXF 结构断言等）；
真实浏览器验证需构建 demo 并以 struct profile 启动隔离实例。

## 已知限制

- 只绘制框架构件；面/实体/索等非框架成员跳过并报告。
- 不做全局遮挡/隐藏线消除（按需求刻意保留全部棱线）。
- 外轮廓只取 `parts[0]` 的外接矩形，不表达 I 形/圆管/组合截面的真实形状。
- 无杆件绕轴转角，按水平/竖向局部轴取方。
- 不新增服务端路由；数据依赖 `GET /api/struct/document.json`（需 workbench）。
- 导出文件在浏览器下载，不使用宿主文件系统 sink。
