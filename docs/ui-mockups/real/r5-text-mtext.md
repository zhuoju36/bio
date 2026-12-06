# R5 真机验收：二维文字对齐 / MTEXT 多行

> 范围：`bio` 的 CAD 二维视口 + `draft-rs` 的 DXF 读写。
> 不改：选择/框选/十字光标、标注样式表、geom-rs、bio-3dm/bio-geo（并行 R5）。

## 改动

### draft-rs（draft-io）

- **TEXT**：读 72/73（水平/垂直对齐）、11/21/31（对齐点）、7（样式）、
  40/41/50/51，输出 `halign` / `valign` / `alignmentPoint` / `rotation` /
  `oblique` / `widthFactor` / `textHeight` / `style`。
  没有 11 组码时 `alignmentPoint = 插入点`。
- **MTEXT**：`EntityType::MText` 不再落 `other`，输出新 kind `mtext`：
  `text`（1/3 拼接；`\P` 转换行、空行保留）、`points`（插入/附着点）、
  `textHeight`、`width`（参考宽度）、`rotation`、`attachment`（1–9）、
  `style`、`widthFactor`（文字样式的宽高比，只读派生）、`lineSpacing`（缺省
  1）、`direction`（1/3/5）。
- **写出**：TEXT 对齐字段原样写回（缺省对齐不写 11 组码）；MTEXT 写回正文/
  位置/字高/参考宽度/旋转/附着/行距/方向/样式。MTEXT 的悬空样式引用**报错**，
  由 bio 在保存前回退 `Standard` 并给 warning。

### bio

- `bio-draft`：`DRAFT_ENTITY_KINDS` 增 `mtext`；`DraftEntity` 增
  `halign` / `valign` / `alignmentPoint` / `lineSpacing` / `direction`，
  并复用 `textHeight` / `widthFactor` / `oblique` / `attachment` / `width`。
  解析逐字段降级、保存序列化、样式引用校验都覆盖 `mtext`。
- `bio-plugin-cad/client/text-layout.js`（新）：纯排版模块——TEXT 9 种对齐、
  对齐/适应两点跨度、MTEXT 拆行 + 中文按字符/英文按词的贪心换行、附着点
  1–9、行距、世界包围盒与命中距离。绘制、包围盒、拾取共用同一份规则。
- `paint.js`：TEXT/MTEXT 使用真实对齐点与多行范围；字高 = 世界高度 × 视口
  比例（1px 只是防零字号，不再有固定屏幕下限）、宽高比横向缩放、旋转
  （世界角→画布角取负）、倾斜剪切。
- 命中/包围盒：`entityBounds` / `distanceToEntity` / `entityPoints` 对
  text/mtext 用文字块矩形（含旋转与多行范围）；移动/夹点拖动会同步平移
  `alignmentPoint`。
- 属性面板：显示种类、对齐、对齐点、附着点、参考宽度、行距、方向、字高、
  旋转、宽高比、倾斜；可直接修改并“应用排版”（一次撤销）。
- 块内 TEXT/MTEXT 展开保留字高/样式/对齐；块属性（ATTRIB）显示文字用
  10 个图纸单位的字高（原先落到 300 缺省值，既遮图又撑大拾取范围）。

## 测试

- `draft-rs`：`cargo test -p draft-io` 全绿；新增
  `crates/draft-io/tests/text_mtext.rs`（TEXT 9 种对齐、3/4/5 + 顶对齐、
  无对齐点回退、MTEXT `\P`/空行/中文/1+3 拼接、附着 1–9、往返字段一致、
  悬空 MTEXT 样式报错）。
- `bio`：`node --test packages/bio-draft/src/*.test.ts` 96 通过；
  `node --test packages/bio-plugin-cad/client/test/*.test.js` 56 通过；
  `node --test packages/bio-plugin-cad/src/*.test.ts` 37 通过。
  新增 `bio-draft/src/text-mtext.test.ts`、`client/test/text-mtext.test.js`。
- `tsc -b` / `pnpm run typecheck`：0（含 R5 并行改动最终收敛）。
- `check-design-tokens`：新增违规 0，未改基线。

## 真机（5291，cad-only，DRAFT_MODULE）

启动：

```bash
BIO_DATA_DIR=/tmp/bio-cad-text-data PORT=5291 BIO_PROFILE=cad-only \
DRAFT_MODULE=<repo>/draft-rs/pkg/draft_io.js node server.ts
```

夹具 `cad-text-demo.dxf`：外框 + 8 条 TEXT（左/中/右/顶/中间/旋转 30°/
倾斜 15° + 宽高比 0.8/对齐/适应）+ 3 条 MTEXT（多行中文自动换行、空行、
附着 1/5/9、行距 1.2/1.5、旋转 15°）。

结果：

- 导入后文字位置/对齐/旋转/宽高比/倾斜与 DXF 一致；MTEXT 多行、中文自动
  换行、空行、附着点 1/5/9、行距均生效。截图 `/tmp/cad-text-import.png`。
- 通过命令栏 + 画布点击新建 TEXT，再在属性面板改“水平对齐=中、垂直=中、
  字高 18、旋转 30°”，重绘后位置正确（`/tmp/cad-text-aligned.png`）。
- 面板进一步改“右对齐/垂直中/字高 22/旋转 15°/宽高比 1.4/倾斜 5°”，
  文档字段与画面同时更新（`/tmp/cad-text-panel-edit.png`），撤销一次可还原。
- `pageerror = 0`；console 只有一条 cad-only 下 `/api/struct/state` 的 503
  （结构插件未装配，与本功能无关）。证据 `/tmp/cad-text-result.json`、
  `/tmp/cad-text-panel-result.json`。

## 已知限制

- MTEXT 的 `widthFactor` 来自文字样式（DXF 没有逐图元宽高比），修改它需要
  改样式；属性面板对 MTEXT 显示为只读派生值。
- 格式码（`\f` / `\H` / 堆叠等）不解析，按原样显示；字体缺失由浏览器
  fallback，不伪造 SHX 精确字形。
- MTEXT 的旋转用 DXF 11 方向向量读写；`\P` 与 `\n` 的语义往返一致，
  但正文里字面 `\P` 会被当作换行（DXF 的段落标记语义）。
- TEXT 对齐/适应按插入点与对齐点两点实现（AutoCAD 语义）；没有 11 组码的
  旧文件仍按插入点定位。
