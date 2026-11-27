# 3D 窗口/交叉框选 + Rhino 鼠标方案（feat-box-select / p36）

> 截图是**真实浏览器**（Playwright + 本机 Chromium）打开本分支的
> `examples/bio-demo-web`（端口 5299）后逐条操作截下来的，不是手绘或拼贴。
> 控制台错误见 [`p36-console-errors.txt`](p36-console-errors.txt)（本次为 **0**），
> 同一次会话的 HUD 原文与断言记录在 [`p36-verify-log.txt`](p36-verify-log.txt)，
> 截图脚本是 [`p36-acceptance.mjs`](p36-acceptance.mjs)。
>
> 环境里没有系统 Chrome，用 `/home/zhuoju36/.cache/ms-playwright/` 下的
> Chromium（脚本用 `executablePath` 显式指定）。视口 1600×1000；坐标都是
> 这个尺寸下的页面像素。

## 一、鼠标 profile 映射表（默认 `rhino`）

| 操作 | `rhino`（默认，Rhino 习惯） | `sap`（旧方案，保留） |
|---|---|---|
| 左键点击 | 拾取构件；点空白清空选择 | 拾取构件 |
| **左键拖拽** | **框选**（相机不动） | 旋转 |
| 左键 + Shift | 追加选择（点空白不清空） | 平移（旧映射原样保留） |
| 左键 + Ctrl/Meta | 切换单项（toggle） | 旧映射（未定义，等价旋转） |
| 滚轮 | 缩放 | 缩放 |
| 中键拖 | 平移（保留） | 平移 |
| **右键拖** | **旋转** | 无（右键=菜单） |
| **右键拖 + Shift** | **平移** | 无 |
| **右键拖 + Ctrl/Meta** | **缩放（dolly）** | 无 |
| 右键点击（位移 ≤ 4px） | 上下文菜单 | 上下文菜单 |
| 绘制态左键 | 归 3D 点画（不旋转、不框选） | 同左 |

实现位置：

- `packages/bio-plugin-struct/client/pointer-profile.js`：`mouseButtonsFor` /
  `isDrag` / `boxMode` / `selectionModeFor`（纯函数，无 three/DOM）。
- `viewport.js` 在 **window 捕获阶段** 按 profile + 修饰键写
  `controls.mouseButtons`（必须先于 OrbitControls 读取）；动作名 →
  `THREE.MOUSE.*` 的映射只此一处。
- 设置面板「显示 → 鼠标习惯」，偏好经 `persist.js` 落 `localStorage`
  （默认 `rhino`，与 `displaySettings` 同一份偏好）。
- **一个必须写下来的坑**：vendored OrbitControls（three 0.187）会把
  `ROTATE + Shift` 当成平移、把 `PAN + Shift` 当成旋转。所以"Shift+右键
  平移"必须把 RIGHT 映射成 `ROTATE`（`mouseButtonsFor` 已算好并注释），
  直接写 `PAN` 会得到旋转。

## 二、线段-矩形算法与测试

`packages/bio-plugin-struct/client/box-select.js`（纯函数，无 three/DOM）：

- `normalizeBox(start, end)`：两个屏幕点 → 闭区间矩形（反向拖拽同一结果）。
- `pointInBox`：**闭区间**（边界算内）；零面积矩形退化为"点是否在线上"。
- `segmentInsideBox`：窗口判据 = 两端都在矩形内（矩形是凸集，等价于整段在内）。
- `segmentIntersectsBox`：**Liang–Barsky** 参数化裁剪。`p=0` 分支处理平行边；
  零宽/零高矩形、退化成点的线段、水平/竖直线段都由同一套区间收窄自然覆盖。
- `selectInBox`：同一构件的多条线段（板的四条边）一起判定——`window` 要求
  全部在内，`crossing` 任意一条相交；非法 id 丢弃、去重、保持输入顺序。

测试 `box-select.test.js`（10 项）：完全在内 / 完全在外 / 穿过 / 端点在内 /
端点在边界 / 零面积矩形（横向拖、点） / 退化成点 / 板的多边判定 / 非法 id /
坏输入不抛异常。方向由 `pointer-profile.js` 的 `boxMode` 决定（左→右
`window`，右→左 `crossing`，等宽按更严格的 `window`）。

视口侧：`screenActors()` 用一次 `projectionMatrix × matrixWorldInverse`
把结点与构件端点投影成画布像素（`w <= 0` 的相机背后点剔除），板/墙用文档
角点的四条边。投影本身依赖相机，因此不在单测里冒充；单测钉的是二维判定。

## 三、多选在 store / 视口 / 面板三处

| 层 | 实现 |
|---|---|
| store | `selectedMembers` / `selectedNodes`、`selectMany({members,nodes}, {mode:'replace'|'add'|'toggle'})`、`selectionCount()`；`select()` 变成 `selectMany` 的兼容入口（单选会清空多选）。主选中 = 最后加入的构件（没有构件时取最后结点）。 |
| 视口 | 线框：`wire.js` 的构件/板顶点色支持 `selectedIds`（就地改写同一 `Float32Array`，多选集合优先于旧 `selectedId`）；选中构件的端点与显式选中节点并集用更大的 `Points` 画。实体：按集合换 `palette.selected` 材质（恢复时用 `baseMaterialFor` 重算，不缓存旧材质），每个选中构件画边与抓手；只选节点时也画抓手。 |
| 右侧属性面板 | 多选（构件+节点 > 1）显示「已选 N 个构件（M 个节点）」摘要 + 共同的截面/材料（全部一致才写名字；不一致写「不一致」；构件已被删除时不编造）。单选仍显示单根详情。 |
| 左侧模型树 | 摘要行追加「已选 N 根构件 / M 个节点」；仍然只高亮主选中一行。 |
| 底栏构件表 | note 追加「已选 N 根构件 / M 个节点：表格高亮主选中一行」；仍然只高亮主选中一行。 |

跨包通道：视口 `selectMany` 后广播 `bio:struct-selection-changed`
（`detail = { members, nodes, primary }`，只含正整数 id）；工作台
`apply()` 订阅并调用 `store.setViewportSelection(detail)`。两个客户端插件
互不依赖，沿用仓库既有的窗口事件约定（与 `bio:struct-solved` 同一条路）。

## 四、验收 8 项与截图

| # | 验收项 | 证据 |
|---|---|---|
| 1 | 左键从左向右拖出**窗口选择** → HUD 显示「窗口选择 · 选中 1 个构件 / 2 个节点」；属性/树/表反映 | [`p36-01a-window-drag.png`](p36-01a-window-drag.png)：拖拽中可见蓝色实线矩形 + 「窗口选择」标签；[`p36-01b-window-selected.png`](p36-01b-window-selected.png)：HUD 回执 `窗口选择 · 选中 1 个构件 / 2 个节点`，右栏「已选 1 个构件（2 个节点）」+ 共同截面/材料，左栏摘要与底栏 note 均为「已选 1 根构件 / 2 个节点」，模型树/表格高亮主选中梁 #2。 |
| 2 | 同一矩形：窗口**不选**只部分跨越的梁 #3/#4；交叉**会选** | [`p36-02a-window-partial.png`](p36-02a-window-partial.png)：`窗口选择 · 选中 0 个构件 / 1 个节点`；[`p36-02b-crossing-partial.png`](p36-02b-crossing-partial.png)：右→左同一矩形 → `交叉选择 · 选中 2 个构件 / 1 个节点`（梁 #3、#4 被选中，端点节点 #4）。 |
| 3 | `Shift`+框选累加；`Ctrl`+点击切换单项 | [`p36-03a-shift-add.png`](p36-03a-shift-add.png)：先窗口选梁 #2（1 构件/2 节点），`Shift`+框选左上节点 → HUD「已选 1 个构件 / 3 个节点」；[`p36-03b-ctrl-toggle.png`](p36-03b-ctrl-toggle.png)：`Ctrl`+点击梁 #3 → 「已选 2 个构件 / 3 个节点」；脚本再 `Ctrl`+点一次回到「1 个构件 / 3 个节点」（记录在 verify log）。 |
| 4 | 右键拖旋转；Shift+右键拖平移；Ctrl+右键拖缩放 | [`p36-04a-rotate-before.png`](p36-04a-rotate-before.png) → [`p36-04b-rotate-after.png`](p36-04b-rotate-after.png)：视角改变且未弹菜单；[`p36-04c-shift-pan.png`](p36-04c-shift-pan.png)（Shift 平移）；[`p36-04d-ctrl-dolly.png`](p36-04d-ctrl-dolly.png)（Ctrl dolly）。三次都用画布像素前后对比断言"确实变了"。 |
| 5 | 右键点击（不拖）→ 上下文菜单 | [`p36-05-context-menu.png`](p36-05-context-menu.png)：菜单可见，含当前选择对应的动作（p50 起按选择动态生成，如「删除构件 / 释放约束…」）。 |
| 6 | 切到 `sap` → 左键拖恢复旋转、框选关闭 | [`p36-06-sap-drag-rotate.png`](p36-06-sap-drag-rotate.png)：设置下拉切 `sap` 后左键拖画面变化、选择不变（没有产生选择）、框选矩形 `display:none`。 |
| 7 | 绘制态左键仍是点画（框选不抢事件） | [`p36-07-draw-mode.png`](p36-07-draw-mode.png)：功能区「建模 → 构件」进入绘制态，左键点击后提示条为「点取构件终点（Esc / 右键取消）」（已写入起点），选择未被改动、无框选矩形。 |
| 8 | 控制台 0 错误 | [`p36-console-errors.txt`](p36-console-errors.txt)：`[]`。 |

## 五、右键菜单「删除构件」：批量删除

选中多个构件时，「删除构件」会删除**全部**选中构件：逐根
`POST /api/struct/members { action:'remove', id }`。失败不中断，已删的保留，
失败项逐条（id + 服务端原因）写进提示。

**撤销没有合并**：服务端编辑端点只接受单个 id，每根构件是独立的一次编辑 /
一个撤销点。提示里如实写「（逐根一次撤销，未合并）」，不假装一次可撤。

## 六、新增/修改的 UI 字符串清单（按用户术语裁决）

用户可选的模型点一律写「**节点**」；求解结果的自由度/派生编号仍写「结点」
（本轮未批量改旧文案）。

| 位置 | 字符串 |
|---|---|
| 视口 HUD（选择计数） | `已选 N 个构件 / M 个节点` |
| 框选矩形标签 | `窗口选择` / `交叉选择`（蓝实线 / 绿虚线） |
| 框选回执 | `窗口选择 · 选中 N 个构件 / M 个节点`、`交叉选择 · …` |
| 删除构件提示 | `已删除 N 个构件（逐根一次撤销，未合并）`；失败：`已删除 N 个；失败 M 个：…`；未选中：`没有选中构件可删除：先在画布上点选或框选` |
| 设置 → 显示 | `鼠标习惯`；选项 `Rhino 习惯（左键拖=框选，右键拖=旋转）`、`旧方案（左键拖=旋转，右键=菜单）` |
| 构件与截面面板 | `已选 N 个构件 / M 个节点。改截面一次只改一根：点列表里的某一行即可只选它。` |
| 属性面板（多选） | 标题 `已选 N 个（X 构件 / Y 节点）`；行 `构件` / `节点` / `共同截面` / `共同材料`；说明 `已选 X 个构件（Y 个节点）。要看单根的全部字段，请在模型树或构件表里点它。`；共同值 `不一致（多根构件引用不同截面/材料）`、`未指定`、`#id（不在文档中）` |
| 模型树摘要 | `已选 N 根构件 / M 个节点` |
| 构件表 note | `已选 N 根构件 / M 个节点：表格高亮主选中一行。` |

## 七、测试与"有没有放宽断言"

**没有放宽任何断言**：原有 270 项 struct client 测试逐条保留、全部通过；
`viewport` 相关语义（Shift+左键、绘制态左键、右键）改由新的纯函数测试 +
真实浏览器验收覆盖，没有删除或跳过旧断言。

| 命令 | 实际结果 |
|---|---|
| `./node_modules/.bin/tsc -b` | 通过（无输出） |
| `pnpm run typecheck` | 通过（19 个 tsconfig.test.json 检查通过） |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **303 项，303 pass**（原 270 + 新增 33：pointer-profile 11、box-select 10、store 多选 9、wire 多选/恢复 3） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **455 项，455 pass**（原 444 + 新增 11：store 多选 4、三面板摘要 8 中新增 8） |
| `FEMRS_MODULE=… node --test packages/*/src/*.test.ts` | **2400 项，2377 pass / 23 skipped / 0 fail** |
| `FEMRS_MODULE=… node --test examples/bio-demo-web/src/*.test.ts` | **303 项，303 pass** |
| `node docs/ui-mockups/real/p36-acceptance.mjs` | 8 项断言全部通过，控制台 0 错误 |

## 八、复现

```bash
# 1) 本分支代码起演示（5299；5199 上可能有别的 worktree 的服务）
cd /home/zhuoju36/software-automation/bio-wt/box
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
BIO_DATA_DIR=/tmp/bio-p36-box PORT=5299 node examples/bio-demo-web/server.ts

# 2) 另一个终端：真实 Chromium 逐条操作并截图
node docs/ui-mockups/real/p36-acceptance.mjs
```

脚本从**干净的浏览器上下文**开始（`localStorage` 为空 → 默认 `rhino`），
不直接改 store/文档；每一步都通过鼠标拖拽、功能区按钮或设置下拉完成。
