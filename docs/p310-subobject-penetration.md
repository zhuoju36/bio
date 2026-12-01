# P310：子对象命令按允许 kind 过滤命中并穿透

> 分支 `fix-subobject-penetration`，基线 `main@4207fc17`。修复 P266 留下的
> “引用者盖住基准面 → 子对象命令点不中”的交互缺口；不改命令语义、不改文档。

## 1. 问题

P266 的删除保护会保留引用者（`offset-surface` / `shell-surface` 引用被分割的
多重曲面），而 P301 的拾取优先级是「点 > 线 > 面 > 网格」、**面族同级按距离近者
赢**——引用者 z=0.5 正好盖住基准面。于是鼠标点击时 `pickAt` 返回引用者，
而子对象命令（Split / Untrim 面 / ExtractSrf…）只接受 `poly-face` / `poly-edge`：

- `subCount` 一直是 0，命令只能按对象候选拒绝；
- 用户被迫先隐藏引用者才能点面（P266 验收脚本就是这么写的，并在注释里
  明说是脚本口径）。

这属于“拾取层与命令能力不匹配”：请求子对象的命令需要的是**能提供该子对象的
对象**，而拾取层回答的是“最近的任意对象”。

## 2. 修复

### 2.1 视口：`pickAt` 支持允许 kind + 穿透（`client/geo-viewport.js`）

`pickAt(clientX, clientY, { kinds })`：

- 射线命中按距离排序后逐个解析；**命中 kind 不在允许集合里就跳过、继续看下一个
  交点**（穿透），而不是让“最近但用不了”的对象终止拾取；
- 允许集合内多个对象按**距离**近者优先（它们本来同级，不存在“点压线”）；
- 不传 `kinds` / 空集合 → 完全保持原来的 `pickByPriority` 语义（点 > 线 >
  面 > 网格），对象级选择逐像素不变；
- 锁定对象先跳过、继续往下找；只有底下再没有可选命中时才回退成带
  `locked:true` 的命中，让命令层给“图层已锁定”提示（与无过滤一致）；
- 隐藏对象不参与：视口本来就不把隐藏对象放进 `pickables`，重取走同一条路径。

纯逻辑放在 `client/geo-model.js` 的 `pickAllowedKinds(hits, kinds)`（不 import
three，可在 Node 里直接断言），视口只负责把 Raycaster 结果整理成
`{id, kind, distance, locked?}` 并按射线顺序交给它。

### 2.2 命令层：子对象通道按命令声明的 kind 重取（`client/index.js`）

`handleCommandSelectionPick` 在**命令选择阶段 + 子对象模式 + 命令只接受子对象
（`subObjects.required`）**时，用 `subSelectionObjectKinds(command.kinds, subMode)`
算出允许的**对象** kind，并重取一次：

| 命令声明的子对象 kind | 允许命中的对象 kind |
|---|---|
| `poly-face` / `poly-edge` | `polysurface` |
| `mesh-face` / `mesh-edge` / `mesh-vertex` | `mesh` |

- 命中已经是允许对象 → 不重取（保留命中附带信息）；
- 重取为空（鼠标下没有允许对象）→ 按“点空白”清空候选；
- 只有 `required` 命令过滤：`required` 命令本来就会拒绝对象候选，过滤只会把
  “点不中的对象”换成“能提供子对象的对象”；双通道命令（例如删除：对象或网格
  子对象都行）保留“点其它对象切回对象候选”的既有语义，普通对象选择不传过滤
  参数，“最近者优先”不变。

`subSelectionObjectKinds` 放在 `client/geo-subobject.js`（纯函数、可单测）。

### 2.3 验收脚本 native 句柄不退（p306 / p307）

p306 / p307 旧脚本在 `finally` 里只写 `process.exitCode = 1`（成功路径不设），
演示服务的 stdout/stderr 管道与 native sidecar 句柄会一直拖住事件循环：
**打印结果、日志落盘后进程不退**。两个脚本改为：

- p307：native kernel 直调句柄提到外层变量，`finally` 里 `close()`；两个阶段的
  演示服务 `SIGTERM → SIGKILL`；
- p306：演示服务 `SIGTERM → SIGKILL` + `unref`；
- 两者都在日志写完后**显式 `process.exit(0/1)`**。

验收断言一条没改。

## 3. 行为边界

| 场景 | 行为 |
|---|---|
| 面/边命令，引用者盖住多重曲面 | 点中底下的多重曲面面/边（`subCount = 1`） |
| 命中已经是允许对象 | 直接进子选择，不重取 |
| 鼠标下没有允许对象 | 清空候选（与点空白同义） |
| 锁定对象 | 不可选：先跳过，继续找后面未锁定的允许对象；底下只有锁定对象时给“图层已锁定” |
| 隐藏对象 | 不参与拾取（不在 `pickables` 里） |
| 多个允许对象 | 按距离近者优先 |
| 面级命中 | 仍映射 `topology.faces` 的 B-Rep 面号（不是三角形序号） |
| 对象级选择（无命令/无子对象模式） | 不变：最近者优先（引用者仍然赢） |
| 双通道命令（删除等，`required:false`） | 不过滤：点其它对象仍切回对象候选 |
| 普通子对象模式（无命令） | 不穿透：点其它对象仍“退出该子选择”（P200 语义） |

## 4. 验证

- 单测：`client/test/geo-model.test.js`（`pickAllowedKinds` 穿透/锁定/空集合、
  多个允许对象按距离）、`client/test/geo-subobject.test.js`
  （`subSelectionObjectKinds` 档位/去重/空输入）；
- 真机 `docs/ui-mockups/real/p310-acceptance.mjs`（56 断言）：2 面多重曲面 +
  完全覆盖它的 `offset-surface`：
  - 无过滤 `pickAt` / 真实鼠标单击仍选引用者（对象级行为不变）；
  - `pickAt(..., {kinds:['polysurface']})` 穿透到多重曲面（距离更远，证明不是
    同一对象）；
  - Split（面档）真实鼠标点面 → `subCount = 1` + `poly-face` + `faceIndex` 是
    topology 面号（`faceIndex ≠ triangleIndex`），取消零写入；
  - ExtractSrf（只接受 `poly-face`）同样穿透；取消零写入；
  - 点空白清空候选；隐藏引用者后回到多重曲面；锁定基准面 → 过滤命中带
    `locked:true`、Split 点击给“图层已锁定”且 `subCount = 0`；解锁恢复；
  - 有 native sidecar 时：按圆界修剪过的面 + 覆盖它的 `offset-surface`，
    Untrim 面命令真实鼠标点面 → `subCount = 1` + `poly-face` + 同一多重曲面；
  - 0 pageerror / 0 非预期 console error / 0 原生 dialog；脚本 `exit 0`。
- 回归：p266 / p290 / p301 / p305 / p306 / p307 / p235 验收日志（见
  `docs/ui-mockups/real/*-verify-log.txt`）。

## 5. 已知限制（如实）

1. **写回语义未改**：P310 只改“点击命中了谁”。Split 仍受 P266 的删除保护约束
   （被引用时失败保留、零写入），Untrim 面写回仍由 p307 的原生链路负责。
2. **Untrim 阶段用“修剪平面面”做夹具**：OCCT 对“修剪 B 样条面 + 平面面”缝成的
   混合壳做 offset/shell 会 422（`偏移构造未完成（输入可能退化或自交）`），做不出
   真引用者。面级命中/穿透与曲面类型无关，所以用可 offset 的修剪平面面验证选择
   阶段；B 样条写回由 p307 覆盖。脚本里未 native 时对 `brepUntrim=false` 的能力
   阻塞做了显式断言，不伪造。
3. **普通子对象模式（无命令）不穿透**：那里的语义是“点子对象选子对象、点其它对象
   退出子选择”，加过滤会破坏这条 P200 行为；P266 的问题是命令选择阶段，所以只
   在 `subObjects.required` 的命令通道过滤。
4. **双通道命令不过滤**：`required:false` 的命令（删除等）在子对象模式下仍可点
   对象切回对象候选，避免把“删除这个 offset 对象”变成“穿过它选后面的网格面”。
5. “多个允许对象按距离”在浏览器里没有专门的夹具（两条同 kind 对象在同一射线
   上重叠需要更复杂的 B-Rep 夹具），由 `pickAllowedKinds` 单测覆盖；真机覆盖
   “遮挡者不同 kind → 穿透”的主路径。
