/**
 * bio-ui 自身文案的词条（命名空间 `bio-ui`）。
 *
 * 平台外壳的**用户可见**词条在 `bio-i18n`（ribbon.tab.* / dialog.* / panel.* /
 * status.* / file.*）；这里收的是 bio-ui 内部的诊断与占位文案（throw /
 * console.warn / 空态说明）。它们同样是"给用户看的字"：右侧面板的段标题、
 * 设置空态、对话框关闭按钮的 tooltip 等都会直接显示。
 *
 * 为什么英文先留空（zh-only）：这批大多是开发者可见的诊断信息，
 * `translate` 的既定降级路径就是"缺英文回退中文"，不会出现 key。
 * 等界面文案稳定后再补机翻，避免把错误信息的英文也钉死在 catalog 里。
 */

import { registerCatalog } from '@zhuoju36/bio-i18n'

export const bioUiMessages = {
  'zh-CN': {
    'bio-ui.client-plugin.1': "客户端模块没有默认导出，或缺少 apply()",
    'bio-ui.config-form.1': "已覆盖",
    'bio-ui.config-form.2': "这个值不是默认值，是有人改过",
    'bio-ui.dialog.1': "openDialog: id 不能为空（它同时是\"同一窗口只开一个\"的键与坐标记忆的键）",
    'bio-ui.dialog.2': "关闭（Esc）",
    'bio-ui.dialog.3': "关闭「{p0}」",
    'bio-ui.dialog.5': "[bio-ui] 对话框 onBeforeClose 抛错，按允许关闭处理",
    'bio-ui.dialog.6': "[bio-ui] 对话框 onClose 失败",
    'bio-ui.dialog.7': "[bio-ui] 对话框位置无法持久化",
    'bio-ui.i18n.1': "writeStoredLocale：不支持的 locale「{p0}」",
    'bio-ui.i18n.2': "[bio-ui] 界面语言无法持久化，本次切换只在当前会话有效",
    'bio-ui.layout.1': "[bio-ui] 布局持久化值不是合法 JSON，已忽略：{p0}",
    'bio-ui.layout.2': "[bio-ui] 布局持久化值不是对象，已忽略",
    'bio-ui.layout.3': "[bio-ui] 布局字段 {p0} 不是有限数字，已用默认值 {p1}",
    'bio-ui.layout.4': "[bio-ui] 折叠字段 {p0} 不是布尔值，已按展开处理",
    'bio-ui.layout.5': "[bio-ui] 分区折叠字段 collapsedSections 不是对象，已忽略",
    'bio-ui.layout.6': "[bio-ui] 分区折叠字段含空分区名，已忽略",
    'bio-ui.layout.7': "[bio-ui] 分区 {p0} 的折叠状态不是布尔值，已按展开处理",
    'bio-ui.layout.8': "[bio-ui] 对话框几何字段 dialogs 不是对象，已忽略",
    'bio-ui.layout.9': "[bio-ui] 对话框几何含空 id，已忽略",
    'bio-ui.layout.10': "[bio-ui] 对话框 {p0} 的几何无效（需要有限的 left/top 与正的 width/height），已忽略",
    'bio-ui.layout.11': "[bio-ui] 功能区字段 ribbon 不是对象，已忽略",
    'bio-ui.layout.12': "[bio-ui] 功能区字段 ribbon.tab 不是字符串，已用默认选项卡",
    'bio-ui.layout.13': "[bio-ui] 功能区字段 ribbon.collapsed 不是布尔值，已按展开处理",
    'bio-ui.layout.14': "[bio-ui] 布局无法持久化（{p0}），本次变更只在当前会话有效",
    'bio-ui.layout.15': "[bio-ui] 布局监听器失败",
    'bio-ui.layout.16': "[bio-ui] 忽略非有限的 {p0} 尺寸：{p1}",
    'bio-ui.layout.17': "[bio-ui] 分区 key 不能为空，忽略折叠变更",
    'bio-ui.layout.18': "[bio-ui] 对话框 id 不能为空，忽略几何变更",
    'bio-ui.layout.19': "[bio-ui] 对话框 {p0} 的几何无效（需要有限的 left/top 与正的 width/height），忽略",
    'bio-ui.layout.20': "[bio-ui] 功能区状态不是对象，忽略变更",
    'bio-ui.layout.21': "[bio-ui] 功能区选项卡不是字符串，保留原值",
    'bio-ui.layout.22': "[bio-ui] 功能区折叠状态不是布尔值，保留原值",
    'bio-ui.layout.23': "[bio-ui] 布局读取失败（{p0}），使用默认布局",
    'bio-ui.namespace.1': "{p0} 不能为空，必须是 <plugin-id>.<name> 形式",
    'bio-ui.namespace.2': "{p0} 不能包含空白：{p1}",
    'bio-ui.namespace.3': "[bio-ui] {p0} {p1} 未带插件命名空间，已按兼容规则登记为 {p2}；",
    'bio-ui.namespace.4': "请把 id 改成 <plugin-id>.<name> 形式。",
    'bio-ui.namespace.5': "{p0} 不是 <plugin-id>.<name> 形式：{p1}",
    'bio-ui.namespace.6': "（点不能出现在开头/结尾，不能出现空段，也不能包含空白）",
    'bio-ui.regions.1': "区域贡献 id",
    'bio-ui.regions.2': "区域贡献 {p0} 的 to（区域名）不能为空",
    'bio-ui.regions.3': "区域贡献 id 重复：{p0}",
    'bio-ui.regions.4': "区域名不能为空（面板 {p0}）",
    'bio-ui.regions.5': "区域 {p0} 已由面板 {p1} 声明，面板 {p2} 不能重复声明",
    'bio-ui.regions.6': "区域贡献 {p0} 渲染失败：{p1}",
    'bio-ui.regions.7': "[bio-ui] 区域贡献 {p0} 渲染失败",
    'bio-ui.regions.8': "[bio-ui] 区域贡献卸载失败",
    'bio-ui.ribbon.1': "[bio-ui] 功能区选项卡 {p0} 的标题函数抛错：{p1}",
    'bio-ui.ribbon.2': "[bio-ui] 功能区选项卡 {p0} 的标题函数返回空值，已退回 id",
    'bio-ui.ribbon.3': "[bio-ui] {p0} 的 order 不是有限数字，已用默认值 {p1}",
    'bio-ui.ribbon.4': "[bio-ui] 功能区命令 {p0} 的标题函数返回空值，已退回 id",
    'bio-ui.ribbon.5': "[bio-ui] 功能区命令 {p0} 的标题函数抛错：{p1}",
    'bio-ui.ribbon.6': "[bio-ui] 功能区命令 {p0} 的候选项不是对象，已跳过",
    'bio-ui.ribbon.7': "[bio-ui] 功能区命令 {p0} 的候选项缺少非空 value，已跳过",
    'bio-ui.ribbon.8': "[bio-ui] 功能区命令 {p0} 的候选项 {p1} 缺少 label，已跳过",
    'bio-ui.ribbon.9': "[bio-ui] 功能区命令 {p0} 的 kind={p1} 未知，按普通按钮处理",
    'bio-ui.ribbon.10': "功能区下拉命令 {p0} 缺少 options()（返回候选项数组）",
    'bio-ui.ribbon.11': "功能区下拉命令 {p0} 缺少 selected()（返回当前选中值）",
    'bio-ui.ribbon.12': "功能区下拉命令 {p0} 缺少 select(value)（选中回调）",
    'bio-ui.ribbon.13': "[bio-ui] 功能区：{p0}",
    'bio-ui.ribbon.14': "createRibbon 需要一个 Document：请在浏览器里运行，或通过 options.doc 注入",
    'bio-ui.ribbon.16': "[bio-ui] 功能区选项卡缺少 id 或标题，已跳过",
    'bio-ui.ribbon.17': "[bio-ui] 功能区选项卡 id 重复：{p0}，已跳过后一个",
    'bio-ui.ribbon.18': "[bio-ui] 功能区默认选项卡 {p0} 不存在，已改用第一个选项卡",
    'bio-ui.ribbon.19': "（可能是持久化值过期，或选项卡还没注册）",
    'bio-ui.ribbon.24': "{p0}（选项加载失败：{p1}）",
    'bio-ui.ribbon.25': "未选择",
    'bio-ui.ribbon.26': "{p0}（当前：{p1}）",
    'bio-ui.ribbon.27': "功能待接入",
    'bio-ui.ribbon.28': "规划中：{p0}",
    'bio-ui.ribbon.29': "（快捷键 {p0}）",
    'bio-ui.ribbon.30': "可用性检查失败：{p0}",
    'bio-ui.ribbon.31': "[bio-ui] 功能区命令 {p0} 的 enabled() 抛错：{p1}",
    'bio-ui.ribbon.32': "[bio-ui] 功能区命令 {p0} 的 disabledReason() 抛错：{p1}",
    'bio-ui.ribbon.33': "{p0}（当前不可用）",
    'bio-ui.ribbon.34': "命令「{p0}」执行失败：{p1}",
    'bio-ui.ribbon.35': "options() 没有返回数组",
    'bio-ui.ribbon.36': "[bio-ui] 功能区命令 {p0} 的 options() 抛错：{p1}",
    'bio-ui.ribbon.37': "[bio-ui] 功能区命令 {p0} 的 selected() 抛错：{p1}",
    'bio-ui.ribbon.38': "选项加载失败：{p0}",
    'bio-ui.ribbon.39': "没有可选项",
    'bio-ui.ribbon.40': "命令「{p0}」选择失败：{p1}",
    'bio-ui.ribbon.41': "[bio-ui] 未知功能区选项卡：{p0}（命令应注册到已存在的选项卡）",
    'bio-ui.ribbon.42': "功能区已销毁，不能再注册命令",
    'bio-ui.ribbon.43': "功能区命令必须是对象",
    'bio-ui.ribbon.44': "功能区命令的 id 不能为空（形式：<plugin-id>.<name>）",
    'bio-ui.ribbon.45': "功能区命令 id",
    'bio-ui.ribbon.46': "title() 返回空值",
    'bio-ui.ribbon.47': "功能区命令 {p0} 的标题函数不可用：{p1}",
    'bio-ui.ribbon.48': "功能区命令 {p0} 缺少标题",
    'bio-ui.ribbon.49': "功能区命令 {p0} 缺少分组名（group）",
    'bio-ui.ribbon.50': "功能区命令 id 重复：{p0}",
    'bio-ui.ribbon.51': "[bio-ui] 功能区还没有任何选项卡，命令 {p0} 暂时无法显示；",
    'bio-ui.ribbon.52': "请先注册选项卡（或在外壳里使用默认的七个选项卡）",
    'bio-ui.ribbon.53': "[bio-ui] 功能区命令 {p0} 的选项卡 {p1} 不存在，",
    'bio-ui.ribbon.54': "已放到最后一个选项卡「{p0}」；请把命令注册到已存在的选项卡",
    'bio-ui.ribbon.55': "[bio-ui] 功能区命令 {p0} 的 size 未知（{p1}），已用 large",
    'bio-ui.ribbon.56': "功能区命令 {p0}",
    'bio-ui.ribbon.57': "功能区已销毁，不能再注册选项卡",
    'bio-ui.ribbon.58': "功能区选项卡必须是对象",
    'bio-ui.ribbon.59': "功能区选项卡 id 不能为空",
    'bio-ui.ribbon.60': "功能区选项卡 {p0} 缺少标题",
    'bio-ui.ribbon.61': "功能区选项卡 id 重复：{p0}",
    'bio-ui.ribbon.62': "功能区选项卡",
    'bio-ui.ribbon.63': "[bio-ui] 功能区选项卡 {p0} 已注销且没有其它选项卡，",
    'bio-ui.ribbon.64': "命令 {p0} 暂时无法显示",
    'bio-ui.ribbon.65': "[bio-ui] 功能区选项卡 {p0} 已注销，命令 {p1} 已移到「{p2}」",
    'bio-ui.shell.1': "属性",
    'bio-ui.shell.2': "分析",
    'bio-ui.shell.3': "结果",
    'bio-ui.shell.4': "表格",
    'bio-ui.shell.5': "校验",
    'bio-ui.shell.6': "消息",
    'bio-ui.shell.7': "[bio-ui] 槽位 {p0} 的布局模式未知：{p1}，",
    'bio-ui.shell.8': "已用默认 {p0}",
    'bio-ui.shell.9': "[bio-ui] 槽位 {p0} 是单面板槽位，不能堆叠，已用 tabs",
    'bio-ui.shell.10': "[bio-ui] 工作区切换处理器失败",
    'bio-ui.shell.11': "面板 {p0} 已不在挂载状态，region() 只能在 mount 期间调用",
    'bio-ui.shell.12': "面板 {p0} 未声明区域 {p1}（请写在 PanelDescriptor.regions 里）",
    'bio-ui.shell.13': "[bio-ui] 面板挂载失败",
    'bio-ui.shell.14': "面板 {p0} 挂载失败：{p1}",
    'bio-ui.shell.15': "[bio-ui] 面板卸载失败",
    'bio-ui.shell.16': "组内切换",
    'bio-ui.shell.17': "分区 {p0} 没有面板",
    'bio-ui.shell.18': "面板 {p0} 的 regions 含空区域名",
    'bio-ui.shell.19': "面板 {p0} 重复声明区域 {p1}",
    'bio-ui.shell.21': "设置分区渲染失败：{p0}",
    'bio-ui.shell.22': "面板 {p0} 的槽位未知：{p1}",
    'bio-ui.shell.23': "（可选 {p0}）",
    'bio-ui.shell.24': "面板 id",
    'bio-ui.shell.25': "面板 id 重复：{p0}",
    'bio-ui.shell.26': "设置分区 id 重复：{p0}",
    'bio-ui.shell.27': "未知面板：{p0}",
    'bio-ui.shell.28': "[bio-ui] 设置分区卸载失败",
  },
  // 可见文案的机翻；诊断信息仍走 fallback（缺英文回退中文，见文件头）。
  'en-US': {
    'bio-ui.config-form.1': 'Overridden', // needs-review
    'bio-ui.config-form.2': 'This value is not the default; someone edited it', // needs-review
    'bio-ui.ribbon.25': 'Not selected', // needs-review
    'bio-ui.ribbon.27': 'Coming soon', // needs-review
    'bio-ui.ribbon.39': 'No options', // needs-review
    'bio-ui.shell.1': 'Properties', // needs-review
    'bio-ui.shell.2': 'Analysis', // needs-review
    'bio-ui.shell.3': 'Results', // needs-review
    'bio-ui.shell.4': 'Tables', // needs-review
    'bio-ui.shell.5': 'Checks', // needs-review
    'bio-ui.shell.6': 'Messages', // needs-review
    'bio-ui.shell.16': 'Switch section', // needs-review
  },
} as const

registerCatalog('bio-ui', bioUiMessages)
