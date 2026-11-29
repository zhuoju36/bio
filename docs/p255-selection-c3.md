# P255 命令选择双模式 C3：子对象 / 过滤器在 `awaitSelection` 生效

> 状态：**完成（C3）**
> 前置：C0（[p242-command-selection.md](p242-command-selection.md)）与 C1
> （[p249-selection-c1.md](p249-selection-c1.md)）。
> 关联：子对象选择（[p240-mesh-subobject.md](p240-mesh-subobject.md)）、选择过滤器
> （[p200-selection2.md](p200-selection2.md)）、网格编辑 M1/M3
> （[p246-mesh-weld.md](p246-mesh-weld.md)、[p250-mesh-boolean.md](p250-mesh-boolean.md)）。
> 后续：C4（[p256-selection-c4.md](p256-selection-c4.md)）收尾选择阶段本身
> （Backspace / Select / 非法预选 / Space 重复 / 状态栏与历史），并把 C2 多组
> 与 C3 子对象的边界写死为“多步计划不启用子对象通道”；C3 的单步子对象能力
> 不变。
> 验收：`docs/ui-mockups/real/p255-acceptance.mjs`（61/61，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。

## 1. 本批目标

C0/C1 把“先选对象再执行”改成“命令先启动，再在 `awaitSelection` 里选对象”，
但选择阶段只有**对象通道**：

- 子对象模式（顶点/边/面）开着时点网格，命令选择仍把整个网格当对象选中；
- 网格 Weld/拆分/Trim 等命令仍靠 `enabled()` 要求预选，不能先启动再选；
- 选择过滤器只在普通选择路径生效，命令选择阶段的对象/子对象点选没有统一闸门。

C3 把子对象与过滤器接入同一套命令选择会话：

1. `selection.subObjects` 元数据声明命令“吃什么子对象”（顶点/边/面、数量、是否必需）；
2. 选择阶段支持**对象 ↔ 子对象**双通道：子对象模式开着时点网格子对象，切档 chips
   （顶点/边/面）直接出现在选择提示行；两通道互斥，Enter 不用猜用户想执行哪一种；
3. 子对象计数/高亮/所属网格选择随候选实时更新；Esc 恢复进入前的对象选择 +
   子对象模式/档位/选择，**零写入**；
4. 选择过滤器对命令选择阶段同样生效（点选/框选都过类型+图层闸门），隐藏/锁定
   网格上的子对象逐项拒绝并给原因；
5. **命令消费子对象**：删除删网格子对象（顶点/边/面 → 删相邻三角，一条 undo）；
   按边拆分直接把选中边交给内核预览；网格 Trim/布尔/合并/编辑/分析等命令改为
   “无选择先进入选择阶段”，动作层仍重新校验。

## 2. `selection.subObjects` 元数据

```js
selection: {
  label: '几何对象', min: 1, action: '删除',
  subObjects: {
    kinds: ['mesh-vertex', 'mesh-edge', 'mesh-face'], // 省略 = 三档全允许
    min: 1, max: 0,          // 0/省略 = 不限上限
    label: '网格子对象',
    action: '删除',
    required: false,         // true = 必须走子对象通道（如“按选中边拆分”）
  },
}
```

规范化（`normalizeSubObjectSpec`）对缺字段 / `null` / `NaN` / 负数 / `max<min` /
未知 kind 只回落默认值，不抛异常；`required` 只有显式 `true` 才生效。
判定顺序固定：所属网格存在 → 是网格 → 档位允许 → 可见 → 锁定，最后才是数量。
子对象的“可编辑性”看**所属网格**（子对象自己没有独立 style），与 P200/P240 的
子对象拾取口径一致。

## 3. 选择阶段交互（C3 追加）

| 操作 | 对象通道 | 子对象通道 |
|---|---|---|
| 无修饰点选 | 替换对象候选（整组展开、过滤器） | 替换子对象候选（所属网格同步进对象选择） |
| Shift 点选 | 加选 | 只加不减 |
| Ctrl/⌘ 点选 | 减选/切换 | 切换该子对象是否在集合里 |
| 框选 | 对象窗口/交叉 | 顶点/边中心/面重心；Ctrl/Shift 追加 |
| 提示行 chips | 完成/取消 | **顶点 / 边 / 面**（当前档位高亮）+ 完成/取消 |
| Enter | 对象元数据校验 | 子对象元数据校验（数量/档位/隐藏/锁定） |
| Esc | 恢复进入前对象选择 | 同时恢复进入前的子对象模式/档位/选择 |

- **通道互斥**：点对象会清空子对象候选，点/框子对象会清空对象候选；状态里的
  `ids` 在子对象通道下是“所属网格”，供属性面板/Gumball/原动作读取。
- **required 子对象命令**进入时自动打开子对象模式并切到允许的第一档，Esc 恢复
  进入前的模式；对象点选会被拒绝并提示“只接受网格边/顶点/面”。
- **Esc 零写入**：会话只改 `geoSession` 的客户端选择状态与 `subSelection`，从不
  调用 `update/script/insert`；验收用历史深度与三角数双重断言。
- 提示行文案：`拆分网格：请选择网格边（至少 1 个，边·已选 0 个）— 点选/框选，
  Shift 加选、Ctrl 减选；Enter 完成，Esc 取消`；子对象多选时带档位明细
  （`顶点 2、边 1`）。

## 4. 各命令的“按能力”消费

| 命令 | selection | 消费方式 |
|---|---|---|
| `cad3d.geo.delete` | 任意可编辑对象 ≥1；`subObjects` 三档 ≥1 | 有子对象选择时删除三角面/边相邻面/顶点相邻面（顶点表压缩、法向同步），`updateBatch` 一条 undo；否则仍删对象 |
| `cad3d.geo.mesh-trim` | 1 个网格，或 1 个网格 + 1 条闭合多段线；`check` 逐对象判类型 | 无选择先进入选择；动作层重新校验后开原预览 |
| `cad3d.geo.mesh-unweld` | 1 个网格，或 `subObjects: mesh-edge`（required） | 按选中边拆分：`meshEditSelectedEdges()` 读同一份子选择，内核预览 → 应用 |
| `cad3d.geo.mesh-boolean/split/join` | 网格 2 / 1 / ≥2 | 无选择先进入选择阶段，动作层重新校验数量/类型 |
| `cad3d.geo.mesh-weld/cleanup/normals/fill-holes/boundary/extract-edges/repair/simplify/remesh/measure/curvature/draft/analysis-edges/stats/export` | 1 个网格 | 同上：选择移入 `selection`，`enabled()` 只保留 loaded/busy |
| `cad3d.geo.move`（移动点） | 恰 1 个点（C0） | 点对象就是曲线控制点引用（P205），C0 已有路径；C3 不改写入语义 |

“删除子对象”是 CPU 端的**纯拓扑删减**（`geo-mesh-subobject-edit.js`）：

- 面：删该三角；边：删共享该边的所有三角（CAD 惯例“删边 = 删相邻面”）；
- 顶点：删所有引用该顶点的三角，再丢弃孤立顶点并重排索引（法向一起压缩）；
- 全部删光 / 越界 / 非网格 / 坏法向都返回可操作原因，命令层**零写入**；
- 删除结果仍走 `/api/geo/update/batch`（一条 undo），不新增服务端路由。

## 5. 选择过滤器 / 隐藏 / 锁定

- 命令选择阶段的对象点选/框选沿用 `filterIds` + `objectMatchesFilter`；
- 子对象点选/框选先查**所属网格**是否通过过滤器，被排除时只提示、不写候选；
- `objectMatchesFilter` 只看类型+图层；隐藏/锁定由 `subObjectObjectReason` 判断，
  提示分别为「已隐藏」「在锁定图层上」，与对象通道同一套可读文案；
- 过滤器/隐藏/锁定变化不会自动改候选列表——用户重选即可，会话不静默丢选择。

## 6. 实施位置

| 文件 | 变更 |
|---|---|
| `packages/bio-plugin-cad3d/client/geo-command-session.js` | 子对象元数据/判定/提示；会话双通道、`handleSubPick/handleSubBox/switchSubMode`；Esc 恢复子状态 |
| `packages/bio-plugin-cad3d/client/geo-mesh-subobject-edit.js` | **新增**：子对象删除计划（纯函数，面/边/顶点 + 顶点/法向压缩） |
| `packages/bio-plugin-cad3d/client/index.js` | 注入子对象状态；命令选择点选/框选路由到子对象通道；删除动作消费子对象；`withCommandSelection` 预选直接执行统一判定 |
| `packages/bio-plugin-cad3d/client/geo-commands.js` | 删除加 `subObjects`；网格命令选择元数据迁移（Trim/布尔/合并/编辑/分析…）；拆分加 required 边子对象 |
| `packages/bio-plugin-cad3d/client/test/*` | 会话 C3 单测 + 删除计划单测；网格命令 enabled 契约更新 |

## 7. 验收与回归

`p255-acceptance.mjs`（61/61，端口 5304，`BIO_PROFILE=arch-scheme`，
隔离 `/tmp/p255-arch-*`）覆盖：

- 删除无选择进入 `awaitSelection`；提示行含「顶点/边/面/完成/取消」chips；
- 「顶点」chip 切入子对象通道、子对象模式同步打开；真实鼠标点顶点 → 计数 1、
  高亮 1、所属网格进入对象选择、几何不变；Shift 加、Ctrl 减；切「边」；
- Esc：会话退出、子对象模式/选择恢复、选择恢复、历史深度与几何不变；
- 真实框选 ≥4 个顶点；切「面」点一个三角面；Enter → 三角数 12→11、对象数不变、
  子选择清空、一条 undo；`u` 恢复；
- 过滤器排除网格 → 子对象点选 0 候选并提示；隐藏网格 → 0 候选且会话保留；
  锁定网格 → 0 候选并提示「锁定图层」；
- 预选子对象 + 删除 → 直接执行（不进入选择阶段）且一条 undo；
- 网格 Trim 无选择进入选择阶段，点网格后 Esc 零写入；
- 拆分无选择 → 自动边子对象通道；点边 → Enter → 内核预览（零写入）→ 取消；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog。

回归：p242（C0）、p249（C1）、p240（子对象）、p246（网格 Weld）见 verify-log。
单测：`geo-command-session` / `geo-commands` / `geo-mesh-subobject-edit` 以及
cad3d 全量 client 测试（0 失败）。

## 8. 限制

- 子对象删除只支持**网格**三角面/边/顶点；B-Rep 边/面、曲线控制点的子对象
  删除仍在各自能力之外。删除按“删相邻面”处理，不做拓扑重建/补洞。
- 拆分按选中边走 M1 内核；预览与应用仍分离，取消零写入。
- 命令消费 `subObjects` 的动作层没有第二套选择语义：只读 `subSelection` 快照；
  若命令不支持子对象，`selection.subObjects` 不声明，选择阶段也不会出现档位 chips。
- 网格命令的 `required`/`reason` 门槛已从 `enabled()` 移除，但动作层仍会重新校验
  并给原文原因——按钮亮着不等于写入合法。
- 选择过滤器没有“选择阶段临时修改”入口：过滤器仍由状态栏/面板打开，改完重选。
- P212/P211 的旧验收脚本仍断言“无选择时命令禁用”（网格命令行为已被本批有意
  改变），需要各自任务刷新。
- 多组计划与子对象通道的边界由 C4 明确：**`subObjects` 只在单步计划生效**，
  多步计划里的声明会被 `normalizeSelectionPlan` 丢弃（避免“第 1 组选完面就
  执行”的半吊子状态）；C3 的单步命令不受影响。
