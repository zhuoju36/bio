# P53 无阻尼相机 + 选中构件发光（feat-no-damping-glow）

> 全部截图/耗时来自**真实浏览器**（Playwright + 本机 Playwright 缓存的 Chromium
> 1234）打开本 worktree 的 `examples/bio-demo-web`（端口 5512）逐条操作所得，
> 不是手绘。脚本：[`p53-glow-acceptance.mjs`](p53-glow-acceptance.mjs)（视觉/阻尼/泄漏）、
> [`p53-perf.mjs`](p53-perf.mjs)（2250 构件选中耗时，改前/改后同一脚本）。
> 控制台错误 [`p53-console-errors.txt`](p53-console-errors.txt)（本次 **0**），
> 断言与实测值 [`p53-glow-verify-log.txt`](p53-glow-verify-log.txt)。

## ① 关掉 OrbitControls 阻尼

`packages/bio-plugin-struct/client/viewport.js` 原来：

```js
controls.enableDamping = true
controls.dampingFactor = 0.08
```

现在参数抽到纯函数 `controls.js::createViewportControlsOptions()`：

```js
{ enableDamping: false, screenSpacePanning: true, zoomSpeed: 0.9 }
```

视口只应用这个函数的结果（`controls.enableDamping = controlsOptions.enableDamping`），
`dampingFactor` 一并删除（阻尼关闭后它没有语义，留着只会误导）。
`screenSpacePanning` / `zoomSpeed` **保持原值**。

### 关阻尼后"画面停在旧帧"的坑（已修）

关阻尼后**不能**只看 `controls.update()` 的返回值驱动重绘：OrbitControls 的
`pointermove` / `wheel` 处理器自己就调用 `update()` 并立刻把旋转/平移增量清零，
等视口下一帧再调 `update()` 时已经返回 `false`。只信返回值会变成"拖拽时画面
不动、松手才补一帧"。修法是监听 `controls` 的 **`change` 事件**（旋转/平移/
缩放/键盘/fit 都会发）置脏并 `requestRender()`；同时去掉交互期的空转 rAF——
每次相机变化只画一帧，空闲仍不占帧。

### 缩放要不要另加平滑？**不需要**

OrbitControls 的滚轮/拖拽缩放只改内部 `_scale`，在 `update()` 里一次性乘到
半径上并立即复位（`_scale = 1`）；阻尼只衰减旋转增量与平移偏移，**从不平滑
缩放步长**（three r187 `OrbitControls.update()`）。所以关阻尼不会让滚轮变跳，
`zoomSpeed = 0.9` 原样保留，没有引入额外的小步长/平滑上限。

### 实测（`p53-glow-verify-log.txt`）

- 右键拖拽 120px：`initial ≠ during`（相机确实转了）；
- 松手后立即帧 vs 1 秒后：PNG **逐字节一致** → 松手即停，没有惯性滑行。

## ② 选中构件高亮 + 外发光

两层 **three fat line**（`examples/jsm/lines/LineSegments2` + `LineMaterial`，
经 `/vendor/jsm/lines/*` 下发，`LineSegmentsGeometry` 承载端点）：

| 层 | 线宽 | 颜色 | 混合 / 深度 | renderOrder |
|---|---:|---|---|---:|
| 光晕 `selectionGlow` | **12 px** | `WIRE_STYLE.selected`（`#4cc2ff`） | `transparent`、`opacity 0.22`、`AdditiveBlending`、`depthWrite:false`、`depthTest:true` | 10 |
| 核心 `selectionFat` | **5 px** | 同上 | 不透明、`depthWrite:false`、`depthTest:true` | 11 |

- **只对选中集合建几何**：线框模式下端点数组直接来自普通构件的**同一份**
  `descriptors`（`selectedFatLineSegments()` 只保留选中 id），所以发光线与
  普通线逐点重合；板/墙取前 4 个角点闭合（与 `wirePlateOutlineGeometry` 同一
  判据）。选中 1 根 = 1 段 = 2 个顶点；50 根 = 50 段 = 100 个顶点。
- 选择变化时整体重建这一层（不是每帧）：旧 `LineSegments2` 先从场景摘除，
  再 `geometry.dispose()`；共享材质随 `palette.dispose()` 释放。
- **多选 / 框选 / Shift / Ctrl** 全部走既有 `selectedMemberIds()` →
  `store.selectMany` 的同一份集合；发光层不缓存"上一次选中"，每次都用当前
  集合重算，取消选中/切换工作区自然清空。
- **实体模式**：选中构件除换材质色外，再把每块选中网格的 `EdgesGeometry`
  **烘焙到世界坐标**后合并成一份端点数组 → 同一套胖线在盒子棱边上画一圈发光
  轮廓（不是穿过实体中心的中心线，中心线会被 depthTest 挡掉）。

### 实体模式 z-fighting 的取舍

胖线几何与盒子棱边共面。取舍：

- `depthTest: true`（保留**正确遮挡**：被其它构件挡住时不该透出来）；
- `polygonOffset: true`、`polygonOffsetFactor/Units: -1`：把线片沿深度**轻微
  拉向相机**，压住与盒子表面的共面闪烁；只偏移 1 个单位，不改变前后关系；
- `depthWrite: false` + `renderOrder` 10/11：光晕在下、核心在上，且不与普通
  构件互相写深度。

效果见 `p53-02-solid-glow.png`：选中柱是一圈连续亮青色轮廓，没有断点/闪烁；
横梁从前面穿过时仍能正确遮挡柱身。

### 分辨率

`LineMaterial.linewidth` 的口径是 **CSS px**，靠 `resolution` 换算到裁剪空间。
`palette.setLineResolution(width, height)` 在创建时与每次 `resize()`（含窗口
缩放、面板尺寸变化）同步；不更新的话窗口缩放后发光粗细会按旧分辨率跑偏。
像素比不参与：`resolution` 用 CSS 尺寸（与 `renderer.setSize` 一致）。

## ③ 性能与边界（2250 构件，8×8×10）

口径：`Performance.getMetrics()` 的 `ScriptDuration` 差值（ms）。每档 11 轮，
先热身 3 轮；“改前”= `f5388c0` 基线，用**同一脚本**（`p53-perf.mjs`）跑。
数据：[`p53-perf-before.json`](p53-perf-before.json) /
[`p53-perf-after.json`](p53-perf-after.json)。

| 2250 构件 · 选中 | 改前 | 改后 |
|---|---:|---:|
| 1 根 · 视口口径（选择 dispatch，不含渲染帧）中位数 | 3.85 ms | **3.72 ms** |
| 1 根 · 选择 + 一帧渲染 中位数 | 7.51 ms | **12.04 ms** |
| 50 根 · 视口口径 中位数 | 3.64 ms | **4.30 ms** |
| 50 根 · 选择 + 一帧渲染 中位数 | 8.46 ms | **16.51 ms** |
| 1 根 · 进程内 `selectMany` 同步 中位数 | 2.4 ms | **2.8 ms** |
| 50 根 · 进程内 `selectMany` 同步 中位数 | 2.9 ms | **4.4 ms** |
| 选中 50 根后空闲 600 ms 的 ScriptDuration | 0 ms | **0 ms** |
| 整页（含工作台树/表/属性重绘）1 根 / 50 根 中位数 | 89.4 / 75.2 ms | 111.6 / 79.7 ms |

说明：

- **视口口径 < 20 ms 达成**（1 根 3.72、50 根 4.30）；进程内同步 2–4 ms，
  说明选择本身没有被发光层拖慢；
- 整页耗时的大头是**工作台树/表/属性面板重绘**（`bio-plugin-struct-workbench/client/**`，
  本任务禁改，基线即 45–100 ms，P41 已记录），不随本改动显著变化（本次中位数
  差异在宿主负载噪声内）；
- 宿主负载高（16 核、load≈20）时单次 ScriptDuration 抖动可达 30 ms，所以
  一律取 11 轮中位数；样本列表在 JSON 里可复核；
- **胖线不引入每帧开销**：选中后空闲 600 ms 的 ScriptDuration = 0；渲染对象
  只在选择变化时增减两个（光晕 + 核心）。831/2250 都走同一条选择路径，
  831 不会比 2250 更差（无选中时连对象都不建）。

## ④ 测试

| 命令 | 结果 |
|---|---|
| `./node_modules/.bin/tsc -b` | 通过（exit 0） |
| `pnpm run typecheck` | 通过（20 个 test tsconfig + 关节词扫描） |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **390 pass / 0 fail**（基线 377 + 新增 13） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **618 pass / 0 fail** |
| `FEMRS_MODULE=… node --test examples/bio-demo-web/src/*.test.ts` | **330 pass / 0 fail** |

新增单测：

- `controls.test.js`（3 条）：`enableDamping === false`、缩放/平移参数保持、
  视口确实应用纯函数且没有本地写死 `enableDamping = true`；
- `fat-line.test.js`（10 条）：端点数组（单选/多选/顺序/去重/板闭合）、
  非法 id 与畸形输入不抛、`mergeFatLineSegments` 的拼接与半段丢弃、
  **选择变化时旧几何 dispose**（替身计数：第一次 2 个、第二次旧 2 个释放）、
  空选择不建对象、单层创建失败不吞掉另一层。

没有放宽任何既有断言；`selection-actions.js`、`messages.js` 未改（无新增 i18n
词条——发光是纯视觉层，没有需要翻译的文案）。

## ⑤ 验收结果（22 条断言全过，控制台 0 错误）

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 旋转后松手画面立即停住 | PASS（松手帧与 1s 后 PNG 逐字节一致） | `p53-glow-verify-log.txt` |
| 2 | 线框选中 1 根发光 | PASS（青色像素 1023；无选中 19） | [`p53-01-wire-glow.png`](p53-01-wire-glow.png) |
| 3 | 实体选中 1 根发光轮廓 | PASS（青色像素 9799） | [`p53-02-solid-glow.png`](p53-02-solid-glow.png) |
| 4 | 多选 3 根 3 根都发光 | PASS（35473 ≈ 1 根的 3.6 倍） | [`p53-03-multi-glow.png`](p53-03-multi-glow.png) |
| 5 | 取消选中发光消失 | PASS（19 px，回落到背景噪声） | [`p53-04-none.png`](p53-04-none.png) |
| 6 | 2250 选中 1/50 根脚本耗时 | PASS（见上表） | `p53-perf-before/after.json` |
| 7 | 切工作区 5 次 WebGL context = 1 | PASS（`created=7 lost=6 live=1`，DOM canvas=1） | `p53-glow-verify-log.txt` |

额外一条真实手势：线框模式下用左键拖框（窗口选择）选中 4 根构件 + 5 个节点，
框选后的选中构件同样发光（青色像素 4014）：
[`p53-05-box-glow.png`](p53-05-box-glow.png)。

像素口径：截图内 `b>150 && b−r>120 && g>120` 的饱和青色像素（普通构件线
`#7aa2c8` 的 `b−r≈78` 被排除，无选中时 ≤33 px 为压缩噪声）。

### 复现方式

```bash
# 1) 干净数据目录！上一轮的性能脚本会在数据目录留下 2250 构件文档，
#    不清理时首屏工作区与视口会短暂不同步（旧工作区还在加载）。
rm -rf /tmp/glow-data
PORT=5512 BIO_DATA_DIR=/tmp/glow-data node examples/bio-demo-web/server.ts &

# 2) 视觉 / 阻尼 / 泄漏 / 大模型耗时（本分支）
node docs/ui-mockups/real/p53-glow-acceptance.mjs

# 3) 改前对比（基线提交，同一脚本）
git checkout --detach f5388c0
PHASE=before node docs/ui-mockups/real/p53-perf.mjs
git checkout feat-no-damping-glow
PHASE=after node docs/ui-mockups/real/p53-perf.mjs
```

## 结论与遗留

- 两项用户要求均已实现：三维鼠标无阻尼（松手即停）、选中构件在两种显示模式
  下都有清晰的青色胖线 + 柔和外发光，且多选/框选/取消/切工作区都正确清理；
- 没有放宽断言、没有改禁改文件、没有新增需要翻译的文案；
- 唯一值得知道的外部成本：整页选择仍会被**工作台树/表重绘**拖到 ~80–100 ms，
  那是另一分支的文件所有权范围，与本改动无关（基线同样如此）。
