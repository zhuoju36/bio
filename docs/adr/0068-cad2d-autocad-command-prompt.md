# ADR-0068：二维制图 AutoCAD 式逐步命令行引导对齐（`bio-plugin-cad`）

- **状态**：实施中（M1 已完成；M2 大部分已落地；M3 未做；2026-12-15 核对回写）
- **日期**：2026-12-12
- **影响**：`packages/bio-plugin-cad`（`command-line.js`、`command-provider.js`、`tools.js`、`viewport.js`、新增 `command-session.js` 状态机）、`bio-plugin-command` 选项 chips 契约复用

---

## 背景

`bio-plugin-cad`（「二维绘图」`cad-only`）已具备 AutoCAD 常用别名（`l`/`c`/`rec`/`pl`/`m`/`co`/`mi`/`ro`/`sc`/`f`/`cha`/`tr`/`ex`/`br` 等）、`x,y`/`@dx,dy` 坐标、空格/空回车重复上条命令与 `Esc` 取消，但实操手感与桌面端 AutoCAD 仍有四处主要断层：

1. **输入语法受限**：`resolveCommandInput` / `parsePointInput` 仅支持带逗号的 `x,y` 与 `@dx,dy`，不支持 AutoCAD 最高频的**直接距离输入**（光标定方向后直接敲 `5000`）、**极坐标**（`@5000<45` / `<45`）以及命令内**单字母子选项**（`C` 闭合、`U` 退上一点、`D` 直径、`R` 半径）。
2. **参数依赖设置/弹窗**：`scale`、`fillet`、`chamfer`、`divide`、`measure` 参数仍硬读设置或转弹窗，`rotate` 只能点选方向点而不能直接输入角度度数，`offset`（`O`）缺少命令行交互循环。
3. **修改命令缺少 Verb-Noun「先命令后选对象」**：`move` / `copy` / `mirror` / `rotate` / `scale` 在未选中图元时直接提示“先选中对象”，无法先敲命令再点选/框选后按 `Enter` 确认。
4. **提示行缺 `[选项(K)]` 可点击 chips 与输入回退**：`computePrompt()` 仅输出纯字符串，未接通可点击选项 chips 与 `Backspace` 退回上一步。

---

## 决策

按**三阶段**将 `bio-plugin-cad` 的命令交互与 AutoCAD 逐步引导模式对齐，保持纯逻辑状态机与 DOM/Canvas 渲染解耦：

### 阶段 1（M1）：增强命令解析 + 直接距离 / 极坐标 / `[选项]` Chips + 绘图内选项
1. 扩展 `command-line.js`：
   - 活动绘图/变换会话内识别**纯数字（直接距离 `5000`）**、**极坐标（`@5000<45` / `5000<45` / `<45`）**与**子选项词根（`c`/`u`/`d`/`r`/`t` 等）**；
   - `viewport.js` 在收到直接距离时结合当前光标相对上一参考点的方向（并受当前 `Ortho` 正交开关约束）计算精确二维点。
2. `circle`、`rectangle`、`line`、`polyline`：
   - `line` / `polyline`：命令行提示带 `[闭合(C)/放弃(U)]`，支持键入 `C` 闭合、`U` 或 `Backspace` 撤销上一顶点；
   - `circle`：指定圆心后可直接输入半径数值或键入 `D` 切换为输入直径；
   - `rectangle`：指定第一角点后可键入 `D` 依次输入长宽直接生成矩形。
3. 升级 `command-provider.js` 与 `computePrompt()`：透出 `{ text, active, options }` 给 `bio-plugin-command`，同步支持 `onBackspace` 与可点 option chips。

### 阶段 2（M2）：先命令后选对象 + 修改类命令子步骤状态机（`command-session.js`）
1. **Verb-Noun 选择前置**：无预选启动 `move` / `copy` / `mirror` / `rotate` / `scale` / `explode` / `erase` 时，先进入 `选择对象（点击/框选，Enter 确认选择）` 阶段；已有预选则直接跳过选集进入基点/参数。
2. **命令行内改参数与角度/比例直输**：
   - `rotate`（`RO`）：基点后支持直接输入旋转角度（°）或点击方向点，提供 `[复制(C)]` 切换；
   - `scale`（`SC`）：基点后支持直接输入比例因子（`> 0`）或参考长度，提供 `[复制(C)]`；
   - `fillet`（`F`）/ `chamfer`（`CHA`）：选边前支持键入 `R` 修改圆角半径、`D` 修改倒角距离（会话记忆默认值），无需退出去改设置；
   - `divide`（`DIV`）/ `measure`（`ME`）：选完图元后直接在命令行询问分段数 / 定距间距（Enter 接受默认）；
   - `offset`（`O`）：命令行输入偏移距离（或 `T` 通过点）→ 点图元 → 点偏移侧，支持连续点击偏移；
   - `array`（`AR`）：提供矩形/环形命令行分支（数量/间距/中心/总角），与旧阵列对话框兼容。

### 阶段 3（M3）：标注快捷交互 + 画布动态输入（Dynamic Input）
1. `dimLinear` / `dimAligned`：在提示阶段支持回车切换为「点选单条线段」一键拾取两端点拉出尺寸；`text` / `leader` 选点后支持在命令行依次确认高度/角度（Enter 默认）再输入文字内容。
2. 视口 HUD（可选偏好开关）：在画布光标旁绘制轻量只读长度/角度跟随气泡与正在输入的数值回显。

---

## 理由

1. **零 DOM 纯状态机可测**：沿用 `bio-plugin-cad` 既有 `tools.js` / `command-line.js` 与 `bio-plugin-cad3d` 实证过的“纯状态机 + `viewport` 注入动作”架构，全部边界分支都能直接在 `node --test` 验证。
2. **向后兼容原有别名与脚本**：保留全部既有 `tool:*` / `cmd:*` ID 与 `x,y` / `@dx,dy` 格式，旧单测和脚本驱动不受影响。
3. **循序渐进交付**：M1 立即可显著改善 `L`/`PL`/`C`/`REC` 画图效率；M2 解耦修改命令对弹窗和设置的硬依赖；M3 补全标注与视觉 HUD。

---

## 被否方案

- **把 `cad` 与 `cad3d` 的提示代码直接合并成一个共享 runtime 包**：两者几何存储（2D `DraftStore`/`editor.js` vs 3D `ArchDocument`/OCCT）、空间模型（model/layout vs CPlane）差异较大，硬合并会制造巨型抽象泄漏，各自按同构模式维护纯逻辑提示层更清晰，否。
- **直接弹出模态表单收集每条工具的参数**：与 AutoCAD 键鼠并行的连续节奏背道而驰，否。

---

## 实施记录（2026-12-15 核对）

- **M1（已完成）**：`command-line.js` 的直接距离 / 极坐标 / 选项词根解析，`command-session.js` 的 `buildPromptChips`，以及 line / polyline / circle / rectangle 的闭合、直径、尺寸等绘图内选项均已接入；`command-input-m1.test.js` 覆盖。
- **M2（大部分已完成）**：`command-session.js` 已实现 `move` / `copy` / `mirror` / `rotate` / `scale` / `arrayPolar` 的 Verb-Noun 先命令后选对象、`rotate` / `scale` 的 `[C]` 复制与数值直输、`fillet` / `chamfer` 行内 `[R]` / `[D]`、`divide` / `measure` / `offset` 的引导步序；`command-session.test.js` 与 `viewport.js` 接线均有。**未完成**：`explode` / `erase` 未进入 Verb-Noun 选择阶段；矩形阵列 `AR` 仍是按设置执行（`cmd:array`），没有命令行矩形/环形分支选择。
- **M3（未做）**：`dimLinear` / `dimAligned` 回车改点选单条线段的快捷交互、`text` / `leader` 的高度/角度确认、光标旁动态输入 HUD 均未接入。

## 关联

- [ADR-0008：UI 独立成 L5 层，与渲染分离](0008-ui-layer.md)
- [ADR-0011：CAD 编辑是「基础专业」，L2 分两类](0011-cad-editing-as-base-profession.md)
- [ADR-0015：客户端插件——界面也归插件](0015-client-side-plugins.md)
- [ADR-0064：建筑方案日照分析插件与路线图](0064-arch-scheme-sunlight-analysis.md)
