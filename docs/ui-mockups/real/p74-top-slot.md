# P74 验收：顶部统一成 `top` 槽位，Ribbon 作为平台面板

分支 `feat-top-slot`（worktree `/home/zhuoju36/software-automation/bio-wt/top-slot`，
基线 `38c2938`）。目标：架构上顶部也是槽位，但**功能区外观与命令契约完全不变**；
插件不得占用顶部槽位。

## 1. 最终契约

| 项 | 结论 |
|---|---|
| `SlotId` | `'top' \| 'left' \| 'main' \| 'right' \| 'bottom' \| 'ai'`（6 个） |
| 顶部根节点 | `section.bio-slot.bio-slot-top.bio-ribbon-host`，`data-slot="top"`、`data-layout="tabs"`；`.bio-shell` 第一行 |
| 槽位头 | **不建** `.bio-slot-head`（不是隐藏），因此没有外壳标签栏/折叠按钮 |
| 面板 | 平台内部登记唯一面板 `platform.ribbon`（`order: 0`，`mount` 把 `ribbon.root` append 进 body）；外壳创建时完成，早于任何插件装配 |
| 插件注册 | `registerPanel({ slot: 'top', … })` **抛错**：`top 槽位保留给平台功能区（platform.ribbon），插件面板请使用 left / right / bottom` |
| 布局 | `DEFAULT_SLOT_LAYOUT.top = 'tabs'`；top 不在 `STACKABLE_SLOTS`，显式 `stack` 告警后退回 `tabs` |
| 折叠/尺寸 | 不参与 `ResizableSlotId`、F9/F10/F11 与拖拽；功能区折叠仍由 `ribbon.ts` 自己的按钮/Ctrl+F1 管（122 ↔ 28px） |
| 可见性 | 有面板即显示；`setSlotVisible('top', …)` 无效（功能区恒常驻，不允许临时隐藏） |
| 插件入口 | `shell.ribbon`、`registerRibbonCommand` 行为与签名不变 |

`top` 只允许平台面板的理由：功能区是全局命名的平台部件，命令入口必须始终可见；
若允许插件注册/切换，插件可以把它顶掉。将来若要支持"插件在顶部贡献"，
建议由平台面板暴露 `regions`（贡献条挂在功能区边缘），**不要**重新开放
`registerPanel({slot:'top'})`——见 §7。

## 2. 外观对比（与基线 38c2938 逐像素）

方法：两个服务同机、同视口（1600×1000，DPR 2）、同 Chromium：

- 本分支：`PORT=5171`
- 基线 `38c2938`：临时 worktree `/tmp/bio-p74-baseline`，`PORT=5170`
- 两边都等首屏装配稳定并让启动提示消失后测量/截图

| 指标 | 基线 | 本分支 | 结论 |
|---|---|---|---|
| 功能区高度 | 122px | 122px | 一致（任务书写 118，实际 CSS 是 122，见 `ribbon.ts`） |
| 工作行高度 | 851px | 851px | 一致 |
| 主画布槽位高度 | 659px | 659px | 一致 |
| canvas 高度 | 659px | 659px | 一致 |
| 状态栏高度 | 27px | 27px | 一致 |
| 功能区条带截图 | sha256 `b224125f…f4241` | sha256 `b224125f…f4241` | **PNG 字节完全相同** |
| 折叠后功能区 / top | 28px / 28px | 28px / 28px | 一致；画布 659 → 753（+94） |
| 折叠态功能区条带 | — | — | 同样逐像素一致 |

功能区条带证据：`p74-ribbon-baseline.png` 与 `p74-ribbon-top.png`（36 KB，字节相同）。
选项卡 8 个、分组 23 个、勾选槽 18 个、折叠按钮、品牌字标 `BiO` 都在。

DOM 断言：`.bio-slot-top` 存在且就是 `.bio-ribbon-host`；top 内 `.bio-slot-head`
数量 **0**；`.bio-slot-top .bio-shell-ribbon` 数量 1；`.bio-shell` 第一行是 top。

## 3. 折叠 / 快捷键 / 切选项卡

| 操作 | 结果 |
|---|---|
| 点功能区折叠按钮 | 功能区 122 → **28**，top 槽位同步 28，画布 659 → **753** |
| 再点展开 | 恢复 122 / 659 |
| F9 | 左栏折叠/展开正常（`F9` 两次：hidden true → false） |
| F10 | 底栏折叠/展开正常 |
| F11 | 右栏折叠/展开正常 |
| 点「分析」→「文件」 | 选项卡切换正常，功能区高度不变（122） |

## 4. 截图与日志

- [`p74-top-slot.png`](p74-top-slot.png)：整页（功能区展开）
- [`p74-top-slot-collapsed.png`](p74-top-slot-collapsed.png)：整页（功能区折叠 28px）
- [`p74-ribbon-baseline.png`](p74-ribbon-baseline.png) / [`p74-ribbon-top.png`](p74-ribbon-top.png)：功能区条带逐像素证据
- [`p74-top-slot-log.txt`](p74-top-slot-log.txt)：38 / 38 项 PASS
- [`p74-acceptance.mjs`](p74-acceptance.mjs)：本验收脚本（两个服务，Node 内比较 PNG 字节，无需 Pillow）

环境备注：两个服务日志里都有同一句 `装配失败 bio-plugin-cad: 插件已装载但构造失败`
（基线同样存在，本任务未触碰该插件）；页面控制台 **0 错误**，截图在启动提示
消失后拍摄。

## 5. 测试与验证

| 命令 | 结果 |
|---|---|
| `./node_modules/.bin/tsc -b` | 通过 |
| `node --test packages/bio-ui/src/*.test.ts` | **187 / 187** 通过（shell 63 / 63；基线 shell 60） |
| `node --test packages/bio-i18n/src/*.test.ts` | **42 / 42** 通过 |
| `pnpm run typecheck` | 通过（21 个 tsconfig.test.json + 2 个脚本，0 error） |
| `pnpm test` | **3849 / 3849** 通过（2561 + 259 + 659 + 370；skipped 23，全部为既有跳过项；0 fail） |
| `node scripts/i18n-coverage.mjs` | **61.0%**（1576 / 2582；基线 1575 / 2581 = 61.0%，本任务新增 1 条已收录诊断文案） |

## 6. 改动落点

- `packages/bio-ui/src/types.ts`：`SlotId` 增加 `top`；文件头槽位表/布局图加 top；
  补充"平台功能区专用、插件不可占用"的契约与 `setSlotVisible('top')` 语义。
- `packages/bio-ui/src/shell.ts`：`SLOT_IDS`/`DEFAULT_SLOT_LAYOUT` 加 top；
  `makeSlot('top')` 不建槽位头、保留 `.bio-ribbon-host` 类；外壳第一行改为 top
  槽位；内部 `registerPlatformPanel` 登记 `platform.ribbon`；`registerPanel`
  拒绝 top；top 不参与折叠/`setSlotVisible`。
- `packages/bio-ui/src/styles.ts`：`.bio-slot-top`（通宽、不抢高度）与
  `.bio-slot-top > .bio-slot-body`（flex column、padding 0、不滚动）。
- `packages/bio-ui/src/messages.ts`：`bio-ui.shell.29` 拒绝文案。
- `packages/bio-i18n/src/messages.ts`：`panel.ribbon`（中/英）；同步
  `messages.test.ts` 的 key 清单。
- `packages/bio-ui/src/shell.test.ts`：top 结构/宿主/无槽位头、插件注册拒绝、
  top 不可隐藏、堆叠告警扩展；旧"功能区在通宽宿主里"断言改为 top 槽位版本。
- `docs/ui-layer.md`：外壳段落加"顶部槽位（平台功能区专用，插件不可占用）"。

## 7. 遗留 / 建议

1. **顶部插件贡献**（未做，任务边界外）：若以后需要插件往顶部放东西
   （全局工具条、状态 chip），建议由 `platform.ribbon` 暴露区域（例如
   `context.region('ribbon.trailing')`）或新增平台管理的贡献点，明确
   "贡献不是面板"：功能区不允许被切换/隐藏。不要恢复 `top` 的多面板语义，
   否则又是一个能把命令入口切走的槽位。
2. **`panel.ribbon` 标题目前不显示**：top 不画标签栏，标题只用于诊断/辅助
   技术。若将来做顶部区域，可以把它作为该区域的无障碍名称。
3. **`slotLayout.top='stack'` 的告警**属于既有单面板规则，保留；`top` 不需要
   单独的布局配置——当前只为让 6 个槽位共用解析/告警路径。
4. 任务书写的功能区高度 118px 与代码不符：`ribbon.ts` 的 `.bio-shell-ribbon`
   是 122px（28 + 94），折叠 28px。本任务保持 122px 不变，验收数字按实测记录。
