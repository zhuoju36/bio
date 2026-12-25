# 设计系统 P1b：设置页迁移到 `bio-ui` 原语

> 分支 `feat-design-p1b`，基线 `main@b0af460`（P1a：13 个原语）。
> 范围：**只迁移设置相关页面**——schema 自动表单、显示页、AI 分区、
> 工作区根目录、界面语言；不重做设置外壳视觉/导航，不改设置 API、字段、
> 保存逻辑，不碰 profile / 求解 / 时程 / CAD / AI 后端。

## 0. 结论

1. **schema 表单**（`packages/bio-ui/src/config-form.ts`）改由
   `Field + TextInput/Select/Checkbox + StatusChip` 组装；label 置顶、
   hint 在下、`label[for]`/`aria-describedby` 由 `Field` 负责，密码用
   `TextInput(reveal)`。schema 派生逻辑（字段顺序、两列长字段判定、保存
   回调、敏感值永不回填）保持不变。
2. **设置分区获得原语上下文**：`SettingsSection.render(container, context)`，
   `context.ui` 注入 13 个原语 + `renderConfigForm`。这样插件客户端模块
   仍然**不 import `bio-ui`**（服务端原样下发的浏览器模块），Node 单测也
   能直接 import 分区代码并传替身。
3. **显示页**：9 行改 `FormRow`（label+说明在左、控件右对齐），下拉 `Select`、
   开关 `Checkbox`、整块 `Card`；删除自拼行 DOM 与行样式。
4. **AI 分区**：「连接」「操作」两张 `Card`；服务商/模型靠 `renderConfigForm`
   的两列栅格并排，地址/Key 整行；API Key 的状态 chip、底部服务端状态与
   测试结论都用 `StatusChip`；恢复默认/测试连接用 `Button`。测试连接仍然
   真打 `/api/ai/verify`，未配置时禁用。
5. **工作区根目录**：根记录 `Card` + `StatusChip`（默认/存在/可写/项目数）+
   `Button`（改名/移除），添加表单 `Field + TextInput + 主按钮右对齐`，删除
   保留两步确认；**移除只取消显示、不删文件**的文案原样保留。
6. **样式**：删除 `.bio-settings-card/row/chip`、`.bio-config-label/hint/
   input/secret/*` 与根目录 240 行注入 CSS；新增结构布局只用 `--bio-*`
   token，不新增 CSS 文件、不加依赖。

## 1. 原语使用

| 页面/文件 | 使用的原语 |
|---|---|
| `config-form.ts` | `Field`、`TextInput`（密码 reveal / number）、`Select`、`Checkbox`、`StatusChip` |
| `bio-plugin-struct/client/settings.js` | `Card`、`FormRow`、`Select`、`Checkbox` |
| `examples/.../settings-sections.js` | `Card`、`Button`、`StatusChip`、`Toolbar`、`Spacer`、`renderConfigForm` |
| `examples/.../workspace-roots.js` | `Card`、`Field`、`TextInput`、`Button`、`StatusChip`、`Toolbar`、`Spacer` |
| `bio-ui/src/i18n.ts`（界面语言） | `Field`、`Select` |

### 1.1 对 P1a 原语的**增量**（不改变既有签名）

- `Field.labelExtra`：标签行右侧附加内容（覆盖标记、已配置 chip）。没有它，
  状态只能混进 `hint` 或另造一行，语义色与层级都会丢。`update({labelExtra})`
  会移除旧附加节点，不留监听/悬挂引用。
- `TextInput`：输入框 `disabled` 时同时禁用 reveal 按钮（禁用态不能继续查看
  密钥）。
- `SettingsSectionContext` / `SettingsUi`（`types.ts`）：设置分区的原语注入契约。

## 2. 样式与基线

`check:styles` 扫描 259 个文件：

| 指标 | P1b 前 | P1b 后 | 变化 |
|---|---|---|---|
| color | 799 | 756 | **-43** |
| inlineStyle | 528 | 523 | **-5** |
| globalSelector | 14 | 14 | 0 |
| styleTag | 2 | 2 | 0 |
| **合计** | **1343** | **1295** | **-48** |

新增违规 **0**。剩余 Top：`bio-plugin-struct-workbench` 737、`bio-plugin-struct`
289（多为视口/画布）、`bio-plugin-ai` 73。下一批按 P1a 建议做 workbench
属性面板与底栏表格。

## 3. 测试

- `packages/bio-ui/src/config-form.test.ts`：8 条（P1b 前 5 条）——secret 不回填/
  未配置 chip/update 保留用户输入/number min-max-step/disabled 传播/
  label[for]+aria-describedby/reveal/两列几何/状态行；断言未放宽，DOM 结构变化
  按原语结构更新。
- `packages/bio-ui/src/primitives.test.ts`：29 条（+2：`Field.labelExtra`、
  disabled 时 reveal 禁用）。
- `examples/bio-demo-web/src/settings-sections-dom.test.ts`（新增 1 条）：
  AI 未配置 chip/禁用测试连接 → 填 Key 保存 → 已配置 → 点测试连接真打
  `/api/ai/verify` → 结论 chip。
- `examples/bio-demo-web/src/workspace-roots-dom.test.ts`（新增 1 条）：
  列出/添加/改名/两步移除，POST 请求体与「不删文件」确认文案。
- 全量：`pnpm test` → **src 2830 / test 289 / workbench 800 / demo 575**，
  四段 fail 0；`tsc -b`、`pnpm run typecheck` 通过。

## 4. 真机验收

脚本：[`p98-acceptance.mjs`](../../ui-mockups/real/p98-acceptance.mjs)
（自起演示服务 5150 + 本地假模型；日志
[`p98-verify-log.txt`](../../ui-mockups/real/p98-verify-log.txt)）。

- **52 / 52 通过**；控制台 0 error、页面无 4xx/5xx。
- 覆盖：面板 1080 宽 / 744–760 高、header 58、footer 56、nav 216（1024 →
  188）；显示页 9 行 FormRow、32px 控件、6 个 Checkbox、勾选与下拉切换；
  语言页 Field+Select；模型页 Card；AI 四字段顺序/两列几何/未配置 chip/
  reveal/未配置禁用/填 Key 后已配置/测试连接经假模型返回「连接成功」；
  femrs 3 字段 2 卡；结构提取 7 字段（布尔 Checkbox）；根目录添加/改名/
  两步移除且文件仍在；Esc 关闭、打开焦点在关闭按钮、Tab 进导航；1024 无
  横向溢出。
- 端口说明：脚本默认 5150/5149；本次 5149 被并行任务占用，使用
  `BIO_P98_MODEL_PORT=5148` 跑假模型，验收日志如实记录。

截图（1440×900，`docs/ui-mockups/real/`）：

| 文件 | 内容 |
|---|---|
| `p98-settings-display.png` | 显示页 9 行 FormRow + Checkbox/Select |
| `p98-settings-ai.png` | AI 连接/操作卡、未配置 chip、密码掩码 |
| `p98-settings-ai-configured.png` | 已配置 + 测试连接结论 chip |
| `p98-settings-roots.png` | 根卡片/状态 chip/添加卡（改名后） |
| `p98-settings-model.png` | 模型与单位 Card |
| `p98-settings-locale.png` | 界面语言 Field+Select |
| `p98-settings-femrs.png` | femrs 3 字段 2 卡 |
| `p98-settings-struct.png` | 结构提取 7 字段（布尔 Checkbox） |
| `p98-settings-1024.png` | 1024 宽无横向溢出 |

## 5. 遗留

- **workbench 属性面板 / 底栏表格**仍保留历史内联与裸色（737 + 289 条基线），
  按 P1a §5 的建议下一批处理；`Dialog` 壳的按钮/表单同理。
- 设置外壳的 header/nav/footer 视觉沿用 P95，未重做。
- 结构提取布尔字段是「label 在上、Checkbox 在下」的纵向 Field；与 P95
  的同行复选框相比更占一行，语义/无障碍不变。若后续统一成行式，应把
  `renderConfigForm` 的布尔字段改成 `FormRow`，并同步两列栅格与测试。
