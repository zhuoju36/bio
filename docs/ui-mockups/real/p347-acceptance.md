# P347 真机验收：视口内核 Phase 2（picker / selection / hidden filter + 结构视口接入）

- 脚本：[`p347-acceptance.mjs`](p347-acceptance.mjs)
- 日志：[`p347-verify-log.txt`](p347-verify-log.txt)（64/64 PASS）
- 性能：[`p347-perf.json`](p347-perf.json)
- 路线图与 Phase 2 执行结果：[`docs/viewport-core-migration.md`](../../viewport-core-migration.md)

## 运行

```bash
pnpm run build
node docs/ui-mockups/real/p347-acceptance.mjs
# 只调试结构接入、跳性能 A/B：
BIO_P347_SKIP_PERF=1 node docs/ui-mockups/real/p347-acceptance.mjs
```

脚本自起 `BIO_PROFILE=struct` 演示服务（端口 5347，`BIO_P347_PORT` 可覆盖），
数据/工作区在 `/tmp/p347-*`，结束自清理。

性能 A/B 首次运行会 `git worktree add --detach /tmp/p347-baseline <ref>`
（默认 `f42513fb`，即 Phase 1 提交）——只读该 worktree 的
`packages/bio-plugin-struct/client/**` 源码（不构建），通过 Playwright 路由替换
`/plugins/bio-plugin-struct/**`，其余（宿主/three/服务/夹具）完全相同。离线或
裸仓环境请用 `P347_BASELINE_REPO` 指向已有的 Phase 1 checkout。

## 覆盖（64 断言）

### A. 内核真实浏览器契约（应用页内 import `/vendor/bio-viewport/index.js`）

| 组 | 断言 |
|---|---|
| Picker 射线 | NDC 中心射线从相机指向原点 |
| provider | `pickables()` 命中由 `resolve()` 解析出选择；`resolve` 返回 null 时继续下一个 provider；hover 与点选同一管线；`PickHit` 带世界命中点 |
| 屏幕点拾取 | 索引粗筛 + 世界阈值 + 沿射线最近 + 可选性过滤 |
| 屏幕线段拾取 | 同上（线段最近点） |
| 框选 | 窗口（完全包含）/ 交叉（碰到就选） |
| 选择集 | replace → add → toggle 合并顺序、主选中（构件优先）、清空、事件次数（4 次变化 4 个事件）、过滤计数 |
| 过滤 | 隐藏构件 / 整类隐藏结点不可选；模型锁只禁编辑；快照含隐藏计数 |
| 投影签名 | 稳定且随相机变化 |

### B. 结构视口接入（三层框架夹具，75 构件）

- **接入证据**：`selectionDiagnostics().picker.mode === 'host'`；
  点选后 `lastPickKind==='screen'`、`screenIndexBuilds > 0`；
- **点选**：`memberScreenPoint(5)` → 画布像素 → `pickMemberAt` 命中 #5 →
  真实点击后 `selectedMembers=[5]`、`selectionRef={kind:'member',id:5}`、
  选择状态机来源 `pointer`；
- **多选**：Shift 点选追加（`[5,6]`）；Ctrl 点选翻转（回到 `[6]`）；
- **清空**：Esc 清空 + 来源 `keyboard`；点空白清空；清空后可重新点选；
- **hover**：结果云图视图下鼠标移到构件中心，`resultColorDiagnostics().hoverMemberId`
  命中同一构件（与点选同一拾取管线）；
- **框选**：右→左交叉框选命中构件（诊断 `box.mode='crossing'`、命中数）；
  左→右窗口框选全画布选中 **75/75** 根可见构件（诊断 `box.mode='window'`）；
- **隐藏过滤**：隐藏 #5 后同一位置不再命中、统一闸门记录
  `filter.hidden.member=1`、窗口框选只剩 **74/75**；还原后隐藏集合为空；
- **锁定**：`boot:struct-lock-changed` 锁定后 `filter.modelLocked=true`、
  `lock-guard` 的 delete/draw 均不可、**仍可点选且选择照常**、Delete 不删模型
  （构件数 75 与选择均保持）；解锁后闸门恢复；
- console / pageerror：0 error。

### C. 性能（同机 A/B：Phase 1 客户端源码 vs Phase 2）

| 指标 | 基线（Phase 1 源码） | Phase 2 | 变化 |
|---|---:|---:|---:|
| 3 层夹具点选（1000 次/轮，9 轮最小） | 0.014 ms | 0.015 ms | +7.1% |
| 10k 框选（端到端脚本，9 轮最小） | 13.14 ms | 11.98 ms | −8.8% |
| 10k 选中 1 根 viewportOnly | 13.20 ms | 13.60 ms | +3.0% |
| 10k 选中 50 根 viewportOnly | 13.86 ms | 14.24 ms | +2.7% |

> 门禁：同机 A/B **≤ +10%**（点选 / 框选 / 10k 选中）。微基准取轮内**最小值**
> （与 `screen-index.test.ts` 的查询加速比同一口径）；中位数会被宿主负载/GC
> 偶发尖峰抬高，同时记录在 `p347-perf.json` 里供人工核对。Phase 1 已提交的
> `p345-baseline.json` 数字也并列记录，但**不作门禁**（跨运行波动 ±20%）。

## 回归（同一 worktree，全部真机跑过）

`p235` 73/73、`p295` 54/54、`p296` 131/131、`p301` 65/65、`p312` 68/68、
`p313` 71/71、`p315` 73/73、`p324` 87/87、`p331` 80/80、`p338` 38/38；
`pnpm run build` / `typecheck` / `check:styles` 全 0；`bio-viewport` 74 项、
`bio-plugin-struct` client 797 项 Node 测试全过。

## 限制（如实）

- **CAD3D 未接入**：`bio-plugin-cad3d` 一行未动；框选/点选/Gumball 仍是它自己
  的实现。内核的 provider 契约（对象 + `subId`）已具备接入条件，但按任务边界
  本阶段不做；
- **结构仍是适配层**：`PickProvider` 的 provider 路径已在内核落地并有 Node
  契约测试，但结构视口用的是内核低层 API（射线 + 屏幕索引 + 框选），没有把
  自己注册成 `PickProvider`——provider 化在 Phase 5；
- **选中高亮仍在结构插件**：内核只负责"选中了谁"，胖线/发光层仍在
  `bio-plugin-struct`；
- **锁是模型级**：结构 v1 没有逐对象锁；内核 `SelectionGate` 支持逐对象锁，
  结构侧 `locked` 集合恒为空；
- **点选成本的量级**：Phase 2 点选约 0.015 ms/次（Phase 1 0.014 ms），
  差异在**微秒**量级；逐次 `performance.now()` 本身就占约 1–2 µs/次，所以
  `selectionDiagnostics().picker.lastPickMs` 默认不测（设
  `globalThis.__BIO_VIEWPORT_PICK_TIMING__ = true` 才计时）；
- **A/B 基线依赖 git worktree**：首次运行会创建 `/tmp/p347-baseline`，只读源码；
  离线环境需自备 `P347_BASELINE_REPO`；
- **CI 未接 Playwright**：沿用仓库既有约定，缺依赖时脚本以退出码 2 明确失败。
