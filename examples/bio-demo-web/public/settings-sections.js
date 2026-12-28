/**
 * 应用级设置分区。
 *
 * 两类：
 *  - **模型与单位**：平台级约定，只读；
 *  - **插件配置**：由 `/api/settings` 给出的 `ConfigDescribe` 自动渲染。
 *
 * 插件自己的界面偏好（如变形放大）由插件在客户端模块里注册。
 *
 * ## AI 分区为什么要额外一条状态栏
 *
 * "保存成功"只证明用户层写进去了，**不证明服务端读到了 key、更不证明 key 能用**
 * （可能来自环境变量、可能填错了）。所以 AI 分区在表单底部追加：
 *
 *  1. 真实状态条：重新问 `/api/ai/status`，区分"服务端已读到 API Key"与
 *     "未检测到"（后者给环境变量指引）；
 *  2. 「测试连接」按钮：真的打一次 `/api/ai/verify`（服务端 GET /models，
 *     不扣费），失败时原样显示服务端原因（key 无效 / 网络 / 端点不支持）。
 *
 * 没有假按钮、没有"模拟成功"：按钮只在已配置时可用，结论来自服务端。
 *
 * P1b：卡片/表单/按钮/状态 chip 全部使用设置分区上下文注入的 `bio-ui`
 * 原语；本文件不再自己拼 `.bio-settings-card*` DOM，也不写内联样式。
 */
import { getLocale, registerCatalog, subscribeLocale, t } from '@building-in-one/bio-i18n'


// 应用级设置页自己的卡片标题（插件配置卡片用）。
registerCatalog('demo-settings-sections', {
  'zh-CN': {
    'demo.settings.connection': '连接',
    'demo.settings.actions': '操作',
    'demo.settings.ai.models-title': '模型与推理',
    'demo.settings.ai.model': '模型',
    'demo.settings.ai.model-default': '按服务商默认（{model}）',
    'demo.settings.ai.model-default-none': '按服务商默认',
    'demo.settings.ai.model-current': '{model}（当前，不在列表）',
    'demo.settings.ai.manual-model': '模型（手动填写）',
    'demo.settings.ai.manual-model-hint': 'custom 服务商可直接填写模型 id；上方下拉来自 /models，填这里会覆盖。',
    'demo.settings.ai.reasoning': '思考强度',
    'demo.settings.ai.reasoning-default': '模型默认（{effort}）',
    'demo.settings.ai.reasoning-default-none': '模型默认 / 未声明',
    'demo.settings.ai.reasoning-current': '{effort}（当前）',
    'demo.settings.ai.context': '最大上下文（tokens）',
    'demo.settings.ai.context-auto': '模型元数据：{tokens} tokens；合计输入与输出，留空 = 未指定。',
    'demo.settings.ai.context-unknown': '服务商未返回该模型的最大上下文；留空 = 未指定。',
    'demo.settings.ai.context-invalid': '最大上下文必须是非负整数（tokens），实际是 {value}。',
    'demo.settings.ai.refresh-models': '刷新模型列表',
    'demo.settings.ai.models-loading': '正在读取可用模型…',
    'demo.settings.ai.models-loaded': '已读取 {count} 个模型（{provider}）。',
    'demo.settings.ai.models-failed': '模型列表读取失败：{message}',
    'demo.settings.ai.models-idle': '选择服务商后自动读取模型、思考强度与最大上下文；也可点击「刷新模型列表」重读。',
    'demo.settings.ai.save-failed': '保存模型设置失败：{message}',
    // ── 插件管理（宿主级分区，不是某个插件的配置） ──
    'demo.settings.plugins.title': '插件管理',
    'demo.settings.plugins.description':
      '列出当前 profile 的插件并启用/禁用；变更会重建运行时并整页刷新。',
    'demo.settings.plugins.intro':
      '禁用会重建运行时并刷新页面；当前打开的项目会关闭（未保存修改会丢失，操作前会确认）；' +
      '依赖它的插件会按 requires 级联禁用。至少保留一个启用插件。',
    'demo.settings.plugins.loading': '读取插件清单…',
    'demo.settings.plugins.ready': '共 {count} 个插件；开关即时生效，页面会刷新。',
    'demo.settings.plugins.unavailable': '当前没有可用环境（可能正在切换专业），请稍后重试。',
    'demo.settings.plugins.empty': '当前 profile 没有插件。',
    'demo.settings.plugins.retry': '重新读取',
    'demo.settings.plugins.none': '—',
    'demo.settings.plugins.column.name': '插件',
    'demo.settings.plugins.column.id': 'id',
    'demo.settings.plugins.column.type': '类型',
    'demo.settings.plugins.column.requires': '依赖（requires）',
    'demo.settings.plugins.column.enabled': '启用',
    'demo.settings.plugins.type.server': '服务端',
    'demo.settings.plugins.type.client': '客户端',
    'demo.settings.plugins.type.both': '服务端 + 客户端',
    'demo.settings.plugins.type.none': '—',
    'demo.settings.plugins.toggle-aria': '{action}「{name}」',
    'demo.settings.plugins.enable': '启用',
    'demo.settings.plugins.disable': '禁用',
    'demo.settings.plugins.applying': '正在重建运行时…',
    'demo.settings.plugins.reloading': '已更新，正在重新加载页面…',
    'demo.settings.plugins.unchanged': '状态未变化（可能是其它窗口已修改）。',
    'demo.settings.plugins.cancelled': '已取消：插件保持不变。',
    'demo.settings.plugins.no-confirm':
      '浏览器不支持确认对话框；为避免误操作，本次没有变更。',
    'demo.settings.plugins.confirm-enable-title': '启用插件',
    'demo.settings.plugins.confirm-disable-title': '禁用插件',
    'demo.settings.plugins.confirm-enable-label': '启用并刷新',
    'demo.settings.plugins.confirm-disable-label': '禁用并刷新',
    'demo.settings.plugins.confirm-cancel': '保持不变',
    'demo.settings.plugins.confirm-cascade-detail':
      '会按 requires 级联禁用依赖它的插件；整页刷新后当前项目会关闭，未保存的修改会丢失。',
    'demo.settings.plugins.failed': '操作失败：{message}',
    'demo.settings.plugins.network': '请求失败：{message}',
    'demo.settings.plugins.confirm-enable':
      '启用「{name}」（{id}）会重建运行时并整页刷新；当前打开的项目会关闭，' +
      '未保存的修改会丢失。\n\n确定继续吗？',
    'demo.settings.plugins.confirm-disable':
      '禁用「{name}」（{id}）会重建运行时并整页刷新；当前打开的项目会关闭，' +
      '未保存的修改会丢失。{cascade}\n\n确定继续吗？',
    'demo.settings.plugins.cascade': '\n\n会按 requires 级联禁用：{list}。',
    // ── 外部用户插件管理（Phase 3） ──
    'demo.settings.plugins.ext.title': '外部用户插件',
    'demo.settings.plugins.ext.dirHint': '目录：{dir}',
    'demo.settings.plugins.ext.installPlaceholder': '输入 npm 包名，如 @scope/bio-plugin-name',
    'demo.settings.plugins.ext.installAria': '外部插件 npm 包名',
    'demo.settings.plugins.ext.installBtn': '安装',
    'demo.settings.plugins.ext.checkUpdatesBtn': '检查更新',
    'demo.settings.plugins.ext.updateAllBtn': '全部更新',
    'demo.settings.plugins.ext.restartBtn': '重启应用生效',
    'demo.settings.plugins.ext.updateRowBtn': '更新',
    'demo.settings.plugins.ext.removeRowBtn': '卸载',
    'demo.settings.plugins.ext.col.plugin': '插件',
    'demo.settings.plugins.ext.col.version': '版本',
    'demo.settings.plugins.ext.col.status': '状态',
    'demo.settings.plugins.ext.col.actions': '操作',
    'demo.settings.plugins.ext.emptyTarget': '请输入合法的 npm 插件包名。',
    'demo.settings.plugins.ext.ready': '暂无外部用户插件；可输入 npm 包名安装。',
    'demo.settings.plugins.ext.loaded': '已加载 {count} 个外部用户插件。',
    'demo.settings.plugins.ext.loadedWithErrors': '已加载 {count} 个外部用户插件，{errors} 个异常已跳过。',
    'demo.settings.plugins.ext.installing': '正在安装外部插件…',
    'demo.settings.plugins.ext.installed': '外部插件安装完成。',
    'demo.settings.plugins.ext.installedNeedsRestart': '外部插件安装完成，请点击「重启应用生效」。',
    'demo.settings.plugins.ext.streamIncomplete': '操作响应流提前结束，未能确认执行结果。',
    'demo.settings.plugins.ext.checkingUpdates': '正在检查外部插件更新…',
    'demo.settings.plugins.ext.updatesFound': '发现 {count} 个外部插件可更新。',
    'demo.settings.plugins.ext.noUpdates': '所有 npm 外部插件均已是最新版本。',
    'demo.settings.plugins.ext.updating': '正在更新外部插件…',
    'demo.settings.plugins.ext.updated': '外部插件更新完成。',
    'demo.settings.plugins.ext.updatedNeedsRestart': '外部插件更新完成，请点击「重启应用生效」。',
    'demo.settings.plugins.ext.removing': '正在卸载外部插件…',
    'demo.settings.plugins.ext.removed': '外部插件已卸载。',
    'demo.settings.plugins.ext.removedNeedsRestart': '外部插件已卸载，请点击「重启应用生效」。',
    'demo.settings.plugins.ext.unsavedTitle': '存在未保存的修改',
    'demo.settings.plugins.ext.unsavedConfirm': '继续操作',
    'demo.settings.plugins.ext.confirmUpdateTitle': '更新外部插件',
    'demo.settings.plugins.ext.confirmUpdateOne':
      '即将更新外部插件「{name}」；完成后可能需要重启应用或刷新页面。确定继续吗？',
    'demo.settings.plugins.ext.confirmUpdateAllTitle': '更新全部外部插件',
    'demo.settings.plugins.ext.confirmUpdateAll':
      '即将检查并更新所有通过 npm 安装的外部用户插件；完成后可能需要重启应用。确定继续吗？',
    'demo.settings.plugins.ext.confirmUpdateOk': '开始更新',
    'demo.settings.plugins.ext.confirmRemoveTitle': '卸载外部插件',
    'demo.settings.plugins.ext.confirmRemove':
      '即将卸载外部插件「{name}」（{id}），卸载后该插件将从用户插件目录移除。确定继续吗？',
    'demo.settings.plugins.ext.confirmRemoveOk': '确认卸载',
    'demo.settings.plugins.ext.confirmCancel': '取消',
    'demo.settings.plugins.ext.statusOk': '已加载',
    'demo.settings.plugins.ext.statusDisabled': '已禁用',
    'demo.settings.plugins.ext.statusError': '异常',
    'demo.settings.plugins.ext.updateAvailable': '可更新 → v{latest}',
    'demo.settings.plugins.ext.upToDate': '最新',
    'demo.settings.plugins.ext.localDropin': '本地目录',
    'demo.settings.plugins.catalog.title': '发现插件',
    'demo.settings.plugins.catalog.description':
      '按需拉取 BiO 官方插件目录，按名称、说明或标签筛选，并一键通过 npm 安装外部插件。',
    'demo.settings.plugins.catalog.searchPlaceholder': '筛选插件名称、包名或标签…',
    'demo.settings.plugins.catalog.loadBtn': '加载目录',
    'demo.settings.plugins.catalog.refreshBtn': '刷新目录',
    'demo.settings.plugins.catalog.idle': '尚未加载目录（离线时不会自动发起网络请求）。',
    'demo.settings.plugins.catalog.loading': '正在拉取插件目录…',
    'demo.settings.plugins.catalog.loaded': '已加载 {count} 个目录插件。',
    'demo.settings.plugins.catalog.loadedStale': '网络不可达，已展示缓存目录（{count} 个插件）。',
    'demo.settings.plugins.catalog.emptyMatch': '没有匹配当前筛选条件的插件。',
    'demo.settings.plugins.catalog.col.plugin': '插件',
    'demo.settings.plugins.catalog.col.description': '说明',
    'demo.settings.plugins.catalog.col.action': '状态 / 操作',
    'demo.settings.plugins.catalog.official': '官方',
    'demo.settings.plugins.catalog.installedBuiltin': '已内置',
    'demo.settings.plugins.catalog.installedUser': '已安装',
    'demo.settings.plugins.catalog.comingSoon': '即将推出',
    'demo.settings.plugins.catalog.installBtn': '安装',
    // ── 专业套件管理（ADR-0071 M4） ──
    'demo.settings.suites.title': '专业套件',
    'demo.settings.suites.description':
      '按需安装、更新、卸载或切换专业工作台套件（仅下载所需专业，互不干扰）。',
    'demo.settings.suites.dirHint': '套件目录：{dir}',
    'demo.settings.suites.installPlaceholder': '输入 npm 包名或本地目录，如 @building-in-one/bio-suite-struct',
    'demo.settings.suites.installAria': '专业套件 npm 包名或本地目录',
    'demo.settings.suites.installBtn': '安装',
    'demo.settings.suites.checkUpdatesBtn': '检查更新',
    'demo.settings.suites.updateAllBtn': '全部更新',
    'demo.settings.suites.restartBtn': '重启应用生效',
    'demo.settings.suites.switchBtn': '切换工作台',
    'demo.settings.suites.updateRowBtn': '更新',
    'demo.settings.suites.removeRowBtn': '卸载',
    'demo.settings.suites.col.suite': '套件',
    'demo.settings.suites.col.source': '来源 / 版本',
    'demo.settings.suites.col.status': '状态',
    'demo.settings.suites.col.actions': '操作',
    'demo.settings.suites.emptyTarget': '请输入合法的套件 npm 包名或本地目录路径。',
    'demo.settings.suites.loading': '正在读取专业套件状态…',
    'demo.settings.suites.ready': '共 {total} 个可用工作台（外部已安装 {installed} 个）。',
    'demo.settings.suites.readyWithErrors': '共 {total} 个可用工作台，{errors} 个异常套件已跳过。',
    'demo.settings.suites.installing': '正在安装专业套件…',
    'demo.settings.suites.installed': '专业套件安装完成。',
    'demo.settings.suites.installedNeedsRestart': '专业套件安装完成，请点击「重启应用生效」。',
    'demo.settings.suites.checkingUpdates': '正在检查专业套件更新…',
    'demo.settings.suites.updatesFound': '发现 {count} 个专业套件可更新。',
    'demo.settings.suites.noUpdates': '所有 npm 外部专业套件均已是最新版本。',
    'demo.settings.suites.updating': '正在更新专业套件…',
    'demo.settings.suites.updated': '专业套件更新完成。',
    'demo.settings.suites.updatedNeedsRestart': '专业套件更新完成，请点击「重启应用生效」。',
    'demo.settings.suites.removing': '正在卸载专业套件…',
    'demo.settings.suites.removed': '专业套件已卸载。',
    'demo.settings.suites.removedNeedsRestart': '专业套件已卸载，请点击「重启应用生效」。',
    'demo.settings.suites.switching': '正在切换到「{name}」…',
    'demo.settings.suites.confirmSwitchTitle': '切换专业工作台',
    'demo.settings.suites.confirmSwitch':
      '切换到「{name}」（{id}）会重建运行时并整页刷新；当前打开的项目会关闭，未保存的修改会丢失。确定继续吗？',
    'demo.settings.suites.confirmSwitchOk': '切换并刷新',
    'demo.settings.suites.confirmUpdateTitle': '更新专业套件',
    'demo.settings.suites.confirmUpdateOne':
      '即将更新专业套件「{name}」；完成后可能需要重启或刷新工作台。确定继续吗？',
    'demo.settings.suites.confirmUpdateAllTitle': '更新全部外部套件',
    'demo.settings.suites.confirmUpdateAll':
      '即将检查并更新所有通过 npm 安装的外部专业套件；完成后可能需要重启应用。确定继续吗？',
    'demo.settings.suites.confirmUpdateOk': '开始更新',
    'demo.settings.suites.confirmRemoveTitle': '卸载专业套件',
    'demo.settings.suites.confirmRemove':
      '即将卸载专业套件「{name}」（{id}），卸载后若正在使用该工作台将自动回退到默认工作台。确定继续吗？',
    'demo.settings.suites.confirmRemoveOk': '确认卸载',
    'demo.settings.suites.sourceBuiltin': '内置',
    'demo.settings.suites.sourceNpm': 'npm 套件',
    'demo.settings.suites.sourceDropin': '本地目录',
    'demo.settings.suites.statusActive': '当前使用中',
    'demo.settings.suites.statusInstalled': '已安装',
    'demo.settings.suites.statusNotInstalled': '按需安装',
    'demo.settings.suites.statusAddon': '扩展包 → {target}',
    'demo.settings.suites.statusError': '异常',
    'demo.settings.suites.catalog.title': '官方套件商店',
    'demo.settings.suites.catalog.description':
      '按需拉取 BiO 官方专业套件目录，一键安装所需专业工作台与扩展套件。',
    'demo.settings.suites.catalog.searchPlaceholder': '筛选套件名称、包名或标签…',
    'demo.settings.suites.catalog.loadBtn': '加载商店',
    'demo.settings.suites.catalog.refreshBtn': '刷新商店',
    'demo.settings.suites.catalog.idle': '尚未加载套件商店目录（离线时不会自动发起网络请求）。',
    'demo.settings.suites.catalog.loading': '正在拉取官方套件目录…',
    'demo.settings.suites.catalog.loaded': '已加载 {count} 个目录套件。',
    'demo.settings.suites.catalog.loadedStale': '网络不可达，已展示缓存套件目录（{count} 个套件）。',
    'demo.settings.suites.catalog.emptyMatch': '没有匹配当前筛选条件的套件。',
    'demo.settings.suites.catalog.col.suite': '套件',
    'demo.settings.suites.catalog.col.description': '说明',
    'demo.settings.suites.catalog.col.action': '状态 / 操作',
    // ── 插件市场（统一入口：官方 Addon、官方插件与外部用户插件） ──
    'demo.settings.market.title': '插件市场',
    'demo.settings.market.description':
      '统一查看、安装、更新和卸载官方扩展（Addon）、官方插件与外部用户插件；基础套件缺失时给出安装入口。',
    'demo.settings.market.addons.title': '官方扩展（Addon）',
    'demo.settings.market.addons.description':
      '官方套件目录中的扩展包（kind=addon）：需要对应的基础套件才能激活；缺失时可在这里直接安装基础套件。',
    'demo.settings.market.addons.searchPlaceholder': '筛选扩展名称、包名或扩展目标…',
    'demo.settings.market.addons.refreshBtn': '刷新目录',
    'demo.settings.market.addons.checkUpdatesBtn': '检查更新',
    'demo.settings.market.addons.loading': '正在加载官方扩展目录…',
    'demo.settings.market.addons.loaded': '已加载 {count} 个官方扩展。',
    'demo.settings.market.addons.loadedStale': '网络不可达，已展示缓存扩展目录（{count} 个扩展）。',
    'demo.settings.market.addons.empty':
      '官方套件目录里还没有扩展（Addon）；可到「专业套件」分区安装基础套件，或稍后刷新目录。',
    'demo.settings.market.addons.emptyMatch': '没有匹配当前筛选条件的扩展。',
    'demo.settings.market.addons.checking': '正在检查扩展更新…',
    'demo.settings.market.addons.updatesFound': '发现 {count} 个扩展可更新。',
    'demo.settings.market.addons.noUpdates': '所有已安装扩展均已是最新版本。',
    'demo.settings.market.addons.col.addon': '扩展',
    'demo.settings.market.addons.col.description': '说明',
    'demo.settings.market.addons.col.extends': '扩展目标',
    'demo.settings.market.addons.col.status': '状态',
    'demo.settings.market.addons.col.actions': '操作',
    'demo.settings.market.addons.extends': '扩展目标：{target}',
    'demo.settings.market.addons.baseMissing':
      '需要基础套件「{name}」（{target}）才能激活；请先安装基础套件。',
    'demo.settings.market.addons.baseMissingManual':
      '需要基础套件「{target}」，但它尚未安装且不在官方目录；请在「专业套件」分区手动安装。',
    'demo.settings.market.addons.installBase': '安装基础套件',
    'demo.settings.market.addons.statusNotInstalled': '未安装',
    'demo.settings.market.addons.statusWaitingBase': '等待基础套件',
    'demo.settings.market.addons.statusActive': '已激活',
    'demo.settings.market.plugins.title': '官方插件',
    'demo.settings.market.plugins.description':
      '官方插件目录：内置插件只能启用/禁用（不提供假卸载）；已安装的 npm 插件可更新或卸载。',
    'demo.settings.market.plugins.searchPlaceholder': '筛选插件名称、包名或标签…',
    'demo.settings.market.plugins.refreshBtn': '刷新目录',
    'demo.settings.market.plugins.checkUpdatesBtn': '检查更新',
    'demo.settings.market.plugins.loading': '正在加载官方插件目录…',
    'demo.settings.market.plugins.loaded': '已加载 {count} 个目录插件。',
    'demo.settings.market.plugins.loadedStale': '网络不可达，已展示缓存插件目录（{count} 个插件）。',
    'demo.settings.market.plugins.empty':
      '官方插件目录里还没有插件；可到「插件管理」分区查看当前 profile 的插件，或稍后刷新目录。',
    'demo.settings.market.plugins.emptyMatch': '没有匹配当前筛选条件的插件。',
    'demo.settings.market.plugins.checking': '正在检查插件更新…',
    'demo.settings.market.plugins.updatesFound': '发现 {count} 个插件可更新。',
    'demo.settings.market.plugins.noUpdates': '所有已安装的 npm 插件均已是最新版本。',
    'demo.settings.market.plugins.col.plugin': '插件',
    'demo.settings.market.plugins.col.description': '说明',
    'demo.settings.market.plugins.col.status': '状态',
    'demo.settings.market.plugins.col.actions': '操作',
    'demo.settings.market.plugins.statusInstallable': '可安装',
    'demo.settings.market.plugins.statusUserDisabled': '已安装（已禁用）',
    'demo.settings.market.plugins.statusBuiltinDisabled': '已内置（已禁用）',
    'demo.settings.market.external.description':
      '与「插件管理」共用同一套外部插件接口：输入 npm 包名安装，已安装插件可检查更新、更新或卸载。',
    // ── 版本与更新（系统级分区） ──
    'demo.settings.updates.title': '版本与更新',
    'demo.settings.updates.description':
      '查看当前 BiO 版本、检查桌面本体或专业套件更新，并在需要时安装或重启。',
    'demo.settings.updates.current': '当前版本',
    'demo.settings.updates.latest': '最新版本',
    'demo.settings.updates.checkedAt': '上次检查',
    'demo.settings.updates.autoCheck': '启动时自动检查更新（仅匿名请求 npm 版本号，零遥测）',
    'demo.settings.updates.autoCheckDesktop':
      '启动时自动检查桌面本体更新（仅匿名请求 GitHub 发布信息，零遥测）',
    'demo.settings.updates.checkBtn': '检查更新',
    'demo.settings.updates.applyBtn': '立即更新',
    'demo.settings.updates.rollbackBtn': '回滚到上一版本',
    'demo.settings.updates.restartBtn': '立即重启生效',
    'demo.settings.updates.loading': '正在读取版本状态…',
    'demo.settings.updates.checking': '正在检查最新版本…',
    'demo.settings.updates.upToDate': '当前已是最新版本（v{version}）。',
    'demo.settings.updates.available': '发现新版本 v{latest}（当前 v{current}）。',
    'demo.settings.updates.availableBreaking':
      '发现跨主版本更新 v{latest}（当前 v{current}），建议先备份工程再升级。',
    'demo.settings.updates.disabled': '自动检查已关闭；可随时点击「检查更新」手动查询。',
    'demo.settings.updates.desktopManaged':
      '桌面本体更新由应用内更新接管；专业套件与外部插件仍由各自入口按需安装。',
    'demo.settings.updates.desktopIdle':
      '尚未检查桌面本体更新；点击「检查更新」查询官方 Nightly 发布。',
    'demo.settings.updates.downloadBtn': '下载更新',
    'demo.settings.updates.installBtn': '退出并安装',
    'demo.settings.updates.downloading': '正在下载桌面更新：{percent}%',
    'demo.settings.updates.downloaded':
      '新版本 v{version} 已下载完成，点击「退出并安装」即可生效。',
    'demo.settings.updates.installing': '正在退出并安装桌面更新…',
    'demo.settings.updates.confirmInstallTitle': '退出并安装桌面更新',
    'demo.settings.updates.confirmInstall':
      '即将退出 BiO 并安装 v{latest}（当前 v{current}）。请先保存工程；安装完成后应用会自动重新启动。确定继续吗？',
    'demo.settings.updates.confirmInstallOk': '退出并安装',
    'demo.settings.updates.releaseBtn': '打开发布页',
    'demo.settings.updates.updateError': '更新失败：{message}',
    'demo.settings.updates.desktopUnsupportedPlatform':
      '当前桌面构建不支持应用内自动更新（仅 Windows x64 / macOS arm64 安装包支持）。',
    'demo.settings.updates.desktopUnsupportedDevelopment':
      '源码运行不支持应用内更新；请使用官方桌面安装包。',
    'demo.settings.updates.desktopUnsupportedPortable':
      '当前为 Windows 便携解压版，不支持应用内覆盖安装；请点击「打开发布页」下载新版替换。',
    'demo.settings.updates.desktopUnsupportedUnsignedMac':
      '当前 macOS 预览包未附加代码签名，无法应用内自动更新；请点击「打开发布页」下载 DMG 手动替换。',
    'demo.settings.updates.desktopUnsupportedInvalidConfig':
      '自定义更新源配置无效（仅支持 https://）；请修正环境变量或点击「打开发布页」手动下载。',
    'demo.settings.updates.desktopUnsupportedComponent':
      '桌面更新组件缺失，请重新安装最新桌面安装包。',
    'demo.settings.updates.checkError': '检查失败：{message}',
    'demo.settings.updates.confirmApplyTitle': '安装版本更新',
    'demo.settings.updates.confirmApply':
      '即将把 BiO 从 v{current} 更新到 v{latest}。安装前会自动备份旧清单；安装失败时自动回滚，完成后需重启服务生效。确定继续吗？',
    'demo.settings.updates.confirmApplyOk': '开始更新',
    'demo.settings.updates.confirmCancel': '取消',
    'demo.settings.updates.confirmRollbackTitle': '回滚到上一版本',
    'demo.settings.updates.confirmRollback':
      '即将恢复上一次更新前备份的包清单，重启服务后生效。确定回滚吗？',
    'demo.settings.updates.confirmRollbackOk': '确认回滚',
    'demo.settings.updates.applying': '正在安装更新…',
    'demo.settings.updates.applied': '更新安装完成，请点击「立即重启生效」。',
    'demo.settings.updates.rolledBack': '已回滚清单快照，请点击「立即重启生效」。',
    'demo.settings.updates.restarting': '正在平滑重启并等待服务恢复…',
    'demo.settings.updates.reconnected': '服务已恢复，正在刷新页面…',
    'demo.settings.updates.restartTimeout': '等待服务恢复超时，请检查本地终端或手动刷新页面。',
    'demo.settings.updates.none': '—',
    // ── Python 沙箱运行时（M2） ──
    'demo.settings.python.title': 'Python 沙箱',
    'demo.settings.python.description':
      '查看 AI 助手内置 Pyodide WASM 运行时的本地缓存状态、磁盘占用与离线路径。',
    'demo.settings.python.loading': '正在检查 Python 沙箱运行时…',
    'demo.settings.python.ready': 'Pyodide v{version} 已就绪（来源：{source}）',
    'demo.settings.python.missing': '运行时未就绪（缺少核心资产）',
    'demo.settings.python.unavailable': '当前环境未启用 Python 沙箱：{message}',
    'demo.settings.python.error': '检查失败：{message}',
    'demo.settings.python.version': '运行时版本',
    'demo.settings.python.source': '加载来源',
    'demo.settings.python.dir': '运行时目录',
    'demo.settings.python.size': '磁盘占用',
    'demo.settings.python.numpy': 'numpy 科学计算',
    'demo.settings.python.numpyYes': '已就绪',
    'demo.settings.python.numpyNo': '未检测到',
    'demo.settings.python.refreshBtn': '刷新状态',
    'demo.settings.python.installBtn': '下载/校验运行时',
    'demo.settings.python.installing': '正在下载 Pyodide 运行时…',
    'demo.settings.python.installed': 'Pyodide v{version} 已下载并校验通过。',
    'demo.settings.python.installFailed': '下载失败：{message}',
    'demo.settings.python.clearCacheBtn': '清理默认缓存',
    'demo.settings.python.clearing': '正在清理默认缓存…',
    'demo.settings.python.cleared': '已清理默认缓存目录（{dir}）。',
    'demo.settings.python.clearNothing': '默认缓存目录为空，无需清理。',
    'demo.settings.python.clearFailed': '清理失败：{message}',
    'demo.settings.python.source.env': '运行环境配置',
    'demo.settings.python.source.config': '插件配置目录',
    'demo.settings.python.source.cache': '本地缓存目录',
    'demo.settings.python.source.package': '本地 npm 包（pyodide）',
    'demo.settings.python.source.missing': '未安装',
  },
  'en-US': {
    'demo.settings.connection': 'Connection',
    'demo.settings.actions': 'Actions',
    'demo.settings.ai.models-title': 'Model & reasoning', // needs-review
    'demo.settings.ai.model': 'Model', // needs-review
    'demo.settings.ai.model-default': 'Provider default ({model})', // needs-review
    'demo.settings.ai.model-default-none': 'Provider default', // needs-review
    'demo.settings.ai.model-current': '{model} (current, not listed)', // needs-review
    'demo.settings.ai.manual-model': 'Model (manual)', // needs-review
    'demo.settings.ai.manual-model-hint': 'For a custom provider you can type a model id here; the select above comes from /models and this field overrides it.', // needs-review
    'demo.settings.ai.reasoning': 'Reasoning effort', // needs-review
    'demo.settings.ai.reasoning-default': 'Model default ({effort})', // needs-review
    'demo.settings.ai.reasoning-default-none': 'Model default / not declared', // needs-review
    'demo.settings.ai.reasoning-current': '{effort} (current)', // needs-review
    'demo.settings.ai.context': 'Max context (tokens)', // needs-review
    'demo.settings.ai.context-auto': 'Model metadata: {tokens} tokens (input + output); empty = unspecified.', // needs-review
    'demo.settings.ai.context-unknown': 'The provider did not return a context window for this model; empty = unspecified.', // needs-review
    'demo.settings.ai.context-invalid': 'Max context must be a non-negative integer (tokens), got {value}.', // needs-review
    'demo.settings.ai.refresh-models': 'Refresh model list', // needs-review
    'demo.settings.ai.models-loading': 'Loading available models…', // needs-review
    'demo.settings.ai.models-loaded': 'Loaded {count} model(s) ({provider}).', // needs-review
    'demo.settings.ai.models-failed': 'Failed to load models: {message}', // needs-review
    'demo.settings.ai.models-idle': 'Choose a provider to load models, reasoning efforts and max context; or click Refresh model list.', // needs-review
    'demo.settings.ai.save-failed': 'Failed to save model settings: {message}', // needs-review
    'demo.settings.plugins.title': 'Plugin manager',
    'demo.settings.plugins.description':
      'List the plugins of the current profile and enable/disable them; changes rebuild the runtime and reload the page.',
    'demo.settings.plugins.intro':
      'Disabling rebuilds the runtime and reloads the page; the open project is closed ' +
      '(unsaved changes are lost, you will be asked first); plugins that require it are ' +
      'disabled recursively. At least one plugin must stay enabled.',
    'demo.settings.plugins.loading': 'Loading plugin list…',
    'demo.settings.plugins.ready': '{count} plugins; toggles apply immediately and reload the page.',
    'demo.settings.plugins.unavailable':
      'No environment is available right now (a profile switch may be in progress). Try again later.',
    'demo.settings.plugins.empty': 'The current profile has no plugins.',
    'demo.settings.plugins.retry': 'Reload',
    'demo.settings.plugins.none': '—',
    'demo.settings.plugins.column.name': 'Plugin',
    'demo.settings.plugins.column.id': 'id',
    'demo.settings.plugins.column.type': 'Type',
    'demo.settings.plugins.column.requires': 'Requires',
    'demo.settings.plugins.column.enabled': 'Enabled',
    'demo.settings.plugins.type.server': 'Server',
    'demo.settings.plugins.type.client': 'Client',
    'demo.settings.plugins.type.both': 'Server + client',
    'demo.settings.plugins.type.none': '—',
    'demo.settings.plugins.toggle-aria': '{action} {name}',
    'demo.settings.plugins.enable': 'Enable',
    'demo.settings.plugins.disable': 'Disable',
    'demo.settings.plugins.applying': 'Rebuilding the runtime…',
    'demo.settings.plugins.reloading': 'Updated; reloading the page…',
    'demo.settings.plugins.unchanged': 'State unchanged (another window may have changed it).',
    'demo.settings.plugins.cancelled': 'Cancelled: plugins left unchanged.',
    'demo.settings.plugins.no-confirm':
      'This browser has no confirmation dialog; nothing was changed to avoid accidents.',
    'demo.settings.plugins.confirm-enable-title': 'Enable plugin', // needs-review
    'demo.settings.plugins.confirm-disable-title': 'Disable plugin', // needs-review
    'demo.settings.plugins.confirm-enable-label': 'Enable and reload', // needs-review
    'demo.settings.plugins.confirm-disable-label': 'Disable and reload', // needs-review
    'demo.settings.plugins.confirm-cancel': 'Keep unchanged', // needs-review
    'demo.settings.plugins.confirm-cascade-detail':
      'Plugins that require it are disabled recursively; the reload closes the open project and unsaved changes are lost.', // needs-review
    'demo.settings.plugins.failed': 'Failed: {message}',
    'demo.settings.plugins.network': 'Request failed: {message}',
    'demo.settings.plugins.confirm-enable':
      'Enabling {name} ({id}) rebuilds the runtime and reloads the page; the open project ' +
      'is closed and unsaved changes are lost.\n\nContinue?',
    'demo.settings.plugins.confirm-disable':
      'Disabling {name} ({id}) rebuilds the runtime and reloads the page; the open project ' +
      'is closed and unsaved changes are lost.{cascade}\n\nContinue?',
    'demo.settings.plugins.cascade': '\n\nThese plugins will be disabled recursively: {list}.',
    // ── External user plugins (Phase 3) ──
    'demo.settings.plugins.ext.title': 'External user plugins',
    'demo.settings.plugins.ext.dirHint': 'Directory: {dir}',
    'demo.settings.plugins.ext.installPlaceholder': 'npm package name, e.g. @scope/bio-plugin-name',
    'demo.settings.plugins.ext.installAria': 'External plugin npm package name',
    'demo.settings.plugins.ext.installBtn': 'Install',
    'demo.settings.plugins.ext.checkUpdatesBtn': 'Check updates',
    'demo.settings.plugins.ext.updateAllBtn': 'Update all',
    'demo.settings.plugins.ext.restartBtn': 'Restart to apply',
    'demo.settings.plugins.ext.updateRowBtn': 'Update',
    'demo.settings.plugins.ext.removeRowBtn': 'Remove',
    'demo.settings.plugins.ext.col.plugin': 'Plugin',
    'demo.settings.plugins.ext.col.version': 'Version',
    'demo.settings.plugins.ext.col.status': 'Status',
    'demo.settings.plugins.ext.col.actions': 'Actions',
    'demo.settings.plugins.ext.emptyTarget': 'Please enter a valid npm plugin package name.',
    'demo.settings.plugins.ext.ready': 'No external user plugins installed; enter an npm package name to install.',
    'demo.settings.plugins.ext.loaded': '{count} external user plugin(s) loaded.',
    'demo.settings.plugins.ext.loadedWithErrors': '{count} external user plugin(s) loaded, {errors} skipped with errors.',
    'demo.settings.plugins.ext.installing': 'Installing external plugin…',
    'demo.settings.plugins.ext.installed': 'External plugin installed.',
    'demo.settings.plugins.ext.installedNeedsRestart': 'External plugin installed. Click "Restart to apply".',
    'demo.settings.plugins.ext.streamIncomplete': 'Operation stream ended before a final result was received.',
    'demo.settings.plugins.ext.checkingUpdates': 'Checking for external plugin updates…',
    'demo.settings.plugins.ext.updatesFound': '{count} external plugin update(s) available.',
    'demo.settings.plugins.ext.noUpdates': 'All npm external plugins are up to date.',
    'demo.settings.plugins.ext.updating': 'Updating external plugin(s)…',
    'demo.settings.plugins.ext.updated': 'External plugin(s) updated.',
    'demo.settings.plugins.ext.updatedNeedsRestart': 'External plugin(s) updated. Click "Restart to apply".',
    'demo.settings.plugins.ext.removing': 'Removing external plugin…',
    'demo.settings.plugins.ext.removed': 'External plugin removed.',
    'demo.settings.plugins.ext.removedNeedsRestart': 'External plugin removed. Click "Restart to apply".',
    'demo.settings.plugins.ext.unsavedTitle': 'Unsaved changes',
    'demo.settings.plugins.ext.unsavedConfirm': 'Continue anyway',
    'demo.settings.plugins.ext.confirmUpdateTitle': 'Update external plugin',
    'demo.settings.plugins.ext.confirmUpdateOne':
      'Update external plugin "{name}"? A restart or page reload may be required afterwards. Continue?',
    'demo.settings.plugins.ext.confirmUpdateAllTitle': 'Update all external plugins',
    'demo.settings.plugins.ext.confirmUpdateAll':
      'Update all npm-installed external user plugins? A restart may be required afterwards. Continue?',
    'demo.settings.plugins.ext.confirmUpdateOk': 'Update',
    'demo.settings.plugins.ext.confirmRemoveTitle': 'Remove external plugin',
    'demo.settings.plugins.ext.confirmRemove':
      'Remove external plugin "{name}" ({id}) from the user plugins directory? Continue?',
    'demo.settings.plugins.ext.confirmRemoveOk': 'Remove',
    'demo.settings.plugins.ext.confirmCancel': 'Cancel',
    'demo.settings.plugins.ext.statusOk': 'Loaded',
    'demo.settings.plugins.ext.statusDisabled': 'Disabled',
    'demo.settings.plugins.ext.statusError': 'Error',
    'demo.settings.plugins.ext.updateAvailable': 'Update → v{latest}',
    'demo.settings.plugins.ext.upToDate': 'Up to date',
    'demo.settings.plugins.ext.localDropin': 'Local directory',
    'demo.settings.plugins.catalog.title': 'Discover Plugins',
    'demo.settings.plugins.catalog.description':
      'Fetch the official BiO plugin catalog on demand, filter by name or tags, and install via npm.',
    'demo.settings.plugins.catalog.searchPlaceholder': 'Filter by name, package, or tag…',
    'demo.settings.plugins.catalog.loadBtn': 'Load catalog',
    'demo.settings.plugins.catalog.refreshBtn': 'Refresh catalog',
    'demo.settings.plugins.catalog.idle': 'Catalog not loaded yet (no background requests are made offline).',
    'demo.settings.plugins.catalog.loading': 'Fetching plugin catalog…',
    'demo.settings.plugins.catalog.loaded': '{count} catalog plugin(s) loaded.',
    'demo.settings.plugins.catalog.loadedStale': 'Offline; showing cached catalog ({count} plugin(s)).',
    'demo.settings.plugins.catalog.emptyMatch': 'No catalog plugins match the current filter.',
    'demo.settings.plugins.catalog.col.plugin': 'Plugin',
    'demo.settings.plugins.catalog.col.description': 'Description',
    'demo.settings.plugins.catalog.col.action': 'Status / Action',
    'demo.settings.plugins.catalog.official': 'Official',
    'demo.settings.plugins.catalog.installedBuiltin': 'Built-in',
    'demo.settings.plugins.catalog.installedUser': 'Installed',
    'demo.settings.plugins.catalog.comingSoon': 'Coming soon',
    'demo.settings.plugins.catalog.installBtn': 'Install',
    'demo.settings.suites.title': 'Discipline Suites',
    'demo.settings.suites.description':
      'Install, update, remove, or switch discipline workbench suites on demand without bloated upfront installs.',
    'demo.settings.suites.dirHint': 'Suites directory: {dir}',
    'demo.settings.suites.installPlaceholder': 'npm package or local path, e.g. @building-in-one/bio-suite-struct',
    'demo.settings.suites.installAria': 'Suite npm package or local directory',
    'demo.settings.suites.installBtn': 'Install',
    'demo.settings.suites.checkUpdatesBtn': 'Check updates',
    'demo.settings.suites.updateAllBtn': 'Update all',
    'demo.settings.suites.restartBtn': 'Restart to apply',
    'demo.settings.suites.switchBtn': 'Switch',
    'demo.settings.suites.updateRowBtn': 'Update',
    'demo.settings.suites.removeRowBtn': 'Remove',
    'demo.settings.suites.col.suite': 'Suite',
    'demo.settings.suites.col.source': 'Source / Version',
    'demo.settings.suites.col.status': 'Status',
    'demo.settings.suites.col.actions': 'Actions',
    'demo.settings.suites.emptyTarget': 'Please enter a valid npm suite package name or directory path.',
    'demo.settings.suites.loading': 'Loading discipline suites…',
    'demo.settings.suites.ready': '{total} available workbench(es) ({installed} installed externally).',
    'demo.settings.suites.readyWithErrors': '{total} available workbench(es), {errors} invalid suite(s) skipped.',
    'demo.settings.suites.installing': 'Installing discipline suite…',
    'demo.settings.suites.installed': 'Discipline suite installed.',
    'demo.settings.suites.installedNeedsRestart': 'Suite installed. Click "Restart to apply".',
    'demo.settings.suites.checkingUpdates': 'Checking for suite updates…',
    'demo.settings.suites.updatesFound': '{count} suite update(s) available.',
    'demo.settings.suites.noUpdates': 'All npm suites are up to date.',
    'demo.settings.suites.updating': 'Updating discipline suite(s)…',
    'demo.settings.suites.updated': 'Discipline suite(s) updated.',
    'demo.settings.suites.updatedNeedsRestart': 'Suite(s) updated. Click "Restart to apply".',
    'demo.settings.suites.removing': 'Removing discipline suite…',
    'demo.settings.suites.removed': 'Discipline suite removed.',
    'demo.settings.suites.removedNeedsRestart': 'Suite removed. Click "Restart to apply".',
    'demo.settings.suites.switching': 'Switching to "{name}"…',
    'demo.settings.suites.confirmSwitchTitle': 'Switch workbench suite',
    'demo.settings.suites.confirmSwitch':
      'Switching to "{name}" ({id}) rebuilds the runtime and reloads the page; unsaved changes will be lost. Continue?',
    'demo.settings.suites.confirmSwitchOk': 'Switch and reload',
    'demo.settings.suites.confirmUpdateTitle': 'Update discipline suite',
    'demo.settings.suites.confirmUpdateOne':
      'Update suite "{name}"? A restart or reload may be required afterwards. Continue?',
    'demo.settings.suites.confirmUpdateAllTitle': 'Update all external suites',
    'demo.settings.suites.confirmUpdateAll':
      'Check and update all npm-installed suites? A restart may be required afterwards. Continue?',
    'demo.settings.suites.confirmUpdateOk': 'Update',
    'demo.settings.suites.confirmRemoveTitle': 'Remove discipline suite',
    'demo.settings.suites.confirmRemove':
      'Remove suite "{name}" ({id})? If currently active, BiO will fall back to the default workbench. Continue?',
    'demo.settings.suites.confirmRemoveOk': 'Remove',
    'demo.settings.suites.sourceBuiltin': 'Built-in',
    'demo.settings.suites.sourceNpm': 'npm suite',
    'demo.settings.suites.sourceDropin': 'Local directory',
    'demo.settings.suites.statusActive': 'Active',
    'demo.settings.suites.statusInstalled': 'Installed',
    'demo.settings.suites.statusNotInstalled': 'Available on demand',
    'demo.settings.suites.statusAddon': 'Addon → {target}',
    'demo.settings.suites.statusError': 'Error',
    'demo.settings.suites.catalog.title': 'Official Suite Store',
    'demo.settings.suites.catalog.description':
      'Fetch the official BiO suite catalog on demand and install discipline workbenches with one click.',
    'demo.settings.suites.catalog.searchPlaceholder': 'Filter by name, package, or tag…',
    'demo.settings.suites.catalog.loadBtn': 'Load store',
    'demo.settings.suites.catalog.refreshBtn': 'Refresh store',
    'demo.settings.suites.catalog.idle': 'Suite catalog not loaded yet (no background requests are made offline).',
    'demo.settings.suites.catalog.loading': 'Fetching official suite catalog…',
    'demo.settings.suites.catalog.loaded': '{count} catalog suite(s) loaded.',
    'demo.settings.suites.catalog.loadedStale': 'Offline; showing cached suite catalog ({count} suite(s)).',
    'demo.settings.suites.catalog.emptyMatch': 'No catalog suites match the current filter.',
    'demo.settings.suites.catalog.col.suite': 'Suite',
    'demo.settings.suites.catalog.col.description': 'Description',
    'demo.settings.suites.catalog.col.action': 'Status / Action',
    // ── Plugin marketplace (unified entry for official addons, official plugins, external user plugins) ──
    'demo.settings.market.title': 'Plugin marketplace',
    'demo.settings.market.description':
      'Review, install, update, and remove official addons, official plugins, and external user plugins in one place; missing base suites get an install entry right here.',
    'demo.settings.market.addons.title': 'Official addons',
    'demo.settings.market.addons.description':
      'Addon bundles (kind=addon) from the official suite catalog: they need a matching base suite to activate; install the base suite here when it is missing.',
    'demo.settings.market.addons.searchPlaceholder': 'Filter by addon name, package, or target…',
    'demo.settings.market.addons.refreshBtn': 'Refresh catalog',
    'demo.settings.market.addons.checkUpdatesBtn': 'Check updates',
    'demo.settings.market.addons.loading': 'Loading official addon catalog…',
    'demo.settings.market.addons.loaded': '{count} official addon(s) loaded.',
    'demo.settings.market.addons.loadedStale': 'Offline; showing cached addon catalog ({count} addon(s)).',
    'demo.settings.market.addons.empty':
      'The official suite catalog has no addons yet; install a base suite from the "Discipline Suites" section or refresh later.',
    'demo.settings.market.addons.emptyMatch': 'No addons match the current filter.',
    'demo.settings.market.addons.checking': 'Checking for addon updates…',
    'demo.settings.market.addons.updatesFound': '{count} addon update(s) available.',
    'demo.settings.market.addons.noUpdates': 'All installed addons are up to date.',
    'demo.settings.market.addons.col.addon': 'Addon',
    'demo.settings.market.addons.col.description': 'Description',
    'demo.settings.market.addons.col.extends': 'Target',
    'demo.settings.market.addons.col.status': 'Status',
    'demo.settings.market.addons.col.actions': 'Actions',
    'demo.settings.market.addons.extends': 'Target: {target}',
    'demo.settings.market.addons.baseMissing':
      'Requires base suite "{name}" ({target}) to activate; install the base suite first.',
    'demo.settings.market.addons.baseMissingManual':
      'Requires base suite "{target}", which is not installed and not in the official catalog; install it manually from the "Discipline Suites" section.',
    'demo.settings.market.addons.installBase': 'Install base suite',
    'demo.settings.market.addons.statusNotInstalled': 'Not installed',
    'demo.settings.market.addons.statusWaitingBase': 'Waiting for base suite',
    'demo.settings.market.addons.statusActive': 'Active',
    'demo.settings.market.plugins.title': 'Official plugins',
    'demo.settings.market.plugins.description':
      'Official plugin catalog: built-in plugins can only be enabled/disabled (no fake uninstall); installed npm plugins can be updated or removed.',
    'demo.settings.market.plugins.searchPlaceholder': 'Filter by plugin name, package, or tag…',
    'demo.settings.market.plugins.refreshBtn': 'Refresh catalog',
    'demo.settings.market.plugins.checkUpdatesBtn': 'Check updates',
    'demo.settings.market.plugins.loading': 'Loading official plugin catalog…',
    'demo.settings.market.plugins.loaded': '{count} catalog plugin(s) loaded.',
    'demo.settings.market.plugins.loadedStale': 'Offline; showing cached plugin catalog ({count} plugin(s)).',
    'demo.settings.market.plugins.empty':
      'The official plugin catalog has no plugins yet; check the "Plugins" section for the current profile or refresh later.',
    'demo.settings.market.plugins.emptyMatch': 'No plugins match the current filter.',
    'demo.settings.market.plugins.checking': 'Checking for plugin updates…',
    'demo.settings.market.plugins.updatesFound': '{count} plugin update(s) available.',
    'demo.settings.market.plugins.noUpdates': 'All installed npm plugins are up to date.',
    'demo.settings.market.plugins.col.plugin': 'Plugin',
    'demo.settings.market.plugins.col.description': 'Description',
    'demo.settings.market.plugins.col.status': 'Status',
    'demo.settings.market.plugins.col.actions': 'Actions',
    'demo.settings.market.plugins.statusInstallable': 'Installable',
    'demo.settings.market.plugins.statusUserDisabled': 'Installed (disabled)',
    'demo.settings.market.plugins.statusBuiltinDisabled': 'Built-in (disabled)',
    'demo.settings.market.external.description':
      'Shares the same external-plugin endpoints as "Plugins": install by npm package name, then check for updates, update, or remove installed plugins.',
    'demo.settings.updates.title': 'Version & Updates',
    'demo.settings.updates.description':
      'Inspect the installed BiO version, check for desktop or suite updates, and install or restart when needed.',
    'demo.settings.updates.current': 'Current version',
    'demo.settings.updates.latest': 'Latest version',
    'demo.settings.updates.checkedAt': 'Last checked',
    'demo.settings.updates.autoCheck':
      'Check for updates automatically on startup (anonymous npm version check, zero telemetry)',
    'demo.settings.updates.autoCheckDesktop':
      'Check for desktop updates automatically on startup (anonymous GitHub release metadata request, zero telemetry)',
    'demo.settings.updates.checkBtn': 'Check for updates',
    'demo.settings.updates.applyBtn': 'Update now',
    'demo.settings.updates.rollbackBtn': 'Roll back',
    'demo.settings.updates.restartBtn': 'Restart to apply',
    'demo.settings.updates.loading': 'Loading version status…',
    'demo.settings.updates.checking': 'Checking for updates…',
    'demo.settings.updates.upToDate': 'You are up to date (v{version}).',
    'demo.settings.updates.available': 'Update available: v{latest} (current v{current}).',
    'demo.settings.updates.availableBreaking':
      'Major update available: v{latest} (current v{current}). Back up projects before upgrading.',
    'demo.settings.updates.disabled':
      'Automatic update check is disabled. Click "Check for updates" anytime.',
    'demo.settings.updates.desktopManaged':
      'Desktop core updates are handled in-app; suites and plugins remain installable from their own sections.',
    'demo.settings.updates.desktopIdle':
      'No desktop update check yet. Click "Check for updates" to query official Nightly releases.',
    'demo.settings.updates.downloadBtn': 'Download update',
    'demo.settings.updates.installBtn': 'Quit and install',
    'demo.settings.updates.downloading': 'Downloading desktop update: {percent}%',
    'demo.settings.updates.downloaded':
      'Version v{version} has been downloaded. Click "Quit and install" to apply it.',
    'demo.settings.updates.installing': 'Quitting and installing desktop update…',
    'demo.settings.updates.confirmInstallTitle': 'Quit and install desktop update',
    'demo.settings.updates.confirmInstall':
      'BiO will quit and install v{latest} (current v{current}). Save your projects first; the app will relaunch after installation. Continue?',
    'demo.settings.updates.confirmInstallOk': 'Quit and install',
    'demo.settings.updates.releaseBtn': 'Open release page',
    'demo.settings.updates.updateError': 'Update failed: {message}',
    'demo.settings.updates.desktopUnsupportedPlatform':
      'In-app auto-update is unavailable for this desktop build (Windows x64 / macOS arm64 installers only).',
    'demo.settings.updates.desktopUnsupportedDevelopment':
      'Source runs cannot update in place; use an official desktop installer.',
    'demo.settings.updates.desktopUnsupportedComponent':
      'The desktop update component is missing. Reinstall the latest desktop installer.',
    'demo.settings.updates.checkError': 'Update check failed: {message}',
    'demo.settings.updates.confirmApplyTitle': 'Install update',
    'demo.settings.updates.confirmApply':
      'Update BiO from v{current} to v{latest}? A backup snapshot is saved automatically and restored on failure. Restart is required afterwards.',
    'demo.settings.updates.confirmApplyOk': 'Install update',
    'demo.settings.updates.confirmCancel': 'Cancel',
    'demo.settings.updates.confirmRollbackTitle': 'Roll back update',
    'demo.settings.updates.confirmRollback':
      'Restore the previous package snapshot? Restart is required for rollback to take effect.',
    'demo.settings.updates.confirmRollbackOk': 'Roll back',
    'demo.settings.updates.applying': 'Installing update…',
    'demo.settings.updates.applied': 'Update installed. Click "Restart to apply".',
    'demo.settings.updates.rolledBack': 'Snapshot restored. Click "Restart to apply".',
    'demo.settings.updates.restarting': 'Restarting server and waiting for reconnection…',
    'demo.settings.updates.reconnected': 'Server is back online. Reloading page…',
    'demo.settings.updates.restartTimeout':
      'Timed out waiting for server restart. Check your terminal or refresh manually.',
    'demo.settings.updates.none': '—',
    // ── Python sandbox runtime (M2) ──
    'demo.settings.python.title': 'Python Sandbox',
    'demo.settings.python.description':
      'Inspect local Pyodide WASM runtime availability, cache disk usage, and offline directory path for the AI assistant.',
    'demo.settings.python.loading': 'Checking Python sandbox runtime…',
    'demo.settings.python.ready': 'Pyodide v{version} ready (source: {source})',
    'demo.settings.python.missing': 'Runtime not ready (missing core assets)',
    'demo.settings.python.unavailable': 'Python sandbox unavailable: {message}',
    'demo.settings.python.error': 'Check failed: {message}',
    'demo.settings.python.version': 'Runtime version',
    'demo.settings.python.source': 'Source',
    'demo.settings.python.dir': 'Runtime directory',
    'demo.settings.python.size': 'Disk usage',
    'demo.settings.python.numpy': 'numpy package',
    'demo.settings.python.numpyYes': 'Available',
    'demo.settings.python.numpyNo': 'Not detected',
    'demo.settings.python.refreshBtn': 'Refresh status',
    'demo.settings.python.installBtn': 'Download & verify runtime',
    'demo.settings.python.installing': 'Downloading Pyodide runtime…',
    'demo.settings.python.installed': 'Pyodide v{version} downloaded and verified.',
    'demo.settings.python.installFailed': 'Download failed: {message}',
    'demo.settings.python.clearCacheBtn': 'Clear default cache',
    'demo.settings.python.clearing': 'Clearing default cache…',
    'demo.settings.python.cleared': 'Cleared default cache directory ({dir}).',
    'demo.settings.python.clearNothing': 'Default cache directory is already empty.',
    'demo.settings.python.clearFailed': 'Clear failed: {message}',
    'demo.settings.python.source.env': 'Environment configuration',
    'demo.settings.python.source.config': 'Plugin config path',
    'demo.settings.python.source.cache': 'Local cache directory',
    'demo.settings.python.source.package': 'Local npm package (pyodide)',
    'demo.settings.python.source.missing': 'Not installed',
  },
})

/** 模型与单位（平台级约定，只读）。 */
export const modelSettings = {
  id: 'bio.model',
  title: '模型与单位',
  description: '平台级约定（L1s 共享基础服务），不属于任何单个专业插件。',
  order: 90,
  group: 'model',
  icon: '▦',
  render(container, context) {
    const doc = container.ownerDocument ?? globalThis.document
    const info = doc.createElement('dl')
    info.className = 'bio-kv'
    for (const [key, value] of [
      ['长度单位', '米（m）'],
      ['截面记号', '毫米（解析时一次换算）'],
      ['坐标系', '右手系，Z 轴向上'],
      ['自由度', '每节点 6 个自由度（3 平动 + 3 转动）'],
    ]) {
      const dt = doc.createElement('dt')
      dt.textContent = key
      const dd = doc.createElement('dd')
      dd.textContent = value
      info.append(dt, dd)
    }
    const card = context.ui.Card({ children: [info] })
    container.append(card.element)
    return () => card.destroy()
  },
}

/** 异常 → 一行可显示的文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 服务端状态里的「服务商 · 模型」；缺字段时给一个可读的占位。 */
function providerModel(status) {
  return [
    typeof status.providerLabel === 'string' ? status.providerLabel : status.provider,
    typeof status.model === 'string' ? status.model : null,
  ]
    .filter((part) => typeof part === 'string' && part !== '')
    .join(' · ')
}

/**
 * AI 分区的「服务端真实状态」条 + 「测试连接」按钮。
 *
 * 状态全部来自服务端：`/api/ai/status`（读到了没有）与 `/api/ai/verify`
 * （能不能用）。这里不推断、不缓存旧结论——每次保存后重新求值。
 */
function createAiFeedback(ui) {
  const { Button, StatusChip } = ui
  // 状态不再塞进字段 label：底部一行 chip（服务端状态 / 测试结论各一枚）。
  const box = document.createElement('div')
  box.className = 'bio-settings-statusline'

  const statusChip = StatusChip({
    text: t('ai.settings.status-loading'),
    tone: 'muted',
  })
  statusChip.element.dataset.role = 'ai-settings-status'

  const detailChip = StatusChip({ text: '', tone: 'muted', className: 'is-wrap' })
  detailChip.element.dataset.role = 'ai-test-detail'
  detailChip.element.hidden = true

  const testButton = Button({
    label: t('ai.settings.test'),
    variant: 'primary',
    size: 'sm',
    title: t('ai.settings.test-disabled'),
    disabled: true,
  })
  testButton.element.dataset.role = 'ai-test-connection'

  box.append(statusChip.element, detailChip.element)

  /** 最近一次 `/api/ai/status` 的结果；null = 还没读到。 */
  let lastStatus = null
  /** 最近一次测试结论；null = 没测过（或配置已变，旧结论作废）。 */
  let lastVerify = null
  /** 上一次刷新是否由"保存"触发（决定是否带「已保存 · 」前缀）。 */
  let lastSaved = false

  const setDetail = (text, tone) => {
    detailChip.update({ text, tone })
    detailChip.element.hidden = text === ''
    // 失败原因可能很长（含 HTTP 状态与原文）：截断后至少能用 tooltip 读全文。
    detailChip.update({ title: text === '' ? null : text })
  }

  const renderStatus = () => {
    if (lastStatus === null) return
    const prefix = lastSaved ? t('ai.settings.saved-prefix') : ''
    const configured = lastStatus.configured === true
    if (configured) {
      statusChip.update({
        text: `${prefix}${t('ai.settings.configured', {
          providerModel: providerModel(lastStatus) || '—',
        })}`,
        tone: 'ok',
      })
    } else {
      statusChip.update({
        text: `${prefix}${t('ai.settings.unconfigured')}`,
        tone: 'warn',
      })
    }
    testButton.update({
      disabled: !configured,
      title: configured ? '' : t('ai.settings.test-disabled'),
    })
    if (!configured) {
      // 配置没了，上一次"连接成功"的绿字必须作废——它描述的是旧配置。
      lastVerify = null
      setDetail('', 'muted')
    }
  }

  const renderVerify = () => {
    if (lastVerify === null) return
    if (lastVerify.ok === true) {
      const ms = String(Number.isFinite(lastVerify.latencyMs) ? Math.round(lastVerify.latencyMs) : 0)
      const model = lastVerify.model
      if (lastVerify.modelFound === false) {
        const count = Array.isArray(lastVerify.models) ? lastVerify.models.length : 0
        setDetail(t('ai.settings.test-ok-unlisted', { ms, model, count: String(count) }), 'warn')
      } else {
        setDetail(t('ai.settings.test-ok', { ms, model }), 'ok')
      }
      return
    }
    setDetail(t('ai.settings.test-failed', { error: lastVerify.error }), 'error')
  }

  const refresh = async ({ saved = false } = {}) => {
    lastSaved = saved
    try {
      const response = await fetch('/api/ai/status')
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      if (payload === null || typeof payload !== 'object') throw new Error('返回体不是对象')
      lastStatus = payload
      renderStatus()
    } catch (error) {
      lastStatus = null
      statusChip.update({
        text: t('ai.settings.status-failed', { error: messageOf(error) }),
        tone: 'error',
      })
      testButton.update({ disabled: true, title: t('ai.settings.test-disabled') })
    }
  }

  testButton.update({
    onClick: async () => {
      if (lastStatus?.configured !== true) return
      testButton.update({ disabled: true, label: t('ai.settings.testing') })
      setDetail('', 'muted')
      try {
        const response = await fetch('/api/ai/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(payload.error ?? `测试连接失败（HTTP ${response.status}）`)
        if (payload.ok !== true) {
          throw new Error(payload.error ?? '测试连接失败：服务端没有给出原因')
        }
        lastVerify = {
          ok: true,
          latencyMs: payload.latencyMs,
          model: lastStatus.model,
          ...(payload.modelFound === undefined ? {} : { modelFound: payload.modelFound }),
          ...(Array.isArray(payload.models) ? { models: payload.models } : {}),
        }
      } catch (error) {
        lastVerify = { ok: false, error: messageOf(error) }
      } finally {
        renderVerify()
        testButton.update({
          label: t('ai.settings.test'),
          disabled: lastStatus?.configured !== true,
        })
      }
    },
  })

  // 语言切换后，状态条与测试结论都要用新语言重画——但数据不重新请求
  // （状态是"最近一次真实结果"，切语言不该顺带刷新它）。
  const unsubscribeLocale = subscribeLocale(() => {
    renderStatus()
    renderVerify()
    testButton.update({ label: t('ai.settings.test') })
    if (lastStatus?.configured !== true) {
      testButton.update({ title: t('ai.settings.test-disabled') })
    }
  })

  return {
    /** 状态 chip 行（服务端状态 + 测试结论）。 */
    element: box,
    /** 「测试连接」主按钮句柄；由分区的「操作」卡片放到操作区。 */
    testButton,
    /** 重新问一次服务端状态；`saved=true` 时加「已保存 · 」前缀。 */
    refresh,
    dispose() {
      unsubscribeLocale()
      statusChip.destroy()
      detailChip.destroy()
      testButton.destroy()
      box.remove()
    },
  }
}

/** 由 AI 模型卡片接管的字段；通用 schema 表单不再重复渲染它们。 */
const AI_MODEL_FIELD_KEYS = new Set(['model', 'reasoningEffort', 'contextWindow'])

function formatModelTokens(value) {
  return Number.isFinite(value) && value > 0
    ? Math.round(value).toLocaleString('en-US')
    : ''
}

/**
 * AI 模型与推理卡片：选择服务商后从 `/api/ai/models` 读取：
 *  - 可用模型（`GET /models` 的 data[]）；
 *  - 每个模型的 reasoning_effort 可用档位；
 *  - 模型最大上下文窗口（DeepSeek context_window / Kimi context_length）。
 *
 * 模型 / 思考强度 / 上下文仍是 `AI_CONFIG` 的持久字段，保存仍走
 * `/api/settings/update`；本卡片只负责动态候选项与自动回填。
 */
function createAiModelCard({ context, entry, savePatch }) {
  const { Button, Card, Field, Select, StatusChip, TextInput } = context.ui
  const card = Card({ title: t('demo.settings.ai.models-title') })
  let models = []
  let effectiveModel = ''
  let busy = false
  let disposed = false

  const status = StatusChip({ text: t('demo.settings.ai.models-idle'), tone: 'muted' })
  status.element.dataset.role = 'ai-model-status'
  const modelSelect = Select({
    options: [],
    value: String(entry.value.model ?? ''),
    onChange: (value) => void changeModel(value),
  })
  modelSelect.element.dataset.role = 'ai-model-select'
  const effortSelect = Select({
    options: [],
    value: String(entry.value.reasoningEffort ?? ''),
    onChange: (value) => void saveModelField({ reasoningEffort: value }),
  })
  effortSelect.element.dataset.role = 'ai-reasoning-select'
  const contextInput = TextInput({
    type: 'number',
    value: '',
    width: 180,
    onChange: (value) => void changeContext(value),
  })
  contextInput.input.dataset.role = 'ai-context-input'
  contextInput.input.min = '0'
  contextInput.input.step = '1'
  const manualModel = TextInput({
    value: String(entry.value.model ?? ''),
    onChange: (value) => void changeManualModel(value),
  })
  manualModel.input.dataset.role = 'ai-manual-model'

  const modelField = Field({
    label: t('demo.settings.ai.model'),
    control: modelSelect.element,
  })
  const modelHint = globalThis.document.createElement('p')
  modelHint.className = 'bio-muted'
  modelHint.dataset.role = 'ai-models-hint'
  modelHint.textContent = t('demo.settings.ai.models-idle')
  const effortField = Field({
    label: t('demo.settings.ai.reasoning'),
    control: effortSelect.element,
  })
  const contextField = Field({
    label: t('demo.settings.ai.context'),
    control: contextInput.input,
  })
  const contextHint = globalThis.document.createElement('p')
  contextHint.className = 'bio-muted'
  contextHint.dataset.role = 'ai-context-hint'
  contextHint.textContent = t('demo.settings.ai.context-unknown')
  const manualModelField = Field({
    label: t('demo.settings.ai.manual-model'),
    control: manualModel.input,
  })
  const manualModelHint = globalThis.document.createElement('p')
  manualModelHint.className = 'bio-muted'
  manualModelHint.dataset.role = 'ai-manual-model-hint'
  manualModelHint.textContent = t('demo.settings.ai.manual-model-hint')
  manualModelField.element.append(manualModelHint)
  const refresh = Button({
    label: t('demo.settings.ai.refresh-models'),
    variant: 'secondary',
    size: 'sm',
    onClick: () => void loadModels({ apply: false }),
  })
  refresh.element.dataset.role = 'ai-models-refresh'
  const actions = globalThis.document.createElement('div')
  actions.className = 'bio-settings-statusline'
  actions.append(refresh.element, status.element)
  card.body.append(
    modelField.element,
    modelHint,
    effortField.element,
    manualModelField.element,
    contextField.element,
    contextHint,
    actions,
  )

  const modelLabel = (model) => {
    const name = typeof model?.name === 'string' ? model.name.trim() : ''
    return name !== '' && name !== model.id ? `${name}（${model.id}）` : String(model?.id ?? '')
  }
  const selectedModel = () => {
    const wanted = String(entry.value.model ?? '')
    return (
      models.find((model) => model.id === wanted) ??
      models.find((model) => model.id === effectiveModel)
    )
  }
  const modelOptions = () => {
    const current = String(entry.value.model ?? '')
    const options = [
      {
        value: '',
        label:
          effectiveModel === ''
            ? t('demo.settings.ai.model-default-none')
            : t('demo.settings.ai.model-default', { model: effectiveModel }),
      },
      ...models.map((model) => ({ value: model.id, label: modelLabel(model) })),
    ]
    if (current !== '' && !models.some((model) => model.id === current)) {
      options.push({ value: current, label: t('demo.settings.ai.model-current', { model: current }) })
    }
    return options
  }
  const effortOptions = (model) => {
    const efforts = Array.isArray(model?.reasoningEfforts) ? model.reasoningEfforts : []
    const defaults = model?.defaultReasoningEffort
    const options = [
      {
        value: '',
        label:
          typeof defaults === 'string' && defaults !== ''
            ? t('demo.settings.ai.reasoning-default', { effort: defaults })
            : t('demo.settings.ai.reasoning-default-none'),
      },
      ...efforts.map((effort) => ({ value: effort, label: effort })),
    ]
    const current = String(entry.value.reasoningEffort ?? '')
    if (current !== '' && !efforts.includes(current)) {
      options.push({ value: current, label: t('demo.settings.ai.reasoning-current', { effort: current }) })
    }
    return options
  }
  const render = () => {
    const model = selectedModel()
    modelSelect.update({ options: modelOptions(), value: String(entry.value.model ?? '') })
    const efforts = Array.isArray(model?.reasoningEfforts) ? model.reasoningEfforts : []
    effortSelect.update({
      options: effortOptions(model),
      value: String(entry.value.reasoningEffort ?? ''),
      disabled: efforts.length === 0,
    })
    const isCustom = String(entry.value.provider ?? '') === 'custom'
    manualModelField.element.hidden = !isCustom
    manualModel.input.hidden = !isCustom
    manualModel.update({ value: String(entry.value.model ?? '') })
    const currentContext = Number(entry.value.contextWindow ?? 0)
    contextInput.update({
      value: currentContext > 0 ? String(currentContext) : '',
      placeholder:
        Number.isFinite(model?.contextWindow) && model.contextWindow > 0
          ? String(model.contextWindow)
          : '',
      disabled: busy,
    })
    contextHint.textContent = Number.isFinite(model?.contextWindow) && model.contextWindow > 0
      ? t('demo.settings.ai.context-auto', { tokens: formatModelTokens(model.contextWindow) })
      : t('demo.settings.ai.context-unknown')
    modelHint.textContent =
      models.length === 0
        ? t('demo.settings.ai.models-idle')
        : t('demo.settings.ai.models-loaded', {
            count: models.length,
            provider: effectiveModel === '' ? String(entry.value.provider ?? '') : effectiveModel,
          })
    refresh.update({ disabled: busy })
  }
  const setStatus = (text, tone) => status.update({ text, tone })

  const applyModels = async () => {
    const currentModel = String(entry.value.model ?? '')
    const currentEffort = String(entry.value.reasoningEffort ?? '')
    const currentContext = Number(entry.value.contextWindow ?? 0)
    let nextModel = currentModel
    if (!models.some((model) => model.id === nextModel)) {
      if (effectiveModel !== '' && models.some((model) => model.id === effectiveModel)) {
        nextModel = effectiveModel
      } else if (currentModel === '' && models.length > 0) {
        nextModel = models[0].id
      }
    }
    const model =
      models.find((candidate) => candidate.id === (currentModel || effectiveModel)) ??
      models.find((candidate) => candidate.id === nextModel)
    const efforts = Array.isArray(model?.reasoningEfforts) ? model.reasoningEfforts : []
    let nextEffort = currentEffort
    if (nextEffort !== '' && !efforts.includes(nextEffort)) {
      nextEffort =
        typeof model?.defaultReasoningEffort === 'string' ? model.defaultReasoningEffort : ''
    }
    const nextContext =
      Number.isFinite(model?.contextWindow) && model.contextWindow > 0
        ? model.contextWindow
        : currentContext
    const patch = {}
    if (nextModel !== currentModel) patch.model = nextModel
    if (nextEffort !== currentEffort) patch.reasoningEffort = nextEffort
    if (nextContext !== currentContext) patch.contextWindow = nextContext
    if (Object.keys(patch).length > 0) await savePatch(patch)
    render()
  }

  const loadModels = async ({ apply = false } = {}) => {
    if (busy || disposed) return
    busy = true
    setStatus(t('demo.settings.ai.models-loading'), 'muted')
    render()
    try {
      const response = await fetch('/api/ai/models')
      const payload = await response.json().catch(() => null)
      if (disposed) return
      if (!response.ok || payload?.ok !== true || !Array.isArray(payload.models)) {
        throw new Error(payload?.error ?? `HTTP ${response.status}`)
      }
      const next = []
      for (const candidate of payload.models) {
        if (candidate === null || typeof candidate !== 'object') continue
        const id = typeof candidate.id === 'string' ? candidate.id : ''
        if (id === '') continue
        next.push({
          id,
          ...(typeof candidate.name === 'string' && candidate.name !== '' ? { name: candidate.name } : {}),
          ...(Number.isFinite(candidate.contextWindow) && candidate.contextWindow > 0
            ? { contextWindow: candidate.contextWindow }
            : {}),
          ...(Array.isArray(candidate.reasoningEfforts)
            ? {
                reasoningEfforts: candidate.reasoningEfforts.filter(
                  (level) => typeof level === 'string' && level !== '',
                ),
              }
            : {}),
          ...(typeof candidate.defaultReasoningEffort === 'string'
            ? { defaultReasoningEffort: candidate.defaultReasoningEffort }
            : {}),
        })
      }
      models = next
      effectiveModel = typeof payload.model === 'string' ? payload.model : ''
      if (apply) await applyModels()
      else render()
      setStatus(
        t('demo.settings.ai.models-loaded', {
          count: models.length,
          provider: typeof payload.providerLabel === 'string' ? payload.providerLabel : '',
        }),
        'ok',
      )
    } catch (error) {
      if (!disposed) setStatus(t('demo.settings.ai.models-failed', { message: messageOf(error) }), 'warn')
    } finally {
      busy = false
      if (!disposed) render()
    }
  }

  async function saveModelField(patch) {
    try {
      await savePatch(patch)
      render()
      setStatus(t('demo.settings.ai.models-loaded', {
        count: models.length,
        provider: effectiveModel === '' ? '' : effectiveModel,
      }), 'ok')
    } catch (error) {
      setStatus(t('demo.settings.ai.save-failed', { message: messageOf(error) }), 'warn')
      render()
    }
  }

  async function changeModel(value) {
    const model = models.find((candidate) => candidate.id === (value === '' ? effectiveModel : value))
    const patch = { model: value }
    const currentEffort = String(entry.value.reasoningEffort ?? '')
    const efforts = Array.isArray(model?.reasoningEfforts) ? model.reasoningEfforts : []
    if (currentEffort !== '' && !efforts.includes(currentEffort)) {
      patch.reasoningEffort =
        typeof model?.defaultReasoningEffort === 'string' ? model.defaultReasoningEffort : ''
    }
    if (Number.isFinite(model?.contextWindow) && model.contextWindow > 0) {
      patch.contextWindow = model.contextWindow
    }
    await saveModelField(patch)
  }

  async function changeManualModel(value) {
    const model = models.find((candidate) => candidate.id === value.trim())
    const patch = { model: value.trim() }
    const currentEffort = String(entry.value.reasoningEffort ?? '')
    const efforts = Array.isArray(model?.reasoningEfforts) ? model.reasoningEfforts : []
    if (model === undefined) {
      if (currentEffort !== '') patch.reasoningEffort = ''
      if (Number(entry.value.contextWindow ?? 0) !== 0) patch.contextWindow = 0
    } else {
      if (currentEffort !== '' && !efforts.includes(currentEffort)) {
        patch.reasoningEffort =
          typeof model.defaultReasoningEffort === 'string' ? model.defaultReasoningEffort : ''
      }
      if (Number.isFinite(model.contextWindow) && model.contextWindow > 0) {
        patch.contextWindow = model.contextWindow
      }
    }
    await saveModelField(patch)
  }

  async function changeContext(value) {
    const parsed = String(value).trim() === '' ? 0 : Number(value)
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
      setStatus(t('demo.settings.ai.context-invalid', { value: String(value) }), 'warn')
      contextInput.update({ invalid: true })
      return
    }
    contextInput.update({ invalid: false })
    await saveModelField({ contextWindow: parsed })
  }

  return {
    element: card.element,
    loadModels: () => loadModels({ apply: true }),
    refreshModels: () => loadModels({ apply: false }),
    sync: () => render(),
    dispose() {
      disposed = true
      modelField.destroy?.()
      effortField.destroy?.()
      contextField.destroy?.()
      manualModelField.destroy?.()
      modelSelect.destroy()
      effortSelect.destroy()
      contextInput.destroy()
      manualModel.destroy()
      refresh.destroy()
      status.destroy()
      actions.remove()
      modelHint.remove()
      contextHint.remove()
      manualModelHint.remove()
      card.destroy()
    },
  }
}

/**
 * 插件配置分区工厂。
 *
 * 每块内容完全由后端给的 `schema`（`ConfigDescribe`）决定——
 * 前端不知道"梁截面"是什么，它只知道"这是一个带校验的字符串字段"。
 */
export function createPluginSettingsSections() {
  const sections = []

  const sectionFor = (entry) => {
    const isAi = entry.ns === 'bio-plugin-ai'
    return {
      id: `plugin.${entry.ns}`,
      title: entry.label,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      order: 20,
      group: 'plugins',
      icon: isAi ? '✦' : '⚙',
      render(container, context) {
        const { Button, Card, Spacer, Toolbar } = context.ui
        const overridden = new Set(Object.keys(entry.user ?? {}))
        const useModelCards =
          isAi && entry.schema.fields.some(({ key }) => AI_MODEL_FIELD_KEYS.has(key))
        const formSchema = useModelCards
          ? {
              ...entry.schema,
              fields: entry.schema.fields.filter(({ key }) => !AI_MODEL_FIELD_KEYS.has(key)),
            }
          : entry.schema
        // AI 分区底部要挂"服务端真实状态"，保存/恢复后由它重新求值。
        let feedback = null
        let form = null
        let modelCard = null

        // 统一保存入口：通用字段与动态模型卡片共用，保存后同时刷新表单、
        // 模型卡片与服务端状态。失败向上抛，由当前控件显示可读原因。
        const savePatch = async (patch) => {
          form?.setStatus('保存中…')
          try {
            const response = await fetch('/api/settings/update', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                ns: entry.ns,
                patch,
                expectedRevision: entry.revision,
              }),
            })
            const payload = await response.json()
            if (!response.ok) throw new Error(payload.error ?? '保存失败')
            const updated = payload.entries.find((candidate) => candidate.ns === entry.ns)
            if (updated !== undefined) {
              entry.value = updated.value
              entry.revision = updated.revision
              entry.user = updated.user
              entry.secrets = updated.secrets
              form?.update(updated.value, updated.secrets ?? {})
              modelCard?.sync()
            }
            form?.setStatus('已生效', 'ok')
            window.dispatchEvent(new CustomEvent('bio:settings-changed', { detail: updated }))
            if (feedback !== null) await feedback.refresh({ saved: true })
            return updated
          } catch (error) {
            form?.setStatus(error.message, 'error')
            throw error
          }
        }

        // AI 分成「连接」「模型与推理」「操作」三张卡；其它插件配置一张卡即可。
        const fieldsCard = Card({
          ...(isAi ? { title: t('demo.settings.connection') } : {}),
        })
        const formHost = document.createElement('div')
        fieldsCard.body.append(formHost)
        container.append(fieldsCard.element)

        form = context.ui.renderConfigForm(formHost, formSchema, {
          values: entry.value,
          overridden,
          secrets: entry.secrets ?? {},
          twoColumn: true,
          onChange: async (key, value) => {
            const patch =
              useModelCards && key === 'provider'
                ? { provider: value, model: '', reasoningEffort: '', contextWindow: 0 }
                : { [key]: value }
            try {
              await savePatch(patch)
              if (
                useModelCards &&
                (key === 'provider' || key === 'apiKey' || key === 'baseUrl')
              ) {
                await modelCard?.loadModels()
              }
            } catch {
              // savePatch 已把原因写到表单状态行；不重复通知。
            }
          },
        })

        // AI 的状态 chip 行与「测试连接」按钮要放进「操作」卡，先建好。
        if (isAi) feedback = createAiFeedback(context.ui)

        if (useModelCards) {
          modelCard = createAiModelCard({ context, entry, savePatch })
          container.append(modelCard.element)
          void modelCard.loadModels()
        }

        const note = document.createElement('span')
        note.className = 'bio-settings-actions-note'
        note.textContent = '改动即时生效，不需要重启'
        const resetButton = Button({
          label: '恢复默认',
          size: 'sm',
          onClick: async () => {
            form.setStatus('恢复中…')
            try {
              const response = await fetch('/api/settings/reset', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ns: entry.ns }),
              })
              const payload = await response.json()
              if (!response.ok) throw new Error(payload.error ?? '恢复失败')
              const updated = payload.entries.find((candidate) => candidate.ns === entry.ns)
              if (updated !== undefined) {
                entry.value = updated.value
                entry.revision = updated.revision
                entry.user = updated.user
                entry.secrets = updated.secrets
                form.update(updated.value, updated.secrets ?? {})
              }
              form.setStatus('已恢复默认', 'ok')
              modelCard?.sync()
              window.dispatchEvent(new CustomEvent('bio:settings-changed', { detail: updated }))
              if (feedback !== null) await feedback.refresh()
              if (modelCard !== null) await modelCard.refreshModels()
            } catch (error) {
              form.setStatus(error.message, 'error')
            }
          },
        })
        const toolbar = Toolbar({
          children: [
            note,
            Spacer().element,
            resetButton.element,
            ...(feedback !== null ? [feedback.testButton.element] : []),
          ],
        })

        const actionsCard = Card({
          ...(isAi ? { title: t('demo.settings.actions') } : {}),
          children: [toolbar.element],
        })
        if (feedback !== null) {
          actionsCard.body.append(feedback.element)
          // 重开设置页就立刻求值：用户上次保存后离开，回来看到的应是服务端现状
          void feedback.refresh()
        }
        container.append(actionsCard.element)

        return () => {
          if (feedback !== null) feedback.dispose()
          modelCard?.dispose()
          form.dispose()
          toolbar.destroy()
          resetButton.destroy()
          actionsCard.destroy()
          fieldsCard.destroy()
        }
      },
    }
  }

  return {
    /** 拉取设置并返回分区数组（每次调用都取最新）。 */
    async load() {
      const response = await fetch('/api/settings')
      if (!response.ok) throw new Error(`读取设置失败（HTTP ${response.status}）`)
      const payload = await response.json()
      sections.length = 0
      for (const entry of payload.entries) sections.push(sectionFor(entry))
      return sections
    },
    sections,
  }
}

/**
 * 插件类型标签。
 *
 * 清单没有显式的 server/client 类型（`entry` 是每个插件都有的 loader 入口），
 * 这里按服务端/客户端的**贡献面**显示：`server = 声明了 provides/capabilities/
 * requires/recommends`，`client = 有 client 模块`。与 `src/plugin-overrides.ts`
 * 的 `pluginList` 同口径，前端不单独推导。
 */
function pluginTypeLabel(entry) {
  if (entry.server === true && entry.client === true) {
    return t('demo.settings.plugins.type.both')
  }
  if (entry.server === true) return t('demo.settings.plugins.type.server')
  if (entry.client === true) return t('demo.settings.plugins.type.client')
  return t('demo.settings.plugins.type.none')
}

/**
 * 从 `/api/plugins` 的列表推导"禁用 id 时会级联禁用谁"。
 *
 * 与服务端 `closeDisabled` 同一条规则（只沿 `requires` 传递）：确认对话框
 * 必须先把级联项说清楚，不能等服务端返回 409 才发现"还关了一个"。
 * 服务端仍是权威——它计算的是基础清单，这里的列表来自同一份清单。
 */
function pluginCascadeFromList(entries, id) {
  const disabled = new Set([id])
  let changed = true
  while (changed) {
    changed = false
    for (const entry of entries) {
      if (disabled.has(entry.id)) continue
      if ((entry.requires ?? []).some((required) => disabled.has(required))) {
        disabled.add(entry.id)
        changed = true
      }
    }
  }
  return entries.filter((entry) => entry.id !== id && disabled.has(entry.id))
}

/** 从错误响应体或 HTTP 状态提取一行可读消息。 */
function extractErrorMessage(payload, status) {
  if (typeof payload?.error?.message === 'string' && payload.error.message !== '') {
    return payload.error.message
  }
  if (typeof payload?.message === 'string' && payload.message !== '') {
    return payload.message
  }
  return `HTTP ${status}`
}

/** 从路径字符串提取末端目录/文件名（兼容 `/` 与 `\`）。 */
function basenameOf(location) {
  const parts = String(location ?? '')
    .split(/[\\/]/)
    .filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : String(location ?? '')
}

/**
 * 读取服务端 `text/event-stream` JSON 进度流，供系统更新与外部插件安装/更新共用。
 */
async function readSseJsonStream(response, handlers = {}) {
  const reader = response.body?.getReader?.()
  if (!reader) return
  const decoder = new TextDecoder()
  let buffer = ''
  let currentEvent = 'message'

  const processLine = (rawLine) => {
    const line = rawLine.trim()
    if (line === '') {
      currentEvent = 'message'
      return false
    }
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim() || 'message'
      return false
    }
    if (line.startsWith('data:')) {
      const rawData = line.slice(5).trim()
      if (rawData === '') return false
      const payload = JSON.parse(rawData)
      if (handlers.shouldStop?.()) return true
      if (currentEvent === 'progress') handlers.onProgress?.(payload)
      else if (currentEvent === 'result') handlers.onResult?.(payload)
      else if (currentEvent === 'error') handlers.onError?.(payload)
      else handlers.onEvent?.(currentEvent, payload)
    }
    return false
  }

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const rawLine of lines) {
      if (processLine(rawLine)) return
    }
  }
  buffer += decoder.decode()
  if (buffer.trim() !== '') {
    for (const rawLine of buffer.split('\n')) {
      if (processLine(rawLine)) return
    }
  }
}

/**
 * 触发平滑重启并轮询 `/api/health`，服务恢复后整页刷新（系统更新与外部插件管理共用）。
 */
async function restartServerAndReload({
  isDisposed,
  onRestarting,
  onReconnected,
  onTimeout,
  pollIntervalMs = 600,
  timeoutMs = 30000,
}) {
  onRestarting?.()
  try {
    await fetch('/api/system/update/restart', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  } catch {
    // 服务端正在优雅退出，连接断开属于预期
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (isDisposed?.()) return false
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    if (isDisposed?.()) return false
    try {
      const res = await fetch('/api/health', { cache: 'no-store' })
      if (res.ok) {
        onReconnected?.()
        globalThis.location?.reload?.()
        return true
      }
    } catch {
      // 等待新进程就绪
    }
  }
  if (!isDisposed?.()) {
    onTimeout?.()
  }
  return false
}

const OFFICIAL_SUITE_PACKAGE_BY_ID = Object.freeze({
  'cad-only': '@building-in-one/bio-suite-cad',
  modeling: '@building-in-one/bio-suite-modeling',
  'arch-scheme': '@building-in-one/bio-suite-arch-scheme',
  struct: '@building-in-one/bio-suite-struct',
  bim: '@building-in-one/bio-suite-bim',
})

/** 统一执行外部插件/套件的 POST 操作（支持 409 unsaved-changes 确认重放与 SSE/JSON 响应）。 */
async function postManagedPackageAction({
  url,
  body,
  successText,
  restartText,
  isDisposed,
  confirmFn,
  setStatus,
  onRestartRequired,
}) {
  const handleResultPayload = (payload) => {
    if (payload?.ok === false) {
      setStatus(
        t('demo.settings.plugins.failed', {
          message: extractErrorMessage(payload, 500),
        }),
        'error',
      )
      return { ok: false }
    }
    if (payload?.reload === true) {
      setStatus(t('demo.settings.plugins.reloading'), 'ok')
      globalThis.location?.replace?.('/')
      return { ok: true, reload: true }
    }
    if (payload?.restartRequired === true) {
      onRestartRequired?.()
      setStatus(
        typeof payload?.message === 'string' && payload.message !== ''
          ? payload.message
          : restartText,
        'ok',
      )
      return { ok: true, restartRequired: true, payload }
    }
    setStatus(
      typeof payload?.message === 'string' && payload.message !== ''
        ? payload.message
        : successText,
      'ok',
    )
    return { ok: true, restartRequired: false, payload }
  }

  let currentBody = body
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(currentBody),
    })
    if (isDisposed()) return { ok: false }

    if (response.status === 409) {
      const payload = await response.json().catch(() => null)
      if (isDisposed()) return { ok: false }
      if (payload?.error?.code === 'unsaved-changes' && currentBody.confirm !== true) {
        const confirmed =
          typeof confirmFn === 'function'
            ? await confirmFn({
                title: t('demo.settings.plugins.ext.unsavedTitle'),
                message: payload.error.message || t('demo.settings.plugins.ext.unsavedTitle'),
                confirmLabel: t('demo.settings.plugins.ext.unsavedConfirm'),
                cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
                tone: 'danger',
              })
            : false
        if (isDisposed()) return { ok: false }
        if (!confirmed) {
          setStatus(t('demo.settings.plugins.cancelled'), 'muted')
          return { ok: false, cancelled: true }
        }
        currentBody = { ...currentBody, confirm: true }
        continue
      }
      setStatus(
        t('demo.settings.plugins.failed', {
          message: extractErrorMessage(payload, response.status),
        }),
        'error',
      )
      return { ok: false }
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      if (isDisposed()) return { ok: false }
      setStatus(
        t('demo.settings.plugins.failed', {
          message: extractErrorMessage(payload, response.status),
        }),
        'error',
      )
      return { ok: false }
    }

    const ct = response.headers.get('content-type') ?? ''
    if (ct.includes('text/event-stream')) {
      let finalResult = null
      let streamError = null
      await readSseJsonStream(response, {
        shouldStop: isDisposed,
        onProgress: (payload) => {
          const detail =
            typeof payload?.detail === 'string' && payload.detail !== ''
              ? payload.detail
              : typeof payload?.message === 'string' && payload.message !== ''
                ? payload.message
                : null
          if (detail !== null) setStatus(detail, 'muted')
        },
        onResult: (payload) => {
          finalResult = payload
        },
        onError: (payload) => {
          streamError = payload
        },
      })
      if (isDisposed()) return { ok: false }
      if (streamError !== null) {
        setStatus(
          t('demo.settings.plugins.failed', {
            message: extractErrorMessage(streamError, response.status),
          }),
          'error',
        )
        return { ok: false }
      }
      if (finalResult !== null) {
        return handleResultPayload(finalResult)
      }
      setStatus(
        t('demo.settings.plugins.failed', {
          message: t('demo.settings.plugins.ext.streamIncomplete'),
        }),
        'error',
      )
      return { ok: false, restartRequired: false }
    }

    const payload = await response.json().catch(() => null)
    if (isDisposed()) return { ok: false }
    return handleResultPayload(payload)
  }
  return { ok: false }
}

/**
 * 插件管理分区（**宿主级**，不是某个插件自己的配置）。
 *
 * 为什么放在设置页而不是插件里：它管理的是"当前 profile 装了什么"，
 * 属于应用装配，不属于任何一个插件；任何插件都不该能关掉别的插件。
 *
 * ## 交互契约
 *
 *  - 打开分区时 GET `/api/plugins`（服务端权威：清单 + 禁用集合 + 类型）；
 *  - 每次切换先弹确认（说明重建运行时会关闭项目、禁用会级联谁）——
 *    **不静默级联**；
 *  - POST `/api/plugins/toggle` 带 `confirm:true`；成功响应 `reload:true`
 *    后 `location.replace('/')`（与切换专业同一条"整页重载丢弃旧界面"的
 *    保证），失败只更新状态行、不回滚页面；
 *  - 开关是"重建运行时"而不是热卸载：旧界面/旧插件实例由整页重载丢弃。
 */
export function createPluginManagerSection() {
  return {
    id: 'bio.plugins.manage',
    title: t('demo.settings.plugins.title'),
    description: t('demo.settings.plugins.description'),
    // 插件配置分区是 order 20；管理排在其后。
    order: 90,
    group: 'plugins',
    icon: '⬡',
    render(container, context) {
      const { Button, Card, Spacer, StatusChip, Switch, TextInput, Toolbar } = context.ui
      const doc = container.ownerDocument ?? globalThis.document
      // 不再给 Card 加第二个「插件管理」标题：section 已经画了标题 + 说明，
      // 卡片再写一遍就是同一层级重复两遍（P155 视觉复核）。
      const card = Card({})

      const intro = doc.createElement('p')
      intro.className = 'bio-muted'
      intro.textContent = t('demo.settings.plugins.intro')
      card.body.append(intro)

      const tableHost = doc.createElement('div')
      tableHost.className = 'bio-scroll-x'
      const table = doc.createElement('table')
      table.className = 'bio-table'
      // 设置页底下可能还有工作台自己的 .bio-table；给验收/测试一个稳定选择器。
      table.dataset.role = 'plugin-manager-table'
      const thead = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const key of ['name', 'id', 'type', 'requires', 'enabled']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.plugins.column.${key}`)
        headRow.append(th)
      }
      thead.append(headRow)
      const tbody = doc.createElement('tbody')
      table.append(thead, tbody)
      tableHost.append(table)

      const status = StatusChip({ text: t('demo.settings.plugins.loading'), tone: 'muted' })
      status.element.dataset.role = 'plugin-manager-status'
      const retry = Button({
        label: t('demo.settings.plugins.retry'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void refresh()
        },
      })
      retry.element.dataset.role = 'plugin-manager-retry'
      retry.element.hidden = true

      const statusLine = doc.createElement('div')
      statusLine.className = 'bio-settings-statusline'
      statusLine.append(status.element, retry.element)
      card.body.append(tableHost, statusLine)

      // ── 外部用户插件管理卡片（Phase 3，独立标题避免与「插件管理」重复） ──
      const extCard = Card({ title: t('demo.settings.plugins.ext.title') })
      const dirHint = doc.createElement('p')
      dirHint.className = 'bio-muted'
      dirHint.dataset.role = 'user-plugins-dir'
      dirHint.hidden = true

      let installTarget = ''
      const installInput = TextInput({
        placeholder: t('demo.settings.plugins.ext.installPlaceholder'),
        ariaLabel: t('demo.settings.plugins.ext.installAria'),
        onInput: (value) => {
          installTarget = value
        },
      })
      installInput.input.dataset.role = 'plugin-install-input'

      const installBtn = Button({
        label: t('demo.settings.plugins.ext.installBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runInstall()
        },
      })
      installBtn.element.dataset.role = 'plugin-install-btn'

      const checkUpdatesBtn = Button({
        label: t('demo.settings.plugins.ext.checkUpdatesBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runCheckUpdates()
        },
      })
      checkUpdatesBtn.element.dataset.role = 'plugin-check-updates-btn'

      const updateAllBtn = Button({
        label: t('demo.settings.plugins.ext.updateAllBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runUpdateAll()
        },
      })
      updateAllBtn.element.dataset.role = 'plugin-update-all-btn'

      const restartBtn = Button({
        label: t('demo.settings.plugins.ext.restartBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runRestart()
        },
      })
      restartBtn.element.dataset.role = 'plugin-restart-btn'
      restartBtn.element.hidden = true

      const extSpacer = Spacer()
      const extToolbar = Toolbar({
        children: [
          installInput.element,
          installBtn.element,
          extSpacer.element,
          checkUpdatesBtn.element,
          updateAllBtn.element,
          restartBtn.element,
        ],
      })

      const extTableHost = doc.createElement('div')
      extTableHost.className = 'bio-scroll-x'
      extTableHost.hidden = true
      const extTable = doc.createElement('table')
      extTable.className = 'bio-table'
      extTable.dataset.role = 'user-plugins-table'
      const extThead = doc.createElement('thead')
      const extHeadRow = doc.createElement('tr')
      for (const key of ['plugin', 'version', 'status', 'actions']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.plugins.ext.col.${key}`)
        extHeadRow.append(th)
      }
      extThead.append(extHeadRow)
      const extTbody = doc.createElement('tbody')
      extTable.append(extThead, extTbody)
      extTableHost.append(extTable)

      const extStatus = StatusChip({ text: t('demo.settings.plugins.ext.ready'), tone: 'muted' })
      extStatus.element.dataset.role = 'user-plugins-status'
      const extStatusLine = doc.createElement('div')
      extStatusLine.className = 'bio-settings-statusline'
      extStatusLine.append(extStatus.element)

      extCard.body.append(dirHint, extToolbar.element, extTableHost, extStatusLine)

      const catalogCard = Card({
        title: t('demo.settings.plugins.catalog.title'),
        description: t('demo.settings.plugins.catalog.description'),
      })
      catalogCard.element.dataset.role = 'plugin-catalog-card'

      let catalogQuery = ''
      const catalogSearchInput = TextInput({
        value: '',
        placeholder: t('demo.settings.plugins.catalog.searchPlaceholder'),
        ariaLabel: t('demo.settings.plugins.catalog.searchPlaceholder'),
        onInput: (value) => {
          catalogQuery = value
          if (catalogLoaded) renderCatalog()
        },
      })
      catalogSearchInput.input.dataset.role = 'plugin-catalog-search'

      const catalogLoadBtn = Button({
        label: t('demo.settings.plugins.catalog.loadBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void loadCatalog(catalogLoaded)
        },
      })
      catalogLoadBtn.element.dataset.role = 'plugin-catalog-load-btn'

      const catalogSpacer = Spacer()
      const catalogToolbar = Toolbar({
        children: [catalogSearchInput.element, catalogSpacer.element, catalogLoadBtn.element],
      })

      const catalogTableHost = doc.createElement('div')
      catalogTableHost.className = 'bio-scroll-x'
      catalogTableHost.hidden = true
      const catalogTable = doc.createElement('table')
      catalogTable.className = 'bio-table'
      catalogTable.dataset.role = 'plugin-catalog-table'
      const catalogThead = doc.createElement('thead')
      const catalogHeadRow = doc.createElement('tr')
      for (const key of ['plugin', 'description', 'action']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.plugins.catalog.col.${key}`)
        catalogHeadRow.append(th)
      }
      catalogThead.append(catalogHeadRow)
      const catalogTbody = doc.createElement('tbody')
      catalogTable.append(catalogThead, catalogTbody)
      catalogTableHost.append(catalogTable)

      const catalogStatus = StatusChip({
        text: t('demo.settings.plugins.catalog.idle'),
        tone: 'muted',
      })
      catalogStatus.element.dataset.role = 'plugin-catalog-status'
      const catalogStatusLine = doc.createElement('div')
      catalogStatusLine.className = 'bio-settings-statusline'
      catalogStatusLine.append(catalogStatus.element)

      catalogCard.body.append(catalogToolbar.element, catalogTableHost, catalogStatusLine)
      container.append(card.element, extCard.element, catalogCard.element)

      /** 服务端返回的插件清单（含禁用项）；只在这里改，不自行推导 enabled。 */
      let entries = []
      /** 外部插件扫描错误清单（若有）。 */
      let userPluginErrors = []
      /** 最近一次 check-updates 返回的更新清单（按 id / packageName 匹配）。 */
      let checkedUpdates = []
      /** 按需拉取的官方插件目录条目。 */
      let catalogEntries = []
      let catalogLoaded = false
      let catalogLoading = false
      /** 当前表格里的 Switch 句柄（卸载/重绘时销毁，失败时回写 checked）。 */
      let switches = []
      /** 外部插件子表里的原语句柄（卸载/重绘时销毁）。 */
      let extRowHandles = []
      let extRowButtons = []
      /** 发现目录表格里的原语句柄（卸载/重绘时销毁）。 */
      let catalogRowHandles = []
      let catalogInstallButtons = []
      let restartRequired = false
      let busy = false
      let disposed = false

      const setStatus = (text, tone = 'muted') => status.update({ text, tone })
      const setExtStatus = (text, tone = 'muted') => extStatus.update({ text, tone })
      const setCatalogStatus = (text, tone = 'muted') => catalogStatus.update({ text, tone })

      const setBusy = (next) => {
        busy = next
        for (const handle of switches) handle.update({ disabled: next })
        retry.update({ disabled: next })
        installInput.update({ disabled: next })
        installBtn.update({ disabled: next })
        checkUpdatesBtn.update({ disabled: next })
        updateAllBtn.update({ disabled: next })
        restartBtn.update({ disabled: next })
        catalogLoadBtn.update({ disabled: next || catalogLoading })
        for (const item of extRowButtons) {
          item.handle.update({ disabled: next || item.locked })
        }
        for (const handle of catalogInstallButtons) {
          handle.update({ disabled: next })
        }
      }

      const clearRows = () => {
        for (const handle of switches) handle.destroy()
        switches = []
        tbody.textContent = ''
      }

      const clearUserPluginRows = () => {
        for (const handle of extRowHandles) handle.destroy()
        extRowHandles = []
        extRowButtons = []
        extTbody.textContent = ''
      }

      const clearCatalogRows = () => {
        for (const handle of catalogRowHandles) handle.destroy()
        catalogRowHandles = []
        catalogInstallButtons = []
        catalogTbody.textContent = ''
      }

      const renderCatalog = () => {
        clearCatalogRows()
        if (!catalogLoaded) {
          catalogTableHost.hidden = true
          return
        }
        const isEn = typeof getLocale === 'function' && String(getLocale()).toLowerCase().startsWith('en')
        const query = (catalogSearchInput.input?.value ?? catalogQuery ?? '').trim().toLowerCase()
        const installedById = new Map()
        for (const entry of entries) {
          installedById.set(entry.id, entry.source === 'user' ? 'user' : 'builtin')
        }

        const filtered = catalogEntries.filter((item) => {
          if (query === '') return true
          const haystack = [
            item.id,
            item.packageName,
            item.name,
            item.nameEn ?? '',
            item.description,
            item.descriptionEn ?? '',
            item.category ?? '',
            ...(Array.isArray(item.tags) ? item.tags : []),
          ]
            .join(' ')
            .toLowerCase()
          return haystack.includes(query)
        })

        catalogTableHost.hidden = false
        if (filtered.length === 0) {
          const row = doc.createElement('tr')
          const cell = doc.createElement('td')
          cell.colSpan = 3
          cell.textContent = t('demo.settings.plugins.catalog.emptyMatch')
          row.append(cell)
          catalogTbody.append(row)
          return
        }

        for (const item of filtered) {
          const row = doc.createElement('tr')
          row.dataset.catalogPluginId = item.id

          const nameCell = doc.createElement('td')
          const titleLine = doc.createElement('div')
          titleLine.textContent = isEn && item.nameEn ? item.nameEn : item.name
          const metaLine = doc.createElement('div')
          metaLine.className = 'bio-muted'
          metaLine.textContent = item.official
            ? `${item.packageName} · ${t('demo.settings.plugins.catalog.official')}`
            : item.packageName
          nameCell.append(titleLine, metaLine)

          const descCell = doc.createElement('td')
          descCell.textContent = isEn && item.descriptionEn ? item.descriptionEn : item.description

          const actionCell = doc.createElement('td')
          const localSource =
            installedById.get(item.id) ??
            (item.installed === true
              ? item.installedSource === 'builtin'
                ? 'builtin'
                : 'user'
              : null)
          if (localSource !== null) {
            const chip = StatusChip({
              text:
                localSource === 'builtin'
                  ? t('demo.settings.plugins.catalog.installedBuiltin')
                  : t('demo.settings.plugins.catalog.installedUser'),
              tone: 'ok',
            })
            catalogRowHandles.push(chip)
            actionCell.append(chip.element)
          } else if (item.status === 'coming-soon') {
            const chip = StatusChip({
              text: t('demo.settings.plugins.catalog.comingSoon'),
              tone: 'muted',
            })
            catalogRowHandles.push(chip)
            actionCell.append(chip.element)
          } else {
            const btn = Button({
              label: t('demo.settings.plugins.catalog.installBtn'),
              variant: 'primary',
              size: 'sm',
              disabled: busy,
              onClick: () => {
                void runInstall(item.packageName)
              },
            })
            btn.element.dataset.action = 'install-catalog-plugin'
            btn.element.dataset.packageName = item.packageName
            catalogRowHandles.push(btn)
            catalogInstallButtons.push(btn)
            actionCell.append(btn.element)
          }

          row.append(nameCell, descCell, actionCell)
          catalogTbody.append(row)
        }
      }

      const loadCatalog = async (forceRefresh = false) => {
        if (disposed || catalogLoading) return
        catalogLoading = true
        catalogLoadBtn.update({ disabled: true })
        setCatalogStatus(t('demo.settings.plugins.catalog.loading'), 'muted')
        try {
          const endpoint = forceRefresh ? '/api/plugins/catalog?refresh=1' : '/api/plugins/catalog'
          const response = await fetch(endpoint)
          const payload = await response.json().catch(() => null)
          if (disposed) return
          if (!response.ok || payload?.ok === false) {
            setCatalogStatus(
              payload?.message ??
                t('demo.settings.plugins.failed', {
                  message: extractErrorMessage(payload, response.status),
                }),
              payload?.offline === true ? 'warn' : 'error',
            )
            return
          }
          catalogEntries = Array.isArray(payload?.plugins) ? payload.plugins : []
          catalogLoaded = true
          catalogLoadBtn.update({ label: t('demo.settings.plugins.catalog.refreshBtn') })
          renderCatalog()
          if (payload?.stale === true) {
            setCatalogStatus(
              t('demo.settings.plugins.catalog.loadedStale', { count: catalogEntries.length }),
              'warn',
            )
          } else {
            setCatalogStatus(
              t('demo.settings.plugins.catalog.loaded', { count: catalogEntries.length }),
              'ok',
            )
          }
        } catch (error) {
          if (!disposed) {
            setCatalogStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          catalogLoading = false
          if (!disposed) catalogLoadBtn.update({ disabled: busy })
        }
      }

      const findSwitch = (id) =>
        switches.find((handle) => handle.element.dataset.pluginId === id)

      const findUpdateFor = (item) => {
        for (const candidate of checkedUpdates) {
          if (item.id && candidate.id && candidate.id === item.id) return candidate
          if (item.packageName && candidate.packageName && candidate.packageName === item.packageName) {
            return candidate
          }
          if (item.id && candidate.packageName && candidate.packageName === item.id) return candidate
        }
        return null
      }

      /** 组装外部插件子表行（兼容正常用户插件、check-updates 结果与扫描错误）。 */
      const buildUserPluginRows = () => {
        const rows = []
        const matchedUpdates = new Set()
        for (const entry of entries) {
          if (entry.source !== 'user') continue
          const updateInfo = findUpdateFor(entry)
          if (updateInfo !== null) matchedUpdates.add(updateInfo)
          const pluginSource = entry.pluginSource ?? updateInfo?.source ?? null
          rows.push({
            key: entry.id,
            target: entry.id || entry.packageName,
            name: entry.name || entry.id,
            id: entry.id,
            packageName: entry.packageName ?? updateInfo?.packageName ?? null,
            version: entry.version ?? updateInfo?.currentVersion ?? null,
            enabled: entry.enabled !== false,
            pluginSource,
            updateInfo,
            isError: false,
            errorReason: null,
            canUpdate: pluginSource !== 'user-dropin',
          })
        }
        for (const err of userPluginErrors) {
          const fallbackName = err.id || basenameOf(err.location)
          const updateInfo = findUpdateFor({ id: err.id, packageName: err.packageName })
          if (updateInfo !== null) matchedUpdates.add(updateInfo)
          rows.push({
            key: err.id || fallbackName,
            target: err.id || err.packageName || fallbackName,
            name: fallbackName,
            id: err.id ?? null,
            packageName: err.packageName ?? null,
            version: updateInfo?.currentVersion ?? null,
            enabled: false,
            pluginSource: null,
            updateInfo,
            isError: true,
            errorReason: err.reason ?? err.message ?? t('demo.settings.plugins.ext.statusError'),
            canUpdate: Boolean(err.packageName),
          })
        }
        for (const updateInfo of checkedUpdates) {
          if (matchedUpdates.has(updateInfo)) continue
          const key = updateInfo.id || updateInfo.packageName || updateInfo.name || 'unknown'
          const pluginSource = updateInfo.source ?? null
          rows.push({
            key,
            target: updateInfo.id || updateInfo.packageName || key,
            name: updateInfo.name || updateInfo.id || updateInfo.packageName || key,
            id: updateInfo.id ?? null,
            packageName: updateInfo.packageName ?? null,
            version: updateInfo.currentVersion ?? null,
            enabled: true,
            pluginSource,
            updateInfo,
            isError: false,
            errorReason: null,
            canUpdate: pluginSource !== 'user-dropin',
          })
        }
        return rows
      }

      /** 重画外部用户插件子表；无外部项、无检查结果且无扫描异常时隐藏。 */
      const renderUserPlugins = () => {
        clearUserPluginRows()
        const rows = buildUserPluginRows()
        extTableHost.hidden = rows.length === 0
        if (rows.length === 0) return

        for (const item of rows) {
          const row = doc.createElement('tr')
          row.dataset.pluginId = item.key

          const pluginCell = doc.createElement('td')
          pluginCell.textContent = item.name
          if (item.id || item.packageName) {
            const meta = doc.createElement('div')
            meta.className = 'bio-muted'
            const code = doc.createElement('code')
            code.className = 'bio-code'
            code.textContent = item.id ?? item.packageName
            meta.append(code)
            if (item.packageName && item.id && item.packageName !== item.id) {
              const pkgSpan = doc.createElement('span')
              pkgSpan.textContent = ` · ${item.packageName}`
              meta.append(pkgSpan)
            }
            pluginCell.append(meta)
          }

          const versionCell = doc.createElement('td')
          const currentVerText = item.version
            ? `v${String(item.version).replace(/^v/, '')}`
            : item.pluginSource === 'user-dropin'
              ? t('demo.settings.plugins.ext.localDropin')
              : t('demo.settings.plugins.none')
          versionCell.textContent = currentVerText
          const hasAvailableUpdate =
            item.updateInfo?.hasUpdate === true &&
            typeof item.updateInfo?.latestVersion === 'string' &&
            item.updateInfo.latestVersion !== ''
          if (hasAvailableUpdate) {
            const badge = doc.createElement('div')
            badge.className = 'bio-muted'
            badge.textContent = t('demo.settings.plugins.ext.updateAvailable', {
              latest: String(item.updateInfo.latestVersion).replace(/^v/, ''),
            })
            versionCell.append(badge)
          }

          const stateCell = doc.createElement('td')
          let chipProps
          if (item.isError) {
            chipProps = { text: t('demo.settings.plugins.ext.statusError'), tone: 'error' }
          } else if (item.updateInfo?.error) {
            chipProps = {
              text: String(item.updateInfo.error),
              tone: 'error',
              title: String(item.updateInfo.error),
            }
          } else if (!item.enabled) {
            chipProps = { text: t('demo.settings.plugins.ext.statusDisabled'), tone: 'muted' }
          } else if (hasAvailableUpdate) {
            chipProps = {
              text: t('demo.settings.plugins.ext.updateAvailable', {
                latest: String(item.updateInfo.latestVersion).replace(/^v/, ''),
              }),
              tone: 'info',
            }
          } else if (
            item.pluginSource !== 'user-dropin' &&
            item.updateInfo &&
            item.updateInfo.hasUpdate === false
          ) {
            chipProps = { text: t('demo.settings.plugins.ext.upToDate'), tone: 'ok' }
          } else {
            chipProps = { text: t('demo.settings.plugins.ext.statusOk'), tone: 'ok' }
          }
          const stateChip = StatusChip(chipProps)
          extRowHandles.push(stateChip)
          stateCell.append(stateChip.element)
          if (item.errorReason) {
            const detail = doc.createElement('div')
            detail.className = 'bio-muted'
            detail.textContent = item.errorReason
            stateCell.append(detail)
          }

          const actionCell = doc.createElement('td')
          const updateLocked = !item.canUpdate
          const updateRowBtn = Button({
            label: t('demo.settings.plugins.ext.updateRowBtn'),
            variant: 'secondary',
            size: 'sm',
            disabled: busy || updateLocked,
            onClick: () => {
              void runUpdateOne(item)
            },
          })
          updateRowBtn.element.dataset.action = 'update-user-plugin'
          updateRowBtn.element.dataset.pluginId = item.key

          const removeRowBtn = Button({
            label: t('demo.settings.plugins.ext.removeRowBtn'),
            variant: 'danger',
            size: 'sm',
            disabled: busy,
            onClick: () => {
              void runRemoveOne(item)
            },
          })
          removeRowBtn.element.dataset.action = 'remove-user-plugin'
          removeRowBtn.element.dataset.pluginId = item.key

          const rowToolbar = Toolbar({
            children: [updateRowBtn.element, removeRowBtn.element],
          })
          extRowHandles.push(updateRowBtn, removeRowBtn, rowToolbar)
          extRowButtons.push(
            { handle: updateRowBtn, locked: updateLocked },
            { handle: removeRowBtn, locked: false },
          )
          actionCell.append(rowToolbar.element)

          row.append(pluginCell, versionCell, stateCell, actionCell)
          extTbody.append(row)
        }
      }

      /** 按当前 `entries` 重画表格（每次都是服务端最新状态）。 */
      const renderRows = () => {
        clearRows()
        if (entries.length === 0) {
          const row = doc.createElement('tr')
          const cell = doc.createElement('td')
          cell.colSpan = 5
          cell.textContent = t('demo.settings.plugins.empty')
          row.append(cell)
          tbody.append(row)
          return
        }
        for (const entry of entries) {
          const row = doc.createElement('tr')
          row.dataset.pluginId = entry.id
          row.dataset.enabled = entry.enabled === true ? 'true' : 'false'

          const nameCell = doc.createElement('td')
          nameCell.textContent = entry.name
          if (entry.note) {
            const note = doc.createElement('div')
            note.className = 'bio-muted'
            note.textContent = entry.note
            nameCell.append(note)
          }

          const idCell = doc.createElement('td')
          const code = doc.createElement('code')
          code.className = 'bio-code'
          code.textContent = entry.id
          idCell.append(code)

          const typeCell = doc.createElement('td')
          typeCell.textContent = pluginTypeLabel(entry)

          const requiresCell = doc.createElement('td')
          const requires = Array.isArray(entry.requires) ? entry.requires : []
          requiresCell.textContent =
            requires.length === 0 ? t('demo.settings.plugins.none') : requires.join(', ')

          const switchCell = doc.createElement('td')
          const handle = Switch({
            checked: entry.enabled === true,
            label: '',
            ariaLabel: t('demo.settings.plugins.toggle-aria', {
              action: entry.enabled
                ? t('demo.settings.plugins.disable')
                : t('demo.settings.plugins.enable'),
              name: entry.name,
            }),
            onChange: (checked) => {
              void toggle(entry, checked)
            },
          })
          handle.element.dataset.role = 'plugin-toggle'
          handle.element.dataset.pluginId = entry.id
          handle.element.disabled = busy
          switches.push(handle)
          switchCell.append(handle.element)

          row.append(nameCell, idCell, typeCell, requiresCell, switchCell)
          tbody.append(row)
        }
      }

      /** 读一次服务端清单（切分区/重试都走这里）。 */
      const refresh = async ({ syncExtStatus = true } = {}) => {
        if (disposed || busy) return
        setBusy(true)
        setStatus(t('demo.settings.plugins.loading'))
        clearRows()
        try {
          const response = await fetch('/api/plugins')
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (disposed) return
          if (!response.ok || payload?.ok !== true) {
            const message = extractErrorMessage(payload, response.status)
            setStatus(
              response.status === 503
                ? t('demo.settings.plugins.unavailable')
                : t('demo.settings.plugins.failed', { message }),
              'error',
            )
            retry.element.hidden = false
            return
          }
          entries = Array.isArray(payload.plugins) ? payload.plugins : []
          userPluginErrors = Array.isArray(payload.userPluginErrors) ? payload.userPluginErrors : []
          const pluginsDir = typeof payload.userPluginsDir === 'string' ? payload.userPluginsDir.trim() : ''
          if (pluginsDir !== '') {
            dirHint.textContent = t('demo.settings.plugins.ext.dirHint', { dir: pluginsDir })
            dirHint.hidden = false
          } else {
            dirHint.hidden = true
          }
          renderRows()
          renderUserPlugins()
          if (catalogLoaded) renderCatalog()
          retry.element.hidden = true
          const warnings = Array.isArray(payload.warnings)
            ? payload.warnings.filter((item) => typeof item === 'string' && item !== '')
            : []
          if (warnings.length > 0) {
            // 读文件/规范化阶段的告警：原样显示，不在这里改写。
            setStatus(warnings.join('；'), 'warn')
          } else {
            setStatus(t('demo.settings.plugins.ready', { count: entries.length }), 'muted')
          }
          if (syncExtStatus && !restartRequired) {
            const userCount = entries.filter((item) => item.source === 'user').length
            const errorCount = userPluginErrors.length
            if (errorCount > 0) {
              setExtStatus(
                t('demo.settings.plugins.ext.loadedWithErrors', {
                  count: userCount,
                  errors: errorCount,
                }),
                'warn',
              )
            } else if (userCount > 0) {
              setExtStatus(t('demo.settings.plugins.ext.loaded', { count: userCount }), 'ok')
            } else {
              setExtStatus(t('demo.settings.plugins.ext.ready'), 'muted')
            }
          }
        } catch (error) {
          if (disposed) return
          setStatus(
            t('demo.settings.plugins.network', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
          retry.element.hidden = false
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      /**
       * 提交一次开关。
       *
       * Switch 自己已经翻转了视觉状态；确认取消 / 任何失败都要回写原值，
       * 否则界面会显示"已禁用"而服务端其实没变。
       */
      const toggle = async (entry, nextEnabled) => {
        if (disposed || busy) return
        const revert = () => {
          findSwitch(entry.id)?.update({ checked: entry.enabled === true })
        }
        const cascade = nextEnabled ? [] : pluginCascadeFromList(entries, entry.id)
        const cascadeText =
          cascade.length === 0
            ? ''
            : t('demo.settings.plugins.cascade', {
                list: cascade.map((item) => `${item.name}（${item.id}）`).join('、'),
              })
        const message = nextEnabled
          ? t('demo.settings.plugins.confirm-enable', {
              name: entry.name,
              id: entry.id,
            })
          : t('demo.settings.plugins.confirm-disable', {
              name: entry.name,
              id: entry.id,
              cascade: cascadeText,
            })

        // P155：确认走统一消息对话框（深色主题、致命操作红色主操作），
        // 不再用浏览器原生 confirm。
        // 确认能力由设置分区上下文注入（bio-ui 统一消息对话框，P155）。
        const confirmed = await context.ui.confirm({
          title: nextEnabled
            ? t('demo.settings.plugins.confirm-enable-title')
            : t('demo.settings.plugins.confirm-disable-title'),
          message,
          ...(cascade.length === 0
            ? {}
            : { detail: t('demo.settings.plugins.confirm-cascade-detail') }),
          confirmLabel: nextEnabled
            ? t('demo.settings.plugins.confirm-enable-label')
            : t('demo.settings.plugins.confirm-disable-label'),
          cancelLabel: t('demo.settings.plugins.confirm-cancel'),
          tone: nextEnabled ? 'default' : 'danger',
        })
        if (!confirmed) {
          setStatus(t('demo.settings.plugins.cancelled'), 'muted')
          revert()
          return
        }

        setBusy(true)
        setStatus(t('demo.settings.plugins.applying'))
        try {
          const response = await fetch('/api/plugins/toggle', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            // confirm:true 表示"客户端已经问过用户"；服务端不再二次确认。
            body: JSON.stringify({ id: entry.id, enabled: nextEnabled, confirm: true }),
          })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (disposed) return
          if (!response.ok) {
            const message =
              typeof payload?.error?.message === 'string' && payload.error.message !== ''
                ? payload.error.message
                : `HTTP ${response.status}`
            // 409（依赖/最后一个/需要确认）与 500（回滚/持久化）都原样透出。
            setStatus(t('demo.settings.plugins.failed', { message }), 'error')
            revert()
            return
          }
          if (payload?.reload === true) {
            setStatus(t('demo.settings.plugins.reloading'), 'ok')
            // 整页重载：新页面只按新的 clientModules 装配。旧插件实例/旧界面
            // 由浏览器整页卸载丢弃——这就是不做"原地热插拔"的产品保证。
            globalThis.location?.replace?.('/')
            return
          }
          // 幂等：服务端说状态本来就是这样，不重载，重新拉一次以对齐表格。
          setStatus(t('demo.settings.plugins.unchanged'), 'muted')
          // 必须先解除 busy：refresh 自己会拒绝在 busy 时重入（防止并发请求）。
          setBusy(false)
          void refresh()
        } catch (error) {
          if (disposed) return
          setStatus(
            t('demo.settings.plugins.network', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
          revert()
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      /** 统一处理外部插件安装/更新/卸载（复用公共 helper）。 */
      const postExternalPluginAction = ({ url, body, successText, restartText }) =>
        postManagedPackageAction({
          url,
          body,
          successText,
          restartText,
          isDisposed: () => disposed,
          confirmFn: context.ui?.confirm,
          setStatus: setExtStatus,
          onRestartRequired: () => {
            restartRequired = true
            restartBtn.element.hidden = false
          },
        })

      const runInstall = async (overrideTarget) => {
        if (disposed || busy) return
        const target = (
          typeof overrideTarget === 'string'
            ? overrideTarget
            : (installInput.input?.value ?? installTarget ?? '')
        ).trim()
        if (target === '') {
          setExtStatus(t('demo.settings.plugins.ext.emptyTarget'), 'warn')
          return
        }
        setBusy(true)
        setExtStatus(t('demo.settings.plugins.ext.installing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postExternalPluginAction({
            url: '/api/plugins/install',
            body: { target },
            successText: t('demo.settings.plugins.ext.installed'),
            restartText: t('demo.settings.plugins.ext.installedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            if (typeof overrideTarget !== 'string') {
              installTarget = ''
              installInput.update({ value: '' })
            }
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setExtStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncExtStatus: false })
        }
      }

      const runCheckUpdates = async () => {
        if (disposed || busy) return
        setBusy(true)
        setExtStatus(t('demo.settings.plugins.ext.checkingUpdates'), 'muted')
        try {
          const response = await fetch('/api/plugins/check-updates', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const payload = await response.json().catch(() => null)
          if (disposed) return
          if (!response.ok || payload?.ok === false) {
            setExtStatus(
              t('demo.settings.plugins.failed', {
                message: extractErrorMessage(payload, response.status),
              }),
              'error',
            )
            return
          }
          const list = Array.isArray(payload?.updates)
            ? payload.updates
            : Array.isArray(payload?.plugins)
              ? payload.plugins
              : Array.isArray(payload?.results)
                ? payload.results
                : []
          checkedUpdates = list
          if (Array.isArray(payload?.errors)) {
            userPluginErrors = payload.errors
          }
          renderUserPlugins()
          const updatableCount = list.filter((item) => item?.hasUpdate === true).length
          const errorItem = list.find((item) => typeof item?.error === 'string' && item.error !== '')
          if (updatableCount > 0) {
            setExtStatus(
              t('demo.settings.plugins.ext.updatesFound', { count: updatableCount }),
              'ok',
            )
          } else if (errorItem) {
            setExtStatus(
              t('demo.settings.plugins.failed', { message: errorItem.error }),
              'error',
            )
          } else {
            setExtStatus(t('demo.settings.plugins.ext.noUpdates'), 'ok')
          }
        } catch (error) {
          if (!disposed) {
            setExtStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const confirmExtAction = async (options) => {
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn !== 'function') {
          setExtStatus(t('demo.settings.plugins.no-confirm'), 'error')
          return false
        }
        return confirmFn(options)
      }

      const runUpdateAll = async () => {
        if (disposed || busy) return
        const confirmed = await confirmExtAction({
          title: t('demo.settings.plugins.ext.confirmUpdateAllTitle'),
          message: t('demo.settings.plugins.ext.confirmUpdateAll'),
          confirmLabel: t('demo.settings.plugins.ext.confirmUpdateOk'),
          cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
        })
        if (!confirmed || disposed) return

        setBusy(true)
        setExtStatus(t('demo.settings.plugins.ext.updating'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postExternalPluginAction({
            url: '/api/plugins/update',
            body: { confirm: true },
            successText: t('demo.settings.plugins.ext.updated'),
            restartText: t('demo.settings.plugins.ext.updatedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedUpdates = []
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setExtStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncExtStatus: false })
        }
      }

      const runUpdateOne = async (item) => {
        if (disposed || busy) return
        const confirmed = await confirmExtAction({
          title: t('demo.settings.plugins.ext.confirmUpdateTitle'),
          message: t('demo.settings.plugins.ext.confirmUpdateOne', { name: item.name }),
          confirmLabel: t('demo.settings.plugins.ext.confirmUpdateOk'),
          cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
        })
        if (!confirmed || disposed) return

        setBusy(true)
        setExtStatus(t('demo.settings.plugins.ext.updating'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postExternalPluginAction({
            url: '/api/plugins/update',
            body: { id: item.target, confirm: true },
            successText: t('demo.settings.plugins.ext.updated'),
            restartText: t('demo.settings.plugins.ext.updatedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedUpdates = checkedUpdates.filter(
              (candidate) =>
                candidate.id !== item.id &&
                candidate.packageName !== item.packageName &&
                candidate.id !== item.target &&
                candidate.packageName !== item.target,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setExtStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncExtStatus: false })
        }
      }

      const runRemoveOne = async (item) => {
        if (disposed || busy) return
        const confirmed = await confirmExtAction({
          title: t('demo.settings.plugins.ext.confirmRemoveTitle'),
          message: t('demo.settings.plugins.ext.confirmRemove', {
            name: item.name,
            id: item.id ?? item.target,
          }),
          confirmLabel: t('demo.settings.plugins.ext.confirmRemoveOk'),
          cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
          tone: 'danger',
        })
        if (!confirmed || disposed) return

        setBusy(true)
        setExtStatus(t('demo.settings.plugins.ext.removing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postExternalPluginAction({
            url: '/api/plugins/remove',
            body: { id: item.target, confirm: true },
            successText: t('demo.settings.plugins.ext.removed'),
            restartText: t('demo.settings.plugins.ext.removedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedUpdates = checkedUpdates.filter(
              (candidate) =>
                candidate.id !== item.id &&
                candidate.packageName !== item.packageName &&
                candidate.id !== item.target &&
                candidate.packageName !== item.target,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setExtStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncExtStatus: false })
        }
      }

      const runRestart = async () => {
        if (disposed || busy) return
        setBusy(true)
        await restartServerAndReload({
          isDisposed: () => disposed,
          onRestarting: () => setExtStatus(t('demo.settings.updates.restarting'), 'muted'),
          onReconnected: () => setExtStatus(t('demo.settings.updates.reconnected'), 'ok'),
          onTimeout: () => {
            setBusy(false)
            setExtStatus(t('demo.settings.updates.restartTimeout'), 'warn')
          },
        })
      }

      void refresh()

      return () => {
        disposed = true
        clearRows()
        clearUserPluginRows()
        clearCatalogRows()
        retry.destroy()
        status.destroy()
        installInput.destroy()
        installBtn.destroy()
        checkUpdatesBtn.destroy()
        updateAllBtn.destroy()
        restartBtn.destroy()
        extSpacer.destroy()
        extToolbar.destroy()
        extStatus.destroy()
        catalogSearchInput.destroy()
        catalogLoadBtn.destroy()
        catalogSpacer.destroy()
        catalogToolbar.destroy()
        catalogStatus.destroy()
        statusLine.remove()
        tableHost.remove()
        dirHint.remove()
        extTableHost.remove()
        extStatusLine.remove()
        catalogTableHost.remove()
        catalogStatusLine.remove()
        card.destroy()
        extCard.destroy()
        catalogCard.destroy()
      }
    },
  }
}

/**
 * 专业套件管理分区（ADR-0071 M4）：
 * 展示内置/已安装专业套件、工作台切换与官方套件商店（按需拉取，离线友好）。
 */
export function createSuiteManagerSection() {
  return {
    id: 'bio.suites.manage',
    title: t('demo.settings.suites.title'),
    description: t('demo.settings.suites.description'),
    order: 85,
    group: 'plugins',
    icon: '⊞',
    render(container, context) {
      const { Button, Card, Spacer, StatusChip, TextInput, Toolbar } = context.ui
      const doc = container.ownerDocument ?? globalThis.document

      const suiteCard = Card({
        title: t('demo.settings.suites.title'),
        description: t('demo.settings.suites.description'),
      })
      suiteCard.element.dataset.role = 'suites-card'

      const dirHint = doc.createElement('p')
      dirHint.className = 'bio-muted'
      dirHint.dataset.role = 'suites-dir-hint'
      dirHint.hidden = true

      let installTarget = ''
      const installInput = TextInput({
        value: '',
        placeholder: t('demo.settings.suites.installPlaceholder'),
        ariaLabel: t('demo.settings.suites.installAria'),
        onInput: (value) => {
          installTarget = value
        },
      })
      installInput.input.dataset.role = 'suite-install-input'

      const installBtn = Button({
        label: t('demo.settings.suites.installBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runInstall()
        },
      })
      installBtn.element.dataset.role = 'suite-install-btn'

      const checkUpdatesBtn = Button({
        label: t('demo.settings.suites.checkUpdatesBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runCheckUpdates()
        },
      })
      checkUpdatesBtn.element.dataset.role = 'suite-check-updates-btn'

      const updateAllBtn = Button({
        label: t('demo.settings.suites.updateAllBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runUpdateAll()
        },
      })
      updateAllBtn.element.dataset.role = 'suite-update-all-btn'

      const restartBtn = Button({
        label: t('demo.settings.suites.restartBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runRestart()
        },
      })
      restartBtn.element.dataset.role = 'suite-restart-btn'
      restartBtn.element.hidden = true

      const suiteSpacer = Spacer()
      const suiteToolbar = Toolbar({
        children: [
          installInput.element,
          installBtn.element,
          suiteSpacer.element,
          checkUpdatesBtn.element,
          updateAllBtn.element,
          restartBtn.element,
        ],
      })

      const tableHost = doc.createElement('div')
      tableHost.className = 'bio-scroll-x'
      const table = doc.createElement('table')
      table.className = 'bio-table'
      table.dataset.role = 'suites-table'
      const thead = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const col of ['suite', 'source', 'status', 'actions']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.suites.col.${col}`)
        headRow.append(th)
      }
      thead.append(headRow)
      const tbody = doc.createElement('tbody')
      table.append(thead, tbody)
      tableHost.append(table)

      const status = StatusChip({ text: t('demo.settings.suites.loading'), tone: 'muted' })
      status.element.dataset.role = 'suites-status'
      const statusLine = doc.createElement('div')
      statusLine.className = 'bio-settings-statusline'
      statusLine.append(status.element)

      suiteCard.body.append(dirHint, suiteToolbar.element, tableHost, statusLine)

      const catalogCard = Card({
        title: t('demo.settings.suites.catalog.title'),
        description: t('demo.settings.suites.catalog.description'),
      })
      catalogCard.element.dataset.role = 'suite-catalog-card'

      let catalogQuery = ''
      const catalogSearchInput = TextInput({
        value: '',
        placeholder: t('demo.settings.suites.catalog.searchPlaceholder'),
        ariaLabel: t('demo.settings.suites.catalog.searchPlaceholder'),
        onInput: (value) => {
          catalogQuery = value
          if (catalogLoaded) renderCatalog()
        },
      })
      catalogSearchInput.input.dataset.role = 'suite-catalog-search'

      const catalogLoadBtn = Button({
        label: t('demo.settings.suites.catalog.loadBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void loadCatalog(catalogLoaded)
        },
      })
      catalogLoadBtn.element.dataset.role = 'suite-catalog-load-btn'

      const catalogSpacer = Spacer()
      const catalogToolbar = Toolbar({
        children: [catalogSearchInput.element, catalogSpacer.element, catalogLoadBtn.element],
      })

      const catalogTableHost = doc.createElement('div')
      catalogTableHost.className = 'bio-scroll-x'
      catalogTableHost.hidden = true
      const catalogTable = doc.createElement('table')
      catalogTable.className = 'bio-table'
      catalogTable.dataset.role = 'suite-catalog-table'
      const catalogThead = doc.createElement('thead')
      const catalogHeadRow = doc.createElement('tr')
      for (const col of ['suite', 'description', 'action']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.suites.catalog.col.${col}`)
        catalogHeadRow.append(th)
      }
      catalogThead.append(catalogHeadRow)
      const catalogTbody = doc.createElement('tbody')
      catalogTable.append(catalogThead, catalogTbody)
      catalogTableHost.append(catalogTable)

      const catalogStatus = StatusChip({
        text: t('demo.settings.suites.catalog.idle'),
        tone: 'muted',
      })
      catalogStatus.element.dataset.role = 'suite-catalog-status'
      const catalogStatusLine = doc.createElement('div')
      catalogStatusLine.className = 'bio-settings-statusline'
      catalogStatusLine.append(catalogStatus.element)

      catalogCard.body.append(catalogToolbar.element, catalogTableHost, catalogStatusLine)
      container.append(suiteCard.element, catalogCard.element)

      let builtInProfiles = []
      let installedSuites = []
      let availableProfiles = []
      let suiteErrors = []
      let checkedUpdates = []
      let activeProfileId = null
      let catalogEntries = []
      let catalogLoaded = false
      let catalogLoading = false
      let rowHandles = []
      let rowActionButtons = []
      let catalogRowHandles = []
      let catalogActionButtons = []
      let busy = false
      let disposed = false

      const setStatus = (text, tone = 'muted') => status.update({ text, tone })
      const setCatalogStatus = (text, tone = 'muted') => catalogStatus.update({ text, tone })

      const setBusy = (next) => {
        busy = next
        installInput.update({ disabled: next })
        installBtn.update({ disabled: next })
        checkUpdatesBtn.update({ disabled: next })
        updateAllBtn.update({ disabled: next })
        restartBtn.update({ disabled: next })
        catalogLoadBtn.update({ disabled: next || catalogLoading })
        for (const handle of rowActionButtons) handle.update({ disabled: next })
        for (const handle of catalogActionButtons) handle.update({ disabled: next })
      }

      const clearSuiteRows = () => {
        for (const handle of rowHandles) handle.destroy()
        rowHandles = []
        rowActionButtons = []
        tbody.textContent = ''
      }

      const clearCatalogRows = () => {
        for (const handle of catalogRowHandles) handle.destroy()
        catalogRowHandles = []
        catalogActionButtons = []
        catalogTbody.textContent = ''
      }

      const confirmSuiteAction = async (options) => {
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn !== 'function') {
          setStatus(t('demo.settings.plugins.no-confirm'), 'error')
          return false
        }
        return confirmFn(options)
      }

      const findUpdateFor = (item) => {
        for (const candidate of checkedUpdates) {
          if (item.id && candidate.id && candidate.id === item.id) return candidate
          if (item.packageName && candidate.packageName && candidate.packageName === item.packageName) {
            return candidate
          }
        }
        return null
      }

      const runSwitch = async (targetProfile) => {
        if (disposed || busy) return
        const confirmed = await confirmSuiteAction({
          title: t('demo.settings.suites.confirmSwitchTitle'),
          message: t('demo.settings.suites.confirmSwitch', {
            name: targetProfile.name || targetProfile.id,
            id: targetProfile.id,
          }),
          confirmLabel: t('demo.settings.suites.confirmSwitchOk'),
          cancelLabel: t('demo.settings.plugins.confirm-cancel'),
        })
        if (!confirmed || disposed) return

        setBusy(true)
        setStatus(
          t('demo.settings.suites.switching', { name: targetProfile.name || targetProfile.id }),
          'muted',
        )
        try {
          const outcome = await postManagedPackageAction({
            url: '/api/profile/switch',
            body: { profileId: targetProfile.id, confirm: true },
            successText: t('demo.settings.plugins.reloading'),
            restartText: t('demo.settings.plugins.reloading'),
            isDisposed: () => disposed,
            confirmFn: context.ui?.confirm,
            setStatus,
          })
          if (outcome.ok && outcome.reload !== true && !disposed) {
            setStatus(t('demo.settings.plugins.reloading'), 'ok')
            globalThis.location?.replace?.('/')
          }
        } catch (error) {
          if (!disposed) {
            setStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const renderSuites = () => {
        clearSuiteRows()
        const installedById = new Map()
        for (const suite of installedSuites) {
          installedById.set(suite.id, suite)
        }
        const availableSet = new Set(availableProfiles.map((p) => p.id))
        const rows = []
        const seenIds = new Set()

        for (const suite of installedSuites) {
          seenIds.add(suite.id)
          rows.push({
            id: suite.id,
            name: suite.name || suite.id,
            description: suite.description ?? '',
            kind: suite.kind || 'base',
            extendsTarget: suite.extends ?? null,
            source: suite.source || 'user-package',
            packageName: suite.packageName ?? OFFICIAL_SUITE_PACKAGE_BY_ID[suite.id] ?? null,
            version: suite.version ?? null,
            installed: true,
            active: activeProfileId === suite.id,
            canSwitch: (suite.kind || 'base') === 'base' && availableSet.has(suite.id),
            isError: false,
            errorReason: null,
            updateInfo: findUpdateFor(suite),
          })
        }

        for (const builtIn of builtInProfiles) {
          if (seenIds.has(builtIn.id)) continue
          seenIds.add(builtIn.id)
          const isInstalled = builtIn.installed !== false && availableSet.has(builtIn.id)
          rows.push({
            id: builtIn.id,
            name: builtIn.name || builtIn.id,
            description: builtIn.description ?? '',
            kind: 'base',
            extendsTarget: null,
            source: 'built-in',
            packageName: OFFICIAL_SUITE_PACKAGE_BY_ID[builtIn.id] ?? null,
            version: null,
            installed: isInstalled,
            active: activeProfileId === builtIn.id,
            canSwitch: isInstalled && activeProfileId !== builtIn.id,
            isError: false,
            errorReason: null,
            updateInfo: null,
          })
        }

        for (const err of suiteErrors) {
          rows.push({
            id: err.id || basenameOf(err.location),
            name: err.id || basenameOf(err.location),
            description: err.reason || '',
            kind: 'base',
            extendsTarget: null,
            source: 'error',
            packageName: null,
            version: null,
            installed: false,
            active: false,
            canSwitch: false,
            isError: true,
            errorReason: err.reason || '',
            updateInfo: null,
          })
        }

        for (const item of rows) {
          const tr = doc.createElement('tr')
          tr.dataset.suiteId = item.id

          const nameCell = doc.createElement('td')
          const title = doc.createElement('div')
          title.textContent = item.name
          const meta = doc.createElement('div')
          meta.className = 'bio-muted'
          meta.textContent = item.packageName ? `${item.id} · ${item.packageName}` : item.id
          nameCell.append(title, meta)

          const sourceCell = doc.createElement('td')
          if (item.source === 'built-in') {
            sourceCell.textContent = t('demo.settings.suites.sourceBuiltin')
          } else if (item.source === 'user-dropin') {
            sourceCell.textContent = item.version
              ? `${t('demo.settings.suites.sourceDropin')} · v${item.version}`
              : t('demo.settings.suites.sourceDropin')
          } else if (item.isError) {
            sourceCell.textContent = t('demo.settings.suites.statusError')
          } else {
            const parts = [t('demo.settings.suites.sourceNpm')]
            if (item.version) parts.push(`v${item.version}`)
            if (item.updateInfo?.hasUpdate && item.updateInfo?.latestVersion) {
              parts.push(
                t('demo.settings.plugins.ext.updateAvailable', {
                  latest: item.updateInfo.latestVersion,
                }),
              )
            }
            sourceCell.textContent = parts.join(' · ')
          }

          const statusCell = doc.createElement('td')
          let chipText = t('demo.settings.suites.statusNotInstalled')
          let chipTone = 'muted'
          if (item.isError) {
            chipText = t('demo.settings.suites.statusError')
            chipTone = 'error'
          } else if (item.active) {
            chipText = t('demo.settings.suites.statusActive')
            chipTone = 'ok'
          } else if (item.kind === 'addon') {
            chipText = t('demo.settings.suites.statusAddon', { target: item.extendsTarget ?? '' })
            chipTone = 'ok'
          } else if (item.installed) {
            chipText = t('demo.settings.suites.statusInstalled')
            chipTone = 'ok'
          }
          const chip = StatusChip({ text: chipText, tone: chipTone })
          rowHandles.push(chip)
          statusCell.append(chip.element)

          const actionsCell = doc.createElement('td')
          const barChildren = []

          if (!item.isError && !item.installed && item.packageName) {
            const installRowBtn = Button({
              label: t('demo.settings.suites.installBtn'),
              variant: 'primary',
              size: 'sm',
              disabled: busy,
              onClick: () => {
                void runInstall(item.packageName)
              },
            })
            installRowBtn.element.dataset.action = 'install-suite'
            installRowBtn.element.dataset.suiteId = item.id
            rowHandles.push(installRowBtn)
            rowActionButtons.push(installRowBtn)
            barChildren.push(installRowBtn.element)
          } else if (!item.isError && !item.active && item.canSwitch) {
            const switchBtn = Button({
              label: t('demo.settings.suites.switchBtn'),
              variant: 'secondary',
              size: 'sm',
              disabled: busy,
              onClick: () => {
                void runSwitch(item)
              },
            })
            switchBtn.element.dataset.action = 'switch-suite'
            switchBtn.element.dataset.suiteId = item.id
            rowHandles.push(switchBtn)
            rowActionButtons.push(switchBtn)
            barChildren.push(switchBtn.element)
          }

          if (item.source === 'user-package') {
            const updateBtn = Button({
              label: t('demo.settings.suites.updateRowBtn'),
              variant: 'secondary',
              size: 'sm',
              disabled: busy,
              onClick: () => {
                void runUpdateOne(item)
              },
            })
            updateBtn.element.dataset.action = 'update-suite'
            updateBtn.element.dataset.suiteId = item.id
            rowHandles.push(updateBtn)
            rowActionButtons.push(updateBtn)
            barChildren.push(updateBtn.element)
          }

          if (item.source === 'user-package' || item.source === 'user-dropin') {
            const removeBtn = Button({
              label: t('demo.settings.suites.removeRowBtn'),
              variant: 'ghost',
              size: 'sm',
              disabled: busy,
              onClick: () => {
                void runRemoveOne(item)
              },
            })
            removeBtn.element.dataset.action = 'remove-suite'
            removeBtn.element.dataset.suiteId = item.id
            rowHandles.push(removeBtn)
            rowActionButtons.push(removeBtn)
            barChildren.push(removeBtn.element)
          }

          if (barChildren.length > 0) {
            const bar = Toolbar({ children: barChildren })
            rowHandles.push(bar)
            actionsCell.append(bar.element)
          } else {
            actionsCell.textContent = t('demo.settings.plugins.none')
          }

          tr.append(nameCell, sourceCell, statusCell, actionsCell)
          tbody.append(tr)
        }
      }

      const renderCatalog = () => {
        clearCatalogRows()
        if (!catalogLoaded) {
          catalogTableHost.hidden = true
          return
        }
        const isEn = typeof getLocale === 'function' && String(getLocale()).toLowerCase().startsWith('en')
        const query = (catalogSearchInput.input?.value ?? catalogQuery ?? '').trim().toLowerCase()
        const installedIds = new Set()
        for (const s of installedSuites) installedIds.add(s.id)
        for (const p of availableProfiles) installedIds.add(p.id)

        const filtered = catalogEntries.filter((item) => {
          if (query === '') return true
          const haystack = [
            item.id,
            item.packageName,
            item.name,
            item.nameEn ?? '',
            item.description,
            item.descriptionEn ?? '',
            item.category ?? '',
            ...(Array.isArray(item.tags) ? item.tags : []),
          ]
            .join(' ')
            .toLowerCase()
          return haystack.includes(query)
        })

        catalogTableHost.hidden = false
        if (filtered.length === 0) {
          const row = doc.createElement('tr')
          const cell = doc.createElement('td')
          cell.colSpan = 3
          cell.textContent = t('demo.settings.suites.catalog.emptyMatch')
          row.append(cell)
          catalogTbody.append(row)
          return
        }

        for (const item of filtered) {
          const row = doc.createElement('tr')
          row.dataset.catalogSuiteId = item.id

          const nameCell = doc.createElement('td')
          const titleLine = doc.createElement('div')
          titleLine.textContent = isEn && item.nameEn ? item.nameEn : item.name
          const metaLine = doc.createElement('div')
          metaLine.className = 'bio-muted'
          metaLine.textContent = item.official
            ? `${item.packageName} · ${t('demo.settings.plugins.catalog.official')}`
            : item.packageName
          nameCell.append(titleLine, metaLine)

          const descCell = doc.createElement('td')
          descCell.textContent = isEn && item.descriptionEn ? item.descriptionEn : item.description

          const actionCell = doc.createElement('td')
          const isInstalled = item.installed === true || installedIds.has(item.id)
          const isActive = item.active === true || activeProfileId === item.id
          if (isActive) {
            const chip = StatusChip({ text: t('demo.settings.suites.statusActive'), tone: 'ok' })
            catalogRowHandles.push(chip)
            actionCell.append(chip.element)
          } else if (isInstalled) {
            if ((item.kind || 'base') === 'base') {
              const btn = Button({
                label: t('demo.settings.suites.switchBtn'),
                variant: 'secondary',
                size: 'sm',
                disabled: busy,
                onClick: () => {
                  void runSwitch({
                    id: item.id,
                    name: isEn && item.nameEn ? item.nameEn : item.name,
                  })
                },
              })
              btn.element.dataset.action = 'switch-catalog-suite'
              btn.element.dataset.suiteId = item.id
              catalogRowHandles.push(btn)
              catalogActionButtons.push(btn)
              actionCell.append(btn.element)
            } else {
              const chip = StatusChip({
                text: t('demo.settings.suites.statusInstalled'),
                tone: 'ok',
              })
              catalogRowHandles.push(chip)
              actionCell.append(chip.element)
            }
          } else if (item.status === 'coming-soon') {
            const chip = StatusChip({
              text: t('demo.settings.plugins.catalog.comingSoon'),
              tone: 'muted',
            })
            catalogRowHandles.push(chip)
            actionCell.append(chip.element)
          } else {
            const btn = Button({
              label: t('demo.settings.suites.installBtn'),
              variant: 'primary',
              size: 'sm',
              disabled: busy,
              onClick: () => {
                void runInstall(item.packageName)
              },
            })
            btn.element.dataset.action = 'install-catalog-suite'
            btn.element.dataset.packageName = item.packageName
            catalogRowHandles.push(btn)
            catalogActionButtons.push(btn)
            actionCell.append(btn.element)
          }

          row.append(nameCell, descCell, actionCell)
          catalogTbody.append(row)
        }
      }

      const postSuiteAction = ({ url, body, successText, restartText }) =>
        postManagedPackageAction({
          url,
          body,
          successText,
          restartText,
          isDisposed: () => disposed,
          confirmFn: context.ui?.confirm,
          setStatus,
          onRestartRequired: () => {
            restartBtn.element.hidden = false
          },
        })

      const refresh = async ({ syncStatus = true } = {}) => {
        if (disposed) return
        if (syncStatus) setStatus(t('demo.settings.suites.loading'), 'muted')
        try {
          const [suitesRes, profileRes] = await Promise.all([
            fetch('/api/suites'),
            fetch('/api/profile').catch(() => null),
          ])
          if (disposed) return
          const suitesData = await suitesRes.json().catch(() => null)
          if (!suitesRes.ok || suitesData?.ok === false) {
            setStatus(
              t('demo.settings.plugins.failed', {
                message: extractErrorMessage(suitesData, suitesRes.status),
              }),
              'error',
            )
            return
          }
          if (profileRes && profileRes.ok) {
            const profileData = await profileRes.json().catch(() => null)
            activeProfileId = profileData?.profile?.id ?? null
          }
          if (typeof suitesData.suitesDir === 'string' && suitesData.suitesDir !== '') {
            dirHint.textContent = t('demo.settings.suites.dirHint', { dir: suitesData.suitesDir })
            dirHint.hidden = false
          }
          builtInProfiles = Array.isArray(suitesData.builtInProfiles) ? suitesData.builtInProfiles : []
          installedSuites = Array.isArray(suitesData.installedSuites) ? suitesData.installedSuites : []
          availableProfiles = Array.isArray(suitesData.availableProfiles)
            ? suitesData.availableProfiles
            : []
          suiteErrors = Array.isArray(suitesData.errors) ? suitesData.errors : []
          renderSuites()
          if (catalogLoaded) renderCatalog()
          if (syncStatus) {
            if (suiteErrors.length > 0) {
              setStatus(
                t('demo.settings.suites.readyWithErrors', {
                  total: availableProfiles.length,
                  errors: suiteErrors.length,
                }),
                'warn',
              )
            } else {
              setStatus(
                t('demo.settings.suites.ready', {
                  total: availableProfiles.length,
                  installed: installedSuites.length,
                }),
                'ok',
              )
            }
          }
        } catch (error) {
          if (!disposed) {
            setStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        }
      }

      const loadCatalog = async (forceRefresh = false) => {
        if (disposed || catalogLoading) return
        catalogLoading = true
        catalogLoadBtn.update({ disabled: true })
        setCatalogStatus(t('demo.settings.suites.catalog.loading'), 'muted')
        try {
          const endpoint = forceRefresh ? '/api/suites/catalog?refresh=1' : '/api/suites/catalog'
          const response = await fetch(endpoint)
          const payload = await response.json().catch(() => null)
          if (disposed) return
          if (!response.ok || payload?.ok === false) {
            setCatalogStatus(
              payload?.message ??
                t('demo.settings.plugins.failed', {
                  message: extractErrorMessage(payload, response.status),
                }),
              payload?.offline === true ? 'warn' : 'error',
            )
            return
          }
          catalogEntries = Array.isArray(payload?.suites) ? payload.suites : []
          catalogLoaded = true
          catalogLoadBtn.update({ label: t('demo.settings.suites.catalog.refreshBtn') })
          renderCatalog()
          if (payload?.stale === true) {
            setCatalogStatus(
              t('demo.settings.suites.catalog.loadedStale', { count: catalogEntries.length }),
              'warn',
            )
          } else {
            setCatalogStatus(
              t('demo.settings.suites.catalog.loaded', { count: catalogEntries.length }),
              'ok',
            )
          }
        } catch (error) {
          if (!disposed) {
            setCatalogStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        } finally {
          catalogLoading = false
          if (!disposed) catalogLoadBtn.update({ disabled: busy })
        }
      }

      const runInstall = async (overrideTarget) => {
        if (disposed || busy) return
        const target = (
          typeof overrideTarget === 'string'
            ? overrideTarget
            : (installInput.input?.value ?? installTarget ?? '')
        ).trim()
        if (target === '') {
          setStatus(t('demo.settings.suites.emptyTarget'), 'warn')
          return
        }
        setBusy(true)
        setStatus(t('demo.settings.suites.installing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postSuiteAction({
            url: '/api/suites/install',
            body: { target },
            successText: t('demo.settings.suites.installed'),
            restartText: t('demo.settings.suites.installedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            if (typeof overrideTarget !== 'string') {
              installTarget = ''
              installInput.update({ value: '' })
            }
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncStatus: false })
        }
      }

      const runCheckUpdates = async () => {
        if (disposed || busy) return
        setBusy(true)
        setStatus(t('demo.settings.suites.checkingUpdates'), 'muted')
        try {
          const response = await fetch('/api/suites/check-updates', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const payload = await response.json().catch(() => null)
          if (disposed) return
          if (!response.ok || payload?.ok === false) {
            setStatus(
              t('demo.settings.plugins.failed', {
                message: extractErrorMessage(payload, response.status),
              }),
              'error',
            )
            return
          }
          const list = Array.isArray(payload?.updates) ? payload.updates : []
          checkedUpdates = list
          if (Array.isArray(payload?.errors)) suiteErrors = payload.errors
          renderSuites()
          const updatableCount = list.filter((item) => item?.hasUpdate === true).length
          if (updatableCount > 0) {
            setStatus(t('demo.settings.suites.updatesFound', { count: updatableCount }), 'ok')
          } else {
            setStatus(t('demo.settings.suites.noUpdates'), 'ok')
          }
        } catch (error) {
          if (!disposed) {
            setStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const runUpdateAll = async () => {
        if (disposed || busy) return
        const confirmed = await confirmSuiteAction({
          title: t('demo.settings.suites.confirmUpdateAllTitle'),
          message: t('demo.settings.suites.confirmUpdateAll'),
          confirmLabel: t('demo.settings.suites.confirmUpdateOk'),
          cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
        })
        if (!confirmed || disposed) return

        setBusy(true)
        setStatus(t('demo.settings.suites.updating'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postSuiteAction({
            url: '/api/suites/update',
            body: { confirm: true },
            successText: t('demo.settings.suites.updated'),
            restartText: t('demo.settings.suites.updatedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedUpdates = []
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncStatus: false })
        }
      }

      const runUpdateOne = async (item) => {
        if (disposed || busy) return
        const confirmed = await confirmSuiteAction({
          title: t('demo.settings.suites.confirmUpdateTitle'),
          message: t('demo.settings.suites.confirmUpdateOne', { name: item.name }),
          confirmLabel: t('demo.settings.suites.confirmUpdateOk'),
          cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
        })
        if (!confirmed || disposed) return

        setBusy(true)
        setStatus(t('demo.settings.suites.updating'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postSuiteAction({
            url: '/api/suites/update',
            body: { id: item.id, confirm: true },
            successText: t('demo.settings.suites.updated'),
            restartText: t('demo.settings.suites.updatedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedUpdates = checkedUpdates.filter(
              (candidate) => candidate.id !== item.id && candidate.packageName !== item.packageName,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncStatus: false })
        }
      }

      const runRemoveOne = async (item) => {
        if (disposed || busy) return
        const confirmed = await confirmSuiteAction({
          title: t('demo.settings.suites.confirmRemoveTitle'),
          message: t('demo.settings.suites.confirmRemove', {
            name: item.name,
            id: item.id,
          }),
          confirmLabel: t('demo.settings.suites.confirmRemoveOk'),
          cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
          tone: 'danger',
        })
        if (!confirmed || disposed) return

        setBusy(true)
        setStatus(t('demo.settings.suites.removing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postSuiteAction({
            url: '/api/suites/remove',
            body: { id: item.id, confirm: true },
            successText: t('demo.settings.suites.removed'),
            restartText: t('demo.settings.suites.removedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedUpdates = checkedUpdates.filter(
              (candidate) => candidate.id !== item.id && candidate.packageName !== item.packageName,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setStatus(t('demo.settings.plugins.network', { message: messageOf(error) }), 'error')
          }
        } finally {
          if (!disposed) setBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refresh({ syncStatus: false })
        }
      }

      const runRestart = async () => {
        if (disposed || busy) return
        setBusy(true)
        await restartServerAndReload({
          isDisposed: () => disposed,
          onRestarting: () => setStatus(t('demo.settings.updates.restarting'), 'muted'),
          onReconnected: () => setStatus(t('demo.settings.updates.reconnected'), 'ok'),
          onTimeout: () => {
            setBusy(false)
            setStatus(t('demo.settings.updates.restartTimeout'), 'warn')
          },
        })
      }

      void refresh()

      return () => {
        disposed = true
        clearSuiteRows()
        clearCatalogRows()
        installInput.destroy()
        installBtn.destroy()
        checkUpdatesBtn.destroy()
        updateAllBtn.destroy()
        restartBtn.destroy()
        suiteSpacer.destroy()
        suiteToolbar.destroy()
        status.destroy()
        catalogSearchInput.destroy()
        catalogLoadBtn.destroy()
        catalogSpacer.destroy()
        catalogToolbar.destroy()
        catalogStatus.destroy()
        dirHint.remove()
        tableHost.remove()
        statusLine.remove()
        catalogTableHost.remove()
        catalogStatusLine.remove()
        suiteCard.destroy()
        catalogCard.destroy()
      }
    },
  }
}

/**
 * 插件市场分区（宿主级设置分区）。
 *
 * 为什么把三类入口放在一张设置页里：用户认知里"装个扩展"是一个动作，
 * 但后端按来源分成三条互补的链路——官方套件目录里的 Addon（`/api/suites/*`）、
 * 官方插件目录（`/api/plugins/catalog` + `/api/plugins/*`）、以及直接按 npm 包
 * 名安装的外部用户插件。市场只负责把它们汇到一个界面，**不新建后端路由**，
 * 安装/更新/卸载仍走原有的 SSE/确认/重启流程。
 *
 * 关键决策：
 *  - 目录在打开分区时按需加载；失败/离线/缓存/空态都在状态条与表内说明，
 *    刷新按钮同时承担重试入口，离线时不会静默显示空表；
 *  - 官方 Addon 的 `extends` 解析到基础套件：基础套件未安装时在行内提示，
 *    并在市场内直接提供"安装基础套件"按钮（目录缺项时回退到官方包名表）；
 *  - 内置插件只提供启用/禁用，绝不渲染"卸载"按钮——它属于宿主安装包，
 *    假卸载会误导用户以为重装即可恢复；
 *  - 操作完成后只刷新 `/api/plugins` 或 `/api/suites` 的已安装状态，不重复
 *    拉目录网络；需要重启时在原卡片显露重启按钮。
 */
export function createPluginMarketSection() {
  return {
    id: 'bio.plugins.market',
    title: t('demo.settings.market.title'),
    description: t('demo.settings.market.description'),
    // 插件配置分区是 order 20；市场放在套件管理（85）与插件管理（90）之前，
    // 让"发现/安装"先于"启用/禁用"。
    order: 80,
    group: 'plugins',
    icon: '◈',
    render(container, context) {
      const { Button, Card, Spacer, StatusChip, TextInput, Toolbar } = context.ui
      const doc = container.ownerDocument ?? globalThis.document
      const isEn = () =>
        typeof getLocale === 'function' && String(getLocale()).toLowerCase().startsWith('en')
      const localizedName = (item) =>
        isEn() && typeof item?.nameEn === 'string' && item.nameEn !== ''
          ? item.nameEn
          : (item?.name ?? '')
      const localizedDescription = (item) =>
        isEn() && typeof item?.descriptionEn === 'string' && item.descriptionEn !== ''
          ? item.descriptionEn
          : (item?.description ?? '')
      const readJsonSafe = async (response) => {
        try {
          return await response.json()
        } catch {
          return null
        }
      }

      // ── 官方 Addon 卡片 ──────────────────────────────────────
      const addonCard = Card({
        title: t('demo.settings.market.addons.title'),
        description: t('demo.settings.market.addons.description'),
      })
      addonCard.element.dataset.role = 'market-addons-card'

      let addonQuery = ''
      const addonSearchInput = TextInput({
        value: '',
        placeholder: t('demo.settings.market.addons.searchPlaceholder'),
        ariaLabel: t('demo.settings.market.addons.searchPlaceholder'),
        onInput: (value) => {
          addonQuery = value
          if (suiteCatalogLoaded) renderAddonRows()
        },
      })
      addonSearchInput.input.dataset.role = 'market-addons-search'

      const addonRefreshBtn = Button({
        label: t('demo.settings.market.addons.refreshBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void refreshAddons({ forceCatalog: true })
        },
      })
      addonRefreshBtn.element.dataset.role = 'market-addons-refresh'

      const addonCheckBtn = Button({
        label: t('demo.settings.market.addons.checkUpdatesBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runSuiteCheckUpdates()
        },
      })
      addonCheckBtn.element.dataset.role = 'market-addons-check-updates'

      const addonRestartBtn = Button({
        label: t('demo.settings.plugins.ext.restartBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runRestart(setAddonStatus)
        },
      })
      addonRestartBtn.element.dataset.role = 'market-addons-restart'
      addonRestartBtn.element.hidden = true

      const addonSpacer = Spacer()
      const addonToolbar = Toolbar({
        children: [
          addonSearchInput.element,
          addonSpacer.element,
          addonRefreshBtn.element,
          addonCheckBtn.element,
          addonRestartBtn.element,
        ],
      })

      const addonTableHost = doc.createElement('div')
      addonTableHost.className = 'bio-scroll-x'
      addonTableHost.hidden = true
      const addonTable = doc.createElement('table')
      addonTable.className = 'bio-table'
      addonTable.dataset.role = 'market-addons-table'
      const addonThead = doc.createElement('thead')
      const addonHeadRow = doc.createElement('tr')
      for (const col of ['addon', 'description', 'extends', 'status', 'actions']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.market.addons.col.${col}`)
        addonHeadRow.append(th)
      }
      addonThead.append(addonHeadRow)
      const addonTbody = doc.createElement('tbody')
      addonTable.append(addonThead, addonTbody)
      addonTableHost.append(addonTable)

      const addonStatus = StatusChip({
        text: t('demo.settings.market.addons.loading'),
        tone: 'muted',
      })
      addonStatus.element.dataset.role = 'market-addons-status'
      const addonStatusLine = doc.createElement('div')
      addonStatusLine.className = 'bio-settings-statusline'
      addonStatusLine.append(addonStatus.element)

      addonCard.body.append(addonToolbar.element, addonTableHost, addonStatusLine)

      // ── 官方插件卡片 ─────────────────────────────────────────
      const pluginCard = Card({
        title: t('demo.settings.market.plugins.title'),
        description: t('demo.settings.market.plugins.description'),
      })
      pluginCard.element.dataset.role = 'market-plugins-card'

      let pluginQuery = ''
      const pluginSearchInput = TextInput({
        value: '',
        placeholder: t('demo.settings.market.plugins.searchPlaceholder'),
        ariaLabel: t('demo.settings.market.plugins.searchPlaceholder'),
        onInput: (value) => {
          pluginQuery = value
          if (pluginCatalogLoaded) renderPluginRows()
        },
      })
      pluginSearchInput.input.dataset.role = 'market-plugins-search'

      const pluginRefreshBtn = Button({
        label: t('demo.settings.market.plugins.refreshBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void refreshPlugins({ forceCatalog: true })
        },
      })
      pluginRefreshBtn.element.dataset.role = 'market-plugins-refresh'

      const pluginCheckBtn = Button({
        label: t('demo.settings.market.plugins.checkUpdatesBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runPluginCheckUpdates('plugin')
        },
      })
      pluginCheckBtn.element.dataset.role = 'market-plugins-check-updates'

      const pluginRestartBtn = Button({
        label: t('demo.settings.plugins.ext.restartBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runRestart(setPluginStatus)
        },
      })
      pluginRestartBtn.element.dataset.role = 'market-plugins-restart'
      pluginRestartBtn.element.hidden = true

      const pluginSpacer = Spacer()
      const pluginToolbar = Toolbar({
        children: [
          pluginSearchInput.element,
          pluginSpacer.element,
          pluginRefreshBtn.element,
          pluginCheckBtn.element,
          pluginRestartBtn.element,
        ],
      })

      const pluginTableHost = doc.createElement('div')
      pluginTableHost.className = 'bio-scroll-x'
      pluginTableHost.hidden = true
      const pluginTable = doc.createElement('table')
      pluginTable.className = 'bio-table'
      pluginTable.dataset.role = 'market-plugins-table'
      const pluginThead = doc.createElement('thead')
      const pluginHeadRow = doc.createElement('tr')
      for (const col of ['plugin', 'description', 'status', 'actions']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.market.plugins.col.${col}`)
        pluginHeadRow.append(th)
      }
      pluginThead.append(pluginHeadRow)
      const pluginTbody = doc.createElement('tbody')
      pluginTable.append(pluginThead, pluginTbody)
      pluginTableHost.append(pluginTable)

      const pluginStatus = StatusChip({
        text: t('demo.settings.market.plugins.loading'),
        tone: 'muted',
      })
      pluginStatus.element.dataset.role = 'market-plugins-status'
      const pluginStatusLine = doc.createElement('div')
      pluginStatusLine.className = 'bio-settings-statusline'
      pluginStatusLine.append(pluginStatus.element)

      pluginCard.body.append(pluginToolbar.element, pluginTableHost, pluginStatusLine)

      // ── 外部用户插件卡片 ─────────────────────────────────────
      const externalCard = Card({
        title: t('demo.settings.plugins.ext.title'),
        description: t('demo.settings.market.external.description'),
      })
      externalCard.element.dataset.role = 'market-external-card'

      let externalTarget = ''
      const externalInput = TextInput({
        value: '',
        placeholder: t('demo.settings.plugins.ext.installPlaceholder'),
        ariaLabel: t('demo.settings.plugins.ext.installAria'),
        onInput: (value) => {
          externalTarget = value
        },
      })
      externalInput.input.dataset.role = 'market-external-input'

      const externalInstallBtn = Button({
        label: t('demo.settings.plugins.ext.installBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runExternalInstall()
        },
      })
      externalInstallBtn.element.dataset.role = 'market-external-install'

      const externalCheckBtn = Button({
        label: t('demo.settings.plugins.ext.checkUpdatesBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runPluginCheckUpdates('external')
        },
      })
      externalCheckBtn.element.dataset.role = 'market-external-check-updates'

      const externalRestartBtn = Button({
        label: t('demo.settings.plugins.ext.restartBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runRestart(setExternalStatus)
        },
      })
      externalRestartBtn.element.dataset.role = 'market-external-restart'
      externalRestartBtn.element.hidden = true

      const externalSpacer = Spacer()
      const externalToolbar = Toolbar({
        children: [
          externalInput.element,
          externalInstallBtn.element,
          externalSpacer.element,
          externalCheckBtn.element,
          externalRestartBtn.element,
        ],
      })

      const externalTableHost = doc.createElement('div')
      externalTableHost.className = 'bio-scroll-x'
      externalTableHost.hidden = true
      const externalTable = doc.createElement('table')
      externalTable.className = 'bio-table'
      externalTable.dataset.role = 'market-external-table'
      const externalThead = doc.createElement('thead')
      const externalHeadRow = doc.createElement('tr')
      for (const col of ['plugin', 'version', 'status', 'actions']) {
        const th = doc.createElement('th')
        th.textContent = t(`demo.settings.plugins.ext.col.${col}`)
        externalHeadRow.append(th)
      }
      externalThead.append(externalHeadRow)
      const externalTbody = doc.createElement('tbody')
      externalTable.append(externalThead, externalTbody)
      externalTableHost.append(externalTable)

      const externalStatus = StatusChip({
        text: t('demo.settings.plugins.ext.ready'),
        tone: 'muted',
      })
      externalStatus.element.dataset.role = 'market-external-status'
      const externalStatusLine = doc.createElement('div')
      externalStatusLine.className = 'bio-settings-statusline'
      externalStatusLine.append(externalStatus.element)

      externalCard.body.append(
        externalToolbar.element,
        externalTableHost,
        externalStatusLine,
      )

      container.append(addonCard.element, pluginCard.element, externalCard.element)

      // ── 数据状态 ─────────────────────────────────────────────
      let suiteCatalogEntries = []
      let suiteCatalogLoaded = false
      let suiteStateLoaded = false
      let builtInProfiles = []
      let installedSuites = []
      let availableProfiles = []
      let suiteErrors = []
      let activeProfileId = null
      let checkedSuiteUpdates = []

      let pluginCatalogEntries = []
      let pluginCatalogLoaded = false
      let pluginStateLoaded = false
      let pluginEntries = []
      let userPluginErrors = []
      let checkedPluginUpdates = []

      let addonRowHandles = []
      let addonRowButtons = []
      let pluginRowHandles = []
      let pluginRowButtons = []
      let externalRowHandles = []
      let externalRowButtons = []

      let actionsBusy = false
      let addonRefreshing = false
      let pluginRefreshing = false
      let disposed = false

      const setAddonStatus = (text, tone = 'muted') => addonStatus.update({ text, tone })
      const setPluginStatus = (text, tone = 'muted') => pluginStatus.update({ text, tone })
      const setExternalStatus = (text, tone = 'muted') => externalStatus.update({ text, tone })

      const syncControls = () => {
        const addonLocked = actionsBusy || addonRefreshing
        const pluginLocked = actionsBusy || pluginRefreshing
        addonSearchInput.update({ disabled: addonLocked })
        addonRefreshBtn.update({ disabled: addonLocked })
        addonCheckBtn.update({ disabled: addonLocked })
        addonRestartBtn.update({ disabled: addonLocked })
        pluginSearchInput.update({ disabled: pluginLocked })
        pluginRefreshBtn.update({ disabled: pluginLocked })
        pluginCheckBtn.update({ disabled: pluginLocked })
        pluginRestartBtn.update({ disabled: pluginLocked })
        externalInput.update({ disabled: pluginLocked })
        externalInstallBtn.update({ disabled: pluginLocked })
        externalCheckBtn.update({ disabled: pluginLocked })
        externalRestartBtn.update({ disabled: pluginLocked })
        for (const item of addonRowButtons) {
          item.handle.update({ disabled: addonLocked || item.locked })
        }
        for (const item of pluginRowButtons) {
          item.handle.update({ disabled: pluginLocked || item.locked })
        }
        for (const item of externalRowButtons) {
          item.handle.update({ disabled: pluginLocked || item.locked })
        }
      }

      const setActionsBusy = (next) => {
        actionsBusy = next
        syncControls()
      }

      const clearAddonRows = () => {
        for (const handle of addonRowHandles) handle.destroy()
        addonRowHandles = []
        addonRowButtons = []
        addonTbody.textContent = ''
      }

      const clearPluginRows = () => {
        for (const handle of pluginRowHandles) handle.destroy()
        pluginRowHandles = []
        pluginRowButtons = []
        pluginTbody.textContent = ''
      }

      const clearExternalRows = () => {
        for (const handle of externalRowHandles) handle.destroy()
        externalRowHandles = []
        externalRowButtons = []
        externalTbody.textContent = ''
      }

      const findSuiteUpdateFor = (item) => {
        for (const candidate of checkedSuiteUpdates) {
          if (item.id && candidate.id && candidate.id === item.id) return candidate
          if (
            item.packageName &&
            candidate.packageName &&
            candidate.packageName === item.packageName
          ) {
            return candidate
          }
        }
        return null
      }

      const findPluginUpdateFor = (item) => {
        for (const candidate of checkedPluginUpdates) {
          if (item.id && candidate.id && candidate.id === item.id) return candidate
          if (
            item.packageName &&
            candidate.packageName &&
            candidate.packageName === item.packageName
          ) {
            return candidate
          }
          if (item.id && candidate.packageName && candidate.packageName === item.id) {
            return candidate
          }
        }
        return null
      }

      /** 解析 Addon 的 `extends` 基础套件：状态、显示名与可安装包名。 */
      const suiteBaseInfo = (target) => {
        const catalogEntry =
          suiteCatalogEntries.find(
            (candidate) => candidate.id === target && candidate.kind === 'base',
          ) ?? null
        const installedFromState =
          installedSuites.some((suite) => suite.id === target) ||
          availableProfiles.some((profile) => profile.id === target) ||
          builtInProfiles.some((profile) => profile.id === target && profile.installed === true)
        const installed = suiteStateLoaded
          ? installedFromState
          : catalogEntry?.installed === true || installedFromState
        const packageName =
          catalogEntry?.packageName ??
          (typeof OFFICIAL_SUITE_PACKAGE_BY_ID[target] === 'string'
            ? OFFICIAL_SUITE_PACKAGE_BY_ID[target]
            : null)
        return {
          catalogEntry,
          installed,
          packageName,
          name: catalogEntry ? localizedName(catalogEntry) : target,
          comingSoon: catalogEntry?.status === 'coming-soon',
        }
      }

      const renderAddonRows = () => {
        clearAddonRows()
        if (!suiteCatalogLoaded) {
          addonTableHost.hidden = true
          return
        }
        const addons = suiteCatalogEntries.filter((item) => item.kind === 'addon')
        const query = (addonSearchInput.input?.value ?? addonQuery ?? '').trim().toLowerCase()
        const filtered = addons.filter((item) => {
          if (query === '') return true
          const base = suiteBaseInfo(item.extends ?? '')
          const haystack = [
            item.id,
            item.packageName,
            item.name,
            item.nameEn ?? '',
            item.description,
            item.descriptionEn ?? '',
            item.extends ?? '',
            base.name,
            base.catalogEntry?.packageName ?? '',
          ]
            .join(' ')
            .toLowerCase()
          return haystack.includes(query)
        })

        addonTableHost.hidden = false
        if (filtered.length === 0) {
          const row = doc.createElement('tr')
          const cell = doc.createElement('td')
          cell.colSpan = 5
          cell.textContent =
            addons.length === 0
              ? t('demo.settings.market.addons.empty')
              : t('demo.settings.market.addons.emptyMatch')
          row.append(cell)
          addonTbody.append(row)
          return
        }

        for (const item of filtered) {
          const row = doc.createElement('tr')
          row.dataset.addonId = item.id
          const base = suiteBaseInfo(item.extends ?? '')
          const installedSuite = installedSuites.find((suite) => suite.id === item.id) ?? null
          const installed = suiteStateLoaded
            ? installedSuite !== null
            : item.installed === true
          const version = installedSuite?.version ?? item.installedVersion ?? null
          const source = installedSuite?.source ?? item.installedSource ?? null
          const updateInfo = findSuiteUpdateFor(item)
          const hasUpdate =
            updateInfo?.hasUpdate === true &&
            typeof updateInfo.latestVersion === 'string' &&
            updateInfo.latestVersion !== ''

          const nameCell = doc.createElement('td')
          const titleLine = doc.createElement('div')
          titleLine.textContent = localizedName(item)
          const metaLine = doc.createElement('div')
          metaLine.className = 'bio-muted'
          const metaParts = [item.packageName]
          if (item.official === true) {
            metaParts.push(t('demo.settings.plugins.catalog.official'))
          }
          if (typeof version === 'string' && version !== '') {
            metaParts.push(`v${String(version).replace(/^v/, '')}`)
          }
          metaLine.textContent = metaParts.filter(Boolean).join(' · ')
          nameCell.append(titleLine, metaLine)

          const descCell = doc.createElement('td')
          descCell.textContent = localizedDescription(item)

          const targetCell = doc.createElement('td')
          const targetText = item.extends
            ? base.name && base.name !== item.extends
              ? `${item.extends} · ${base.name}`
              : item.extends
            : t('demo.settings.plugins.none')
          targetCell.textContent = t('demo.settings.market.addons.extends', { target: targetText })

          const statusCell = doc.createElement('td')
          let chipText
          let chipTone
          if (installed) {
            if (source === 'builtin') {
              chipText = t('demo.settings.plugins.catalog.installedBuiltin')
              chipTone = 'ok'
            } else if (!base.installed) {
              chipText = t('demo.settings.market.addons.statusWaitingBase')
              chipTone = 'warn'
            } else if (activeProfileId === item.extends) {
              chipText = t('demo.settings.market.addons.statusActive')
              chipTone = 'ok'
            } else {
              chipText = t('demo.settings.suites.statusInstalled')
              chipTone = 'ok'
            }
          } else if (item.status === 'coming-soon') {
            chipText = t('demo.settings.plugins.catalog.comingSoon')
            chipTone = 'muted'
          } else {
            chipText = t('demo.settings.market.addons.statusNotInstalled')
            chipTone = 'muted'
          }
          const stateChip = StatusChip({ text: chipText, tone: chipTone })
          addonRowHandles.push(stateChip)
          statusCell.append(stateChip.element)
          if (hasUpdate) {
            const updateChip = StatusChip({
              text: t('demo.settings.plugins.ext.updateAvailable', {
                latest: String(updateInfo.latestVersion).replace(/^v/, ''),
              }),
              tone: 'info',
            })
            addonRowHandles.push(updateChip)
            statusCell.append(updateChip.element)
          }
          if (!base.installed) {
            const hint = doc.createElement('div')
            hint.className = 'bio-muted'
            hint.dataset.role = 'market-addon-base-hint'
            hint.dataset.addonId = item.id
            hint.textContent = base.packageName
              ? t('demo.settings.market.addons.baseMissing', {
                  name: base.name,
                  target: item.extends ?? '',
                })
              : t('demo.settings.market.addons.baseMissingManual', {
                  target: item.extends ?? '',
                })
            statusCell.append(hint)
          }

          const actionCell = doc.createElement('td')
          const barChildren = []
          const pushButton = (label, variant, action, attrs, onClick, locked = false) => {
            const btn = Button({
              label,
              variant,
              size: 'sm',
              disabled: actionsBusy || addonRefreshing || locked,
              onClick,
            })
            btn.element.dataset.action = action
            for (const [key, value] of Object.entries(attrs)) {
              if (value !== null && value !== undefined) btn.element.dataset[key] = value
            }
            addonRowHandles.push(btn)
            addonRowButtons.push({ handle: btn, locked })
            barChildren.push(btn.element)
          }

          if (!base.installed && base.packageName && !base.comingSoon) {
            pushButton(
              t('demo.settings.market.addons.installBase'),
              'primary',
              'install-base-suite',
              { suiteId: item.extends, packageName: base.packageName },
              () => {
                void runSuiteInstall(base.packageName)
              },
            )
          }

          if (installed) {
            if (source !== 'user-dropin' && source !== 'builtin') {
              pushButton(
                t('demo.settings.suites.updateRowBtn'),
                'secondary',
                'update-addon',
                { suiteId: item.id },
                () => {
                  void runSuiteUpdate(item)
                },
              )
            }
            if (source !== 'builtin') {
              pushButton(
                t('demo.settings.suites.removeRowBtn'),
                'danger',
                'remove-addon',
                { suiteId: item.id },
                () => {
                  void runSuiteRemove(item)
                },
              )
            }
          } else if (item.status !== 'coming-soon') {
            pushButton(
              t('demo.settings.suites.installBtn'),
              base.installed ? 'primary' : 'secondary',
              'install-addon',
              { suiteId: item.id, packageName: item.packageName },
              () => {
                void runSuiteInstall(item.packageName)
              },
            )
          }

          if (barChildren.length > 0) {
            const bar = Toolbar({ children: barChildren })
            addonRowHandles.push(bar)
            actionCell.append(bar.element)
          } else {
            actionCell.textContent = t('demo.settings.plugins.none')
          }

          row.append(nameCell, descCell, targetCell, statusCell, actionCell)
          addonTbody.append(row)
        }
      }

      /** 插件目录行与 `/api/plugins` 本地状态的合并视图（状态以服务端为准）。 */
      const pluginInstalledState = (item) => {
        const local = pluginEntries.find((entry) => entry.id === item.id) ?? null
        if (pluginStateLoaded) {
          if (local === null) return null
          return {
            local,
            source: local.source === 'user' ? 'user' : 'builtin',
            version: local.version ?? null,
            enabled: local.enabled !== false,
          }
        }
        if (item.installed === true) {
          return {
            local: null,
            source: item.installedSource === 'builtin' ? 'builtin' : 'user',
            version: item.installedVersion ?? null,
            enabled: item.enabled !== false,
          }
        }
        return null
      }

      const renderPluginRows = () => {
        clearPluginRows()
        if (!pluginCatalogLoaded) {
          pluginTableHost.hidden = true
          return
        }
        const query = (pluginSearchInput.input?.value ?? pluginQuery ?? '').trim().toLowerCase()
        const filtered = pluginCatalogEntries.filter((item) => {
          if (query === '') return true
          const haystack = [
            item.id,
            item.packageName,
            item.name,
            item.nameEn ?? '',
            item.description,
            item.descriptionEn ?? '',
            item.category ?? '',
            ...(Array.isArray(item.tags) ? item.tags : []),
          ]
            .join(' ')
            .toLowerCase()
          return haystack.includes(query)
        })

        pluginTableHost.hidden = false
        if (filtered.length === 0) {
          const row = doc.createElement('tr')
          const cell = doc.createElement('td')
          cell.colSpan = 4
          cell.textContent =
            pluginCatalogEntries.length === 0
              ? t('demo.settings.market.plugins.empty')
              : t('demo.settings.market.plugins.emptyMatch')
          row.append(cell)
          pluginTbody.append(row)
          return
        }

        for (const item of filtered) {
          const row = doc.createElement('tr')
          row.dataset.pluginId = item.id
          const installed = pluginInstalledState(item)
          const updateInfo = findPluginUpdateFor(item)
          const hasUpdate =
            updateInfo?.hasUpdate === true &&
            typeof updateInfo.latestVersion === 'string' &&
            updateInfo.latestVersion !== ''

          const nameCell = doc.createElement('td')
          const titleLine = doc.createElement('div')
          titleLine.textContent = localizedName(item)
          const metaLine = doc.createElement('div')
          metaLine.className = 'bio-muted'
          const metaParts = [item.packageName]
          if (item.official === true) {
            metaParts.push(t('demo.settings.plugins.catalog.official'))
          }
          if (installed?.version) {
            metaParts.push(`v${String(installed.version).replace(/^v/, '')}`)
          }
          metaLine.textContent = metaParts.filter(Boolean).join(' · ')
          nameCell.append(titleLine, metaLine)

          const descCell = doc.createElement('td')
          descCell.textContent = localizedDescription(item)

          const statusCell = doc.createElement('td')
          let chipText
          let chipTone
          if (installed) {
            if (installed.source === 'builtin') {
              chipText = installed.enabled
                ? t('demo.settings.plugins.catalog.installedBuiltin')
                : t('demo.settings.market.plugins.statusBuiltinDisabled')
              chipTone = installed.enabled ? 'ok' : 'muted'
            } else {
              chipText = installed.enabled
                ? t('demo.settings.plugins.catalog.installedUser')
                : t('demo.settings.market.plugins.statusUserDisabled')
              chipTone = installed.enabled ? 'ok' : 'muted'
            }
          } else if (item.status === 'coming-soon') {
            chipText = t('demo.settings.plugins.catalog.comingSoon')
            chipTone = 'muted'
          } else {
            chipText = t('demo.settings.market.plugins.statusInstallable')
            chipTone = 'info'
          }
          const stateChip = StatusChip({ text: chipText, tone: chipTone })
          pluginRowHandles.push(stateChip)
          statusCell.append(stateChip.element)
          if (hasUpdate) {
            const updateChip = StatusChip({
              text: t('demo.settings.plugins.ext.updateAvailable', {
                latest: String(updateInfo.latestVersion).replace(/^v/, ''),
              }),
              tone: 'info',
            })
            pluginRowHandles.push(updateChip)
            statusCell.append(updateChip.element)
          }

          const actionCell = doc.createElement('td')
          const barChildren = []
          const pushButton = (label, variant, action, attrs, onClick, locked = false) => {
            const btn = Button({
              label,
              variant,
              size: 'sm',
              disabled: actionsBusy || pluginRefreshing || locked,
              onClick,
            })
            btn.element.dataset.action = action
            for (const [key, value] of Object.entries(attrs)) {
              if (value !== null && value !== undefined) btn.element.dataset[key] = value
            }
            pluginRowHandles.push(btn)
            pluginRowButtons.push({ handle: btn, locked })
            barChildren.push(btn.element)
          }

          if (installed) {
            if (installed.source === 'builtin') {
              const local = installed.local ?? { id: item.id, name: item.name, requires: [] }
              pushButton(
                installed.enabled
                  ? t('demo.settings.plugins.disable')
                  : t('demo.settings.plugins.enable'),
                'secondary',
                'toggle-plugin',
                {
                  pluginId: local.id,
                  nextEnabled: installed.enabled ? 'false' : 'true',
                },
                () => {
                  void runPluginToggle(local, !installed.enabled)
                },
              )
            } else {
              const localId = installed.local?.id ?? item.id
              pushButton(
                t('demo.settings.plugins.ext.updateRowBtn'),
                'secondary',
                'update-plugin',
                { pluginId: localId },
                () => {
                  void runPluginUpdateOne({
                    id: localId,
                    name: localizedName(item),
                    target: localId || item.packageName,
                  })
                },
              )
              pushButton(
                t('demo.settings.plugins.ext.removeRowBtn'),
                'danger',
                'remove-plugin',
                { pluginId: localId },
                () => {
                  void runPluginRemoveOne({
                    id: localId,
                    name: localizedName(item),
                    target: localId || item.packageName,
                  })
                },
              )
            }
          } else if (item.status !== 'coming-soon') {
            pushButton(
              t('demo.settings.plugins.catalog.installBtn'),
              'primary',
              'install-plugin',
              { packageName: item.packageName },
              () => {
                void runPluginInstall(item.packageName)
              },
            )
          }

          if (barChildren.length > 0) {
            const bar = Toolbar({ children: barChildren })
            pluginRowHandles.push(bar)
            actionCell.append(bar.element)
          } else {
            actionCell.textContent = t('demo.settings.plugins.none')
          }

          row.append(nameCell, descCell, statusCell, actionCell)
          pluginTbody.append(row)
        }
      }

      const buildExternalRows = () => {
        const rows = []
        const matchedUpdates = new Set()
        for (const entry of pluginEntries) {
          if (entry.source !== 'user') continue
          const updateInfo = findPluginUpdateFor(entry)
          if (updateInfo !== null) matchedUpdates.add(updateInfo)
          const pluginSource = entry.pluginSource ?? updateInfo?.source ?? null
          rows.push({
            key: entry.id,
            target: entry.id || entry.packageName,
            name: entry.name || entry.id,
            id: entry.id ?? null,
            packageName: entry.packageName ?? updateInfo?.packageName ?? null,
            version: entry.version ?? updateInfo?.currentVersion ?? null,
            enabled: entry.enabled !== false,
            pluginSource,
            updateInfo,
            isError: false,
            errorReason: null,
            canUpdate: pluginSource !== 'user-dropin',
          })
        }
        for (const err of userPluginErrors) {
          const fallbackName = err.id || basenameOf(err.location)
          const updateInfo = findPluginUpdateFor({ id: err.id, packageName: err.packageName })
          if (updateInfo !== null) matchedUpdates.add(updateInfo)
          rows.push({
            key: err.id || fallbackName,
            target: err.id || err.packageName || fallbackName,
            name: fallbackName,
            id: err.id ?? null,
            packageName: err.packageName ?? null,
            version: updateInfo?.currentVersion ?? null,
            enabled: false,
            pluginSource: null,
            updateInfo,
            isError: true,
            errorReason:
              err.reason ?? err.message ?? t('demo.settings.plugins.ext.statusError'),
            canUpdate: false,
          })
        }
        for (const updateInfo of checkedPluginUpdates) {
          if (matchedUpdates.has(updateInfo)) continue
          const key = updateInfo.id || updateInfo.packageName || updateInfo.name || 'unknown'
          const pluginSource = updateInfo.source ?? null
          rows.push({
            key,
            target: updateInfo.id || updateInfo.packageName || key,
            name: updateInfo.name || updateInfo.id || updateInfo.packageName || key,
            id: updateInfo.id ?? null,
            packageName: updateInfo.packageName ?? null,
            version: updateInfo.currentVersion ?? null,
            enabled: true,
            pluginSource,
            updateInfo,
            isError: false,
            errorReason: null,
            canUpdate: pluginSource !== 'user-dropin',
          })
        }
        return rows
      }

      const renderExternalRows = () => {
        clearExternalRows()
        // 本地清单尚未读到（首次加载失败或仍在加载）时不展示"暂无外部插件"，
        // 否则会把读取失败误报成"一个都没装"；状态条已经给出失败原因。
        if (!pluginStateLoaded) {
          externalTableHost.hidden = true
          return
        }
        externalTableHost.hidden = false
        const rows = buildExternalRows()
        if (rows.length === 0) {
          const row = doc.createElement('tr')
          const cell = doc.createElement('td')
          cell.colSpan = 4
          cell.textContent = t('demo.settings.plugins.ext.ready')
          row.append(cell)
          externalTbody.append(row)
          return
        }

        for (const item of rows) {
          const row = doc.createElement('tr')
          row.dataset.pluginId = item.key

          const pluginCell = doc.createElement('td')
          pluginCell.textContent = item.name
          if (item.id || item.packageName) {
            const meta = doc.createElement('div')
            meta.className = 'bio-muted'
            const code = doc.createElement('code')
            code.className = 'bio-code'
            code.textContent = item.id ?? item.packageName
            meta.append(code)
            if (item.packageName && item.id && item.packageName !== item.id) {
              const pkgSpan = doc.createElement('span')
              pkgSpan.textContent = ` · ${item.packageName}`
              meta.append(pkgSpan)
            }
            pluginCell.append(meta)
          }

          const versionCell = doc.createElement('td')
          versionCell.textContent = item.version
            ? `v${String(item.version).replace(/^v/, '')}`
            : item.pluginSource === 'user-dropin'
              ? t('demo.settings.plugins.ext.localDropin')
              : t('demo.settings.plugins.none')
          const hasAvailableUpdate =
            item.updateInfo?.hasUpdate === true &&
            typeof item.updateInfo?.latestVersion === 'string' &&
            item.updateInfo.latestVersion !== ''
          if (hasAvailableUpdate) {
            const badge = doc.createElement('div')
            badge.className = 'bio-muted'
            badge.textContent = t('demo.settings.plugins.ext.updateAvailable', {
              latest: String(item.updateInfo.latestVersion).replace(/^v/, ''),
            })
            versionCell.append(badge)
          }

          const stateCell = doc.createElement('td')
          let chipProps
          if (item.isError) {
            chipProps = { text: t('demo.settings.plugins.ext.statusError'), tone: 'error' }
          } else if (item.updateInfo?.error) {
            chipProps = {
              text: String(item.updateInfo.error),
              tone: 'error',
              title: String(item.updateInfo.error),
            }
          } else if (!item.enabled) {
            chipProps = { text: t('demo.settings.plugins.ext.statusDisabled'), tone: 'muted' }
          } else if (hasAvailableUpdate) {
            chipProps = {
              text: t('demo.settings.plugins.ext.updateAvailable', {
                latest: String(item.updateInfo.latestVersion).replace(/^v/, ''),
              }),
              tone: 'info',
            }
          } else if (
            item.pluginSource !== 'user-dropin' &&
            item.updateInfo &&
            item.updateInfo.hasUpdate === false
          ) {
            chipProps = { text: t('demo.settings.plugins.ext.upToDate'), tone: 'ok' }
          } else {
            chipProps = { text: t('demo.settings.plugins.ext.statusOk'), tone: 'ok' }
          }
          const stateChip = StatusChip(chipProps)
          externalRowHandles.push(stateChip)
          stateCell.append(stateChip.element)
          if (item.errorReason) {
            const detail = doc.createElement('div')
            detail.className = 'bio-muted'
            detail.textContent = item.errorReason
            stateCell.append(detail)
          }

          const actionCell = doc.createElement('td')
          if (item.isError) {
            actionCell.textContent = t('demo.settings.plugins.none')
          } else {
            const updateLocked = !item.canUpdate
            const updateRowBtn = Button({
              label: t('demo.settings.plugins.ext.updateRowBtn'),
              variant: 'secondary',
              size: 'sm',
              disabled: actionsBusy || pluginRefreshing || updateLocked,
              onClick: () => {
                void runExternalUpdateOne(item)
              },
            })
            updateRowBtn.element.dataset.action = 'update-external-plugin'
            updateRowBtn.element.dataset.pluginId = item.key

            const removeRowBtn = Button({
              label: t('demo.settings.plugins.ext.removeRowBtn'),
              variant: 'danger',
              size: 'sm',
              disabled: actionsBusy || pluginRefreshing,
              onClick: () => {
                void runExternalRemoveOne(item)
              },
            })
            removeRowBtn.element.dataset.action = 'remove-external-plugin'
            removeRowBtn.element.dataset.pluginId = item.key

            const rowToolbar = Toolbar({
              children: [updateRowBtn.element, removeRowBtn.element],
            })
            externalRowHandles.push(updateRowBtn, removeRowBtn, rowToolbar)
            externalRowButtons.push(
              { handle: updateRowBtn, locked: updateLocked },
              { handle: removeRowBtn, locked: false },
            )
            actionCell.append(rowToolbar.element)
          }

          row.append(pluginCell, versionCell, stateCell, actionCell)
          externalTbody.append(row)
        }
      }

      const syncExternalStatus = () => {
        if (!pluginStateLoaded) return
        const userCount = pluginEntries.filter((entry) => entry.source === 'user').length
        const errorCount = userPluginErrors.length
        if (errorCount > 0) {
          setExternalStatus(
            t('demo.settings.plugins.ext.loadedWithErrors', {
              count: userCount,
              errors: errorCount,
            }),
            'warn',
          )
        } else if (userCount > 0) {
          setExternalStatus(t('demo.settings.plugins.ext.loaded', { count: userCount }), 'ok')
        } else {
          setExternalStatus(t('demo.settings.plugins.ext.ready'), 'muted')
        }
      }

      const confirmAction = async (options, setStatus) => {
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn !== 'function') {
          setStatus(t('demo.settings.plugins.no-confirm'), 'error')
          return false
        }
        return confirmFn(options)
      }

      // ── 目录与已安装状态加载 ─────────────────────────────────
      const refreshAddons = async ({
        forceCatalog = false,
        stateOnly = false,
        syncStatus = true,
      } = {}) => {
        if (disposed || addonRefreshing) return
        addonRefreshing = true
        syncControls()
        if (syncStatus && !stateOnly) {
          setAddonStatus(t('demo.settings.market.addons.loading'), 'muted')
        }
        try {
          const statePromise = fetch('/api/suites')
            .then(async (response) => ({ response, payload: await readJsonSafe(response) }))
            .catch((error) => ({ error }))
          const profilePromise = fetch('/api/profile')
            .then(async (response) => ({ response, payload: await readJsonSafe(response) }))
            .catch(() => null)
          const catalogPromise = stateOnly
            ? Promise.resolve(null)
            : fetch(
                forceCatalog ? '/api/suites/catalog?refresh=1' : '/api/suites/catalog',
              )
                .then(async (response) => ({
                  response,
                  payload: await readJsonSafe(response),
                }))
                .catch((error) => ({ error }))
          const [stateResult, profileResult, catalogResult] = await Promise.all([
            statePromise,
            profilePromise,
            catalogPromise,
          ])
          if (disposed) return

          let stateOk = false
          if ('error' in stateResult) {
            setAddonStatus(
              t('demo.settings.plugins.network', { message: messageOf(stateResult.error) }),
              'error',
            )
          } else if (!stateResult.response.ok || stateResult.payload?.ok === false) {
            setAddonStatus(
              t('demo.settings.plugins.failed', {
                message: extractErrorMessage(stateResult.payload, stateResult.response.status),
              }),
              'error',
            )
          } else {
            stateOk = true
            suiteStateLoaded = true
            const payload = stateResult.payload ?? {}
            builtInProfiles = Array.isArray(payload.builtInProfiles)
              ? payload.builtInProfiles
              : []
            installedSuites = Array.isArray(payload.installedSuites)
              ? payload.installedSuites
              : []
            availableProfiles = Array.isArray(payload.availableProfiles)
              ? payload.availableProfiles
              : []
            suiteErrors = Array.isArray(payload.errors) ? payload.errors : []
            if (
              profileResult !== null &&
              !('error' in profileResult) &&
              profileResult.response?.ok
            ) {
              activeProfileId = profileResult.payload?.profile?.id ?? null
            }
          }

          if (!stateOnly && catalogResult !== null) {
            if ('error' in catalogResult) {
              setAddonStatus(
                t('demo.settings.plugins.network', {
                  message: messageOf(catalogResult.error),
                }),
                'error',
              )
            } else if (
              !catalogResult.response.ok ||
              catalogResult.payload?.ok === false
            ) {
              const payload = catalogResult.payload
              const message =
                typeof payload?.message === 'string' && payload.message !== ''
                  ? payload.message
                  : t('demo.settings.plugins.failed', {
                      message: extractErrorMessage(payload, catalogResult.response.status),
                    })
              setAddonStatus(message, payload?.offline === true ? 'warn' : 'error')
            } else {
              const payload = catalogResult.payload ?? {}
              suiteCatalogLoaded = true
              suiteCatalogEntries = Array.isArray(payload.suites) ? payload.suites : []
              if (stateOk && syncStatus) {
                const addonCount = suiteCatalogEntries.filter(
                  (item) => item.kind === 'addon',
                ).length
                if (payload.stale === true) {
                  setAddonStatus(
                    t('demo.settings.market.addons.loadedStale', { count: addonCount }),
                    'warn',
                  )
                } else {
                  setAddonStatus(
                    t('demo.settings.market.addons.loaded', { count: addonCount }),
                    'ok',
                  )
                }
              }
            }
          }

          if (suiteCatalogLoaded || stateOk) renderAddonRows()
        } catch (error) {
          if (!disposed) {
            setAddonStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          addonRefreshing = false
          if (!disposed) syncControls()
        }
      }

      const refreshPlugins = async ({
        forceCatalog = false,
        stateOnly = false,
        syncStatus = true,
      } = {}) => {
        if (disposed || pluginRefreshing) return
        pluginRefreshing = true
        syncControls()
        if (syncStatus && !stateOnly) {
          setPluginStatus(t('demo.settings.market.plugins.loading'), 'muted')
        }
        try {
          const statePromise = fetch('/api/plugins')
            .then(async (response) => ({ response, payload: await readJsonSafe(response) }))
            .catch((error) => ({ error }))
          const catalogPromise = stateOnly
            ? Promise.resolve(null)
            : fetch(
                forceCatalog ? '/api/plugins/catalog?refresh=1' : '/api/plugins/catalog',
              )
                .then(async (response) => ({
                  response,
                  payload: await readJsonSafe(response),
                }))
                .catch((error) => ({ error }))
          const [stateResult, catalogResult] = await Promise.all([
            statePromise,
            catalogPromise,
          ])
          if (disposed) return

          let stateOk = false
          if ('error' in stateResult) {
            const text = t('demo.settings.plugins.network', {
              message: messageOf(stateResult.error),
            })
            setPluginStatus(text, 'error')
            setExternalStatus(text, 'error')
          } else if (!stateResult.response.ok || stateResult.payload?.ok !== true) {
            const message = extractErrorMessage(
              stateResult.payload,
              stateResult.response.status,
            )
            const text =
              stateResult.response.status === 503
                ? t('demo.settings.plugins.unavailable')
                : t('demo.settings.plugins.failed', { message })
            setPluginStatus(text, 'error')
            setExternalStatus(text, 'error')
          } else {
            stateOk = true
            pluginStateLoaded = true
            const payload = stateResult.payload
            pluginEntries = Array.isArray(payload.plugins) ? payload.plugins : []
            userPluginErrors = Array.isArray(payload.userPluginErrors)
              ? payload.userPluginErrors
              : []
            if (syncStatus) syncExternalStatus()
          }

          if (!stateOnly && catalogResult !== null) {
            if ('error' in catalogResult) {
              setPluginStatus(
                t('demo.settings.plugins.network', {
                  message: messageOf(catalogResult.error),
                }),
                'error',
              )
            } else if (
              !catalogResult.response.ok ||
              catalogResult.payload?.ok === false
            ) {
              const payload = catalogResult.payload
              const message =
                typeof payload?.message === 'string' && payload.message !== ''
                  ? payload.message
                  : t('demo.settings.plugins.failed', {
                      message: extractErrorMessage(payload, catalogResult.response.status),
                    })
              setPluginStatus(message, payload?.offline === true ? 'warn' : 'error')
            } else {
              const payload = catalogResult.payload ?? {}
              pluginCatalogLoaded = true
              pluginCatalogEntries = Array.isArray(payload.plugins) ? payload.plugins : []
              if (stateOk && syncStatus) {
                if (payload.stale === true) {
                  setPluginStatus(
                    t('demo.settings.market.plugins.loadedStale', {
                      count: pluginCatalogEntries.length,
                    }),
                    'warn',
                  )
                } else {
                  setPluginStatus(
                    t('demo.settings.market.plugins.loaded', {
                      count: pluginCatalogEntries.length,
                    }),
                    'ok',
                  )
                }
              }
            }
          }

          if (pluginCatalogLoaded || stateOk) {
            renderPluginRows()
            renderExternalRows()
          }
        } catch (error) {
          if (!disposed) {
            const text = t('demo.settings.plugins.network', {
              message: messageOf(error),
            })
            setPluginStatus(text, 'error')
            setExternalStatus(text, 'error')
          }
        } finally {
          pluginRefreshing = false
          if (!disposed) syncControls()
        }
      }

      // ── 套件/Addon 操作（复用现有 /api/suites/* 流程） ────────
      const postSuiteAction = ({ url, body, successText, restartText }) =>
        postManagedPackageAction({
          url,
          body,
          successText,
          restartText,
          isDisposed: () => disposed,
          confirmFn: context.ui?.confirm,
          setStatus: setAddonStatus,
          onRestartRequired: () => {
            addonRestartBtn.element.hidden = false
          },
        })

      const runSuiteInstall = async (target) => {
        if (disposed || actionsBusy) return
        const trimmed = String(target ?? '').trim()
        if (trimmed === '') {
          setAddonStatus(t('demo.settings.suites.emptyTarget'), 'warn')
          return
        }
        setActionsBusy(true)
        setAddonStatus(t('demo.settings.suites.installing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postSuiteAction({
            url: '/api/suites/install',
            body: { target: trimmed },
            successText: t('demo.settings.suites.installed'),
            restartText: t('demo.settings.suites.installedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) shouldRefresh = outcome.reload !== true
        } catch (error) {
          if (!disposed) {
            setAddonStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshAddons({ stateOnly: true, syncStatus: false })
        }
      }

      const runSuiteUpdate = async (item) => {
        if (disposed || actionsBusy) return
        const name = localizedName(item)
        const confirmed = await confirmAction(
          {
            title: t('demo.settings.suites.confirmUpdateTitle'),
            message: t('demo.settings.suites.confirmUpdateOne', { name }),
            confirmLabel: t('demo.settings.suites.confirmUpdateOk'),
            cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
          },
          setAddonStatus,
        )
        if (!confirmed || disposed) return
        setActionsBusy(true)
        setAddonStatus(t('demo.settings.suites.updating'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postSuiteAction({
            url: '/api/suites/update',
            body: { id: item.id, confirm: true },
            successText: t('demo.settings.suites.updated'),
            restartText: t('demo.settings.suites.updatedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedSuiteUpdates = checkedSuiteUpdates.filter(
              (candidate) =>
                candidate.id !== item.id && candidate.packageName !== item.packageName,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setAddonStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshAddons({ stateOnly: true, syncStatus: false })
        }
      }

      const runSuiteRemove = async (item) => {
        if (disposed || actionsBusy) return
        const name = localizedName(item)
        const confirmed = await confirmAction(
          {
            title: t('demo.settings.suites.confirmRemoveTitle'),
            message: t('demo.settings.suites.confirmRemove', { name, id: item.id }),
            confirmLabel: t('demo.settings.suites.confirmRemoveOk'),
            cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
            tone: 'danger',
          },
          setAddonStatus,
        )
        if (!confirmed || disposed) return
        setActionsBusy(true)
        setAddonStatus(t('demo.settings.suites.removing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postSuiteAction({
            url: '/api/suites/remove',
            body: { id: item.id, confirm: true },
            successText: t('demo.settings.suites.removed'),
            restartText: t('demo.settings.suites.removedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedSuiteUpdates = checkedSuiteUpdates.filter(
              (candidate) =>
                candidate.id !== item.id && candidate.packageName !== item.packageName,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setAddonStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshAddons({ stateOnly: true, syncStatus: false })
        }
      }

      const runSuiteCheckUpdates = async () => {
        if (disposed || actionsBusy || addonRefreshing) return
        setActionsBusy(true)
        setAddonStatus(t('demo.settings.market.addons.checking'), 'muted')
        try {
          const response = await fetch('/api/suites/check-updates', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const payload = await readJsonSafe(response)
          if (disposed) return
          if (!response.ok || payload?.ok === false) {
            setAddonStatus(
              t('demo.settings.plugins.failed', {
                message: extractErrorMessage(payload, response.status),
              }),
              'error',
            )
            return
          }
          const list = Array.isArray(payload?.updates) ? payload.updates : []
          checkedSuiteUpdates = list
          if (Array.isArray(payload?.errors)) suiteErrors = payload.errors
          renderAddonRows()
          const updatableCount = list.filter((item) => item?.hasUpdate === true).length
          if (updatableCount > 0) {
            setAddonStatus(
              t('demo.settings.market.addons.updatesFound', { count: updatableCount }),
              'ok',
            )
          } else {
            setAddonStatus(t('demo.settings.market.addons.noUpdates'), 'ok')
          }
        } catch (error) {
          if (!disposed) {
            setAddonStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
      }

      // ── 插件操作（复用现有 /api/plugins/* 流程） ─────────────
      const postPluginAction = ({ url, body, successText, restartText }) =>
        postManagedPackageAction({
          url,
          body,
          successText,
          restartText,
          isDisposed: () => disposed,
          confirmFn: context.ui?.confirm,
          setStatus: setPluginStatus,
          onRestartRequired: () => {
            pluginRestartBtn.element.hidden = false
          },
        })

      const postExternalAction = ({ url, body, successText, restartText }) =>
        postManagedPackageAction({
          url,
          body,
          successText,
          restartText,
          isDisposed: () => disposed,
          confirmFn: context.ui?.confirm,
          setStatus: setExternalStatus,
          onRestartRequired: () => {
            externalRestartBtn.element.hidden = false
          },
        })

      const runPluginToggle = async (entry, nextEnabled) => {
        if (disposed || actionsBusy) return
        const cascade = nextEnabled ? [] : pluginCascadeFromList(pluginEntries, entry.id)
        const cascadeText =
          cascade.length === 0
            ? ''
            : t('demo.settings.plugins.cascade', {
                list: cascade.map((item) => `${item.name}（${item.id}）`).join('、'),
              })
        const message = nextEnabled
          ? t('demo.settings.plugins.confirm-enable', {
              name: entry.name,
              id: entry.id,
            })
          : t('demo.settings.plugins.confirm-disable', {
              name: entry.name,
              id: entry.id,
              cascade: cascadeText,
            })
        const confirmed = await confirmAction(
          {
            title: nextEnabled
              ? t('demo.settings.plugins.confirm-enable-title')
              : t('demo.settings.plugins.confirm-disable-title'),
            message,
            ...(cascade.length === 0
              ? {}
              : { detail: t('demo.settings.plugins.confirm-cascade-detail') }),
            confirmLabel: nextEnabled
              ? t('demo.settings.plugins.confirm-enable-label')
              : t('demo.settings.plugins.confirm-disable-label'),
            cancelLabel: t('demo.settings.plugins.confirm-cancel'),
            tone: nextEnabled ? 'default' : 'danger',
          },
          setPluginStatus,
        )
        if (!confirmed || disposed) {
          setPluginStatus(t('demo.settings.plugins.cancelled'), 'muted')
          return
        }
        setActionsBusy(true)
        setPluginStatus(t('demo.settings.plugins.applying'), 'muted')
        try {
          const response = await fetch('/api/plugins/toggle', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: entry.id, enabled: nextEnabled, confirm: true }),
          })
          const payload = await readJsonSafe(response)
          if (disposed) return
          if (!response.ok) {
            const message =
              typeof payload?.error?.message === 'string' && payload.error.message !== ''
                ? payload.error.message
                : `HTTP ${response.status}`
            setPluginStatus(t('demo.settings.plugins.failed', { message }), 'error')
            return
          }
          if (payload?.reload === true) {
            setPluginStatus(t('demo.settings.plugins.reloading'), 'ok')
            globalThis.location?.replace?.('/')
            return
          }
          setPluginStatus(t('demo.settings.plugins.unchanged'), 'muted')
          setActionsBusy(false)
          await refreshPlugins({ stateOnly: true, syncStatus: false })
        } catch (error) {
          if (!disposed) {
            setPluginStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
      }

      const runPluginInstall = async (packageName) => {
        if (disposed || actionsBusy) return
        const target = String(packageName ?? '').trim()
        if (target === '') {
          setPluginStatus(t('demo.settings.plugins.ext.emptyTarget'), 'warn')
          return
        }
        setActionsBusy(true)
        setPluginStatus(t('demo.settings.plugins.ext.installing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postPluginAction({
            url: '/api/plugins/install',
            body: { target },
            successText: t('demo.settings.plugins.ext.installed'),
            restartText: t('demo.settings.plugins.ext.installedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) shouldRefresh = outcome.reload !== true
        } catch (error) {
          if (!disposed) {
            setPluginStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshPlugins({ stateOnly: true, syncStatus: false })
        }
      }

      const runPluginUpdateOne = async (item) => {
        if (disposed || actionsBusy) return
        const confirmed = await confirmAction(
          {
            title: t('demo.settings.plugins.ext.confirmUpdateTitle'),
            message: t('demo.settings.plugins.ext.confirmUpdateOne', { name: item.name }),
            confirmLabel: t('demo.settings.plugins.ext.confirmUpdateOk'),
            cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
          },
          setPluginStatus,
        )
        if (!confirmed || disposed) return
        setActionsBusy(true)
        setPluginStatus(t('demo.settings.plugins.ext.updating'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postPluginAction({
            url: '/api/plugins/update',
            body: { id: item.target, confirm: true },
            successText: t('demo.settings.plugins.ext.updated'),
            restartText: t('demo.settings.plugins.ext.updatedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedPluginUpdates = checkedPluginUpdates.filter(
              (candidate) =>
                candidate.id !== item.id &&
                candidate.packageName !== item.target &&
                candidate.id !== item.target,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setPluginStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshPlugins({ stateOnly: true, syncStatus: false })
        }
      }

      const runPluginRemoveOne = async (item) => {
        if (disposed || actionsBusy) return
        const confirmed = await confirmAction(
          {
            title: t('demo.settings.plugins.ext.confirmRemoveTitle'),
            message: t('demo.settings.plugins.ext.confirmRemove', {
              name: item.name,
              id: item.id ?? item.target,
            }),
            confirmLabel: t('demo.settings.plugins.ext.confirmRemoveOk'),
            cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
            tone: 'danger',
          },
          setPluginStatus,
        )
        if (!confirmed || disposed) return
        setActionsBusy(true)
        setPluginStatus(t('demo.settings.plugins.ext.removing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postPluginAction({
            url: '/api/plugins/remove',
            body: { id: item.target, confirm: true },
            successText: t('demo.settings.plugins.ext.removed'),
            restartText: t('demo.settings.plugins.ext.removedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedPluginUpdates = checkedPluginUpdates.filter(
              (candidate) =>
                candidate.id !== item.id &&
                candidate.packageName !== item.target &&
                candidate.id !== item.target,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setPluginStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshPlugins({ stateOnly: true, syncStatus: false })
        }
      }

      const runExternalInstall = async () => {
        if (disposed || actionsBusy) return
        const target = (
          externalInput.input?.value ?? externalTarget ?? ''
        ).trim()
        if (target === '') {
          setExternalStatus(t('demo.settings.plugins.ext.emptyTarget'), 'warn')
          return
        }
        setActionsBusy(true)
        setExternalStatus(t('demo.settings.plugins.ext.installing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postExternalAction({
            url: '/api/plugins/install',
            body: { target },
            successText: t('demo.settings.plugins.ext.installed'),
            restartText: t('demo.settings.plugins.ext.installedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            externalTarget = ''
            externalInput.update({ value: '' })
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setExternalStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshPlugins({ stateOnly: true, syncStatus: false })
        }
      }

      const runExternalUpdateOne = async (item) => {
        if (disposed || actionsBusy) return
        const confirmed = await confirmAction(
          {
            title: t('demo.settings.plugins.ext.confirmUpdateTitle'),
            message: t('demo.settings.plugins.ext.confirmUpdateOne', { name: item.name }),
            confirmLabel: t('demo.settings.plugins.ext.confirmUpdateOk'),
            cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
          },
          setExternalStatus,
        )
        if (!confirmed || disposed) return
        setActionsBusy(true)
        setExternalStatus(t('demo.settings.plugins.ext.updating'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postExternalAction({
            url: '/api/plugins/update',
            body: { id: item.target, confirm: true },
            successText: t('demo.settings.plugins.ext.updated'),
            restartText: t('demo.settings.plugins.ext.updatedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedPluginUpdates = checkedPluginUpdates.filter(
              (candidate) =>
                candidate.id !== item.id &&
                candidate.packageName !== item.packageName &&
                candidate.id !== item.target &&
                candidate.packageName !== item.target,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setExternalStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshPlugins({ stateOnly: true, syncStatus: false })
        }
      }

      const runExternalRemoveOne = async (item) => {
        if (disposed || actionsBusy) return
        const confirmed = await confirmAction(
          {
            title: t('demo.settings.plugins.ext.confirmRemoveTitle'),
            message: t('demo.settings.plugins.ext.confirmRemove', {
              name: item.name,
              id: item.id ?? item.target,
            }),
            confirmLabel: t('demo.settings.plugins.ext.confirmRemoveOk'),
            cancelLabel: t('demo.settings.plugins.ext.confirmCancel'),
            tone: 'danger',
          },
          setExternalStatus,
        )
        if (!confirmed || disposed) return
        setActionsBusy(true)
        setExternalStatus(t('demo.settings.plugins.ext.removing'), 'muted')
        let shouldRefresh = false
        try {
          const outcome = await postExternalAction({
            url: '/api/plugins/remove',
            body: { id: item.target, confirm: true },
            successText: t('demo.settings.plugins.ext.removed'),
            restartText: t('demo.settings.plugins.ext.removedNeedsRestart'),
          })
          if (disposed) return
          if (outcome.ok) {
            checkedPluginUpdates = checkedPluginUpdates.filter(
              (candidate) =>
                candidate.id !== item.id &&
                candidate.packageName !== item.packageName &&
                candidate.id !== item.target &&
                candidate.packageName !== item.target,
            )
            shouldRefresh = outcome.reload !== true
          }
        } catch (error) {
          if (!disposed) {
            setExternalStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
        if (shouldRefresh && !disposed) {
          await refreshPlugins({ stateOnly: true, syncStatus: false })
        }
      }

      const runPluginCheckUpdates = async (source) => {
        if (disposed || actionsBusy || pluginRefreshing) return
        const setCardStatus = source === 'external' ? setExternalStatus : setPluginStatus
        setActionsBusy(true)
        setCardStatus(
          source === 'external'
            ? t('demo.settings.plugins.ext.checkingUpdates')
            : t('demo.settings.market.plugins.checking'),
          'muted',
        )
        try {
          const response = await fetch('/api/plugins/check-updates', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const payload = await readJsonSafe(response)
          if (disposed) return
          if (!response.ok || payload?.ok === false) {
            setCardStatus(
              t('demo.settings.plugins.failed', {
                message: extractErrorMessage(payload, response.status),
              }),
              'error',
            )
            return
          }
          const list = Array.isArray(payload?.updates) ? payload.updates : []
          checkedPluginUpdates = list
          if (Array.isArray(payload?.errors)) userPluginErrors = payload.errors
          renderPluginRows()
          renderExternalRows()
          const updatableCount = list.filter((item) => item?.hasUpdate === true).length
          if (updatableCount > 0) {
            setCardStatus(
              source === 'external'
                ? t('demo.settings.plugins.ext.updatesFound', { count: updatableCount })
                : t('demo.settings.market.plugins.updatesFound', { count: updatableCount }),
              'ok',
            )
          } else {
            setCardStatus(
              source === 'external'
                ? t('demo.settings.plugins.ext.noUpdates')
                : t('demo.settings.market.plugins.noUpdates'),
              'ok',
            )
          }
        } catch (error) {
          if (!disposed) {
            setCardStatus(
              t('demo.settings.plugins.network', { message: messageOf(error) }),
              'error',
            )
          }
        } finally {
          if (!disposed) setActionsBusy(false)
        }
      }

      const runRestart = async (setStatus) => {
        if (disposed || actionsBusy) return
        setActionsBusy(true)
        await restartServerAndReload({
          isDisposed: () => disposed,
          onRestarting: () => setStatus(t('demo.settings.updates.restarting'), 'muted'),
          onReconnected: () => setStatus(t('demo.settings.updates.reconnected'), 'ok'),
          onTimeout: () => {
            setActionsBusy(false)
            setStatus(t('demo.settings.updates.restartTimeout'), 'warn')
          },
        })
      }

      // 打开分区时按需加载目录与已安装状态；两个目录互不阻塞（任一失败不影响另一卡片）。
      void refreshAddons()
      void refreshPlugins()

      return () => {
        disposed = true
        clearAddonRows()
        clearPluginRows()
        clearExternalRows()
        addonSearchInput.destroy()
        addonRefreshBtn.destroy()
        addonCheckBtn.destroy()
        addonRestartBtn.destroy()
        addonSpacer.destroy()
        addonToolbar.destroy()
        addonStatus.destroy()
        pluginSearchInput.destroy()
        pluginRefreshBtn.destroy()
        pluginCheckBtn.destroy()
        pluginRestartBtn.destroy()
        pluginSpacer.destroy()
        pluginToolbar.destroy()
        pluginStatus.destroy()
        externalInput.destroy()
        externalInstallBtn.destroy()
        externalCheckBtn.destroy()
        externalRestartBtn.destroy()
        externalSpacer.destroy()
        externalToolbar.destroy()
        externalStatus.destroy()
        addonTableHost.remove()
        addonStatusLine.remove()
        pluginTableHost.remove()
        pluginStatusLine.remove()
        externalTableHost.remove()
        externalStatusLine.remove()
        addonCard.destroy()
        pluginCard.destroy()
        externalCard.destroy()
      }
    },
  }
}

/**
 * Electron 桌面安装版的「版本与更新」分支。
 *
 * 应用本体的检查、下载与退出安装由主进程 / electron-updater 负责；
 * 这个分支只订阅主进程状态，不再调用服务端的 npm 更新接口。
 */
function renderDesktopUpdatesSection(container, context, desktopUpdater, onStatusChange = null) {
  const { Button, Card, StatusChip, Switch } = context.ui
  const doc = container.ownerDocument ?? globalThis.document
  const card = Card({})
  container.append(card.element)

  const table = doc.createElement('table')
  table.className = 'bio-table'
  table.dataset.role = 'updates-info-table'
  const tbody = doc.createElement('tbody')
  table.append(tbody)

  const makeRow = (labelKey) => {
    const tr = doc.createElement('tr')
    const th = doc.createElement('th')
    th.textContent = t(labelKey)
    const td = doc.createElement('td')
    td.textContent = t('demo.settings.updates.none')
    tr.append(th, td)
    tbody.append(tr)
    return td
  }

  const currentCell = makeRow('demo.settings.updates.current')
  const latestCell = makeRow('demo.settings.updates.latest')
  const checkedCell = makeRow('demo.settings.updates.checkedAt')

  const prefRow = doc.createElement('div')
  prefRow.className = 'bio-settings-statusline'
  const autoLabel = doc.createElement('span')
  autoLabel.className = 'bio-muted'
  autoLabel.textContent = t('demo.settings.updates.autoCheckDesktop')
  const autoSwitch = Switch({
    checked: true,
    ariaLabel: t('demo.settings.updates.autoCheckDesktop'),
    onChange: (checked) => {
      void toggleAutoCheck(checked)
    },
  })
  autoSwitch.element.dataset.role = 'updates-auto-check'
  prefRow.append(autoSwitch.element, autoLabel)

  const status = StatusChip({ text: t('demo.settings.updates.loading'), tone: 'muted' })
  status.element.dataset.role = 'updates-status'

  const checkBtn = Button({
    label: t('demo.settings.updates.checkBtn'),
    variant: 'secondary',
    size: 'sm',
    onClick: () => {
      void runCheck()
    },
  })
  checkBtn.element.dataset.role = 'updates-check-btn'

  const applyBtn = Button({
    label: t('demo.settings.updates.downloadBtn'),
    variant: 'primary',
    size: 'sm',
    onClick: () => {
      void runApply()
    },
  })
  applyBtn.element.dataset.role = 'updates-apply-btn'
  applyBtn.element.hidden = true

  const releaseBtn = Button({
    label: t('demo.settings.updates.releaseBtn'),
    variant: 'secondary',
    size: 'sm',
    onClick: () => {
      void openReleasePage()
    },
  })
  releaseBtn.element.dataset.role = 'updates-release-btn'

  const actions = doc.createElement('div')
  actions.className = 'bio-settings-statusline'
  actions.append(checkBtn.element, applyBtn.element, releaseBtn.element)

  const statusLine = doc.createElement('div')
  statusLine.className = 'bio-settings-statusline'
  statusLine.append(status.element)

  card.body.append(table, prefRow, actions, statusLine)

  let disposed = false
  let busy = false
  let currentState = null
  let unsubscribe = () => {}

  const setStatus = (text, tone = 'muted') => status.update({ text, tone, title: text })

  const syncButtons = () => {
    const state = currentState
    const phase = state?.phase
    const blocked = busy || phase === 'checking' || phase === 'downloading' || phase === 'installing'
    const supported = state?.supported !== false
    // 允许 downloaded 态手动复检更新（ADR-0083 P3-2）；发布页兜底按钮永不禁用（ADR-0083 P0-3）。
    checkBtn.update({ disabled: blocked || !supported })
    applyBtn.update({ disabled: blocked })
    autoSwitch.update({ disabled: blocked || !supported })
    releaseBtn.update({ disabled: false })
  }

  const setBusy = (next) => {
    busy = next
    syncButtons()
  }

  const unsupportedMessage = (reason) => {
    if (reason === 'development') {
      return t('demo.settings.updates.desktopUnsupportedDevelopment')
    }
    if (reason === 'portable') {
      return t('demo.settings.updates.desktopUnsupportedPortable')
    }
    if (reason === 'unsigned-macos') {
      return t('demo.settings.updates.desktopUnsupportedUnsignedMac')
    }
    if (reason === 'invalid-config') {
      return t('demo.settings.updates.desktopUnsupportedInvalidConfig')
    }
    if (reason === 'component-missing') {
      return t('demo.settings.updates.desktopUnsupportedComponent')
    }
    return t('demo.settings.updates.desktopUnsupportedPlatform')
  }

  const renderState = (data) => {
    if (data === null || data === undefined) return
    currentState = data
    const phase = data.phase
    const downloaded = data.downloaded === true
    currentCell.textContent = data.currentVersion ? `v${data.currentVersion}` : t('demo.settings.updates.none')
    latestCell.textContent = data.latestVersion ? `v${data.latestVersion}` : t('demo.settings.updates.none')
    checkedCell.textContent = data.checkedAt ? String(data.checkedAt) : t('demo.settings.updates.none')
    if (typeof data.autoCheckEnabled === 'boolean') {
      autoSwitch.update({ checked: data.autoCheckEnabled })
    }

    const showApply =
      phase !== 'installing' &&
      (downloaded || (data.hasUpdate === true && data.latestVersion && phase !== 'downloading'))
    applyBtn.element.hidden = !showApply
    applyBtn.update({
      label: t(
        downloaded
          ? 'demo.settings.updates.installBtn'
          : 'demo.settings.updates.downloadBtn',
      ),
    })

    if (data.error) {
      setStatus(t('demo.settings.updates.updateError', { message: data.error }), 'error')
    } else if (phase === 'unsupported') {
      setStatus(unsupportedMessage(data.unsupportedReason), 'warn')
    } else if (phase === 'checking') {
      setStatus(t('demo.settings.updates.checking'), 'muted')
    } else if (phase === 'available' && data.latestVersion) {
      setStatus(
        t('demo.settings.updates.available', {
          latest: data.latestVersion,
          current: data.currentVersion,
        }),
        'ok',
      )
    } else if (phase === 'downloading') {
      setStatus(
        t('demo.settings.updates.downloading', { percent: data.progressPercent ?? 0 }),
        'muted',
      )
    } else if (phase === 'downloaded') {
      setStatus(
        t('demo.settings.updates.downloaded', {
          version: data.latestVersion ?? data.currentVersion,
        }),
        'ok',
      )
    } else if (phase === 'installing') {
      setStatus(t('demo.settings.updates.installing'), 'muted')
    } else if (phase === 'up-to-date') {
      setStatus(t('demo.settings.updates.upToDate', { version: data.currentVersion }), 'ok')
    } else if (phase === 'idle' && data.autoCheckEnabled === false) {
      setStatus(t('demo.settings.updates.disabled'), 'muted')
    } else {
      setStatus(t('demo.settings.updates.desktopIdle'), 'muted')
    }
    syncButtons()
    onStatusChange?.(data)
  }

  const failStatus = (error) => {
    setStatus(
      t('demo.settings.updates.updateError', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
  }

  const load = async () => {
    try {
      const data = await desktopUpdater.getState()
      if (!disposed) renderState(data)
    } catch (error) {
      if (!disposed) failStatus(error)
    }
  }

  const runCheck = async () => {
    if (busy) return
    setBusy(true)
    setStatus(t('demo.settings.updates.checking'), 'muted')
    try {
      const data = await desktopUpdater.check()
      if (!disposed) renderState(data)
    } catch (error) {
      if (!disposed) failStatus(error)
    } finally {
      if (!disposed) setBusy(false)
    }
  }

  const runApply = async () => {
    if (busy || currentState === null) return
    const state = currentState
    if (state.downloaded === true) {
      // 在弹窗前即加锁，防止双击弹出多个确认框；并在返回后复查 disposed 与下载态（ADR-0083 P2-2）。
      setBusy(true)
      try {
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn === 'function') {
          const ok = await confirmFn({
            title: t('demo.settings.updates.confirmInstallTitle'),
            message: t('demo.settings.updates.confirmInstall', {
              current: state.currentVersion,
              latest: state.latestVersion ?? '',
            }),
            confirmLabel: t('demo.settings.updates.confirmInstallOk'),
            cancelLabel: t('demo.settings.updates.confirmCancel'),
            tone: 'danger',
          })
          if (!ok || disposed || currentState?.downloaded !== true) return
        }
        setStatus(t('demo.settings.updates.installing'), 'muted')
        const data = await desktopUpdater.install()
        if (!disposed) renderState(data)
      } catch (error) {
        if (!disposed) failStatus(error)
      } finally {
        if (!disposed) setBusy(false)
      }
      return
    }
    if (state.hasUpdate !== true) return
    setBusy(true)
    setStatus(t('demo.settings.updates.downloading', { percent: 0 }), 'muted')
    try {
      const data = await desktopUpdater.download()
      if (!disposed) renderState(data)
    } catch (error) {
      if (!disposed) failStatus(error)
    } finally {
      if (!disposed) setBusy(false)
    }
  }

  const toggleAutoCheck = async (enabled) => {
    if (busy) return
    setBusy(true)
    try {
      const data = await desktopUpdater.setAutoCheck(enabled)
      if (!disposed) renderState(data)
    } catch (error) {
      if (!disposed) {
        autoSwitch.update({ checked: !enabled })
        failStatus(error)
      }
    } finally {
      if (!disposed) setBusy(false)
    }
  }

  const openReleasePage = async () => {
    if (disposed) return
    try {
      await desktopUpdater.openReleasePage()
    } catch (error) {
      if (!disposed) failStatus(error)
    }
  }

  if (typeof desktopUpdater.onState === 'function') {
    const stop = desktopUpdater.onState((state) => {
      if (!disposed) renderState(state)
    })
    if (typeof stop === 'function') unsubscribe = stop
  }
  syncButtons()
  void load()

  return () => {
    disposed = true
    unsubscribe()
    checkBtn.destroy()
    applyBtn.destroy()
    releaseBtn.destroy()
    autoSwitch.destroy()
    status.destroy()
    statusLine.remove()
    actions.remove()
    prefRow.remove()
    table.remove()
    card.destroy()
  }
}

/**
 * 系统级「版本与更新」设置分区（Phase 1）：
 * 展示当前版本 vs 最新版本、自动检查开关、手动检查、SSE 进度安装、回滚与平滑重启。
 */
export function createUpdatesSection(options = {}) {
  const onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : null
  return {
    id: 'bio.system.updates',
    title: t('demo.settings.updates.title'),
    description: t('demo.settings.updates.description'),
    order: 95,
    group: 'project',
    icon: '↻',
    render(container, context) {
      const desktopUpdater = globalThis.__BIO_HOST__?.desktopUpdater
      if (desktopUpdater !== undefined && typeof desktopUpdater.getState === 'function') {
        return renderDesktopUpdatesSection(container, context, desktopUpdater, onStatusChange)
      }
      const { Button, Card, StatusChip, Switch } = context.ui
      const doc = container.ownerDocument ?? globalThis.document
      const card = Card({})
      container.append(card.element)

      const table = doc.createElement('table')
      table.className = 'bio-table'
      table.dataset.role = 'updates-info-table'
      const tbody = doc.createElement('tbody')
      table.append(tbody)

      const makeRow = (labelKey) => {
        const tr = doc.createElement('tr')
        const th = doc.createElement('th')
        th.textContent = t(labelKey)
        const td = doc.createElement('td')
        td.textContent = t('demo.settings.updates.none')
        tr.append(th, td)
        tbody.append(tr)
        return td
      }

      const currentCell = makeRow('demo.settings.updates.current')
      const latestCell = makeRow('demo.settings.updates.latest')
      const checkedCell = makeRow('demo.settings.updates.checkedAt')

      const prefRow = doc.createElement('div')
      prefRow.className = 'bio-settings-statusline'
      const autoLabel = doc.createElement('span')
      autoLabel.className = 'bio-muted'
      autoLabel.textContent = t('demo.settings.updates.autoCheck')
      const autoSwitch = Switch({
        checked: true,
        ariaLabel: t('demo.settings.updates.autoCheck'),
        onChange: (checked) => {
          void toggleAutoCheck(checked)
        },
      })
      autoSwitch.element.dataset.role = 'updates-auto-check'
      prefRow.append(autoSwitch.element, autoLabel)

      const status = StatusChip({ text: t('demo.settings.updates.loading'), tone: 'muted' })
      status.element.dataset.role = 'updates-status'

      const checkBtn = Button({
        label: t('demo.settings.updates.checkBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runCheck()
        },
      })
      checkBtn.element.dataset.role = 'updates-check-btn'

      const applyBtn = Button({
        label: t('demo.settings.updates.applyBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runApply()
        },
      })
      applyBtn.element.dataset.role = 'updates-apply-btn'
      applyBtn.element.hidden = true

      const rollbackBtn = Button({
        label: t('demo.settings.updates.rollbackBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void runRollback()
        },
      })
      rollbackBtn.element.dataset.role = 'updates-rollback-btn'
      rollbackBtn.element.hidden = true

      const restartBtn = Button({
        label: t('demo.settings.updates.restartBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void runRestart()
        },
      })
      restartBtn.element.dataset.role = 'updates-restart-btn'
      restartBtn.element.hidden = true

      const actions = doc.createElement('div')
      actions.className = 'bio-settings-statusline'
      actions.append(checkBtn.element, applyBtn.element, rollbackBtn.element, restartBtn.element)

      const statusLine = doc.createElement('div')
      statusLine.className = 'bio-settings-statusline'
      statusLine.append(status.element)

      card.body.append(table, prefRow, actions, statusLine)

      let disposed = false
      let busy = false
      let currentState = null
      let needsRestart = false

      const setStatus = (text, tone = 'muted') => status.update({ text, tone })

      const setBusy = (next) => {
        busy = next
        checkBtn.update({ disabled: next })
        applyBtn.update({ disabled: next })
        rollbackBtn.update({ disabled: next })
        restartBtn.update({ disabled: next })
        autoSwitch.update({ disabled: next })
      }

      const renderState = (data) => {
        currentState = data
        onStatusChange?.(data)
        currentCell.textContent = data?.currentVersion ? `v${data.currentVersion}` : t('demo.settings.updates.none')
        latestCell.textContent = data?.latestVersion ? `v${data.latestVersion}` : t('demo.settings.updates.none')
        checkedCell.textContent = data?.checkedAt ? String(data.checkedAt) : t('demo.settings.updates.none')
        if (typeof data?.autoCheckEnabled === 'boolean') {
          autoSwitch.update({ checked: data.autoCheckEnabled })
        }
        applyBtn.element.hidden =
          data?.desktopManaged === true ||
          !(data?.hasUpdate === true && typeof data?.latestVersion === 'string')
        rollbackBtn.element.hidden =
          data?.desktopManaged === true || data?.hasRollbackSnapshot !== true
        restartBtn.element.hidden = !needsRestart

        if (needsRestart) return
        if (data?.desktopManaged === true && data?.hasUpdate === true && data?.latestVersion) {
          setStatus(
            `${t('demo.settings.updates.available', { latest: data.latestVersion, current: data.currentVersion })} ${t('demo.settings.updates.desktopManaged')}`,
            'ok',
          )
        } else if (data?.error) {
          setStatus(t('demo.settings.updates.checkError', { message: data.error }), 'error')
        } else if (data?.hasUpdate === true && data?.latestVersion) {
          setStatus(
            t(
              data.isBreaking
                ? 'demo.settings.updates.availableBreaking'
                : 'demo.settings.updates.available',
              { latest: data.latestVersion, current: data.currentVersion },
            ),
            data.isBreaking ? 'warn' : 'ok',
          )
        } else if (data?.desktopManaged === true) {
          setStatus(t('demo.settings.updates.desktopManaged'), 'muted')
        } else if (data?.enabled === false) {
          setStatus(t('demo.settings.updates.disabled'), 'muted')
        } else if (data?.currentVersion) {
          setStatus(t('demo.settings.updates.upToDate', { version: data.currentVersion }), 'ok')
        }
      }

      const load = async () => {
        try {
          const res = await fetch('/api/system/update')
          const data = await res.json()
          if (disposed) return
          if (!res.ok) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
            return
          }
          renderState(data)
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        }
      }

      const runCheck = async () => {
        if (busy) return
        setBusy(true)
        setStatus(t('demo.settings.updates.checking'), 'muted')
        try {
          const res = await fetch('/api/system/update/check', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const data = await res.json()
          if (disposed) return
          if (!res.ok) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
            return
          }
          renderState(data)
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const toggleAutoCheck = async (enabled) => {
        if (busy) return
        setBusy(true)
        try {
          const res = await fetch('/api/system/update/preferences', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ autoCheckEnabled: enabled }),
          })
          const data = await res.json()
          if (disposed) return
          if (res.ok) {
            renderState(data)
          } else {
            autoSwitch.update({ checked: !enabled })
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
          }
        } catch (error) {
          if (!disposed) {
            autoSwitch.update({ checked: !enabled })
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const runApply = async () => {
        if (busy || !currentState?.latestVersion) return
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn === 'function') {
          const ok = await confirmFn({
            title: t('demo.settings.updates.confirmApplyTitle'),
            message: t('demo.settings.updates.confirmApply', {
              current: currentState.currentVersion,
              latest: currentState.latestVersion,
            }),
            confirmLabel: t('demo.settings.updates.confirmApplyOk'),
            cancelLabel: t('demo.settings.updates.confirmCancel'),
          })
          if (!ok) return
        }

        setBusy(true)
        setStatus(t('demo.settings.updates.applying'), 'muted')
        try {
          const res = await fetch('/api/system/update/apply', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirm: true }),
          })
          const ct = res.headers.get('content-type') ?? ''
          if (!res.ok || !ct.includes('text/event-stream')) {
            const data = await res.json().catch(() => null)
            setStatus(
              t('demo.settings.updates.checkError', {
                message: extractErrorMessage(data, res.status),
              }),
              'error',
            )
            return
          }
          await readSseJsonStream(res, {
            shouldStop: () => disposed,
            onProgress: (payload) => {
              if (typeof payload?.detail === 'string') setStatus(payload.detail, 'muted')
            },
            onResult: (payload) => {
              if (payload?.ok === true) {
                needsRestart = true
                restartBtn.element.hidden = false
                setStatus(t('demo.settings.updates.applied'), 'ok')
              } else {
                setStatus(
                  payload?.message ??
                    t('demo.settings.updates.checkError', { message: 'failed' }),
                  'error',
                )
              }
            },
            onError: (payload) => {
              setStatus(
                t('demo.settings.updates.checkError', {
                  message: payload?.message ?? 'error',
                }),
                'error',
              )
            },
          })
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const runRollback = async () => {
        if (busy) return
        const confirmFn = context.ui?.confirm
        if (typeof confirmFn === 'function') {
          const ok = await confirmFn({
            title: t('demo.settings.updates.confirmRollbackTitle'),
            message: t('demo.settings.updates.confirmRollback'),
            confirmLabel: t('demo.settings.updates.confirmRollbackOk'),
            cancelLabel: t('demo.settings.updates.confirmCancel'),
            tone: 'danger',
          })
          if (!ok) return
        }
        setBusy(true)
        try {
          const res = await fetch('/api/system/update/rollback', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const data = await res.json()
          if (disposed) return
          if (!res.ok) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: data?.error?.message ?? `HTTP ${res.status}`,
              }),
              'error',
            )
            return
          }
          needsRestart = true
          restartBtn.element.hidden = false
          setStatus(data?.message ?? t('demo.settings.updates.rolledBack'), 'ok')
        } catch (error) {
          if (!disposed) {
            setStatus(
              t('demo.settings.updates.checkError', {
                message: error instanceof Error ? error.message : String(error),
              }),
              'error',
            )
          }
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const runRestart = async () => {
        if (busy) return
        setBusy(true)
        await restartServerAndReload({
          isDisposed: () => disposed,
          onRestarting: () => setStatus(t('demo.settings.updates.restarting'), 'muted'),
          onReconnected: () => setStatus(t('demo.settings.updates.reconnected'), 'ok'),
          onTimeout: () => {
            setBusy(false)
            setStatus(t('demo.settings.updates.restartTimeout'), 'warn')
          },
        })
      }

      void load()

      return () => {
        disposed = true
        checkBtn.destroy()
        applyBtn.destroy()
        rollbackBtn.destroy()
        restartBtn.destroy()
        autoSwitch.destroy()
        status.destroy()
        statusLine.remove()
        actions.remove()
        prefRow.remove()
        table.remove()
        card.destroy()
      }
    },
  }
}

function formatBytesHuman(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Python 沙箱运行时管理分区（M2）：
 * 展示本地 Pyodide WASM 运行时就绪状态、目录、磁盘占用与 numpy 可用性，
 * 支持手动刷新与安全清理默认缓存目录。
 */
export function createPythonSandboxSection() {
  return {
    id: 'bio.python.sandbox',
    title: t('demo.settings.python.title'),
    description: t('demo.settings.python.description'),
    order: 92,
    group: 'project',
    icon: '🐍',
    render(container, context) {
      const { Button, Card, StatusChip } = context.ui
      const doc = container.ownerDocument ?? globalThis.document
      const card = Card({})
      container.append(card.element)

      const table = doc.createElement('table')
      table.className = 'bio-table'
      table.dataset.role = 'python-sandbox-info-table'
      const tbody = doc.createElement('tbody')
      table.append(tbody)

      const makeRow = (labelKey) => {
        const tr = doc.createElement('tr')
        const th = doc.createElement('th')
        th.textContent = t(labelKey)
        const td = doc.createElement('td')
        td.textContent = t('demo.settings.updates.none')
        tr.append(th, td)
        tbody.append(tr)
        return td
      }

      const versionCell = makeRow('demo.settings.python.version')
      const sourceCell = makeRow('demo.settings.python.source')
      const dirCell = makeRow('demo.settings.python.dir')
      const sizeCell = makeRow('demo.settings.python.size')
      const numpyCell = makeRow('demo.settings.python.numpy')

      const status = StatusChip({ text: t('demo.settings.python.loading'), tone: 'muted' })
      status.element.dataset.role = 'python-sandbox-status'

      const hint = doc.createElement('p')
      hint.className = 'bio-muted'
      hint.dataset.role = 'python-sandbox-hint'
      hint.hidden = true

      const statusLine = doc.createElement('div')
      statusLine.className = 'bio-settings-statusline'
      statusLine.append(status.element)

      let disposed = false
      let busy = false

      const installBtn = Button({
        label: t('demo.settings.python.installBtn'),
        variant: 'primary',
        size: 'sm',
        onClick: () => {
          void installRuntime()
        },
      })
      installBtn.element.dataset.role = 'python-sandbox-install'

      const refreshBtn = Button({
        label: t('demo.settings.python.refreshBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void load()
        },
      })
      refreshBtn.element.dataset.role = 'python-sandbox-refresh'

      const clearBtn = Button({
        label: t('demo.settings.python.clearCacheBtn'),
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void clearCache()
        },
      })
      clearBtn.element.dataset.role = 'python-sandbox-clear-cache'

      const actions = doc.createElement('div')
      actions.className = 'bio-settings-statusline'
      actions.append(installBtn.element, refreshBtn.element, clearBtn.element)

      card.body.append(table, statusLine, hint, actions)

      const setBusy = (next) => {
        busy = next
        installBtn.update({ disabled: busy })
        refreshBtn.update({ disabled: busy })
        clearBtn.update({ disabled: busy })
      }

      const sourceLabel = (source) => {
        const key = `demo.settings.python.source.${source}`
        const translated = t(key)
        return translated === key ? String(source ?? '—') : translated
      }

      const renderStatus = (data) => {
        versionCell.textContent = data.version ? `v${data.version}` : t('demo.settings.updates.none')
        sourceCell.textContent = sourceLabel(data.source)
        dirCell.textContent = data.runtimeDir || t('demo.settings.updates.none')
        sizeCell.textContent = formatBytesHuman(data.totalBytes)
        numpyCell.textContent = data.numpyAvailable
          ? t('demo.settings.python.numpyYes')
          : t('demo.settings.python.numpyNo')

        if (data.ready) {
          status.update({
            text: t('demo.settings.python.ready', {
              version: data.version ?? '',
              source: sourceLabel(data.source),
            }),
            tone: 'ok',
          })
          hint.hidden = true
          hint.textContent = ''
        } else {
          status.update({
            text: t('demo.settings.python.missing'),
            tone: 'warn',
          })
          if (typeof data.actionableHint === 'string' && data.actionableHint !== '') {
            hint.textContent = data.actionableHint
            hint.hidden = false
          } else {
            hint.hidden = true
          }
        }
      }

      const load = async () => {
        if (busy || disposed) return
        setBusy(true)
        status.update({ text: t('demo.settings.python.loading'), tone: 'muted' })
        try {
          const response = await fetch('/api/python-sandbox/status')
          const payload = await response.json().catch(() => null)
          if (disposed) return
          if (!response.ok) {
            const msg = payload?.error?.message ?? `HTTP ${response.status}`
            status.update({
              text: t('demo.settings.python.unavailable', { message: msg }),
              tone: 'warn',
            })
            hint.hidden = true
            return
          }
          if (payload?.status) renderStatus(payload.status)
        } catch (error) {
          if (disposed) return
          status.update({
            text: t('demo.settings.python.error', { message: messageOf(error) }),
            tone: 'warn',
          })
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const installRuntime = async () => {
        if (busy || disposed) return
        setBusy(true)
        status.update({ text: t('demo.settings.python.installing'), tone: 'muted' })
        try {
          const response = await fetch('/api/python-sandbox/install', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ includeNumpy: true }),
          })
          if (disposed) return
          if (!response.ok || !response.body) {
            const payload = await response.json().catch(() => null)
            const msg = payload?.error?.message ?? `HTTP ${response.status}`
            status.update({
              text: t('demo.settings.python.installFailed', { message: msg }),
              tone: 'warn',
            })
            return
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let sawTerminal = false
          const handleFrame = (rawFrame) => {
            let eventName = 'message'
            const dataLines = []
            for (const line of rawFrame.split(/\r?\n/)) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim()
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
            }
            if (dataLines.length === 0) return
            let parsed
            try {
              parsed = JSON.parse(dataLines.join('\n'))
            } catch {
              return
            }
            if (eventName === 'progress') {
              status.update({
                text: parsed?.detail || t('demo.settings.python.installing'),
                tone: 'muted',
              })
            } else if (eventName === 'result') {
              sawTerminal = true
              if (parsed?.status) renderStatus(parsed.status)
              status.update({
                text: t('demo.settings.python.installed', { version: parsed?.version ?? '' }),
                tone: 'ok',
              })
            } else if (eventName === 'error') {
              sawTerminal = true
              status.update({
                text: t('demo.settings.python.installFailed', {
                  message: parsed?.message ?? 'unknown error',
                }),
                tone: 'warn',
              })
            }
          }
          while (true) {
            const { done, value } = await reader.read()
            if (disposed) return
            if (value) buffer += decoder.decode(value, { stream: true })
            let sep = buffer.indexOf('\n\n')
            while (sep !== -1) {
              handleFrame(buffer.slice(0, sep))
              buffer = buffer.slice(sep + 2)
              sep = buffer.indexOf('\n\n')
            }
            if (done) break
          }
          if (buffer.trim() !== '') handleFrame(buffer)
          if (!sawTerminal && !disposed) {
            status.update({
              text: t('demo.settings.python.installFailed', { message: 'SSE stream ended unexpectedly' }),
              tone: 'warn',
            })
          }
        } catch (error) {
          if (disposed) return
          status.update({
            text: t('demo.settings.python.installFailed', { message: messageOf(error) }),
            tone: 'warn',
          })
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      const clearCache = async () => {
        if (busy || disposed) return
        setBusy(true)
        status.update({ text: t('demo.settings.python.clearing'), tone: 'muted' })
        try {
          const response = await fetch('/api/python-sandbox/clear-cache', { method: 'POST' })
          const payload = await response.json().catch(() => null)
          if (disposed) return
          if (!response.ok) {
            const msg = payload?.error?.message ?? `HTTP ${response.status}`
            status.update({
              text: t('demo.settings.python.clearFailed', { message: msg }),
              tone: 'warn',
            })
            return
          }
          if (payload?.status) renderStatus(payload.status)
          status.update({
            text: payload?.removed
              ? t('demo.settings.python.cleared', { dir: payload.cacheDir ?? '' })
              : t('demo.settings.python.clearNothing'),
            tone: 'ok',
          })
        } catch (error) {
          if (disposed) return
          status.update({
            text: t('demo.settings.python.clearFailed', { message: messageOf(error) }),
            tone: 'warn',
          })
        } finally {
          if (!disposed) setBusy(false)
        }
      }

      void load()

      return () => {
        disposed = true
        installBtn.destroy()
        refreshBtn.destroy()
        clearBtn.destroy()
        status.destroy()
        statusLine.remove()
        hint.remove()
        actions.remove()
        table.remove()
        card.destroy()
      }
    },
  }
}
