# 节点坐标与变截面：『指定』页补齐的两条命令（P166）

> **历史记录（v6 口径）**：本文的 `POST /api/struct/nodes { action:'move' }` 是 P166
> 的 v6 端点；v7 起节点移动走 `PATCH /api/struct/joints/:id`（ADR-0056），
> 命令语义（`moveJoint`、一步撤销）不变。保留为交付记录。

> 背景与既有 14 条命令见 [`assign-tab.md`](assign-tab.md)。本文只记录 P166
> 新增的两条命令、服务端校验矩阵与本期边界，不重复「指定」页的整体设计。
>
> 状态：**已实现**（分支 `feat-node-coords-taper`）。

## 1. 交付内容

| 组 | 命令 | 命令 id | order | 图标 |
|---|---|---|---|---|
| 节点 `assign.nodes` | 坐标… | `struct.assign.node-coordinates` | 12 | `ASSIGN_ICONS.nodeCoordinates` |
| 框架 `assign.frames` | 变截面… | `struct.assign.frame-taper` | 25 | `ASSIGN_ICONS.variableSection` |

两条命令都是 small 按钮、只作用于当前选择；空选 / 类型不匹配 / 锁定 / 求解中
禁用并给可读 `disabledReason`。选择变化仍由 `assign-commands.js` 的签名订阅
触发 `api.refreshRibbon()`。

### 1.1 节点 → 坐标…

- **只在恰好一个派生结点被选中时启用**。多选时禁用，tooltip 写明
  「一次只能修改一个节点坐标：当前选了 N 个节点，请只保留一个。」——绝对坐标
  对多个节点同时应用没有确定语义（每根原坐标不同，同一个新 X 会把它们叠到
  一起），所以不做「逐节点打开 N 个窗口」。
- 对话框三个输入 X / Y / Z，**绝对米**（文档 SI；标签 `m`，允许小数），
  打开时显示当前坐标。
- 提交 `POST /api/struct/nodes { action:'move', from: oldPoint, delta:[new-old] }`：
  与视口拖动节点**同一条**服务端命令（`StructModelStore.moveJoint`）。一次请求
  平移该坐标簇上的**全部**引用：构件端点、面角点、体块顶点、Link / 刚性连接
  端点、孤立节点；不新增孤立节点、不改节点编号。
- 坐标没变时**不发请求**，直接按成功关闭并提示「坐标没有变化，未写入文档」。
  非法输入在对话框内联报错，不发请求；服务端拒绝（节点不存在 / 移动后产生
  零长度构件等）原文显示、不关窗、不刷新。
- 一次确认 = 一条 `moveJoint` 命令 = 一步撤销。

### 1.2 框架 → 变截面…

- 对**所有选中框架**应用同一个补丁：`POST /api/struct/members/batch-update
  { ids, member }`，服务端 `store.transaction` 合成一条命令；任一根校验失败
  整批拒绝、零写入。
- 对话框 v1 只支持**两个桩号**：i 端 `at=0` 与 j 端 `at=1`，各自从
  `view.document.frameSections` 选 id + 名称；插值 `linear` / `stepped`；
  `taperSegments` 缺省 4，范围 `TAPER_MIN_SEGMENTS..TAPER_MAX_SEGMENTS`
  （1–64）的整数。
- 打开时：已有 taper 则回显两端桩号 / 插值 / 份数；否则 i / j 都取构件当前
  `sectionId`（没有就取第一个框架截面）。
- 「清除变截面」写 `{ taper: null, taperSegments: null }`：成员回到常截面
  `sectionId`，**不删除** `sectionId`——它本来就是清除变截面后重新生效的默认
  截面。
- 对话框说明写明：确认后 `taper` 生效并**覆盖** `sectionId`；校验器会给出
  `member-taper-section-conflict` warning（不是 error），因为「变截面 + 默认
  截面」是常见过渡写法，结果并不错。
- 属性面板「几何」页新增只读「变截面」行：`i #id 名称 → j #id 名称 · 插值 ·
  N 段/区间`。没有 taper 时整行不出现；多选沿用既有交集规则（值不同写
  「多种」，一端没有 taper 则整行隐藏）。

## 2. 服务端校验（`examples/bio-demo-web/src/struct-edit.ts`）

`parseMemberUpdate` 新增 `parseTaperField` / `parseTaperSegmentsField`；
单条 update 与两种批量端点（同一补丁 / 每根不同补丁）**共用同一套**校验。
字段清单 `MEMBER_UPDATE_FIELDS` 同步加入 `taper` / `taperSegments`。

| 输入 | 错误码 | 规则 |
|---|---|---|
| 非框架写 taper | `member-taper-not-applicable` | 只有 `kind === 'frame'` 有沿杆长变截面 |
| taper 不是对象 / 未知键 | `member-taper-invalid` | 只接受 `{ kind, stations }`；`null` 清空 |
| 插值方式未知 | `member-taper-kind-unknown` | 只接受 `linear` / `stepped` |
| stations 不是数组 / < 2 个 | `member-taper-stations-invalid` | 至少两端 |
| stations 数 > `TAPER_STATION_MAX` | `member-taper-stations-too-many` | 与校验器同一保护上限 |
| 桩号不是对象 | `member-taper-station-invalid` | 必须是 `{ at, sectionId }` |
| `at` 非 [0,1] 有限数 | `member-taper-station-at-invalid` | 不允许外推 |
| `at` 重复 | `member-taper-station-at-duplicate` | 同一位置两个截面不确定 |
| `at` 非严格升序 | `member-taper-stations-order` | 沿 i→j |
| `sectionId` 非正整数 | `member-taper-station-section-invalid` | |
| `sectionId` 不存在 / 是面截面 | `frame-section-missing` | 只引用 `frameSections` |
| 首末桩号不是精确 0 / 1 | `member-taper-stations-endpoints` | 近似值会派生退化单元 |
| `taperSegments` 非 1–64 整数 | `member-taper-segments-invalid` | 不夹到边界 |
| 有 `taperSegments` 无 taper | `member-taper-segments-without-taper` | 该字段没有生效对象 |
| 非框架写 `taperSegments` | `member-taper-segments-not-applicable` | |
| taper 与既有 `segments>1` 叠加 | `member-segments-taper-conflict` | 同一补丁里清 `segments` 可通过 |
| 总段数 > `TAPER_TOTAL_SEGMENTS_MAX` | `member-taper-total-segments-exceeded` | （桩号数 − 1）× 份数 |

批量端点先校验全部构件再 `edit()`：任一失败整批拒绝、零写入、零撤销步。

## 3. 验证

| 命令 | 结果 |
|---|---|
| `pnpm run build` | ✅ |
| `pnpm run typecheck` | ✅ |
| `pnpm test` | ✅ 0 失败；3520 通过 / 21 skip（全部是既有的 draft-io / draft-geom WASM 集成用例，本机缺 WASM 产物；本次新增用例 0 skip） |
| `pnpm run check:styles` | ✅ 新增违规 0 |
| `pnpm run check:ai-tools` | ✅ |
| `node docs/ui-mockups/real/p166-acceptance.mjs` | ✅ **25/25**（端口 5228；2 张截图） |
| `node docs/ui-mockups/real/p137-acceptance.mjs` | 命令数断言更新为 ≥16（见 §5） |

p166 的关键测量：

- 多选 2 个节点 → 命令禁用，tooltip 为「一次只能修改一个节点坐标：当前选了
  2 个节点，请只保留一个。」；单选 → 启用；
- 节点 (0,0,3.6) 的 X 改 0.5 m：构件 #5 j 端、#14 i 端与 `/api/state` 的派生
  分析结点全部移动到 (0.5, 0, 3.6)；一次撤销全部回到 X=0；
- 构件 #5 / #6 写入 `taper = {kind:'linear', stations:[{at:0,sectionId:1},
  {at:1,sectionId:2}]}`、`taperSegments = 4`；`sectionId` 仍为 1；文档 0 error、
  派生成功；
- 属性面板几何页：`变截面 i #1 竖向框架 500×500 → j #2 水平框架 300×600 ·
  线性插值 · 4 段/区间`；
- 一次撤销清掉 taper + taperSegments；重新指定后「清除变截面」回到常截面且
  `sectionId` 仍在；
- 浏览器 console / pageerror 0 error。

## 4. 本期边界（显式报告）

1. **对话框只支持两端桩号**（at=0 / at=1）。文档层与解析器仍接受 ≥2 个任意
   桩号（s2k 导入的 Nonprismatic 就是 0/1 两端；将来多桩号时扩对话框即可）。
   多桩号构件打开对话框时取 0/1 两端作初值，确认后会被改写成两端桩号。
2. 清除变截面**不删除** `sectionId`；同时保留的 `sectionId` 在 taper 生效期间
   被忽略，校验器给 warning。这是文档既定语义（taper 优先），不是本页新增。
3. AI 工具 `struct.update_member(s)` 的字段清单随 `MEMBER_UPDATE_FIELDS` 一
   起放开 `taper` / `taperSegments`；`docs/ai-tools/members-sections-materials.md`
   已同步。未改提示词分层，未跑需要真实 Key 的 p124/p125。
4. p137 验收脚本的「至少 14 条命令」改为「至少 16 条」；其余行为未改。

## 5. 文件清单

- 客户端：`assign-commands.js`、`assign-dialogs.js`、`assign-icons.js`、
  `properties.js`、`messages.js`
- 服务端：`examples/bio-demo-web/src/struct-edit.ts`、
  `examples/bio-demo-web/src/struct-tools-edit.ts`
- 测试：`client/test/assign-commands.test.js`、`assign-dialogs.test.js`、
  `properties-tabs.test.js`、`examples/bio-demo-web/src/struct-edit.test.ts`
- 验收：`docs/ui-mockups/real/p166-acceptance.mjs` + `p166-verify-log.txt` +
  `p166-01-node-coords.png` / `p166-02-taper.png`
- 文档：`docs/node-coords-taper.md`、`docs/assign-tab.md`、`README.md`、
  `docs/ai-tools/members-sections-materials.md`
