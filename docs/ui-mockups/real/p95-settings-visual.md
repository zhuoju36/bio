# P95 设置对话框视觉改版验收

分支 `feat-settings-visual`，基线 `main@30b0e46`。只改设置 UI（bio-ui 外壳设置
样式/结构、schema 表单渲染、显示页、AI 分区、工作区根目录分区），
**不改设置 API / 字段 / 保存逻辑 / 默认值，也不碰 profile、求解与 AI 逻辑**。

## 设计 token

| 项 | 值 |
|---|---|
| 面板宽 | `min(1080px, 92vw)`（1440 实测 1080） |
| 面板高 | `auto`，`min-height: 560px`、`max-height: min(760px, 88vh)`（1440 实测 744） |
| header / footer | 58px / 56px，固定不滚动；只有 `.bio-settings-body` 滚动 |
| 左侧导航 | 216px（<1100 时 188px）；组标题 11px/600、大写、`--bio-muted` |
| 导航项 | 34px 高、圆角 6、16px 字形图标；当前项 3px 左侧强调条 + `--bio-sel` 底 |
| 内容区 | 最大宽 720px；section 标题 16px/600，描述 12px muted / 行高 1.6 |
| 卡片 | `border: 1px solid #26313d`（`--bio-line`）、`radius: 8`、`background: #111821`、padding 16/18 |
| 表单 | label 置顶 12px muted、与控件间距 6px；输入高 32px、圆角 6、全宽 |
| 焦点环 | `box-shadow: 0 0 0 2px rgba(76, 194, 255, 0.28)`（`--bio-accent`） |
| 按钮 | 高 32px、圆角 6、间距 8–12px；主按钮 `--bio-accent` 实心、次按钮描边、危险操作红描边 |
| 状态 chip | 圆角 999px，`is-ok / is-warn / is-error` 用既有变量上色 |
| 响应式 | <1100 nav 收窄/可滚动、内容不横溢；<720 行改纵向单列、表单单列 |

颜色只用 `--bio-bg / --bio-panel / --bio-line / --bio-text / --bio-muted /
--bio-accent / --bio-accent-dim / --bio-warn / --bio-error / --bio-sel /
--bio-row / --bio-field`，没有换肤或新增主题色。

## 改了什么

- **外壳**：header 加副标题（「改动即时生效，无需保存」）与 28×28 关闭；
  main 拆成 nav + body；footer「设置即时生效」+「完成」（只关闭，不新增保存语义）；
  导航按 `界面 / 模型与单位 / 插件 / 项目` 分组（`SettingsSection.group`，
  缺省 plugins），当前项 `aria-current="page"`，打开时焦点落到关闭按钮。
- **schema 表单**（`renderConfigForm`）：label 置顶、说明移到控件下方；`twoColumn`
  选项让服务商/模型并排、URL/路径/密钥整行（DOM 顺序不变）；敏感字段加
  「已配置/未配置」chip 与「显示/隐藏」切换（只改 `input.type`，不回填明文）；
  输入框 32px + 2px focus ring；自定义 16×16 复选框。
- **显示页**：改成「label + 说明 + 控件」行式布局，整行 hover，下拉/复选框统一
  32px 高；显示/结果视图等行为不变。
- **AI 页**：「连接」卡（服务商 / 接口地址 / 模型 / API Key）、「操作」卡
  （恢复默认次按钮 + 测试连接主按钮）、底部 chip 行（服务端状态 + 测试结论）。
  测试连接仍是真打 `/api/ai/verify`，未配置时禁用；本次验收**没有点击**（不扣费）。
- **根目录页**：根记录卡片（名称 + 默认徽标 + 路径省略/tooltip + 存在/可写/项目数
  三枚 chip + 行内改名/移除），添加根目录独立卡片（名称 + id 两列、路径整行、
  添加按钮右对齐）。

## 真机验收

端口 5150（自起演示服务，`BIO_DATA_DIR=/tmp/p95-settings-data`、
`BIO_WORKSPACE_DIR=/tmp/p95-settings-default`、第二根 `/tmp/p95-settings-added`；
启动时 unset 了 `DEEPSEEK_API_KEY` 等，保证 AI 初始未配置）。
Playwright Chromium 1440×900 / 1024×768：**37 / 37 PASS**，控制台 0 error。

覆盖：面板 1080×744、header 58、footer 56、nav 216（1024 → 188）、分组顺序、
3px 强调条、footer 完成；显示页 9 行布局、checkbox/下拉切换；AI 页四字段顺序、
label 置顶、服务商+模型并排、接口地址/Key 整行、两张卡、未配置 chip、密码框
显示/隐藏、未配置禁用测试连接、填 Key（`sk-p95-not-used`）后可点但不点击；根目录
添加/改名/移除真实成功；1024 无横向溢出；Esc 关闭；打开后焦点在关闭按钮，Tab
进入当前导航项。

## 测试与覆盖率

- `pnpm test`：src 2784（pass 2761 / fail 0 / skip 23）、test 277、workbench 800、
  demo 573；新增 4 条结构/样式测试（导航分组与 aria-current、footer 完成、
  两列栅格与密钥 chip/显示切换、面板尺寸/导航/表单样式契约）。
- `pnpm typecheck`、`tsc -b` 通过。
- `node scripts/i18n-coverage.mjs --check --threshold=0.645`：64.6%（1870 / 2893），
  新增文案全部进 catalog（中英 key 集合一致）。

## 截图

- 改前：`p95-settings-display-before.png`、`p95-settings-ai-before.png`、
  `p95-settings-roots-before.png`（用户提供的原始截图）
- 改后：`p95-settings-display.png`、`p95-settings-ai.png`、
  `p95-settings-ai-configured.png`、`p95-settings-roots.png`、
  `p95-settings-roots-actions.png`、`p95-settings-model.png`、`p95-settings-1024.png`

## 遗留 / 覆盖范围

- 插件自动表单统一走 `renderConfigForm`，因此 femrs 求解器 / 结构提取等 schema
  分区也自动获得新样式；但本任务只逐页截图了显示 / AI / 根目录 / 模型与单位，
  其它插件的自定义设置分区（非 schema 派生）未逐页审。
- 720px 以下只按现有移动端规则收为单列，未做手机截图验收。
- 主工作副本未改动；worktree 提交后由 CTO 合并、清理。
