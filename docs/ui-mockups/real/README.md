# 真实界面截图

> **2026-12-24 视口截图**：新增 `viewport-screenshot-acceptance.mjs`（struct / CAD3D / BIM 三端真实下载；DOM 图例/提示叠加层进入 PNG 校验）。真机 **33/33**，证据见 `viewport-screenshot-verify-log.txt`，说明见 [`docs/viewport-screenshot.md`](../../viewport-screenshot.md)。

> **截图不入库**：本目录的 `*.png` 由验收脚本运行时生成，已在 `.gitignore` 中忽略
> （历史提交中的旧截图保留在 git 历史里，不再新增）。验收结果以脚本 PASS/FAIL
> 与 `*-verify-log.txt` 为准；需要在本地/CI 查看截图时重跑对应 `pXXX-acceptance.mjs`。

> **2026-12-22 ADR-0075 反应谱包络**：新增 `p363-rsa-envelope-acceptance.mjs`
> （真实 Chromium + 真实 `@building-in-one/fem-wasm@0.3.3`，隔离端口 5530）。
> 真机 **89/89**，覆盖真实 RSA 端力 / 反力幅值、静力+RSA 组合包络、视口 / 结果面板
> 的 min / max / governing 与应力 / 平衡拒绝；证据见 `p363-rsa-verify-log.txt`。

这里只保留**与当前代码一致**的验收截图。

> **2026-12-04 v7 joints 硬切**：现行文档模型是 v7（`joints` 一等实体，ADR-0056）。
> 本目录里 `p*-acceptance.md` 与脚本若仍出现 `points/corners/vertices`、`nodeRefs`、
> `isolatedNodes`、`member-end`，属于**该验收编写时的历史口径**；按 v6 形状断言的
> 脚本由另一分支统一迁移（任务书口径 49 个），本分支不改脚本。

> **2026-11-26 术语 P3 迁移后（ADR-0028）**：`MemberKind` 只剩
> `frame/surface/solid`，模型级 `segmentsPerMember` 已删除，文档只写 v5（读 v4|v5）。
> 本目录的脚本分两类：
>
> - **当前可复跑（自起服务）**：`p69-open-perf.mjs`、`p75-verify.mjs`、
>   `p78-acceptance.mjs`、`p79-acceptance.mjs`、`p80-acceptance.mjs`、
>   `p81-acceptance.mjs`、`p82-acceptance.mjs`、`p83-acceptance.mjs`、
>   `p84-acceptance.mjs`、`p85-acceptance.mjs`、`p86-acceptance.mjs`、
>   `p88-acceptance.mjs`、`p90-acceptance.mjs`、`p92-acceptance.mjs`、
>   `p93-acceptance.mjs`、`p94-acceptance.mjs`、`p96-acceptance.mjs`、
  `p97-acceptance.mjs`、`p99-acceptance.mjs`、`p102-acceptance.mjs`、
  `p103-acceptance.mjs`、`p104-acceptance.mjs`、`p106-acceptance.mjs`；
> - **历史存档（不再随主线运行）**：其余 `p36`–`p77` / `th` 脚本。它们需要手工
>   起服务，且断言的是各自时代的布局/文案/端点；P3 只迁移了它们构造的文档契约
>   （v5 + frame/surface，见 `P3-terms-migration.md`），**不保证在当前代码上通过**。
>
> **2026-11-26 术语 P2 合并后（`main@7f08e99`，UI 文案/面行为编辑）**：已按
> [`P3-terms-migration.md`](P3-terms-migration.md) §6 的待重截清单重跑
> `p75` / `p77` / `p79` / `p80` / `p81` 五个脚本（端口 5190–5194，全部 PASS），
> 清单内截图已更新。**重跑同时发现清单之外的 `p75-02/03/04`、`p77-01/02/04`、
> `p79-02/03/03b/04`、`p80-03/04`、`p81-04/06` 画面同样包含左树与表格类型列，
> 也就含旧文案，已一并重截**——§6 的“不依赖 P2 文案”只对纯示意/图例截图成立。
> 脚本选择器与断言无需修改（P3 的组头等待在 P2 后仍成立）。
>
> 截图中仍可能看到「边梁 S1」「板 150」等字样：它们是演示夹具的构件/截面**名称**
> （模型数据），不是角色术语；按任务边界（不改产品/夹具）保留。术语 UI 本身已无
> 梁/柱/墙/板角色词（`p81-05` 的表格类型列、属性「种类」与左树分组均为新文案）。

## 截图登记

> 下列文字是各次验收当时的登记，保留原貌以便追溯；是否随主线维护以上方分类为准。
> 标为“历史存档”的截图可能对应已经不存在的布局/文案/端点，**不要当作当前功能证据**。

`p0-main.png` / `p0-settings-display.png` / `p0-settings-ai.png` / `p0-settings-roots.png`
—— 设计系统 P0（样式治理）的**视觉不回退**证据（分支 `feat-design-p0`，基线
`main@73cf5ab`，端口 5299，1440×900）：token 抽取后主界面（左树/画布/右栏/底栏/
AI 条/状态栏）与设置「显示 / AI / 根目录」页配色、密度不变；与 P95 图逐像素比对，
设置面板内仅 3 / 8 像素抗锯齿差异，差异集中在背景右栏工作区路径文本。控制台
0 error。token/注入器/检查脚本/基线明细见 [`docs/design-system-p0.md`](../../archive/design-system/design-system-p0.md)。

`p106-*.png` + `p106-acceptance.md` + `p106-acceptance.mjs` + `p106-verify-log.txt`
—— 设计系统 **P2b（模型树 + 对话框壳/按钮 + 求解日志迁移到 bio-ui 原语/token）**
的验收（分支 `feat-design-p2b`，基线 `main@c8c6cd0`，端口 5149；性能基线用
detached worktree + 5148）：对话框标题栏 ✕ 改原语 `IconButton`，footer 原生
按钮统一 26px/6px/`--bio-accent`；求解日志的动作按钮/状态 chip 改用
`Button`/`StatusChip`（旧宿主退回 token 类），P93 的不可关闭/实时日志/重开语义
不变；模型树行/组头/空态/筛选条改 token 类、行内删除改真实 button，虚拟列表与
10 万构件行数/滚动帧不变（选择中位 279.8 → 280.6 ms）。真机 **53 / 53**，控制台
0 error；全仓测试 src 2909 / test 289 / workbench 857 / demo 642，i18n 66.5%，
check:styles 1129 → 978（−151），新增 0。明细见验收文档与
[`docs/design-system-p2b.md`](../../archive/design-system/design-system-p2b.md)。

`p104-*.png` + `p104-acceptance.md` + `p104-acceptance.mjs` + `p104-verify-log.txt`
—— **模型锁客户端与服务端同步**的验收（分支 `feat-lock-sync`，基线
`main@a6fa543`，端口 5148——5149 被并行任务占用，未抢）：界面锁定/解锁、
求解后自动锁都先 `POST /api/struct/lock`，成功后才改本地；刷新页面从
`/api/struct/state.locked` 静默恢复；服务端新增 `struct/lock-changed` SSE，
AI/HTTP 脚本改锁后客户端无需刷新即可看到。锁定时客户端写入口零请求、AI 工具
与 HTTP 写路由继续被拒（P89 的 409 契约保留）。真机 **30 / 30**，控制台
0 error；workbench 840（+10）/ demo 636（+12）/ src 2868 / test 289，i18n
66.0%，check:styles 新增 0。边界：进程级会话锁、不是多用户鉴权、不持久化。
明细见验收文档。

`p103-*.png` + `p103-draft-preflight.md` + `p103-acceptance.mjs` + `p103-verify-log.txt`
—— **CAD 的 DRAFT 模块启动/切换预检**的验收（分支 `feat-draft-preflight`，基线
`main@44ef7ca`；脚本默认端口 5149，本次因并行 worktree 占用实际跑 5151）：
`DRAFT_MODULE` 缺失时不再「struct 启动正常、切 cad-only 才在 dispose 之后炸」——
启动按 profile 预检，失败打印一次可操作诊断并 exit 1；切换在 dispose 之前返回
409 `draft-module-missing` / `draft-module-unreadable`，不 publish null、不写盘、
仍停留 struct；配置模块后启动/切换均成功，`/api/draft?name=plan` 真读到
draft-io 0.1.0（63 图元）。真机 **35 / 35**，控制台 0 非预期 error（仅既有
cad-only AI 回退 503 与故意 409 两条预期响应）；demo 624（+24）/ src 2868 /
test 289 / workbench 822，i18n 65.9%，check:styles 新增 0。明细见验收文档。

`p102-*.png` + `p102-acceptance.md` + `p102-acceptance.mjs` + `p102-verify-log.txt`
—— **项目级 AI 工具（保存 / 打开 / 导出）** 的验收（分支 `feat-ai-project-tools`，
基线 `main@ee92e70`，端口 5148/5147，1440×1200）：新增宿主工具 `struct.save` /
`struct.open` / `struct.export_results` / `struct.export_model`（全部 irreversible），
网关从"不可逆一律 403"改为"顶层 `confirmed:true` 才放行"，面板走"提案 → 应用 →
确认执行"两道用户动作；闭环用真磁盘项目跑通：改构件 → 保存后 `project.json` 变化、
未保存时 `struct.open` 要求 `discard:true`、导出 CSV 写进项目目录且 `../` 被拒。
真机 **56 / 56**，控制台 0 error（预期内 403 确认探测与既有 503 除外）；demo 600
（+18）/ src 2868 / test 289 / workbench 822 不变，i18n 65.9%，check:styles 新增 0。
明细（契约 / 安全边界 / 遗留）见验收文档。

`p97-*.png` + `p97-acceptance.mjs` + `p97-verify-log.txt`
—— 设计系统 **P1a（`bio-ui` 组件原语 + UI-kit 预览页）** 的验收（分支
`feat-design-p1a`，基线 `main@8c8cb11`，端口 5197，1440×900）：13 个纯 DOM
原语（Button/IconButton/Field/TextInput/Select/Checkbox/Switch/Card/Section/
StatusChip/FormRow/Toolbar/Spacer）在独立静态页里摆出 normal/disabled/loading/
error/invalid/selected 全部状态，经 `/vendor/bio-ui/index.js` 使用构建产物，
token 由 `tokensCss()` 注入（页面无裸色/内联样式）。真机 **46 / 46**：token 值、
disabled/loading 不回调、password reveal、校验态切换、Select/Checkbox/Switch、
Card/Toolbar/组合示例、Tab 焦点环，控制台 0 error、0 个 4xx/5xx。4 张图分别是
按钮、字段、卡片/状态、通栏深色组合。明细见
[`docs/design-system-p1a.md`](../../archive/design-system/design-system-p1a.md)。

`p95-settings-*.png` + `p95-settings-visual.md`
—— 设置对话框视觉改版的验收（分支 `feat-settings-visual`，基线 `main@30b0e46`，
端口 5150）：面板 1080×744、header 58 / footer 56、导航按 界面/模型与单位/插件/项目
分组（216px，1024 → 188px，当前项 3px 强调条）、label 置顶与两列栅格（服务商+模型
并排、地址/路径/Key 整行）、AI 页「连接/操作」两张卡与底部状态 chip、根目录卡片
（存在/可写/项目数 chip + 行内改名/移除）与独立添加卡（添加按钮右对齐）。真机
1440/1024 两档 **37 / 37**，控制台 0 error；显示页 checkbox/下拉、AI 填 Key（不点击
测试连接）、根目录添加/改名/移除均真机验证。明细见 `p95-settings-visual.md`。

`p96-*.png` + `p96-toolnames.md` + `p96-acceptance.mjs` + `p96-verify-log.txt` +
`p96-tools-evidence.json` —— **模型侧工具函数名规范化**的验收（分支
`feat-ai-toolnames`，基线 `main@30b0e46`，端口 5178/5177）：工具真实名带点
（`struct.get_document`）会让 DeepSeek/Kimi 直接 400；只把发给模型的
`tools[].function.name` 规范成 `^[a-zA-Z0-9_-]+$`（点号→下划线、64 位截断+
短 hash、撞名 `_2`），模型返回后再映射回真实名。本地假模型**按供应商规则严格
校验**（带点即 400），先复现错误再走真面板：struct profile 16 个服务端工具、
cad-only 15 个客户端工具全部合法无点号；模型回 `struct_get_document` →
真工具执行、面板工具行显示真实名；回 `struct_update_member` → 提案卡证据
`"tool": "struct.update_member"`、应用后 B1 截面真的改成 #6；未知名 → 可读
tool error 且循环继续；console 记录映射表。真机 **42 / 42**，控制台除故意
400 与既有 503 外 0 error；src 2779 / test 289（基线 277 + 12）/ workbench 800 / demo 573，i18n 64.5%。明细见验收文档。

`p94-*.png` + `p94-ai-feedback.md` + `p94-acceptance.mjs` + `p94-verify-log.txt`
—— AI 助手**发送后可见反馈**的验收（分支 `feat-ai-feedback`，基线 `main@d11b3e1`，
端口 5150/5149，假模型 + 真实无 Key 两段）：发送即自动展开抽屉、用户气泡先出现；
只读工具行带「只读，未修改模型」、失败工具行带「失败」；模型只调工具不写正文时补
「✓ 已完成（N 个工具调用）」；模型 502 时红色错误气泡保留原文、折叠条 `✕ 失败`；
busy 时输入框禁用，收起抽屉仍有 spinner，结果到达留未读点、点开清除；真实
`configured:false` 时 0 次 `/api/ai/chat`，显示「AI 未配置 + 去设置」并真的打开
AI 设置分区。真机 **38 / 38**，控制台除故意注入的 502 与既有 503 外 0 error；
src 2779 / test 277 / workbench 800 / demo 573，i18n 64.5%。明细见验收文档。

`p92-*.png` + `p92-struct-no-cad.md` + `p92-acceptance.mjs` + `p92-verify-log.txt`
—— struct 去 CAD + 工况树默认全折叠的验收（分支 `feat-struct-no-cad`，基线
`main@862401c`，端口 5150/5149）：struct 装配无 `bio-plugin-cad`、无 CAD 客户端
模块、「缺 CAD」降级为 0，能力 `cad=false`；`/api/draft/*` 与图纸提取端点回 503
并给可操作提示（不 500），`/api/tools` = 16 个 `struct.*`；功能区 8 个结构页签、
无 CAD 页签，AI 面板客户端 0 · 服务端 16；门式刚架可打开/求解/模型检查；工况树
初态全折叠、点箭头展开 2 条依赖、切到方板再回来恢复全折叠。cad-only 行为不变：
`bio-plugin-cad` 仍在、15 个 CAD 工具、页签 开始/文件/工具。真机 **52 / 52**，
控制台除既有 `/api/struct/state` 503 外 0 error；src 2773 / test 277 / workbench
774 / demo 562 / analysis 825 / model 501 / norm-cn 156，i18n 63.7%。明细见验收
文档。p92-01 工况树折叠特写、p92-01b 展开对照、p92-02 struct 整页、p92-03 AI
工具、p92-04 cad-only 整页。

`p93-*.png` + `p93-solve-modal.md` + `p93-acceptance.mjs` + `p93-verify-log.txt`
—— SAP2000 风格**求解模态 + 实时日志 + 求解期间禁止模型操作**的验收（分支
`feat-solve-modal`，基线 `main@5018f9f`，端口 5150；409 harness 用 5149）：
`RunOptions.onLog` 逐条输出开始/派生/每工况/组合/结束；`POST /api/solve/stream`
（NDJSON）先 log 后 result；模态求解中关闭禁用、Esc/Delete/底层点击无效、遮罩挡住
功能区与模型，完成后绿/琥珀/红摘要、可关闭，胶囊保留并可重开同一份日志；失败 422
多行原文完整；警告可跳「校验问题」；求解中 members / solve / solve/stream / open
四条 curl 均 409 `solve-in-progress`。真机 **47 / 47**（控制台 0 error）。同步内核
阻塞事件循环期间演示服务无法处理并发 HTTP，409 证据由同一份真实服务 + 产品 writer
的 harness 采集，详见 `p93-solve-modal.md`。

`p90-*.png` + `p90-ribbon-cad.md` + `p90-acceptance.mjs` + `p90-verify-log.txt`
—— CAD ribbon 迁入平台外壳**唯一功能区**的验收（分支 `feat-ribbon-cad`，基线
`main@5d81a0e`，端口 5154）：cad-only 下 `.bio-shell-ribbon` 只有 1 个、
面板内旧 `.bio-ribbon` 为 0，页签 = 开始/文件/工具（不含结构的 建模/定义/
荷载/分析/结果/视图），「开始」页保留 CAD 8 组 41 个命令；经外壳按钮画线 /
Ctrl+A / 删除 / 撤销 / 重做、捕捉 F3 / 正交 F8 / 栅格 F7 / Fit / 右键菜单 /
Delete / Ctrl+Z 全部可用；切 struct 后 8 个结构页签完整、无 CAD 页签，
`.bio-ribbon` 仍为 0；切回 cad-only 无残留。真机 **50 / 50**，控制台除既有
`/api/struct/state` 503（基线同样存在）外 0 error；src 2773 / test 277 /
workbench 770 / demo 538 全过，i18n 63.7%。明细见验收文档。

`p88-*.png` + `p88-tools.md` + `p88-acceptance.mjs` + `p88-verify-log.txt`
—— AI 工具接线（P1 客户端注册表 + P2 服务端网关 + 只读结构工具）的验收证据：
struct profile 下 AI 面板工具 = 15 个 CAD 客户端 + 6 个 struct 服务端；经 AI 调
`struct.get_document` 读到门式刚架 4 个构件、调 `struct.run` 用 femrs 求解、
调 `struct.check`；切 cad-only 后结构工具消失（服务端 0）、CAD 工具保留，切回恢复；
`/api/tools` 响应 `no-store`、不含 `cad.*`；控制台 0 error（预期 503 除外）。

`p3-*.png` + `p3-acceptance.md` —— P3（工况系统上界面）的验收证据：
工况对话框、组合对话框（kind + category）、工况树 + 状态徽标、结果选择器按状态过滤。

`p35-*.png` + `p35-acceptance.md` —— 3D 点画的验收证据（Playwright 实跑）：
构件两步点选 + 确认对话框（预填长度）、共享端点不产生重合结点、孤立结点
（刷新后仍在、可被吸附、连构件后同一撤销步删除）、支座预设、Ctrl+Z 撤销构件、
Esc 取消后左键旋转恢复。控制台 0 error。

`p40-*.png` + `p40-acceptance.md` + `p40-acceptance.mjs` —— 功能区小按钮多列
并排的验收证据：结果页 1051 → 556px、建模页 654 → 558px、文件页 562 → 402px；
小按钮 22px 三个一列、大按钮独占一列、混排保持注册顺序；1200 宽不折行，
480 宽仍靠横滚；控制台 0 错误。

`th-*.png` + `th-acceptance.md` + `th-verify-log.txt` + `th-acceptance.mjs`
—— 时程分析的验收证据：结构化时程荷载编辑器、时程结果（峰值表 + canvas
时间-位移曲线）、施加点改变后的峰值变化、trig 振荡、`method:'modal'` 被内核
拒绝时的原文、控制台 0 错误。

`p42-*.png` + `p42-acceptance.md` + `p42-verify-log.txt` + `p42-acceptance.mjs`
—— 连接单元技术债清理的验收证据：派生 `link-dangling-endpoint` 由服务端
（`/api/struct/state.warnings` + `POST /api/struct/links` 响应）单一下发，
提示条/属性面板逐字显示同一条原文；刷新后仍来自快照；端点连回构件后消失；
悬空连接删除后求解成功，控制台 0 错误。


`p44-*.png` + `p44-acceptance.md` + `p44-acceptance.mjs` + `p44-verify.txt`
—— R3（面板长文 / 对话框正文 / 错误提示接进 `t()`）的验收证据：设置抽屉里
切英文后模型树分组名与摘要、属性字段名、结果/荷载面板、表头、工况树全部变
英文；单位（β、L / m、mm）与分量符号不翻译；切回中文恢复；刷新后语言保持；
控制台 0 错误。错误外壳与诊断码保留由 `test/i18n-render.test.js` 钉住
（`Solve failed: [MATRIX_SINGULAR] singular matrix`）。

`p46-*.png` + `p46-acceptance.md` + `p46-acceptance.mjs` + `p46-verify-log.txt` +
`p46-console-errors.txt` —— 结果表「按分量」视图（位移 + 六类内力）的验收证据：
切「轴力 N」后列变 构件/工况/端/值/单位、每构件取绝对值最大的端；切「弯矩 M_y」
与总览最大弯矩一致；点功能区「剪力 V_z」底栏自动切到结果表并选中 V_z；未求解
工作区显示 `尚未求解`（无 0）；英文下分量标签与列头英文、单位与符号不变；
控制台 0 错误。

## 已删除的旧截图

2026-11-24：工况系统按 ADR-0024 破坏性重构（schema v4）后，P3 之前的所有截图
（84 → 15 张）都已失效——文档格式与分析模型形状都变了，旧画面无法对应任何可运行的
代码状态。按用户裁决直接删除，不保留历史版本。

**规则**：界面结构或数据模型变更后，旧截图必须重拍或删除；留着与代码不符的截图
比没有截图更糟（会让人以为功能还在）。

`p51-*.png` + `p51-acceptance.md` + `p51-acceptance.mjs` + `p51-verify-log.txt` +
`p51-console-errors.txt` —— 模型树只读「截面 / 材料」两组的验收证据：门式刚架
树里出现「截面 (2)」「材料 (1)」与 `被 N 次引用`；点截面行选中引用它的 N 根构件
（反向事件 `bio:struct-select-request` 的 `members` 与 usage 计数一致）、底栏构件表
只剩 N 行并出现「过滤中… 清除」条；点清除恢复；点 0 引用定义只提示、不清空选择；
切英文组名/副标题英文、定义名与尺寸不变；控制台 0 错误。画布像素级高亮待
`fix-delete-gaps` 的视口 `members` 分支合并后由集成分支复验。

`p52-*.png` + `p52-acceptance.md` + `p52-acceptance.mjs` + `p52-verify-log.txt` +
`p52-console-errors.txt` —— 删除构件/板墙「引用清单 + 确认 + 级联删除」的验收证据：
门式刚架里被恒载结点荷载引用的梁 B1 删除时先弹确认框（「删除构件 #2（B1），会一并
删除 1 处引用（单步撤销可全部恢复）」+「荷载：恒载样式 · 结点荷载（j 端）」），确认后
构件 4→3、恒载样式荷载行消失，**一次 Ctrl+Z 构件与荷载行一起恢复**；无引用的 B2
直接删除、不弹框；批量选 C1/C2 只弹**一个**汇总框（3 处引用、逐根一次撤销），确认后
两根都删、两次 Ctrl+Z 各恢复一根；取消后 `/api/struct/state` 的 document 逐字节不变；
板工作区里删板同样确认（「荷载：面荷载样式 · 面荷载」），一次撤销恢复板与荷载行；
控制台 0 错误。

`p65-*.png` + `p65-acceptance.md` + `p65-acceptance.mjs` + `p65-verify-log.txt` +
`p65-metrics.json` —— 第五个演示算例「大跨度网架」（9800 构件 / 2521 节点）的
前端性能验收：打开到左树 51.6 s、3D 画布可见 92.2 s（宿主与视口各拉一次
3.4 MB 的 `/api/state`）；左树 9800 行只渲染 24 行 DOM、展开 1.2 s；旋转
3 s 窗口 167 帧、p50 16.7 / p95 16.8 ms；求解 76.8 s / 8.8 MB、最大位移
448.2 mm（基本组合）；弯矩 M_z 视图 21.1 s、16.3 s 长任务。截图 01 整体、
02 树展开（+ 变形云图）、03 弯矩 M_z（+ 04 求解后整体）。明细见验收文档。

`p69-*.png` + `p69-open-perf.md` + `p69-open-perf.mjs` + `p69-open-perf-log.txt` +
`p69-open-perf.json` —— 大型结构**打开路径**性能验收（同一网架算例 9800 构件）：
`/api/state` 的 O(n²) 构件反查改为一次建索引，同机进程内 `buildStateResponse`
25.5 s → 3.4 s；打开到左树 51.6 s → **12.4–18.5 s**、3D 画布 92.2 s →
**18.1–37.9 s**（本机 loadavg 22–32，三趟区间）。`/api/state` 与
`/api/struct/state` 加在飞去重：并发 2 请求只构建 1 次、串行 2 次各构建 1 次；
页面的两次 `/api/state` 因产品时序（宿主 `await opener.open()` 后才装载插件）
串行而无法合并，已量化说明。自动求解 63–109 s 不归本任务。
截图 01 纯打开对照（拦 `/api/solve`）、02 正常打开后整体。

`p71-01-right-panels.png` + `p71-02-no-dropdown.png` + `p71-acceptance.md` +
`p71-acceptance.mjs` + `p71-verify-log.txt` —— 右栏精简验收：注销
`bio-plugin-struct.members`（构件与截面）与 `struct-workbench.loads`（荷载）后，
「属性」段只剩工作台属性面板、「分析」段只剩工况树；两段的
`.bio-stack-section-select` 数量为 0、selector 容器 `display:none`，段标题
不再出现下拉；「结果」「工作区」两段不受影响。截图 01 整页、02 属性/分析段标题
特写。明细见验收文档。

`p70-*.png` + `p70-result-perf.md` + `p70-acceptance.mjs` + `p70-verify-log.txt` +
`p70-metrics.json` + `p70-table-bench*.mjs/txt` + `p70-profile-summary.txt` ——
同一网架的结果视图 / 表格 / 载荷性能优化验收（分支 `feat-perf-result`）：
M_z 21.1 s → 6.1 s（16.3 s → 4.9 s 长任务），结果表 29,400 行缓存命中
0.16 s（原每次重绘 0.5 s 级），`/api/solve` 8.8 MB → 2.65 MB（gzip 3.32×，
解压后逐字段一致）；剩余 4.9 s 为 headless SwiftShader 的半透明填充光栅化，
如实记录未达 3 s 目标。截图 01 结果表 M_z、02 弯矩 M_z、03 求解后整体。

`p74-top-slot.png` + `p74-top-slot-collapsed.png` + `p74-ribbon-*.png` +
`p74-top-slot.md` + `p74-acceptance.mjs` + `p74-top-slot-log.txt` —— 顶部统一
成平台 `top` 槽位、Ribbon 作为该槽位唯一平台面板的验收（分支 `feat-top-slot`）：
与基线 `38c2938` 同视口对比，功能区条带 PNG **字节完全相同**（sha256
`b224125f…`），功能区 122 / 折叠 28px、工作行 851、画布 659、状态栏 27 全部
一致；top 不画 `.bio-slot-head`；折叠 28px 后画布 659 → 753；F9/F10/F11 与
选项卡切换正常。插件 `registerPanel({slot:'top'})` 抛错（保留给 `platform.ribbon`）。
38 / 38 项通过，控制台 0 错误。明细见验收文档。

`p76-01-ai-settings-status.png` + `p76-02-ai-test-fail.png` +
`p76-03-ai-panel-sync.png` + `p76-ai-ux.md` + `p76-acceptance.mjs` +
`p76-ai-ux-log.txt` —— AI 助手设置的用户反馈 / UX（分支 `feat-ai-ux`）：
`apiKey` 标 `secret` 后 `/api/settings` 不再回传明文（只给 `secrets.apiKey`
"已配置"与空的 `value/user`，表单渲染密码框）；设置页 AI 分区底部加真实状态条
（`已保存 · 服务端已读到 API Key（DeepSeek · deepseek-flash）` ↔ 未检测到）与
「测试连接」按钮（服务端 `GET /models`，8 s 超时，不扣费；假 key 显示真实 401，
不伪造成功）；保存/清空后 AI 面板经 `bio:settings-changed` 即时同步、不刷新页面。
38 项断言全过，控制台 0 错误。

`p75-*.png` + `p75-default-view.md` + `p75-verify.mjs` + `p75-verify-log.txt` ——
「打开即原始模型 / 客户端不自动求解 / 树与 3D 画布并行加载」验收（分支
`feat-default-view`，端口 5170）：门式刚架与大跨度网架（9800 构件）打开后
network **0 次 `/api/solve`**、`/api/state` 只发 1 次（宿主 open 与视口几何共用
首屏预取）；默认 HUD 只有「原始构架」、无色标、结果页「原始模型」勾选、状态栏
「尚未求解」；切「变形」只弹「暂无结果：请先在「分析」页点求解」且零请求；
分析页手动求解恰好 1 次、成功后自动锁定、变形可看、再切其它视图不重复求解。
树/画布时序：门式刚架 2.4 s / 8.2 s（首次交互 10.3 s），网架 10.5 s / 17.2 s
（首次交互 20.5 s）；旧行为网架树 9.4–13.0 s、画布 16.8–20.1 s、`/api/state`
3 次、还会重复 open+求解，且求解尾巴 63–109 s 已消失。截图 01 原始模型、
02 首屏网络摘要（`/api/solve × 0`）、03 求解指路 toast、04 求解后锁定 + 变形；
另存 05 网架原始模型整页。明细见验收文档。**2026-11-26 术语 P2 合并后按 P3 §6
重跑（端口 5190，PASS 32/32），p75-01–05 全部重截**：01/03/04 的左树分组与构件行
为「框架 / 面 / 体块」，02/05 分别是网络摘要与网架整页；脚本选择器无需改
（等待任意 `.bio-tree-group-header` 的计数）。

`p75-01` 等截图右下角的「插件装配失败 `bio-plugin-cad`」提示条是当前演示服务
既有的装配问题（P2 的 `p82-*` 截图里同样存在），与术语迁移无关，未在本任务处理。

`p78-*.png` + `p78-lock-proxy.md` + `p78-acceptance.mjs` + `p78-verify-log.txt` ——
「模型锁 × 轴网生成」的 Proxy 不变量修复验收（分支 `fix-lock-proxy`，端口 5167）：
桥接源用 `Object.defineProperties` 挂 `generate` / `previewGeneration` / `undo`
（默认 non-writable、non-configurable），`withModelLock` 的 Proxy `get` 返回守卫
函数违反"非可配置只读数据属性必须返回原值"的不变量，读 `source.generate` 抛
TypeError、「轴网生成」对话框打不开（`a9aa5b7` 引入模型锁时触发）。改为逐属性
复制描述符的普通对象包装（getter/setter 转发、写方法锁定时返回守卫/解锁透传原
函数）后：未锁定点「轴网生成」对话框打开、预演 200；锁定态对话框中的「生成」被
兜底闸门拦住并显示解锁路径、零 `POST /api/struct/generate`；解锁后对话框仍正常
打开。24 / 24 项通过，控制台 0 error。明细见验收文档。

`p79-*.png` + `p79-releases-ui.md` + `p79-acceptance.mjs` + `p79-verify-log.txt`
—— T4b「端部释放属性编辑 + 变形/内力图改用单元端位移」验收（分支
`feat-releases-ui`，端口 5166）：属性面板出现 i/j 两端 × 6 分量的释放复选框，
勾选走 `/api/struct/members` 既有编辑命令（可撤销、锁定零请求），机构规则把
对端同名平动/扭转项禁用并给 tooltip（ry/rz 两端释放是标准铰）；清空删除文档
字段。门式刚架 B1 j 端 + B2 i 端同时释放 ry/rz 后求解，响应带
`elementEndDisplacements`，共享节点两侧端转角不同（Δθ≈4.56e-3 rad → 变形图
折角）、铰端 My=Mz=0；解锁取消释放再求解，响应没有端位移字段，变形恢复光滑。
保存下载的 project.json 保留 releases。48 / 48 项通过，控制台 0 error。因门式
刚架竖向荷载下框架主弯矩是 My、Mz 沿框架恒 0，另附 p79-03b 的 My 图；明细见验收文档。
**2026-11-26 术语 P2 合并后重跑（端口 5192，48/48），p79-01–04 全部重截**（左树
「框架 / 面 / 体块」、表格类型列、属性面板类型行）。


`p77-*.png` + `p77-file-new.md` + `p77-acceptance.mjs` + `p77-verify-log.txt`
—— 文件页「新建」磁盘项目工作区 + 设置入口迁移的验收（分支 `feat-file-new`，
基线 `1a34ee4`）：左栏不再有 ⚙，「文件」页最后新增「系统」组大按钮「设置」；
「新建」排在「打开」之前，对话框浏览 `WORKSPACE_ROOT` 下目录、命名项目后
创建 `fs:<相对路径>` 工作区（目录 + 合法 v5 `project.json`），左栏自动出现并
打开；画一根框架后「保存」直接原子写回项目文件（状态栏「已保存到项目目录」，
guid 不变）；同名项目行内报错。真实写盘 + 回读核对，46 / 46 项 PASS，控制台
0 错误（同名 400 为脚本预期）。明细见验收文档。**2026-11-26 术语 P2 合并后
用手工服务重跑（端口 5191，`BIO_WORKSPACE_DIR=/tmp/p77-workspace`，46/46），
p77-01–04 已重截**（新建后左树为「框架 / 面 / 体块」，空组说明为
「文档里没有框架构件。」）。

`p81-*.png` + `p81-undo-redo.md` + `p81-acceptance.mjs` + `p81-verify-log.txt`
—— 结构模型编辑的**完整撤销 / 重做**验收（分支 `feat-undo-redo`，基线 `731d7b8`，
端口 5164）：服务端会话级快照双栈（每步"操作前文档 + 中文操作名"），路由层统一
覆盖构件 / 节点 / 支座 / 连接 / 荷载 / 样式 / 工况 / 组合 / 材料 / 截面 / 导入 /
轴网生成替换；清结果与求解不进历史。一次用户动作 = 一步：多选批量由客户端
`historyGroup` 合并（视口框选 4 根改释放 = 4 个请求 / 1 步 / 一次 Ctrl+Z 全回退）；
默认 30 步 + 200 MB，超限淘汰最旧。`/api/struct/state` 新增 `history`
（canUndo/canRedo/标签/两栈计数），`POST /api/struct/redo` 与 undo 同形；
锁定态零请求并提示（服务端也接受明示 `locked:true` → 409）；撤销 / 重做恢复用
`preserveResults` 保留结果缓存、由既有 `inputHash` 判过期，结果区显示「结果已过期」。
快捷键 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z（输入框内不抢）+「建模 → 编辑」组大按钮 +
`已撤销：… / 已重做：…` 提示；打开文档 / 切工作区清空历史。真机 **60 / 60** 通过，
控制台 0 error。明细（端点清单 / 粒度规则 / API 形状 / 上限策略 / 遗留）见验收文档。
**2026-11-26 术语 P2 合并后重跑（端口 5194，60/60），p81-01–06 全部重截**：功能区
「编辑」组撤销/重做按钮、建模页「框架」按钮与「框架与面 / 节点与支座」分组、
左树「框架 / 面 / 体块」。

`p80-*.png` + `p80-member-segments.md` + `p80-acceptance.mjs` + `p80-verify-log.txt`
—— 构件级细分（`DocumentMember.segments`，仅 frame，1–64）验收（分支
`feat-member-segments`，端口 5165）：属性面板出现「细分段数」输入（1–64、
缺省 1、只显示 frame），写 4 后 `/api/state` 结点 5→8、单元 4→7，模型树仍只有
一行 B1；4 段求解后 B1 端位移 / 首末段端力与 1 段基线相对误差 4.2e-15 /
2.4e-15（< 1e-9），变形图与 My 内力图正常。64 段 64 单元、求解 3.06 s；
0.00001 m / 64 段 → HTTP 422 `segments-too-small` 可读错误（0.001 m / 64 段
= 1.56e-5 m > 1e-6 m 容差，属合法细分，如实记录）。33 / 33 项通过，控制台
0 error（短构件 422 为预期失败请求）。明细见验收文档。**2026-11-26 术语 P2 合并后
重跑（端口 5193，33/33），p80-01–04 全部重截**（属性面板类型行/细分段数、左树
「框架」行、表格类型列）。

`p82-*.png` + `p82-terms-ui.md` + `p82-verify-log.txt` —— 术语 P2（UI / 文案 / i18n +
面行为编辑）验收（分支 `feat-terms-p2`，基线 `e924d9f`，端口 5163）：模型树分组改为
框架 / 面 / 体块、构件行与表格类型列按维度显示（面按行为加后缀）、属性面板类型行改为
「框架 / 面 / 体块」；面构件新增「面行为」下拉（壳 / 板 / 膜 / 只导荷），写回既有
`POST /api/struct/members`（可撤销 / 重做、document-changed、与求解互斥、锁定零请求），
`plate/membrane` 显示「派生未实现（P4 内核）」并引用 `/api/struct/state.derivationError`
的服务端原文、`solid` 显示「未实现（等 P5）」；只导荷面不派生单元且其余面照常派生。
门式刚架 / 四边简支板真机 **35 / 35** 通过；除切 plate 后 fail-closed 的预期 500 外
控制台 0 错误。明细（词条增删、服务端补丁契约、误码、遗留）见验收文档。

`p83-*.png` + `p83-load-tools.md` + `p83-acceptance.mjs` + `p83-verify-log.txt`
—— 荷载三入口：节点荷载 / 框架荷载 / 面荷载验收（分支 `feat-load-tools`，基线
`7f08e99`，端口 5160）：荷载页拆成三条独立命令（同组大按钮、图标区分、类型锁定，
旧的单一 `struct.load.apply` 删除，不留重复/失效按钮），三条都复用既有
`POST /api/struct/loads`（样式 / 锁定守卫 / 撤销重做 / document-changed）。
节点荷载把派生节点 / 支座端点映射为 `member+end`，同坐标多构件按 **member id 最小**
规范化并提示；孤立节点 `isolatedNodes`、构件中间控制点、Link 如实说"不能施加"，不给假入口。
选中不兼容实体（如选中面点「框架荷载」）只预选第一根可施加构件并给可读提示，下拉里
不会有错类型。门式刚架 / 四边简支板真机 **77 / 77** 通过，控制台 0 error；三条荷载
各撤销 / 重做一次，锁定态三条命令零请求 + 提示。明细（命令契约 / 端点规则 / 词条 / 遗留）
见验收文档。

`p84-*.png` + `p84-workspace-roots.md` + `p84-acceptance.mjs` + `p84-verify-log.txt`
—— 多工作区根目录（roots）验收（分支 `feat-workspace-roots`，基线 `7f08e99`，
端口 5159）：磁盘项目从单根 `fs:<相对路径>` 升级为多根命名空间
`<根 id>:<相对路径>`（旧 `fs:` id 仍解析到 default 根，项目文件不动）。默认根用
`BIO_WORKSPACE_DIR` 播种（缺省 `~/bio-projects`），env 只影响首次播种；根列表
持久化在 `DATA_DIR/workspace-roots.json`（版本字段 + 原子写），已有配置后不再看
env。设置页新增「工作区根目录」：列出名称/路径/存在/可写/项目数与默认徽标，
支持添加（绝对路径 + 服务端 realpath/可写/重复校验）、行内改名、两步移除确认
（逐字写明只取消显示、不删除文件）；当前打开的项目属于该根时服务端 409 阻止并
在设置页显示可操作原因。文件管理器顶部根选择器按根只读浏览；新建项目对话框
顶部根下拉，路径预览显示 `根名/相对路径/项目名`，创建返回带根前缀的 id 并自动
打开/保存。跨根发现按 canonical 路径去重（嵌套根给 warning）。真机 **37 / 37**
通过，控制台 0 error；demo 505 / 文件插件 18 项测试通过。明细（env 语义 / id
规则 / 移除行为 / API / 遗留）见验收文档。

`p85-*.png` + `p85-load-groups.md` + `p85-acceptance.mjs` + `p85-verify-log.txt`
—— 荷载页按 节点荷载 / 框架荷载 / 面荷载 **三个独立组**重排，并在框架组新增
**温度荷载**与**应变荷载**（各自独立按钮、类型锁定、真实写入文档并参与求解）
的验收（分支 `feat-load-groups`，基线 `c9b6ab4`，端口 **5158**）：组顺序
节点 20 → 框架 30 → 面 40（卸载独立组 50），框架组内框架荷载大按钮、温度 /
应变小按钮；旧 group `apply`（组名「施加」）与单一入口 `struct.load.apply`
不再存在。温度 `dtUniform/dtGradient/alpha` 与应变 `eps0` 都走
`POST /api/struct/loads`，走样式 / 锁定 / 撤销 / 重做 / document-changed；
求解结果与基线对比（位移向量最大差 3.6e-4 m、7.5e-4 m，梁 B1 轴力
−8.95e3 → −1.15e4 → −6.24e3 N）证明两者真实生效。门式刚架 / 四边简支板
真机 **70 / 70** 通过，控制台 0 error；锁定态五条命令零保存请求；选中面时
温度 / 应变 / 框架按钮都只预选框架并给可读提示。明细（组 / 命令契约、温度
字段与求解数字、应变文档/IR/派生/适配契约、测试数字、遗留）见验收文档。

`p86-*.png` + `p86-profile-switch.md` + `p86-acceptance.mjs` + `p86-verify-log.txt`
—— 受控 profile 切换（方案 A：服务端 dispose/apply + 客户端整页重载）验收（分支
`feat-profile-switch`，基线 `main@c9b6ab4`，端口 5157）：ribbon「文件 → 系统 →
切换专业」列出 struct / cad-only / arch-scheme（当前项带「（当前）」）；有未保存标记时先弹
「切换将关闭当前项目，未保存修改会丢失」，取消则零切换请求、仍 struct；确认后
服务端 `runtime.dispose() → apply(target)`，客户端整页重载到 `/`（不带旧
`?workspace=`）。cad-only 下 `/api/profile` 只剩 cad/ai 客户端模块、struct 端点
503 + 「可在『文件 → 系统 → 切换专业』…」指引、CAD 界面 + 15 个真实 CAD 工具 +
AI 面板，无 struct 面板/命令残留；切回 struct 后 struct 端点恢复、磁盘项目文件
仍在且可重新打开。选择原子写入 `DATA_DIR/active-profile.json`，启动优先级
`BIO_PROFILE` > 持久化 > struct（同 DATA_DIR 无 env 重启保持上次选择）。真机
**50 / 50** 通过，控制台 0 error（除切换瞬间旧页面 `/api/struct/state` 的预期
503）；新增 20 项单测。明细（切换契约 / 保护 / 回滚 / 503 清单 / 遗留）见验收
文档。

`p87-*.png` + `p87-forced-displacement.md` + `p87-acceptance.mjs` + `p87-verify-log.txt`
—— 按工况的**强制节点位移**（方案 B）验收（分支 `feat-forced-displacement`，基线
`main@3b69d6b`，端口 **5157**）：文档层新增 `DisplacementLoad`
（`kind:'displacement'`，构件端点 + 六分量，只 frame），派生进 IR
`LoadCase.prescribedDisplacements`（`node` + 长度 = `dofs` 的 `values`），适配层
在 `#applyRestraints` 之后逐自由度 `setConstraint`（不改 femrs）。同工况同结点/
自由度多来源**线性累加**；与模型级 `Support.settlement` 同自由度时**工况值覆盖**；
非零弹簧 + 强制位移显式拒绝。只支持 `linear-static` / `p-delta`（非线性 / 弧长 /
阶段 / 模态 / 屈曲 / 时程 / 反应谱显式拒绝）。真机轴杆 L=6 m、E=210 GPa、
A=0.02 m²、δ=0.01 m → N=EAδ/L=**7.0e6 N**（相对误差 <1e-9），两工况组合按叠加，
p-delta 同样通过。荷载页「节点荷载」组新增第二个大按钮「强制节点位移」（order 25，
类型锁定、六分量 m/rad、行内校验），荷载表类型列显示「强制节点位移」；门式刚架
柱顶 ux=0.01 后位移 1.074e-3 → 1.0e-2 m、反力最大 3.0e4 → 2.098e5 N；撤销/重做、
锁定零请求、孤立节点提示、选中面拒绝都通过。真机 **51 / 51**，控制台 0 error；
src 2746 / workbench 770 / analysis 825 / model 501，i18n 62.8%。明细（契约 /
累加覆盖规则 / 支持类型 / 数值对拍 / 遗留）见验收文档。
