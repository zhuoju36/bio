# 面显示模式（P157）

Ribbon「视图」页新增**面显示**独立分组：线框 / 填充 / 实体 / 隐藏。它只管板、墙、壳
（下称“面”），与框架/节点的显示模式（点线 ⇄ 实体）**互不影响**。默认线框，
保持 P157 之前的外观。

## 为什么面要独立

用户裁决：框架与面是两类对象，“框架画点线还是实体”和“面画线框、填充还是隐藏”
回答的是不同问题。一个 `displayMode` 同时控制两者时，“想要实体框架、又只想看
板轮廓”无法表达。因此新增独立字段 `surfaceDisplayMode`（`store` / `localStorage`
偏好 / 设置下拉同源），切换它**不重建框架、不重新求解**。

## 四种模式

| 模式 | 非变形视图 | 变形视图（位移 / 振型） | 可拾取 |
|---|---|---|---|
| `wire`（默认） | 面只画轮廓（一个带索引 `LineSegments` 批次） | 画位移后的板边轮廓 | 轮廓可拾取 |
| `filled` | 面画**零厚度**填充平面（`Mesh`，中性板色） | 画位移后的零厚度填充面 + 板边轮廓，顶点按 `\|u\|` 着色 | 填充面可拾取 |
| `solid`（P339） | 面按实际板厚挤出棱柱（顶/底 + 侧面） | 位移后的角点按板厚挤出，顶点色与框架同源 | 实体面可拾取 |
| `hidden` | 不画任何面图元 | 不画变形轮廓、不画填充面 | 不可拾取 |

- P339 用户裁决：**填充不显示厚度**，只有「实体」按板厚挤出；隐藏仍只影响**绘制与拾取**，面构件、板厚、模型树、几何数据都不动。
- 未激活（施工阶段幽灵）面在填充模式下仍是半透明幽灵 + 虚线边，不参与填充色。

### 行为变化：实体框架 + 默认线框面

面模式默认 `wire`，所以“框架切到实体”不再自动把板画成实体棱柱——要填充面必须
显式选「填充」。这是“面与框架独立 + 默认线框”的直接结果；P157 之前“实体框架
自带实体板”的行为不再保留。

## 变形视图：填充面按位移着色

`surface-display.js` 的纯函数 `surfaceMeshData(points, values, range, options)`
产出 `{ positions, colors, indices }`，视口把三者包成 `BufferGeometry`：

- **位置**：四个角点先经 `displacedPoint` 乘放大倍数，再原样进几何。函数内部
  **不重复乘 `scale`**（单测钉住“传什么画什么”）。
- **数值与颜色**：角点值取 `values[nodeIds[i] - 1]`，与框架变形线共用同一个
  `contourRange` / `contourMode` / `vertexColorsForValues`。幅值 `|u|` 用顺序色阶，
  `Ux/Uy/Uz` 用对称发散色阶；同一工况下“面的颜色”与“框架线的颜色”含义一致。
- **材质**：`palette.deformedSurface`（`MeshBasicMaterial`，`vertexColors`、
  半透明 0.55、`DoubleSide`、`depthWrite:false`、`forceSinglePass`）。无光照保证
  顶点色不被灯光改变色相；透明 + 不写深度让框架曲线可见；`renderOrder = 5`
  低于曲线批次（999/1000，`depthTest:false`），曲线始终压在面上。
- **退化数据**：没有可用色阶时退回橙色整面（与“没有范围就画橙色线”的约定一致），
  不拿默认色冒充数值映射；角点值含 `NaN` 时该角点取色阶中间色，不写 NaN。

非变形结果视图的填充面保持中性板色，不产生“看起来像应力云图”的假色。应力视图
（`stress`）的板云图仍只在**实体框架**路径开启（既有行为）；线框框架 + 填充面
保持中性。

## 增量重建路径

| 变化 | 重建内容 |
|---|---|
| `displayMode`（点线 ⇄ 实体） | 整模型（框架与面都按各自模式重画） |
| `surfaceDisplayMode` | 仅面层 `rebuildSurfaces()`；若当前是变形/振型视图且已有可画结果，再走一次 `rebuildResults()` 把位移后的填充面按新模式重画 |
| 结果视图 / 工况 / 放大倍数 / 着色模式 | 结果层（`rebuildResults()`），不重建框架 |

`rebuildSurfaces()` 用 `rebuildModel()` 留下的 `surfaceVisuals`（面视觉行）重建，
只清 `groups.plates` 与“面自己的”未激活幽灵；框架批次、节点批次、连接、支座不动。
验收用三个只读证据钉住这一点：线框批次与节点批次的 `uuid` 不变、
`/api/solve` 请求数不变、切回原模式画面哈希恢复。

## showUndeformed 与原构形

- 关掉「显示原始构形」：`groups.plates` 隐藏，**变形填充面仍在**（它属于结果层）；
- 打开：原构形面恢复为**中性材质**（不按位移着色），变形填充面不重复创建，
  所以不会出现两块同色面叠在一起；
- 隐藏模式 + 变形视图：原构形与变形面都不画。

## 拾取

- 线框框架下，填充面是 `Mesh`、不进线框拾取索引；`pickAt` 在 `pickWire()`
  未命中时补一次射线检测（只查 `surfacePickables` 中的填充面）。
- 隐藏模式没有面对象，点面位置不会选中面（验收在同一投影点对比填充/隐藏两种
  模式的 `store.selection`）。
- 面选中高亮：实体框架走材质替换，线框框架走 `updateWireSelection()`（填充模式
  额外补一块面的外发光，避免密集模型里只靠色差认边界）。

## 设置与持久化

- `store.surfaceDisplayMode`，默认 `wire`；`setSurfaceDisplayMode(mode)` 只认四态，
  非法值忽略、同值不 emit。
- `persist.js` 的 `DEFAULT_DISPLAY_SETTINGS` / `normalizeDisplaySettings` 覆盖该字段；
  旧偏好（P157 之前没有这个字段）与坏值一律回落 `wire`。
- 设置页「显示」新增「面显示」下拉（`#bio-struct-surface-mode`），与 Ribbon
  勾选态双向同步；切换回执走顶部 toast（`struct.view.surfaceMode.toast`）。
- Ribbon 三个命令（`struct.view.surface.wire|filled|hidden`）互斥勾选，
  勾选态读 `checked()` 现读 store，标题是纯名称。

## 代码位置

| 文件 | 职责 |
|---|---|
| `packages/bio-plugin-struct/client/surface-display.js` | 四态白名单 / `surfaceDisplayPath` / 变形填充面纯函数 `surfaceMeshData` |
| `client/display.js` | `buildSurfaceDisplay`（面单独的构建决策点）与 `buildModelDisplay` 的框架/面分流 |
| `client/viewport.js` | 仅面重建、变形填充面几何、拾取回退、可见性与只读诊断快照 |
| `client/scene.js` | `palette.deformedSurface` 材质 |
| `client/store.js` / `persist.js` / `settings.js` / `view-commands.js` / `messages.js` | 字段、偏好、设置下拉、Ribbon 命令与文案 |

## 验证

单元测试（`node --test packages/bio-plugin-struct/client/*.test.js`）：

- `surface-display.test.js`：四态/默认/坏值、3 与 4 角点、位移后位置原样进几何、
  顶点色与 `vertexColorsForValues` 逐值一致、分量色阶、异常输入返回 `null`；
- `display.test.js`：面的三种构建路径、`wire` 框架不建实体构件、框架/面独立、
  默认值与偏好往返；
- `view-commands.test.js`：17 条视图命令、面显示三命令互斥勾选、不碰 `displayMode`；
- `settings.test.js`：设置下拉回执 / 写回 / 外部同步；
- `store`：默认 `wire`、非法值忽略、同值不 emit。

真机验收 `docs/ui-mockups/real/p157-acceptance.mjs`（端口 5218，`/tmp/p157-*`，
三层框架夹具）：**63/63 PASS**。覆盖 3 个 Ribbon 选项与默认线框、填充/隐藏/回线框、
变形填充面的位移后角点与同源顶点色（逐顶点复算）、恒载 ↔ 活载颜色变化、切回恢复、
`showUndeformed` 开关、设置下拉同步、填充面可拾取 / 隐藏面不可拾取、刷新后偏好恢复、
0 非预期 console error。截图 `p157-01` … `p157-10`。

实测数据（三层框架，12 块面；恒载）：

- 变形填充面 12 块、角点数 4、首面顶点色 3 种（不是整面单色），
  顶点色 = `vertexColorsForValues(cornerValues, range, {mode:'magnitude'})` 逐值相等；
- 角点位移 = `|u| × scale`（如 0.176641 m vs 0.176641 m，`scale = 3000`）；
- 色标范围恒载 `0 … 0.934 mm`、活载 `0 … 0.178 mm`，颜色随工况改变；
- 切面模式期间 `frameBatchUuid` / `nodeBatchUuid` 不变、solve 请求数 1 → 1。

## 与 P156 的关系

P156 的“变形图里板边与框架梁看起来像两根线”不变：填充模式仍然画板边轮廓
（它是面的边界，也是线框框架下面板的拾取入口）；填充面只增加“面”这一层，
不改变框架/板边曲线本身的画法。
