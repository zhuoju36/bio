# 对话框 UI/UX 审查（P155）

审查范围：结构工作台 20 个对话框 + 设置页 + 解锁确认 + 统一 confirm/prompt/alert；真机验收见 `p155-acceptance.mjs`（240/240）与截图 `p155-*.png`。

## 统一改动

- 全部窗口迁到 `bio-ui` 对话框壳：统一 `compact/standard/wide/xwide` 档位、header/description/body/footer、sticky footer、`88vh` 上限、窄屏 `92vw`；
- 页脚统一“取消在左、主操作在右”；危险操作（删除材料/截面/荷载样式/解锁）用 danger；提交中禁用并显示 busy；
- 错误只显示一次：字段错误就地、整体错误进 errorStrip，不再重复；
- 初始焦点不再落到关闭按钮；Esc/Enter/关闭后焦点回原控件；body 独立滚动，footer 不压内容；
- 原生 `confirm/prompt` 全部替换为统一消息框；`hidden` 的 StatusChip 真正隐藏（修复空红胶囊）。

## 逐类结果

| 对话框 | 档位 | 本轮要点 |
|---|---|---|
| transform / array / mirror / clone | wide / wide / wide / standard | 统一页脚与宽度；短表单不再 520 空白；参数分组 |
| generate / group / group-batch | wide / standard / standard | 生成器与组表单统一；颜色/名称字段对齐；组批量入口补齐截图 |
| case / combination | wide | 长表单滚动，字段错误去重；页脚固定 |
| definitions（材料/截面） | wide+xwide，加高 800/820 | 底部字段不再被 footer 截；窄屏可滚动；左右列表按钮固定 |
| mass-source / time-function | wide | 卡片/单位/错误统一 |
| load-editor | wide 560 | 数值校验就地显示；移除空错误胶囊；分组/单位对齐 |
| rigid-link | wide | 端点/自由度说明；移除空错误胶囊 |
| dxf-import / dxf-export / s2k-import / s2k-export | xwide / standard | 宽表 body 滚动；文件选择/预览/提示条统一 |
| solve | wide | running/done 两态；日志滚动；运行中没有 primary，完成后“查看结果”为 primary |
| unlock | compact | 危险文案/红色主操作 |
| settings / plugin-manager | 设置抽屉 | 插件管理分区去重标题；开关确认使用统一 confirmDialog |
| confirm / prompt / alert | compact | 统一消息框；prompt 说明与输入框纵向排列 |

## 已知边界

- 1024×768 下 definitions 仍需 body 滚动（内容高于 88vh 是物理事实），但 footer 完整、无横向页面滚动；
- p155 的 DXF 导入 503 是本机未配 DXF 内核的**已登记能力缺口**，验收按“1 次已知 503 + 对话框给出配置说明”处理；
- 视觉截图不入库（`.gitignore`），由 p155 本地生成；raw 验收日志/截图清单入库。
